<script setup>
import { computed, nextTick, reactive, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import Screen from '../../components/Screen.vue'
import PageHeader from '../../components/PageHeader.vue'
import Icon from '../../components/Icon.vue'
import PicturePicker from '../../components/PicturePicker.vue'
import { api, getDashboard, mode } from '../../lib/api.js'
import { back, dateText, dateValue, money, pad, preferences, service, services } from '../../lib/presentation.js'
import { localRecords } from '../../lib/templates.js'

const labels = ['填写任务', '取送与费用', '确认任务']
const areas = ['宿舍区', '教学区', '生活区']
const step = ref(0)
const error = ref('')
const busy = ref(false)
const uploading = ref(false)
const images = ref([])
const savedAddresses = ref([])
const points = ref(null)
const user = ref(null)
const future = new Date(Date.now() + 60 * 60_000)
const draft = reactive({
  kind: '', title: '', note: '', pickup: '', destination: '', area: '',
  date: dateValue(future), time: pad(future.getHours()) + ':' + pad(future.getMinutes()),
  contact: '', fee: '', pickupCode: '', tail: '', portions: '1', preference: 'any'
})
const requestId = 'order-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
const parcel = computed(() => draft.kind !== 'takeaway')
const availableAreas = computed(() => mode.value === 'preview' ? areas : areas.filter(area => points.value?.destinations[area]?.length))
const pickupChoices = computed(() => points.value?.[draft.kind] || [])
const dropChoices = computed(() => points.value?.destinations[draft.area] || [])
const preferenceLabel = computed(() => preferences.find(item => item.id === draft.preference)?.label)
const feeFen = computed(() => /^\d{1,3}(\.\d{1,2})?$/.test(String(draft.fee).trim()) ? Math.round(Number(draft.fee) * 100) : 0)
const dueAt = computed(() => new Date(draft.date + 'T' + draft.time + ':00').getTime())

onLoad(query => {
  if (services.some(item => item.id === query.kind)) changeKind(query.kind)
  if (query.scheduled) draft.date = dateValue(Date.now() + 24 * 3600_000)
  const template = uni.getStorageSync('campus-create-template')
  if (query.rebook && template?.kind === draft.kind) {
    for (const key of ['title', 'note', 'pickup', 'destination', 'area', 'preference']) {
      if (typeof template[key] === 'string') draft[key] = template[key]
    }
    draft.fee = (Number(template.feeFen) / 100).toFixed(2)
    uni.removeStorageSync('campus-create-template')
  }
  getDashboard().then(data => {
    user.value = data.user
    points.value = data.points
    savedAddresses.value = localRecords(data.user, 'addresses').list()
  }).catch(() => {})
})
function changeKind(kind) {
  if (!draft.title || draft.title === service(draft.kind).title) draft.title = service(kind).title
  if (draft.kind && draft.kind !== kind) {
    images.value = []
    if (mode.value === 'live') draft.pickup = ''
  }
  draft.kind = kind
}
function fillPreview() {
  if (!draft.kind) changeKind('parcel')
  Object.assign(draft, parcel.value ? {
    pickup: '校园快递服务站 2 号窗口', destination: '荔园 3 栋楼下', area: '宿舍区',
    pickupCode: '0021', fee: '3.90'
  } : {
    pickup: '南门外卖架 B 区', destination: '荔园 3 栋楼下', area: '宿舍区',
    tail: '0008', portions: '2', fee: '4.90'
  })
}
function previous() {
  if (!step.value) return back()
  error.value = ''
  step.value--
  uni.pageScrollTo({ scrollTop: 0, duration: 0 })
}
function selectArea(event) {
  const area = availableAreas.value[Number(event.detail.value)]
  if (mode.value === 'live' && area !== draft.area) draft.destination = ''
  draft.area = area
}
function valid() {
  if (step.value === 0) {
    if (!draft.kind || !draft.title.trim()) return '请选择任务类型并填写标题。'
    if (parcel.value && !draft.pickupCode.trim() && !images.value.length) return '请填写取件码或添加取件凭证。'
    if (!parcel.value && draft.tail && !/^\d{4}$/.test(draft.tail)) return '请填写四位手机尾号。'
    if (!parcel.value && !draft.tail && !images.value.length) return '请填写手机尾号或添加订单截图。'
    if (!parcel.value && (!/^\d+$/.test(draft.portions) || Number(draft.portions) < 1 || Number(draft.portions) > 30)) return '取餐份数须为 1 至 30。'
  }
  if (step.value === 1) {
    if (!draft.pickup.trim() || !draft.destination.trim() || !draft.area) return '请填写取送地点，并选择送达区域。'
    if (mode.value === 'live' && (!pickupChoices.value.includes(draft.pickup) || !dropChoices.value.includes(draft.destination))) return '请选择服务范围内的取送点位。'
    if (!Number.isFinite(dueAt.value) || dueAt.value < Date.now() + 60_000 || dueAt.value > Date.now() + 7 * 24 * 3600_000) return '请选择未来七天内的送达时间。'
    if (feeFen.value < 1 || feeFen.value > 10000) return '跑腿费须在 ¥0.01 至 ¥100.00 之间。'
  }
  return ''
}
async function forward() {
  if (busy.value || uploading.value) return
  error.value = valid()
  if (error.value) {
    await nextTick()
    uni.pageScrollTo({ selector: '#form-error', duration: 180 })
    return
  }
  if (step.value < 2) {
    step.value++
    return uni.pageScrollTo({ scrollTop: 0, duration: 0 })
  }
  busy.value = true
  try {
    const result = await api('/orders', 'POST', {
      requestId, ...draft, images: images.value.map(item => item.id),
      feeFen: feeFen.value, dueAt: dueAt.value, portions: Number(draft.portions)
    })
    uni.redirectTo({ url: '/pages/order/index?id=' + result.order.id })
  } catch (cause) {
    error.value = cause.message
    await nextTick()
    uni.pageScrollTo({ selector: '#form-error', duration: 180 })
  } finally { busy.value = false }
}
</script>

<template>
  <Screen tab="home" nested dock>
    <PageHeader :user="user" />
    <view class="gutter stack form-layout">
      <view class="card pad-card step-card">
        <button class="step-back clickable" :aria-label="step ? '返回上一步' : '返回'" @click="previous"><Icon name="back" :size="18" /></button>
        <text class="step-title block">{{ labels[step] }}</text>
        <text class="step-caption small quiet block">第 {{ step + 1 }} 步，共 3 步</text>
        <view class="step-track"><view :style="{ width: ((step + 1) / 3 * 100) + '%' }" /></view>
      </view>

      <view v-if="step === 0" class="card pad-card">
        <view class="row between type-head">
          <text class="field-label">任务类型</text>
          <button v-if="mode === 'preview'" class="text-action clickable" @click="fillPreview">填入演示资料</button>
        </view>
        <view class="service-switch">
          <button v-for="item in services" :key="item.id" class="btn clickable" :class="draft.kind === item.id ? 'btn-soft' : 'btn-outline'" @click="changeKind(item.id)">{{ item.name }}</button>
        </view>
        <view class="form-block">
          <text class="field-label">任务标题</text>
          <input v-model="draft.title" class="field" maxlength="30" placeholder="例如：代取一件快递" aria-label="任务标题" />
          <text class="char-count tiny quiet">{{ draft.title.length }}/30</text>
        </view>
        <view v-if="draft.kind" class="form-block">
          <text class="field-label">{{ parcel ? '取件码' : '手机尾号' }}</text>
          <input v-if="parcel" v-model="draft.pickupCode" class="field" maxlength="80" placeholder="输入取件码或在下方添加凭证" aria-label="取件码" />
          <input v-else v-model="draft.tail" class="field" inputmode="numeric" maxlength="4" placeholder="取餐手机号后四位" aria-label="手机尾号" />
        </view>
        <view v-if="draft.kind && !parcel" class="form-block">
          <text class="field-label">取餐份数</text><input v-model="draft.portions" class="field" type="number" maxlength="2" aria-label="取餐份数" />
        </view>
        <PicturePicker v-if="draft.kind" v-model:images="images" class="form-block" purpose="pickup" :label="parcel ? '取件凭证' : '订单截图'" @loading="uploading = $event" />
        <view class="form-block">
          <text class="field-label">备注</text>
          <textarea v-model="draft.note" class="field" maxlength="300" placeholder="可以补充包裹特征或交接方式" aria-label="备注" />
        </view>
      </view>

      <view v-else-if="step === 1" class="card pad-card">
        <text class="field-label">取送地点</text>
        <template v-if="mode === 'live'">
          <picker mode="selector" :range="pickupChoices" :disabled="!pickupChoices.length" @change="draft.pickup = pickupChoices[Number($event.detail.value)]">
            <view class="field row input-with-icon"><Icon name="target" :size="17" /><text class="grow">{{ draft.pickup || (parcel ? '选择取件地点' : '选择取餐地点') }}</text><Icon name="chevron" :size="16" /></view>
          </picker>
          <picker class="paired-input" mode="selector" :range="dropChoices" :disabled="!dropChoices.length" @change="draft.destination = dropChoices[Number($event.detail.value)]">
            <view class="field row input-with-icon"><Icon name="pin" :size="17" /><text class="grow">{{ draft.destination || (draft.area ? '选择送达地址' : '先选择下方送达区域') }}</text><Icon name="chevron" :size="16" /></view>
          </picker>
          <text v-if="!pickupChoices.length || !availableAreas.length" class="block small muted paired-input">此服务的校园点位尚未开放。</text>
        </template>
        <view v-if="mode === 'preview'" class="field row input-with-icon">
          <Icon name="target" :size="17" /><input v-model="draft.pickup" :aria-label="parcel ? '取件地点' : '取餐地点'" maxlength="120" :placeholder="parcel ? '输入详细取件地点' : '输入详细取餐地点'" />
        </view>
        <view v-if="mode === 'preview'" class="field row input-with-icon paired-input">
          <Icon name="pin" :size="17" /><input v-model="draft.destination" aria-label="送达地址" maxlength="120" placeholder="输入楼栋或约好的交接点" />
        </view>
        <picker v-if="mode === 'preview' && savedAddresses.length" mode="selector" :range="savedAddresses" @change="draft.destination = savedAddresses[Number($event.detail.value)]">
          <view class="text-action saved-address">使用常用地址</view>
        </picker>
        <view class="form-block">
          <text class="field-label">送达区域</text>
          <picker mode="selector" :range="availableAreas" :disabled="!availableAreas.length" @change="selectArea">
            <view class="field row between"><text :class="{ quiet: !draft.area }">{{ draft.area || '选择送达区域' }}</text><Icon name="chevron" :size="16" /></view>
          </picker>
        </view>
        <view class="form-block">
          <text class="field-label">预计送达时间</text>
          <view class="row picker-row">
            <picker class="grow" mode="date" :value="draft.date" :start="dateValue()" :end="dateValue(Date.now() + 7 * 24 * 3600_000)" @change="draft.date = $event.detail.value"><view class="field">{{ draft.date }}</view></picker>
            <picker class="time-picker" mode="time" :value="draft.time" @change="draft.time = $event.detail.value"><view class="field">{{ draft.time }}</view></picker>
          </view>
        </view>
        <view class="form-block">
          <text class="field-label">联系电话（选填）</text>
          <input v-model="draft.contact" class="field" inputmode="tel" maxlength="20" placeholder="仅本单接单员可见" aria-label="联系电话" />
        </view>
        <view class="form-block">
          <text class="field-label">接单员条件</text>
          <view class="service-switch preference-switch">
            <button v-for="item in preferences" :key="item.id" class="btn clickable" :class="draft.preference === item.id ? 'btn-soft' : 'btn-outline'" @click="draft.preference = item.id">{{ item.label }}</button>
          </view>
        </view>
        <view class="form-block">
          <text class="field-label">跑腿费</text>
          <view class="field row input-with-icon"><text class="strong">¥</text><input v-model="draft.fee" type="digit" aria-label="跑腿费" maxlength="6" placeholder="输入金额，例如 3.90" /></view>
        </view>
      </view>

      <template v-else>
        <view class="card pad-card">
          <view class="row between"><text class="review-title grow">{{ draft.title }}</text><button class="text-action row clickable" @click="step = 0"><Icon name="edit" tone="brand" :size="14" />修改</button></view>
          <text v-if="draft.note" class="block small muted review-note">{{ draft.note }}</text>
          <view class="review-route">
            <view class="row"><Icon name="target" :size="17" /><text class="grow">{{ draft.pickup }}</text></view>
            <view class="row"><Icon name="pin" :size="17" /><text class="grow">{{ draft.destination }}</text></view>
          </view>
          <view class="divide review-meta">
            <view class="row between"><text class="muted">送达时间</text><text>{{ dateText(dueAt) }}</text></view>
            <view class="row between"><text class="muted">接单员条件</text><text>{{ preferenceLabel }}</text></view>
            <view v-if="parcel && draft.pickupCode" class="row between"><text class="muted">取件码</text><text>{{ draft.pickupCode }}</text></view>
            <view v-if="!parcel && draft.tail" class="row between"><text class="muted">手机尾号</text><text>{{ draft.tail }}</text></view>
            <view v-if="!parcel" class="row between"><text class="muted">取餐份数</text><text>{{ draft.portions }} 份</text></view>
            <view v-if="images.length" class="row between"><text class="muted">已添加凭证</text><text>{{ images.length }} 张</text></view>
          </view>
        </view>
        <view class="card pad-card row between">
          <view class="row"><Icon name="wechat" :size="20" /><view><text class="strong block">微信支付</text><text class="small quiet">匹配接单员后付款</text></view></view>
          <text class="strong money">{{ money(feeFen) }}</text>
        </view>
      </template>
      <text v-if="error" id="form-error" class="field-error" role="alert">{{ error }}</text>
    </view>
    <view class="form-dock">
      <view class="row">
        <button v-if="step > 0" class="btn btn-neutral previous clickable" :disabled="busy" @click="previous">上一步</button>
        <button class="btn btn-brand grow clickable" :disabled="busy || uploading" @click="forward">{{ busy ? '正在发布' : step === 2 ? '发布任务' : '继续' }}</button>
      </view>
    </view>
  </Screen>
</template>

<style scoped>
.form-layout { padding-top: 11px; }
.step-card { padding: 6px 15px 15px; }
.step-back { display: flex; align-items: center; justify-content: center; width: 42px; height: 40px; margin-left: -12px; }
.step-title { font-size: 18px; line-height: 1.3; font-weight: 750; }
.step-caption { margin-top: 7px; }
.step-track { height: 4px; background: var(--line); margin-top: 7px; border-radius: 3px; overflow: hidden; }
.step-track > view { height: 100%; background: var(--brand); transition: width .18s ease-out; }
.type-head .field-label { margin-bottom: 6px; }
.text-action { color: var(--brand-text); font-size: 12px; font-weight: 700; min-height: 36px; }
.service-switch { display: flex; gap: 7px; }
.service-switch > button { flex: 1; min-height: 40px; }
.char-count { display: block; text-align: right; margin-top: 4px; }
.input-with-icon { display: flex; padding: 8px 10px; }
.input-with-icon input { flex: 1; min-width: 0; font-size: 14px; height: 24px; }
.paired-input { display: block; margin-top: 7px; }
.input-with-icon.paired-input { display: flex; }
.saved-address { display: flex; align-items: center; }
.time-picker { width: 32%; }
.review-title { font-size: 21px; font-weight: 750; line-height: 1.3; overflow-wrap: anywhere; }
.review-note { margin: 5px 0 9px; }
.review-route { display: flex; flex-direction: column; gap: 9px; margin: 13px 0; line-height: 1.45; }
.review-meta { display: flex; flex-direction: column; gap: 9px; padding-top: 12px; font-size: 13px; }
.form-dock { position: fixed; z-index: 19; bottom: calc(63px + env(safe-area-inset-bottom)); left: 0; right: 0; margin: 0 auto; max-width: 460px; padding: 8px 20px 10px; background: var(--canvas); }
.previous { min-width: 91px; }
</style>
