<script setup lang="ts">
import { ZButton, ZIcon } from '@ui'
defineEmits<{
  (e: 'click'): void
}>()
</script>
<template>
  <ZButton variant="ghost" size="xs" class="refresh-btn" @click="$emit('click')">
    <ZIcon name="refresh" :size="13" />
    <span>换一批</span>
  </ZButton>
</template>

<style scoped>
.refresh-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 6px;
  color: var(--z-fg-secondary);
  font-size: 12px;
  font-weight: 500;
  transition:
    color 150ms ease,
    background-color 150ms ease;
}

.refresh-btn:hover {
  color: var(--z-fg);
  background: var(--z-control-hover);
}

.refresh-btn svg {
  transition: transform 280ms cubic-bezier(0.22, 1, 0.36, 1);
}

.refresh-btn:active svg {
  transform: rotate(-180deg);
}

@media (prefers-reduced-motion: reduce) {
  .refresh-btn,
  .refresh-btn svg {
    transition: none;
  }

  .refresh-btn:active svg {
    transform: none;
  }
}
</style>
