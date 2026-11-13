<script setup>
import { ref } from 'vue'
import Icon from './Icon.vue'
import { chooseImages } from '../lib/presentation.js'
import { uploadImage } from '../lib/api.js'
const props = defineProps({ images: { type: Array, required: true }, purpose: { type: String, required: true }, label: String })
const emit = defineEmits(['update:images', 'loading'])
const error = ref('')
const busy = ref(false)

async function add() {
  if (busy.value || props.images.length >= 3) return
  busy.value = true
  emit('loading', true)
  error.value = ''
  try {
    const paths = await chooseImages(3 - props.images.length)
    const next = [...props.images]
    for (const path of paths) {
      const id = await uploadImage(path, props.purpose)
      next.push({ id, path })
      emit('update:images', [...next])
    }
  } catch (cause) {
    error.value = cause.message
  } finally {
    busy.value = false
    emit('loading', false)
  }
}
function remove(id) { emit('update:images', props.images.filter(image => image.id !== id)) }
function preview(path) { uni.previewImage({ current: path, urls: props.images.map(image => image.path) }) }
</script>

<template>
  <view>
    <text v-if="label" class="field-label">{{ label }}</text>
    <view class="picture-row">
      <view v-for="(image, index) in images" :key="image.id" class="picture-thumb">
        <button class="thumb-button clickable" :aria-label="'预览第 ' + (index + 1) + ' 张'" @click="preview(image.path)">
          <image :src="image.path" mode="aspectFill" />
        </button>
        <button class="remove-picture" :disabled="busy" :aria-label="'移除第 ' + (index + 1) + ' 张'" @click="remove(image.id)">
          <Icon name="close" tone="white" :size="12" />
        </button>
      </view>
      <button v-if="images.length < 3" class="add-picture clickable" :disabled="busy" :aria-label="label || '选择照片'" @click="add">
        <Icon name="upload" tone="brand" :size="22" /><text>{{ busy ? '上传中' : '添加照片' }}</text>
      </button>
    </view>
    <text v-if="error" class="block field-error picture-error" role="alert">{{ error }}</text>
  </view>
</template>

<style scoped>
.picture-row { display: flex; gap: 9px; flex-wrap: wrap; }
.picture-thumb, .thumb-button, .thumb-button image, .add-picture { width: 73px; height: 73px; border-radius: 10px; }
.picture-thumb { position: relative; }
.thumb-button { display: block; overflow: hidden; }
.thumb-button image { display: block; }
.remove-picture { position: absolute; top: 3px; right: 3px; width: 24px; height: 24px; border-radius: 50%; background: #424242; display: flex; align-items: center; justify-content: center; }
.add-picture { border: 1px solid var(--field-line); background: var(--canvas); display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 5px; font-size: 11px; color: var(--ink); }
.picture-error { margin-top: 8px; }
</style>
