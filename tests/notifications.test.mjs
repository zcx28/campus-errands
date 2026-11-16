import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openStore } from '../server/store.mjs'
import { createNotifications } from '../server/notifications.mjs'

const template = { templateId: 'fixture-order-template', fields: {
  thing1: 'title', phrase2: 'status', time3: 'time', amount4: 'fee'
} }
const env = {
  WECHAT_APP_ID: 'wx0123456789abcdef', WECHAT_APP_SECRET: 'fixture-secret',
  CAMPUS_WECHAT_SUBSCRIBE_JSON: JSON.stringify(template)
}
const scope = 'live:' + env.WECHAT_APP_ID
const member = id => ({ id, scope, name: id, mode: 'live', role: 'member', canRun: true })
const owner = member('owner'), runner = member('runner')
const order = (stage, eventIndex = 1, overrides = {}) => ({
  id: 'a'.repeat(32), title: '很长的快递任务标题'.repeat(4), feeFen: 390,
  ownerId: owner.id, runnerId: runner.id, stage,
  events: Array.from({ length: eventIndex }, () => ({ stage, at: Date.parse('2026-11-16T05:23:00Z') })),
  ...overrides
})

function fixture(t, options = {}) {
  const store = openStore(options.filename || ':memory:')
  let clock = Date.parse('2026-11-16T05:24:00Z')
  const calls = []
  const request = async (url, settings) => {
    const path = new URL(url).pathname
    const body = JSON.parse(settings.body)
    calls.push({ url, path, body })
    assert.equal(new URL(url).origin, 'https://api.weixin.qq.com')
    assert.equal(settings.method, 'POST')
    assert.equal(settings.redirect, 'error')
    assert.ok(settings.signal instanceof AbortSignal)
    if (options.request) return options.request(path, body, calls.length)
    if (path === '/cgi-bin/stable_token') {
      assert.deepEqual(body, { grant_type: 'client_credential', appid: env.WECHAT_APP_ID,
        secret: env.WECHAT_APP_SECRET, force_refresh: false })
      return Response.json({ access_token: 'fixture-token', expires_in: 7200 })
    }
    assert.equal(path, '/cgi-bin/message/subscribe/send')
    assert.equal(new URL(url).searchParams.get('access_token'), 'fixture-token')
    return Response.json({ errcode: 0, errmsg: 'ok' })
  }
  for (const actor of [owner, runner]) {
    if (!store.get(scope, 'account', actor.id)) store.set(scope, 'account', actor.id, {
      name: actor.name, openId: actor.id + '-private-openid'
    })
  }
  const notifications = createNotifications(store, {
    mode: options.mode || 'live', env: options.env || env, now: () => clock, request
  })
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await notifications.close()
    store.close()
  }
  t.after(close)
  const grant = (actor = owner, grantId = 'grant-one') => notifications.update(actor, {
    enabled: true, accepted: true, templateId: template.templateId, grantId
  })
  return { store, notifications, calls, grant, close, advance: ms => { clock += ms } }
}

test('preview saves the toggle without calling WeChat, and live waits for a configured template', async t => {
  const preview = fixture(t, { mode: 'preview', env: {} })
  assert.equal(preview.notifications.settings(owner).preview, true)
  assert.equal(preview.notifications.update(owner, { enabled: true }).enabled, true)
  assert.equal(preview.notifications.settings(owner).enabled, true)
  assert.equal(preview.notifications.update(owner, { enabled: false }).enabled, false)
  preview.notifications.enqueue(scope, order('reserved'))
  await preview.notifications.flush()
  assert.equal(preview.calls.length, 0)
  const live = fixture(t, { env: { ...env, CAMPUS_WECHAT_SUBSCRIBE_JSON: '' } })
  assert.equal(live.notifications.settings(owner).ready, false)
  assert.throws(() => live.grant(), { code: 'NOTIFICATIONS_NOT_READY' })
  assert.equal(live.notifications.update(owner, { enabled: false }).enabled, false)
  await live.notifications.flush()
  assert.equal(live.calls.length, 0)
})

