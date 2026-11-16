<script setup>
import { computed, nextTick, ref } from 'vue'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import Screen from '../../components/Screen.vue'
import PageHeader from '../../components/PageHeader.vue'
import Icon from '../../components/Icon.vue'
import PicturePicker from '../../components/PicturePicker.vue'
import OrderCard from '../../components/OrderCard.vue'
import ProofGallery from '../../components/ProofGallery.vue'
import { getDashboard, getOrder, loadImage, mode, orderAction, payInWechat } from '../../lib/api.js'
import { confirmModal, dateText, incomeLabels, money, navigate, paymentLabels, service, state, toast } from '../../lib/presentation.js'
import { localRecords, rebook } from '../../lib/templates.js'

const order = ref(null)
const user = ref(null)
const id = ref('')
const error = ref('')
const busy = ref(false)
const loading = ref(true)
const feedbackOpen = ref(false)
const reviewOpen = ref(false)
const messageOpen = ref(false)
const note = ref('')
const message = ref('')
const review = ref('')
const stars = ref(5)
const images = ref([])
const uploading = ref(false)
const favorite = ref(false)
const recurring = ref(false)
const intervalMs = 5000
let timer = null
let focus = ''
let pendingRefresh = null
const isRunner = computed(() => !!order.value?.isRunner)
const owns = computed(() => !!order.value?.isOwner)
const stage = computed(() => order.value?.stage || 'matching')
const info = computed(() => state[stage.value])
const fulfilled = computed(() => ['accepted', 'delivering', 'delivered', 'completed'].includes(stage.value))
const canCancel = computed(() => owns.value && ['matching', 'reserved', 'awaiting_acceptance', 'rematch_pending'].includes(stage.value))
const canContact = computed(() => fulfilled.value && !!order.value?.runnerId)
const canRefreshPayment = computed(() => owns.value && (['reserved', 'awaiting_acceptance'].includes(stage.value) ||
  ['pending', 'refund_requested', 'refund_pending', 'refund_exception'].includes(order.value?.payment?.status)))
const action = computed(() => {
  if (stage.value === 'matching' && order.value?.canReserve) return ['reserve', '锁定任务']
  if (stage.value === 'reserved' && owns.value) return ['pay', mode.value === 'preview' ? '演示微信付款' : '微信支付']
  if (stage.value === 'delivered' && owns.value) return ['confirm', '确认收到']
  if (isRunner.value) return ({
    awaiting_acceptance: ['accept', '正式接单'],
    accepted: ['pickup', '已取到'], delivering: ['deliver', '提交送达']
  })[stage.value]
})
const proofTitle = computed(() => stage.value === 'delivering' && isRunner.value ? '上传送达凭证' : '送达凭证')

