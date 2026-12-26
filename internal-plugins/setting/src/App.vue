<script setup lang="ts">
import { ZTooltipProvider } from '@ui'
import { SettingHone, Toast, useToast } from '@/components'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
const { confirmState, handleConfirm, handleCancel } = useToast()
</script>

<template>
  <ZTooltipProvider>
    <div id="app">
      <SettingHone />
    </div>
    <!-- 全局 Toast 容器（基于 Reka UI Toast 原语） -->
    <Toast />
    <!-- 全局确认对话框 -->
    <ConfirmDialog
      v-model:visible="confirmState.visible"
      v-model:extra-values="confirmState.extraValues"
      :title="confirmState.title"
      :message="confirmState.message"
      :type="confirmState.type"
      :confirm-text="confirmState.confirmText"
      :cancel-text="confirmState.cancelText"
      :extra="confirmState.extra"
      @confirm="handleConfirm"
      @cancel="handleCancel"
    />
  </ZTooltipProvider>
</template>

<style scoped></style>
