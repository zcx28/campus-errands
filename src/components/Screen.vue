<script setup>
import { computed } from 'vue'
import TabBar from './TabBar.vue'
const props = defineProps({ tab: String, dock: Boolean, nested: Boolean })
let safeTop = 43
// #ifdef H5
safeTop = 54
// #endif
// #ifdef MP-WEIXIN
const capsule = uni.getMenuButtonBoundingClientRect()
const status = uni.getWindowInfo().statusBarHeight || 20
safeTop = Math.max(status, capsule.bottom || status) + 6
// #endif
const classes = computed(() => ({ 'has-tabs': !!props.tab, 'has-dock': props.dock }))
</script>

<template>
  <view class="screen" :class="classes" :style="{ paddingTop: safeTop + 'px' }">
    <slot />
    <TabBar v-if="tab" :active="tab" :nested="nested" />
  </view>
</template>
