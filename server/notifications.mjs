import { createHash } from 'node:crypto'
import { requireThat } from './errors.mjs'

const outboxKind = 'notificationOutbox'
const maxAttempts = 3
const retryDelay = 30_000
const eventRecipients = {
  reserved: 'ownerId', awaiting_acceptance: 'runnerId', accepted: 'ownerId',
  delivering: 'ownerId', delivered: 'ownerId', completed: 'runnerId', cancelled: 'runnerId'
}
const labels = {
  reserved: '待付款', awaiting_acceptance: '待接单', accepted: '已接单',
  delivering: '配送中', delivered: '已送达', completed: '已完成', cancelled: '已取消'
}
const fieldTypes = { title: ['thing'], status: ['phrase', 'thing'], time: ['time', 'date'], fee: ['amount'] }
const digest = value => createHash('sha256').update(value).digest('hex')
const shorten = (value, length) => [...String(value).replace(/[\p{Cc}\p{Cs}]/gu, ' ')].slice(0, length).join('')

function templateConfig(raw) {
  if (!raw) return null
  try {
    const config = JSON.parse(raw)
    if (!/^[\w-]{1,200}$/.test(config?.templateId || '') || !config.fields ||
      typeof config.fields !== 'object' || Array.isArray(config.fields)) return null
    const entries = Object.entries(config.fields)
    if (!entries.length || entries.length > 5 || !entries.every(([key, meaning]) => {
      const type = /^(thing|phrase|time|date|amount)\d+$/.exec(key)?.[1]
      return fieldTypes[meaning]?.includes(type)
    })) return null
    return config
  } catch { return null }
}

function templateData(config, order, event) {
  const time = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(new Date(event.at)).replaceAll('/', '-')
  const values = { title: order.title, status: labels[event.stage], time, fee: '¥' + (order.feeFen / 100).toFixed(2) }
  return Object.fromEntries(Object.entries(config.fields).map(([key, meaning]) => [key, {
    value: meaning === 'title' ? shorten(values[meaning], 20) : values[meaning]
  }]))
}

