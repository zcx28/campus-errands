<script setup>
import { computed, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import Screen from '../../components/Screen.vue'
import PageHeader from '../../components/PageHeader.vue'
import Icon from '../../components/Icon.vue'
import { mode, role } from '../../lib/api.js'
import { dateText, money, navigate, paymentLabels, state } from '../../lib/presentation.js'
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
const identity = computed(() => dashboard.value?.user)
const records = type => identity.value ? localRecords(identity.value, type) : null
const addresses = computed(() => { void localVersion.value; return records('addresses')?.list() || [] })
const favorites = computed(() => { void localVersion.value; return records('favorites')?.list() || [] })
const refunds = computed(() => (dashboard.value?.wallet || []).filter(row => row.status.startsWith('refund')))
const events = computed(() => (dashboard.value?.orders || []).flatMap(order => (order.events || []).map(event => ({
  ...event, id: order.id, title: order.title
}))).sort((a, b) => b.at - a.at).slice(0, 30))
onLoad(query => { if (Object.hasOwn(labels, query.section)) section.value = query.section })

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
</script>

<template>
  <Screen :tab="['payment','refunds'].includes(section) ? 'wallet' : 'profile'" nested>
    <PageHeader back-button :title="labels[section]" :notify="false" />
    <view class="gutter stack account-content">
      <view v-if="error" class="field-error" role="alert">{{ error }}<button class="text-button clickable" @click="refresh">重试</button></view>

      <view v-if="section === 'profile'" class="card pad-card row">
        <image v-if="mode === 'preview'" class="account-avatar" :src="'/static/art/' + (role === 'runner' ? 'runner' : 'avatar') + '.webp'" mode="aspectFill" :webp="true" />
        <view v-else class="account-avatar avatar-placeholder"><Icon name="person" :size="23" /></view>
        <view class="grow"><text class="block strong">{{ identity?.name || '校园用户' }}</text><text class="small muted">{{ dashboard?.campus || '粤海校区' }} · {{ role === 'runner' ? '接单员' : '发单人' }}</text></view>
      </view>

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
          <text class="strong money">{{ money(role === 'runner' ? row.feeFen : row.paidFen) }}</text>
          <button v-if="row.openable" class="btn btn-outline clickable" @click="navigate('order', { id: row.id })">查看</button>
        </view>
        <view v-if="!refunds.length" class="card empty"><text class="empty-title">暂无退款记录</text><text class="small muted">已付款的订单取消后，可在这里查看原路退款进度。</text></view>
      </template>

      <view v-else-if="section === 'payment'" class="card pad-card">
        <view class="row"><Icon name="wechat" :size="24" /><text class="strong">按单微信支付</text></view>
        <text class="block muted prose">任务匹配后，可在订单详情向接单员支付跑腿费。退款原路退回。</text>
        <text v-if="mode === 'preview'" class="block small muted prose">当前为演示模式，付款和退款只用于验证流程。</text>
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
.avatar-placeholder { display: flex; align-items: center; justify-content: center; background: #E7E7E7; }
.record { width: 100%; min-height: 64px; text-align: left; }
.record .grow, .account-content .grow { overflow-wrap: anywhere; }
.text-button { min-height: 35px; color: var(--brand-text); font-size: 13px; padding: 0 5px; }
.next-action { margin-top: 12px; }
.prose { margin-top: 8px; line-height: 1.6; }
</style>
