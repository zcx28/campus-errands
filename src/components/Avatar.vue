<script setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { loadImage, mode } from '../lib/api.js'

const props = defineProps({ user: Object })
const path = ref('')
let version = 0
const source = computed(() => path.value || (mode.value === 'preview' ? '/static/art/' + (props.user?.avatar || 'avatar') + '.webp' : ''))
function release() {
  // #ifdef H5
  if (path.value.startsWith('blob:')) URL.revokeObjectURL(path.value)
  // #endif
  path.value = ''
}
watch(() => props.user?.avatarId, async id => {
  const current = ++version
  release()
  if (!id) return
  try {
    const result = await loadImage(id)
    if (current === version) path.value = result
    // #ifdef H5
    else if (result.startsWith('blob:')) URL.revokeObjectURL(result)
    // #endif
  } catch {}
}, { immediate: true })
onUnmounted(() => { version++; release() })
</script>

<template>
  <view class="user-avatar">
    <image v-if="source" :src="source" mode="aspectFill" :webp="true" />
    <Icon v-else name="person" :size="24" />
  </view>
</template>

<style scoped>
.user-avatar { display: flex; align-items: center; justify-content: center; overflow: hidden; background: #E9E9E9; border-radius: 50%; flex: 0 0 auto; }
.user-avatar image { width: 100%; height: 100%; display: block; }
</style>