test('native acceptance grants one credit per grant and disabling prevents queued delivery', async t => {
  const f = fixture(t)
  assert.throws(() => f.notifications.update(owner, { enabled: true }), { code: 'SUBSCRIPTION_REQUIRED' })
  assert.throws(() => f.notifications.update(owner, {
    enabled: true, accepted: true, templateId: 'foreign-template', grantId: 'grant-one'
  }), { code: 'SUBSCRIPTION_REQUIRED' })
  assert.equal(f.grant().remaining, 1)
  assert.equal(f.grant().remaining, 1)
  f.store.transaction(() => { assert.equal(f.notifications.enqueue(scope, order('reserved')), true) })
  f.notifications.update(owner, { enabled: false })
  await f.notifications.flush()
  assert.equal(f.calls.length, 0)
  assert.equal(f.notifications.settings(owner).remaining, 1)
  assert.equal(f.grant().remaining, 1)
  await f.notifications.flush()
  assert.equal(f.calls.length, 0)
})

test('each order event reaches its counterparty once with template-compatible data and a detail link', async t => {
  const f = fixture(t)
  for (let i = 0; i < 6; i++) { f.grant(owner, 'owner-' + i); f.grant(runner, 'runner-' + i) }
  const stages = ['reserved', 'awaiting_acceptance', 'accepted', 'delivering', 'delivered', 'completed', 'cancelled']
  for (const [index, stage] of stages.entries()) {
    const current = order(stage, index + 1)
    f.store.transaction(() => {
      assert.equal(f.notifications.enqueue(scope, current), true)
      assert.equal(f.notifications.enqueue(scope, current), false)
    })
  }
  assert.equal(f.notifications.enqueue(scope, order('reserved', 8, { runnerId: owner.id })), false)
  assert.equal(f.notifications.enqueue('live:other-app', order('reserved', 9)), false)
  const first = f.notifications.flush()
  assert.equal(f.notifications.flush(), first)
  await first
  const sent = f.calls.filter(call => call.path.endsWith('/subscribe/send'))
  assert.equal(sent.length, 7)
  assert.deepEqual(sent.map(call => call.body.touser), [
    'owner-private-openid', 'runner-private-openid', 'owner-private-openid',
    'owner-private-openid', 'owner-private-openid', 'runner-private-openid', 'runner-private-openid'
  ])
  assert.equal([...sent[0].body.data.thing1.value].length, 20)
  assert.equal(sent[0].body.data.phrase2.value, '待付款')
  assert.equal(sent[0].body.data.time3.value, '2026-11-16 13:23')
  assert.equal(sent[0].body.data.amount4.value, '¥3.90')
  assert.equal(sent[0].body.template_id, template.templateId)
  assert.equal(sent[0].body.page, 'pages/order/index?id=' + 'a'.repeat(32))
  assert.equal(sent[0].body.miniprogram_state, 'formal')
  assert.equal(f.notifications.settings(owner).remaining, 2)
  assert.equal(f.notifications.settings(runner).remaining, 3)
  assert.equal(f.calls.filter(call => call.path.endsWith('/stable_token')).length, 1)
  await f.notifications.flush()
  assert.equal(f.calls.filter(call => call.path.endsWith('/subscribe/send')).length, 7)
  const persisted = JSON.stringify(f.store.list(scope, 'notificationOutbox'))
  assert.equal(persisted.includes('fixture-token'), false)
  assert.equal(persisted.includes('fixture-secret'), false)
})

test('explicit transient rejection retries finitely without consuming extra credits', async t => {
  let sends = 0
  const f = fixture(t, { request: async path => {
    if (path.endsWith('/stable_token')) return Response.json({ access_token: 'fixture-token', expires_in: 7200 })
    sends++
    return Response.json({ errcode: -1, errmsg: 'untrusted provider text with fixture-token' })
  } })
  f.grant()
  f.notifications.enqueue(scope, order('reserved'))
  for (let i = 0; i < 5; i++) {
    await f.notifications.flush()
    f.advance(120_000)
  }
  assert.equal(sends, 3)
  assert.equal(f.notifications.settings(owner).remaining, 1)
  const [job] = f.store.list(scope, 'notificationOutbox')
  assert.equal(job.status, 'failed')
  assert.equal(job.lastError, 'WECHAT_-1')
  assert.equal(JSON.stringify(job).includes('fixture-token'), false)
})

