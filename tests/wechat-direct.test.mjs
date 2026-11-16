import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, generateKeyPairSync, sign, verify } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWechatPay } from '../server/wechat-pay.mjs'
import { createOrders } from '../server/orders.mjs'
import { openStore } from '../server/store.mjs'

function fixture(t, handler, settings = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'campus-direct-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const wechat = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const write = (name, value) => {
    const file = join(directory, name)
    writeFileSync(file, value, { mode: 0o600 })
    return file
  }
  const now = () => Date.parse('2026-11-16T06:00:00Z')
  const env = {
    CAMPUS_WECHAT_PAY: 'direct_v3', WECHAT_APP_ID: 'wx0123456789abcdef',
    WECHAT_PAY_MCH_ID: '10001', WECHAT_PAY_MERCHANT_SERIAL: 'AB12',
    WECHAT_PAY_PUBLIC_KEY_ID: 'PUB_KEY_ID_FIXTURE', WECHAT_PAY_NOTIFY_ORIGIN: 'https://campus.example/campus',
    WECHAT_PAY_PRIVATE_KEY_FILE: write('merchant.pem', merchant.privateKey.export({ type: 'pkcs8', format: 'pem' })),
    WECHAT_PAY_PUBLIC_KEY_FILE: write('wechat.pem', wechat.publicKey.export({ type: 'spki', format: 'pem' })),
    WECHAT_PAY_API_V3_KEY_FILE: write('apiv3', '1'.repeat(32)),
    CAMPUS_PAYMENTS_ENABLED: 'true', CAMPUS_PROFIT_SHARING_MAX_BPS: '9000',
    ...settings
  }
  const signed = (value, status = 200) => {
    const body = JSON.stringify(value), timestamp = String(now() / 1000), nonce = 'fixture-nonce'
    return new Response(body, { status, headers: {
      'Wechatpay-Timestamp': timestamp, 'Wechatpay-Nonce': nonce, 'Wechatpay-Serial': env.WECHAT_PAY_PUBLIC_KEY_ID,
      'Wechatpay-Signature': sign('RSA-SHA256', Buffer.from(`${timestamp}\n${nonce}\n${body}\n`), wechat.privateKey).toString('base64'),
      'Request-ID': 'fixture-request'
    } })
  }
  const request = async (input, options) => {
    const url = new URL(input)
    assert.ok(['https://api.mch.weixin.qq.com', 'https://api2.mch.weixin.qq.com'].includes(url.origin))
    const auth = Object.fromEntries([...options.headers.Authorization.matchAll(/(\w+)="([^"]+)"/g)].map(match => match.slice(1)))
    assert.equal(auth.mchid, '10001')
    const bytes = [options.method, url.pathname + url.search, auth.timestamp, auth.nonce_str, options.body || '', ''].join('\n')
    assert.ok(verify('RSA-SHA256', Buffer.from(bytes), merchant.publicKey, Buffer.from(auth.signature, 'base64')))
    return handler({ url, method: options.method, body: options.body && JSON.parse(options.body), signed })
  }
  const gateway = createWechatPay({ env, now, request })
  const order = {
    id: 'a'.repeat(32), kind: 'parcel', feeFen: 100, allocation: { companyFen: 10, runnerFen: 90 },
    recipient: { openId: 'rider-openid', displayName: '接单员' },
    payment: { id: 'b'.repeat(32), account: gateway.account, payerOpenId: 'payer-openid', expiresAt: now() + 600000 }
  }
  return { gateway, order, env, now, merchant, wechat, signed, request }
}

