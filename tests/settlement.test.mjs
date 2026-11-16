import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '../server/index.mjs'

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWMwdgn9DwADRgHMzSX+5QAAAABJRU5ErkJggg==', 'base64')

async function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'campus-settlement-'))
  let clock = Date.parse('2026-11-16T06:00:00Z')
  const now = () => clock
  const shares = new Map(), companies = new Map()
  const channel = { shareCalls: 0, companyCalls: 0, remainingFen: 100, loseResponse: false, loseCompanyResponse: false,
    shareError: null, companyError: null, closed: false }
  const gateway = {
    direct: true, ready: true, account: { appId: 'wx0123456789abcdef', mchId: '10001' },
    assertAllocation() {},
    async create() { return 'prepay-fixture' }, clientParams() { return { package: 'prepay_id=fixture' } },
    async query(order) { return { status: 'paid', providerId: 'tx-' + order.payment.id, paidFen: order.feeFen, paidAt: clock } },
    async remaining(order) { return shares.has(order.payment.id) ? channel.remainingFen - order.allocation.runnerFen : channel.remainingFen },
    async addReceiver(order) { assert.ok(order.recipient.openId); assert.ok(order.settlement.consentAt) },
    async querySharing(order, company = false) { return (company ? companies : shares).get(order.payment.id) || null },
    async share(order) {
      channel.shareCalls++
      if (channel.shareError) throw channel.shareError
      assert.deepEqual(order.allocation, { rule: 'running-fee-10pct-v1', companyFen: 10, runnerFen: 90 })
      const proof = { status: channel.closed ? 'manual' : 'paid', providerId: 'split-proof',
        detailId: 'rider-detail', paidAt: clock, outOrderNo: 'split_' + order.payment.id }
      shares.set(order.payment.id, proof)
      if (channel.loseResponse) throw new Error('fixture network response lost after the provider paid')
      return proof
    },
    async unfreeze(order) {
      channel.companyCalls++
      if (channel.companyError) throw channel.companyError
      assert.equal(shares.get(order.payment.id)?.status, 'paid')
      const proof = { status: 'paid', providerId: 'company-proof', detailId: 'company-detail', paidAt: clock,
        outOrderNo: 'finish_' + order.payment.id }
      companies.set(order.payment.id, proof)
      if (channel.loseCompanyResponse) throw new Error('fixture unfreeze response lost')
      return proof
    }
  }
  const env = {
    WECHAT_APP_ID: gateway.account.appId, WECHAT_APP_SECRET: 'fixture-only', CAMPUS_WECHAT_PAY: 'direct_v3',
    CAMPUS_OPEN_RUNNERS: 'true', CAMPUS_ACCEPTANCE_ONLY: 'true',
    CAMPUS_RUNNERS_JSON: JSON.stringify({ owner: { approved: true, acceptance: true } }),
    CAMPUS_POINTS_JSON: JSON.stringify({ parcel: ['校园快递服务站'], takeaway: ['南门外卖架'], destinations: { 宿舍区: ['荔园 3 栋楼下'] } })
  }
  let server, base
  async function start() {
    server = createServer({ mode: 'live', filename: join(directory, 'live.sqlite'), env, now, gateway,
      request: async input => Response.json({ openid: new URL(input).searchParams.get('js_code') }) })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = 'http://127.0.0.1:' + server.address().port + '/api'
  }
  const close = () => new Promise(resolve => server.close(resolve))
  t.after(async () => { await close(); rmSync(directory, { recursive: true, force: true }) })
  await start()
  async function api(path, token, body) {
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + (token || ''), 'X-Campus-Role': 'member',
        ...(body === undefined || body instanceof FormData ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined || body instanceof FormData ? body : JSON.stringify(body)
    })
    return { status: response.status, data: await response.json() }
  }
  const owner = (await api('/session', null, { code: 'owner' })).data.token
  const other = (await api('/session', null, { code: 'other' })).data.token
  const act = (id, operation, token = owner, body = {}) => api('/orders/' + id + '/' + operation, token, body)
  async function completed() {
    const created = await api('/acceptance-order', owner, {})
    assert.equal(created.status, 201)
    const id = created.data.order.id
    for (const operation of ['reserve', 'pay', 'refresh', 'accept', 'pickup']) {
      assert.equal((await act(id, operation)).status, 200, operation)
    }
    const file = new FormData()
    file.append('purpose', 'delivery')
    file.append('file', new Blob([image], { type: 'image/png' }), 'delivery.png')
    const uploaded = await api('/media', owner, file)
    assert.equal(uploaded.status, 201)
    assert.equal((await act(id, 'withdraw', owner, { consent: true })).status, 409)
    assert.equal((await act(id, 'deliver', owner, { images: [uploaded.data.id] })).status, 200)
    const confirmed = await Promise.all([act(id, 'confirm'), act(id, 'confirm')])
    assert.ok(confirmed.every(result => result.status === 200), 'concurrent confirmations credit once')
    return id
  }
  return { api, act, owner, other, completed, channel, shares, companies, env, gateway,
    advance(ms) { clock += ms }, async restart() { await close(); await start() } }
}

