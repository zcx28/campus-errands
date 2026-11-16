import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from '../server/index.mjs'

test('live accounts and subscriptions work without payments while reservations stay blocked', async t => {
  const templateId = 'fixture-order-template'
  const env = {
    WECHAT_APP_ID: 'wx0123456789abcdef', WECHAT_APP_SECRET: 'fixture-only',
    CAMPUS_POINTS_JSON: JSON.stringify({
      parcel: ['校园快递服务站'], takeaway: ['南门外卖架'], destinations: { 宿舍区: ['荔园 3 栋楼下'] }
    }),
    CAMPUS_RUNNERS_JSON: JSON.stringify({
      runner: { approved: true, payEnabled: true, subMchId: '10002' }
    }),
    CAMPUS_WECHAT_SUBSCRIBE_JSON: JSON.stringify({
      templateId, fields: { thing6: 'title', phrase3: 'status', time8: 'time', amount4: 'fee' }
    })
  }
  let loginCalls = 0
  const request = async input => {
    const url = new URL(input)
    assert.equal(url.origin, 'https://api.weixin.qq.com')
    assert.equal(url.pathname, '/sns/jscode2session')
    loginCalls++
    return Response.json({ openid: url.searchParams.get('js_code') })
  }
  const server = createServer({ mode: 'live', filename: ':memory:', env, request })
  t.after(() => new Promise(resolve => server.close(resolve)))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  async function api(path, token, body) {
    const response = await fetch(base + '/api' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + (token || ''), 'X-Campus-Role': 'member', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: response.status, data: await response.json() }
  }
  assert.deepEqual((await api('/health')).data, { ok: true, mode: 'live', wechatPayments: false })
  const owner = (await api('/session', null, { code: 'owner', member: true })).data.token
  const runner = (await api('/session', null, { code: 'runner', member: true })).data.token
  const profile = await api('/profile', owner, { name: '  同一个校园账户  ' })
  assert.equal(profile.status, 200)
  assert.equal(profile.data.user.name, '同一个校园账户')
  assert.equal(profile.data.user.openId, undefined)
  assert.equal((await api('/profile', owner)).data.user.name, '同一个校园账户')
  const before = await api('/notification-settings', owner)
  assert.equal(before.data.ready, true)
  assert.equal(before.data.enabled, false)
  const enabled = await api('/notification-settings', owner, {
    enabled: true, accepted: true, templateId, grantId: 'grant-once'
  })
  assert.equal(enabled.status, 200)
  assert.equal(enabled.data.enabled, true)
  assert.equal(enabled.data.remaining, 1)
  const created = await api('/orders', owner, {
    requestId: 'no-payments', kind: 'parcel', title: '代取快递', pickupCode: '0012',
    pickup: '校园快递服务站', destination: '荔园 3 栋楼下', dueAt: Date.now() + 3600_000, feeFen: 390
  })
  assert.equal(created.status, 201)
  const dashboard = await api('/dashboard', runner)
  assert.equal(dashboard.status, 200)
  assert.equal(dashboard.data.user.canRun, true)
  assert.equal(dashboard.data.paymentAvailable, false)
  assert.equal(dashboard.data.hall[0].id, created.data.order.id)
  assert.equal(dashboard.data.hall[0].canReserve, false)
  const detail = await api('/orders/' + created.data.order.id, runner)
  assert.equal(detail.status, 200)
  assert.equal(detail.data.order.canReserve, false)
  const reserved = await api('/orders/' + created.data.order.id + '/reserve', runner, {})
  assert.equal(reserved.status, 403)
  assert.equal(reserved.data.code, 'RUNNER_INELIGIBLE')
  assert.equal((await api('/orders/' + created.data.order.id, owner)).data.order.stage, 'matching')
  assert.equal(loginCalls, 2)

  const injected = createServer({ mode: 'live', filename: ':memory:', env, request,
    gateway: { account: { appId: env.WECHAT_APP_ID, spMchId: '10001' } }
  })
  t.after(() => new Promise(resolve => injected.close(resolve)))
  await new Promise(resolve => injected.listen(0, '127.0.0.1', resolve))
  const health = await fetch('http://127.0.0.1:' + injected.address().port + '/api/health')
  assert.equal((await health.json()).wechatPayments, true)
})
