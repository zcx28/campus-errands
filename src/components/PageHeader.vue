<script setup>
import Icon from './Icon.vue'
import { back, navigate } from '../lib/presentation.js'
import { mode, role } from '../lib/api.js'
defineProps({ user: Object, title: String, backButton: Boolean, notify: { type: Boolean, default: true } })
</script>

<template>
  <view class="gutter head row between">
    <view v-if="backButton" class="row head-group grow">
      <button class="icon-button clickable" aria-label="返回" @click="back"><Icon name="back" :size="19" /></button>
      <text class="head-title">{{ title }}</text>
    </view>
    <view v-else class="row head-group grow">
      <image v-if="mode === 'preview'" class="avatar" :src="'/static/art/' + (user?.avatar || (role === 'runner' ? 'runner' : 'avatar')) + '.webp'" mode="aspectFill" :webp="true" />
      <view v-else class="avatar avatar-placeholder"><Icon name="person" :size="20" /></view>
      <view class="greet">
        <text class="block">你好，</text>
        <text class="block strong">{{ user?.name || (mode === 'preview' ? (role === 'runner' ? '陈同学' : '林同学') : '校园用户') }}</text>
      </view>
    </view>
    <view class="row head-tools">
      <text v-if="mode === 'preview' && !backButton" class="demo-label">演示模式</text>
      <button v-if="notify" class="icon-button clickable bell" aria-label="通知" @click="navigate('account', { section: 'notifications' })">
        <Icon name="bell" :size="24" />
      </button>
    </view>
  </view>
</template>

<style scoped>
.head { min-height: 46px; }
.head-group { gap: 9px; }
.head-tools { gap: 4px; }
.avatar { display: block; width: 39px; height: 39px; border-radius: 50%; background: #E9E9E9; flex: 0 0 auto; }
.avatar-placeholder { display: flex; align-items: center; justify-content: center; }
.greet { font-size: 14px; line-height: 1.16; }
.head-title { display: block; font-size: 16px; font-weight: 700; }
.icon-button { display: flex; align-items: center; justify-content: center; width: 40px; min-height: 42px; }
.head-group .icon-button { margin-left: -10px; width: 34px; }
.head-tools .icon-button { margin-right: -5px; }
.demo-label { font-size: 11px; color: var(--text-quiet); }
</style>
