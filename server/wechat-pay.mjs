import { createDecipheriv, createPrivateKey, createPublicKey, randomBytes, sign, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { ApiError, requireThat } from './errors.mjs'

const apiOrigins = ['https://api.mch.weixin.qq.com', 'https://api2.mch.weixin.qq.com']
const refundPath = '/v3/refund/domestic/refunds'
const transferPath = '/v3/fund-app/mch-transfer/transfer-bills'
const transferStates = new Set(['ACCEPTED', 'PROCESSING', 'WAIT_USER_CONFIRM', 'TRANSFERING', 'SUCCESS', 'FAIL', 'CANCELING', 'CANCELLED'])
const signatureWindow = 5 * 60_000
export const notices = { payment: '/api/wechat/pay-notify', refund: '/api/wechat/refund-notify', transfer: '/api/wechat/transfer-notify' }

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
  config(['partner_v3', 'direct_v3', 'direct_wallet_v3'].includes(env.CAMPUS_WECHAT_PAY), 'CAMPUS_WECHAT_PAY')
  const wallet = env.CAMPUS_WECHAT_PAY === 'direct_wallet_v3'
  const direct = wallet || env.CAMPUS_WECHAT_PAY === 'direct_v3'
  const tradePath = '/v3/pay/' + (direct ? '' : 'partner/') + 'transactions/out-trade-no/'
  const appId = env.WECHAT_APP_ID
  const mchId = direct ? env.WECHAT_PAY_MCH_ID : env.WECHAT_PAY_SP_MCH_ID
  const spMchId = direct ? undefined : mchId
  const serial = env.WECHAT_PAY_MERCHANT_SERIAL
  const publicKeyId = env.WECHAT_PAY_PUBLIC_KEY_ID
  config(/^wx[\da-f]{16}$/i.test(appId || ''), 'WECHAT_APP_ID')
  config(/^\d{1,32}$/.test(mchId || ''), direct ? 'WECHAT_PAY_MCH_ID' : 'WECHAT_PAY_SP_MCH_ID')
  config(/^[\da-f]{1,64}$/i.test(serial || ''), 'WECHAT_PAY_MERCHANT_SERIAL')
  config(/^PUB_KEY_ID_[\w]+$/.test(publicKeyId || ''), 'WECHAT_PAY_PUBLIC_KEY_ID')
  const origin = new URL(env.WECHAT_PAY_NOTIFY_ORIGIN)
  config(origin.protocol === 'https:' && /^\/(?:[\w-]+\/?)*$/.test(origin.pathname) && !origin.search &&
    !origin.hash && !origin.username && !origin.password, 'WECHAT_PAY_NOTIFY_ORIGIN')
  const noticeUrl = path => origin.origin + origin.pathname.replace(/\/$/, '') + path
  const merchantKey = createPrivateKey(readFileSync(env.WECHAT_PAY_PRIVATE_KEY_FILE))
  const wechatKey = createPublicKey(readFileSync(env.WECHAT_PAY_PUBLIC_KEY_FILE))
  const apiKey = Buffer.from(readFileSync(env.WECHAT_PAY_API_V3_KEY_FILE, 'utf8').trim())
  config(merchantKey.asymmetricKeyType === 'rsa' && merchantKey.asymmetricKeyDetails.modulusLength >= 2048 &&
    wechatKey.asymmetricKeyType === 'rsa' && wechatKey.asymmetricKeyDetails.modulusLength >= 2048,
  'RSA 公私钥')
  config(apiKey.length === 32, 'WECHAT_PAY_API_V3_KEY_FILE')
  const account = direct ? { appId, mchId } : { appId, spMchId }
  const maxBps = Number(env.CAMPUS_PROFIT_SHARING_MAX_BPS || 0)
  config(!direct || (Number.isSafeInteger(maxBps) && maxBps >= 0 && maxBps <= 10000), 'CAMPUS_PROFIT_SHARING_MAX_BPS')
  const transfersReady = wallet && env.CAMPUS_TRANSFERS_ENABLED === 'true' && env.CAMPUS_TRANSFER_SCENE_ID === '1005'
  const ready = !direct || (env.CAMPUS_PAYMENTS_ENABLED === 'true' && (wallet ? transfersReady : maxBps >= 9000))
  function assertAllocation(order) {
    if (!direct) return
    const { companyFen, runnerFen } = order.allocation || {}
    verified(Number.isSafeInteger(order.feeFen) && order.feeFen >= 1 && order.feeFen <= 10000 &&
      Number.isSafeInteger(companyFen) && companyFen >= 0 && Number.isSafeInteger(runnerFen) &&
      runnerFen > 0 && companyFen + runnerFen === order.feeFen)
    requireThat(wallet && order.settlementMode === 'wallet' || runnerFen <= Math.floor(order.feeFen * maxBps / 10000), 400,
      'FEE_UNSUPPORTED', '当前微信分账比例无法覆盖这个金额，请使用整角跑腿费')
  }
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
      'mchid="' + mchId + '"', 'nonce_str="' + salt + '"', 'timestamp="' + at + '"',
      'serial_no="' + serial + '"', 'signature="' + signature + '"'
    ].join(',')
    for (const [attempt, origin] of apiOrigins.entries()) {
      let response, raw
      try {
        response = await request(origin + path, {
          method, redirect: 'error', signal: AbortSignal.timeout(4000),
          headers: {
            Accept: 'application/json', 'User-Agent': 'campus-errands/0.1',
            Authorization: 'WECHATPAY2-SHA256-RSA2048 ' + authorization, 'Wechatpay-Serial': publicKeyId,
            ...(body ? { 'Content-Type': 'application/json' } : {})
          },
          ...(body ? { body } : {})
        })
        raw = Buffer.from(await response.arrayBuffer())
      } catch {
        if (attempt === 0) continue
        throw new ApiError(502, 'PAYMENT_CHANNEL_UNAVAILABLE', '微信支付暂未确认，请查询原单')
      }
      const requestId = response.headers.get('request-id') || ''
      const route = path.split('?')[0].replace(/\/(?:[\da-f]{20,64}|(?:split|finish)_[\da-f]{32})(?=\/|$)/g, '/{id}')
      const safeId = value => /^[\w|*@-]{1,64}$/.test(value || '') ? value : undefined
      const businessId = safeId(data?.out_trade_no || data?.out_refund_no || data?.out_order_no || data?.out_bill_no ||
        path.match(/\/(?:out-trade-no|out-bill-no|refunds|orders)\/([\w|*@-]+)(?:\/close)?(?:\?|$)/)?.[1])
      const transactionId = safeId(data?.transaction_id || new URL(path, origin).searchParams.get('transaction_id') ||
        path.match(/\/transactions\/([\w-]+)\/amounts/)?.[1])
      try {
        console.info('wechatpay', JSON.stringify({ method, route, businessId, transactionId, status: response.status,
          requestId: /^[\x21-\x7e]{1,160}$/.test(requestId) ? requestId : 'unavailable' }))
      } catch { /* Logging must not change a financial operation's result. */ }
      if (response.ok) {
        verifySignature(response.headers, raw)
        return raw.length ? json(raw) : null
      }
      const signed = response.headers.has('wechatpay-signature')
      if (signed) verifySignature(response.headers, raw)
      if (response.status >= 500 && attempt === 0) continue
      let error
      try { error = JSON.parse(raw) } catch {}
      // A missing query only permits retrying the same immutable business ID.
      if (response.status === 404 && missingCode && error?.code === missingCode) return null
      const rejectedRefund = method === 'POST' && path === refundPath && response.status === 403 &&
        ['NOT_ENOUGH', 'USER_ACCOUNT_ABNORMAL'].includes(error?.code)
      const failure = new ApiError(502, rejectedRefund ? 'REFUND_CHANNEL_REJECTED' : 'PAYMENT_CHANNEL_UNAVAILABLE',
        rejectedRefund ? '微信渠道暂无法退款，请联系平台' : '微信支付暂未确认，请查询原单')
      failure.channelStatus = response.status
      if (signed && /^[A-Z_]{1,64}$/.test(error?.code || '')) failure.channelCode = error.code
      throw failure
    }
  }

  function binding(order) {
    const payment = order?.payment
    const subMchId = order?.recipient?.subMchId
    verified(payment?.account?.appId === appId && /^[\da-f]{32}$/.test(payment.id) &&
      (direct ? payment.account.mchId === mchId && !payment.account.spMchId && /^[\w-]{1,64}$/.test(order.recipient?.openId || '')
        : payment.account.spMchId === spMchId && /^\d{1,32}$/.test(subMchId || '') && subMchId !== spMchId))
    return { payment, subMchId }
  }

  function validateTrade(order, record) {
    const { payment, subMchId } = binding(order)
    const payer = direct ? 'openid' : 'sp_openid'
    verified(record && record.out_trade_no === payment.id &&
      (direct ? record.appid === appId && record.mchid === mchId && !record.sp_mchid && !record.sub_mchid
        : record.sp_appid === appId && record.sp_mchid === spMchId && record.sub_mchid === subMchId && !record.sub_appid) &&
      (!record.amount || (record.amount.total === order.feeFen && (!record.amount.currency || record.amount.currency === 'CNY'))) &&
      (!record.payer || record.payer[payer] === payment.payerOpenId))
    if (record.trade_state === 'CLOSED') return { status: 'closed' }
    if (['NOTPAY', 'USERPAYING'].includes(record.trade_state)) return { status: 'pending' }
    const paidAt = Date.parse(record.success_time)
    const paidFen = record.amount?.payer_total ?? order.feeFen
    verified((record.trade_state === 'SUCCESS' || (record.trade_state === 'REFUND' && payment.paidAt)) &&
      record.trade_type === 'JSAPI' && Number.isSafeInteger(paidFen) && paidFen >= 0 && paidFen <= order.feeFen &&
      /^[\w-]{1,64}$/.test(record.transaction_id || '') && Number.isFinite(paidAt) &&
      paidAt > 0 && paidAt <= now() && record.amount?.total === order.feeFen &&
      record.payer?.[payer] === payment.payerOpenId)
    return { status: 'paid', providerId: record.transaction_id, paidAt, paidFen,
      ...(record.trade_state === 'REFUND' ? { refunded: true } : {}) }
  }

  function validateRefund(order, record, notification = false) {
    const { payment, subMchId } = binding(order)
    const channelStatus = notification ? record?.refund_status : record?.status
    const status = { SUCCESS: 'refunded', PROCESSING: 'refund_pending', ABNORMAL: 'refund_exception', CLOSED: 'refund_closed' }[channelStatus]
    const refundedAt = Date.parse(record?.success_time)
    verified(typeof status === 'string' && record.out_trade_no === payment.id && payment.refundId &&
      record.out_refund_no === payment.refundId && record.transaction_id === payment.providerId &&
      (!notification || (direct ? record.mchid === mchId && !record.sp_mchid && !record.sub_mchid
        : record.sp_mchid === spMchId && record.sub_mchid === subMchId)) &&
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
    const transfer = event === 'transfer'
    verified(envelope.resource_type === 'encrypt-resource' && resource?.algorithm === 'AEAD_AES_256_GCM' &&
      resource.original_type === (transfer ? 'mch_payment' : payment ? 'transaction' : 'refund') &&
      (transfer ? envelope.event_type === 'MCHTRANSFER.BILL.FINISHED' : payment ? envelope.event_type === 'TRANSACTION.SUCCESS'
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
    verified(/^[\da-f]{32}$/.test((transfer ? data.out_bill_no : data.out_trade_no) || '') &&
      (transfer ? ['SUCCESS', 'FAIL', 'CANCELLED'].includes(data.state)
        : payment ? data.trade_state === 'SUCCESS' : envelope.event_type === 'REFUND.' + data.refund_status))
    return { tradeNo: transfer ? data.out_bill_no : data.out_trade_no, data }
  }

  async function query(order) {
    const { payment, subMchId } = binding(order)
    const record = await call('GET', tradePath + payment.id + (direct ? '?mchid=' + mchId
      : '?sp_mchid=' + spMchId + '&sub_mchid=' + subMchId), undefined, 'ORDER_NOT_EXIST')
    return record ? validateTrade(order, record) : { status: 'missing' }
  }

  function sharingBinding(order, company = false) {
    const { payment } = binding(order)
    verified(direct && payment.paidAt && /^[\w-]{1,64}$/.test(payment.providerId || ''))
    const amount = company ? order.settlement?.company.expectedFen ?? order.allocation?.companyFen : order.allocation?.runnerFen
    verified(Number.isSafeInteger(amount) && amount >= (company ? 0 : 1) &&
      amount <= (company ? order.allocation.companyFen : order.feeFen))
    return { transactionId: payment.providerId, outOrderNo: (company ? 'finish_' : 'split_') + payment.id,
      type: company ? 'MERCHANT_ID' : 'PERSONAL_OPENID', account: company ? mchId : order.recipient.openId, amount }
  }

  function validateSharing(order, record, company = false) {
    const expected = sharingBinding(order, company)
    verified(record?.transaction_id === expected.transactionId && record.out_order_no === expected.outOrderNo &&
      /^[\w-]{1,64}$/.test(record.order_id || '') && ['PROCESSING', 'FINISHED'].includes(record.state) &&
      Array.isArray(record.receivers) && record.receivers.length === 1)
    const receiver = record.receivers[0]
    verified(receiver.type === expected.type && receiver.account === expected.account && receiver.amount === expected.amount &&
      ['PENDING', 'SUCCESS', 'CLOSED'].includes(receiver.result) &&
      (record.state !== 'FINISHED' || receiver.result !== 'PENDING'))
    const at = Date.parse(receiver.finish_time)
    const paid = record.state === 'FINISHED' && receiver.result === 'SUCCESS'
    verified(!paid || (Number.isFinite(at) && at > 0 && at <= now() && /^[\w-]{1,64}$/.test(receiver.detail_id || '')))
    return { status: paid ? 'paid' : record.state === 'FINISHED' ? 'manual' : 'processing',
      outOrderNo: expected.outOrderNo, providerId: record.order_id,
      ...(paid ? { paidAt: at, detailId: receiver.detail_id } : {}),
      ...(receiver.result === 'CLOSED' ? { channelReason: String(receiver.fail_reason || 'CLOSED').slice(0, 80) } : {}) }
  }

  function transferBinding(record) {
    verified(wallet && record?.account?.appId === appId && record.account.mchId === mchId &&
      /^[\da-f]{32}$/.test(record.id || '') && /^[\w-]{1,64}$/.test(record.openId || '') &&
      Number.isSafeInteger(record.amountFen) && record.amountFen >= 10 && record.amountFen <= 20000)
  }

  function transferBody(record) {
    transferBinding(record)
    return { appid: appId, out_bill_no: record.id, transfer_scene_id: '1005', openid: record.openId,
      transfer_amount: record.amountFen, transfer_remark: '校园跑腿服务收益提现', notify_url: noticeUrl(notices.transfer),
      transfer_scene_report_infos: [{ info_type: '岗位类型', info_content: '跑腿接单员' },
        { info_type: '报酬说明', info_content: '已完成跑腿订单服务报酬' }] }
  }

  function validateTransfer(expected, record, source = 'query') {
    transferBinding(expected)
    const at = Date.parse(record?.update_time || record?.create_time)
    verified(record?.out_bill_no === expected.id && /^[\w-]{1,64}$/.test(record.transfer_bill_no || '') &&
      (!expected.providerId || expected.providerId === record.transfer_bill_no) && transferStates.has(record.state) &&
      Number.isFinite(at) && at > 0 && at <= now())
    if (source !== 'create') verified(record.mch_id === mchId && record.transfer_amount === expected.amountFen &&
      record.openid === expected.openId && (source === 'notice' || record.appid === appId))
    if (source === 'create' && record.state === 'WAIT_USER_CONFIRM') verified(
      typeof record.package_info === 'string' && record.package_info.length > 0 && record.package_info.length <= 1024)
    return { id: expected.id, providerId: record.transfer_bill_no, state: record.state, updatedAt: at,
      confirmed: source !== 'create', ...(source === 'create' && record.state === 'WAIT_USER_CONFIRM' ? { packageInfo: record.package_info } : {}) }
  }

  return {
    account, direct, wallet, ready, transfersReady, assertAllocation, decodeNotice, validateTrade, validateRefund, query,
    requestSigned: call, verifySignature, transferBody, validateTransfer,
    async queryTransfer(record) {
      transferBinding(record)
      const proof = await call('GET', transferPath + '/out-bill-no/' + record.id, undefined, 'NOT_FOUND')
      return proof ? validateTransfer(record, proof) : null
    },
    async transfer(record) {
      requireThat(transfersReady, 503, 'TRANSFER_NOT_READY', '当前微信零钱提现尚未开放')
      transferBinding(record)
      const body = record.request
      verified(body?.appid === appId && body.out_bill_no === record.id && body.openid === record.openId &&
        body.transfer_amount === record.amountFen && body.transfer_scene_id === '1005' && !body.user_name &&
        typeof body.notify_url === 'string' && body.notify_url.startsWith('https://') &&
        Array.isArray(body.transfer_scene_report_infos) && body.transfer_scene_report_infos.length === 2)
      return validateTransfer(record, await call('POST', transferPath, body), 'create')
    },
    async remaining(order) {
      const { transactionId } = sharingBinding(order)
      const record = await call('GET', '/v3/profitsharing/transactions/' + transactionId + '/amounts')
      verified(record?.transaction_id === transactionId && Number.isSafeInteger(record.unsplit_amount) &&
        record.unsplit_amount >= 0 && record.unsplit_amount <= order.feeFen)
      return record.unsplit_amount
    },
    async addReceiver(order) {
      const receiver = sharingBinding(order)
      const record = await call('POST', '/v3/profitsharing/receivers/add', {
        appid: appId, type: receiver.type, account: receiver.account, relation_type: 'USER'
      })
      verified(record?.type === receiver.type && record.account === receiver.account && record.relation_type === 'USER')
    },
    async share(order) {
      assertAllocation(order)
      const receiver = sharingBinding(order)
      const record = await call('POST', '/v3/profitsharing/orders', {
        appid: appId, transaction_id: receiver.transactionId, out_order_no: receiver.outOrderNo,
        receivers: [{ type: receiver.type, account: receiver.account, amount: receiver.amount, description: '校园跑腿服务收入' }],
        unfreeze_unsplit: false
      })
      return validateSharing(order, record)
    },
    async querySharing(order, company = false) {
      const expected = sharingBinding(order, company)
      const record = await call('GET', '/v3/profitsharing/orders/' + expected.outOrderNo + '?transaction_id=' + expected.transactionId,
        undefined, 'RESOURCE_NOT_EXISTS')
      return record ? validateSharing(order, record, company) : null
    },
    async unfreeze(order) {
      const expected = sharingBinding(order, true)
      const record = await call('POST', '/v3/profitsharing/orders/unfreeze', {
        transaction_id: expected.transactionId, out_order_no: expected.outOrderNo, description: '校园跑腿平台服务费'
      })
      return validateSharing(order, record, true)
    },
    async create(order) {
      requireThat(ready, 503, 'PAYMENT_NOT_READY', '微信收款和收益提现尚未就绪，暂不可付款')
      requireThat(!direct || wallet === (order.settlementMode === 'wallet'), 409, 'PAYMENT_MODE_MISMATCH', '请重新匹配后付款')
      assertAllocation(order)
      const { payment, subMchId } = binding(order)
      const record = await call('POST', '/v3/pay/' + (direct ? '' : 'partner/') + 'transactions/jsapi', {
        ...(direct ? { appid: appId, mchid: mchId, ...(!wallet ? { settle_info: { profit_sharing: true } } : {}) }
          : { sp_appid: appId, sp_mchid: spMchId, sub_mchid: subMchId }),
        description: order.kind === 'parcel' ? '校园代取快递跑腿费' : '校园帮取外卖跑腿费',
        out_trade_no: payment.id,
        time_expire: new Date(payment.expiresAt).toISOString().replace(/\.\d{3}Z$/, '+00:00'),
        notify_url: noticeUrl(notices.payment),
        amount: { total: order.feeFen, currency: 'CNY' },
        payer: direct ? { openid: payment.payerOpenId } : { sp_openid: payment.payerOpenId }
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
        await call('POST', tradePath + payment.id + '/close', direct ? { mchid: mchId }
          : { sp_mchid: spMchId, sub_mchid: subMchId })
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
      const record = await call('GET', refundPath + '/' + payment.refundId + (direct ? '' : '?sub_mchid=' + subMchId),
        undefined, 'RESOURCE_NOT_EXISTS')
      return record ? validateRefund(order, record) : null
    },
    async refund(order) {
      const { payment, subMchId } = binding(order)
      verified(payment.paidAt && payment.providerId && payment.refundId)
      const record = await call('POST', refundPath, {
        ...(direct ? {} : { sub_mchid: subMchId }), transaction_id: payment.providerId, out_refund_no: payment.refundId,
        reason: '校园代拿任务未接单', notify_url: noticeUrl(notices.refund),
        amount: { refund: order.feeFen, total: order.feeFen, currency: 'CNY' }
      })
      return validateRefund(order, record)
    }
  }
}
