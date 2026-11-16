import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openStore } from '../server/store.mjs'
import { createProfiles } from '../server/profile.mjs'

test('profile updates retain account identity and expose only public fields', t => {
  const store = openStore(':memory:')
  t.after(() => store.close())
  const profiles = createProfiles(store)
  const actor = { id: 'member-one', scope: 'live:profile-test', role: 'member', mode: 'live', canRun: true }
  store.set(actor.scope, 'account', actor.id, { name: '同学', openId: 'private-open-id', extra: 'retained' })
  const user = profiles.update(actor, { name: '  小林😀  ', openId: 'attacker-value', extra: 'changed' })
  assert.equal(user.name, '小林😀')
  assert.equal(user.id, actor.id)
  assert.equal(user.canRun, true)
  assert.equal(user.openId, undefined)
  assert.equal(user.extra, undefined)
  assert.equal(user.scope, undefined)
  assert.equal(store.get(actor.scope, 'account', actor.id).openId, 'private-open-id')
  assert.equal(store.get(actor.scope, 'account', actor.id).extra, 'retained')
  assert.equal(profiles.update(actor, { name: '😀'.repeat(24) }).name, '😀'.repeat(24))
  for (const name of ['', '   ', '😀'.repeat(25), '小\n林', '\u0000小林', '小林\u007f', '\ud800']) {
    assert.throws(() => profiles.update(actor, { name }), { code: 'INVALID_NAME', status: 400 })
  }
  assert.equal(profiles.read(actor).name, '😀'.repeat(24))
})

test('a profile can bind only its own avatar upload in its scope', t => {
  const store = openStore(':memory:')
  t.after(() => store.close())
  const profiles = createProfiles(store)
  const actor = { id: 'member-one', scope: 'preview-one', role: 'member', mode: 'preview', canRun: true }
  store.set(actor.scope, 'account', actor.id, { name: '同学', avatar: 'avatar' })
  const own = randomUUID(), foreign = randomUUID(), proof = randomUUID(), otherScope = randomUUID()
  store.saveImage(actor.scope, own, actor.id, 'avatar', 'image/png', Buffer.from('fixture'))
  store.saveImage(actor.scope, foreign, 'member-two', 'avatar', 'image/png', Buffer.from('fixture'))
  store.saveImage(actor.scope, proof, actor.id, 'delivery', 'image/png', Buffer.from('fixture'))
  store.saveImage('preview-two', otherScope, actor.id, 'avatar', 'image/png', Buffer.from('fixture'))
  assert.equal(profiles.update(actor, { avatarId: own }).avatarId, own)
  for (const avatarId of [foreign, proof, otherScope, randomUUID(), 'https://example.com/avatar.png', 12]) {
    assert.throws(() => profiles.update(actor, { name: '不能被写入', avatarId }), { code: 'INVALID_AVATAR' })
    assert.equal(profiles.read(actor).avatarId, own)
    assert.equal(profiles.read(actor).name, '同学')
  }
  assert.equal(profiles.update(actor, { avatarId: null }).avatarId, '')
  assert.equal(profiles.read(actor).avatar, 'avatar')
  assert.throws(() => profiles.read({ ...actor, id: 'missing' }), { status: 401 })
})
