import { createServer as createHttpServer } from 'node:http'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import sharp from 'sharp'
import { openStore } from './store.mjs'
import { ApiError, requireThat } from './errors.mjs'
import { areas, createSessions, previewScope } from './session.mjs'
import { createOrders } from './orders.mjs'
import { createWechatPay, notices } from './wechat-pay.mjs'
import { createProfiles } from './profile.mjs'
import { createNotifications } from './notifications.mjs'
import { createWallet } from './wallet.mjs'

const defaultFile = fileURLToPath(new URL('../.runtime/preview.sqlite', import.meta.url))
const dist = fileURLToPath(new URL('../dist/build/h5/', import.meta.url))
const imageLimit = 4 * 1024 * 1024
const imagePixelLimit = 25_000_000
const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2'
}
const financial = new Set(['pay', 'refresh', 'cancel', 'withdraw', 'settlement'])
const mutating = new Set(['reserve', 'accept', 'pickup', 'deliver', 'confirm', 'message', 'feedback', 'review'])

async function body(req, max = 20 * 1024) {
  requireThat(!(Number(req.headers['content-length']) > max), 413, 'BODY_TOO_LARGE', '上传文件太大')
  const chunks = []
  let bytes = 0
  for await (const part of req) {
    bytes += part.length
    requireThat(bytes <= max, 413, 'BODY_TOO_LARGE', '上传文件太大')
    chunks.push(part)
  }
  return Buffer.concat(chunks)
}
async function object(req) {
  const raw = await body(req)
  if (!raw.length) return {}
  try {
    const result = JSON.parse(raw)
    if (result && typeof result === 'object' && !Array.isArray(result)) return result
  } catch {}
  throw new ApiError(400, 'INVALID_BODY', '请求数据格式错误')
}
function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(value))
}

function campusPoints(value) {
  const points = JSON.parse(value || '{"parcel":[],"takeaway":[],"destinations":{}}')
  const validList = list => Array.isArray(list) && list.every(point =>
    typeof point === 'string' && point.length > 0 && point.length <= 120 && point === point.trim())
  if (!validList(points?.parcel) || !validList(points?.takeaway) || !points?.destinations ||
    typeof points.destinations !== 'object' || Array.isArray(points.destinations) ||
    !Object.entries(points.destinations).every(([area, list]) => areas.includes(area) && validList(list))) {
    throw new Error('CAMPUS_POINTS_JSON 须包含 parcel、takeaway 和按区域分组的 destinations')
  }
  return points
}

