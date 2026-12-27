<template>
  <span
    class="update-icon relative inline-flex size-[18px] shrink-0 items-center justify-center rounded-full"
    aria-hidden="true"
  >
    <span class="update-icon-ring pointer-events-none absolute inset-0 rounded-full"></span>
    <svg
      class="update-icon-svg relative size-full"
      viewBox="0 0 20 20"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <circle cx="10" cy="10" r="9" class="fill-[var(--z-accent-solid)]" />
      <!-- 向上升级箭头主体 -->
      <path
        class="update-icon-arrow stroke-[var(--z-accent-solid-fg)]"
        d="M10 13.5V6.75M10 6.75L7 9.75M10 6.75L13 9.75"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </span>
</template>

<style scoped>
.update-icon-ring {
  background: color-mix(in srgb, var(--z-accent) 34%, transparent);
  animation: update-ring-pulse 2.8s cubic-bezier(0.22, 1, 0.36, 1) infinite;
}

.update-icon-arrow {
  transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes update-ring-pulse {
  0% {
    opacity: 0.45;
    transform: scale(0.95);
  }
  70% {
    opacity: 0;
    transform: scale(1.32);
  }
  100% {
    opacity: 0;
    transform: scale(1.32);
  }
}

@media (prefers-reduced-motion: reduce) {
  .update-icon-ring {
    animation: none;
    opacity: 0;
  }

  .update-icon-arrow {
    transition: none;
  }
}
</style>
