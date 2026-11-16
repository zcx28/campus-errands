<script setup>
import { computed, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import Screen from '../../components/Screen.vue'
import PageHeader from '../../components/PageHeader.vue'
import OrderCard from '../../components/OrderCard.vue'
import { dateValue, navigate, services } from '../../lib/presentation.js'
import { useDashboard } from '../../lib/useDashboard.js'

const filters = [{ id: '', name: '全部' }, ...services, { id: 'scheduled', name: '预约代取' }]
const kind = ref('')
const { dashboard, error, loading, refresh } = useDashboard()
const records = computed(() => (dashboard.value?.hall || []).filter(order => {
  if (kind.value === 'scheduled') return dateValue(order.dueAt) > dateValue()
  return !kind.value || order.kind === kind.value
}))
onLoad(query => { if (filters.some(item => item.id === query.kind)) kind.value = query.kind })
</script>

<template>
  <Screen tab="home" nested>
    <PageHeader back-button title="接单大厅" />
    <view class="gutter hall-content">
      <view class="card subnav" aria-label="任务分类">
        <button v-for="item in filters" :key="item.id" :class="{ selected: kind === item.id }" class="clickable" @click="kind = item.id">{{ item.name }}</button>
      </view>
      <view class="row between hall-heading"><text class="section-title">可接任务</text><button class="refresh clickable" :disabled="loading" @click="refresh">刷新</button></view>
      <view v-if="error" class="field-error" role="alert">{{ error }}<button class="refresh clickable" @click="refresh">重试</button></view>
      <view v-else-if="records.length" class="stack">
        <OrderCard v-for="order in records" :key="order.id" :order="order" hall @open="navigate('order', { id: order.id })" />
      </view>
      <view v-else class="card empty">
        <text class="empty-title">{{ loading ? '正在查看任务' : '暂无可接任务' }}</text>
        <text class="small muted">可以切换分类，或稍后刷新查看新任务。</text>
      </view>
    </view>
  </Screen>
</template>

<style scoped>
.hall-content { padding-top: 12px; }
.hall-heading { margin: 18px 0 10px; }
.hall-heading .section-title { margin-bottom: 0; }
.refresh { min-height: 38px; font-size: 13px; font-weight: 700; color: var(--brand-text); }
.subnav button { padding-inline: 5px; font-size: 12px; }
</style>