test('ordinary merchant signs a 1 yuan sharing payment and verifies its original payer and amount', async t => {
  let transaction
  const { gateway, order, now } = fixture(t, ({ url, method, body, signed }) => {
    if (method === 'POST') {
      assert.equal(url.pathname, '/v3/pay/transactions/jsapi')
      assert.equal(body.appid, 'wx0123456789abcdef')
      assert.equal(body.mchid, '10001')
      assert.equal(body.sp_mchid, undefined)
      assert.deepEqual(body.payer, { openid: 'payer-openid' })
      assert.deepEqual(body.amount, { total: 100, currency: 'CNY' })
      assert.deepEqual(body.settle_info, { profit_sharing: true })
      assert.equal(body.notify_url, 'https://campus.example/campus/api/wechat/pay-notify')
      transaction = { ...body, transaction_id: '4200000000000000000000000001', trade_type: 'JSAPI',
        trade_state: 'SUCCESS', success_time: new Date(now()).toISOString() }
      return signed({ prepay_id: 'prepay-fixture' })
    }
    assert.equal(url.pathname, '/v3/pay/transactions/out-trade-no/' + order.payment.id)
    assert.equal(url.searchParams.get('mchid'), '10001')
    return signed(transaction)
  })
  assert.deepEqual(gateway.account, { appId: 'wx0123456789abcdef', mchId: '10001' })
  assert.equal(await gateway.create(order), 'prepay-fixture')
  assert.equal((await gateway.query(order)).status, 'paid')
  transaction.payer.openid = 'another-payer'
  await assert.rejects(gateway.query(order), { code: 'PAYMENT_VERIFICATION_FAILED' })
})

test('new payments stay disabled until the verified sharing limit covers the promised amounts', async t => {
  for (const settings of [
    { CAMPUS_PROFIT_SHARING_MAX_BPS: '1000' },
    { CAMPUS_PAYMENTS_ENABLED: 'false' }
  ]) {
    const { gateway, order } = fixture(t, () => assert.fail('disabled payments must never contact WeChat'), settings)
    assert.equal(gateway.ready, false)
    await assert.rejects(gateway.create(order), { code: 'PAYMENT_NOT_READY' })
  }
  const { gateway, order } = fixture(t, () => assert.fail('unsupported rounding must be rejected before charging'))
  order.feeFen = 101
  order.allocation = { companyFen: 10, runnerFen: 91 }
  await assert.rejects(gateway.create(order), { code: 'FEE_UNSUPPORTED' })
})

test('two payment submissions for one business order reuse one WeChat order and identical prepay parameters', async t => {
  const bodies = []
  const f = fixture(t, ({ method, body, signed }) => {
    assert.equal(method, 'POST')
    bodies.push(body)
    if (bodies.length > 1 && body.out_trade_no === bodies[0].out_trade_no && JSON.stringify(body) !== JSON.stringify(bodies[0])) {
      return signed({ code: 'OUT_TRADE_NO_USED' }, 403)
    }
    return signed({ prepay_id: 'original-prepay' })
  })
  const store = openStore(':memory:')
  t.after(() => store.close())
  const scope = 'live:repeat-prepay'
  const owner = { id: 'owner', role: 'member', name: '发单人', openId: 'payer-openid', scope }
  const rider = { id: 'rider', role: 'member', name: '接单员', openId: 'rider-openid', scope, canRun: true }
  const orders = createOrders(store, { mode: 'live', now: f.now, gateway: f.gateway, liveScope: scope,
    runnerByActor: () => rider, points: { parcel: ['快递站'], takeaway: [], destinations: { 宿舍区: ['宿舍'] } } })
  const order = orders.create(owner, { requestId: 'repeat-payment', kind: 'parcel', title: '重复付款测试',
    feeFen: 100, dueAt: f.now() + 3600000, pickup: '快递站', destination: '宿舍', pickupCode: '001' })
  orders.mutate(rider, order.id, 'reserve', {})
  const results = await Promise.all([orders.financial(owner, order.id, 'pay'), orders.financial(owner, order.id, 'pay')])
  assert.equal(bodies.length, 1)
  for (const body of bodies) assert.deepEqual(body, bodies[0])
  assert.equal(results[0].order.payment.id, results[1].order.payment.id)
  assert.equal(results[0].clientParams.package, 'prepay_id=original-prepay')
  assert.equal(results[1].clientParams.package, 'prepay_id=original-prepay')
})

test('unsigned HTTP refund query rejections never trigger the timed original-order retry', async t => {
  for (const status of [400, 401, 403]) {
    let submissions = 0
    const f = fixture(t, ({ method }) => {
      if (method === 'POST') submissions++
      return Response.json({ code: 'SIGN_ERROR' }, { status })
    })
    const store = openStore(':memory:')
    t.after(() => store.close())
    const scope = 'live:refund-query-rejected-' + status
    const owner = { id: 'owner', role: 'member', scope }
    const order = { ...f.order, ownerId: owner.id, stage: 'cancelled', dueAt: f.now() + 3600000,
      payment: { ...f.order.payment, status: 'refund_requested', paidAt: f.now(), providerId: 'original-tx',
        refundId: f.order.payment.id, refundQueryUnknownAt: f.now() - 60000 } }
    store.set(scope, 'order', order.id, order)
    const orders = createOrders(store, { mode: 'live', now: f.now, gateway: f.gateway, liveScope: scope })
    const failure = await orders.financial(owner, order.id, 'refresh').catch(error => error)
    assert.equal(submissions, 0, 'HTTP ' + status + ' must not cause any refund POST')
    assert.equal(failure.channelStatus, status)
  }
})

