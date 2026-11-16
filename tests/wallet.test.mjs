import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, generateKeyPairSync, sign, verify } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../server/index.mjs'
import { openStore } from '../server/store.mjs'

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWMwdgn9DwADRgHMzSX+5QAAAABJRU5ErkJggg==', 'base64')

async function fixture(t, settings = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'campus-wallet-'))
  const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const wechat = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const write = (name, content) => { const path = join(directory, name); writeFileSync(path, content, { mode: 0o600 }); return path }
  let clock = Date.parse('2026-11-16T06:00:00Z'), sequence = 0, server, base
  const stamp = () => new Date(clock).toISOString()
  const env = {
    WECHAT_APP_ID: 'wx0123456789abcdef', WECHAT_APP_SECRET: 'fixture-only',
    CAMPUS_WECHAT_PAY: 'direct_wallet_v3', CAMPUS_PAYMENTS_ENABLED: 'true', CAMPUS_TRANSFERS_ENABLED: 'true',
    CAMPUS_TRANSFER_SCENE_ID: '1005', WECHAT_PAY_MCH_ID: '10001', WECHAT_PAY_MERCHANT_SERIAL: 'AB12',
    WECHAT_PAY_PUBLIC_KEY_ID: 'PUB_KEY_ID_FIXTURE', WECHAT_PAY_NOTIFY_ORIGIN: 'https://campus.example/campus',
    WECHAT_PAY_PRIVATE_KEY_FILE: write('merchant.pem', merchant.privateKey.export({ type: 'pkcs8', format: 'pem' })),
    WECHAT_PAY_PUBLIC_KEY_FILE: write('wechat.pem', wechat.publicKey.export({ type: 'spki', format: 'pem' })),
    WECHAT_PAY_API_V3_KEY_FILE: write('apiv3.txt', '1'.repeat(32)),
    CAMPUS_OPEN_RUNNERS: 'true', CAMPUS_RUNNERS_JSON: JSON.stringify({ owner: { approved: true, acceptance: true } }),
    CAMPUS_POINTS_JSON: JSON.stringify({ parcel: ['快递站'], takeaway: [], destinations: { 宿舍区: ['宿舍'] } }), ...settings
  }
  const trades = new Map(), transfers = new Map(), requests = []
  const channel = { loseCreate: false, state: 'WAIT_USER_CONFIRM', queryError: false }
  const signed = (value, status = 200) => {
    const body = JSON.stringify(value), timestamp = String(clock / 1000), nonce = 'fixture-nonce'
    return new Response(body, { status, headers: { 'Wechatpay-Timestamp': timestamp, 'Wechatpay-Nonce': nonce,
      'Wechatpay-Serial': env.WECHAT_PAY_PUBLIC_KEY_ID,
      'Wechatpay-Signature': sign('RSA-SHA256', Buffer.from(timestamp + '\n' + nonce + '\n' + body + '\n'), wechat.privateKey).toString('base64'),
      'Request-ID': 'wallet-fixture' } })
  }
  const request = async (input, options) => {
    const url = new URL(input), body = options.body ? JSON.parse(options.body) : null
    if (url.origin === 'https://api.weixin.qq.com') return Response.json({ openid: url.searchParams.get('js_code') })
    const auth = Object.fromEntries([...options.headers.Authorization.matchAll(/(\w+)="([^"]+)"/g)].map(row => row.slice(1)))
    assert.ok(verify('RSA-SHA256', Buffer.from([options.method, url.pathname + url.search, auth.timestamp,
      auth.nonce_str, options.body || '', ''].join('\n')), merchant.publicKey, Buffer.from(auth.signature, 'base64')))
    requests.push({ path: url.pathname, method: options.method, body })
    if (url.pathname === '/v3/pay/transactions/jsapi') {
      assert.equal(body.settle_info, undefined, 'wallet payments must not freeze funds for profit sharing')
      if (trades.has(body.out_trade_no)) {
        const original = requests.find(row => row.path === url.pathname && row.body?.out_trade_no === body.out_trade_no).body
        if (JSON.stringify(original) !== JSON.stringify(body)) return signed({ code: 'OUT_TRADE_NO_USED' }, 403)
      }
      trades.set(body.out_trade_no, { ...body, transaction_id: 'tx-' + body.out_trade_no, trade_type: 'JSAPI',
        trade_state: 'SUCCESS', success_time: stamp() })
      return signed({ prepay_id: 'prepay-' + body.out_trade_no })
    }
    if (url.pathname.includes('/transactions/out-trade-no/')) return signed(trades.get(url.pathname.split('/').at(-1)))
    if (url.pathname === '/v3/fund-app/mch-transfer/transfer-bills') {
      const prior = transfers.get(body.out_bill_no)
      if (prior) assert.deepEqual(body, prior.request, 'all transfer retries must preserve the entire original request')
      else transfers.set(body.out_bill_no, { request: body, mch_id: '10001', appid: body.appid, openid: body.openid,
        transfer_amount: body.transfer_amount, out_bill_no: body.out_bill_no, transfer_bill_no: 'wx-' + body.out_bill_no,
        create_time: stamp(), update_time: stamp(), state: channel.state })
      if (channel.loseCreate) throw new TypeError('fixture response lost')
      const record = transfers.get(body.out_bill_no)
      return signed({ out_bill_no: record.out_bill_no, transfer_bill_no: record.transfer_bill_no,
        create_time: record.create_time, state: record.state,
        ...(record.state === 'WAIT_USER_CONFIRM' ? { package_info: 'package-' + body.out_bill_no } : {}) })
    }
    if (url.pathname.includes('/transfer-bills/out-bill-no/')) {
      if (channel.queryError) return signed({ code: 'SYSTEM_ERROR' }, 500)
      const record = transfers.get(url.pathname.split('/').at(-1))
      if (!record) return signed({ code: 'NOT_FOUND' }, 404)
      const { request, ...proof } = record
      return signed(proof)
    }
    assert.fail('unexpected provider request: ' + url.pathname)
  }
  const start = async () => {
    server = createServer({ mode: 'live', env, filename: join(directory, 'live.sqlite'), now: () => clock, request })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = 'http://127.0.0.1:' + server.address().port
  }
  const close = () => new Promise(resolve => server.close(resolve))
  await start()
  t.after(async () => { await close(); rmSync(directory, { recursive: true, force: true }) })
  const api = async (path, token, body, headers = {}) => {
    const response = await fetch(base + '/api' + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + (token || ''), 'X-Campus-Role': 'member', ...headers,
        ...(body === undefined || body instanceof FormData || Buffer.isBuffer(body) ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined || body instanceof FormData || Buffer.isBuffer(body) ? body : JSON.stringify(body) })
    return { status: response.status, data: response.status === 204 ? null : await response.json() }
  }
  const owner = (await api('/session', null, { code: 'owner' })).data.token
  const rider = (await api('/session', null, { code: 'rider' })).data.token
  const act = (id, operation, token = owner, body = {}) => api('/orders/' + id + '/' + operation, token, body)
  async function complete(feeFen = 100) {
    const created = await api('/orders', owner, { requestId: 'wallet-' + sequence++, kind: 'parcel', title: '钱包测试',
      feeFen, dueAt: clock + 3600000, pickup: '快递站', destination: '宿舍', pickupCode: '001' })
    assert.equal(created.status, 201)
    const id = created.data.order.id
    for (const [operation, token] of [['reserve', rider], ['pay', owner], ['refresh', owner], ['accept', rider], ['pickup', rider]]) {
      assert.equal((await act(id, operation, token)).status, 200, operation)
    }
    const file = new FormData()
    file.append('purpose', 'delivery'); file.append('file', new Blob([image], { type: 'image/png' }), 'delivery.png')
    const uploaded = await api('/media', rider, file)
    assert.equal(uploaded.status, 201)
    assert.equal((await act(id, 'deliver', rider, { images: [uploaded.data.id] })).status, 200)
    assert.equal((await act(id, 'confirm')).status, 200)
    return id
  }
  async function notice(record, overrides = {}, corrupt = false) {
    const data = { ...record, ...overrides }, nonce = '123456789012', associated_data = 'mch_payment'
    const cipher = createCipheriv('aes-256-gcm', Buffer.from('1'.repeat(32)), nonce)
    cipher.setAAD(Buffer.from(associated_data))
    const bytes = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final(), cipher.getAuthTag()])
    const response = signed({ resource_type: 'encrypt-resource', event_type: 'MCHTRANSFER.BILL.FINISHED',
      resource: { original_type: 'mch_payment', algorithm: 'AEAD_AES_256_GCM', nonce, associated_data, ciphertext: bytes.toString('base64') } })
    return api('/wechat/transfer-notify', null, Buffer.from(await response.text()), {
      ...Object.fromEntries(response.headers), ...(corrupt ? { 'wechatpay-signature': 'WECHATPAY/SIGNTEST/invalid' } : {})
    })
  }
  return { api, act, complete, notice, owner, rider, transfers, trades, requests, channel, env, stamp, filename: join(directory, 'live.sqlite'),
    advance(ms) { clock += ms }, async restart() { await close(); await start() } }
}

