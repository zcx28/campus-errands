<script setup>
import { computed, ref, watch } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import Screen from '../../components/Screen.vue'
import PageHeader from '../../components/PageHeader.vue'
import Icon from '../../components/Icon.vue'
import Avatar from '../../components/Avatar.vue'
import { acceptanceBuild, api, mode, uploadImage } from '../../lib/api.js'
import { chooseImages, dateText, money, navigate, paymentLabels, state, toast } from '../../lib/presentation.js'
import { updateNotifications } from '../../lib/notifications.js'
import { localRecords } from '../../lib/templates.js'
import { useDashboard } from '../../lib/useDashboard.js'

const labels = {
  profile: '个人资料', notifications: '通知', addresses: '常用地址',
  help: '帮助与反馈', about: '关于深易拿', favorites: '收藏接单员', payment: '微信支付', refunds: '退款记录'
}
const section = ref('profile')
const { dashboard, error, refresh } = useDashboard()
const address = ref('')
const localVersion = ref(0)
const profileName = ref('')
const profileAvatarId = ref('')
const profileBusy = ref(false)
const profileError = ref('')
const profileLoaded = ref(false)
const avatarBusy = ref(false)
const noticeBusy = ref(false)
const acceptanceBusy = ref(false)
const identity = computed(() => dashboard.value?.user)
const records = type => identity.value ? localRecords(identity.value, type) : null
const addresses = computed(() => { void localVersion.value; return records('addresses')?.list() || [] })
const favorites = computed(() => { void localVersion.value; return records('favorites')?.list() || [] })
const refunds = computed(() => (dashboard.value?.wallet || []).filter(row => row.status.startsWith('refund')))
const events = computed(() => (dashboard.value?.orders || []).flatMap(order => (order.events || []).map(event => ({
  ...event, id: order.id, title: order.title
}))).sort((a, b) => b.at - a.at).slice(0, 30))
onLoad(query => { if (Object.hasOwn(labels, query.section)) section.value = query.section })
watch(identity, value => {
  if (!value || profileLoaded.value) return
  profileLoaded.value = true
  profileName.value = value.name
  profileAvatarId.value = value.avatarId || ''
}, { immediate: true })

async function selectAvatar(event) {
  if (avatarBusy.value || profileBusy.value) return
  avatarBusy.value = true
  profileError.value = ''
  try {
    const path = event?.detail?.avatarUrl || (await chooseImages(1))[0]
    if (path) profileAvatarId.value = await uploadImage(path, 'avatar')
  } catch (cause) { profileError.value = cause.message }
  finally { avatarBusy.value = false }
}
async function saveProfile(event) {
  if (profileBusy.value || avatarBusy.value) return
  profileBusy.value = true
  profileError.value = ''
  try {
    const name = event.detail?.value?.name ?? profileName.value
    const result = await api('/profile', 'POST', { name, avatarId: profileAvatarId.value })
    dashboard.value.user = { ...dashboard.value.user, ...result.user }
    profileName.value = result.user.name
    toast('个人资料已保存')
  } catch (cause) { profileError.value = cause.message }
  finally { profileBusy.value = false }
}
async function subscribeAgain() {
  if (noticeBusy.value) return
  noticeBusy.value = true
  try {
    dashboard.value.notificationSettings = await updateNotifications(dashboard.value.notificationSettings, true)
    toast(mode.value === 'preview' ? '演示设置已保存' : '本次通知已订阅')
  } catch (cause) { toast(cause.message) }
  finally { noticeBusy.value = false }
}

function addAddress() {
  const value = address.value.trim()
  if (!value || !identity.value || addresses.value.includes(value) || addresses.value.length >= 10) return
  records('addresses').set([...addresses.value, value])
  localVersion.value++
  address.value = ''
}
function removeAddress(value) {
  records('addresses').set(addresses.value.filter(item => item !== value))
  localVersion.value++
}
function removeFavorite(id) {
  records('favorites').set(favorites.value.filter(item => item.id !== id))
  localVersion.value++
}
async function startAcceptance() {
  if (acceptanceBusy.value) return
  acceptanceBusy.value = true
  try {
    const result = await api('/acceptance-order', 'POST', {})
    navigate('order', { id: result.order.id })
  } catch (cause) { toast(cause.message) }
  finally { acceptanceBusy.value = false }
}
function copyAccount() {
  if (identity.value?.id) uni.setClipboardData({ data: identity.value.id })
}
</script>

