import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, generateKeyPairSync, sign, verify } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../server/index.mjs'
import { notices } from '../server/wechat-pay.mjs'

test('live WeChat adapter verifies the recipient, signed callbacks, original refunds, and expired payments', async t => {
  const keys = mkdtempSync(join(tmpdir(), 'campus-wechat-test-'))
  const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const wechat = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const write = (name, contents) => { const file = join(keys, name); writeFileSync(file, contents, { mode: 0o600 }); return file }
  const apiKey = '1'.repeat(32)
  const filename = join(keys, 'store.sqlite')
  const campus = { parcel: ['校园快递服务站'], takeaway: ['南门外卖架'], destinations: { 宿舍区: ['荔园 3 栋楼下'], 教学区: ['图书馆门口'] } }
  const env = {
    WECHAT_APP_ID: 'wx0123456789abcdef', WECHAT_APP_SECRET: 'fixture-only',
    CAMPUS_POINTS_JSON: JSON.stringify(campus), CAMPUS_WECHAT_PAY: 'partner_v3',
    CAMPUS_RUNNERS_JSON: JSON.stringify({
      runner: { name: '陈同学', gender: 'male', approved: true, payEnabled: true, subMchId: '10002' },
      second: { name: '李同学', gender: 'female', approved: true, payEnabled: true, subMchId: '10003' },
      invalid: { approved: 'false', payEnabled: 'false', subMchId: '10004' }
    }),
    WECHAT_PAY_SP_MCH_ID: '10001', WECHAT_PAY_MERCHANT_SERIAL: 'AB12',
    WECHAT_PAY_NOTIFY_ORIGIN: 'https://campus.example', WECHAT_PAY_PUBLIC_KEY_ID: 'PUB_KEY_ID_FIXTURE',
    WECHAT_PAY_PRIVATE_KEY_FILE: write('merchant.pem', merchant.privateKey.export({ type: 'pkcs8', format: 'pem' })),
    WECHAT_PAY_PUBLIC_KEY_FILE: write('wechat.pem', wechat.publicKey.export({ type: 'spki', format: 'pem' })),
    WECHAT_PAY_API_V3_KEY_FILE: write('apiv3', apiKey)
  }
  let clock = Date.parse('2026-11-14T13:00:00+08:00')
  const now = () => clock
  const stamp = () => new Date(clock).toISOString()
  const trade = new Map()
  const refunds = new Map()
  let prepayCalls = 0
  const headers = (body, nonce = 'test-signature') => {
    const timestamp = String(Math.floor(clock / 1000))
    return {
      'Wechatpay-Timestamp': timestamp, 'Wechatpay-Nonce': nonce, 'Wechatpay-Serial': env.WECHAT_PAY_PUBLIC_KEY_ID,
      'Wechatpay-Signature': sign('RSA-SHA256', Buffer.from(`${timestamp}\n${nonce}\n${body}\n`), wechat.privateKey).toString('base64')
    }
  }
  function signed(data) {
    const body = JSON.stringify(data)
    return new Response(body, { headers: headers(body) })
  }
  function missing(code) { return Response.json({ code }, { status: 404 }) }
  function request(input, options) {
    const url = new URL(input)
    if (url.origin === 'https://api.weixin.qq.com') return Response.json({ openid: url.searchParams.get('js_code') })
    assert.equal(url.origin, 'https://api.mch.weixin.qq.com')
    const auth = Object.fromEntries([...options.headers.Authorization.matchAll(/(\w+)="([^"]+)"/g)].map(match => match.slice(1)))
    const payload = [options.method, url.pathname + url.search, auth.timestamp, auth.nonce_str, options.body || '', ''].join('\n')
    assert.ok(verify('RSA-SHA256', Buffer.from(payload), merchant.publicKey, Buffer.from(auth.signature, 'base64')))
    const body = options.body ? JSON.parse(options.body) : null
    if (url.pathname.endsWith('/transactions/jsapi')) {
      assert.equal(body.sp_appid, env.WECHAT_APP_ID)
      assert.equal(body.sp_mchid, '10001')
      assert.ok(['10002', '10003'].includes(body.sub_mchid))
      assert.equal(body.payer.sp_openid, 'sender')
      assert.deepEqual(body.amount, { total: 390, currency: 'CNY' })
      assert.equal(body.notify_url, 'https://campus.example' + notices.payment)
      prepayCalls++
      const data = { ...body, transaction_id: 'tx-' + body.out_trade_no, trade_type: 'JSAPI', trade_state: 'NOTPAY' }
      trade.set(body.out_trade_no, data)
      return signed({ prepay_id: 'prepay-' + body.out_trade_no })
    }
    if (url.pathname.endsWith('/domestic/refunds')) {
      const data = trade.get(body.out_refund_no)
      assert.equal(body.sub_mchid, data.sub_mchid)
      assert.equal(body.transaction_id, data.transaction_id)
      assert.equal(body.notify_url, 'https://campus.example' + notices.refund)
      assert.deepEqual(body.amount, { refund: 390, total: 390, currency: 'CNY' })
      assert.ok(!refunds.has(body.out_refund_no), 'must not submit the same refund a second time')
      const record = { ...body, sp_mchid: data.sp_mchid, out_trade_no: data.out_trade_no, status: 'PROCESSING' }
      refunds.set(body.out_refund_no, record)
      return signed(record)
    }
    const id = url.pathname.split('/').at(-1)
    if (url.pathname.includes('/domestic/refunds/')) return refunds.has(id) ? signed(refunds.get(id)) : missing('RESOURCE_NOT_EXISTS')
    if (url.pathname.includes('/transactions/out-trade-no/')) return trade.has(id) ? signed(trade.get(id)) : missing('ORDER_NOT_EXIST')
    assert.fail('Unexpected provider API ' + url.pathname)
  }
  const servers = []
  t.after(async () => {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
    rmSync(keys, { force: true, recursive: true })
  })
  async function start(mode, settings = env) {
    const server = createServer({ mode, filename, env: settings, now, request })
    servers.push(server)
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const base = 'http://127.0.0.1:' + server.address().port
    return async (path, token, role = 'sender', body, custom = {}) => {
      const response = await fetch(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer ' + token, 'X-Campus-Role': role, ...custom },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
      })
      return { status: response.status, data: response.status === 204 ? null : await response.json() }
    }
  }
  function notice(api, type, data, { corrupted = false, stale = false } = {}) {
    const nonce = '0123456789AB'
    const associated_data = type === 'payment' ? 'transaction' : 'refund'
    const cipher = createCipheriv('aes-256-gcm', apiKey, nonce)
    cipher.setAAD(Buffer.from(associated_data))
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final(), cipher.getAuthTag()]).toString('base64')
    const body = JSON.stringify({
      resource_type: 'encrypt-resource', event_type: type === 'payment' ? 'TRANSACTION.SUCCESS' : 'REFUND.' + data.refund_status,
      resource: { original_type: associated_data, algorithm: 'AEAD_AES_256_GCM', nonce, associated_data, ciphertext }
    })
    if (stale) clock -= 6 * 60_000
    const signedHeaders = headers(body)
    if (stale) clock += 6 * 60_000
    return api(notices[type], null, 'sender', corrupted ? body + ' ' : body, signedHeaders)
  }

  const preview = await start('preview')
  const live = await start('live')
  const login = async (api, code) => (await api('/api/session', null, 'sender', { code })).data.token
  const [previewToken, sender, runner, second, invalid] = await Promise.all([
    login(preview), login(live, 'sender'), login(live, 'runner'), login(live, 'second'), login(live, 'invalid')
  ])
  assert.equal((await live('/api/dashboard', previewToken)).status, 401)
  assert.equal((await preview('/api/dashboard', sender)).status, 401)
  const otherApp = await start('live', { ...env, WECHAT_APP_ID: 'wxabcdef0123456789' })
  assert.equal((await otherApp('/api/dashboard', sender)).status, 401)
  assert.equal((await live('/api/dashboard', invalid, 'runner')).status, 403)
  assert.deepEqual((await live('/api/dashboard', sender)).data.points, campus)
  const draft = {
    requestId: 'live', kind: 'parcel', title: '代取快递', pickupCode: '0012',
    pickup: campus.parcel[0], destination: campus.destinations.宿舍区[0], dueAt: clock + 60 * 60_000, feeFen: 390
  }
  const create = (api, token, data) => api('/api/orders', token, 'sender', data)
  assert.equal((await create(live, sender, { ...draft, kind: ['parcel'] })).status, 400)
  assert.equal((await create(live, sender, { ...draft, destination: '校外' })).status, 400)
  assert.equal((await create(live, sender, { ...draft, requestId: 'another-destination', destination: campus.destinations.教学区[0] })).status, 201)
  const order = (await create(live, sender, draft)).data.order
  const detail = (id, token = sender, role = 'sender') => live('/api/orders/' + id, token, role)
  const act = (id, operation, token = sender, role = 'sender', body = {}) => live('/api/orders/' + id + '/' + operation, token, role, body)
  const id = order.id
  assert.equal((await act(id, 'reserve', runner, 'runner')).status, 200)
  assert.equal((await act(id, 'reserve', second, 'runner')).status, 409)
  assert.equal((await detail(id, runner, 'runner')).data.order.pickupCode, undefined)
  assert.equal((await detail(id, runner, 'runner')).data.order.destination, draft.destination)
  assert.equal((await act(id, 'accept', runner, 'runner')).status, 409)
  const attempts = await Promise.all([act(id, 'pay'), act(id, 'pay')])
  assert.equal(prepayCalls, 1)
  for (const { status, data } of attempts) {
    assert.equal(status, 200)
    const { timeStamp, nonceStr, package: pkg, paySign } = data.clientParams
    const payload = [env.WECHAT_APP_ID, timeStamp, nonceStr, pkg, ''].join('\n')
    assert.ok(verify('RSA-SHA256', Buffer.from(payload), merchant.publicKey, Buffer.from(paySign, 'base64')))
    assert.equal(pkg, 'prepay_id=prepay-' + data.order.payment.id)
  }
  const tradeNo = attempts[0].data.order.payment.id
  assert.equal(attempts[1].data.order.payment.id, tradeNo)
  const proof = { ...trade.get(tradeNo), trade_state: 'SUCCESS', success_time: stamp(), amount: { total: 390, payer_total: 390, currency: 'CNY' } }
  assert.equal((await notice(live, 'payment', proof, { corrupted: true })).status, 400)
  assert.equal((await notice(live, 'payment', proof, { stale: true })).status, 400)
  assert.equal((await notice(live, 'payment', { ...proof, amount: { total: 1 } })).status, 400)
  assert.equal((await notice(live, 'payment', { ...proof, sub_mchid: '10003' })).status, 400)
  assert.equal((await detail(id)).data.order.stage, 'reserved')
  assert.equal((await notice(live, 'payment', proof)).status, 204)
  assert.equal((await notice(live, 'payment', proof)).status, 204)
  assert.equal((await detail(id)).data.order.stage, 'awaiting_acceptance')
  assert.equal((await act(id, 'cancel')).data.order.payment.status, 'refund_pending')
  assert.equal((await act(id, 'cancel')).data.order.payment.status, 'refund_pending')
  assert.equal((await act(id, 'accept', runner, 'runner')).status, 409)
  const refundProof = { ...refunds.get(tradeNo), refund_status: 'SUCCESS', success_time: stamp() }
  assert.equal((await notice(live, 'refund', { ...refundProof, transaction_id: 'foreign' })).status, 400)
  assert.equal((await notice(live, 'refund', refundProof)).status, 204)
  assert.equal((await detail(id)).data.order.payment.status, 'refunded')

  for (const source of ['notice', 'query']) {
    const onTime = (await create(live, sender, { ...draft, requestId: 'on-time-' + source })).data.order.id
    assert.equal((await act(onTime, 'reserve', runner, 'runner')).status, 200)
    const tradeNo = (await act(onTime, 'pay')).data.order.payment.id
    clock += 9 * 60_000
    const proof = { ...trade.get(tradeNo), trade_state: 'SUCCESS', success_time: stamp() }
    trade.set(tradeNo, proof)
    clock += 2 * 60_000
    if (source === 'notice') assert.equal((await notice(live, 'payment', proof)).status, 204)
    else assert.equal((await act(onTime, 'refresh')).status, 200)
    assert.equal((await detail(onTime)).data.order.stage, 'awaiting_acceptance', source)
    assert.equal((await act(onTime, 'accept', runner, 'runner')).data.order.stage, 'accepted')
  }

  const expired = (await create(live, sender, { ...draft, requestId: 'expired' })).data.order.id
  await act(expired, 'reserve', runner, 'runner')
  const late = (await act(expired, 'pay')).data.order.payment.id
  clock += 11 * 60_000
  const lateProof = { ...trade.get(late), trade_state: 'SUCCESS', success_time: stamp() }
  assert.equal((await notice(live, 'payment', lateProof)).status, 204)
  assert.equal((await act(expired, 'refresh')).data.order.stage, 'rematch_pending')
  assert.equal((await act(expired, 'reserve', second, 'runner')).status, 409)
  assert.equal((await notice(live, 'refund', { ...refunds.get(late), refund_status: 'SUCCESS', success_time: stamp() })).status, 204)
  assert.equal((await detail(expired)).data.order.stage, 'matching')
  assert.equal((await notice(live, 'payment', lateProof)).status, 204)
  assert.ok((await live('/api/dashboard', sender)).data.wallet.some(row => row.paymentId === late && row.status === 'refunded'))
  assert.equal((await act(expired, 'reserve', second, 'runner')).status, 200)
  const next = (await act(expired, 'pay')).data.order.payment.id
  assert.notEqual(next, late)
  assert.equal((await notice(live, 'payment', { ...trade.get(next), trade_state: 'SUCCESS', success_time: stamp() })).status, 204)
  assert.equal((await act(expired, 'accept', second, 'runner')).data.order.stage, 'accepted')
  const feedback = (await act(expired, 'feedback', sender, 'sender', { message: '需要确认交接时间' })).data.order.feedback[0]
  const operator = (...args) => JSON.parse(execFileSync(process.execPath, ['scripts/feedback.mjs', ...args], {
    env: { ...process.env, CAMPUS_MODE: 'live', WECHAT_APP_ID: env.WECHAT_APP_ID, CAMPUS_DB: filename }, encoding: 'utf8'
  }))
  assert.equal(operator('list')[0].id, feedback.id)
  assert.equal(operator('set', expired, feedback.id, '已处理').status, '已处理')
  assert.equal((await detail(expired)).data.order.feedback[0].status, '已处理')

  const dueAt = clock + 5 * 60_000
  const overdue = (await create(live, sender, { ...draft, requestId: 'overdue-delivery', dueAt })).data.order.id
  assert.equal((await act(overdue, 'reserve', runner, 'runner')).status, 200)
  const overdueTrade = (await act(overdue, 'pay')).data.order.payment.id
  clock += 60_000
  const paidBeforeDue = { ...trade.get(overdueTrade), trade_state: 'SUCCESS', success_time: stamp() }
  clock = dueAt
  assert.equal((await notice(live, 'payment', paidBeforeDue)).status, 204)
  assert.equal((await detail(overdue)).data.order.payment.status, 'refund_requested')
  assert.equal((await act(overdue, 'accept', runner, 'runner')).status, 409)
})
