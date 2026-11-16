<script setup>
import { computed, ref, watch } from 'vue'
import { onHide, onShow, onUnload } from '@dcloudio/uni-app'
import Screen from '../../components/Screen.vue'
import PageHeader from '../../components/PageHeader.vue'
import Icon from '../../components/Icon.vue'
import { api, mode, orderAction, receiveInWechat, supportsWechatTransfer } from '../../lib/api.js'
import { confirmModal, dateText, incomeLabels, money, navigate, paymentLabels, toast } from '../../lib/presentation.js'
import { useDashboard } from '../../lib/useDashboard.js'

const { dashboard, error, loading, refresh } = useDashboard()
const direction = ref('expense')
const records = computed(() => (dashboard.value?.wallet || []).filter(row => row.direction === direction.value))
const runner = computed(() => direction.value === 'income')
const earningsWallet = computed(() => dashboard.value?.earningsWallet)
const withdrawals = computed(() => earningsWallet.value?.withdrawals || [])
const legacyBalances = computed(() => dashboard.value?.walletSummary || {})
const hasLegacyBalance = computed(() => ['availableFen', 'processingFen', 'paidFen', 'manualFen']
  .some(key => legacyBalances.value[key] > 0))
const balances = computed(() => earningsWallet.value || dashboard.value?.walletSummary || {})
const total = computed(() => runner.value ? balances.value.availableFen || 0 : records.value
  .filter(row => row.status !== 'refunded').reduce((sum, row) => sum + row.amountFen, 0))
const busy = ref('')
const operationError = ref('')
const withdrawalKey = computed(() => 'campus-wallet-request:' + dashboard.value?.user?.id)
watch([() => dashboard.value?.user?.id, withdrawals], ([id, records]) => {
  if (!id) return
  const requestId = uni.getStorageSync(withdrawalKey.value)
  if (requestId && records.some(row => row.requestId === requestId && ['paid', 'failed'].includes(row.status))) {
    uni.removeStorageSync(withdrawalKey.value)
  }
}, { immediate: true })
let timer
onShow(() => {
  clearInterval(timer)
  timer = setInterval(() => { if (!busy.value && balances.value.processingFen) refresh() }, 5000)
})
const stop = () => clearInterval(timer)
onHide(stop)
onUnload(stop)
async function withdraw(record, check = false) {
  if (busy.value) return
  if (!check && !await confirmModal('提现到微信零钱', '同意由微信支付核对本账号的微信标识，并将本单 ' + money(record.amountFen) + ' 收益发至本人微信零钱。到账以微信处理结果为准。', '确认提现')) return
  busy.value = record.entryId
  operationError.value = ''
  try {
    const result = await orderAction(record.id, check ? 'settlement' : 'withdraw', check ? {} : { consent: true })
    await refresh()
    toast(result.order.settlement.status === 'paid' ? (mode.value === 'preview' ? '演示领取完成' : '微信已确认到账') : '已更新，请查看到账状态')
  } catch (cause) {
    operationError.value = cause.message + '；请刷新到账进度，系统会按原单核实。'
    await refresh()
  } finally { busy.value = '' }
}

async function withdrawWallet(record) {
  if (busy.value) return
  busy.value = record?.id || 'wallet'
  operationError.value = ''
  const key = withdrawalKey.value
  let resumedRequest = false
  try {
    if (mode.value === 'live' && !supportsWechatTransfer()) throw new Error('请更新微信，并在小程序内确认收款')
    let result
    if (record) result = await api('/wallet/withdrawals/' + record.id + '/refresh', 'POST', {})
    else {
      if (!await confirmModal('提现到微信零钱', '将累计收益 ' + money(earningsWallet.value.withdrawableFen) +
        ' 提现到本人微信零钱，同意由微信支付核对本账号微信标识；进入微信页面后请确认收款。', '确认提现')) return
      let requestId = uni.getStorageSync(key)
      resumedRequest = !!requestId
      if (!requestId) {
        requestId = 'wallet-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
        uni.setStorageSync(key, requestId)
      }
      result = await api('/wallet/withdrawals', 'POST', { requestId, consent: true })
      if (result.withdrawal.requestId) uni.setStorageSync(key, result.withdrawal.requestId)
    }
    if (result.withdrawal.clientParams) {
      try { await receiveInWechat(result.withdrawal.clientParams) } catch (cause) {
        operationError.value = /cancel/i.test(cause.errMsg || '')
          ? '尚未确认收款，提现金额仍保留，可再次确认。' : cause.message || '微信收款页面暂未完成，请刷新原提现进度。'
      }
      result = await api('/wallet/withdrawals/' + result.withdrawal.id + '/refresh', 'POST', {})
    }
    if (['paid', 'failed'].includes(result.withdrawal.status) && uni.getStorageSync(key) === result.withdrawal.requestId) {
      uni.removeStorageSync(key)
    }
    await refresh()
    if (resumedRequest && result.withdrawal.status === 'paid' && earningsWallet.value.availableFen > 0) {
      operationError.value = '原提现已核实到账，当前余额尚未提现，请再次申请。'
      return
    }
    toast(result.withdrawal.status === 'paid' ? (mode.value === 'preview' ? '演示提现完成' : '微信已确认到账')
      : result.withdrawal.status === 'failed' ? '金额已退回收益钱包' : '提现金额已保留，请查看进度')
  } catch (cause) {
    operationError.value = cause.message || '提现暂未确认，请刷新原提现进度。'
    await refresh().catch(() => {})
  } finally { busy.value = '' }
}

