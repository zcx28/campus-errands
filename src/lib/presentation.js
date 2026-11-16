export const services = [
  { id: 'parcel', name: '代取快递', title: '代取一件快递', lines: ['代取一件', '快递'], description: '从校园快递点取件，送到约好的地方。' },
  { id: 'takeaway', name: '帮取外卖', title: '帮我取份外卖', lines: ['帮我取份', '外卖'], description: '从校门或取餐点取餐，送到你手上。' }
]
export const service = kind => services.find(item => item.id === kind) || services[0]
export const preferences = [
  { id: 'any', label: '不限' }, { id: 'male', label: '男' }, { id: 'female', label: '女' }
]
export const state = {
  matching: { label: '正在匹配', color: 'blue', detail: '任务已发布，正在等待接单员。', percent: 12 },
  reserved: { label: '待付款', color: 'amber', detail: '已匹配接单员，付款后可正式接单。', percent: 25 },
  awaiting_acceptance: { label: '待接单', color: 'amber', detail: '已付款，正在等待接单员确认。', percent: 30 },
  rematch_pending: { label: '退款后重新匹配', color: 'amber', detail: '接单未完成，原路退款后将重新匹配。', percent: 20 },
  accepted: { label: '已接单', color: 'amber', detail: '接单员正准备去取件。', percent: 35 },
  delivering: { label: '配送中', color: 'blue', detail: '物品已经取到，正在送往约定地点。', percent: 60 },
  delivered: { label: '待确认', color: 'amber', detail: '接单员已送达，请核对凭证。', percent: 100 },
  completed: { label: '已完成', color: 'green', detail: '发单人已确认收到。', percent: 100 },
  cancelled: { label: '已取消', color: 'neutral', detail: '任务已取消。', percent: 0 }
}
export const paymentLabels = {
  pending: '核实中', paid: '已付款', closed: '已关单',
  refund_requested: '正在核实退款', refund_pending: '退款处理中', refunded: '已退款', refund_exception: '退款异常', refund_closed: '退款已关闭'
}
export const incomeLabels = { held: '待确认送达', credited: '已计入收益钱包', available: '可提现', processing: '微信核实中', paid: '已到微信零钱', manual: '需人工核对' }
export const money = fen => '¥' + ((Number(fen) || 0) / 100).toFixed(2)
export function yuanToFen(value) {
  const parts = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(String(value).trim())
  return parts ? Number(parts[1]) * 100 + Number((parts[2] || '').padEnd(2, '0')) : 0
}
export const pad = value => String(value).padStart(2, '0')
export function dateText(value) {
  if (!value) return ''
  const date = new Date(value)
  return (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
}
export const dateValue = (time = Date.now()) => {
  const d = new Date(time)
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}
export function navigate(path, params = {}) {
  const query = Object.entries(params).filter(([, value]) => value)
    .map(([key, value]) => key + '=' + encodeURIComponent(value)).join('&')
  return uni.navigateTo({ url: '/pages/' + path + '/index' + (query ? '?' + query : '') })
}
export const goTab = name => uni.reLaunch({ url: '/pages/' + name + '/index' })
export const back = () => getCurrentPages().length > 1 ? uni.navigateBack() : goTab('home')
export const toast = title => uni.showToast({ title, icon: 'none' })
export function confirmModal(title, content, confirmText = '确认') {
  return new Promise(resolve => uni.showModal({
    title, content, confirmText, confirmColor: '#D12A48',
    success: response => resolve(response.confirm), fail: () => resolve(false)
  }))
}
export function chooseImages(count) {
  return new Promise((resolve, reject) => uni.chooseImage({
    count, sizeType: ['compressed'], sourceType: ['album', 'camera'],
    success: result => resolve(result.tempFilePaths),
    fail: error => /cancel/i.test(error.errMsg || '') ? resolve([]) : reject(new Error('无法打开照片，请重试'))
  }))
}
