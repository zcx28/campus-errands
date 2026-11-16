import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'

const base = (process.env.CAMPUS_PREVIEW_URL || 'http://127.0.0.1:4178/').replace(/\/$/, '')
const artifacts = '.runtime/check'
const fixture = process.env.CAMPUS_PROOF_FIXTURE || {
  name: 'delivery.png', mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWMwdgn9DwADRgHMzSX+5QAAAABJRU5ErkJggg==', 'base64')
}
await mkdir(artifacts, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const errors = []
const accounts = []

async function account() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/') && !['/api/health', '/api/session'].includes(path)) {
      assert.equal(request.headers()['x-campus-role'], 'member', path)
    }
  })
  const response = page.waitForResponse(result => result.url() === base + '/api/session')
  await page.goto(base, { waitUntil: 'networkidle' })
  const { token } = await (await response).json()
  assert.ok(token)
  const button = label => page.locator('uni-button,button').filter({ hasText: new RegExp('^' + RegExp.escape(label) + '$') }).last()
  const text = label => page.getByText(label, { exact: true }).first()
  const wait = label => text(label).waitFor({ state: 'visible' })
  const click = label => button(label).click()
  const tab = label => page.locator('.tabs .tab').filter({ hasText: new RegExp('^' + label + '$') }).click()
  const field = label => page.locator('input[aria-label="' + label + '"],textarea[aria-label="' + label + '"],uni-input[aria-label="' + label + '"] input,uni-textarea[aria-label="' + label + '"] textarea').first()
  async function api(path, body) {
    const result = await fetch(base + '/api' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + token, 'X-Campus-Role': 'member', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    return { status: result.status, data: await result.json() }
  }
  const value = { page, button, text, wait, click, tab, field, api }
  accounts.push(value)
  return value
}
async function capture(person, name) {
  await person.page.evaluate(() => document.fonts.ready)
  await person.page.waitForFunction(() => {
    const screens = [...document.querySelectorAll('.screen')].filter(element => element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0)
    return screens.length === 1 && document.getAnimations().every(animation => animation.playState !== 'running')
  })
  await person.page.locator('uni-toast:visible,.uni-toast:visible').first().waitFor({ state: 'hidden', timeout: 5000 })
  await person.page.screenshot({ path: artifacts + '/' + name + '.png', animations: 'disabled' })
}
const task = (person, title) => person.page.locator('.task-card .task-link').filter({ hasText: new RegExp('^' + RegExp.escape(title) + '$') })
async function openMine(person, title) {
  await person.tab('我的')
  await person.click('我的任务')
  await task(person, title).click()
  await person.wait('任务详情')
}
async function newOrder(person, kind, title) {
  await person.tab('首页')
  await person.click('新建任务')
  await person.wait('填写任务')
  await person.click(kind === 'parcel' ? '代取快递' : '帮取外卖')
  await person.click('填入演示资料')
  await person.field('任务标题').fill(title)
  assert.equal(await person.page.locator('[aria-label="手机尾号"]').count(), 0)
  if (kind === 'parcel') await capture(person, 'create-1')
  await person.click('继续')
  await person.wait('取送与费用')
  assert.equal(await person.page.getByText('送达区域', { exact: true }).count(), 0)
  if (kind === 'parcel') await capture(person, 'create-2')
  await person.click('继续')
  await person.wait('确认任务')
  if (kind === 'parcel') await capture(person, 'create-3')
  const response = person.page.waitForResponse(result => result.url() === base + '/api/orders' && result.request().method() === 'POST')
  await person.click('发布任务')
  const published = await response
  const submitted = published.request().postDataJSON()
  assert.equal(Object.hasOwn(submitted, 'area'), false)
  assert.equal(Object.hasOwn(submitted, 'tail'), false)
  assert.equal(published.status(), 201)
  const { order } = await published.json()
  await person.wait('正在匹配')
  assert.equal((await person.api('/orders/' + order.id + '/reserve', {})).status, 403)
  return order
}
async function openHall(person, kind, title) {
  await person.tab('首页')
  await person.page.getByLabel('浏览' + (kind === 'parcel' ? '代取快递' : '帮取外卖'), { exact: true }).click()
  await person.wait('接单大厅')
  await task(person, title).click()
  await person.wait('锁定任务')
}
async function confirmModal(person, label) {
  const modal = person.page.locator('uni-modal:visible')
  await modal.locator('.uni-modal__btn').filter({ hasText: new RegExp('^' + label + '$') }).click()
}
async function profile(person, name, avatar = false) {
  await person.tab('我的')
  assert.equal(await person.page.getByText(/切换为接单员|切换为发单人/).count(), 0)
  await person.page.getByLabel('编辑个人资料').click()
  await person.field('名字').waitFor()
  await person.field('名字').fill(name)
  if (avatar) {
    const chooser = person.page.waitForEvent('filechooser')
    const uploaded = person.page.waitForResponse(result => result.url() === base + '/api/media' && result.request().method() === 'POST')
    await person.click('更换头像')
    await (await chooser).setFiles(fixture)
    assert.equal((await uploaded).status(), 201)
    await person.page.waitForFunction(() => document.querySelector('.edit-avatar img')?.src.startsWith('blob:'))
  }
  const saved = person.page.waitForResponse(result => result.url() === base + '/api/profile' && result.request().method() === 'POST')
  await person.click('保存资料')
  assert.equal((await saved).status(), 200)
  await person.tab('我的')
  await person.wait(name)
  await person.page.reload({ waitUntil: 'networkidle' })
  await person.wait(name)
  assert.equal((await person.api('/profile')).data.user.name, name)
}
async function assertNotifications(person) {
  await person.tab('我的')
  const changed = person.page.waitForResponse(result => result.url() === base + '/api/notification-settings' && result.request().method() === 'POST')
  await person.page.locator('uni-switch[aria-label="微信通知"]').click()
  assert.equal((await changed).status(), 200)
  assert.equal((await person.api('/notification-settings')).data.enabled, true)
  await person.page.reload({ waitUntil: 'networkidle' })
  assert.equal((await person.api('/notification-settings')).data.enabled, true)
  await person.page.route('**/api/notification-settings', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'TEST_FAILURE', message: '测试通知保存失败' }) })
    : route.continue())
  await person.page.locator('uni-switch[aria-label="微信通知"]').click()
  await person.wait('测试通知保存失败')
  assert.equal((await person.api('/notification-settings')).data.enabled, true)
  await person.page.waitForFunction(() => document.querySelector('uni-switch[aria-label="微信通知"] .uni-switch-input')?.classList.contains('uni-switch-input-checked'))
  await person.page.unroute('**/api/notification-settings')
  await capture(person, 'notification-switch')
}
async function reserveWithStaleRefresh(person, order) {
  const detailUrl = base + '/api/orders/' + order.id
  const stale = Promise.withResolvers()
  const release = Promise.withResolvers()
  await person.page.route(detailUrl, async route => {
    try {
      const response = await route.fetch({ timeout: 6500 })
      stale.resolve((await response.json()).order.stage)
      await release.promise
      await route.fulfill({ response })
    } catch (error) { stale.reject(error) }
  }, { times: 1 })
  try {
    const [, stage] = await Promise.all([person.page.waitForRequest(detailUrl, { timeout: 7000 }), stale.promise])
    assert.equal(stage, 'matching')
    await person.click('锁定任务')
    await person.wait('待付款')
    const received = person.page.waitForResponse(detailUrl, { timeout: 6500 })
    release.resolve()
    await (await received).finished()
    await person.page.waitForTimeout(200)
    assert.equal(await person.page.locator('.status-pill').first().innerText(), '待付款')
  } finally { release.resolve() }
}

