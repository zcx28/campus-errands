import { requireThat } from './errors.mjs'
import { createHash } from 'node:crypto'

const day = 86400000
const terminal = new Set(['paid', 'failed'])

export function createWallet(store, { mode, now, gateway, liveScope }) {
  const queue = new Map()
  const lookup = (scope, id) => store.get(scope, 'withdrawal', id)
  const change = (scope, id, fn) => store.transaction(() => {
    const current = lookup(scope, id)
    requireThat(current, 404, 'WITHDRAWAL_NOT_FOUND', '找不到该提现记录')
    const next = fn(current)
    return next === current ? current : store.set(scope, 'withdrawal', id, next)
  })

  function withdrawalView(record) {
    return { id: record.id, requestId: record.requestId, amountFen: record.amountFen, status: record.status, state: record.state,
      createdAt: record.createdAt, paidAt: record.paidAt, reason: record.reason, providerId: record.providerId,
      ...(record.status === 'processing' && record.state === 'WAIT_USER_CONFIRM' && record.packageInfo ? {
        clientParams: { appId: record.account.appId, mchId: record.account.mchId, package: record.packageInfo }
      } : {}) }
  }
  function credit(scope, order) {
    const amountFen = order.allocation?.runnerFen
    requireThat(order.payment?.status === 'paid' && order.payment.paidAt && typeof order.runnerId === 'string' &&
      order.runnerId.length > 0 && Number.isSafeInteger(amountFen) && amountFen > 0 &&
      Number.isSafeInteger(order.allocation.companyFen) && order.allocation.companyFen + amountFen === order.feeFen,
      409, 'WALLET_CREDIT_INVALID', '订单收益尚未确认')
    const id = 'income_' + order.payment.id
    const entry = { id, actorId: order.runnerId, kind: 'income', orderId: order.id, paymentId: order.payment.id,
      title: order.title, amountFen, availableFen: amountFen, processingFen: 0, paidFen: 0, at: now() }
    if (!store.insert(scope, 'walletEntry', id, entry)) {
      const prior = store.get(scope, 'walletEntry', id)
      requireThat(prior.actorId === entry.actorId && prior.amountFen === amountFen && prior.orderId === order.id,
        409, 'WALLET_CREDIT_MISMATCH', '原订单收益记录不一致，请联系平台')
    }
  }

  function view(actor) {
    const ledger = store.list(actor.scope, 'walletEntry').filter(row => row.actorId === actor.id)
    const balances = { availableFen: 0, processingFen: 0, paidFen: 0 }
    for (const row of ledger) for (const key of Object.keys(balances)) {
      balances[key] += row[key]
      requireThat(Number.isSafeInteger(balances[key]), 409, 'WALLET_BALANCE_INVALID', '钱包账目需要人工核对')
    }
    requireThat(Object.values(balances).every(value => value >= 0), 409, 'WALLET_BALANCE_INVALID', '钱包账目需要人工核对')
    return { ...balances, enabled: true, payoutAvailable: mode === 'preview' || gateway?.transfersReady === true,
      withdrawableFen: Math.min(balances.availableFen, 20000), minimumFen: 10, maximumFen: 20000,
      ledger: ledger.sort((a, b) => b.at - a.at), withdrawals: store.list(actor.scope, 'withdrawal')
        .filter(row => row.actorId === actor.id).sort((a, b) => b.createdAt - a.createdAt).map(withdrawalView) }
  }

  function apply(scope, id, proof, audit) {
    return change(scope, id, current => {
      requireThat(proof.id === id && (!current.providerId || current.providerId === proof.providerId),
        400, 'PAYMENT_VERIFICATION_FAILED', '提现原单不匹配')
      if (audit) store.insert(scope, 'walletNotice', audit.id, audit)
      if (terminal.has(current.status)) return current
      const finished = proof.confirmed && ['SUCCESS', 'FAIL', 'CANCELLED'].includes(proof.state)
      const paid = proof.state === 'SUCCESS'
      if (finished) store.insert(scope, 'walletEntry', id + ':finish', {
        id: id + ':finish', actorId: current.actorId, withdrawalId: id,
        kind: paid ? 'withdrawal_paid' : 'withdrawal_return', title: paid ? '提现到账' : '提现退回',
        amountFen: current.amountFen, availableFen: paid ? 0 : current.amountFen,
        processingFen: -current.amountFen, paidFen: paid ? current.amountFen : 0, at: now()
      })
      return { ...current, state: proof.state, providerId: proof.providerId,
        packageInfo: proof.packageInfo || current.packageInfo,
        status: finished ? paid ? 'paid' : 'failed' : 'processing',
        paidAt: finished && paid ? proof.updatedAt : undefined,
        reason: finished ? paid ? undefined : '微信确认本次提现未成功，金额已退回可提现余额'
          : proof.state === 'WAIT_USER_CONFIRM' ? '请确认微信收款' : '微信正在处理，收益已保留',
        nextCheckAt: now() + 15000 }
    })
  }

  async function reconcile(scope, id) {
    const key = scope + ':' + id
    const work = (queue.get(key) || Promise.resolve()).catch(() => {}).then(async () => {
      let record = lookup(scope, id)
      if (terminal.has(record.status)) return record
      if (record.createdAt + 29 * day <= now()) return change(scope, id, current => terminal.has(current.status) ? current : {
        ...current, status: 'manual', stopQuery: true, reason: '已超出在线核对期限，提现金额仍保留，请联系客服核对资金账单'
      })
      try {
        if (mode === 'preview') return apply(scope, id, { id, providerId: 'preview-' + id,
          state: 'SUCCESS', updatedAt: now(), confirmed: true })
        const queried = await gateway.queryTransfer(record)
        if (queried) record = apply(scope, id, queried)
        else record = lookup(scope, id)
        if (terminal.has(record.status)) return record
        const retry = !queried || ['ACCEPTED', 'PROCESSING'].includes(record.state) ||
          record.state === 'WAIT_USER_CONFIRM' && !record.packageInfo
        // shortcut: 48h stays inside the three-calendar-day retry window; later recovery requires a verified channel procedure.
        if (retry && now() < record.createdAt + 2 * day && gateway.transfersReady &&
            (!record.lastSubmitAt || now() - record.lastSubmitAt >= 15000)) {
          record = change(scope, id, current => terminal.has(current.status) ? current : { ...current, lastSubmitAt: now() })
          if (terminal.has(record.status)) return record
          record = apply(scope, id, await gateway.transfer(record))
          if (['SUCCESS', 'FAIL', 'CANCELLED'].includes(record.state)) {
            const proof = await gateway.queryTransfer(record)
            if (proof) record = apply(scope, id, proof)
          }
        }
        return change(scope, id, current => terminal.has(current.status) ? current : {
          ...current, nextCheckAt: now() + 25000,
          ...(!current.packageInfo && now() >= current.createdAt + 2 * day ? {
            status: 'manual', reason: '原提现需人工核对，金额仍保留，系统继续查询原单'
          } : {})
        })
      } catch (error) {
        const manual = error.code === 'PAYMENT_VERIFICATION_FAILED' || error.channelStatus &&
          error.channelStatus < 500 && error.channelStatus !== 429
        console.warn('wallet reconciliation', id, error.channelCode || error.code || error.name)
        return change(scope, id, current => terminal.has(current.status) ? current : {
          ...current, status: manual ? 'manual' : 'processing',
          reason: manual ? '微信提现需要人工核对，金额仍保留，请联系客服' : '微信暂未确认，金额仍保留，正在核对原提现单',
          lastError: error.channelCode || error.code || 'CHANNEL_UNKNOWN', nextCheckAt: now() + (manual ? 300000 : 25000)
        })
      }
    })
    queue.set(key, work)
    return work.finally(() => { if (queue.get(key) === work) queue.delete(key) })
  }

  async function withdraw(actor, input) {
    requireThat(input.consent === true, 400, 'CONSENT_REQUIRED', '请确认将收益提现到本人微信零钱')
    requireThat(typeof input.requestId === 'string' && /^[\w-]{1,80}$/.test(input.requestId),
      400, 'INVALID_WITHDRAWAL', '提现请求编号无效')
    const id = createHash('sha256').update(actor.id + ':' + input.requestId).digest('hex').slice(0, 32)
    const record = store.transaction(() => {
      const prior = lookup(actor.scope, id)
      if (prior) {
        requireThat(prior.actorId === actor.id && (!prior.requestId || prior.requestId === input.requestId),
          409, 'WITHDRAWAL_MISMATCH', '原提现请求不一致，请核对记录')
        return prior.requestId ? prior : store.set(actor.scope, 'withdrawal', id, { ...prior, requestId: input.requestId })
      }
      const pending = store.list(actor.scope, 'withdrawal').find(row => row.actorId === actor.id && !terminal.has(row.status))
      if (pending) return pending
      requireThat(mode === 'preview' || gateway?.transfersReady && actor.openId,
        503, 'TRANSFER_NOT_READY', '当前微信零钱提现尚未开放，收益仍保留')
      const amountFen = view(actor).withdrawableFen
      requireThat(amountFen >= 10, 409, 'INSUFFICIENT_BALANCE', '可提现收益满0.10元后再申请')
      const next = { id, requestId: input.requestId, actorId: actor.id, openId: actor.openId, amountFen, createdAt: now(),
        account: gateway?.account || { appId: 'preview', mchId: 'preview' },
        status: 'processing', state: 'CREATED', consentVersion: 'wallet-transfer-v1', consentAt: now() }
      if (mode !== 'preview') next.request = gateway.transferBody(next)
      store.insert(actor.scope, 'withdrawal', id, next)
      store.insert(actor.scope, 'walletEntry', id + ':freeze', { id: id + ':freeze', actorId: actor.id, withdrawalId: id,
        kind: 'withdrawal_freeze', title: '申请提现', amountFen, availableFen: -amountFen,
        processingFen: amountFen, paidFen: 0, at: now() })
      return next
    })
    return { withdrawal: withdrawalView(await reconcile(actor.scope, record.id)), earningsWallet: view(actor) }
  }

  async function refresh(actor, id) {
    requireThat(lookup(actor.scope, id)?.actorId === actor.id, 404, 'WITHDRAWAL_NOT_FOUND', '找不到该提现记录')
    return { withdrawal: withdrawalView(await reconcile(actor.scope, id)), earningsWallet: view(actor) }
  }

  function handleNotice(headers, raw) {
    requireThat(mode === 'live' && gateway?.wallet, 503, 'TRANSFER_NOT_READY', '提现通知尚未配置')
    const notice = gateway.decodeNotice('transfer', headers, raw)
    const record = lookup(liveScope, notice.tradeNo)
    requireThat(record, 400, 'PAYMENT_VERIFICATION_FAILED', '未找到原提现单')
    const proof = gateway.validateTransfer(record, notice.data, 'notice')
    apply(liveScope, record.id, proof, {
      id: createHash('sha256').update(raw).digest('hex'), withdrawalId: record.id, at: now(),
      raw: raw.toString('base64'), requestId: String(headers['request-id'] || '').slice(0, 160),
      headers: Object.fromEntries(['wechatpay-timestamp', 'wechatpay-nonce', 'wechatpay-serial', 'wechatpay-signature']
        .map(key => [key, headers[key]]))
    })
  }

  async function maintain() {
    for (const record of store.list(liveScope, 'withdrawal')) {
      if (!terminal.has(record.status) && !record.stopQuery && !(record.nextCheckAt > now())) {
        await reconcile(liveScope, record.id)
      }
    }
  }
  return { credit, view, withdraw, refresh, handleNotice, maintain }
}