test('completed running fees credit a cumulative earnings wallet exactly once without any sharing call', async t => {
  const f = await fixture(t), id = await f.complete()
  await Promise.all([f.act(id, 'confirm'), f.act(id, 'confirm')])
  assert.equal((await f.api('/dashboard', f.rider)).data.earningsWallet.availableFen, 90)
  await f.complete(101)
  const wallet = (await f.api('/dashboard', f.rider)).data.earningsWallet
  assert.equal(wallet.availableFen, 181)
  assert.equal(wallet.ledger.filter(row => row.kind === 'income').length, 2)
  assert.equal((await f.api('/dashboard', f.owner)).data.earningsWallet.availableFen, 0)
  assert.equal(f.requests.some(row => row.path.includes('profitsharing')), false)
})

test('a cumulative withdrawal freezes 181 fen once, awaits WeChat confirmation, and survives restart', async t => {
  const f = await fixture(t)
  await f.complete(); await f.complete(101)
  assert.equal((await f.api('/wallet/withdrawals', f.rider, { requestId: 'missing-consent' })).status, 400)
  const body = { requestId: 'withdraw-original', consent: true, openid: 'owner', amountFen: 999999 }
  const attempts = await Promise.all([f.api('/wallet/withdrawals', f.rider, body), f.api('/wallet/withdrawals', f.rider, body)])
  assert.ok(attempts.every(row => row.status === 200))
  const withdrawal = attempts[0].data.withdrawal
  assert.equal(withdrawal.requestId, 'withdraw-original')
  assert.equal(withdrawal.amountFen, 181)
  assert.equal(withdrawal.state, 'WAIT_USER_CONFIRM')
  assert.equal(withdrawal.status, 'processing')
  assert.ok(withdrawal.clientParams.package)
  assert.equal(f.transfers.size, 1)
  const channel = f.transfers.get(withdrawal.id)
  assert.equal(channel.openid, 'rider')
  assert.equal(channel.request.transfer_scene_id, '1005')
  assert.deepEqual(channel.request.transfer_scene_report_infos,
    [{ info_type: '岗位类型', info_content: '跑腿接单员' }, { info_type: '报酬说明', info_content: '已完成跑腿订单服务报酬' }])
  assert.equal((await f.api('/wallet/withdrawals/' + withdrawal.id + '/refresh', f.owner, {})).status, 404)
  const before = (await f.api('/dashboard', f.rider)).data.earningsWallet
  assert.equal(before.availableFen, 0); assert.equal(before.processingFen, 181); assert.equal(before.paidFen, 0)
  await f.restart()
  const resumed = await f.api('/wallet/withdrawals/' + withdrawal.id + '/refresh', f.rider, {})
  assert.equal(resumed.data.withdrawal.clientParams.package, withdrawal.clientParams.package)
  channel.state = 'SUCCESS'; channel.update_time = f.stamp()
  for (let i = 0; i < 2; i++) assert.equal((await f.api('/wallet/withdrawals/' + withdrawal.id + '/refresh', f.rider, {})).data.withdrawal.status, 'paid')
  const after = (await f.api('/dashboard', f.rider)).data.earningsWallet
  assert.equal(after.availableFen, 0); assert.equal(after.processingFen, 0); assert.equal(after.paidFen, 181)
  assert.equal(after.ledger.filter(row => row.kind === 'withdrawal_paid').length, 1)
})

