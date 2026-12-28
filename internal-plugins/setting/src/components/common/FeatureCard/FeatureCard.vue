<script setup lang="ts">
import { ZAppIcon, ZCard } from '@ui'

interface Feature {
  name?: string
  code?: string
  explain?: string
  icon?: string
}

defineProps<{
  feature: Feature
}>()
</script>
<template>
  <ZCard padding="none" class="feature-card flex cursor-default flex-col gap-2 px-4 py-3">
    <div class="feature-header">
      <div class="feature-icon">
        <span v-if="feature.icon?.trim() && feature.icon.length <= 2" class="icon-emoji">{{
          feature.icon
        }}</span>
        <ZAppIcon
          v-else
          :src="feature.icon"
          :name="feature.explain || feature.name"
          :size="24"
          loading="lazy"
          decoding="async"
        />
      </div>
      <div class="feature-title">
        {{ feature.explain || feature.name }}
      </div>
    </div>
    <div class="feature-commands">
      <slot></slot>
    </div>
  </ZCard>
</template>

<style scoped>
.feature-header {
  display: flex;
  align-items: center;
  gap: 10px;
}

.feature-icon {
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  overflow: hidden;
}

.feature-icon .icon-emoji {
  font-size: 16px;
  line-height: 1;
}

.feature-title {
  flex: 1;
  font-size: 13px;
  font-weight: 500;
  color: var(--z-fg);
  line-height: 1.4;
}

.feature-commands {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