<template>
  <Screen :tab="['payment','refunds'].includes(section) ? 'wallet' : 'profile'" nested>
    <PageHeader back-button :title="labels[section]" :notify="false" />
    <view class="gutter stack account-content">
      <view v-if="error" class="field-error" role="alert">{{ error }}<button class="text-button clickable" @click="refresh">重试</button></view>

      <form v-if="section === 'profile'" class="card pad-card stack" @submit="saveProfile">
        <view class="row profile-photo">
          <Avatar class="edit-avatar" :user="{ ...identity, avatarId: profileAvatarId }" />
          <!-- #ifdef MP-WEIXIN -->
          <button class="btn btn-outline clickable" open-type="chooseAvatar" :disabled="avatarBusy || profileBusy" @chooseavatar="selectAvatar">{{ avatarBusy ? '正在上传' : '选择微信头像' }}</button>
          <!-- #endif -->
          <!-- #ifndef MP-WEIXIN -->
          <button class="btn btn-outline clickable" :disabled="avatarBusy || profileBusy" @click="selectAvatar">{{ avatarBusy ? '正在上传' : '更换头像' }}</button>
          <!-- #endif -->
        </view>
        <view>
          <text class="field-label">名字</text>
          <!-- #ifdef MP-WEIXIN -->
          <input v-model="profileName" name="name" type="nickname" class="field" maxlength="24" aria-label="名字" placeholder="填写名字或使用微信昵称" @blur="profileName = $event.detail.value" />
          <!-- #endif -->
          <!-- #ifndef MP-WEIXIN -->
          <input v-model="profileName" name="name" class="field" maxlength="24" aria-label="名字" placeholder="填写你的名字" />
          <!-- #endif -->
        </view>
        <text class="small muted">{{ mode === 'preview' ? '保存后，首页和个人页会显示新资料。' : '点击头像和名字可选择微信资料，也可以自行修改。' }}</text>
        <text v-if="profileError" class="field-error" role="alert">{{ profileError }}</text>
        <button class="btn btn-brand clickable" form-type="submit" :disabled="profileBusy || avatarBusy || !identity || !profileName.trim()">{{ profileBusy ? '正在保存' : '保存资料' }}</button>
      </form>

      <template v-else-if="section === 'addresses'">
        <view v-for="value in addresses" :key="value" class="card pad-card row">
          <Icon name="pin" :size="17" /><text class="grow">{{ value }}</text><button class="text-button clickable" @click="removeAddress(value)">移除</button>
        </view>
        <view class="card pad-card stack">
          <text class="field-label">添加地址</text>
          <input v-model="address" class="field" maxlength="120" placeholder="例如：荔园 3 栋楼下" aria-label="常用地址" />
          <button class="btn btn-brand clickable" :disabled="!address.trim() || !identity || addresses.length >= 10" @click="addAddress">保存地址</button>
        </view>
      </template>

      <template v-else-if="section === 'favorites'">
        <view v-for="person in favorites" :key="person.id" class="card pad-card">
          <view class="row"><image v-if="mode === 'preview'" class="account-avatar" src="/static/art/runner.webp" mode="aspectFill" :webp="true" /><view v-else class="account-avatar avatar-placeholder"><Icon name="person" :size="23" /></view><text class="strong grow">{{ person.name }}</text><button class="text-button clickable" @click="removeFavorite(person.id)">移除</button></view>
          <button class="btn btn-neutral btn-wide next-action clickable" @click="navigate('order', { id: person.orderId })">查看任务记录</button>
        </view>
        <view v-if="!favorites.length" class="card empty"><text class="empty-title">暂无收藏</text><text class="small muted">可在任务详情收藏接单员。</text></view>
      </template>

      <template v-else-if="section === 'notifications'">
        <view v-if="dashboard?.notificationSettings?.enabled" class="card pad-card stack">
          <text class="strong">微信订单提醒</text>
          <text class="small muted">{{ mode === 'preview' ? '演示模式。微信服务通知需要在小程序中授权。' : '每次订阅可接收一条通知，使用后可以继续订阅。' }}</text>
          <button class="btn btn-outline clickable" :disabled="noticeBusy" @click="subscribeAgain">{{ noticeBusy ? '正在订阅' : '继续订阅' }}</button>
        </view>
        <button v-for="event in events" :key="event.id + '-' + event.stage + '-' + event.at" class="card pad-card record row clickable" @click="navigate('order', { id: event.id })">
          <Icon name="bell" :size="19" />
          <view class="grow"><text class="block strong">{{ event.title }}</text><text class="small muted">{{ state[event.stage]?.label }} · {{ dateText(event.at) }}</text></view>
          <Icon name="chevron" :size="16" />
        </button>
        <view v-if="!events.length" class="card empty"><text class="empty-title">暂无任务通知</text><text class="small muted">订单进度变化会记录在这里。</text></view>
      </template>

      <template v-else-if="section === 'refunds'">
        <view v-for="row in refunds" :key="row.paymentId" class="card pad-card record row">
          <Icon name="repeat" :size="20" /><view class="grow"><text class="block strong">{{ row.title }}</text><text class="small muted">{{ paymentLabels[row.status] }}</text></view>
          <text class="strong money">{{ money(row.direction === 'income' ? row.feeFen : row.paidFen) }}</text>
          <button v-if="row.openable" class="btn btn-outline clickable" @click="navigate('order', { id: row.id })">查看</button>
        </view>
        <view v-if="!refunds.length" class="card empty"><text class="empty-title">暂无退款记录</text><text class="small muted">已付款的订单取消后，可在这里查看原路退款进度。</text></view>
      </template>

      <view v-else-if="section === 'payment'" class="card pad-card">
        <view class="row"><Icon name="wechat" :size="24" /><text class="strong">按单微信支付</text></view>
        <text v-if="mode === 'live' && dashboard && !dashboard.paymentAvailable" class="block field-error">当前收款未开放，支付与收益提现核验完成后开启。</text>
        <text class="block muted prose">任务匹配后向平台商户支付跑腿费。确认送达后，接单员可在钱包领取90%收益，平台收取10%服务费；不足1分的服务费舍去，余数归接单员。微信支付手续费由公司承担。</text>
        <text v-if="dashboard?.earningsWallet" class="block muted prose">收益累计到钱包后可申请提现，通过微信商家转账到本人微信零钱。请在微信官方页面确认收款；未确认、处理中或网络异常的提现会保留并核对原单。不提供充值、用户互转或余额下单；接单后遇到问题请提交反馈。</text>
        <text v-else class="block muted prose">历史收益仍按原订单通道领取，异常应付收益保留并转人工核对。取消退款原路退回，接单后请提交问题反馈。</text>
        <text v-if="mode === 'preview'" class="block small muted prose">当前为演示模式，付款和退款只用于验证流程。</text>
        <view v-if="acceptanceBuild && identity" class="divide stack payment-acceptance">
          <text class="strong">本人1元支付验收</text>
          <text class="small muted">复制账户编号，供运营核验并开通本次专用测试单。</text>
          <text class="small account-code" selectable>{{ identity.id }}</text>
          <button class="btn btn-outline clickable" @click="copyAccount">复制本账户编号</button>
          <button v-if="identity.canSelfTest" class="btn btn-brand clickable" :disabled="acceptanceBusy" @click="startAcceptance">{{ acceptanceBusy ? '正在准备' : '打开1元验收单' }}</button>
          <text v-else class="small muted">本账号尚未获专用自接验收权限。</text>
        </view>
      </view>

      <view v-else-if="section === 'help'" class="card pad-card">
        <text class="strong">订单遇到问题</text>
        <text class="block muted prose">接单后，在任务详情打开「问题反馈」并说明情况。提交记录会显示在该任务下。</text>
        <button class="btn btn-brand next-action clickable" @click="navigate('mine')">查看我的任务</button>
      </view>

      <view v-else class="card pad-card">
        <text class="strong">深易拿 · 校园代拿</text><text class="block muted prose">在校园内发布代取快递、帮取外卖任务，跟踪交付进度。</text>
      </view>
    </view>
  </Screen>
</template>

<style scoped>
.account-content { padding-top: 12px; }
.account-avatar { display: block; width: 47px; height: 47px; border-radius: 50%; flex: 0 0 auto; }
.edit-avatar { width: 72px; height: 72px; }
.profile-photo { margin-bottom: 4px; }
.payment-acceptance { margin-top: 16px; padding-top: 16px; }
.account-code { overflow-wrap: anywhere; }
.avatar-placeholder { display: flex; align-items: center; justify-content: center; background: #E7E7E7; }
.record { width: 100%; min-height: 64px; text-align: left; }
.record .grow, .account-content .grow { overflow-wrap: anywhere; }
.text-button { min-height: 35px; color: var(--brand-text); font-size: 13px; padding: 0 5px; }
.next-action { margin-top: 12px; }
.prose { margin-top: 8px; line-height: 1.6; }
</style>