test('a lost transfer response restores the same confirmation package and never creates a second payout', async t => {
  const f = await fixture(t)
  await f.complete()
  f.channel.loseCreate = true
  const body = { requestId: 'lost-response', consent: true }
  const first = await f.api('/wallet/withdrawals', f.rider, body)
  assert.equal(first.data.withdrawal.status, 'processing')
  assert.equal(first.data.earningsWallet.processingFen, 90)
  assert.equal(first.data.earningsWallet.availableFen, 0)
  assert.equal(f.transfers.size, 1)
  f.channel.loseCreate = false
  f.advance(16000)
  await f.restart()
  const resumed = await f.api('/wallet/withdrawals', f.rider, body)
  assert.equal(resumed.data.withdrawal.id, first.data.withdrawal.id)
  assert.ok(resumed.data.withdrawal.clientParams.package)
  assert.equal(f.transfers.size, 1)
})

test('verified transfer notices bind the original account, recipient and amount, and settle only once', async t => {
  const f = await fixture(t)
  await f.complete()
  const initial = await f.api('/wallet/withdrawals', f.rider, { requestId: 'notice', consent: true })
  const record = f.transfers.get(initial.data.withdrawal.id)
  for (const wrong of [{ mch_id: '10009' }, { openid: 'owner' }, { transfer_amount: 89 }, { transfer_bill_no: 'foreign' }]) {
    assert.equal((await f.notice(record, { state: 'SUCCESS', ...wrong })).status, 400)
  }
  assert.equal((await f.notice(record, { state: 'SUCCESS' }, true)).status, 400)
  assert.equal((await f.api('/dashboard', f.rider)).data.earningsWallet.paidFen, 0)
  assert.equal((await f.notice(record, { state: 'SUCCESS' })).status, 204)
  assert.equal((await f.notice(record, { state: 'SUCCESS' })).status, 204)
  const settled = (await f.api('/dashboard', f.rider)).data.earningsWallet
  assert.equal(settled.paidFen, 90); assert.equal(settled.processingFen, 0)
  assert.equal(settled.ledger.filter(row => row.kind === 'withdrawal_paid').length, 1)
  await f.api('/wallet/withdrawals/' + initial.data.withdrawal.id + '/refresh', f.rider, {})
  assert.equal((await f.api('/dashboard', f.rider)).data.earningsWallet.paidFen, 90)
})

