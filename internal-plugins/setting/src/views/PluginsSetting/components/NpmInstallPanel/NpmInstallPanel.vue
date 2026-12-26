<script setup lang="ts">
import { ZButton, ZInput, ZSettingGroup, ZSettingRow, ZSwitch } from '@ui'
import { nextTick, onMounted, ref } from 'vue'
import { DetailPanel } from '@/components'

const props = defineProps<{
  visible?: boolean
}>()

const emit = defineEmits<{
  (e: 'back'): void
  (e: 'install', data: { packageName: string; useChinaMirror: boolean }): void
}>()

const packageName = ref('')
const useChinaMirror = ref(false)
const isInstalling = ref(false)
const packageInput = ref<InstanceType<typeof ZInput>>()

function handleInstall(): void {
  const name = packageName.value.trim()
  if (!name || isInstalling.value) return

  isInstalling.value = true
  emit('install', {
    packageName: name,
    useChinaMirror: useChinaMirror.value
  })
}

// 重置表单
function resetForm(): void {
  packageName.value = ''
  useChinaMirror.value = false
  isInstalling.value = false
}

onMounted(() => {
  if (props.visible) {
    nextTick(() => {
      setTimeout(() => {
        packageInput.value?.focus()
      }, 200)
    })
  }
})

// 暴露方法供父组件使用
defineExpose({
  resetForm
})
</script>
<template>
  <DetailPanel title="从 npm 安装插件" @back="emit('back')">
    <div class="px-5 py-3.5">
      <div class="mx-auto flex max-w-[640px] flex-col gap-4">
        <ZSettingGroup>
          <ZSettingRow
            label="npm 包名"
            description="请输入 npm 包名，支持作用域包（@scope/name）"
            vertical
          >
            <ZInput
              id="npm-package-name"
              ref="packageInput"
              v-model="packageName"
              type="text"
              class="w-full"
              input-class="font-mono text-[12.5px]"
              placeholder="例如：@ztools/example-plugin 或 ztools-example"
              @keyup.enter="handleInstall"
            />
          </ZSettingRow>

          <ZSettingRow
            label="使用国内镜像"
            description="使用 registry.npmmirror.com，国内网络环境推荐开启"
          >
            <ZSwitch v-model="useChinaMirror" aria-label="使用国内镜像" />
          </ZSettingRow>
        </ZSettingGroup>

        <div class="flex items-center justify-end gap-2.5">
          <ZButton @click="emit('back')">取消</ZButton>
          <ZButton
            variant="solid"
            :loading="isInstalling"
            :disabled="!packageName.trim() || isInstalling"
            @click="handleInstall"
          >
            {{ isInstalling ? '安装中...' : '安装' }}
          </ZButton>
        </div>
      </div>
    </div>
  </DetailPanel>
</template>
