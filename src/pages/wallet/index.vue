<script setup>
import { computed, ref } from 'vue'
import Screen from '../../components/Screen.vue'
import PageHeader from '../../components/PageHeader.vue'
import Icon from '../../components/Icon.vue'
import { mode } from '../../lib/api.js'
import { dateText, money, navigate, paymentLabels } from '../../lib/presentation.js'
import { useDashboard } from '../../lib/useDashboard.js'

const { dashboard, error, loading, refresh } = useDashboard()
const direction = ref('expense')
const records = computed(() => (dashboard.value?.wallet || []).filter(row => row.direction === direction.value))
const total = computed(() => records.value.filter(row => row.status !== 'refunded')
  .reduce((sum, row) => sum + (runner.value ? row.feeFen : row.paidFen), 0))
const runner = computed(() => direction.value === 'income')
</script>

<template>
  <Screen tab="wallet">
    <PageHeader :user="dashboard?.user" />
    <view class="gutter wallet-content">
      <view class="card subnav wallet-tabs">
        <button :class="{ selected: direction === 'expense' }" class="clickable" @click="direction = 'expense'">支出</button>
        <button :class="{ selected: direction === 'income' }" class="clickable" @click="direction = 'income'">收入</button>
      </view>
      <view class="wallet-card">
        <button class="summary-link row between clickable" aria-label="查看微信支付说明" @click="navigate('account', { section: 'payment' })">
          <text class="summary-label">{{ runner ? '已付款订单金额' : '累计实付' }}</text>
          <Icon name="chevron" :size="17" />
        </button>
        <text class="summary-value money">{{ money(total) }}</text>
        <view class="row wallet-note"><Icon name="info" :size="16" /><text>{{ mode === 'preview' ? '演示账单' : runner ? '实际入账以微信支付账单为准' : '已退款金额不计入' }}</text></view>
        <view class="action-row summary-actions">
          <button class="btn btn-neutral clickable" @click="navigate('account', { section: 'refunds' })">退款记录</button>
          <button class="btn btn-brand clickable" @click="navigate('account', { section: 'payment' })"><Icon name="wechat" tone="white" :size="17" />微信支付</button>
        </view>
      </view>
      <view class="section-gap">
        <text class="section-title">近期账单</text>
        <view v-if="error" class="field-error" role="alert">{{ error }}<button class="empty-link clickable" @click="refresh">重试</button></view>
        <view v-else-if="records.length" class="stack">
          <view v-for="record in records" :key="record.paymentId" class="card row bill-card">
            <image class="bill-art" :src="'/static/art/' + record.kind + '.webp'" mode="aspectFit" :webp="true" />
            <view class="grow bill-info">
              <text class="block strong">{{ record.title }}</text>
              <text class="block small muted">{{ dateText(record.at) }} · {{ paymentLabels[record.status] }}</text>
              <text class="block small strong money">{{ money(runner ? record.feeFen : record.paidFen) }}</text>
            </view>
            <button v-if="record.openable" class="btn btn-brand clickable bill-button" @click="navigate('order', { id: record.id })">查看</button>
          </view>
        </view>
        <view v-else class="card empty">
          <text class="empty-title">{{ loading ? '正在查看账单' : '暂无账单' }}</text>
          <text class="small muted">完成付款后，可在这里查看交易和退款进度。</text>
        </view>
      </view>
    </view>
  </Screen>
</template>

<style scoped>
.wallet-content { padding-top: 22px; }
.wallet-tabs { margin-bottom: 12px; }
.wallet-card { position: relative; isolation: isolate; overflow: hidden; border-radius: 16px; background: #F7F7F7; padding: 16px; box-shadow: 0 5px 8px rgba(34, 28, 28, .10); }
.wallet-card::before { content: ""; position: absolute; z-index: -1; inset: 0 0 0 42%; background: #E7E7E7; clip-path: polygon(43% 0, 100% 0, 100% 100%, 0 100%); }
.summary-link { display: flex; width: 100%; text-align: left; }
.summary-label { display: block; font-weight: 700; font-size: 16px; }
.summary-value { display: block; font-size: 32px; line-height: 1.2; font-weight: 800; margin: 4px 0 7px; }
.wallet-note { color: var(--text-secondary); font-size: 13px; gap: 6px; }
.summary-actions { margin-top: 19px; }
.bill-card { min-height: 90px; padding: 10px 12px; }
.bill-art { width: 50px; height: 57px; flex: 0 0 auto; }
.bill-info { overflow-wrap: anywhere; line-height: 1.35; }
.bill-info text + text { margin-top: 3px; }
.bill-button { min-height: 37px; min-width: 58px; }
.empty-link { color: var(--brand-text); min-height: 36px; font-weight: 700; }
</style>
