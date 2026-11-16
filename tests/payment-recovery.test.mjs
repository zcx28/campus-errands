import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../server/store.mjs'
import { createOrders } from '../server/orders.mjs'
import { ApiError } from '../server/errors.mjs'

function fixture(t) {
  const store = openStore(':memory:')
  t.after(() => store.close())
  let clock = Date.parse('2026-11-16T06:00:00Z')
  const paidAt = clock, scope = 'live:fixture'
  const owner = { id: 'owner', name: '发单人', openId: 'owner-openid', role: 'member', scope }
  const rider = { id: 'rider', name: '接单员', openId: 'rider-openid', role: 'member', scope, canRun: true }
  // Only the provider boundary is mocked; assertions observe the public order service.
  const gateway = { direct: true, ready: true, account: { appId: 'wx0123456789abcdef', mchId: '10001' },
    assertAllocation() {}, async create() { return 'prepay' }, clientParams() { return {} },
    async query() { return { status: 'paid', providerId: 'tx-original', paidAt, paidFen: 100 } },
    decodeNotice(event, headers, raw) { return JSON.parse(raw) },
    validateTrade(order, data) { return data }, validateRefund(order, data) { return data }
  }
  const orders = createOrders(store, { mode: 'live', now: () => clock, gateway, liveScope: scope,
    runnerByActor: id => id === rider.id ? rider : null,
    points: { parcel: ['快递站'], takeaway: [], destinations: { 宿舍区: ['宿舍'] } } })
  const order = orders.create(owner, { requestId: 'recovery', kind: 'parcel', title: '恢复测试', feeFen: 100,
    dueAt: clock + 3600000, pickup: '快递站', destination: '宿舍', pickupCode: '001' })
  orders.mutate(rider, order.id, 'reserve', {})
  const notice = (event, data) => orders.handleNotice(event, {}, Buffer.from(JSON.stringify({
    tradeNo: orders.detail(owner, order.id).payment.id, data
  })))
  return { orders, gateway, owner, order, notice, advance(ms) { clock += ms } }
}

test('the background maintainer recovers a missing payment callback while the reservation is still valid', async t => {
  const f = fixture(t)
  await f.orders.financial(f.owner, f.order.id, 'pay')
  assert.equal(f.orders.detail(f.owner, f.order.id).stage, 'reserved')
  await f.orders.maintain()
  assert.equal(f.orders.detail(f.owner, f.order.id).stage, 'awaiting_acceptance')
})

test('a payment notice completes without waiting for a blocked prepay response and cannot be overwritten', async t => {
  const f = fixture(t)
  let release
  f.gateway.create = () => new Promise(resolve => { release = resolve })
  const paying = f.orders.financial(f.owner, f.order.id, 'pay').catch(error => error)
  await new Promise(setImmediate)
  let finished = false
  const notified = f.notice('payment', { providerId: 'tx-original', paidAt: Date.parse('2026-11-16T06:00:00Z'), paidFen: 100 })
    .then(() => { finished = true })
  await new Promise(setImmediate)
  const independent = finished
  release('prepay')
  await paying
  await notified
  assert.equal(independent, true, 'notification must not wait for the network gate')
  assert.equal(f.orders.detail(f.owner, f.order.id).stage, 'awaiting_acceptance')
})

test('a successful refund notice during a query preserves the rematch and returns the current order', async t => {
  const f = fixture(t)
  await f.orders.financial(f.owner, f.order.id, 'pay')
  await f.orders.financial(f.owner, f.order.id, 'refresh')
  f.advance(11 * 60000)
  const paymentId = f.orders.detail(f.owner, f.order.id).payment.id
  let release
  f.gateway.queryRefund = () => new Promise(resolve => { release = resolve })
  const refreshing = f.orders.financial(f.owner, f.order.id, 'refresh').catch(error => error)
  await new Promise(setImmediate)
  let finished = false
  const notified = f.notice('refund', { status: 'refunded', refundId: paymentId,
    providerId: 'tx-original', refundedAt: Date.parse('2026-11-16T06:11:00Z') }).then(() => { finished = true })
  await new Promise(setImmediate)
  const independent = finished
  release({ status: 'refund_pending', refundId: paymentId, providerId: 'tx-original' })
  const result = await refreshing
  await notified
  assert.equal(independent, true)
  assert.equal(result.order?.stage, 'matching', 'stale refund query must not fail or restore an archived payment')
  assert.equal(f.orders.detail(f.owner, f.order.id).stage, 'matching')
})

test('a minute of unknown refund queries retries the original refund, but not a definitive query rejection', async t => {
  for (const channelCode of [undefined, 'NO_AUTH']) {
    const f = fixture(t), attempts = []
    await f.orders.financial(f.owner, f.order.id, 'pay')
    await f.orders.financial(f.owner, f.order.id, 'refresh')
    let unavailable = false
    f.gateway.queryRefund = async () => {
      if (!unavailable) return null
      throw Object.assign(new ApiError(502, 'PAYMENT_CHANNEL_UNAVAILABLE', 'fixture'), { channelCode })
    }
    f.gateway.refund = async order => {
      const { refundId, providerId } = order.payment
      attempts.push({ refundId, providerId, total: order.feeFen })
      if (attempts.length === 1) throw new ApiError(502, 'PAYMENT_CHANNEL_UNAVAILABLE', 'fixture')
      return { refundId, providerId, status: 'refund_pending' }
    }
    await f.orders.financial(f.owner, f.order.id, 'cancel')
    unavailable = true
    const refresh = () => f.orders.financial(f.owner, f.order.id, 'refresh')
    await assert.rejects(refresh(), { code: 'PAYMENT_CHANNEL_UNAVAILABLE' })
    f.advance(59_999)
    await assert.rejects(refresh(), { code: 'PAYMENT_CHANNEL_UNAVAILABLE' })
    assert.equal(attempts.length, 1)
    f.advance(1)
    if (channelCode) {
      await assert.rejects(refresh(), { code: 'PAYMENT_CHANNEL_UNAVAILABLE' })
      assert.equal(attempts.length, 1)
    } else {
      assert.equal((await refresh()).order.payment.status, 'refund_pending')
      assert.equal(attempts.length, 2)
      assert.deepEqual(attempts[1], attempts[0])
    }
  }
})