const withdrawalLabel = record => record.status === 'paid' ? '已到微信零钱' : record.status === 'failed'
  ? '已退回收益钱包' : record.status === 'manual' ? '需人工核对' : record.state === 'WAIT_USER_CONFIRM' ? '待确认收款' : '微信核实中'
const ledgerLabels = { income: '收益入账', withdrawal_freeze: '申请提现', withdrawal_paid: '提现到账', withdrawal_return: '提现退回' }
const ledgerAmounts = { income: '+', withdrawal_freeze: '冻结 ', withdrawal_paid: '到账 ', withdrawal_return: '退回 ' }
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
          <text class="summary-label">{{ runner ? '可提现收益' : '累计实付' }}</text>
          <Icon name="chevron" :size="17" />
        </button>
        <text class="summary-value money">{{ money(total) }}</text>
        <view class="row wallet-note"><Icon name="info" :size="16" /><text>{{ mode === 'preview' ? '演示账单与领取，不产生资金收付' : runner ? '确认送达后领取，到账至本人微信零钱' : '已退款金额不计入' }}</text></view>
        <view v-if="runner" class="small balance-details">
          <text>处理中 {{ money(balances.processingFen) }} · 已到账 {{ money(balances.paidFen) }}</text>
          <text v-if="balances.manualFen" class="block">待人工核对 {{ money(balances.manualFen) }}，收益仍保留。</text>
        </view>
        <view v-if="runner && earningsWallet" class="stack wallet-withdraw">
          <button class="btn btn-brand btn-wide clickable" aria-label="提现收益到微信零钱"
            :disabled="!!busy || !earningsWallet.payoutAvailable || earningsWallet.withdrawableFen < earningsWallet.minimumFen"
            @click="withdrawWallet()">{{ busy === 'wallet' ? '正在核实' : '提现 ' + money(earningsWallet.withdrawableFen) }}</button>
          <text class="tiny muted">满 {{ money(earningsWallet.minimumFen) }} 可提现，单次最多 {{ money(earningsWallet.maximumFen) }}；其余收益保留在钱包。</text>
          <text v-if="!earningsWallet.payoutAvailable" class="small muted">当前微信零钱提现尚未开放，已记入收益仍保留。</text>
        </view>
        <view class="action-row summary-actions">
          <button class="btn btn-neutral clickable" @click="navigate('account', { section: 'refunds' })">退款记录</button>
          <button class="btn btn-brand clickable" @click="navigate('account', { section: 'payment' })"><Icon name="wechat" tone="white" :size="17" />微信支付</button>
        </view>
      </view>
      <view v-if="operationError" class="field-error" role="alert">{{ operationError }}</view>
      <view v-if="runner && earningsWallet && hasLegacyBalance" class="card pad-card section-gap legacy-wallet">
        <text class="section-title">历史通道收益</text>
        <text class="block small">可领取 {{ money(legacyBalances.availableFen) }} · 处理中 {{ money(legacyBalances.processingFen) }}</text>
        <text class="block small">已到账 {{ money(legacyBalances.paidFen) }} · 待人工核对 {{ money(legacyBalances.manualFen) }}</text>
        <text class="block tiny muted">这些旧单收益保留原通道，在下方原订单入口处理，未计入新钱包提现金额。</text>
      </view>
      <view v-if="runner && earningsWallet && withdrawals.length" class="section-gap">
        <text class="section-title">提现记录</text>
        <view class="stack">
          <view v-for="record in withdrawals" :key="record.id" class="card pad-card withdrawal-card">
            <view class="row between"><text class="strong">{{ withdrawalLabel(record) }}</text><text class="strong money">{{ money(record.amountFen) }}</text></view>
            <text class="block small muted">{{ dateText(record.createdAt) }}</text>
            <text v-if="record.reason" class="block small muted">{{ record.reason }}</text>
            <button v-if="['processing', 'manual'].includes(record.status)" class="btn btn-neutral clickable"
              :disabled="!!busy" @click="withdrawWallet(record)">{{ record.clientParams ? '确认收款' : '刷新到账' }}</button>
          </view>
        </view>
      </view>
      <view v-if="runner && earningsWallet && earningsWallet.ledger.length" class="section-gap wallet-ledger">
        <text class="section-title">钱包流水</text>
        <view class="stack">
          <view v-for="entry in earningsWallet.ledger" :key="entry.id" class="card pad-card">
            <view class="row between"><text class="strong">{{ ledgerLabels[entry.kind] }}</text><text class="strong money">{{ ledgerAmounts[entry.kind] }}{{ money(entry.amountFen) }}</text></view>
            <text class="block small muted">{{ dateText(entry.at) }} · {{ entry.title }}</text>
          </view>
        </view>
      </view>
      <view class="section-gap">
        <text class="section-title">近期账单</text>
        <view v-if="error" class="field-error" role="alert">{{ error }}<button class="empty-link clickable" @click="refresh">重试</button></view>
        <view v-else-if="records.length" class="stack">
          <view v-for="record in records" :key="record.entryId" class="card row bill-card">
            <image class="bill-art" :src="'/static/art/' + record.kind + '.webp'" mode="aspectFit" :webp="true" />
            <view class="grow bill-info">
              <text class="block strong">{{ record.title }}</text>
              <text class="block small muted">{{ dateText(record.at) }} · {{ runner && record.settlementManaged ? incomeLabels[record.status] || paymentLabels[record.status] : paymentLabels[record.status] }}</text>
              <text class="block small strong money">{{ money(record.amountFen) }}</text>
              <text v-if="runner && record.status === 'available'" class="block tiny muted">请于 {{ dateText(record.withdrawUntil) }} 前领取</text>
              <text v-if="runner && record.reason" class="block tiny muted">{{ record.reason }}</text>
            </view>
            <view class="bill-actions">
              <button v-if="runner && record.status === 'available'" class="btn btn-brand clickable bill-button" :disabled="!!busy" @click="withdraw(record)">{{ busy === record.entryId ? '核实中' : '提现' }}</button>
              <button v-else-if="runner && record.status === 'processing'" class="btn btn-brand clickable bill-button" :disabled="!!busy" @click="withdraw(record, true)">刷新到账</button>
              <button v-if="record.openable" class="btn btn-neutral clickable bill-button" @click="navigate('order', { id: record.id })">查看</button>
            </view>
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
.wallet-withdraw { margin-top: 12px; }
.withdrawal-card > .btn { margin-top: 10px; }
.wallet-card { position: relative; isolation: isolate; overflow: hidden; border-radius: 16px; background: #F7F7F7; padding: 16px; box-shadow: 0 5px 8px rgba(34, 28, 28, .10); }
.wallet-card::before { content: ""; position: absolute; z-index: -1; inset: 0 0 0 42%; background: #E7E7E7; clip-path: polygon(43% 0, 100% 0, 100% 100%, 0 100%); }
.summary-link { display: flex; width: 100%; text-align: left; }
.summary-label { display: block; font-weight: 700; font-size: 16px; }
.summary-value { display: block; font-size: 32px; line-height: 1.2; font-weight: 800; margin: 4px 0 7px; }
.wallet-note { color: var(--text-secondary); font-size: 13px; gap: 6px; }
.balance-details { margin-top: 10px; line-height: 1.6; }
.bill-actions { display: flex; flex-direction: column; gap: 6px; flex: 0 0 auto; }
.summary-actions { margin-top: 19px; }
.bill-card { min-height: 90px; padding: 10px 12px; }
.bill-art { width: 50px; height: 57px; flex: 0 0 auto; }
.bill-info { overflow-wrap: anywhere; line-height: 1.35; }
.bill-info text + text { margin-top: 3px; }
.bill-button { min-height: 37px; min-width: 58px; }
.empty-link { color: var(--brand-text); min-height: 36px; font-weight: 700; }
</style>
