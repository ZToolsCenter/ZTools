<script setup lang="ts">
import { computed, useId, type Component, type HTMLAttributes } from 'vue'
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUpToLine,
  Bell,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock,
  Cloud,
  Copy,
  Cpu,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FileText,
  Folder,
  GripVertical,
  Image,
  Info,
  Keyboard,
  Layers,
  List,
  MessageSquare,
  Monitor,
  MoreHorizontal,
  MoreVertical,
  Package,
  Pause,
  Pin,
  PinOff,
  Play,
  Plus,
  Power,
  Puzzle,
  RefreshCw,
  Regex,
  RotateCcw,
  ScanSearch,
  Search,
  Settings,
  Shield,
  ShieldBan,
  SlidersHorizontal,
  Square,
  Store,
  Tag,
  Terminal,
  Trash2,
  Upload,
  AppWindow,
  X
} from 'lucide-vue-next'
import { cn } from '../utils/cn'

export type ZBrandIconName = 'github' | 'linuxdo' | 'mcp' | 'plugin-upgrade'

const LUCIDE_ICON_MAP: Record<string, Component> = {
  'alert-circle': AlertCircle,
  'alert-triangle': AlertTriangle,
  alias: Tag,
  'arrow-down': ArrowDown,
  'arrow-up': ArrowUpToLine,
  back: ArrowLeft,
  ban: ShieldBan,
  bell: Bell,
  brain: Brain,
  check: Check,
  'check-circle': CheckCircle2,
  'chevron-down': ChevronDown,
  'chevron-right': ChevronRight,
  clock: Clock,
  close: X,
  cloud: Cloud,
  command: Terminal,
  copy: Copy,
  cpu: Cpu,
  database: Database,
  download: Download,
  'external-link': ExternalLink,
  'eye-off': EyeOff,
  eye: Eye,
  file: File,
  folder: Folder,
  'grip-vertical': GripVertical,
  'help-circle': CircleHelp,
  image: Image,
  info: Info,
  keyboard: Keyboard,
  layers: Layers,
  list: List,
  message: MessageSquare,
  monitor: Monitor,
  more: MoreHorizontal,
  'more-vertical': MoreVertical,
  package: Package,
  pause: Pause,
  pin: Pin,
  'pin-off': PinOff,
  play: Play,
  plus: Plus,
  power: Power,
  plugin: Puzzle,
  refresh: RefreshCw,
  regex: Regex,
  reset: RotateCcw,
  'scan-scope': ScanSearch,
  search: Search,
  settings: Settings,
  shield: Shield,
  sliders: SlidersHorizontal,
  stop: Square,
  store: Store,
  terminal: Terminal,
  text: FileText,
  trash: Trash2,
  upload: Upload,
  window: AppWindow
}

const props = withDefaults(
  defineProps<{
    /** 图标名称（支持纯名称或历史 i-z-* 前缀）。 */
    name: string
    size?: number | string
    strokeWidth?: number
    class?: HTMLAttributes['class']
  }>(),
  {
    size: 16,
    strokeWidth: 1.75
  }
)

const normalizedName = computed(() => props.name.replace(/^i-z-/, ''))
const lucideComponent = computed<Component | null>(
  () => LUCIDE_ICON_MAP[normalizedName.value] ?? null
)
const linuxdoClipId = useId()
</script>

