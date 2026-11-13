<script setup>
import { computed } from 'vue'
const props = defineProps({ name: String, tone: { type: String, default: 'ink' }, size: { type: Number, default: 20 } })
let extension = 'svg'
// #ifdef MP-WEIXIN
extension = 'png'
// #endif
const src = computed(() => '/static/icons/' + props.name + '-' + props.tone + '.' + extension)
</script>

<template>
  <image class="campus-icon" :src="src" :style="{ width: size + 'px', height: size + 'px' }" mode="aspectFit" aria-hidden="true" />
</template>

<style scoped>
.campus-icon { display: inline-block; flex: 0 0 auto; vertical-align: middle; }
</style>