test('only a verified failed terminal releases frozen income, including an overdue confirmation', async t => {
  const f = await fixture(t)
  await f.complete()
  const first = await f.api('/wallet/withdrawals', f.rider, { requestId: 'waiting', consent: true })
  const id = first.data.withdrawal.id
  f.advance(25 * 3600000)
  const pending = await f.api('/wallet/withdrawals/' + id + '/refresh', f.rider, {})
  assert.equal(pending.data.withdrawal.status, 'processing')
  assert.equal(pending.data.earningsWallet.availableFen, 0)
  const record = f.transfers.get(id)
  record.state = 'CANCELLED'; record.update_time = f.stamp()
  for (let i = 0; i < 2; i++) assert.equal((await f.notice(record)).status, 204)
  const after = (await f.api('/dashboard', f.rider)).data.earningsWallet
  assert.equal(after.availableFen, 90); assert.equal(after.processingFen, 0); assert.equal(after.paidFen, 0)
  assert.equal(after.ledger.filter(row => row.kind === 'withdrawal_return').length, 1)
  const repeated = await f.api('/wallet/withdrawals', f.rider, { requestId: 'waiting', consent: true })
  assert.equal(repeated.data.withdrawal.id, id)
  assert.equal(f.transfers.size, 1)
  const next = await f.api('/wallet/withdrawals', f.rider, { requestId: 'intentional-new', consent: true })
  assert.notEqual(next.data.withdrawal.id, id)
  assert.equal(f.transfers.size, 2)
})

test('a missing confirmation package beyond the retry window stays owed without sending a new transfer', async t => {
  const f = await fixture(t)
  await f.complete()
  f.channel.loseCreate = true
  const first = await f.api('/wallet/withdrawals', f.rider, { requestId: 'old-unknown', consent: true })
  const posts = f.requests.filter(row => row.path.endsWith('/transfer-bills')).length
  f.channel.loseCreate = false
  f.advance(49 * 3600000)
  const resumed = await f.api('/wallet/withdrawals/' + first.data.withdrawal.id + '/refresh', f.rider, {})
  assert.equal(resumed.data.withdrawal.status, 'manual')
  assert.equal(resumed.data.earningsWallet.availableFen, 0)
  assert.equal(resumed.data.earningsWallet.processingFen, 90)
  assert.equal(f.requests.filter(row => row.path.endsWith('/transfer-bills')).length, posts)
  const record = f.transfers.get(first.data.withdrawal.id)
  record.state = 'SUCCESS'; record.update_time = f.stamp()
  assert.equal((await f.notice(record)).status, 204)
  assert.equal((await f.api('/dashboard', f.rider)).data.earningsWallet.paidFen, 90)
})