function detectedType(data) {
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg'
  if (data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP') return 'image/webp'
}
async function saveImage(req, actor, store) {
  let form
  const raw = await body(req, imageLimit + 128 * 1024)
  try {
    form = await new Response(raw, { headers: { 'Content-Type': req.headers['content-type'] || '' } }).formData()
  } catch {
    throw new ApiError(400, 'INVALID_IMAGE', '请重新选择照片')
  }
  const purpose = form.get('purpose')
  requireThat(purpose === 'avatar' || (purpose === 'pickup' && actor.role !== 'runner') ||
    (purpose === 'delivery' && actor.role !== 'sender'),
    403, 'INVALID_PURPOSE', '当前身份无法上传该凭证')
  const file = form.get('file')
  requireThat(file instanceof File && file.size > 0 && file.size <= imageLimit, 400,
    'INVALID_IMAGE', '请选择不超过 4 MB 的照片')
  const data = Buffer.from(await file.arrayBuffer())
  const mime = detectedType(data)
  requireThat(mime, 400, 'INVALID_IMAGE', '请选择 JPG、PNG 或 WebP 照片')
  try {
    // Force pixel decoding without allocating a full-size output buffer.
    await sharp(data, { limitInputPixels: imagePixelLimit, animated: true })
      .resize(1, 1, { fit: 'fill', fastShrinkOnLoad: false }).raw().toBuffer()
  } catch {
    throw new ApiError(400, 'INVALID_IMAGE', '照片损坏或尺寸过大，请重新选择')
  }
  const id = randomUUID()
  store.saveImage(actor.scope, id, actor.id, purpose, mime, data)
  return { id }
}

async function staticFile(req, res, path) {
  const root = resolve(dist)
  const file = resolve(root, '.' + (path === '/' ? '/index.html' : path))
  if (!file.startsWith(root + sep)) return send(res, 404, { message: '找不到页面' })
  try {
    if (!(await stat(file)).isFile()) throw new Error('not a file')
    const contents = await readFile(file)
    res.writeHead(200, {
      'Content-Type': mimeTypes[extname(file)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff'
    })
    res.end(req.method === 'HEAD' ? undefined : contents)
  } catch {
    send(res, 404, { message: path === '/' ? '请先运行 npm run build:h5 或使用 npm run dev' : '找不到文件' })
  }
}

export function createServer({
  mode = process.env.CAMPUS_MODE || 'preview',
  filename = process.env.CAMPUS_DB || defaultFile.replace('preview.sqlite', mode + '.sqlite'),
  env = process.env, now = Date.now, gateway: injectedGateway, request = fetch
} = {}) {
  if (!['preview', 'live'].includes(mode)) throw new Error('CAMPUS_MODE 应为 preview 或 live')
  const gateway = mode === 'live' ? injectedGateway ?? createWechatPay({ env, now, request }) : null
  const points = mode === 'live' ? campusPoints(env.CAMPUS_POINTS_JSON) : null
  const store = openStore(filename)
  const { start, authorize, liveScope, runnerByActor } = createSessions(store, { mode, env, now, request })
  const profiles = createProfiles(store)
  const notifications = createNotifications(store, { mode, env, now, request })
  const wallet = mode === 'preview' || gateway?.wallet ? createWallet(store, { mode, now, gateway, liveScope }) : null
  const orders = createOrders(store, { mode, now, gateway, liveScope, runnerByActor, points, wallet,
    acceptanceOnly: mode === 'live' && env.CAMPUS_ACCEPTANCE_ONLY === 'true', onChange: notifications.enqueue })
  if (mode === 'preview') {
    const samples = [
      { kind: 'parcel', title: '代取一件快递', pickup: '校园快递服务站 2 号窗口', pickupCode: 'TEST-0021', feeFen: 390 },
      { kind: 'takeaway', title: '帮取两份外卖', pickup: '南门外卖架 B 区', portions: 2, feeFen: 490 },
      { kind: 'parcel', title: '明天帮取一件快递', pickup: '校园快递服务站 2 号窗口', pickupCode: 'TEST-0032', feeFen: 390, scheduled: true }
    ]
    for (const [index, sample] of samples.entries()) {
      const actor = { id: 'demo-publisher-' + index, name: index === 1 ? '周同学' : '陈同学', scope: previewScope, role: 'member' }
      if (!store.get(previewScope, 'account', actor.id)) store.set(previewScope, 'account', actor.id, { name: actor.name, avatar: 'runner' })
      orders.create(actor, { ...sample, requestId: 'sample-' + new Date(now()).toISOString().slice(0, 10),
        destination: '荔园 3 栋楼下', dueAt: now() + (sample.scheduled ? 26 : 2) * 3600_000,
        note: '演示任务，可查看取送要求并体验锁单。', images: [] })
    }
  }
  const server = createHttpServer(async (req, res) => {
    const method = req.method
    try {
      const url = new URL(req.url, 'http://localhost')
      const path = url.pathname
      if (!path.startsWith('/api/')) {
        return await staticFile(req, res, decodeURIComponent(path))
      }
      if (path === '/api/health' && method === 'GET') {
        return send(res, 200, { ok: true, mode, wechatPayments: !!gateway,
          ...(gateway?.direct ? { paymentsReady: gateway.ready === true } : {}) })
      }
      if (path === '/api/session' && method === 'POST') return send(res, 201, await start(await object(req)))
      if (path === notices.transfer && method === 'POST') {
        requireThat(!url.search && wallet, 400, 'INVALID_NOTICE', '提现通知地址无效')
        wallet.handleNotice(req.headers, await body(req, 1024 * 1024))
        res.writeHead(204, { 'Cache-Control': 'no-store' })
        return res.end()
      }
      if ([notices.payment, notices.refund].includes(path) && method === 'POST') {
        requireThat(!url.search, 400, 'INVALID_NOTICE', '通知地址不接受查询参数')
        await orders.handleNotice(path === notices.payment ? 'payment' : 'refund', req.headers, await body(req, 1024 * 1024))
        res.writeHead(204, { 'Cache-Control': 'no-store' })
        return res.end()
      }
      const actor = authorize(req.headers)
      if (path === '/api/dashboard' && method === 'GET') return send(res, 200, {
        ...orders.dashboard(actor), earningsWallet: wallet?.view(actor), notificationSettings: notifications.settings(actor)
      })
      if (path === '/api/wallet/withdrawals' && method === 'POST') {
        requireThat(wallet, 409, 'WALLET_UNAVAILABLE', '当前收益钱包不可用')
        return send(res, 200, await wallet.withdraw(actor, await object(req)))
      }
      const withdrawal = /^\/api\/wallet\/withdrawals\/([\da-f]{32})\/refresh$/.exec(path)
      if (withdrawal && method === 'POST') {
        requireThat(wallet, 409, 'WALLET_UNAVAILABLE', '当前收益钱包不可用')
        return send(res, 200, await wallet.refresh(actor, withdrawal[1]))
      }
      if (path === '/api/profile' && method === 'GET') return send(res, 200, { user: profiles.read(actor) })
      if (path === '/api/profile' && method === 'POST') return send(res, 200, { user: profiles.update(actor, await object(req)) })
      if (path === '/api/notification-settings' && method === 'GET') return send(res, 200, notifications.settings(actor))
      if (path === '/api/notification-settings' && method === 'POST') return send(res, 200, notifications.update(actor, await object(req)))
      if (path === '/api/orders' && method === 'POST') {
        const order = orders.create(actor, await object(req))
        return send(res, 201, { order: orders.view(actor, order) })
      }
      if (path === '/api/acceptance-order' && method === 'POST') {
        return send(res, 201, { order: orders.view(actor, orders.createAcceptance(actor)) })
      }
      if (path === '/api/media' && method === 'POST') return send(res, 201, await saveImage(req, actor, store))
      const media = /^\/api\/media\/([\da-f-]{36})$/.exec(path)
      if (media && method === 'GET') {
        const image = store.image(actor.scope, media[1], true)
        requireThat(image && orders.canReadImage(actor, media[1], image), 404, 'IMAGE_NOT_FOUND', '找不到该凭证')
        res.writeHead(200, { 'Content-Type': image.mime, 'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff' })
        return res.end(image.bytes)
      }
      const order = /^\/api\/orders\/([\da-f]{32})(?:\/([a-z]+))?$/.exec(path)
      if (order) {
        const [, requestedId, operation] = order
        const id = store.get(actor.scope, 'legacyOrder', actor.id + ':' + requestedId)?.id || requestedId
        if (!operation && method === 'GET') return send(res, 200, { order: orders.detail(actor, id) })
        if (operation && method === 'POST') {
          if (financial.has(operation)) return send(res, 200, await orders.financial(actor, id, operation, await object(req)))
          if (mutating.has(operation)) return send(res, 200, orders.mutate(actor, id, operation, await object(req)))
        }
      }
      send(res, 404, { code: 'NOT_FOUND', message: '找不到请求的页面或操作' })
    } catch (error) {
      if (res.headersSent || res.destroyed) return
      const status = error instanceof ApiError ? error.status : 500
      const message = error instanceof ApiError ? error.message : '服务暂不可用，请稍后重试'
      if (status >= 500) console.error('campus api', error.code || error.name)
      send(res, status, { code: error.code || 'SERVICE_UNAVAILABLE', message })
    } finally { notifications.schedule() }
  })
  let maintaining = false
  const timer = setInterval(async () => {
    if (maintaining || mode !== 'live' || !gateway) return
    maintaining = true
    try { await orders.maintain(); await wallet?.maintain() } catch (error) {
      console.warn('financial maintenance', error.code || error.name)
    } finally { maintaining = false }
  }, 25_000)
  timer.unref()
  server.on('close', () => {
    clearInterval(timer)
    notifications.close().finally(() => store.close())
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.CAMPUS_HOST || '127.0.0.1'
  const port = Number(process.env.CAMPUS_PORT || 4178)
  const mode = process.env.CAMPUS_MODE || 'preview'
  if (mode === 'preview' && !['127.0.0.1', '::1', 'localhost'].includes(host)) {
    throw new Error('预览服务应绑定本机地址')
  }
  createServer().listen(port, host, () => console.log('Campus API and built H5 at http://' + host + ':' + port))
}
