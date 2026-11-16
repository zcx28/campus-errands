import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { ApiError, requireThat } from './errors.mjs'

const SESSION_TTL = 30 * 24 * 3600 * 1000
export const campus = '粤海校区'
export const areas = ['宿舍区', '教学区', '生活区']
export const previewScope = 'preview:campus'
export const previewPeople = {
  sender: { id: 'preview-sender', name: '林同学', avatar: 'avatar' },
  runner: { id: 'preview-runner', name: '陈同学', avatar: 'runner', gender: 'male' }
}
const digest = value => createHash('sha256').update(value).digest('hex')

export function createSessions(store, { mode, env, now, request = fetch }) {
  const liveScope = 'live:' + (env.WECHAT_APP_ID || '')
  let runners = {}
  if (mode === 'live') {
    runners = JSON.parse(env.CAMPUS_RUNNERS_JSON || '{}')
    if (!runners || typeof runners !== 'object' || Array.isArray(runners)) {
      throw new Error('CAMPUS_RUNNERS_JSON 须为按微信 OpenID 索引的对象')
    }
  }

  function runnerByActor(id) {
    const person = store.get(liveScope, 'account', id)
    const config = person && Object.hasOwn(runners, person.openId) ? runners[person.openId] : null
    const openRunner = ['direct_v3', 'direct_wallet_v3'].includes(env.CAMPUS_WECHAT_PAY) && env.CAMPUS_OPEN_RUNNERS === 'true' &&
      config?.approved !== false && person?.openId
    if (config?.approved !== true && !openRunner) return null
    const merchant = config?.payEnabled === true && typeof config.subMchId === 'string' &&
      /^\d{1,32}$/.test(config.subMchId)
      ? { subMchId: config.subMchId, displayName: config.merchantName || person.name }
      : null
    return { gender: config?.gender || person.gender, merchant, openId: person.openId,
      canSelfTest: config?.approved === true && config.acceptance === true }
  }

  function describe(session, role) {
    const scope = session.scope
    if (mode === 'preview' && scope !== previewScope) return { ...previewPeople[role], role, scope, mode, canRun: true }
    const person = store.get(scope, 'account', session.actor)
    requireThat(person, 401, 'SESSION_EXPIRED', '请重新登录')
    const runner = mode === 'preview' ? { gender: person.gender } : runnerByActor(session.actor)
    const canRun = !!runner
    requireThat(role !== 'runner' || canRun, 403, 'ROLE_UNAVAILABLE', '接单权限尚未开通')
    return {
      id: session.actor, name: person.name, avatar: person.avatar, avatarId: person.avatarId,
      legacyPreview: person.legacyPreview, role, scope, mode, canRun,
      openId: person.openId,
      gender: runner?.gender,
      merchant: runner?.merchant, canSelfTest: runner?.canSelfTest === true
    }
  }

  async function start({ code, member }) {
    let session
    if (mode === 'preview') {
      if (member === true) {
        session = { scope: previewScope, actor: randomBytes(16).toString('hex') }
        store.set(previewScope, 'account', session.actor, { name: '林同学', avatar: 'avatar', gender: 'male' })
      } else session = { scope: randomUUID(), actor: previewPeople.sender.id }
    } else {
      requireThat(/^wx[\da-f]{16}$/i.test(env.WECHAT_APP_ID || '') && env.WECHAT_APP_SECRET,
        503, 'WECHAT_NOT_CONFIGURED', '微信登录尚未配置')
      requireThat(typeof code === 'string' && code.length > 0 && code.length < 200,
        400, 'INVALID_LOGIN', '请重新打开小程序登录')
      const params = new URLSearchParams({
        appid: env.WECHAT_APP_ID, secret: env.WECHAT_APP_SECRET,
        js_code: code, grant_type: 'authorization_code'
      })
      let result
      try {
        const response = await request('https://api.weixin.qq.com/sns/jscode2session?' + params, {
          signal: AbortSignal.timeout(8000),
          redirect: 'error'
        })
        if (response.ok) result = await response.json()
      } catch {
        throw new ApiError(502, 'WECHAT_UNAVAILABLE', '微信登录暂不可用，请稍后重试')
      }
      requireThat(result && !result.errcode && /^[\w-]{1,128}$/.test(result.openid || ''),
        401, 'INVALID_LOGIN', '登录凭证已失效，请重试')
      const actor = digest(env.WECHAT_APP_ID + ':' + result.openid).slice(0, 32)
      session = { scope: liveScope, actor }
      if (!store.get(liveScope, 'account', actor)) {
        const runner = Object.hasOwn(runners, result.openid) ? runners[result.openid] : null
        store.set(liveScope, 'account', actor, { name: runner?.name || '校园用户', openId: result.openid })
      }
    }
    const token = randomBytes(32).toString('base64url')
    store.set('auth', 'session', digest(token), { ...session, expiresAt: now() + SESSION_TTL })
    return { token, mode }
  }

  function authorize(headers) {
    const token = /^Bearer ([\w-]{43})$/.exec(headers.authorization || '')?.[1]
    let session = token && store.get('auth', 'session', digest(token))
    const validScope = mode === 'live' ? session?.scope === liveScope
      : session?.scope === previewScope || /^[\da-f-]{36}$/.test(session?.scope || '')
    requireThat(session && validScope && session.expiresAt > now(), 401, 'SESSION_EXPIRED', '会话已过期，请重新登录')
    const role = ['runner', 'member'].includes(headers['x-campus-role']) ? headers['x-campus-role'] : 'sender'
    if (mode === 'preview' && role === 'member' && session.scope !== previewScope) {
      session = store.transaction(() => {
        const actor = digest('preview-member:' + session.scope).slice(0, 32)
        if (!store.get(previewScope, 'account', actor)) {
          store.migratePreview(session.scope, previewScope, actor)
          store.set(previewScope, 'account', actor, { name: '林同学', avatar: 'avatar', gender: 'male', legacyPreview: true })
        }
        const current = { ...session, scope: previewScope, actor }
        store.set('auth', 'session', digest(token), current)
        return current
      })
    }
    return describe(session, role)
  }

  return { start, authorize, runnerByActor, liveScope }
}