test('closing new collection leaves existing wallet income payable; disabling new transfers preserves the balance', async t => {
  const f = await fixture(t)
  await f.complete()
  f.env.CAMPUS_PAYMENTS_ENABLED = 'false'
  f.env.CAMPUS_TRANSFERS_ENABLED = 'false'
  await f.restart()
  const rejected = await f.api('/wallet/withdrawals', f.rider, { requestId: 'disabled', consent: true })
  assert.equal(rejected.status, 503)
  assert.equal((await f.api('/dashboard', f.rider)).data.earningsWallet.availableFen, 90)
  f.env.CAMPUS_TRANSFERS_ENABLED = 'true'
  await f.restart()
  const result = await f.api('/wallet/withdrawals', f.rider, { requestId: 'owed', consent: true })
  assert.equal(result.status, 200)
  assert.equal(f.transfers.size, 1)
  assert.equal((await f.api('/health')).data.paymentsReady, false)
})

test('the default background timer recovers a successful transfer without a callback or front-end refresh', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const f = await fixture(t)
  await f.complete()
  const pending = await f.api('/wallet/withdrawals', f.rider, { requestId: 'background', consent: true })
  const record = f.transfers.get(pending.data.withdrawal.id)
  record.state = 'SUCCESS'
  f.advance(26000); record.update_time = f.stamp()
  t.mock.timers.tick(25000)
  let wallet
  for (let i = 0; i < 10; i++) {
    wallet = (await f.api('/dashboard', f.rider)).data.earningsWallet
    if (wallet.paidFen === 90) break
    await new Promise(setImmediate)
  }
  assert.equal(wallet.paidFen, 90)
  assert.equal(wallet.processingFen, 0)
})

test('an old reserved order without a payment switches to the wallet atomically on its first payment', async t => {
  const f = await fixture(t, { CAMPUS_WECHAT_PAY: 'direct_v3', CAMPUS_PROFIT_SHARING_MAX_BPS: '9000' })
  const created = await f.api('/orders', f.owner, { requestId: 'before-wallet', kind: 'parcel', title: '切换前锁单',
    feeFen: 100, dueAt: Date.parse(f.stamp()) + 3600000, pickup: '快递站', destination: '宿舍', pickupCode: '001' })
  assert.equal(created.status, 201)
  const id = created.data.order.id
  assert.equal((await f.act(id, 'reserve', f.rider)).status, 200)
  f.env.CAMPUS_WECHAT_PAY = 'direct_wallet_v3'
  await f.restart()
  const submissions = await Promise.all([f.act(id, 'pay'), f.act(id, 'pay')])
  assert.ok(submissions.every(row => row.status === 200))
  assert.equal(submissions[0].data.order.payment.id, submissions[1].data.order.payment.id)
  assert.equal((await f.act(id, 'refresh')).data.order.stage, 'awaiting_acceptance')
  assert.equal(f.trades.size, 1)
  assert.equal(f.requests.filter(row => row.path === '/v3/pay/transactions/jsapi').length, 1)
  assert.equal(f.requests.some(row => row.path.includes('profitsharing')), false)
})

test('an older withdrawal lacking its client key recovers that key only for its exact original request', async t => {
  const f = await fixture(t)
  await f.complete()
  const body = { requestId: 'original-client-key', consent: true }
  const first = await f.api('/wallet/withdrawals', f.rider, body)
  const channel = f.transfers.get(first.data.withdrawal.id)
  assert.equal((await f.notice(channel, { state: 'SUCCESS' })).status, 204)
  // Model the persisted format before client request keys were returned; only this disposable fixture is changed.
  const store = openStore(f.filename), scope = 'live:' + f.env.WECHAT_APP_ID
  const prior = store.get(scope, 'withdrawal', first.data.withdrawal.id)
  delete prior.requestId
  store.set(scope, 'withdrawal', prior.id, prior)
  store.close()
  await f.complete()
  const restored = await f.api('/wallet/withdrawals', f.rider, body)
  assert.equal(restored.data.withdrawal.id, prior.id)
  assert.equal(restored.data.withdrawal.requestId, 'original-client-key')
  assert.equal(restored.data.earningsWallet.availableFen, 90)
  assert.equal(f.transfers.size, 1)
})
