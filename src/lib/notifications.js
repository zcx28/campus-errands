import { api, mode } from './api.js'

export async function updateNotifications(settings, enabled) {
  if (!enabled || mode.value === 'preview') return api('/notification-settings', 'POST', { enabled })
  if (!settings?.ready || !settings.templateId) throw new Error('微信通知尚未开放，请稍后再试')
  // #ifdef MP-WEIXIN
  const result = await new Promise((resolve, reject) => uni.requestSubscribeMessage({
    tmplIds: [settings.templateId], success: resolve,
    fail: () => reject(new Error('微信通知授权未完成，请重试'))
  }))
  if (result[settings.templateId] !== 'accept') throw new Error('允许微信订阅后才能接收本次提醒')
  return api('/notification-settings', 'POST', {
    enabled: true, accepted: true, templateId: settings.templateId,
    grantId: 'grant-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
  })
  // #endif
  // #ifndef MP-WEIXIN
  throw new Error('请在微信小程序中授权通知')
  // #endif
}
