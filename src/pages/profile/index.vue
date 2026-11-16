<script setup>
import { computed, ref } from 'vue'
import Screen from '../../components/Screen.vue'
import Icon from '../../components/Icon.vue'
import Avatar from '../../components/Avatar.vue'
import { mode } from '../../lib/api.js'
import { navigate, toast } from '../../lib/presentation.js'
import { updateNotifications } from '../../lib/notifications.js'
import { useDashboard } from '../../lib/useDashboard.js'

const { dashboard, error, refresh } = useDashboard()
const name = computed(() => dashboard.value?.user.name || '校园用户')
const notificationBusy = ref(false)
const switchVersion = ref(0)
const notificationSettings = computed(() => dashboard.value?.notificationSettings)
const rows = [
  { label: '周期任务', icon: 'repeat', page: 'mine', params: { tab: 'recurring' } },
  { label: '通知记录', icon: 'bell', section: 'notifications' },
  { label: '常用地址', icon: 'pin', section: 'addresses' },
  { label: '帮助与反馈', icon: 'support', section: 'help' },
  { label: '关于深易拿', icon: 'info', section: 'about' }
]
function open(row) {
  return row.page ? navigate(row.page, row.params) : navigate('account', { section: row.section })
}
async function changeNotifications(event) {
  if (notificationBusy.value) return
  notificationBusy.value = true
  try {
    const settings = await updateNotifications(notificationSettings.value, event.detail.value)
    dashboard.value.notificationSettings = settings
  } catch (cause) { toast(cause.message) }
  finally { notificationBusy.value = false; switchVersion.value++ }
}
</script>

<template>
  <Screen tab="profile">
    <view class="gutter profile-layout">
      <view class="card identity">
        <Avatar class="profile-avatar" :user="dashboard?.user" />
        <button class="profile-edit clickable" aria-label="编辑个人资料" @click="navigate('account', { section: 'profile' })"><Icon name="edit" :size="20" /></button>
        <text class="identity-name">{{ name }}</text>
        <text class="block muted">{{ dashboard?.campus || '粤海校区' }}</text>
        <text v-if="mode === 'preview'" class="block muted identity-role">演示账号</text>
      </view>
      <view class="profile-shortcuts">
        <button class="card shortcut clickable" @click="navigate('mine')"><Icon name="list" tone="brand" :size="24" /><text>我的任务</text></button>
        <button class="card shortcut clickable" @click="navigate('account', { section: 'favorites' })"><Icon name="heart" tone="brand" :size="24" /><text>收藏接单员</text></button>
      </view>
      <view v-if="error" class="field-error profile-error" role="alert">{{ error }}<button class="profile-retry clickable" @click="refresh">重试</button></view>
      <view class="card menu">
        <view class="menu-row notification-option">
          <Icon name="bell" :size="18" />
          <view class="grow"><text class="block">微信通知</text><text class="block small muted">{{ notificationBusy ? '正在更新' : mode === 'preview' ? '演示开关，微信收取需在小程序授权' : !notificationSettings?.ready ? '暂未开放' : notificationSettings.enabled ? '接收已订阅的订单进度提醒' : '关闭' }}</text></view>
          <switch :key="switchVersion" aria-label="微信通知" color="#D12A48" :checked="!!notificationSettings?.enabled" :disabled="notificationBusy || !notificationSettings" @change="changeNotifications" />
        </view>
        <button v-for="row in rows" :key="row.label" class="menu-row clickable" @click="open(row)">
          <Icon :name="row.icon" :size="18" /><text class="grow">{{ row.label }}</text><Icon name="chevron" :size="16" />
        </button>
      </view>
    </view>
  </Screen>
</template>

<style scoped>
.profile-layout { padding-top: 55px; }
.identity { position: relative; padding: 38px 18px 17px; line-height: 1.5; }
.profile-avatar { position: absolute; width: 72px; height: 72px; border-radius: 50%; left: 18px; top: -43px; box-shadow: var(--shadow); }
.profile-edit { position: absolute; top: 9px; right: 10px; width: 37px; height: 37px; display: flex; align-items: center; justify-content: center; }
.identity-name { display: block; font-size: 24px; font-weight: 800; line-height: 1.3; margin-bottom: 7px; overflow-wrap: anywhere; }
.identity-role { margin-top: 2px; font-size: 13px; }
.profile-shortcuts { display: flex; gap: 11px; margin: 12px 0; }
.shortcut { flex: 1; min-height: 75px; padding: 13px 16px; display: flex; flex-direction: column; align-items: flex-start; justify-content: center; gap: 6px; text-align: left; font-weight: 700; }
.menu { padding: 1px 15px; }
.menu-row { width: 100%; display: flex; align-items: center; gap: 11px; min-height: 47px; text-align: left; font-weight: 650; }
.menu-row + .menu-row { border-top: 1px solid var(--line); }
.profile-error { margin-bottom: 12px; }
.profile-retry { min-height: 38px; color: var(--brand-text); font-weight: 700; }
.notification-option { padding: 10px 0; }
.notification-option .grow { min-width: 0; }
.notification-option .small { font-weight: 400; margin-top: 3px; line-height: 1.45; }
</style>