test('a verified owner can self-accept only the private 1 yuan test order and withdraw 90 fen once', async t => {
  const f = await fixture(t)
  const ordinary = await f.api('/orders', f.owner, { requestId: 'ordinary', kind: 'parcel', title: '普通任务',
    feeFen: 100, pickupCode: '001', pickup: '校园快递服务站', destination: '荔园 3 栋楼下',
    dueAt: Date.parse('2026-11-17T06:00:00Z'), acceptance: true })
  assert.equal(ordinary.status, 201)
  assert.equal((await f.act(ordinary.data.order.id, 'reserve')).status, 403)
  assert.equal((await f.act(ordinary.data.order.id, 'reserve', f.other)).status, 403, 'experience deployment must not charge ordinary orders')
  assert.equal((await f.api('/acceptance-order', f.other, {})).status, 403)
  const id = await f.completed()
  assert.equal((await f.api('/orders/' + id, f.other)).status, 404)
  assert.ok(!(await f.api('/dashboard', f.other)).data.hall.some(item => item.id === id))
  assert.equal((await f.act(id, 'confirm')).status, 200, 'duplicate confirmation must not credit twice')
  const before = (await f.api('/dashboard', f.owner)).data
  assert.deepEqual(before.walletSummary, { availableFen: 90, processingFen: 0, paidFen: 0, manualFen: 0 })
  assert.deepEqual(before.wallet.map(row => [row.direction, row.amountFen]).sort(), [['expense', 100], ['income', 90]])
  assert.equal(new Set(before.wallet.map(row => row.entryId)).size, 2)
  assert.equal((await f.act(id, 'withdraw', f.owner, { consent: false })).status, 400)
  assert.equal((await f.act(id, 'withdraw', f.other, { consent: true })).status, 404)
  const outputs = await Promise.all([f.act(id, 'withdraw', f.owner, { consent: true }), f.act(id, 'withdraw', f.owner, { consent: true })])
  assert.ok(outputs.every(result => result.status === 200))
  assert.equal(f.channel.shareCalls, 1)
  assert.equal(f.channel.companyCalls, 1)
  assert.equal(outputs[1].data.order.settlement.company.status, 'paid')
  await f.restart()
  await f.act(id, 'withdraw', f.owner, { consent: true })
  assert.equal(f.channel.shareCalls, 1)
  const after = (await f.api('/dashboard', f.owner)).data
  assert.deepEqual(after.walletSummary, { availableFen: 0, processingFen: 0, paidFen: 90, manualFen: 0 })
})

test('a lost successful payout response remains locked and is recovered by querying the same order after restart', async t => {
  const f = await fixture(t)
  const id = await f.completed()
  f.channel.loseResponse = true
  const pending = await f.act(id, 'withdraw', f.owner, { consent: true, amountFen: 99999, openId: 'other' })
  assert.equal(pending.status, 200)
  assert.equal(pending.data.order.settlement.status, 'processing')
  assert.deepEqual((await f.api('/dashboard', f.owner)).data.walletSummary,
    { availableFen: 0, processingFen: 90, paidFen: 0, manualFen: 0 })
  assert.equal(f.channel.companyCalls, 0)
  await f.restart()
  const recovered = await f.act(id, 'settlement')
  assert.equal(recovered.data.order.settlement.status, 'paid')
  assert.equal(recovered.data.order.settlement.company.status, 'paid')
  assert.equal(f.channel.shareCalls, 1)
  assert.equal(f.channel.companyCalls, 1)
})

