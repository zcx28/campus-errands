<script setup>
import { computed } from 'vue'
import Screen from '../../components/Screen.vue'
import Icon from '../../components/Icon.vue'
import { getDashboard, mode, role, setRole } from '../../lib/api.js'
import { goTab, navigate, toast } from '../../lib/presentation.js'
import { useDashboard } from '../../lib/useDashboard.js'

const { dashboard, error, refresh } = useDashboard()
const runner = computed(() => role.value === 'runner')
const name = computed(() => dashboard.value?.user.name || (mode.value === 'preview' ? runner.value ? '陈同学' : '林同学' : '校园用户'))
const rows = [
  { label: '周期任务', icon: 'repeat', page: 'mine', params: { tab: 'recurring' } },
  { label: '通知', icon: 'bell', section: 'notifications' },
  { label: '常用地址', icon: 'pin', section: 'addresses' },
  { label: '帮助与反馈', icon: 'support', section: 'help' },
  { label: '关于深易拿', icon: 'info', section: 'about' }
]
function open(row) {
  return row.page ? navigate(row.page, row.params) : navigate('account', { section: row.section })
}
async function changeRole() {
  const next = runner.value ? 'sender' : 'runner'
  if (next === 'runner' && dashboard.value && !dashboard.value.user.canRun) {
    return toast('你的接单资格尚未开通')
  }
  setRole(next)
  try {
    const current = await getDashboard()
    if (current.user.role === next) goTab('home')
    else toast('你的接单资格尚未开通')
  } catch (cause) {
    setRole(next === 'runner' ? 'sender' : 'runner')
    toast(cause.message)
  }
}
</script>

<template>
  <Screen tab="profile">
    <view class="gutter profile-layout">
      <view class="card identity">
        <image v-if="mode === 'preview'" class="profile-avatar" :src="'/static/art/' + (runner ? 'runner' : 'avatar') + '.webp'" mode="aspectFill" :webp="true" />
        <view v-else class="profile-avatar avatar-placeholder"><Icon name="person" :size="35" /></view>
        <button class="profile-edit clickable" aria-label="查看个人资料" @click="navigate('account', { section: 'profile' })"><Icon name="edit" :size="20" /></button>
        <text class="identity-name">{{ name }}</text>
        <text class="block muted">{{ dashboard?.campus || '粤海校区' }}</text>
        <text class="block muted identity-role">{{ runner ? '接单员' : '发单人' }}<text v-if="mode === 'preview'"> · 演示身份</text></text>
      </view>
      <view class="profile-shortcuts">
        <button class="card shortcut clickable" @click="navigate('mine')"><Icon name="list" tone="brand" :size="24" /><text>{{ runner ? '我的接单' : '我的任务' }}</text></button>
        <button class="card shortcut clickable" @click="navigate('account', { section: runner ? 'refunds' : 'favorites' })"><Icon :name="runner ? 'wallet' : 'heart'" tone="brand" :size="24" /><text>{{ runner ? '退款记录' : '收藏接单员' }}</text></button>
      </view>
      <view v-if="error" class="field-error profile-error" role="alert">{{ error }}<button class="profile-retry clickable" @click="refresh">重试</button></view>
      <view class="card menu">
        <button class="menu-row clickable" @click="changeRole">
          <Icon name="switch" tone="brand" :size="18" /><text class="grow">切换为{{ runner ? '发单人' : '接单员' }}</text><Icon name="chevron" :size="16" />
        </button>
        <button v-for="row in runner ? rows.slice(1) : rows" :key="row.label" class="menu-row clickable" @click="open(row)">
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
.avatar-placeholder { display: flex; align-items: center; justify-content: center; background: #E7E7E7; }
.profile-edit { position: absolute; top: 9px; right: 10px; width: 37px; height: 37px; display: flex; align-items: center; justify-content: center; }
.identity-name { display: block; font-size: 24px; font-weight: 800; line-height: 1.3; margin-bottom: 7px; }
.identity-role { margin-top: 2px; font-size: 13px; }
.profile-shortcuts { display: flex; gap: 11px; margin: 12px 0; }
.shortcut { flex: 1; min-height: 75px; padding: 13px 16px; display: flex; flex-direction: column; align-items: flex-start; justify-content: center; gap: 6px; text-align: left; font-weight: 700; }
.menu { padding: 1px 15px; }
.menu-row { width: 100%; display: flex; align-items: center; gap: 11px; min-height: 47px; text-align: left; font-weight: 650; }
.menu-row + .menu-row { border-top: 1px solid var(--line); }
.profile-error { margin-bottom: 12px; }
.profile-retry { min-height: 36px; color: var(--brand-text); font-weight: 700; }
</style>
