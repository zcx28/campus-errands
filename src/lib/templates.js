const templateFields = ['kind', 'title', 'note', 'pickup', 'destination', 'preference', 'feeFen']

export function rebook(order, scheduled = false) {
  const template = Object.fromEntries(templateFields.map(key => [key, order[key]]))
  uni.setStorageSync('campus-create-template', template)
  const query = 'kind=' + encodeURIComponent(order.kind) + '&rebook=1' + (scheduled ? '&scheduled=1' : '')
  return uni.navigateTo({ url: '/pages/create/index?' + query })
}

export function localRecords(user, type) {
  const key = 'campus:' + user.id + ':' + type
  if (user.legacyPreview && !uni.getStorageSync(key)) {
    const senderItems = uni.getStorageSync('campus:preview-sender:' + type) || []
    const runnerItems = uni.getStorageSync('campus:preview-runner:' + type) || []
    const items = [...new Map([...senderItems, ...runnerItems].map(item => [typeof item === 'string' ? item : item.id, item])).values()]
    uni.setStorageSync(key, items)
  }
  return {
    list: () => uni.getStorageSync(key) || [],
    set: items => uni.setStorageSync(key, items)
  }
}
