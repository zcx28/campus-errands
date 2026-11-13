import { createDecipheriv, createPrivateKey, createPublicKey, randomBytes, sign, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { ApiError, requireThat } from './errors.mjs'

const apiOrigin = 'https://api.mch.weixin.qq.com'
const tradePath = '/v3/pay/partner/transactions/out-trade-no/'
const refundPath = '/v3/refund/domestic/refunds'
const signatureWindow = 5 * 60_000
export const notices = { payment: '/api/wechat/pay-notify', refund: '/api/wechat/refund-notify' }

const config = (condition, name) => {
  if (!condition) throw new Error('微信支付配置无效：' + name)
}
function verified(condition) {
  requireThat(condition, 400, 'PAYMENT_VERIFICATION_FAILED', '微信支付凭证未通过校验')
}
function json(raw) {
  try {
    const data = JSON.parse(raw)
    verified(data && typeof data === 'object' && !Array.isArray(data))
    return data
  } catch {
    throw new ApiError(400, 'PAYMENT_VERIFICATION_FAILED', '微信支付报文无法解析')
  }
}

export function createWechatPay({ env, now, request = fetch }) {
  if (!env.CAMPUS_WECHAT_PAY) return null
  config(env.CAMPUS_WECHAT_PAY === 'partner_v3', 'CAMPUS_WECHAT_PAY')
  const appId = env.WECHAT_APP_ID
  const spMchId = env.WECHAT_PAY_SP_MCH_ID
  const serial = env.WECHAT_PAY_MERCHANT_SERIAL
  const publicKeyId = env.WECHAT_PAY_PUBLIC_KEY_ID
  config(/^wx[\da-f]{16}$/i.test(appId || ''), 'WECHAT_APP_ID')
  config(/^\d{1,32}$/.test(spMchId || ''), 'WECHAT_PAY_SP_MCH_ID')
  config(/^[\da-f]{1,64}$/i.test(serial || ''), 'WECHAT_PAY_MERCHANT_SERIAL')
  config(/^PUB_KEY_ID_[\w]+$/.test(publicKeyId || ''), 'WECHAT_PAY_PUBLIC_KEY_ID')
  const origin = new URL(env.WECHAT_PAY_NOTIFY_ORIGIN)
  config(origin.protocol === 'https:' && origin.pathname === '/' && !origin.search &&
    !origin.hash && !origin.username && !origin.password, 'WECHAT_PAY_NOTIFY_ORIGIN')
  const merchantKey = createPrivateKey(readFileSync(env.WECHAT_PAY_PRIVATE_KEY_FILE))
  const wechatKey = createPublicKey(readFileSync(env.WECHAT_PAY_PUBLIC_KEY_FILE))
  const apiKey = Buffer.from(readFileSync(env.WECHAT_PAY_API_V3_KEY_FILE, 'utf8').trim())
  config(merchantKey.asymmetricKeyType === 'rsa' && merchantKey.asymmetricKeyDetails.modulusLength >= 2048 &&
    wechatKey.asymmetricKeyType === 'rsa' && wechatKey.asymmetricKeyDetails.modulusLength >= 2048,
  'RSA 公私钥')
  config(apiKey.length === 32, 'WECHAT_PAY_API_V3_KEY_FILE')
  const account = { appId, spMchId }
  const timestamp = () => String(Math.floor(now() / 1000))
  const nonce = () => randomBytes(16).toString('hex')
  const signLines = (...lines) => sign('RSA-SHA256', Buffer.from(lines.join('\n') + '\n'), merchantKey).toString('base64')

  // Protocol primitives follow the retained Shenyina adapter: sign the exact
  // bytes sent, and verify the raw response or notification before parsing.
  function verifySignature(headers, raw) {
    const read = key => typeof headers.get === 'function' ? headers.get(key) : headers[key]
    const at = read('wechatpay-timestamp')
    const salt = read('wechatpay-nonce')
    const signature = read('wechatpay-signature')
    verified(read('wechatpay-serial') === publicKeyId && /^\d{1,12}$/.test(at || '') &&
      Math.abs(now() - Number(at) * 1000) <= signatureWindow &&
      typeof salt === 'string' && salt.length > 0 && salt.length <= 128 && !/[\r\n]/.test(salt) &&
      typeof signature === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(signature))
    const message = Buffer.concat([Buffer.from(at + '\n' + salt + '\n'), raw, Buffer.from('\n')])
    verified(verify('RSA-SHA256', message, wechatKey, Buffer.from(signature, 'base64')))
  }

  async function call(method, path, data, missingCode) {
    const body = data ? JSON.stringify(data) : ''
    const at = timestamp()
    const salt = nonce()
    const signature = signLines(method, path, at, salt, body)
    const authorization = [
      'mchid="' + spMchId + '"', 'nonce_str="' + salt + '"', 'timestamp="' + at + '"',
      'serial_no="' + serial + '"', 'signature="' + signature + '"'
    ].join(',')
    let response, raw
    try {
      response = await request(apiOrigin + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: {
          Accept: 'application/json', 'User-Agent': 'campus-errands/0.1',
          Authorization: 'WECHATPAY2-SHA256-RSA2048 ' + authorization, 'Wechatpay-Serial': publicKeyId,
          ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body ? { body } : {})
      })
      raw = Buffer.from(await response.arrayBuffer())
    } catch {
      throw new ApiError(502, 'PAYMENT_CHANNEL_UNAVAILABLE', '微信支付暂未确认，请查询原单')
    }
    if (response.ok) {
      verifySignature(response.headers, raw)
      return raw.length ? json(raw) : null
    }
    const signed = response.headers.has('wechatpay-signature')
    if (signed) verifySignature(response.headers, raw)
    let error
    try { error = JSON.parse(raw) } catch {}
    // Missing over the fixed HTTPS endpoint is only a reason to reconcile or retry the same ID.
    if (response.status === 404 && missingCode && error?.code === missingCode) return null
    if (method === 'POST' && path === refundPath && response.status === 403 &&
      ['NOT_ENOUGH', 'USER_ACCOUNT_ABNORMAL'].includes(error?.code)) {
      throw new ApiError(502, 'REFUND_CHANNEL_REJECTED', '微信渠道暂无法退款，请联系平台')
    }
    throw new ApiError(502, 'PAYMENT_CHANNEL_UNAVAILABLE', '微信支付暂未确认，请查询原单')
  }

  function binding(order) {
    const payment = order?.payment
    const subMchId = order?.recipient?.subMchId
    verified(payment?.account?.appId === appId && payment.account.spMchId === spMchId &&
      /^\d{1,32}$/.test(subMchId || '') && subMchId !== spMchId &&
      /^[\da-f]{32}$/.test(payment.id))
    return { payment, subMchId }
  }

  function validateTrade(order, record) {
    const { payment, subMchId } = binding(order)
    verified(record && record.out_trade_no === payment.id && record.sp_appid === appId &&
      record.sp_mchid === spMchId && record.sub_mchid === subMchId && !record.sub_appid &&
      (!record.amount || (record.amount.total === order.feeFen && (!record.amount.currency || record.amount.currency === 'CNY'))) &&
      (!record.payer || record.payer.sp_openid === payment.payerOpenId))
    if (record.trade_state === 'CLOSED') return { status: 'closed' }
    if (['NOTPAY', 'USERPAYING'].includes(record.trade_state)) return { status: 'pending' }
    const paidAt = Date.parse(record.success_time)
    const paidFen = record.amount?.payer_total ?? order.feeFen
    verified((record.trade_state === 'SUCCESS' || (record.trade_state === 'REFUND' && payment.paidAt)) &&
      record.trade_type === 'JSAPI' && Number.isSafeInteger(paidFen) && paidFen >= 0 && paidFen <= order.feeFen &&
      /^[\w-]{1,64}$/.test(record.transaction_id || '') && Number.isFinite(paidAt) &&
      paidAt > 0 && paidAt <= now() && record.amount?.total === order.feeFen &&
      record.payer?.sp_openid === payment.payerOpenId)
    return { status: 'paid', providerId: record.transaction_id, paidAt, paidFen }
  }

  function validateRefund(order, record, notification = false) {
    const { payment, subMchId } = binding(order)
    const channelStatus = notification ? record?.refund_status : record?.status
    const status = { SUCCESS: 'refunded', PROCESSING: 'refund_pending', ABNORMAL: 'refund_exception', CLOSED: 'refund_closed' }[channelStatus]
    const refundedAt = Date.parse(record?.success_time)
    verified(typeof status === 'string' && record.out_trade_no === payment.id && payment.refundId &&
      record.out_refund_no === payment.refundId && record.transaction_id === payment.providerId &&
      (!notification || (record.sp_mchid === spMchId && record.sub_mchid === subMchId)) &&
      record.amount?.total === order.feeFen && record.amount?.refund === order.feeFen &&
      (!record.amount.currency || record.amount.currency === 'CNY') &&
      (status !== 'refunded' || (Number.isFinite(refundedAt) && refundedAt > 0 && refundedAt <= now())))
    return { status, refundId: record.out_refund_no, providerId: record.transaction_id,
      ...(status === 'refunded' ? { refundedAt } : {}) }
  }

  function decodeNotice(event, headers, raw) {
    verifySignature(headers, raw)
    const envelope = json(raw)
    const resource = envelope.resource
    const payment = event === 'payment'
    verified(envelope.resource_type === 'encrypt-resource' && resource?.algorithm === 'AEAD_AES_256_GCM' &&
      resource.original_type === (payment ? 'transaction' : 'refund') &&
      (payment ? envelope.event_type === 'TRANSACTION.SUCCESS'
        : ['REFUND.SUCCESS', 'REFUND.CLOSED', 'REFUND.ABNORMAL'].includes(envelope.event_type)) &&
      typeof resource.nonce === 'string' && Buffer.byteLength(resource.nonce) === 12 &&
      typeof resource.ciphertext === 'string' &&
      (resource.associated_data == null || typeof resource.associated_data === 'string'))
    let data
    try {
      const cipher = Buffer.from(resource.ciphertext, 'base64')
      const decipher = createDecipheriv('aes-256-gcm', apiKey, resource.nonce)
      decipher.setAAD(Buffer.from(resource.associated_data || ''))
      decipher.setAuthTag(cipher.subarray(-16))
      data = json(Buffer.concat([decipher.update(cipher.subarray(0, -16)), decipher.final()]))
    } catch {
      throw new ApiError(400, 'PAYMENT_VERIFICATION_FAILED', '微信支付通知无法解密')
    }
    verified(/^[\da-f]{32}$/.test(data.out_trade_no || '') &&
      (payment ? data.trade_state === 'SUCCESS' : envelope.event_type === 'REFUND.' + data.refund_status))
    return { tradeNo: data.out_trade_no, data }
  }

  async function query(order) {
    const { payment, subMchId } = binding(order)
    const record = await call('GET', tradePath + payment.id + '?sp_mchid=' + spMchId +
      '&sub_mchid=' + subMchId, undefined, 'ORDER_NOT_EXIST')
    return record ? validateTrade(order, record) : { status: 'missing' }
  }

  return {
    account, decodeNotice, validateTrade, validateRefund, query,
    async create(order) {
      const { payment, subMchId } = binding(order)
      const record = await call('POST', '/v3/pay/partner/transactions/jsapi', {
        sp_appid: appId, sp_mchid: spMchId, sub_mchid: subMchId,
        description: order.kind === 'parcel' ? '校园代取快递跑腿费' : '校园帮取外卖跑腿费',
        out_trade_no: payment.id,
        time_expire: new Date(payment.expiresAt).toISOString().replace(/\.\d{3}Z$/, '+00:00'),
        notify_url: new URL(notices.payment, origin).href,
        amount: { total: order.feeFen, currency: 'CNY' },
        payer: { sp_openid: payment.payerOpenId }
      })
      verified(/^[\w-]{1,128}$/.test(record?.prepay_id || ''))
      return record.prepay_id
    },
    clientParams(prepayId) {
      const timeStamp = timestamp()
      const nonceStr = nonce()
      const pkg = 'prepay_id=' + prepayId
      return { timeStamp, nonceStr, package: pkg, signType: 'RSA',
        paySign: signLines(appId, timeStamp, nonceStr, pkg) }
    },
    async close(order) {
      const { payment, subMchId } = binding(order)
      const prior = await query(order)
      if (prior.status === 'missing') return !payment.prepayId && now() >= payment.expiresAt + 120_000
        ? { status: 'closed' } : prior
      if (prior.status !== 'pending') return prior
      try {
        await call('POST', tradePath + payment.id + '/close', { sp_mchid: spMchId, sub_mchid: subMchId })
      } catch (error) {
        const latest = await query(order)
        if (latest.status === 'closed' || latest.status === 'paid') return latest
        throw error
      }
      return query(order)
    },
    async queryRefund(order) {
      const { payment, subMchId } = binding(order)
      verified(/^[\da-f]{32}$/.test(payment.refundId || ''))
      const record = await call('GET', refundPath + '/' + payment.refundId + '?sub_mchid=' + subMchId,
        undefined, 'RESOURCE_NOT_EXISTS')
      return record ? validateRefund(order, record) : null
    },
    async refund(order) {
      const { payment, subMchId } = binding(order)
      verified(payment.paidAt && payment.providerId && payment.refundId)
      const record = await call('POST', refundPath, {
        sub_mchid: subMchId, transaction_id: payment.providerId, out_refund_no: payment.refundId,
        reason: '校园代拿任务未接单', notify_url: new URL(notices.refund, origin).href,
        amount: { refund: order.feeFen, total: order.feeFen, currency: 'CNY' }
      })
      return validateRefund(order, record)
    }
  }
}
