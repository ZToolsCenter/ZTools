<script setup lang="ts">
import type { SupportedPlatform } from './platforms'

withDefaults(
  defineProps<{
    /** 目标操作系统标识 */
    platform: SupportedPlatform
    /** 图标宽高（像素） */
    size?: number
  }>(),
  {
    size: 13
  }
)
</script>

<template>
  <!-- Windows 四格徽标 -->
  <svg
    v-if="platform === 'win32'"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    class="inline-block shrink-0"
    aria-hidden="true"
  >
    <rect x="3.5" y="3.5" width="7.75" height="7.75" rx="1.1" />
    <rect x="12.75" y="3.5" width="7.75" height="7.75" rx="1.1" />
    <rect x="3.5" y="12.75" width="7.75" height="7.75" rx="1.1" />
    <rect x="12.75" y="12.75" width="7.75" height="7.75" rx="1.1" />
  </svg>

  <!-- macOS 苹果轮廓 -->
  <svg
    v-else-if="platform === 'darwin'"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    class="inline-block shrink-0"
    aria-hidden="true"
  >
    <path
      d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M13 3.5c.73-.83 1.94-1.46 2.94-1.5.13 1.17-.34 2.35-1.04 3.19-.69.85-1.83 1.51-2.95 1.42-.15-1.15.41-2.35 1.05-3.11z"
    />
  </svg>

  <!-- Linux Tux 企鹅轮廓 -->
  <svg
    v-else-if="platform === 'linux'"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    class="inline-block shrink-0"
    aria-hidden="true"
  >
    <path
      fill-rule="evenodd"
      clip-rule="evenodd"
      d="M12 2.25c-2.65 0-4.4 1.95-4.4 4.65 0 1.25.25 2.2-.2 3.15-.55 1.15-2.1 2.75-2.65 4.45-.3.9.25 1.75 1.05 1.65.55-.07 1-.45 1.45-.95.25 1.45.85 2.85 1.75 3.85-.85.3-1.85.55-2.3 1.05-.4.45-.25 1.15.35 1.4.85.35 2.65.3 3.85-.15.45-.17.75-.5 1.1-.5s.65.33 1.1.5c1.2.45 3 .5 3.85.15.6-.25.75-.95.35-1.4-.45-.5-1.45-.75-2.3-1.05.9-1 1.5-2.4 1.75-3.85.45.5.9.88 1.45.95.8.1 1.35-.75 1.05-1.65-.55-1.7-2.1-3.3-2.65-4.45-.45-.95-.2-1.9-.2-3.15 0-2.7-1.75-4.65-4.4-4.65Zm-1.45 3.8a.85.85 0 1 1 0 1.7.85.85 0 0 1 0-1.7Zm2.9 0a.85.85 0 1 1 0 1.7.85.85 0 0 1 0-1.7ZM12 8.2c.95 0 1.65.45 1.65.95 0 .4-.75.9-1.65.9s-1.65-.5-1.65-.9c0-.5.7-.95 1.65-.95Zm0 2.75c2.2 0 3.7 2.05 3.7 4.45 0 2.05-1.45 3.55-3.7 3.55s-3.7-1.5-3.7-3.55c0-2.4 1.5-4.45 3.7-4.45Z"
    />
  </svg>
</template>