test('sharing binds 90 fen to the rider, then separately unfreezes the company 10 fen with distinct original IDs', async t => {
  const records = new Map()
  const { gateway, order, now } = fixture(t, ({ url, method, body, signed }) => {
    if (url.pathname.endsWith('/amounts')) return signed({ transaction_id: order.payment.providerId, unsplit_amount: 100 })
    if (url.pathname.endsWith('/receivers/add')) {
      assert.deepEqual(body, { appid: 'wx0123456789abcdef', type: 'PERSONAL_OPENID', account: 'rider-openid', relation_type: 'USER' })
      return signed({ ...body })
    }
    if (method === 'POST') {
      const company = url.pathname.endsWith('/unfreeze')
      assert.equal(body.out_order_no, (company ? 'finish_' : 'split_') + order.payment.id)
      assert.equal(body.transaction_id, order.payment.providerId)
      if (!company) {
        assert.equal(body.unfreeze_unsplit, false, 'company money stays held until the rider is paid')
        assert.deepEqual(body.receivers, [{ type: 'PERSONAL_OPENID', account: 'rider-openid', amount: 90, description: '校园跑腿服务收入' }])
      }
      const record = { transaction_id: body.transaction_id, out_order_no: body.out_order_no,
        order_id: company ? 'company-proof' : 'rider-proof', state: 'FINISHED', receivers: [{
          type: company ? 'MERCHANT_ID' : 'PERSONAL_OPENID', account: company ? '10001' : 'rider-openid',
          amount: company ? 10 : 90, result: 'SUCCESS', finish_time: new Date(now()).toISOString(), detail_id: 'detail-' + body.out_order_no
        }] }
      records.set(body.out_order_no, record)
      return signed(record)
    }
    assert.equal(url.searchParams.get('transaction_id'), order.payment.providerId)
    return signed(records.get(url.pathname.split('/').at(-1)))
  })
  order.payment.providerId = '4200000000000000000000000001'
  order.payment.paidAt = now()
  assert.equal(await gateway.remaining(order), 100)
  await gateway.addReceiver(order)
  assert.equal((await gateway.share(order)).status, 'paid')
  assert.equal((await gateway.querySharing(order)).status, 'paid')
  assert.equal((await gateway.unfreeze(order)).status, 'paid')
  records.get('split_' + order.payment.id).receivers[0].amount = 100
  await assert.rejects(gateway.querySharing(order), { code: 'PAYMENT_VERIFICATION_FAILED' })
})

test('network failover preserves the exact payment order; a forged response is rejected without retry', async t => {
  const attempts = []
  const { gateway, order } = fixture(t, ({ url, body, signed }) => {
    attempts.push({ origin: url.origin, body })
    if (attempts.length === 1) throw new TypeError('fixture network timeout')
    return signed({ prepay_id: 'prepay-original' })
  })
  assert.equal(await gateway.create(order), 'prepay-original')
  assert.deepEqual(attempts.map(row => row.origin), ['https://api.mch.weixin.qq.com', 'https://api2.mch.weixin.qq.com'])
  assert.deepEqual(attempts[0].body, attempts[1].body)
  let calls = 0
  const forged = fixture(t, async ({ signed }) => {
    calls++
    const response = signed({ prepay_id: 'original' })
    return new Response('{"prepay_id":"forged"}', { headers: response.headers })
  })
  await assert.rejects(forged.gateway.create(forged.order), { code: 'PAYMENT_VERIFICATION_FAILED' })
  assert.equal(calls, 1)
})

