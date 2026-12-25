<script setup lang="ts">
import { ZButton, ZPageShell, ZTabs, type ZTabItem } from '@ui'
import { ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AiModelsSetting from '@/views/AiModelsSetting/AiModelsSetting.vue'
import TranslationProviders from './components/TranslationProviders.vue'
import OcrProviders from './components/OcrProviders.vue'

type Tab = 'ai' | 'translation' | 'ocr'

const route = useRoute()

/**
 * 将路由查询参数解析为合法的提供商分类页签。
 *
 * @param tab 路由 query.tab 参数值。
 * @returns 规范化后的页签键值。
 */
function resolveTab(tab: unknown): Tab {
  // 仅接受已知的三种提供商分类，其余值默认回到 AI 页签。
  return tab === 'translation' || tab === 'ocr' || tab === 'ai' ? tab : 'ai'
}

// 支持通过 query.tab 深链直达某个 tab（如通用设置页的「前往翻译」）
const activeTab = ref<Tab>(resolveTab(route.query.tab))
const aiModelsRef = ref<InstanceType<typeof AiModelsSetting> | null>(null)
const overlayHost = ref<HTMLElement | null>(null)
const aiEditorVisible = ref(false)

const tabItems: ZTabItem[] = [
  { value: 'ai', label: 'AI' },
  { value: 'translation', label: '翻译' },
  { value: 'ocr', label: 'OCR' }
]

watch(
  () => route.query.tab,
  (tab) => {
    // 路由深链更新时同步切换当前页签。
    if (typeof tab === 'string') {
      activeTab.value = resolveTab(tab)
    }
  }
)

/**
 * 切换当前激活的能力提供商分类标签。
 *
 * @param value 目标标签键值。
 * @returns 无返回值。
 */
function handleTabChange(value: string): void {
  // 校验通过后再更新激活页签，避免非法值落入状态。
  if (value === 'ai' || value === 'translation' || value === 'ocr') {
    activeTab.value = value
  }
}

/**
 * 同步 AI 供应商编辑面板显隐，控制外层列表页的滑出过渡。
 *
 * @param visible 编辑面板是否处于打开状态。
 * @returns 无返回值。
 */
function handleAiEditorVisibleChange(visible: boolean): void {
  // 交由外层壳统一管理主视图隐藏，防止编辑面板下出现双层滚动。
  aiEditorVisible.value = visible
}
</script>

<template>
  <div class="relative h-full overflow-hidden bg-[var(--bg-color)]">
    <Transition name="list-slide">
      <ZPageShell
        v-show="!aiEditorVisible"
        title="提供商"
        description="管理 AI 模型、OCR 与翻译服务提供商"
        class="absolute inset-0"
      >
        <template #actions>
          <ZButton
            v-if="activeTab === 'ai'"
            variant="solid"
            size="sm"
            @click="aiModelsRef?.showAddEditor()"
          >
            添加供应商
          </ZButton>
        </template>

        <template #toolbar>
          <ZTabs :model-value="activeTab" :items="tabItems" @update:model-value="handleTabChange" />
          <div
            v-if="activeTab === 'ai' && aiModelsRef"
            class="flex items-baseline gap-1.5 text-[12px] text-[var(--z-fg-secondary)]"
          >
            <strong class="font-mono text-[13.5px] font-semibold tabular-nums text-[var(--z-fg)]">
              {{ aiModelsRef.providerCount }}
            </strong>
            <span>个供应商</span>
            <span class="mx-1 h-3 w-px bg-[var(--z-divider)]" />
            <strong class="font-mono text-[13.5px] font-semibold tabular-nums text-[var(--z-fg)]">
              {{ aiModelsRef.modelCount }}
            </strong>
            <span>个模型</span>
          </div>
        </template>

        <!-- 内容区：直接渲染在单一 ZPageShell 内，无嵌套滚动容器 -->
        <AiModelsSetting
          v-show="activeTab === 'ai'"
          ref="aiModelsRef"
          :overlay-target="overlayHost"
          @editor-visible-change="handleAiEditorVisibleChange"
        />
        <TranslationProviders v-if="activeTab === 'translation'" />
        <OcrProviders v-if="activeTab === 'ocr'" />
      </ZPageShell>
    </Transition>

    <!-- 详情编辑面板挂载层：位于滚动容器之外，避免被 overflow 裁切 -->
    <div
      ref="overlayHost"
      class="pointer-events-none absolute inset-0 z-10 [&>*]:pointer-events-auto"
    />
  </div>
</template>

<style scoped>
.list-slide-enter-active,
.list-slide-leave-active {
  transition:
    transform 0.2s ease,
    opacity 0.15s ease;
}

.list-slide-enter-from,
.list-slide-leave-to {
  transform: translateX(-100%);
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .list-slide-enter-active,
  .list-slide-leave-active {
    transition: none;
  }
}
</style>
