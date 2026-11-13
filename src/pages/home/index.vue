<script setup>
import { computed } from 'vue'
import Screen from '../../components/Screen.vue'
import PageHeader from '../../components/PageHeader.vue'
import Icon from '../../components/Icon.vue'
import OrderCard from '../../components/OrderCard.vue'
import { role } from '../../lib/api.js'
import { navigate, services } from '../../lib/presentation.js'
import { useDashboard } from '../../lib/useDashboard.js'

const { dashboard, error, loading, refresh } = useDashboard()
const isRunner = computed(() => role.value === 'runner')
const latest = computed(() => {
  const orders = dashboard.value?.orders || []
  return orders.find(order => !['completed', 'cancelled'].includes(order.stage)) ||
    orders.find(order => order.stage === 'completed')
})
const featured = [...services, {
  id: 'scheduled', name: '预约代取', title: '预约代取', description: '提前约好送达时间，下课就能取。'
}]
const start = kind => navigate('create', kind === 'scheduled' ? { kind: 'parcel', scheduled: '1' } : { kind })
const open = (id, focus) => navigate('order', { id, focus })
</script>

<template>
  <Screen tab="home">
    <PageHeader :user="dashboard?.user" />
    <view class="gutter">
      <text class="hero-title" role="heading" aria-level="1">
        <text class="block">{{ isRunner ? '今天想接' : '今天需要' }}</text>
        <text class="block">{{ isRunner ? '什么任务？' : '帮忙拿什么？' }}</text>
      </text>
      <button v-if="!isRunner" class="card new-task row between clickable" @click="start()">
        <text>新建任务</text>
        <view class="plus-box"><Icon name="plus" tone="white" :size="30" /></view>
      </button>
      <button v-else class="card new-task row between clickable" @click="navigate('mine')">
        <text>查看我的接单</text>
        <view class="plus-box"><Icon name="list" tone="white" :size="23" /></view>
      </button>
      <view v-if="error" class="field-error shell-error" role="alert">
        <text>{{ error }}</text>
        <button class="retry" @click="refresh">重试</button>
      </view>
      <view v-if="latest" class="section-gap">
        <text class="section-title">{{ isRunner ? '我的在手任务' : '你的任务' }}</text>
        <OrderCard :order="latest" :role="role" @open="open(latest.id, $event)" @changed="refresh" />
      </view>
    </view>

    <view v-if="!isRunner" class="section-gap">
      <view class="gutter"><text class="section-title">热门任务</text></view>
      <scroll-view class="horizontal-scroll" scroll-x :show-scrollbar="false">
        <view class="template-track">
          <view v-for="item in featured" :key="item.id" class="card template-card">
            <text class="template-title"><text v-for="line in item.lines || [item.title]" :key="line" class="block">{{ line }}</text></text>
            <text class="template-copy">{{ item.description }}</text>
            <button class="btn btn-brand btn-wide clickable template-btn" :aria-label="'填写' + item.name" @click="start(item.id)">
              <text>填写任务</text><Icon name="edit" tone="white" :size="14" />
            </button>
          </view>
        </view>
      </scroll-view>
      <view class="gutter categories">
        <text class="section-title">按分类浏览</text>
        <view class="category-track">
          <button v-for="item in services" :key="item.id" class="category clickable" @click="start(item.id)">
            <view class="category-art"><view class="art-ground" /><image :src="'/static/art/' + item.id + '.webp'" mode="aspectFit" :webp="true" /></view>
            <text>{{ item.name }}</text>
          </button>
        </view>
        <button class="btn btn-neutral btn-wide all-categories clickable" @click="start()">
          <Icon name="grid" tone="brand" :size="16" /><text>全部分类</text>
        </button>
      </view>
    </view>

    <view v-else class="gutter section-gap">
      <view class="row between hall-heading"><text class="section-title">可接任务</text><button class="refresh clickable" :disabled="loading" @click="refresh">刷新</button></view>
      <view v-if="dashboard?.hall.length" class="stack">
        <OrderCard v-for="order in dashboard.hall" :key="order.id" :order="order" role="runner" hall @open="open(order.id)" />
      </view>
      <view v-else class="card empty">
        <text class="empty-title">{{ loading ? '正在查看任务' : '暂无可接任务' }}</text>
        <text class="small muted">{{ dashboard && !dashboard.paymentAvailable ? '本校园的直收渠道尚未开放。' : '有匹配的校园需求时会显示在这里。' }}</text>
      </view>
    </view>
  </Screen>
</template>

<style scoped>
.hero-title { display: block; margin: 17px 0 19px; font-size: 32px; font-weight: 800; line-height: 1.14; letter-spacing: -.035em; }
.new-task { width: 100%; min-height: 63px; padding: 9px 13px 9px 15px; text-align: left; font-size: 15px; font-weight: 700; }
.plus-box { display: flex; justify-content: center; align-items: center; background: var(--brand); border-radius: 11px; width: 38px; height: 38px; flex: 0 0 auto; }
.horizontal-scroll { width: 100%; }
.template-track { display: flex; gap: 11px; padding: 1px 5.4% 5px; width: max-content; }
.template-card { flex: 0 0 156px; width: 156px; min-height: 175px; display: flex; flex-direction: column; padding: 12px 11px 11px; }
.template-title { display: block; font-size: 20px; line-height: 1.18; font-weight: 750; }
.template-copy { display: block; font-size: 12px; line-height: 1.43; color: var(--text-secondary); margin: 7px 0 13px; }
.template-btn { margin-top: auto; min-height: 37px; font-size: 13px; padding-inline: 4px; }
.categories { margin-top: 17px; }
.category-track { display: flex; gap: 15px; padding: 6px 0 0; }
.category { display: flex; flex-direction: column; align-items: center; gap: 7px; width: 96px; min-height: 108px; font-size: 14px; line-height: 1.22; font-weight: 700; }
.category-art { position: relative; width: 89px; height: 79px; }
.category-art image { position: relative; width: 100%; height: 100%; display: block; z-index: 1; }
.art-ground { position: absolute; width: 67px; height: 67px; border-radius: 50%; background: #E2E2E2; bottom: 3px; left: 11px; }
.all-categories { margin-top: 22px; min-height: 43px; font-weight: 650; }
.retry, .refresh { font-size: 13px; color: var(--brand-text); font-weight: 700; min-height: 38px; }
.hall-heading .section-title { margin-bottom: 0; }
.hall-heading { margin-bottom: 9px; }
@media (max-width: 370px) { .template-card { flex-basis: 134px; width: 134px; } }
</style>