test('ordinary refunds and encrypted payment notices verify the company merchant, original transaction, and amount', async t => {
  const f = fixture(t, ({ url, body, signed }) => {
    assert.equal(url.pathname, '/v3/refund/domestic/refunds')
    assert.equal(body.sub_mchid, undefined)
    assert.deepEqual(body.amount, { refund: 100, total: 100, currency: 'CNY' })
    assert.equal(body.notify_url, 'https://campus.example/campus/api/wechat/refund-notify')
    return signed({ ...body, status: 'SUCCESS', out_trade_no: f.order.payment.id,
      success_time: new Date(f.now()).toISOString() })
  })
  const { gateway, order, now } = f
  Object.assign(order.payment, { providerId: '4200000000000000000000000001', paidAt: now(), refundId: order.payment.id })
  assert.equal((await gateway.refund(order)).status, 'refunded')
  const record = { appid: f.env.WECHAT_APP_ID, mchid: '10001', out_trade_no: order.payment.id,
    transaction_id: order.payment.providerId, trade_state: 'SUCCESS', trade_type: 'JSAPI',
    payer: { openid: 'payer-openid' }, amount: { total: 100, currency: 'CNY' }, success_time: new Date(now()).toISOString() }
  async function notice(data, event = 'payment') {
    const nonce = '123456789012', aad = event === 'payment' ? 'transaction' : 'refund'
    const cipher = createCipheriv('aes-256-gcm', Buffer.from('1'.repeat(32)), nonce)
    cipher.setAAD(Buffer.from(aad))
    const bytes = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final(), cipher.getAuthTag()])
    const response = f.signed({ resource_type: 'encrypt-resource', event_type: event === 'payment' ? 'TRANSACTION.SUCCESS' : 'REFUND.SUCCESS',
      resource: { algorithm: 'AEAD_AES_256_GCM', original_type: aad, nonce, associated_data: aad, ciphertext: bytes.toString('base64') } })
    return gateway.decodeNotice(event, response.headers, Buffer.from(await response.arrayBuffer())).data
  }
  assert.equal(gateway.validateTrade(order, await notice(record)).status, 'paid')
  assert.throws(() => gateway.validateTrade(order, { ...record, mchid: '10009' }), { code: 'PAYMENT_VERIFICATION_FAILED' })
  const refund = { mchid: '10001', out_trade_no: order.payment.id, out_refund_no: order.payment.refundId,
    transaction_id: order.payment.providerId, refund_status: 'SUCCESS', amount: { total: 100, refund: 100, currency: 'CNY' },
    success_time: new Date(now()).toISOString() }
  assert.equal(gateway.validateRefund(order, await notice(refund, 'refund'), true).status, 'refunded')
  assert.throws(() => gateway.validateRefund(order, { ...refund, mchid: '10009' }, true), { code: 'PAYMENT_VERIFICATION_FAILED' })
})

test('company unfreeze verifies the net 9 fen after the 1 fen fee, not its gross 10 fen revenue', async t => {
  let amount = 9
  const f = fixture(t, ({ body, signed }) => signed({ transaction_id: body.transaction_id,
    out_order_no: body.out_order_no, order_id: 'company-net-proof', state: 'FINISHED', receivers: [{
      type: 'MERCHANT_ID', account: '10001', amount, result: 'SUCCESS',
      finish_time: new Date(f.now()).toISOString(), detail_id: 'company-net-detail'
    }] }))
  Object.assign(f.order.payment, { providerId: '4200000000000000000000000001', paidAt: f.now() })
  f.order.settlement = { company: { expectedFen: 9 } }
  assert.equal((await f.gateway.unfreeze(f.order)).status, 'paid')
  amount = 10
  await assert.rejects(f.gateway.unfreeze(f.order), { code: 'PAYMENT_VERIFICATION_FAILED' })
})

test('disabling new collection still permits a previously paid rider income to be shared', async t => {
  const f = fixture(t, ({ body, signed }) => signed({ transaction_id: body.transaction_id,
    out_order_no: body.out_order_no, order_id: 'existing-debt', state: 'FINISHED', receivers: [{
      type: 'PERSONAL_OPENID', account: 'rider-openid', amount: 90, result: 'SUCCESS',
      finish_time: new Date(f.now()).toISOString(), detail_id: 'existing-debt-detail'
    }] }), { CAMPUS_PAYMENTS_ENABLED: 'false' })
  Object.assign(f.order.payment, { providerId: '4200000000000000000000000001', paidAt: f.now() })
  await assert.rejects(f.gateway.create(f.order), { code: 'PAYMENT_NOT_READY' })
  assert.equal((await f.gateway.share(f.order)).status, 'paid')
})
