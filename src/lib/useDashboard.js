import { ref } from 'vue'
import { onShow } from '@dcloudio/uni-app'
import { getDashboard } from './api.js'

export function useDashboard() {
  const dashboard = ref(null)
  const error = ref('')
  const loading = ref(false)
  let generation = 0
  async function refresh() {
    const current = ++generation
    error.value = ''
    loading.value = true
    try {
      const result = await getDashboard()
      if (current === generation) dashboard.value = result
    } catch (cause) {
      if (current === generation) error.value = cause.message
    } finally {
      if (current === generation) loading.value = false
    }
  }
  onShow(refresh)
  return { dashboard, error, loading, refresh }
}
