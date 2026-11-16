import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from '../server/index.mjs'

let app, base
let clock = Date.parse('2026-11-14T13:00:00+08:00')
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWMwdgn9DwADRgHMzSX+5QAAAABJRU5ErkJggg==', 'base64')
const draft = (overrides = {}) => ({
  requestId: 'test-order', kind: 'parcel', title: '代取一件快递',
  pickup: '校园快递服务站', destination: '荔园 3 栋楼下',
  dueAt: clock + 3600000, feeFen: 390, pickupCode: '0021', preference: 'any',
  ...overrides
})

before(async () => {
  app = createServer({ mode: 'preview', filename: ':memory:', now: () => clock })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  base = 'http://127.0.0.1:' + app.address().port
})
after(async () => {
  if (app) await new Promise(resolve => app.close(resolve))
})

async function request(path, { token, role = 'sender', body } = {}) {
  const response = await fetch(base + '/api' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token, 'X-Campus-Role': role } : {}),
      ...(body === undefined || body instanceof FormData ? {} : { 'Content-Type': 'application/json' })
    },
    body: body === undefined || body instanceof FormData ? body : JSON.stringify(body)
  })
  return { status: response.status, data: await response.json() }
}
async function session() {
  return (await request('/session', { body: {} })).data.token
}
const get = (token, id, role) => request('/orders/' + id, { token, role })
const action = (token, id, operation, role, body = {}) =>
  request('/orders/' + id + '/' + operation, { token, role, body })

test('proof uploads reject a signature alone and a truncated PNG with a readable header', async () => {
  const token = await session()
  for (const bytes of [image.subarray(0, 8), image.subarray(0, -18)]) {
    const body = new FormData()
    body.append('purpose', 'delivery')
    body.append('file', new Blob([bytes], { type: 'image/png' }), 'truncated.png')
    const response = await request('/media', { token, role: 'runner', body })
    assert.equal(response.status, 400)
    assert.equal(response.data.code, 'INVALID_IMAGE')
  }
})

test('orders omit removed form fields and a reserved runner can read task details', async () => {
  const token = await session()
  const outsider = await session()
  const input = draft({ kind: 'takeaway', pickupCode: '', portions: 2, note: '两份外卖，请送到楼下', contact: '13800138000' })
  const created = await request('/orders', { token, body: input })
  assert.equal(created.status, 201)
  const id = created.data.order.id
  assert.equal(created.data.order.area, undefined)
  assert.equal(created.data.order.tail, '')
  const reserved = (await action(token, id, 'reserve', 'runner')).data.order
  assert.equal(reserved.pickup, input.pickup)
  assert.equal(reserved.destination, input.destination)
  assert.equal(reserved.note, input.note)
  assert.equal(reserved.portions, 2)
  assert.equal(reserved.contact, undefined)
  assert.equal(reserved.images, undefined)
  assert.equal((await get(outsider, id, 'runner')).status, 404)
  const detail = (await get(token, id, 'runner')).data.order
  assert.equal(detail.destination, input.destination)
  await action(token, id, 'pay', 'sender')
  const accepted = (await action(token, id, 'accept', 'runner')).data.order
  assert.equal(accepted.contact, input.contact)
})

test('a parcel request crosses both roles with verified preview payment and private proof', async () => {
  const token = await session()
  const outsider = await session()
  const created = await request('/orders', { token, body: draft() })
  assert.equal(created.status, 201)
  const id = created.data.order.id
  const repeated = await request('/orders', { token, body: draft() })
  assert.equal(repeated.data.order.id, id)
  const hall = await request('/dashboard', { token, role: 'runner' })
  assert.equal(hall.data.hall[0].id, id)
  assert.equal(hall.data.hall[0].pickupCode, undefined)
  assert.equal(hall.data.hall[0].destination, undefined)
  assert.equal((await get(outsider, id)).status, 404)
  const reserve = await action(token, id, 'reserve', 'runner')
  assert.equal(reserve.data.order.stage, 'reserved')
  assert.equal(reserve.data.order.pickup, draft().pickup)
  assert.equal(reserve.data.order.destination, draft().destination)
  assert.equal((await get(token, id, 'runner')).data.order.pickupCode, undefined)
  assert.equal((await action(token, id, 'accept', 'runner')).status, 409)
  const pay = await action(token, id, 'pay', 'sender')
  assert.equal(pay.data.order.stage, 'awaiting_acceptance')
  assert.equal(pay.data.order.payment.channel, 'preview')
  assert.equal((await action(token, id, 'accept', 'runner')).data.order.stage, 'accepted')
  assert.equal((await get(token, id, 'runner')).data.order.pickupCode, '0021')
  assert.equal((await action(token, id, 'cancel', 'sender')).status, 409)
  assert.equal((await action(token, id, 'pickup', 'runner')).data.order.stage, 'delivering')
  assert.equal((await action(token, id, 'deliver', 'runner')).status, 400)
  const form = new FormData()
  form.append('purpose', 'delivery')
  form.append('file', new Blob([image], { type: 'image/png' }), 'proof.png')
  const upload = await request('/media', { token, role: 'runner', body: form })
  assert.equal(upload.status, 201)
  const media = (sessionToken, role) => fetch(base + '/api/media/' + upload.data.id, {
    headers: { Authorization: 'Bearer ' + sessionToken, 'X-Campus-Role': role }
  })
  assert.equal((await media(token, 'sender')).status, 404)
  assert.equal((await action(token, id, 'deliver', 'runner', { images: [upload.data.id] })).data.order.stage, 'delivered')
  assert.equal((await media(outsider, 'sender')).status, 404)
  const read = await media(token, 'sender')
  assert.equal(read.status, 200)
  assert.deepEqual(Buffer.from(await read.arrayBuffer()), image)
  assert.equal((await action(token, id, 'confirm', 'sender')).data.order.stage, 'completed')
})

