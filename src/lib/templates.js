const templateFields = ['kind', 'title', 'note', 'pickup', 'destination', 'area', 'preference', 'feeFen']

export function rebook(order, scheduled = false) {
  const template = Object.fromEntries(templateFields.map(key => [key, order[key]]))
  uni.setStorageSync('campus-create-template', template)
  const query = 'kind=' + encodeURIComponent(order.kind) + '&rebook=1' + (scheduled ? '&scheduled=1' : '')
  return uni.navigateTo({ url: '/pages/create/index?' + query })
}

export function localRecords(user, type) {
  const key = 'campus:' + user.id + ':' + type
  return {
    list: () => uni.getStorageSync(key) || [],
    set: items => uni.setStorageSync(key, items)
  }
}