try {
  const owner = await account()
  const runner = await account()
  await capture(owner, 'home-mobile')
  assert.deepEqual(await owner.page.locator('.tabs .tab').first().evaluate(element => ({
    background: getComputedStyle(element).backgroundColor, pseudo: getComputedStyle(element, '::after').content
  })), { background: 'rgba(0, 0, 0, 0)', pseudo: 'none' })
  await profile(owner, '测试发单同学', true)
  await profile(runner, '测试接单同学')
  await assertNotifications(owner)
  await capture(owner, 'profile')

  const parcel = await newOrder(owner, 'parcel', '独立测试快递')
  await openHall(runner, 'parcel', parcel.title)
  assert.equal(await runner.page.getByText('0021', { exact: false }).count(), 0)
  await reserveWithStaleRefresh(runner, parcel)
  await runner.wait('取送信息')
  await runner.wait('校园快递服务站 2 号窗口')
  await runner.wait('荔园 3 栋楼下')
  await capture(runner, 'runner-pending-detail')
  await runner.tab('我的')
  await runner.click('我的任务')
  await runner.click('查看任务详情')
  await runner.wait('校园快递服务站 2 号窗口')
  await openMine(owner, parcel.title)
  await owner.click('演示微信付款')
  await owner.wait('待接单')
  await runner.wait('待接单')
  await runner.click('正式接单')
  await runner.wait('取件码 0021')
  assert.equal(await runner.button('取消任务').count(), 0)
  await owner.wait('已接单')
  await capture(owner, 'accepted')
  await runner.click('已取到')
  await runner.wait('上传送达凭证')
  await owner.wait('配送中')
  await capture(owner, 'delivering')
  const chooser = runner.page.waitForEvent('filechooser')
  await runner.click('添加照片')
  await (await chooser).setFiles(fixture)
  await runner.page.getByLabel('预览第 1 张').waitFor()
  await runner.click('提交送达')
  await runner.wait('待确认')
  await owner.wait('待确认')
  await owner.page.getByLabel('查看送达凭证 1').last().waitFor()
  await capture(owner, 'delivered')
  await owner.click('问题反馈')
  await owner.field('问题说明').fill('已在约定位置找到包裹')
  await owner.click('提交反馈')
  await owner.page.getByText('已提交 ·', { exact: false }).waitFor()
  await owner.click('确认收到')
  await confirmModal(owner, '确认')
  await owner.wait('已完成')
  await owner.click('收藏接单员')
  await owner.click('存为周期任务')
  await owner.click('评价接单员')
  await owner.click('提交评价')
  await owner.wait('已评价')
  await capture(owner, 'completed')
  await owner.tab('我的')
  await owner.click('我的任务')
  await owner.click('已结束')
  await owner.wait('已完成')
  await owner.click('周期任务')
  await owner.wait('再发一单')
  await capture(owner, 'mine-recurring')
  await owner.tab('我的')
  await owner.click('收藏接单员')
  await owner.wait('查看任务记录')

  const takeaway = await newOrder(runner, 'takeaway', '独立测试外卖')
  await openHall(owner, 'takeaway', takeaway.title)
  assert.equal(await task(owner, parcel.title).count(), 0)
  await owner.click('锁定任务')
  await owner.wait('待付款')
  await owner.wait('取餐 2 份')
  assert.equal(await owner.button('演示微信付款').count(), 0)
  await openMine(runner, takeaway.title)
  await runner.click('演示微信付款')
  await runner.wait('待接单')
  await runner.click('取消任务')
  await confirmModal(runner, '取消任务')
  await runner.wait('已退款')
  await runner.tab('钱包')
  await runner.click('退款记录')
  await runner.wait('已退款')
  await capture(runner, 'refunded')
  await runner.tab('钱包')
  await runner.click('收入')
  await runner.page.locator('.bill-card').filter({ hasText: parcel.title }).waitFor()
  assert.equal((await runner.page.locator('.summary-value').innerText()).trim(), '¥3.90')
  await owner.tab('钱包')
  await owner.click('支出')
  await owner.page.locator('.bill-card').filter({ hasText: parcel.title }).waitFor()
  await owner.click('微信支付')
  await owner.wait('按单微信支付')

  await owner.tab('我的')
  await owner.click('我的任务')
  await owner.click('已结束')
  await owner.click('我发出的')
  assert.equal(await task(owner, parcel.title).count(), 1)
  assert.equal(await task(owner, takeaway.title).count(), 0)
  await owner.click('我接到的')
  assert.equal(await task(owner, parcel.title).count(), 0)
  assert.equal(await task(owner, takeaway.title).count(), 1)
  await owner.tab('首页')
  for (const [kind, label] of [['parcel', '代取快递'], ['takeaway', '帮取外卖'], ['scheduled', '预约代取']]) {
    await owner.page.getByLabel('浏览' + label, { exact: true }).click()
    await owner.page.waitForURL('**/pages/hall/index?kind=' + kind)
    await owner.wait('接单大厅')
    await owner.click('刷新')
    const hall = (await owner.api('/dashboard')).data.hall
    const expected = hall.filter(order => kind === 'scheduled'
      ? new Date(order.dueAt).toDateString() !== new Date().toDateString() : order.kind === kind).map(order => order.title).sort()
    await owner.page.waitForFunction(titles => [...document.querySelectorAll('.task-card .task-link')]
      .map(element => element.textContent.trim()).sort().join('|') === titles.join('|'), expected)
    await capture(owner, 'hall-' + kind)
    await owner.tab('首页')
  }
  for (const label of ['代取快递', '帮取外卖']) {
    await owner.page.getByLabel('按分类浏览' + label, { exact: true }).click()
    await owner.wait('接单大厅')
    await owner.tab('首页')
  }
  await owner.click('全部分类')
  await owner.page.waitForURL('**/pages/hall/index')
  await owner.wait('接单大厅')

  for (const width of [320, 390, 1280]) {
    await owner.page.setViewportSize({ width, height: 844 })
    for (const [name, page, query] of [
      ['home', 'home', ''], ['hall', 'hall', '?kind=takeaway'], ['profile', 'profile', ''],
      ['edit-profile', 'account', '?section=profile'], ['notifications', 'account', '?section=notifications']
    ]) {
      await owner.page.goto(base + '/#/pages/' + page + '/index' + query, { waitUntil: 'networkidle' })
      await owner.page.reload({ waitUntil: 'networkidle' })
      if (name === 'edit-profile') await owner.wait('保存资料')
      if (name === 'notifications') await owner.wait('微信订单提醒')
      assert.ok(await owner.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), width + ' px ' + name)
      await capture(owner, name + '-' + width)
    }
  }
  assert.equal(await owner.page.locator('.screen').evaluate(element => Math.round(element.getBoundingClientRect().width)), 460)
  assert.deepEqual(errors, [])
  console.log('H5 passed: two member accounts, parcel fulfillment, takeaway refund, profile/avatar, notification failure recovery, hall filters, stale detail and three viewports')
} catch (error) {
  for (const [index, person] of accounts.entries()) {
    await capture(person, 'browser-error-' + index).catch(() => {})
    console.log('URL', person.page.url(), 'BODY', (await person.page.locator('body').innerText()).slice(0, 1300))
  }
  throw error
} finally {
  await browser.close()
}