test('token rejection refreshes the token and explicit subscription refusal stops delivery', async t => {
  let sends = 0, tokens = 0
  const f = fixture(t, { request: async path => {
    if (path.endsWith('/stable_token')) {
      tokens++
      return Response.json({ access_token: 'fixture-token', expires_in: 7200 })
    }
    sends++
    return Response.json({ errcode: sends === 1 ? 40014 : sends === 2 ? 0 : 43101 })
  } })
  f.grant()
  f.notifications.enqueue(scope, order('reserved'))
  await f.notifications.flush()
  assert.equal(f.notifications.settings(owner).remaining, 1)
  f.advance(30_000)
  await f.notifications.flush()
  assert.equal(tokens, 2)
  assert.equal(sends, 2)
  assert.equal(f.notifications.settings(owner).remaining, 0)
  f.grant(owner, 'second-grant')
  f.notifications.enqueue(scope, order('accepted', 2))
  await f.notifications.flush()
  assert.equal(f.notifications.settings(owner).enabled, false)
  assert.equal(f.notifications.settings(owner).remaining, 0)
  f.advance(120_000)
  await f.notifications.flush()
  assert.equal(sends, 3)
})

test('orders can roll back their outbox and disabling during token acquisition prevents a send', async t => {
  const requested = Promise.withResolvers(), release = Promise.withResolvers()
  const f = fixture(t, { request: async path => {
    assert.ok(path.endsWith('/stable_token'))
    requested.resolve()
    await release.promise
    return Response.json({ access_token: 'fixture-token', expires_in: 7200 })
  } })
  f.grant()
  assert.throws(() => f.store.transaction(() => {
    f.notifications.enqueue(scope, order('reserved'))
    throw new Error('order transaction rejected')
  }))
  assert.equal(f.store.list(scope, 'notificationOutbox').length, 0)
  f.notifications.enqueue(scope, order('reserved'))
  f.notifications.schedule()
  await requested.promise
  f.notifications.update(owner, { enabled: false })
  release.resolve()
  await f.notifications.flush()
  assert.equal(f.notifications.settings(owner).remaining, 1)
  assert.equal(f.calls.length, 1)
  assert.equal(f.store.list(scope, 'notificationOutbox')[0].status, 'skipped')
})

test('an uncertain send is traceable and never retried, including after restart', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'campus-notifications-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const filename = join(directory, 'test.sqlite')
  let sends = 0
  const f = fixture(t, { filename, request: async path => {
    if (path.endsWith('/stable_token')) return Response.json({ access_token: 'fixture-token', expires_in: 7200 })
    sends++
    throw new Error('network closed after request with fixture-secret and fixture-token')
  } })
  f.grant()
  f.notifications.enqueue(scope, order('reserved'))
  await f.notifications.flush()
  assert.equal(sends, 1)
  assert.equal(f.notifications.settings(owner).remaining, 0)
  assert.equal(f.store.list(scope, 'notificationOutbox')[0].status, 'unknown')
  f.advance(600_000)
  await f.notifications.flush()
  assert.equal(sends, 1)
  await f.close()
  const restored = fixture(t, { filename })
  assert.equal(restored.grant().remaining, 0)
  await restored.notifications.flush()
  assert.equal(restored.calls.length, 0)
  assert.equal(restored.store.list(scope, 'notificationOutbox')[0].status, 'unknown')
})

test('pending jobs persist and a previous sending job becomes unknown after restart', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'campus-notifications-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const filename = join(directory, 'test.sqlite')
  const f = fixture(t, { filename })
  f.grant(owner, 'grant-one')
  f.grant(owner, 'grant-two')
  f.notifications.enqueue(scope, order('reserved', 1))
  f.notifications.enqueue(scope, order('accepted', 2))
  const [interrupted] = f.store.list(scope, 'notificationOutbox')
  f.store.set(scope, 'notificationOutbox', interrupted.id, { ...interrupted, status: 'sending', creditHeld: true, attempts: 1 })
  const saved = f.store.get(scope, 'subscription', owner.id)
  f.store.set(scope, 'subscription', owner.id, { ...saved, remaining: saved.remaining - 1 })
  await f.close()
  const restored = fixture(t, { filename })
  await restored.notifications.flush()
  assert.deepEqual(restored.store.list(scope, 'notificationOutbox').map(job => job.status).sort(), ['sent', 'unknown'])
  assert.equal(restored.notifications.settings(owner).remaining, 0)
  assert.equal(restored.calls.filter(call => call.path.endsWith('/subscribe/send')).length, 1)
})
