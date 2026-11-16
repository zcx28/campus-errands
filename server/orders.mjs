import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { areas, campus } from './session.mjs'
import { ApiError, requireThat } from './errors.mjs'

const minute = 60_000
const day = 24 * 60 * minute
const serviceNames = { parcel: '代取快递', takeaway: '帮取外卖' }
const fulfillment = new Set(['accepted', 'delivering', 'delivered', 'completed'])
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 32)
const invalid = (message) => new ApiError(400, 'INVALID_ORDER', message)
const conflict = (message = '订单状态已变化，请刷新后重试') => new ApiError(409, 'STATE_CHANGED', message)
const idPattern = /^[\da-f-]{32,36}$/
const gender = ['any', 'male', 'female']

function field(value, label, max, required = false) {
  const text = typeof value === 'string' ? value.trim() : ''
  if ((required && !text) || text.length > max) {
    throw invalid(required ? '请填写' + label + '（最多 ' + max + ' 字）' : label + '最多 ' + max + ' 字')
  }
  return text
}

export function createOrders(store, { now, mode, gateway, liveScope, runnerByActor, points, wallet, onChange, acceptanceOnly = false }) {
  const queue = new Map()
  const lookup = (scope, id) => store.get(scope, 'order', id)
  const save = (scope, order) => {
    const current = store.set(scope, 'order', order.id, { ...order, updatedAt: now() })
    onChange?.(scope, current)
    return current
  }
  const atomic = (scope, id, fn) => store.transaction(() => {
    const prior = lookup(scope, id)
    requireThat(prior, 404, 'ORDER_NOT_FOUND', '找不到该任务')
    const next = fn(prior)
    return next === prior ? prior : save(scope, next)
  })

  function uploadIds(actor, ids, purpose, required = false) {
    if (ids == null && !required) return []
    requireThat(Array.isArray(ids) && ids.length <= 3 && (!required || ids.length > 0),
      400, 'IMAGE_REQUIRED', required ? '请上传至少一张送达凭证' : '最多上传三张照片')
    const unique = [...new Set(ids)]
    for (const id of unique) {
      const image = typeof id === 'string' && idPattern.test(id) && store.image(actor.scope, id)
      requireThat(image && image.owner === actor.id && image.purpose === purpose, 400,
        'INVALID_IMAGE', '凭证无效，请重新上传')
    }
    return unique
  }

  function create(actor, input, acceptance = false) {
    requireThat(['sender', 'member'].includes(actor.role), 403, 'SENDER_REQUIRED', '当前身份无法发布任务')
    const requestId = field(input.requestId, '发单编号', 90, true)
    const id = digest(actor.id + ':' + requestId)
    return store.transaction(() => {
      const prior = lookup(actor.scope, id)
      if (prior) return prior
      const { kind, feeFen, dueAt, area } = input
      if (typeof kind !== 'string' || !Object.hasOwn(serviceNames, kind)) throw invalid('请选择任务类型')
      if (area != null && !areas.includes(area)) throw invalid('送达区域无效')
      if (!Number.isSafeInteger(feeFen) || feeFen < 1 || feeFen > 10000) {
        throw invalid('跑腿费须在 ¥0.01 至 ¥100.00 之间')
      }
      requireThat(!acceptance || (mode === 'live' && gateway?.direct && actor.canSelfTest && feeFen === 100),
        403, 'ACCEPTANCE_FORBIDDEN', '该账户未获本人支付验收权限')
      const companyFen = Math.floor(feeFen / 10)
      const allocation = mode === 'preview' || gateway?.direct
        ? { rule: 'running-fee-10pct-v1', companyFen, runnerFen: feeFen - companyFen } : undefined
      const settlementMode = wallet ? 'wallet' : undefined
      if (gateway?.direct && gateway.ready) gateway.assertAllocation({ feeFen, allocation, settlementMode })
      if (!Number.isSafeInteger(dueAt) || dueAt < now() + minute || dueAt > now() + 7 * 24 * 60 * minute) {
        throw invalid('请选择未来七天内的送达时间')
      }
      const preference = input.preference ?? 'any'
      if (!gender.includes(preference)) throw invalid('请选择接单条件')
      const images = uploadIds(actor, input.images, 'pickup')
      const pickupCode = kind === 'parcel' ? field(input.pickupCode, '取件码', 80) : ''
      const tail = kind === 'takeaway' ? field(input.tail, '手机尾号', 4) : ''
      const portions = kind === 'takeaway' ? input.portions : null
      if (tail && !/^\d{4}$/.test(tail)) throw invalid('手机尾号请填写四位数字')
      if (kind === 'takeaway' && (!Number.isSafeInteger(portions) || portions < 1 || portions > 30)) {
        throw invalid('取餐份数须为 1 至 30 的整数')
      }
      if (kind === 'parcel' && !images.length && !pickupCode) throw invalid('请填写取件码或上传取件凭证')
      const contact = field(input.contact, '联系电话', 20)
      if (contact && !/^[0-9+\- ]{7,20}$/.test(contact)) throw invalid('请检查联系电话')
      const pickup = field(input.pickup, kind === 'parcel' ? '取件地点' : '取餐地点', 120, true)
      const destination = field(input.destination, '送达地址', 120, true)
      if (mode === 'live' && (!points[kind].includes(pickup) || !Object.values(points.destinations).some(list => list.includes(destination)))) {
        throw invalid('请选择服务范围内的取送点位')
      }
      return save(actor.scope, {
        id, ownerId: actor.id, ownerName: actor.name, kind, campus, area, feeFen, dueAt, allocation, settlementMode,
        ...(acceptance ? { acceptanceActorId: actor.id } : {}),
        title: field(input.title, '任务标题', 30, true), note: field(input.note, '备注', 300),
        pickup, destination, contact,
        preference, pickupCode, tail, portions, images, deliveryImages: [],
        stage: 'matching', createdAt: now(), events: [{ stage: 'matching', at: now() }],
        feedback: [], messages: []
      })
    })
  }

  function createAcceptance(actor) {
    requireThat(mode === 'live' && gateway?.direct && actor.canSelfTest, 403,
      'ACCEPTANCE_FORBIDDEN', '该账户未获本人支付验收权限')
    return create(actor, { requestId: 'payment-acceptance-v1', kind: 'parcel', title: '1元真实支付验收',
      feeFen: 100, dueAt: now() + 7 * day, pickupCode: '验收专用',
      pickup: points.parcel[0], destination: Object.values(points.destinations).flat()[0],
      note: '仅本人账号验证付款、接单和零钱到账。请勿作为真实配送任务领取。' }, true)
  }

  function moved(order, stage, extra = {}) {
    return { ...order, ...extra, stage, events: [...order.events, { stage, at: now() }] }
  }

  function expire(scope, id) {
    const order = lookup(scope, id)
    if (!order) return null
    // Keep one day before the default 30-day channel freeze ends for manual reconciliation.
    if (order.settlement?.status === 'available' && order.settlement.withdrawUntil <= now()) {
      return atomic(scope, id, current => ({ ...current, settlement: { ...current.settlement,
        status: 'manual', reason: '本单已超过线上领取期限，收益仍保留，请联系客服核对' } }))
    }
    if (mode === 'preview' && order.stage === 'awaiting_acceptance' && order.acceptUntil <= now()) {
      return atomic(scope, id, current => current.stage === 'awaiting_acceptance' && current.acceptUntil <= now() ? finishRefund(current, {
        ...current.payment, status: 'refunded', refundId: current.payment.id, refundedAt: now()
      }, true) : current)
    }
    if (order.stage === 'matching' && order.dueAt <= now()) {
      return atomic(scope, id, current => current.stage === 'matching' ? moved(current, 'cancelled') : current)
    }
    if (order.stage !== 'reserved' || order.payment || order.reserveUntil > now()) return order
    return atomic(scope, id, current => {
      if (current.stage !== 'reserved' || current.payment || current.reserveUntil > now()) return current
      return moved(current, current.dueAt > now() ? 'matching' : 'cancelled', {
        runnerId: null, runnerName: null, recipient: null, reserveUntil: null
      })
    })
  }

  function belongs(actor, order) {
    if (actor.role === 'member') return order.ownerId === actor.id || order.runnerId === actor.id
    return actor.role === 'runner' ? order.runnerId === actor.id : order.ownerId === actor.id
  }

  function eligible(actor, order) {
    const selfTest = gateway?.direct && actor.canSelfTest && order.acceptanceActorId === actor.id && order.feeFen === 100
    return ['runner', 'member'].includes(actor.role) && actor.canRun &&
      (!acceptanceOnly || selfTest) &&
      (!order.acceptanceActorId || order.acceptanceActorId === actor.id) && (actor.id !== order.ownerId || selfTest) &&
      (mode === 'preview' || !!(gateway && gateway.ready !== false && (gateway.direct ? actor.openId
        : actor.merchant && actor.merchant.subMchId !== gateway.account.spMchId))) &&
      (order.preference === 'any' || order.preference === actor.gender)
  }

  const recipientMatches = (runner, order) => gateway?.direct
    ? runner?.openId === order.recipient?.openId : !!runner?.merchant && runner.merchant.subMchId === order.recipient?.subMchId

  function settlementView(order) {
    const item = order.settlement
    if (!item) return undefined
    if (item.mode === 'wallet') return { mode: 'wallet', status: 'credited', runnerFen: order.allocation.runnerFen,
      companyFen: order.allocation.companyFen, createdAt: item.createdAt }
    return { status: item.status, runnerFen: order.allocation.runnerFen, companyFen: order.allocation.companyFen,
      settlementDeductionFen: item.settlementDeductionFen ?? item.channelFeeFen,
      withdrawUntil: item.withdrawUntil, requestedAt: item.consentAt, paidAt: item.paidAt, reason: item.reason,
      outOrderNo: item.outOrderNo, detailId: item.detailId,
      company: { status: item.company.status, reason: item.company.reason, netFen: item.company.expectedFen,
        paidAt: item.company.paidAt, detailId: item.company.detailId } }
  }

  function view(actor, order) {
    const owner = actor.role !== 'runner' && order.ownerId === actor.id
    const runner = actor.role !== 'sender' && order.runnerId === actor.id
    const privateAccess = owner || (runner && fulfillment.has(order.stage))
    const result = {
      id: order.id, title: order.title, kind: order.kind, campus: order.campus,
      area: order.area, feeFen: order.feeFen, dueAt: order.dueAt, preference: order.preference,
      stage: order.stage, createdAt: order.createdAt, updatedAt: order.updatedAt,
      isOwner: owner, isRunner: runner, canReserve: order.stage === 'matching' && eligible(actor, order)
    }
    if (actor.role === 'member') Object.assign(result, {
      pickup: order.pickup, destination: order.destination, note: order.note, portions: order.portions
    })
    if (!belongs(actor, order)) return result
    Object.assign(result, {
      pickup: order.pickup, destination: order.destination, note: order.note, portions: order.portions,
      runnerName: order.runnerName, runnerId: order.runnerId, ownerName: order.ownerName,
      runnerAvatarId: order.runnerId && store.get(actor.scope, 'account', order.runnerId)?.avatarId,
      reserveUntil: order.reserveUntil, acceptUntil: order.acceptUntil,
      recipientName: gateway?.direct ? '平台商户' : order.recipient?.displayName,
      allocation: order.allocation, settlement: settlementView(order), acceptance: !!order.acceptanceActorId,
      events: order.events, feedback: order.feedback, messages: order.messages || [], review: order.review,
      payment: order.payment && {
        id: order.payment.id, status: order.payment.status, channel: order.payment.channel,
        paidAt: order.payment.paidAt, refundedAt: order.payment.refundedAt
      }
    })
    if (privateAccess) Object.assign(result, {
      contact: order.contact, pickupCode: order.pickupCode, tail: order.tail,
      images: order.images, deliveryImages: order.deliveryImages
    })
    return result
  }

  function detail(actor, id) {
    const order = expire(actor.scope, id)
    requireThat(order && (!order.acceptanceActorId || order.acceptanceActorId === actor.id) && (belongs(actor, order) ||
      (order.stage === 'matching' && order.dueAt > now() && (actor.role === 'member' || eligible(actor, order)))),
    404, 'ORDER_NOT_FOUND', '找不到该任务')
    return view(actor, order)
  }

  function dashboard(actor) {
    const items = store.list(actor.scope, 'order')
      .map(order => expire(actor.scope, order.id))
      .sort((a, b) => b.createdAt - a.createdAt)
    const own = items.filter(order => belongs(actor, order))
    const wallet = items.flatMap(order => [
      ...(belongs(actor, order) ? [{ payment: order.payment, runnerId: order.runnerId, settlement: order.settlement }] : []),
      ...(order.pastPayments || []).filter(entry => actor.role === 'member'
        ? order.ownerId === actor.id || entry.runnerId === actor.id
        : actor.role === 'sender' ? order.ownerId === actor.id : entry.runnerId === actor.id)
    ].filter(({ payment }) => payment?.paidAt).flatMap(({ payment, runnerId, settlement }) => {
      const base = { id: order.id, paymentId: payment.id, title: order.title, kind: order.kind,
        feeFen: order.feeFen, paidFen: payment.paidFen ?? order.feeFen, at: payment.paidAt,
        channel: payment.channel, openable: belongs(actor, order) }
      return [
        ...(actor.role !== 'runner' && order.ownerId === actor.id ? [{ ...base,
          entryId: payment.id + ':expense', direction: 'expense', amountFen: base.paidFen, status: payment.status }] : []),
        ...(actor.role !== 'sender' && runnerId === actor.id ? [{ ...base,
          entryId: payment.id + ':income', direction: 'income', amountFen: order.allocation?.runnerFen ?? order.feeFen,
          settlementManaged: !!order.allocation,
          commissionFen: order.allocation?.companyFen, withdrawUntil: settlement?.withdrawUntil,
          status: payment.status === 'paid' && order.allocation ? settlement?.status || 'held' : payment.status,
          reason: settlement?.reason }] : [])
      ]
    })).sort((a, b) => b.at - a.at)
    const walletSummary = { availableFen: 0, processingFen: 0, paidFen: 0, manualFen: 0 }
    for (const row of wallet) {
      if (row.direction === 'income' && row.settlementManaged && Object.hasOwn(walletSummary, row.status + 'Fen')) walletSummary[row.status + 'Fen'] += row.amountFen
    }
    return {
      user: { id: actor.id, name: actor.name, avatar: actor.avatar, avatarId: actor.avatarId,
        legacyPreview: actor.legacyPreview, role: actor.role, canRun: actor.canRun, canSelfTest: !!actor.canSelfTest },
      orders: own.map(order => view(actor, order)),
      hall: items.filter(order => order.stage === 'matching' && order.dueAt > now() &&
        (!order.acceptanceActorId || order.acceptanceActorId === actor.id) &&
        (actor.role === 'member' ? order.ownerId !== actor.id || eligible(actor, order) : eligible(actor, order)))
        .map(order => view(actor, order)),
      wallet, walletSummary,
      paymentAvailable: mode === 'preview' || !!gateway && gateway.ready !== false,
      campus, areas, points: mode === 'live' ? points : null
    }
  }

  function mutate(actor, id, operation, input) {
    expire(actor.scope, id)
    const order = atomic(actor.scope, id, current => {
      const owner = actor.role !== 'runner' && current.ownerId === actor.id
      const runner = actor.role !== 'sender' && current.runnerId === actor.id
      if (operation === 'reserve') {
        requireThat(eligible(actor, current), 403, 'RUNNER_INELIGIBLE', '当前身份无法锁定这个任务')
        if (current.stage !== 'matching' || current.dueAt <= now() + minute) throw conflict()
        return moved(current, 'reserved', {
          ...(wallet && !current.payment ? { settlementMode: 'wallet' } : {}),
          runnerId: actor.id, runnerName: actor.name,
          recipient: mode === 'preview' ? { displayName: actor.name } : gateway.direct
            ? { openId: actor.openId, displayName: actor.name } : actor.merchant,
          reserveUntil: Math.min(now() + 10 * minute, current.dueAt)
        })
      }
      requireThat(owner || runner, 404, 'ORDER_NOT_FOUND', '找不到该任务')
      if (operation === 'accept' && runner && current.stage === 'awaiting_acceptance' &&
          current.payment?.status === 'paid' && current.acceptUntil > now()) {
        if (mode === 'live' && (!eligible(actor, current) || !recipientMatches(actor, current))) {
          throw conflict('当前收款资格已变更，无法接单')
        }
        return moved(current, 'accepted')
      }
      if (operation === 'pickup' && runner && current.stage === 'accepted') return moved(current, 'delivering')
      if (operation === 'deliver' && runner && current.stage === 'delivering') {
        return moved(current, 'delivered', { deliveryImages: uploadIds(actor, input.images, 'delivery', true) })
      }
      if (operation === 'confirm' && owner) {
        if (current.stage === 'completed') return current
        if (current.stage === 'delivered' && current.settlementMode === 'wallet') {
          requireThat(wallet, 503, 'WALLET_UNAVAILABLE', '收益钱包暂不可用')
          wallet.credit(actor.scope, current)
          return moved(current, 'completed', { settlement: { mode: 'wallet', status: 'credited', createdAt: now() } })
        }
        if (current.stage === 'delivered') return moved(current, 'completed', current.allocation ? {
          settlement: { status: 'available', createdAt: now(), withdrawUntil: current.payment.paidAt + 29 * day,
            outOrderNo: 'split_' + current.payment.id, company: { status: 'held', outOrderNo: 'finish_' + current.payment.id } }
        } : {})
      }
      if (operation === 'message' && fulfillment.has(current.stage)) {
        const messages = current.messages || []
        requireThat(messages.length < 100, 409, 'MESSAGE_LIMIT', '本单消息已达上限')
        return { ...current, messages: [...messages, {
          id: randomUUID(), role: owner ? 'sender' : 'runner', text: field(input.message, '消息', 200, true), at: now()
        }] }
      }
      if (operation === 'feedback' && fulfillment.has(current.stage)) {
        requireThat(current.feedback.length < 12, 409, 'FEEDBACK_LIMIT', '本单反馈已达上限，请查看已提交的记录')
        const message = field(input.message, '问题说明', 300, true)
        return { ...current, feedback: [...current.feedback, {
          id: randomUUID(), role: owner ? 'sender' : 'runner', message, at: now(), status: '已提交'
        }] }
      }
      if (operation === 'review' && owner && current.stage === 'completed') {
        if (current.review) return current
        if (!Number.isInteger(input.stars) || input.stars < 1 || input.stars > 5) throw invalid('请选择评分')
        return { ...current, review: { stars: input.stars, note: field(input.note, '评价', 150), at: now() } }
      }
      throw conflict()
    })
    return { order: view(actor, order) }
  }

  function serialize(scope, id, work) {
    const key = scope + ':' + id
    const job = (queue.get(key) || Promise.resolve()).catch(() => {}).then(work)
    queue.set(key, job)
    return job.finally(() => { if (queue.get(key) === job) queue.delete(key) })
  }

  function ownerOrder(actor, id) {
    const current = expire(actor.scope, id)
    requireThat(actor.role !== 'runner' && current?.ownerId === actor.id, 404,
      'ORDER_NOT_FOUND', '找不到该任务')
    return current
  }

  function recordPaid(scope, id, paymentId, proof) {
    return atomic(scope, id, current => {
      requireThat(current.payment?.id === paymentId, 400, 'PAYMENT_MISMATCH', '支付单号不匹配')
      if (current.payment.paidAt) {
        requireThat(current.payment.providerId === proof.providerId, 400, 'PAYMENT_MISMATCH', '支付渠道单号不匹配')
        return current
      }
      const payment = { ...current.payment, status: 'paid', ...proof }
      if (current.stage === 'cancelled' || proof.paidAt >= current.payment.expiresAt || current.dueAt <= now()) {
        payment.status = 'refund_requested'
        payment.refundId = current.payment.id
        return current.stage === 'cancelled'
          ? { ...current, payment }
          : moved(current, 'rematch_pending', { payment })
      }
      if (current.stage !== 'reserved') throw conflict()
      return moved(current, 'awaiting_acceptance', {
        payment, acceptUntil: Math.min(now() + 10 * minute, current.dueAt)
      })
    })
  }

  function finishRefund(order, payment, rematch) {
    if (!rematch || payment.status !== 'refunded') return { ...order, payment }
    const pastPayments = [...(order.pastPayments || []), {
      payment, recipient: order.recipient, runnerId: order.runnerId, runnerName: order.runnerName
    }]
    return moved(order, order.dueAt > now() ? 'matching' : 'cancelled', {
      pastPayments, payment: null, recipient: null, runnerId: null, runnerName: null,
      reserveUntil: null, acceptUntil: null
    })
  }

  function recordClosed(scope, id, paymentId) {
    return atomic(scope, id, current => {
      if (current.payment?.id !== paymentId || current.payment.paidAt) return current
      if (current.stage === 'cancelled') return {
        ...current, payment: { ...current.payment, status: 'closed' }
      }
      if (current.stage !== 'reserved') return current
      return moved(current, current.dueAt > now() ? 'matching' : 'cancelled', {
        runnerId: null, runnerName: null, recipient: null, reserveUntil: null, payment: null
      })
    })
  }

  function recordRefund(scope, id, paymentId, result) {
    return atomic(scope, id, current => {
      const payment = current.payment
      if (payment?.id !== paymentId) {
        const archived = current.pastPayments?.find(entry => entry.payment.id === paymentId)?.payment
        requireThat(archived?.status === 'refunded' && archived.refundId === result.refundId && archived.providerId === result.providerId,
          400, 'REFUND_MISMATCH', '退款原单不匹配')
        return current
      }
      requireThat(payment?.id === paymentId && payment.refundId === result.refundId &&
        payment.providerId === result.providerId, 400, 'REFUND_MISMATCH', '退款原单不匹配')
      if (payment.status === 'refunded' ||
        (['refund_closed', 'refund_exception'].includes(payment.status) && result.status === 'refund_pending')) return current
      return finishRefund(current, {
        ...payment, status: result.status, refundQueryUnknownAt: null, ...(result.refundedAt ? { refundedAt: result.refundedAt } : {})
      }, current.stage === 'rematch_pending')
    })
  }

  async function refund(scope, current) {
    const payment = current.payment
    if (!['refund_requested', 'refund_pending', 'refund_exception'].includes(payment?.status)) return current
    if (payment.channel === 'preview') return recordRefund(scope, current.id, payment.id, {
      status: 'refunded', refundId: payment.refundId, providerId: payment.providerId, refundedAt: now()
    })
    if (!gateway) return current
    let proof
    try {
      try { proof = await gateway.queryRefund(current) } catch (error) {
        if (payment.status === 'refund_exception' || error.code !== 'PAYMENT_CHANNEL_UNAVAILABLE' ||
            error.channelStatus && error.channelStatus < 500 ||
            error.channelCode && error.channelCode !== 'SYSTEM_ERROR') throw error
        current = atomic(scope, current.id, order => order.payment?.id === payment.id &&
          ['refund_requested', 'refund_pending'].includes(order.payment.status)
          ? { ...order, payment: { ...order.payment, refundQueryUnknownAt: order.payment.refundQueryUnknownAt ?? now() } } : order)
        if (current.payment?.id !== payment.id || !['refund_requested', 'refund_pending'].includes(current.payment.status)) return current
        if (now() - current.payment.refundQueryUnknownAt < minute) throw error
      }
      if (!proof && payment.status !== 'refund_exception') {
        current = atomic(scope, current.id, order => order.payment?.id === payment.id &&
          ['refund_requested', 'refund_pending'].includes(order.payment.status)
          ? { ...order, payment: { ...order.payment, refundQueryUnknownAt: null } } : order)
        if (current.payment?.id !== payment.id || !['refund_requested', 'refund_pending'].includes(current.payment.status)) return current
        proof = await gateway.refund(current)
      }
    } catch (error) {
      if (error.code !== 'REFUND_CHANNEL_REJECTED') throw error
      proof = { status: 'refund_exception', refundId: payment.refundId, providerId: payment.providerId }
    }
    return proof ? recordRefund(scope, current.id, payment.id, proof) : current
  }

  async function reconcile(scope, current) {
    const payment = current.payment
    if (current.stage === 'awaiting_acceptance' && current.acceptUntil <= now()) {
      current = atomic(scope, current.id, order => order.stage === 'awaiting_acceptance' && order.acceptUntil <= now()
        ? moved(order, 'rematch_pending', { payment: { ...order.payment, status: 'refund_requested', refundId: order.payment.id } })
        : order)
      return refund(scope, current)
    }
    if (['refund_requested', 'refund_pending', 'refund_exception'].includes(payment?.status)) return refund(scope, current)
    if (!gateway || !payment || payment.status !== 'pending') return current
    const shouldClose = current.stage === 'cancelled' || payment.expiresAt <= now()
    const result = shouldClose ? await gateway.close(current) : await gateway.query(current)
    if (result?.status === 'paid') {
      return refund(scope, recordPaid(scope, current.id, payment.id, {
        providerId: result.providerId, paidAt: result.paidAt, paidFen: result.paidFen
      }))
    }
    if (result?.status === 'closed') return recordClosed(scope, current.id, payment.id)
    return current
  }

  const saveSettlement = (scope, id, change) => atomic(scope, id, current => ({ ...current,
    settlement: { ...current.settlement, ...change } }))

  async function reconcileSettlement(scope, order) {
    if (!order.settlement || ['available', 'manual'].includes(order.settlement.status) ||
        (order.settlement.status === 'paid' && ['paid', 'manual'].includes(order.settlement.company.status))) return order
    if (mode === 'preview') return saveSettlement(scope, order.id, {
      status: 'paid', paidAt: now(), settlementDeductionFen: 0,
      company: { ...order.settlement.company, status: 'paid', expectedFen: order.allocation.companyFen, paidAt: now() }
    })
    try {
      if (order.settlement.status === 'processing') {
        let proof = await gateway.querySharing(order)
        if (!proof) {
          requireThat(order.settlement.withdrawUntil > now(), 409, 'SETTLEMENT_MANUAL', '本单已超过线上领取期限，请联系客服核对')
          const original = await gateway.query(order)
          requireThat(original.status === 'paid' && !original.refunded && original.providerId === order.payment.providerId,
            409, 'SETTLEMENT_MANUAL', '原付款单状态发生变化，请联系客服核对')
          const remainingFen = await gateway.remaining(order)
          requireThat(Number.isSafeInteger(remainingFen) && remainingFen >= order.allocation.runnerFen && remainingFen <= order.feeFen,
            409, 'SETTLEMENT_MANUAL', '本单待分资金不足以支付接单员应收金额，请联系客服核对')
          order = saveSettlement(scope, order.id, { settlementDeductionFen: order.feeFen - remainingFen,
            company: { ...order.settlement.company, expectedFen: remainingFen - order.allocation.runnerFen } })
          await gateway.addReceiver(order)
          proof = await gateway.share(order)
        }
        requireThat(proof.outOrderNo === order.settlement.outOrderNo, 400, 'PAYMENT_VERIFICATION_FAILED', '分账原单不匹配')
        order = saveSettlement(scope, order.id, { ...proof,
          reason: proof.status === 'manual' ? '微信未能分账，收益仍保留，请联系客服核对' : undefined,
          nextCheckAt: now() + minute,
          company: { ...order.settlement.company, status: proof.status === 'paid' ? 'processing' : 'held' } })
      }
      if (order.settlement.status === 'paid' && order.settlement.company.status === 'processing') {
        let proof
        if (order.settlement.company.expectedFen === 0) proof = { status: 'paid', paidAt: now() }
        else {
          proof = await gateway.querySharing(order, true)
          if (!proof) {
            requireThat(await gateway.remaining(order) === order.settlement.company.expectedFen, 409,
              'SETTLEMENT_MANUAL', '公司待解冻金额不一致，请核对微信资金账单')
            proof = await gateway.unfreeze(order)
          }
          requireThat(proof.outOrderNo === order.settlement.company.outOrderNo, 400,
            'PAYMENT_VERIFICATION_FAILED', '公司解冻原单不匹配')
        }
        order = saveSettlement(scope, order.id, { company: { ...order.settlement.company, ...proof }, nextCheckAt: now() + minute })
      }
    } catch (error) {
      const manual = ['SETTLEMENT_MANUAL', 'PAYMENT_VERIFICATION_FAILED', 'PAYMENT_NOT_READY', 'FEE_UNSUPPORTED'].includes(error.code) ||
        ['NO_AUTH', 'RULE_LIMIT', 'PARAM_ERROR', 'NOT_ENOUGH'].includes(error.channelCode)
      const attempts = (order.settlement.attempts || 0) + 1
      const issue = { ...(manual ? { status: 'manual' } : {}),
        reason: error.code === 'SETTLEMENT_MANUAL' ? error.message : manual
          ? '微信分账需要人工核对，收益仍保留，请联系客服' : '微信暂未确认，正在按原单核实，请稍后刷新',
        lastError: error.channelCode || error.code || 'CHANNEL_UNKNOWN' }
      order = saveSettlement(scope, order.id, { ...(order.settlement.status === 'paid'
        ? { company: { ...order.settlement.company, ...issue } } : issue),
      attempts, nextCheckAt: now() + Math.min(30, 2 ** Math.min(attempts, 5)) * minute })
      console.warn('sharing reconciliation', error.channelCode || error.code || error.name)
    }
    return order
  }

  function financial(actor, id, operation, input = {}) {
    return serialize(actor.scope, id, async () => {
      if (['withdraw', 'settlement'].includes(operation)) {
        let order = expire(actor.scope, id)
        requireThat(order?.settlement?.mode !== 'wallet', 409, 'WALLET_WITHDRAW_ONLY', '收益已计入钱包，请从钱包余额提现')
        requireThat(order && (operation === 'withdraw' ? actor.role !== 'sender' && order.runnerId === actor.id : belongs(actor, order)),
          404, 'ORDER_NOT_FOUND', '找不到该任务')
        requireThat(order.stage === 'completed' && order.payment?.status === 'paid' && order.settlement &&
          (mode === 'preview' || gateway?.direct), 409, 'WITHDRAW_NOT_AVAILABLE', '确认送达后才能申请领取收益')
        if (operation === 'withdraw') {
          requireThat(input.consent === true, 400, 'CONSENT_REQUIRED', '请确认同意将收款账号交由微信支付核对并接收本单收益')
          requireThat(mode === 'preview' || recipientMatches(actor, order), 403, 'RECIPIENT_MISMATCH', '收款账户不匹配')
          if (order.settlement.status === 'available') order = atomic(actor.scope, id, current => ({ ...current,
            settlement: { ...current.settlement, status: 'processing', consentAt: now(), consentVersion: 'personal-sharing-v1' } }))
        }
        return { order: view(actor, await reconcileSettlement(actor.scope, order)) }
      }
      let current = ownerOrder(actor, id)
      if (operation === 'cancel') {
        current = atomic(actor.scope, id, order => {
          if (order.stage === 'cancelled') return order
          if (!['matching', 'reserved', 'awaiting_acceptance', 'rematch_pending'].includes(order.stage)) throw conflict('接单后请使用问题反馈')
          let payment = order.payment
          if (payment?.status === 'paid') payment = { ...payment, status: 'refund_requested', refundId: payment.id }
          return moved(order, 'cancelled', { payment })
        })
        try { current = await reconcile(actor.scope, current) } catch (error) {
          if (!(error instanceof ApiError)) throw error
        }
        return { order: view(actor, current) }
      }
      if (operation === 'refresh') return { order: view(actor, await reconcile(actor.scope, current)) }
      if (current.stage === 'awaiting_acceptance') return { order: view(actor, current) }
      if (current.stage !== 'reserved' || current.reserveUntil <= now() + (mode === 'live' ? minute : 0)) throw conflict('锁单已到期或已失效，请刷新任务')
      requireThat(mode === 'preview' || gateway, 503, 'PAYMENT_NOT_READY', '当前微信收款渠道尚未开通')
      requireThat(!acceptanceOnly || current.acceptanceActorId === actor.id && current.runnerId === actor.id,
        403, 'ACCEPTANCE_ONLY', '当前体验环境仅开放本人专用验收单收款')
      if (mode === 'live') {
        const runner = runnerByActor(current.runnerId)
        requireThat(recipientMatches(runner, current) &&
          (current.preference === 'any' || runner.gender === current.preference),
          409, 'RECIPIENT_NOT_READY', '该接单员的收款资格已变更，请等待重新匹配')
      }
      if (!current.payment) current = atomic(actor.scope, id, order => {
        if (order.stage !== 'reserved' || order.reserveUntil <= now()) throw conflict()
        const payment = {
          id: randomBytes(16).toString('hex'), status: 'pending',
          channel: mode === 'preview' ? 'preview' : 'wechat', expiresAt: order.reserveUntil,
          ...(mode === 'live' ? { payerOpenId: actor.openId, account: gateway.account } : {})
        }
        store.set(actor.scope, 'paymentRoute', payment.id, { orderId: id })
        return { ...order, payment, ...(wallet ? { settlementMode: 'wallet' } : {}) }
      })
      if (mode === 'preview') return { order: view(actor, recordPaid(actor.scope, id, current.payment.id, {
        providerId: 'preview-' + current.payment.id, paidAt: now(), paidFen: current.feeFen
      })) }
      if (!current.payment.prepayId) {
        const paymentId = current.payment.id
        const prepayId = await gateway.create(current)
        current = atomic(actor.scope, id, order => {
          if (order.stage !== 'reserved' || order.payment?.id !== paymentId) throw conflict()
          return { ...order, payment: { ...order.payment, prepayId } }
        })
      }
      return { order: view(actor, current), clientParams: gateway.clientParams(current.payment.prepayId) }
    })
  }

  async function handleNotice(event, headers, raw) {
    requireThat(mode === 'live' && gateway, 503, 'PAYMENT_NOT_READY', '微信支付通知尚未配置')
    const notice = gateway.decodeNotice(event, headers, raw)
    const link = store.get(liveScope, 'paymentRoute', notice.tradeNo)
    requireThat(link, 400, 'PAYMENT_MISMATCH', '未找到支付单')
    // Notifications only perform synchronous validated transactions, never wait on network work.
    const order = lookup(liveScope, link.orderId)
    const archived = order.pastPayments?.find(entry => entry.payment.id === notice.tradeNo)
    if (archived) {
      const historical = { ...order, payment: archived.payment, recipient: archived.recipient }
      if (event === 'payment') {
        requireThat(gateway.validateTrade(historical, notice.data).providerId === archived.payment.providerId,
          400, 'PAYMENT_MISMATCH', '支付渠道单号不匹配')
      } else gateway.validateRefund(historical, notice.data, true)
      return
    }
    if (event === 'payment') {
      const proof = gateway.validateTrade(order, notice.data)
      recordPaid(liveScope, order.id, notice.tradeNo, {
        providerId: proof.providerId, paidAt: proof.paidAt, paidFen: proof.paidFen
      })
    } else {
      const proof = gateway.validateRefund(order, notice.data, true)
      recordRefund(liveScope, order.id, notice.tradeNo, proof)
    }
  }

  async function maintain() {
    if (mode !== 'live' || !gateway) return
    for (const order of store.pendingOrders(liveScope)) {
      if (order.settlement) {
        const current = expire(liveScope, order.id)
        if (current.settlement.status === 'available' || current.settlement.status === 'manual' ||
            current.settlement.nextCheckAt > now()) continue
        await serialize(liveScope, order.id, () => reconcileSettlement(liveScope, lookup(liveScope, order.id)))
        continue
      }
      if (order.stage === 'awaiting_acceptance' && order.acceptUntil > now()) continue
      await serialize(liveScope, order.id, async () => {
        try { await reconcile(liveScope, lookup(liveScope, order.id)) } catch (error) {
          console.warn('payment reconciliation', error.code || error.name)
        }
      })
    }
  }

  function canReadImage(actor, id, image) {
    if (image.owner === actor.id) return true
    if (image.purpose === 'avatar') return store.list(actor.scope, 'account').some(person => person.avatarId === id)
    return store.list(actor.scope, 'order').some(order => {
      const owner = actor.role !== 'runner' && order.ownerId === actor.id
      const runner = actor.role !== 'sender' && order.runnerId === actor.id && fulfillment.has(order.stage)
      return (owner || runner) && (order.images.includes(id) || order.deliveryImages.includes(id))
    })
  }

  function resolveFeedback(id, feedbackId, status) {
    requireThat(['处理中', '已处理'].includes(status), 400, 'INVALID_FEEDBACK_STATUS', '状态须为处理中或已处理')
    return atomic(liveScope, id, order => {
      const item = order.feedback.find(entry => entry.id === feedbackId)
      requireThat(item, 404, 'FEEDBACK_NOT_FOUND', '找不到反馈记录')
      return { ...order, feedback: order.feedback.map(entry => entry.id === feedbackId
        ? { ...entry, status, updatedAt: now() } : entry) }
    }).feedback.find(entry => entry.id === feedbackId)
  }

  return { create, createAcceptance, dashboard, detail, view, mutate, financial, handleNotice, maintain, canReadImage, resolveFeedback }
}