export function createNotifications(store, { mode, env, now = Date.now, request = fetch }) {
  const scope = 'live:' + (env.WECHAT_APP_ID || '')
  const config = templateConfig(env.CAMPUS_WECHAT_SUBSCRIBE_JSON)
  const ready = mode === 'live' && !!config && /^wx[\da-f]{16}$/i.test(env.WECHAT_APP_ID || '') && !!env.WECHAT_APP_SECRET
  const controller = new AbortController()
  let closed = false
  let running = null
  let timer = null
  let token = null

  function subscription(actorScope, id) {
    const saved = store.get(actorScope, 'subscription', id)
    return saved?.templateId === (config?.templateId || '') ? saved : {
      enabled: false, templateId: config?.templateId || '', remaining: 0
    }
  }

  function settings(actor) {
    const saved = subscription(actor.scope, actor.id)
    return {
      enabled: saved.enabled === true, ready: mode === 'preview' || ready, preview: mode === 'preview',
      templateId: config?.templateId || '', remaining: saved.remaining || 0,
      ...(saved.lastError ? { lastError: saved.lastError } : {})
    }
  }

  function update(actor, input) {
    requireThat(input && typeof input.enabled === 'boolean', 400, 'INVALID_SUBSCRIPTION', '请选择是否接收通知')
    requireThat(mode === 'preview' || ((!input.enabled || ready) && actor.scope === scope),
      503, 'NOTIFICATIONS_NOT_READY', '微信通知模板尚未配置')
    store.transaction(() => {
      const saved = subscription(actor.scope, actor.id)
      let remaining = saved.remaining || 0
      if (input.enabled && mode === 'live') {
        const account = store.get(actor.scope, 'account', actor.id)
        requireThat(/^[\w-]{1,128}$/.test(account?.openId || '') && input.accepted === true && input.templateId === config.templateId &&
          typeof input.grantId === 'string' && /^[\w-]{1,128}$/.test(input.grantId),
        400, 'SUBSCRIPTION_REQUIRED', '请先在微信中允许本次通知订阅')
        const grantId = digest(actor.id + ':' + config.templateId + ':' + input.grantId)
        if (!store.get(actor.scope, 'subscriptionGrant', grantId)) {
          store.set(actor.scope, 'subscriptionGrant', grantId, { actorId: actor.id, templateId: config.templateId, at: now() })
          remaining++
        }
      }
      store.set(actor.scope, 'subscription', actor.id, {
        ...saved, enabled: input.enabled, remaining, lastError: null, updatedAt: now()
      })
    })
    return settings(actor)
  }

  function enqueue(actorScope, order) {
    if (!ready || closed || actorScope !== scope) return false
    try {
      const event = order.events?.at(-1)
      const recipient = event && order[eventRecipients[event.stage]]
      if (!recipient || order.ownerId === order.runnerId) return false
      const account = store.get(scope, 'account', recipient)
      if (!/^[\w-]{1,128}$/.test(account?.openId || '')) return false
      const id = digest(order.id + ':' + order.events.length + ':' + recipient)
      if (store.get(scope, outboxKind, id)) return false
      const saved = subscription(scope, recipient)
      const allowed = saved.enabled === true && saved.remaining > 0
      store.set(scope, outboxKind, id, {
        id, recipient, templateId: config.templateId, orderId: order.id, eventIndex: order.events.length,
        stage: event.stage, page: 'pages/order/index?id=' + encodeURIComponent(order.id),
        data: templateData(config, order, event), createdAt: event.at, nextAttemptAt: now(), attempts: 0,
        status: allowed ? 'pending' : 'skipped', lastError: allowed ? null : 'NOT_SUBSCRIBED'
      })
      return true
    } catch {
      console.warn('notification enqueue failed')
      return false
    }
  }

  async function accessToken() {
    if (token?.expiresAt > now()) return token.value
    const response = await request('https://api.weixin.qq.com/cgi-bin/stable_token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant_type: 'client_credential', appid: env.WECHAT_APP_ID,
        secret: env.WECHAT_APP_SECRET, force_refresh: false })
    })
    const data = await response.json()
    if (!response.ok || data.errcode || typeof data.access_token !== 'string' || !data.access_token ||
      !Number.isFinite(data.expires_in) || data.expires_in <= 0) throw new Error('TOKEN_UNAVAILABLE')
    token = { value: data.access_token, expiresAt: now() + Math.max(0, data.expires_in * 1000 - 60_000) }
    return token.value
  }

  function finish(id, status, error, retry = false) {
    store.transaction(() => {
      const job = store.get(scope, outboxKind, id)
      const saved = subscription(scope, job.recipient)
      const restore = job.creditHeld && !['sent', 'unknown'].includes(status)
      const refused = error === 'WECHAT_43101'
      store.set(scope, 'subscription', job.recipient, {
        ...saved, enabled: refused ? false : saved.enabled,
        remaining: refused ? 0 : (saved.remaining || 0) + (restore && job.templateId === saved.templateId ? 1 : 0),
        lastError: error ? (status === 'unknown' ? '上次通知发送结果待核实' : '通知发送失败，请稍后重新订阅') : null,
        updatedAt: now()
      })
      store.set(scope, outboxKind, id, {
        ...job, status: retry && job.attempts < maxAttempts ? 'retry' : status, lastError: error,
        creditHeld: false, nextAttemptAt: now() + retryDelay * Math.max(1, job.attempts), updatedAt: now()
      })
    })
  }

  function claim(id) {
    return store.transaction(() => {
      const job = store.get(scope, outboxKind, id)
      const saved = subscription(scope, job.recipient)
      const account = store.get(scope, 'account', job.recipient)
      if (!saved.enabled || saved.remaining < 1 || saved.templateId !== job.templateId || !account?.openId) {
        store.set(scope, outboxKind, id, { ...job, status: 'skipped', lastError: 'NOT_SUBSCRIBED', updatedAt: now() })
        return null
      }
      store.set(scope, 'subscription', job.recipient, { ...saved, remaining: saved.remaining - 1 })
      const sending = { ...job, status: 'sending', creditHeld: true, attempts: job.attempts + 1, updatedAt: now() }
      store.set(scope, outboxKind, id, sending)
      return { ...sending, openId: account.openId }
    })
  }

  async function drain() {
    const jobs = store.list(scope, outboxKind).sort((a, b) =>
      a.createdAt - b.createdAt || a.eventIndex - b.eventIndex || a.id.localeCompare(b.id))
    for (const job of jobs) {
      if (closed) break
      // A prior process may have sent this message before stopping. Avoid a duplicate.
      if (job.status === 'sending') { finish(job.id, 'unknown', 'RESULT_UNKNOWN'); continue }
      if (!['pending', 'retry'].includes(job.status) || job.nextAttemptAt > now()) continue
      if (job.templateId !== config.templateId) {
        store.set(scope, outboxKind, job.id, { ...job, status: 'skipped', lastError: 'TEMPLATE_CHANGED' })
        continue
      }
      const saved = subscription(scope, job.recipient)
      if (!saved.enabled || saved.remaining < 1) {
        store.set(scope, outboxKind, job.id, { ...job, status: 'skipped', lastError: 'NOT_SUBSCRIBED', updatedAt: now() })
        continue
      }
      let credential
      try { credential = await accessToken() } catch {
        store.set(scope, outboxKind, job.id, { ...job, attempts: job.attempts + 1 })
        finish(job.id, 'failed', 'TOKEN_UNAVAILABLE', true)
        continue
      }
      if (closed) break
      const sending = claim(job.id)
      if (!sending) continue
      let response, data
      try {
        response = await request('https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=' + encodeURIComponent(credential), {
          method: 'POST', redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ touser: sending.openId, template_id: config.templateId,
            page: sending.page, data: sending.data, miniprogram_state: 'formal', lang: 'zh_CN' })
        })
        data = await response.json()
      } catch {
        finish(job.id, 'unknown', 'RESULT_UNKNOWN')
        continue
      }
      if (response.ok && data?.errcode === 0) { finish(job.id, 'sent', null); continue }
      if (!Number.isInteger(data?.errcode) || data.errcode === 0) {
        finish(job.id, 'unknown', 'RESULT_UNKNOWN')
        continue
      }
      const tokenRejected = [40001, 40014, 42001].includes(data.errcode)
      if (tokenRejected) token = null
      finish(job.id, 'failed', 'WECHAT_' + data.errcode, tokenRejected || data.errcode === -1)
    }
  }

  function schedule(delay = 0) {
    if (closed || !ready || (timer && delay > 0)) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      flush()
    }, delay)
    timer.unref()
  }

  function flush() {
    if (closed || !ready) return Promise.resolve()
    if (running) return running
    clearTimeout(timer)
    timer = null
    running = drain().catch(() => { console.warn('notification delivery failed') }).finally(() => {
      running = null
      schedule(retryDelay)
    })
    return running
  }

  function close() {
    closed = true
    clearTimeout(timer)
    timer = null
    controller.abort()
    return running || Promise.resolve()
  }

  schedule(retryDelay)
  return { settings, update, enqueue, schedule, flush, close }
}
