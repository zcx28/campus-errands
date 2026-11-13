<script setup>
import { computed } from 'vue'
import Icon from './Icon.vue'
import { role } from '../lib/api.js'
import { goTab } from '../lib/presentation.js'
defineProps({ active: String, nested: Boolean })
const tabs = computed(() => [
  { id: 'home', name: role.value === 'runner' ? '接单大厅' : '首页', icon: 'home' },
  { id: 'wallet', name: '钱包', icon: 'wallet' },
  { id: 'profile', name: '我的', icon: 'person' }
])
</script>

<template>
  <view class="tabs" role="navigation" aria-label="底部导航">
    <button v-for="tab in tabs" :key="tab.id" class="tab clickable"
      :class="{ active: active === tab.id }" :aria-current="active === tab.id ? 'page' : undefined"
      @click="(nested || active !== tab.id) && goTab(tab.id)">
      <Icon :name="tab.icon" :tone="active === tab.id ? 'brand' : 'ink'" :size="20" />
      <text>{{ tab.name }}</text>
    </button>
  </view>
</template>

<style scoped>
.tabs { position: fixed; z-index: 20; bottom: 0; left: 0; right: 0; max-width: 460px; margin: 0 auto; padding: 0 5.4% env(safe-area-inset-bottom); display: flex; background: #FFFFFF; border-radius: 21px 21px 0 0; box-shadow: 0 -1px 3px rgba(25, 20, 20, .08); }
.tab { position: relative; flex: 1; display: flex; align-items: center; justify-content: center; flex-direction: column; gap: 5px; min-height: 63px; font-size: 13px; }
.tab.active { color: var(--brand-text); }
.tab.active::before { content: ""; position: absolute; top: 0; left: 13%; right: 13%; height: 2px; background: var(--brand); border-radius: 2px; }
@media (min-width: 460px) { .tabs { padding-left: 21px; padding-right: 21px; } }
</style>
