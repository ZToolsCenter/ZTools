<script setup lang="ts">
import { ZButton, ZIcon } from '@ui'
defineEmits<{
  (e: 'click'): void
}>()
</script>
<template>
  <ZButton
    variant="ghost"
    size="xs"
    class="refresh-btn h-[26px] gap-1.5 px-2 text-[12px]"
    @click="$emit('click')"
  >
    <ZIcon name="refresh" :size="13" />
    <span>换一批</span>
  </ZButton>
</template>

<style scoped>
.refresh-btn :deep(svg) {
  transition: transform 280ms cubic-bezier(0.22, 1, 0.36, 1);
}

.refresh-btn:active :deep(svg) {
  transform: rotate(-180deg);
}

@media (prefers-reduced-motion: reduce) {
  .refresh-btn :deep(svg) {
    transition: none;
  }

  .refresh-btn:active :deep(svg) {
    transform: none;
  }
}
</style>
