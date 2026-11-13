import { fileURLToPath } from 'node:url'
import { openStore } from '../server/store.mjs'
import { createOrders } from '../server/orders.mjs'

const appId = process.env.WECHAT_APP_ID || ''
if (process.env.CAMPUS_MODE !== 'live' || !/^wx[\da-f]{16}$/i.test(appId)) {
  throw new Error('请在正式后端主机上运行，并指定实际使用的 AppID 和数据库')
}
const scope = 'live:' + appId
const [command, orderId, feedbackId, status] = process.argv.slice(2)
if (!(command === 'list' && !orderId) && !(command === 'set' && /^[\da-f]{32}$/.test(orderId || '') && feedbackId && status)) {
  throw new Error('用法：feedback.mjs list 或 feedback.mjs set <订单号> <反馈号> <处理中|已处理>')
}
const store = openStore(process.env.CAMPUS_DB || fileURLToPath(new URL('../.runtime/live.sqlite', import.meta.url)))
try {
  if (command === 'list') {
    const entries = store.list(scope, 'order').flatMap(order => order.feedback
      .filter(item => item.status !== '已处理').map(item => ({ orderId: order.id, ...item })))
    console.log(JSON.stringify(entries, null, 2))
  } else {
    const orders = createOrders(store, { now: Date.now, mode: 'live', liveScope: scope })
    const entry = orders.resolveFeedback(orderId, feedbackId, status)
    console.log(JSON.stringify({ id: entry.id, status: entry.status, updatedAt: entry.updatedAt }))
  }
} finally { store.close() }
