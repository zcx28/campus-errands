import { requireThat } from './errors.mjs'

export function createProfiles(store) {
  function read(actor) {
    const account = store.get(actor.scope, 'account', actor.id)
    requireThat(account, 401, 'SESSION_EXPIRED', '请重新登录')
    return {
      id: actor.id, name: account.name, avatarId: account.avatarId || '',
      avatar: account.avatar || actor.avatar || '', role: actor.role,
      mode: actor.mode, canRun: actor.canRun
    }
  }

  function update(actor, input) {
    requireThat(input && typeof input === 'object' && !Array.isArray(input),
      400, 'INVALID_PROFILE', '请检查个人资料')
    return store.transaction(() => {
      const account = store.get(actor.scope, 'account', actor.id)
      requireThat(account, 401, 'SESSION_EXPIRED', '请重新登录')
      const changes = {}
      if (Object.hasOwn(input, 'name')) {
        requireThat(typeof input.name === 'string' && !/[\p{Cc}\p{Cs}]/u.test(input.name),
          400, 'INVALID_NAME', '名字不能包含控制字符')
        const name = input.name.trim()
        requireThat([...name].length >= 1 && [...name].length <= 24,
          400, 'INVALID_NAME', '名字须为 1 至 24 个字')
        changes.name = name
      }
      if (Object.hasOwn(input, 'avatarId')) {
        const avatarId = input.avatarId == null ? '' : input.avatarId
        requireThat(typeof avatarId === 'string', 400, 'INVALID_AVATAR', '请重新上传头像')
        if (avatarId) {
          const image = /^[\da-f-]{36}$/i.test(avatarId) && store.image(actor.scope, avatarId)
          requireThat(image && image.owner === actor.id && image.purpose === 'avatar',
            400, 'INVALID_AVATAR', '请选择自己上传的头像')
        }
        changes.avatarId = avatarId
      }
      store.set(actor.scope, 'account', actor.id, { ...account, ...changes })
      return read(actor)
    })
  }

  return { read, update }
}