onLoad(query => { id.value = query.id || ''; focus = query.focus })
onShow(() => {
  if (!busy.value) refresh(true)
  timer = setInterval(() => {
    if (!busy.value && (canRefreshPayment.value || ['matching', 'reserved', 'awaiting_acceptance', 'accepted', 'delivering', 'delivered'].includes(stage.value))) {
      refresh(false)
    }
  }, intervalMs)
})
function stopTimer() { if (timer) clearInterval(timer); timer = null }
onHide(stopTimer)
onUnload(stopTimer)
function readSaved() {
  if (!user.value || !order.value) return
  favorite.value = localRecords(user.value, 'favorites').list().some(item => item.id === order.value.runnerId)
  recurring.value = localRecords(user.value, 'recurring').list().some(item => item.id === order.value.id)
}
async function refresh(manual) {
  if (pendingRefresh || !id.value) return
  const current = pendingRefresh = Symbol()
  if (manual) error.value = ''
  try {
    const data = await getOrder(id.value)
    if (pendingRefresh !== current) return
    order.value = data.order
    if (!user.value) user.value = (await getDashboard()).user
    readSaved()
    if (pendingRefresh !== current) return
    if (focus) {
      const target = focus
      focus = ''
      messageOpen.value = target === 'contact' && canContact.value
      feedbackOpen.value = target === 'feedback' && fulfilled.value
      reviewOpen.value = target === 'review' && owns.value && stage.value === 'completed' && !order.value.review
      if (messageOpen.value || feedbackOpen.value || reviewOpen.value) {
        await nextTick()
        uni.pageScrollTo({ selector: '#order-' + target, duration: 180 })
      }
    }
  } catch (cause) {
    if (pendingRefresh === current && (manual || !order.value)) error.value = cause.message
  } finally {
    if (pendingRefresh === current) {
      loading.value = false
      pendingRefresh = null
    }
  }
}
async function run(operation, data = {}) {
  if (busy.value || uploading.value || !id.value) return
  busy.value = true
  pendingRefresh = null
  error.value = ''
  try {
    const result = await orderAction(id.value, operation, data)
    order.value = result.order
    if (operation === 'pay' && result.clientParams) {
      try { await payInWechat(result.clientParams) } catch (cause) {
        if (!/cancel/i.test(cause.errMsg || '')) error.value = cause.message || '微信收银台暂未完成付款'
      }
      order.value = (await orderAction(id.value, 'refresh')).order
    }
    if (operation === 'feedback') {
      note.value = ''
      feedbackOpen.value = false
      toast('已提交反馈')
    }
    if (operation === 'review') {
      reviewOpen.value = false
      toast('已提交评价')
    }
    if (operation === 'message') message.value = ''
  } catch (cause) {
    error.value = cause.message || '操作失败，请重试'
    if (cause.status === 409) await refresh(false)
  } finally { busy.value = false }
}
async function primary() {
  const operation = action.value?.[0]
  if (!operation) return
  if (operation === 'confirm' && !await confirmModal('确认收到', '请确认物品已经收到。')) return
  if (operation === 'deliver' && !images.value.length) {
    error.value = '请先添加一张送达凭证。'
    return
  }
  await run(operation, operation === 'deliver' ? { images: images.value.map(item => item.id) } : {})
}
async function cancel() {
  const paid = !!order.value?.payment?.paidAt
  if (await confirmModal('取消任务', paid ? '取消后将发起原路退款。' : '取消后这笔任务会从大厅撤下。', '取消任务')) {
    await run('cancel')
  }
}
function toggleFavorite() {
  if (!user.value || !order.value?.runnerId) return
  const record = localRecords(user.value, 'favorites')
  const items = record.list().filter(item => item.id !== order.value.runnerId)
  if (!favorite.value) items.push({ id: order.value.runnerId, name: order.value.runnerName, kind: order.value.kind, orderId: order.value.id })
  record.set(items)
  readSaved()
}
function toggleRecurring() {
  if (!user.value) return
  const record = localRecords(user.value, 'recurring')
  const items = record.list().filter(item => item.id !== id.value)
  if (!recurring.value) items.push({
    id: id.value, title: order.value.title, kind: order.value.kind, feeFen: order.value.feeFen,
    preference: order.value.preference, pickup: order.value.pickup,
    destination: order.value.destination, note: order.value.note
  })
  record.set(items)
  readSaved()
}
async function previewPickup() {
  try {
    const urls = await Promise.all(order.value.images.map(loadImage))
    uni.previewImage({ urls })
  } catch (cause) {
    error.value = cause.message
  }
}
</script>