<template>
  <!-- Lucide 现代细线条图标 -->
  <component
    :is="lucideComponent"
    v-if="lucideComponent"
    :size="size"
    :stroke-width="strokeWidth"
    :class="cn('inline-block shrink-0', props.class)"
    aria-hidden="true"
  />

  <!-- GitHub 品牌标识 -->
  <svg
    v-else-if="normalizedName === 'github'"
    :width="size"
    :height="size"
    viewBox="0 0 496 512"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    :class="cn('inline-block shrink-0', props.class)"
    aria-hidden="true"
  >
    <path
      d="M165.9 397.4c0 2-2.3 3.6-5.2 3.6-3.3.3-5.6-1.3-5.6-3.6 0-2 2.3-3.6 5.2-3.6 3-.3 5.6 1.3 5.6 3.6zm-31.1-4.5c-.7 2 1.3 4.3 4.3 4.9 2.6 1 5.6 0 6.2-2s-1.3-4.3-4.3-5.2c-2.6-.7-5.5.3-6.2 2.3zm44.2-1.7c-2.9.7-4.9 2.6-4.6 4.9.3 2 2.9 3.3 5.9 2.6 2.9-.7 4.9-2.6 4.6-4.6-.3-1.9-3-3.2-5.9-2.9zM244.8 8C106.1 8 0 113.3 0 252c0 110.9 69.8 205.8 169.5 239.2 12.8 2.3 17.3-5.6 17.3-12.1 0-6.2-.3-40.4-.3-61.4 0 0-70 15-84.7-29.8 0 0-11.4-29.1-27.8-36.6 0 0-22.9-15.7 1.6-15.4 0 0 24.9 2 38.6 25.8 21.9 38.6 58.6 27.5 72.9 20.9 2.3-16 8.8-27.1 16-33.7-55.9-6.2-112.3-14.3-112.3-110.5 0-27.5 7.6-41.3 23.6-58.9-2.6-6.5-11.1-33.3 2.6-67.9 20.9-6.5 69 27 69 27 20-5.6 41.5-8.5 62.8-8.5s42.8 2.9 62.8 8.5c0 0 48.1-33.6 69-27 13.7 34.7 5.2 61.4 2.6 67.9 16 17.7 25.8 31.5 25.8 58.9 0 96.5-58.9 104.2-114.8 110.5 9.2 7.9 17 22.9 17 46.4 0 33.7-.3 75.4-.3 83.6 0 6.5 4.6 14.4 17.3 12.1C428.2 457.8 496 362.9 496 252 496 113.3 383.5 8 244.8 8zM97.2 352.9c-1.3 1-1 3.3.7 5.2 1.6 1.6 3.9 2.3 5.2 1 1.3-1 1-3.3-.7-5.2-1.6-1.6-3.9-2.3-5.2-1zm-10.8-8.1c-.7 1.3.3 2.9 2.3 3.9 1.6 1 3.6.7 4.3-.7.7-1.3-.3-2.9-2.3-3.9-2-.6-3.6-.3-4.3.7zm32.4 35.6c-1.6 1.3-1 4.3 1.3 6.2 2.3 2.3 5.2 2.6 6.5 1 1.3-1.3.7-4.3-1.3-6.2-2.2-2.3-5.2-2.6-6.5-1zm-11.4-14.7c-1.6 1-1.6 3.6 0 5.9 1.6 2.3 4.3 3.3 5.6 2.3 1.6-1.3 1.6-3.9 0-6.2-1.4-2.3-4-3.3-5.6-2z"
    />
  </svg>

  <!-- LinuxDO 社区标识 -->
  <svg
    v-else-if="normalizedName === 'linuxdo'"
    :width="size"
    :height="size"
    viewBox="0 0 120 120"
    xmlns="http://www.w3.org/2000/svg"
    :class="cn('inline-block shrink-0', props.class)"
    aria-hidden="true"
  >
    <clipPath :id="linuxdoClipId">
      <circle cx="60" cy="60" r="47" />
    </clipPath>
    <circle fill="#f0f0f0" cx="60" cy="60" r="50" />
    <rect
      fill="#1c1c1e"
      :clip-path="`url(#${linuxdoClipId})`"
      x="10"
      y="10"
      width="100"
      height="30"
    />
    <rect
      fill="#f0f0f0"
      :clip-path="`url(#${linuxdoClipId})`"
      x="10"
      y="40"
      width="100"
      height="40"
    />
    <rect
      fill="#ffb003"
      :clip-path="`url(#${linuxdoClipId})`"
      x="10"
      y="80"
      width="100"
      height="30"
    />
  </svg>

  <!-- MCP 拓扑节点图标 -->
  <svg
    v-else-if="normalizedName === 'mcp'"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    :class="cn('inline-block shrink-0', props.class)"
    aria-hidden="true"
  >
    <rect x="3.5" y="4.5" width="6" height="6" rx="1.5" stroke="currentColor" stroke-width="1.8" />
    <rect x="14.5" y="4.5" width="6" height="6" rx="1.5" stroke="currentColor" stroke-width="1.8" />
    <rect x="9" y="14" width="6" height="6" rx="1.5" stroke="currentColor" stroke-width="1.8" />
    <path d="M9.5 7.5H14.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
    <path
      d="M6.5 10.5V12C6.5 13.1046 7.39543 14 8.5 14H10"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
    />
    <path
      d="M17.5 10.5V12C17.5 13.1046 16.6046 14 15.5 14H14"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
    />
  </svg>

  <!-- 插件升级标识 -->
  <svg
    v-else-if="normalizedName === 'plugin-upgrade'"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    :class="cn('inline-block shrink-0', props.class)"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="9.5" stroke="currentColor" stroke-width="1.8" />
    <path
      d="M12 16V8.5M12 8.5L8.75 11.75M12 8.5L15.25 11.75"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</template>
