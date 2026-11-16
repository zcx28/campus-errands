<script setup>
import { computed, ref } from 'vue'
import Icon from './Icon.vue'
import Avatar from './Avatar.vue'
import ProofGallery from './ProofGallery.vue'
import { orderAction } from '../lib/api.js'
import { confirmModal, dateText, money, paymentLabels, service, state, toast } from '../lib/presentation.js'
import { rebook } from '../lib/templates.js'
const props = defineProps({ order: { type: Object, required: true }, compact: Boolean, hall: Boolean, hideAction: Boolean })
const emit = defineEmits(['open', 'changed'])
const info = computed(() => state[props.order.stage] || state.matching)
const terminal = computed(() => ['completed', 'cancelled'].includes(props.order.stage))
const senderAction = computed(() => props.order.isOwner && !props.hall && !props.hideAction)
const contact = computed(() => senderAction.value && ['accepted', 'delivering'].includes(props.order.stage))
const confirming = ref(false)
async function confirm() {
  if (confirming.value || !await confirmModal('确认收到', '请确认物品已经收到。')) return
  confirming.value = true
  try { await orderAction(props.order.id, 'confirm'); emit('changed') } catch (cause) { toast(cause.message) }
  finally { confirming.value = false }
}
const action = computed(() => {
  if (props.hall) return '查看并锁单'
  const stage = props.order.stage
  if (props.order.isRunner && stage !== 'reserved') {
    return ({ awaiting_acceptance: '正式接单', accepted: '标记取到', delivering: '提交送达' })[stage] || '查看详情'
  }
  if (stage === 'reserved' && !props.order.isOwner) return '查看任务详情'
  return ({ matching: '查看与取消', reserved: '去付款' })[stage] || '查看详情'
})
</script>

<template>
  <view class="card task-card">
    <view class="row between status-row">
      <text class="status-pill" :class="info.color">{{ info.label }}</text>
      <text class="tiny quiet">{{ dateText(hall ? order.dueAt : order.createdAt) }}</text>
    </view>
    <view class="row card-body">
      <image v-if="compact" class="task-art" :src="'/static/art/' + order.kind + '.webp'" mode="aspectFit" :webp="true" />
      <view class="grow">
        <text v-if="hideAction" class="task-title">{{ order.title }}</text>
        <button v-else class="task-title task-link clickable" @click="emit('open')">{{ order.title }}</button>
        <text v-if="hall" class="block small muted">{{ service(order.kind).name }} · {{ money(order.feeFen) }}</text>
        <text v-else-if="compact" class="block small muted">{{ service(order.kind).name }} · {{ money(order.feeFen) }}<text v-if="order.review"> · 已评价</text></text>
        <view v-else-if="order.runnerName && order.isOwner && !terminal" class="row runner-line">
          <Avatar class="runner-avatar" :user="{ avatar: 'runner', avatarId: order.runnerAvatarId }" />
          <view class="grow"><text class="block tiny muted">接单员</text><text class="block strong">{{ order.runnerName }}</text></view>
        </view>
        <text v-else class="block small muted">{{ order.stage === 'cancelled' && order.payment
          ? paymentLabels[order.payment.status] : info.detail }}</text>
        <text v-if="senderAction && order.runnerName && (contact || order.stage === 'delivered')" class="block small muted task-description">{{ info.detail }}</text>
        <text v-if="hall && order.pickup" class="block small muted task-description">{{ order.pickup }} → {{ order.destination }}</text>
      </view>
      <Icon v-if="order.stage === 'matching' && !hall && !compact" name="hourglass" :size="31" />
    </view>
    <view v-if="!compact && !hall && ['accepted','delivering','delivered'].includes(order.stage)" class="row task-progress">
      <view class="progress-track"><view class="progress-value" :style="{ width: info.percent + '%' }" /></view>
      <text class="tiny quiet">{{ info.percent }}%</text>
    </view>
    <template v-if="senderAction && order.stage === 'delivered'">
      <view v-if="order.deliveryImages?.length" class="task-proof">
        <text class="block tiny strong">送达凭证</text>
        <ProofGallery :ids="order.deliveryImages" compact />
      </view>
      <view class="action-row">
        <button class="btn btn-neutral clickable" @click="emit('open', 'feedback')">问题反馈</button>
        <button class="btn btn-brand clickable" :disabled="confirming" @click="confirm">确认收到</button>
      </view>
    </template>
    <view v-else-if="contact" class="action-row">
      <button class="btn btn-dark clickable" @click="emit('open', 'contact')">联系接单员</button>
      <button class="btn btn-neutral clickable" @click="emit('open', 'feedback')">问题反馈</button>
    </view>
    <view v-else-if="senderAction && order.stage === 'completed'" class="action-row">
      <button class="btn btn-dark clickable" @click="emit('open', order.review ? '' : 'review')">{{ order.review ? '查看详情' : '评价接单员' }}</button>
      <button class="btn btn-brand clickable" @click="rebook(order)"><Icon name="repeat" tone="white" :size="14" />再发一单</button>
    </view>
    <button v-else-if="!hideAction" class="btn btn-wide clickable" :class="hall || ['reserved','awaiting_acceptance'].includes(order.stage) ? 'btn-brand' : 'btn-neutral'" @click="emit('open')">{{ action }}</button>
  </view>
</template>

<style scoped>
.task-card { padding: 14px; }
.status-row { gap: 6px; }
.status-pill { display: inline-block; padding: 5px 10px; font-size: 11px; font-weight: 700; line-height: 1.25; border-radius: 999px; background: #EAEAEA; color: var(--ink); }
.status-pill.blue { color: var(--blue); background: var(--blue-soft); }
.status-pill.amber { color: var(--amber); background: var(--amber-soft); }
.status-pill.green { color: var(--green); background: var(--green-soft); }
.card-body { margin-top: 8px; margin-bottom: 13px; }
.task-title { display: block; font-size: 20px; font-weight: 750; line-height: 1.3; margin-bottom: 5px; overflow-wrap: anywhere; }
.task-link { width: 100%; text-align: left; }
.task-description { margin-top: 6px; }
.task-art { width: 46px; height: 56px; flex: 0 0 auto; }
.runner-line { margin-top: 6px; }
.runner-avatar { width: 30px; height: 30px; border-radius: 50%; }
.avatar-placeholder { display: flex; align-items: center; justify-content: center; background: #E7E7E7; }
.task-progress { margin: 0 0 11px; }
.progress-track { flex: 1; height: 5px; background: #E7E7E7; border-radius: 4px; overflow: hidden; }
.progress-value { height: 100%; background: var(--green); }
.task-proof { margin-bottom: 11px; }
.task-proof > text { margin-bottom: 6px; }
</style>
