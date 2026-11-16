<script setup>
import { computed, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import Screen from '../../components/Screen.vue'
import PageHeader from '../../components/PageHeader.vue'
import Icon from '../../components/Icon.vue'
import OrderCard from '../../components/OrderCard.vue'
import { money, navigate } from '../../lib/presentation.js'
import { localRecords, rebook } from '../../lib/templates.js'
import { useDashboard } from '../../lib/useDashboard.js'

const tabs = [
  { id: 'active', name: '进行中' },
  { id: 'done', name: '已结束' },
  { id: 'recurring', name: '周期任务' }
]
const tab = ref('active')
const { dashboard, loading, error, refresh } = useDashboard()
const selectedTabs = tabs
const direction = ref('all')
const directions = [{ id: 'all', name: '全部任务' }, { id: 'sent', name: '我发出的' }, { id: 'taken', name: '我接到的' }]
const records = computed(() => (dashboard.value?.orders || []).filter(order =>
  ['completed', 'cancelled'].includes(order.stage) === (tab.value === 'done') &&
  (direction.value === 'all' || (direction.value === 'sent' ? order.isOwner : order.isRunner))
))
const recurring = computed(() => dashboard.value?.user ? localRecords(dashboard.value.user, 'recurring').list() : [])
onLoad(query => {
  if (selectedTabs.some(item => item.id === query.tab)) tab.value = query.tab
  if (directions.some(item => item.id === query.direction)) direction.value = query.direction
})
</script>

<template>
  <Screen tab="profile" nested>
    <PageHeader title="我的任务" back-button />
    <view class="gutter mine-content">
      <view class="card subnav">
        <button v-for="item in selectedTabs" :key="item.id" :class="{ selected: tab === item.id }" class="clickable" @click="tab = item.id">{{ item.name }}</button>
      </view>
      <view v-if="tab !== 'recurring'" class="row task-filters">
        <button v-for="item in directions" :key="item.id" class="task-filter clickable" :class="{ chosen: direction === item.id }" @click="direction = item.id">{{ item.name }}</button>
      </view>
      <view v-if="error" class="field-error mine-list" role="alert">{{ error }} <button class="retry clickable" @click="refresh">重试</button></view>
      <view v-else-if="tab === 'recurring' && recurring.length" class="stack mine-list">
        <view v-for="record in recurring" :key="record.id" class="card row pad-card">
          <image class="history-art" :src="'/static/art/' + record.kind + '.webp'" mode="aspectFit" :webp="true" />
          <view class="grow"><text class="block strong">{{ record.title }}</text><text class="block small muted">{{ money(record.feeFen) }}</text></view>
          <button class="btn btn-brand clickable" @click="rebook(record, true)"><Icon name="repeat" tone="white" :size="14" />再发一单</button>
        </view>
      </view>
      <view v-else-if="tab !== 'recurring' && records.length" class="stack mine-list">
        <OrderCard v-for="order in records" :key="order.id" :order="order" :compact="tab === 'done'"
          @open="navigate('order', { id: order.id, focus: $event })" @changed="refresh" />
      </view>
      <view v-else class="card empty mine-list">
        <text class="empty-title">{{ loading ? '正在查看任务' : tab === 'active' ? '暂无进行中的任务' : tab === 'done' ? '暂无历史任务' : '暂无周期任务' }}</text>
        <text v-if="tab === 'recurring'" class="small muted">在完成的任务中，可以存为周期任务。</text>
      </view>
    </view>
  </Screen>
</template>

<style scoped>
.mine-content { padding-top: 10px; }
.mine-list { margin-top: 12px; }
.task-filters { gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.task-filter { min-height: 38px; padding: 0 9px; color: var(--text-secondary); font-size: 13px; }
.task-filter.chosen { color: var(--brand-text); font-weight: 700; }
.history-art { width: 49px; height: 55px; flex: 0 0 auto; }
.retry { color: var(--brand-text); min-height: 34px; }
</style>
