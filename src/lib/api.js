import { ref } from 'vue'

const origin = (import.meta.env.VITE_CAMPUS_API_ORIGIN || '').replace(/\/$/, '')
let base = origin + '/api'
// #ifdef MP-WEIXIN
if (!origin) base = 'http://127.0.0.1:4178/api'
// #endif
const sessionKey = 'campus-session:' + base
export const mode = ref(origin ? 'live' : 'preview')
export const acceptanceBuild = import.meta.env.VITE_CAMPUS_ACCEPTANCE === 'true'
let token = uni.getStorageSync(sessionKey) || ''
let connecting = null

function request(path, { method = 'GET', data, authenticated = false } = {}) {
  return new Promise((resolve, reject) => {
    uni.request({
      url: base + path, method, data, timeout: 10000,
      header: authenticated ? headers() : {},
      success(response) {
        if (response.statusCode >= 200 && response.statusCode < 300) return resolve(response.data)
        const error = new Error(response.data?.message || '服务暂不可用，请稍后重试')
        error.status = response.statusCode
        error.code = response.data?.code
        reject(error)
      },
      fail: () => reject(new Error('连接失败，请检查网络后重试'))
    })
  })
}

function headers() {
  return { Authorization: 'Bearer ' + token, 'X-Campus-Role': 'member' }
}

function wechatCode() {
  // #ifdef MP-WEIXIN
  return new Promise((resolve, reject) => uni.login({
    provider: 'weixin',
    success: result => result.code ? resolve(result.code) : reject(new Error('微信登录暂不可用')),
    fail: () => reject(new Error('微信登录失败，请重试'))
  }))
  // #endif
  // #ifndef MP-WEIXIN
  return Promise.reject(new Error('请在微信小程序打开正式版'))
  // #endif
}

async function session() {
  if (!connecting) connecting = (async () => {
    const result = await request('/health')
    if (!['preview', 'live'].includes(result.mode) || (origin && result.mode !== 'live')) {
      throw new Error('接口环境与当前版本不一致')
    }
    mode.value = result.mode
    if (token) return
    const code = mode.value === 'live' ? await wechatCode() : undefined
    const data = await request('/session', { method: 'POST', data: code ? { code, member: true } : { member: true } })
    token = data.token
    uni.setStorageSync(sessionKey, token)
  })().finally(() => { connecting = null })
  return connecting
}

let ready = false
export async function api(path, method = 'GET', data) {
  if (!ready || !token) {
    await session()
    ready = true
  }
  try {
    return await request(path, { method, data, authenticated: true })
  } catch (error) {
    if (error.status !== 401) throw error
    token = ''
    uni.removeStorageSync(sessionKey)
    await session()
    return request(path, { method, data, authenticated: true })
  }
}

export const getDashboard = () => api('/dashboard')
export const getOrder = id => api('/orders/' + id)
export const orderAction = (id, action, data = {}) => api('/orders/' + id + '/' + action, 'POST', data)

export async function uploadImage(filePath, purpose) {
  await session()
  return new Promise((resolve, reject) => uni.uploadFile({
    url: base + '/media', filePath, name: 'file', formData: { purpose }, header: headers(),
    success(result) {
      let response
      try { response = JSON.parse(result.data) } catch {}
      if (result.statusCode === 201 && response?.id) resolve(response.id)
      else reject(new Error(response?.message || '上传失败，请重试'))
    },
    fail: () => reject(new Error('上传失败，请检查网络后重试'))
  }))
}

export function loadImage(id) {
  return new Promise((resolve, reject) => uni.downloadFile({
    url: base + '/media/' + id, header: headers(),
    success(result) {
      if (result.statusCode === 200) resolve(result.tempFilePath)
      else reject(new Error('无法查看这张凭证'))
    },
    fail: () => reject(new Error('图片加载失败'))
  }))
}

export function payInWechat(clientParams) {
  // #ifdef MP-WEIXIN
  return new Promise((resolve, reject) => uni.requestPayment({
    provider: 'wxpay', ...clientParams, success: resolve, fail: reject
  }))
  // #endif
  // #ifndef MP-WEIXIN
  return Promise.reject(new Error('请在微信小程序付款'))
  // #endif
}

export function supportsWechatTransfer() {
  // #ifdef MP-WEIXIN
  return wx.canIUse('requestMerchantTransfer')
  // #endif
  // #ifndef MP-WEIXIN
  return false
  // #endif
}

export function receiveInWechat(clientParams) {
  if (!supportsWechatTransfer()) return Promise.reject(new Error('请使用支持收款确认的新版微信小程序客户端'))
  // #ifdef MP-WEIXIN
  return new Promise((resolve, reject) => wx.requestMerchantTransfer({ ...clientParams, success: resolve, fail: reject }))
  // #endif
}