test('fees exceeding company revenue or an expired claim retains the 90 fen debt for manual resolution', async t => {
  for (const expired of [false, true]) {
    await t.test(expired ? 'expired' : 'fees exceed the company share', async t => {
      const f = await fixture(t)
      const id = await f.completed()
      if (expired) f.advance(29 * 86400000 + 1000)
      else f.channel.remainingFen = 89
      const response = await f.act(id, 'withdraw', f.owner, { consent: true })
      assert.equal(response.data.order.settlement.status, 'manual')
      assert.equal(f.channel.shareCalls, 0)
      assert.equal(f.channel.companyCalls, 0)
      assert.deepEqual((await f.api('/dashboard', f.owner)).data.walletSummary,
        { availableFen: 0, processingFen: 0, paidFen: 0, manualFen: 90 })
    })
  }
})

test('a 1 fen channel fee is borne by the company while the rider still receives 90 fen', async t => {
  const f = await fixture(t)
  const id = await f.completed()
  f.channel.remainingFen = 99
  const result = await f.act(id, 'withdraw', f.owner, { consent: true })
  assert.equal(result.data.order.settlement.status, 'paid')
  assert.equal(result.data.order.settlement.runnerFen, 90)
  assert.equal(result.data.order.settlement.companyFen, 10)
  assert.equal(result.data.order.settlement.settlementDeductionFen, 1)
  assert.equal(result.data.order.settlement.company.netFen, 9)
  assert.equal(result.data.order.settlement.company.status, 'paid')
})

test('explicit insufficient funds and company rejection expose manual handling without losing rider debt or success', async t => {
  await t.test('insufficient share funds', async t => {
    const f = await fixture(t), id = await f.completed()
    f.channel.shareError = Object.assign(new Error('fixture'), { channelCode: 'NOT_ENOUGH' })
    const result = await f.act(id, 'withdraw', f.owner, { consent: true })
    assert.equal(result.data.order.settlement.status, 'manual')
    assert.equal((await f.api('/dashboard', f.owner)).data.walletSummary.manualFen, 90)
  })
  await t.test('company rejection', async t => {
    const f = await fixture(t), id = await f.completed()
    f.channel.companyError = Object.assign(new Error('fixture'), { channelCode: 'NO_AUTH' })
    const result = await f.act(id, 'withdraw', f.owner, { consent: true })
    assert.equal(result.data.order.settlement.status, 'paid')
    assert.equal(result.data.order.settlement.company.status, 'manual')
    assert.match(result.data.order.settlement.company.reason, /人工|核对/)
  })
})

test('a closed rider share stays owed and a lost company unfreeze never releases the money twice', async t => {
  await t.test('closed share', async t => {
    const f = await fixture(t)
    const id = await f.completed()
    f.channel.closed = true
    assert.equal((await f.act(id, 'withdraw', f.owner, { consent: true })).data.order.settlement.status, 'manual')
    await f.act(id, 'withdraw', f.owner, { consent: true })
    assert.equal(f.channel.shareCalls, 1)
    assert.equal(f.channel.companyCalls, 0)
    assert.equal((await f.api('/dashboard', f.owner)).data.walletSummary.manualFen, 90)
  })
  await t.test('company unfreeze response lost', async t => {
    const f = await fixture(t)
    const id = await f.completed()
    f.channel.loseCompanyResponse = true
    const initial = (await f.act(id, 'withdraw', f.owner, { consent: true })).data.order.settlement
    assert.equal(initial.status, 'paid')
    assert.equal(initial.company.status, 'processing')
    await f.restart()
    assert.equal((await f.act(id, 'settlement')).data.order.settlement.company.status, 'paid')
    assert.equal(f.channel.shareCalls, 1)
    assert.equal(f.channel.companyCalls, 1)
  })
})
