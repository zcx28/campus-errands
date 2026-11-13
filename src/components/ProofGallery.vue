<script setup>
import { onUnmounted, ref, watch } from 'vue'
import { loadImage } from '../lib/api.js'

const props = defineProps({ ids: { type: Array, required: true }, compact: Boolean })
const images = ref([])
const failed = ref(false)
let version = 0
function release(paths) {
  // #ifdef H5
  for (const path of paths) if (path.startsWith('blob:')) URL.revokeObjectURL(path)
  // #endif
}
async function load() {
  const current = ++version
  failed.value = false
  release(images.value)
  images.value = []
  const entries = await Promise.allSettled(props.ids.map(loadImage))
  const paths = entries.flatMap(item => item.status === 'fulfilled' ? [item.value] : [])
  if (current !== version) return release(paths)
  images.value = paths
  failed.value = paths.length !== entries.length
}
watch(() => props.ids.join(','), load, { immediate: true })
onUnmounted(() => { version++; release(images.value) })
function preview(path) { uni.previewImage({ current: path, urls: images.value }) }
</script>

<template>
  <view class="row wrap proof-gallery" :class="{ compact }">
    <button v-for="(path, index) in images" :key="path" class="proof-image clickable" :aria-label="'查看送达凭证 ' + (index + 1)" @click="preview(path)">
      <image :src="path" mode="aspectFill" />
    </button>
    <button v-if="failed" class="proof-retry clickable" @click="load">重新加载凭证</button>
  </view>
</template>

<style scoped>
.proof-gallery { gap: 6px; }
.proof-image, .proof-image image { width: 75px; height: 75px; border-radius: 8px; display: block; }
.compact .proof-image, .compact .proof-image image { width: 52px; height: 52px; }
.proof-image { overflow: hidden; }
.proof-retry { min-height: 44px; color: var(--brand-text); font-weight: 700; font-size: 13px; }
</style>