<template>
  <Screen tab="home" nested :dock="!!action">
    <PageHeader back-button title="任务详情" />
    <view class="gutter detail-layout stack">
      <view v-if="!order" class="card empty">
        <text class="empty-title">{{ loading ? '正在加载任务' : '暂时无法查看任务' }}</text>
        <text v-if="error" class="small muted">{{ error }}</text>
        <button v-if="!loading" class="btn btn-outline retry" @click="refresh(true)">重试</button>
      </view>
      <template v-else>
        <view v-if="order.acceptance" class="card pad-card small">本人1元支付验收单 · 仅核验账号可自接本单。</view>
        <OrderCard :order="order" hide-action />
        <view v-if="order.pickup" class="card pad-card">
          <text class="section-title">取送信息</text>
          <view class="row route">
            <Icon name="target" :size="18" />
            <view><text class="block small quiet">{{ order.kind === 'parcel' ? '取件地点' : '取餐地点' }}</text><text class="block strong">{{ order.pickup }}</text></view>
          </view>
          <view class="row route">
            <Icon name="pin" :size="18" />
            <view><text class="block small quiet">送达地址</text><text class="block strong">{{ order.destination }}</text></view>
          </view>
          <view class="row route">
            <Icon name="clock" :size="18" />
            <view><text class="block small quiet">预计送达</text><text class="block strong">{{ dateText(order.dueAt) }}</text></view>
          </view>
          <view v-if="order.pickupCode || order.tail || order.portions || order.contact || order.note || order.images?.length" class="divide detail-meta">
            <text v-if="order.pickupCode" class="block">取件码 {{ order.pickupCode }}</text>
            <text v-if="order.tail" class="block">手机尾号 {{ order.tail }}</text>
            <text v-if="order.portions" class="block">取餐 {{ order.portions }} 份</text>
            <text v-if="order.contact" class="block">联系电话 {{ order.contact }}</text>
            <text v-if="order.note" class="block muted">{{ order.note }}</text>
            <button v-if="order.images?.length" class="mini-action clickable" @click="previewPickup">
              查看取件资料（{{ order.images.length }}）
            </button>
          </view>
        </view>
        <view v-else class="card pad-card">
          <text class="section-title">任务信息</text>
          <text class="block">{{ service(order.kind).name }} · {{ order.campus }}</text>
          <text class="block small muted route">预计送达 {{ dateText(order.dueAt) }}</text>
        </view>

        <view class="card pad-card">
          <view class="row between">
            <view class="row">
              <Icon name="wechat" :size="21" />
              <view><text class="strong block">跑腿费</text><text class="small quiet">{{ order.payment ? paymentLabels[order.payment.status] : '待付款' }}</text></view>
            </view>
            <text class="fee money">{{ money(order.feeFen) }}</text>
          </view>
          <text v-if="order.recipientName" class="block small muted payment-note">收款方 {{ order.recipientName }}</text>
          <text v-if="order.allocation" class="block small muted payment-note">接单员收入 {{ money(order.allocation.runnerFen) }} · 平台服务费 {{ money(order.allocation.companyFen) }}，微信支付手续费由公司承担。</text>
          <text v-if="order.payment?.channel === 'preview' || (mode === 'preview' && stage === 'reserved')" class="block small muted payment-note">演示支付，不产生扣款。</text>
          <button v-if="canRefreshPayment" class="mini-action clickable" :disabled="busy" @click="run('refresh')">核对付款状态</button>
        </view>

        <view v-if="order.settlement" class="card pad-card stack">
          <text class="strong">接单员收益 · {{ incomeLabels[order.settlement.status] }}</text>
          <text class="block money">{{ money(order.settlement.runnerFen) }}</text>
          <text v-if="order.settlement.reason" class="small muted">{{ order.settlement.reason }}</text>
          <text v-if="order.settlement.mode === 'wallet'" class="small muted">已计入接单员收益钱包，可累计后提现。平台服务收入 {{ money(order.settlement.companyFen) }}，微信手续费由公司承担。</text>
          <text v-if="order.settlement.status === 'available'" class="small muted">请在 {{ dateText(order.settlement.withdrawUntil) }} 前到钱包领取；逾期收益保留并转人工核对。</text>
          <text v-if="order.settlement.company?.status === 'paid'" class="small muted">公司服务收入 {{ money(order.settlement.companyFen) }} · 公司净入账 {{ money(order.settlement.company.netFen) }}</text>
          <text v-if="order.settlement.settlementDeductionFen != null" class="small muted">本单结算扣减 {{ money(order.settlement.settlementDeductionFen) }}（待微信账单复核）。</text>
          <text v-if="order.settlement.company?.status === 'processing'" class="small muted">公司净额正在由微信核实解冻。</text>
          <text v-if="order.settlement.company?.status === 'manual'" class="field-error" role="alert">公司结算需人工核对：{{ order.settlement.company.reason || '请联系客服核对公司净额解冻情况。' }}</text>
          <button v-if="isRunner" class="btn btn-brand clickable" @click="navigate('wallet')">查看钱包与提现</button>
        </view>

        <view v-if="(isRunner && stage === 'delivering') || order.deliveryImages?.length" class="card pad-card">
          <text class="section-title">{{ proofTitle }}</text>
          <PicturePicker v-if="isRunner && stage === 'delivering'" v-model:images="images" purpose="delivery" @loading="uploading = $event" />
          <ProofGallery v-else :ids="order.deliveryImages" />
        </view>

        <view v-if="canContact" id="order-contact" class="card pad-card">
          <view class="row between"><text class="strong">订单联系</text><button class="mini-action clickable" @click="messageOpen = !messageOpen">{{ messageOpen ? '收起' : '打开' }}</button></view>
          <view v-if="messageOpen" class="message-thread">
            <view v-for="item in order.messages || []" :key="item.id" class="message-entry">
              <text class="small strong">{{ item.role === 'runner' ? '接单员' : '发单人' }}</text>
              <text class="small quiet"> · {{ dateText(item.at) }}</text>
              <text class="block message-text">{{ item.text }}</text>
            </view>
            <view class="row message-input">
              <input v-model="message" class="field grow" maxlength="200" placeholder="发一条消息" aria-label="订单消息" />
              <button class="btn btn-brand clickable" :disabled="busy || !message.trim()" @click="run('message', { message })">发送</button>
            </view>
          </view>
        </view>

        <view v-if="fulfilled || canCancel" class="card pad-card stack">
          <view v-if="owns && order.runnerId" class="action-row">
            <button class="btn btn-outline clickable" @click="toggleFavorite"><Icon name="heart" :tone="favorite ? 'brand' : 'ink'" :size="16" />{{ favorite ? '已收藏' : '收藏接单员' }}</button>
            <button v-if="stage === 'completed'" class="btn btn-soft clickable" @click="rebook(order)"><Icon name="repeat" tone="brand" :size="16" />再发一单</button>
          </view>
          <view v-if="owns && stage === 'completed'" class="action-row">
            <button class="btn btn-outline clickable" @click="toggleRecurring">{{ recurring ? '已存为周期任务' : '存为周期任务' }}</button>
            <button class="btn btn-outline clickable" :disabled="!!order.review" @click="reviewOpen = !reviewOpen">{{ order.review ? '已评价' : '评价接单员' }}</button>
          </view>
          <view v-if="reviewOpen" id="order-review" class="stack">
            <view class="row stars" aria-label="评分">
              <button v-for="n in 5" :key="n" class="star clickable" :aria-label="n + ' 星'" @click="stars = n"><Icon name="star" :tone="n <= stars ? 'brand' : 'ink'" :size="24" /></button>
            </view>
            <textarea v-model="review" class="field" maxlength="150" placeholder="写下这次体验（选填）" aria-label="评价内容" />
            <button class="btn btn-brand clickable" :disabled="busy" @click="run('review', { stars, note: review })">提交评价</button>
          </view>
          <button v-if="canCancel" class="btn btn-neutral btn-wide clickable" :disabled="busy" @click="cancel">取消任务</button>
          <button v-else-if="fulfilled" class="btn btn-neutral btn-wide clickable" @click="feedbackOpen = !feedbackOpen">问题反馈</button>
          <view v-if="feedbackOpen" id="order-feedback" class="stack">
            <textarea v-model="note" class="field" maxlength="300" placeholder="描述这笔任务遇到的问题" aria-label="问题说明" />
            <button class="btn btn-brand clickable" :disabled="busy || !note.trim()" @click="run('feedback', { message: note })">提交反馈</button>
          </view>
          <view v-for="item in order.feedback || []" :key="item.id" class="divide feedback-note">
            <text class="small strong">{{ item.status }} · {{ dateText(item.at) }}</text>
            <text class="block small muted message-text">{{ item.message }}</text>
          </view>
        </view>
        <text v-if="error" class="field-error" role="alert">{{ error }}</text>
        <text v-if="stage === 'matching' && !order.canReserve" class="block small muted">{{ owns && !order.acceptance ? '这是你发布的任务，请等待其他接单员领取。' : '当前任务暂不可锁定；请检查接单资格，或等待平台开放收款。' }}</text>
      </template>
    </view>

    <view v-if="action && order" class="detail-dock">
      <button class="btn btn-brand btn-wide clickable" :disabled="busy || uploading || (action[0] === 'reserve' && !order.canReserve)" @click="primary">{{ busy ? '处理中' : action[1] }}</button>
    </view>
  </Screen>
</template>

<style scoped>
.detail-layout { padding-top: 12px; }
.route { margin-top: 12px; align-items: flex-start; line-height: 1.5; }
.route view { min-width: 0; overflow-wrap: anywhere; }
.detail-meta { margin-top: 12px; padding-top: 10px; line-height: 1.6; }
.fee { font-size: 21px; font-weight: 750; }
.payment-note { margin-top: 7px; }
.mini-action { display: inline-flex; align-items: center; justify-content: center; min-height: 34px; color: var(--brand-text); font-weight: 700; font-size: 13px; }
.feedback-note { padding-top: 9px; }
.message-thread { margin-top: 6px; }
.message-entry { padding: 8px 0; border-top: 1px solid var(--line); }
.message-text { overflow-wrap: anywhere; }
.message-input { margin-top: 8px; }
.star { display: flex; align-items: center; justify-content: center; min-width: 40px; min-height: 42px; }
.retry { margin-top: 10px; }
.detail-dock { position: fixed; z-index: 19; bottom: calc(63px + env(safe-area-inset-bottom)); left: 0; right: 0; margin: 0 auto; max-width: 460px; padding: 8px 20px 10px; background: var(--canvas); }
</style>