test('takeaway fields keep leading zeroes; cancellation is idempotent and refund stays on the original payment', async () => {
  const token = await session()
  const { data } = await request('/orders', { token, body: draft({
    kind: 'takeaway', title: '帮取外卖', area: '宿舍区', pickupCode: '', tail: '0008', portions: 2
  }) })
  assert.equal(data.order.tail, '0008')
  assert.equal(data.order.area, '宿舍区')
  const id = data.order.id
  await action(token, id, 'reserve', 'runner')
  const paid = (await action(token, id, 'pay', 'sender')).data.order.payment
  const cancelled = (await action(token, id, 'cancel', 'sender')).data.order
  assert.equal(cancelled.stage, 'cancelled')
  assert.equal(cancelled.payment.status, 'refunded')
  assert.equal(cancelled.payment.id, paid.id)
  assert.equal((await action(token, id, 'cancel', 'sender')).data.order.payment.id, paid.id)
  assert.equal((await action(token, id, 'accept', 'runner')).status, 409)
})

test('runner eligibility, stale reservations and duplicate claims are enforced by the server', async () => {
  const token = await session()
  const constrained = await request('/orders', { token, body: draft({ preference: 'female' }) })
  assert.equal((await action(token, constrained.data.order.id, 'reserve', 'runner')).status, 403)
  const { data } = await request('/orders', { token, body: draft({ requestId: 'stale' }) })
  const id = data.order.id
  const claims = await Promise.all([
    action(token, id, 'reserve', 'runner'), action(token, id, 'reserve', 'runner')
  ])
  assert.deepEqual(claims.map(result => result.status).sort(), [200, 409])
  clock += 11 * 60_000
  assert.equal((await action(token, id, 'pay', 'sender')).status, 409)
  assert.equal((await get(token, id, 'sender')).data.order.stage, 'matching')
})

test('a takeaway whose paid reservation expires can be matched again after its original refund', async () => {
  const token = await session()
  const { data } = await request('/orders', { token, body: draft({
    kind: 'takeaway', pickup: '南门外卖架', title: '帮取外卖', pickupCode: '', tail: '0008', portions: 2
  }) })
  const id = data.order.id
  await action(token, id, 'reserve', 'runner')
  const first = (await action(token, id, 'pay', 'sender')).data.order.payment.id
  clock += 11 * 60_000
  assert.equal((await get(token, id, 'sender')).data.order.stage, 'matching')
  const wallet = (await request('/dashboard', { token })).data.wallet
  assert.equal(wallet.find(item => item.paymentId === first).status, 'refunded')
  await action(token, id, 'reserve', 'runner')
  assert.notEqual((await action(token, id, 'pay', 'sender')).data.order.payment.id, first)
  const accepted = (await action(token, id, 'accept', 'runner')).data.order
  assert.equal(accepted.tail, '0008')
  assert.equal(accepted.portions, 2)
  await action(token, id, 'pickup', 'runner')
  const form = new FormData()
  form.append('purpose', 'delivery')
  form.append('file', new Blob([image], { type: 'image/png' }), 'proof.png')
  const upload = await request('/media', { token, role: 'runner', body: form })
  assert.equal((await action(token, id, 'deliver', 'runner', { images: [upload.data.id] })).data.order.stage, 'delivered')
  assert.equal((await action(token, id, 'confirm', 'sender')).data.order.stage, 'completed')
})
