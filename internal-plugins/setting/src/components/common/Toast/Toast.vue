<template>
  <ZToaster :toasts="toastItems" :duration="duration" @dismiss="dismissToast" />
</template>

<script setup lang="ts">
import { ZToaster } from '@ui'
import { dismissToast, toastItems } from './Toast'

withDefaults(
  defineProps<{
    /** 默认自动关闭时长（毫秒）。 */
    duration?: number
  }>(),
  {
    duration: 3000
  }
)
</script>
