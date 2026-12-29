<script setup lang="ts">
import { ZAppIcon, ZBadge, ZCard, ZTooltip } from '@ui'

interface Command {
  name: string
  icon?: string
  path?: string
  subType?: string
  category?: string
  settingUri?: string
  needsIconFilter?: boolean
}

defineOptions({ inheritAttrs: false })

defineProps<{
  command: Command
}>()
</script>
<template>
  <ZTooltip :content="command.path || ''">
    <ZCard
      padding="none"
      class="command-card flex cursor-default items-center px-4 py-3"
      :data-command-path="command.path || undefined"
      v-bind="$attrs"
    >
      <div class="command-icon">
        <span v-if="command.icon?.trim() && command.icon.length <= 2" class="icon-emoji">
          {{ command.icon }}
        </span>
        <!-- 特殊图标使用渐变背景 -->
        <div
          v-else-if="command.icon?.trim() && command.needsIconFilter"
          class="command-mask-icon"
          :style="{ '--icon-url': `url(${command.icon})` }"
        ></div>
        <!-- 普通图标与通用首字占位 -->
        <ZAppIcon
          v-else
          :src="command.icon"
          :name="command.name"
          :size="36"
          loading="lazy"
          decoding="async"
        />
      </div>
      <div class="command-details">
        <div class="command-title">{{ command.name }}</div>
        <div class="command-meta">
          <slot name="meta">
            <template v-if="command.subType === 'app'">
              <span class="meta-path">{{ command.path }}</span>
            </template>
            <template v-else-if="command.subType === 'system-setting'">
              <ZBadge v-if="command.category" size="xs" tone="neutral" class="meta-tag shrink-0">
                {{ command.category }}
              </ZBadge>
              <span class="meta-path">{{ command.settingUri || command.path }}</span>
            </template>
            <template v-else-if="command.subType === 'local-shortcut'">
              <span class="meta-path">{{ command.path }}</span>
            </template>
          </slot>
        </div>
      </div>
      <slot name="group" />
      <div v-if="$slots.action" class="command-actions">
        <slot name="action"></slot>
      </div>
    </ZCard>
  </ZTooltip>
</template>

<style scoped>
.command-icon {
  width: 36px;
  height: 36px;
  margin-right: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.command-icon .command-mask-icon {
  width: 100%;
  height: 100%;
  object-fit: contain;
  border-radius: 6px;
}

.icon-emoji {
  font-size: 24px;
  line-height: 1;
}

.command-details {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.command-title {
  font-size: 14px;
  font-weight: 500;
  color: var(--z-fg);
  line-height: 1.4;
}

.command-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--z-fg-secondary);
  line-height: 1.4;
}

.meta-path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.command-actions {
  flex-shrink: 0;
  margin-left: 8px;
  opacity: 0;
  transition: opacity 0.15s;
}

.command-card:hover .command-actions,
.command-card:focus-within .command-actions,
.command-card:has([data-state='open']) .command-actions {
  opacity: 1;
}
</style>

<style>
/* 特殊蒙版渐变图标（非 scoped 避免 Vue 截断暗色祖先选择器） */
.command-mask-icon {
  -webkit-mask-image: var(--icon-url);
  mask-image: var(--icon-url);
  -webkit-mask-size: contain;
  mask-size: contain;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
  background: linear-gradient(
    135deg,
    var(--z-accent) 0%,
    color-mix(in srgb, var(--z-accent) 10%, white) 100%
  );
  opacity: 0.88;
}

@media (prefers-color-scheme: dark) {
  :where(:root:not(.light)) .command-mask-icon {
    background: linear-gradient(
      135deg,
      var(--z-accent) 0%,
      color-mix(in srgb, var(--z-accent) 15%, white) 100%
    );
    opacity: 0.92;
  }
}

.dark .command-mask-icon {
  background: linear-gradient(
    135deg,
    var(--z-accent) 0%,
    color-mix(in srgb, var(--z-accent) 15%, white) 100%
  );
  opacity: 0.92;
}
</style>
