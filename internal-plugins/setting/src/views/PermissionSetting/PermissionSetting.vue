<script setup lang="ts">
import {
  ZAdaptiveIcon,
  ZBadge,
  ZButton,
  ZCard,
  ZCheckbox,
  ZCollapsible,
  ZEmpty,
  ZIcon,
  ZIconBox,
  ZInput,
  ZMultiSelect,
  ZPageShell,
  ZSwitch,
  ZTabs,
  ZTooltip,
  type ZMultiSelectOption,
  type ZMultiSelectValue,
  type ZTabItem
} from '@ui'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useToast, BaseDialog } from '@/components'

const { success, error, confirm } = useToast()

/** 待审申请条目（含界面勾选状态） */
interface PendingRequestView {
  pluginName: string
  apis: string[]
  reason?: string
  requestedAt: number
  selected: string[]
}

/** 已授权插件条目（合并按通道授权与手动完全授权两类来源） */
interface AuthorizedPluginView {
  pluginName: string
  apis: string[]
  /** 完全授权（全部高级 API）插件 */
  fullAccess: boolean
  /** 授权被整体停用（挂起，配置保留） */
  disabled: boolean
  /** 已安装插件元信息中的图标地址 */
  logo?: string
}

/** 当前激活的列表页签 */
const activeTab = ref<'pending' | 'granted'>('pending')
/** 按申请时间倒序的待审申请列表 */
const pendingRequests = ref<PendingRequestView[]>([])
/** 「插件名 -> 已授权通道列表」映射 */
const permissionsMap = ref<Record<string, string[]>>({})
/** 手动录入的完全授权插件名单（展示为「完全授权」并可逐通道调整） */
const fullAccessPluginNames = ref<string[]>([])
/** 硬编码可信插件名单（内置 + 开发者工具），始终完全授权且不在此页展示 */
const trustedPluginNames = ref<string[]>([])
/** 被整体停用授权的插件名单 */
const disabledPluginNames = ref<string[]>([])
/** 主进程登记的全部可用 internal 通道 */
const availableChannels = ref<string[]>([])
/** 已安装插件元信息（name -> title/logo），用于列表展示图标 */
const pluginMetaMap = ref<Record<string, { title?: string; logo?: string }>>({})
/** 各授权卡片独立的「追加通道」选择值 */
const addApiSelections = ref<Record<string, ZMultiSelectValue[]>>({})
/** 当前展开细节的已授权插件名（同 MCP 列表，一次只展开一个） */
const expandedPluginName = ref('')
/** 正在切换授权启停状态的插件名 */
const togglingPluginName = ref('')
/** 数据加载中标记 */
const loading = ref(false)

/** 手动授权弹窗显隐 */
const showManualDialog = ref(false)
/** 手动授权：插件名 */
const manualPluginName = ref('')
/** 手动授权：选中的通道 */
const manualSelectedApis = ref<ZMultiSelectValue[]>([])
/** 手动授权：是否授予全部高级 API（完全授权） */
const manualFullAccess = ref(false)

/** 手动授权时可选的通道（全部已注册通道） */
const manualApiOptions = computed<ZMultiSelectOption[]>(() =>
  availableChannels.value.map((channel) => ({ label: channel, value: channel }))
)

/** 顶部页签配置（复用 Reka UI ZTabs，保留 data-testid 与待审危险色计数） */
const tabItems = computed<ZTabItem[]>(() => [
  {
    value: 'pending',
    label: '待处理',
    badge: pendingRequests.value.length,
    badgeTone: pendingRequests.value.length > 0 ? 'danger' : 'default',
    testId: 'permission-tab-pending'
  },
  {
    value: 'granted',
    label: '已授权',
    badge: authorizedPlugins.value.length,
    testId: 'permission-tab-granted'
  }
])

/**
 * 响应顶部页签切换并同步当前展示面板。
 *
 * @param value ZTabs 选中的页签键值。
 * @returns 无返回值。
 */
function handleTabChange(value: string): void {
  // 仅接受合法页签键，防止未知值破坏面板切换。
  activeTab.value = value === 'granted' ? 'granted' : 'pending'
}

/** 已授权插件合并视图：按通道授权 + 手动完全授权，未停用的排在前面 */
const authorizedPlugins = computed<AuthorizedPluginView[]>(() => {
  const merged = new Map<string, AuthorizedPluginView>()

  // 按通道授权条目先入表，保留 apis 明细。
  for (const [pluginName, apis] of Object.entries(permissionsMap.value)) {
    if (isTrustedPlugin(pluginName)) continue
    merged.set(pluginName, {
      pluginName,
      apis: apis ?? [],
      fullAccess: false,
      disabled: disabledPluginNames.value.includes(pluginName),
      logo: pluginMetaMap.value[pluginName]?.logo
    })
  }

  // 手动完全授权条目补充进表：apis 展示为全部已注册通道，与按通道插件一样可增删。
  for (const pluginName of fullAccessPluginNames.value) {
    if (isTrustedPlugin(pluginName)) continue
    const existing = merged.get(pluginName)
    if (existing) {
      existing.fullAccess = true
      existing.apis = [...availableChannels.value]
      continue
    }
    merged.set(pluginName, {
      pluginName,
      apis: [...availableChannels.value],
      fullAccess: true,
      disabled: disabledPluginNames.value.includes(pluginName),
      logo: pluginMetaMap.value[pluginName]?.logo
    })
  }

  // 未停用的插件排在前面，同组内按插件名排序。
  return [...merged.values()].sort((a, b) => {
    if (a.disabled !== b.disabled) return a.disabled ? 1 : -1
    return a.pluginName.localeCompare(b.pluginName)
  })
})

/**
 * 判断插件是否属于硬编码可信名单（含 __dev 运行名变体）。
 * 可信插件始终完全授权，不参与本页授权管理。
 * @param pluginName 插件名
 * @returns 是否为可信插件
 */
function isTrustedPlugin(pluginName: string): boolean {
  const names = trustedPluginNames.value
  return names.includes(pluginName) || names.includes(pluginName.replace(/__dev$/, ''))
}

/** 是否已根据首屏数据决定默认页签（仅执行一次） */
let initialTabResolved = false

/**
 * 取插件名用于头像展示的首字符。
 * @param pluginName 插件名
 * @returns 首字符（统一大写）
 */
function avatarChar(pluginName: string): string {
  return pluginName.charAt(0).toUpperCase() || '?'
}

/**
 * 已授权插件卡片追加通道时可选的通道（排除已授权项；完全授权插件已持有全部通道）。
 * @param pluginName 插件名
 * @returns 可选项列表
 */
function availableOptionsFor(pluginName: string): ZMultiSelectOption[] {
  if (fullAccessPluginNames.value.includes(pluginName)) return []
  const granted = permissionsMap.value[pluginName] ?? []
  return availableChannels.value
    .filter((channel) => !granted.includes(channel))
    .map((channel) => ({ label: channel, value: channel }))
}

/**
 * 拼接已授权插件的副标题文案。
 * @param grant 已授权插件条目
 * @returns 副标题文本
 */
function grantMetaText(grant: AuthorizedPluginView): string {
  const scope = grant.fullAccess
    ? `全部 ${grant.apis.length} 个 API`
    : `${grant.apis.length} 个 API`
  return grant.disabled ? `已停用 · ${scope}` : scope
}

/**
 * 从主进程加载待审申请、授权名单、完全授权 / 停用名单与插件元信息。
 * @returns 加载完成后结束的 Promise
 */
async function loadPermissions(): Promise<void> {
  try {
    loading.value = true
    const result = await window.ztools.internal.getInternalApiGrants()
    pendingRequests.value = Object.entries(result.requests ?? {})
      .map(([pluginName, entry]) => ({
        pluginName,
        apis: entry.apis ?? [],
        reason: entry.reason,
        requestedAt: entry.requestedAt ?? 0,
        // 默认勾选全部申请项，允许用户按需取消以做部分批准
        selected: [...(entry.apis ?? [])]
      }))
      .sort((a, b) => b.requestedAt - a.requestedAt)
    permissionsMap.value = result.permissions ?? {}
    availableChannels.value = result.channels ?? []
    fullAccessPluginNames.value = result.fullAccessPluginNames ?? []
    trustedPluginNames.value = result.trustedPluginNames ?? []
    disabledPluginNames.value = result.disabledPluginNames ?? []

    // 首次加载后决定默认页签：有待审申请停留在「待处理」，否则落在「已授权」。
    if (!initialTabResolved) {
      initialTabResolved = true
      if (pendingRequests.value.length === 0) activeTab.value = 'granted'
    }

    // 拉取已安装插件元信息，为授权列表补充图标与标题。
    await loadPluginMeta()
  } catch (err: any) {
    console.error('加载高级 API 权限数据失败:', err)
    error(`加载权限数据失败: ${err?.message || '未知错误'}`)
  } finally {
    loading.value = false
  }
}

/**
 * 加载已安装插件元信息并按插件名（含 __dev 变体）建立索引。
 * @returns 加载完成后结束的 Promise
 */
async function loadPluginMeta(): Promise<void> {
  try {
    const plugins = await window.ztools.internal.getPlugins()
    const meta: Record<string, { title?: string; logo?: string }> = {}
    for (const plugin of plugins ?? []) {
      if (!plugin?.name) continue
      // 开发插件运行名带 __dev 后缀，授权键既可能是原名也可能是运行名，两者都登记。
      meta[plugin.name] = { title: plugin.title, logo: plugin.logo }
      meta[plugin.name.replace(/__dev$/, '')] ??= { title: plugin.title, logo: plugin.logo }
    }
    pluginMetaMap.value = meta
  } catch (err: unknown) {
    // 元信息仅用于展示，失败时回退到首字符头像，不影响权限功能。
    console.warn('加载插件元信息失败:', err)
  }
}

/**
 * 切换待审权限申请中单个 API 通道的勾选状态。
 *
 * @param request 待处理的权限申请条目。
 * @param api 通道名称。
 * @param checked 是否勾选该通道。
 * @returns 无返回值。
 */
function togglePendingApi(request: PendingRequestView, api: string, checked: boolean): void {
  // 按最新勾选态更新已选列表，确保部分批准逻辑准确生效。
  if (checked) {
    if (!request.selected.includes(api)) request.selected = [...request.selected, api]
  } else {
    request.selected = request.selected.filter((item) => item !== api)
  }
}

/**
 * 审批当前申请中勾选的通道；弹风险确认后写入授权并移除申请。
 * @param request 待处理的申请条目
 * @returns 审批流程结束后结束的 Promise
 */
async function handleApproveRequest(request: PendingRequestView): Promise<void> {
  const selectedApis = [...request.selected]
  if (selectedApis.length === 0) {
    error('请至少勾选一个要授权的 API')
    return
  }

  const confirmed = await confirm({
    title: '授权高级 API 风险提示',
    message: `即将允许插件 "${request.pluginName}" 调用以下 ${selectedApis.length} 个高级 API：\n${selectedApis.join('\n')}\n\n高级 API 可读写 ZTools 设置、管理插件或执行其他高权限操作，请仅授权你信任的插件。授权后立即生效，可随时在本页移除。`,
    type: 'danger',
    confirmText: '已知风险，批准',
    cancelText: '取消'
  })
  if (!confirmed) return

  const result = await window.ztools.internal.resolveInternalApiRequest(
    request.pluginName,
    selectedApis
  )
  if (result?.success) {
    success(`已批准 ${request.pluginName} 的授权申请`)
    await loadPermissions()
  } else {
    error(`审批失败: ${result?.error || '未知错误'}`)
  }
}

/**
 * 驳回申请：仅移除待审条目，不改动既有授权。
 * @param request 待驳回的申请条目
 * @returns 驳回流程结束后结束的 Promise
 */
async function handleRejectRequest(request: PendingRequestView): Promise<void> {
  const result = await window.ztools.internal.resolveInternalApiRequest(request.pluginName, null)
  if (result?.success) {
    success(`已拒绝 ${request.pluginName} 的申请`)
    await loadPermissions()
  } else {
    error(`拒绝失败: ${result?.error || '未知错误'}`)
  }
}

/**
 * 切换插件整体授权启停：停用仅挂起配置，重新开启后原授权恢复。
 * @param grant 已授权插件条目
 * @param enabled 开关更新后的授权状态。
 * @returns 切换流程结束后结束的 Promise
 */
async function handleToggleGrantAuthorization(
  grant: AuthorizedPluginView,
  enabled: boolean
): Promise<void> {
  // 将开关状态换算为停用标记，提交期间锁定当前插件的开关。
  const nextDisabled = !enabled
  togglingPluginName.value = grant.pluginName
  try {
    // 持久化授权状态后按主进程返回值反馈操作结果。
    const result = await window.ztools.internal.setPluginInternalApiDisabled(
      grant.pluginName,
      nextDisabled
    )
    if (result?.success) {
      success(
        nextDisabled ? `已停用 ${grant.pluginName} 的授权` : `已开启 ${grant.pluginName} 的授权`
      )
    } else {
      error(`更新授权状态失败: ${result?.error || '未知错误'}`)
    }
  } finally {
    // 无论成败都按主进程数据重绘，保证开关状态与服务端一致。
    togglingPluginName.value = ''
    await loadPermissions()
  }
}

/**
 * 响应折叠组件状态变更，保持同一时刻仅展开一个已授权插件细节。
 *
 * @param pluginName 插件名。
 * @param open 目标展开状态。
 * @returns 无返回值。
 */
function handleExpandChange(pluginName: string, open: boolean): void {
  // 展开新插件时收起其它已展开卡片，避免长列表撑高页面。
  expandedPluginName.value = open ? pluginName : ''
}

/**
 * 移除某插件的个别授权通道。
 * 完全授权插件移除任一通道即降级为按通道授权（保留其余全部通道）。
 * @param pluginName 插件名
 * @param api 要移除的通道名
 * @returns 移除完成后结束的 Promise
 */
async function handleRemoveGrantedApi(pluginName: string, api: string): Promise<void> {
  if (fullAccessPluginNames.value.includes(pluginName)) {
    const downgrade = await downgradeFullAccess(pluginName)
    if (!downgrade) return
    await savePluginGrants(
      pluginName,
      availableChannels.value.filter((item) => item !== api)
    )
    return
  }
  const entry = permissionsMap.value[pluginName] ?? []
  const nextApis = entry.filter((item) => item !== api)
  await savePluginGrants(pluginName, nextApis)
}

/**
 * 移除某插件的全部授权（完全授权插件同时撤销其完全授权状态）。
 * @param pluginName 插件名
 * @returns 移除完成后结束的 Promise
 */
async function handleRemoveAllGrants(pluginName: string): Promise<void> {
  const confirmed = await confirm({
    title: '移除插件授权',
    message: `确定移除插件 "${pluginName}" 的全部高级 API 授权吗？插件依赖这些权限的功能将立即不可用。`,
    type: 'warning',
    confirmText: '移除',
    cancelText: '取消'
  })
  if (!confirmed) return
  if (fullAccessPluginNames.value.includes(pluginName)) {
    const downgrade = await downgradeFullAccess(pluginName)
    if (!downgrade) return
  }
  await savePluginGrants(pluginName, [])
}

/**
 * 将插件从完全授权名单降级为按通道授权（通道明细随后由调用方写入）。
 * @param pluginName 插件名
 * @returns 是否降级成功
 */
async function downgradeFullAccess(pluginName: string): Promise<boolean> {
  const result = await window.ztools.internal.setPluginInternalApiFullAccess(pluginName, false)
  if (result?.success) return true
  error(`更新完全授权状态失败: ${result?.error || '未知错误'}`)
  return false
}

/**
 * 为已授权插件追加通道。
 * @param pluginName 插件名
 * @returns 追加完成后结束的 Promise
 */
async function handleAddGrantedApi(pluginName: string): Promise<void> {
  const selection = addApiSelections.value[pluginName]
  const apisToAdd = Array.isArray(selection) ? selection.map(String) : []
  if (apisToAdd.length === 0) {
    error('请先选择要追加的 API')
    return
  }
  const entry = permissionsMap.value[pluginName] ?? []
  const nextApis = Array.from(new Set([...entry, ...apisToAdd]))
  await savePluginGrants(pluginName, nextApis)
  addApiSelections.value[pluginName] = []
}

/**
 * 打开手动授权弹窗并重置表单。
 * @returns 无返回值
 */
function openManualDialog(): void {
  manualPluginName.value = ''
  manualSelectedApis.value = []
  manualFullAccess.value = false
  showManualDialog.value = true
}

/**
 * 关闭手动授权弹窗。
 * @returns 无返回值
 */
function closeManualDialog(): void {
  showManualDialog.value = false
}

/**
 * 手动为插件添加授权（不经过申请流程）：按通道授权，或授予全部高级 API。
 * @returns 添加完成后结束的 Promise
 */
async function handleManualAddGrant(): Promise<void> {
  const pluginName = manualPluginName.value.trim()
  if (!pluginName) {
    error('请输入插件名称')
    return
  }

  // 完全授权：不限制通道，授予全部高级 API。
  if (manualFullAccess.value) {
    const confirmed = await confirm({
      title: '授权高级 API 风险提示',
      message: `即将允许插件 "${pluginName}" 调用全部高级 API（${availableChannels.value.length} 个）。\n\n高级 API 可读写 ZTools 设置、管理插件或执行其他高权限操作，请仅授权你完全信任的插件。`,
      type: 'danger',
      confirmText: '已知风险，继续授权',
      cancelText: '取消'
    })
    if (!confirmed) return

    const result = await window.ztools.internal.setPluginInternalApiFullAccess(pluginName, true)
    if (!result?.success) {
      error(`授予完全授权失败: ${result?.error || '未知错误'}`)
      return
    }
    success(`已授予 ${pluginName} 全部高级 API 权限`)
    await resumeIfSuspended(pluginName)
    // 与其它授权操作一致：按主进程最新数据重绘列表（广播亦会触发一次刷新）。
    await loadPermissions()
    closeManualDialog()
    return
  }

  const apis = Array.isArray(manualSelectedApis.value) ? manualSelectedApis.value.map(String) : []
  if (apis.length === 0) {
    error('请选择要授权的 API')
    return
  }

  const confirmed = await confirm({
    title: '授权高级 API 风险提示',
    message: `即将允许插件 "${pluginName}" 调用以下 ${apis.length} 个高级 API：\n${apis.join('\n')}\n\n请仅授权你完全信任的插件。`,
    type: 'danger',
    confirmText: '已知风险，继续授权',
    cancelText: '取消'
  })
  if (!confirmed) return

  // 与已有授权合并，避免覆盖此前批准的通道。
  const existing = permissionsMap.value[pluginName] ?? []
  const nextApis = Array.from(new Set([...existing, ...apis]))
  const saveResult = await savePluginGrants(pluginName, nextApis)
  if (!saveResult) return

  await resumeIfSuspended(pluginName)
  closeManualDialog()
}

/**
 * 授权视为明确的授权意图：解除插件可能存在的整体停用并刷新数据。
 * @param pluginName 插件名
 * @returns 处理完成后结束的 Promise
 */
async function resumeIfSuspended(pluginName: string): Promise<void> {
  if (disabledPluginNames.value.includes(pluginName)) {
    await window.ztools.internal.setPluginInternalApiDisabled(pluginName, false)
    await loadPermissions()
  }
}

/**
 * 保存某插件的授权通道列表（空数组等价移除全部授权）。
 * @param pluginName 插件名
 * @param apis 目标通道列表
 * @returns 是否保存成功
 */
async function savePluginGrants(pluginName: string, apis: string[]): Promise<boolean> {
  const result = await window.ztools.internal.setPluginInternalApiGrants(pluginName, apis)
  if (result?.success) {
    success(apis.length === 0 ? `已移除 ${pluginName} 的授权` : `已更新 ${pluginName} 的授权`)
    await loadPermissions()
    return true
  }
  error(`保存授权失败: ${result?.error || '未知错误'}`)
  return false
}

/**
 * 将申请提交时间格式化为相对时间描述。
 * @param timestamp 毫秒时间戳
 * @returns 相对时间文本
 */
function formatRelativeTime(timestamp: number): string {
  if (!timestamp) return ''
  const diff = Date.now() - timestamp
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return new Date(timestamp).toLocaleDateString()
}

/**
 * 将申请提交时间格式化为完整本地时间（用于悬浮提示）。
 * @param timestamp 毫秒时间戳
 * @returns 完整时间文本
 */
function formatFullTime(timestamp: number): string {
  if (!timestamp) return ''
  return new Date(timestamp).toLocaleString()
}

let permissionsChangedHandler: (() => void) | null = null

onMounted(() => {
  void loadPermissions()
  // 申请提交 / 审批 / 名单变更时主进程会广播，实时刷新本页数据。
  permissionsChangedHandler = () => void loadPermissions()
  window.ztools.internal.onInternalApiPermissionsChanged(permissionsChangedHandler)
})

onUnmounted(() => {
  permissionsChangedHandler = null
})
</script>

<template>
  <ZPageShell
    title="高级 API 权限"
    description="插件调用宿主高级 API（internal）需先获得授权。插件提交申请时会立即弹出授权窗口；未当场处理的申请与已发放的授权都在本页集中管理。"
  >
    <template #actions>
      <ZButton variant="solid" size="sm" data-testid="manual-grant-open" @click="openManualDialog">
        手动授权
      </ZButton>
    </template>

    <!-- ==================== 页签 ==================== -->
    <template #toolbar>
      <ZTabs
        :model-value="activeTab"
        :items="tabItems"
        aria-label="高级权限分类"
        @update:model-value="handleTabChange"
      />
    </template>

    <!-- ==================== 待处理申请页签 ==================== -->
    <section v-show="activeTab === 'pending'" class="flex flex-1 flex-col">
      <ZCard
        v-if="loading"
        padding="lg"
        :hoverable="false"
        class="flex min-h-[300px] flex-1 items-center justify-center text-center text-[13px] text-[var(--z-fg-secondary)]"
      >
        加载中…
      </ZCard>

      <ZEmpty
        v-else-if="pendingRequests.length === 0"
        title="暂无待处理的权限申请"
        description="插件调用 ztools.requestInternalApiPermissions 后会出现在这里"
        class="min-h-[300px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
      />

      <transition-group v-else name="card" tag="div" class="relative flex flex-col gap-2.5">
        <ZCard
          v-for="request in pendingRequests"
          :key="request.pluginName"
          role="article"
          padding="none"
          :hoverable="false"
          class="overflow-hidden pb-3.5"
          data-testid="permission-request-card"
        >
          <div class="plugin-head flex items-center justify-between gap-2.5 px-3.5 pt-3">
            <div class="flex min-w-0 items-center gap-2.5">
              <ZIconBox size="xs" tone="subtle" class="text-[12.5px] font-semibold">
                {{ avatarChar(request.pluginName) }}
              </ZIconBox>
              <div class="flex min-w-0 flex-col gap-0.5">
                <span class="break-all text-[13.5px] font-medium text-[var(--z-fg)]">
                  {{ request.pluginName }}
                </span>
                <ZTooltip :content="formatFullTime(request.requestedAt)">
                  <span class="text-[11.5px] tabular-nums text-[var(--z-fg-secondary)]">
                    {{ request.apis.length }} 个 API · {{ formatRelativeTime(request.requestedAt) }}
                  </span>
                </ZTooltip>
              </div>
            </div>
            <div class="flex shrink-0 items-center gap-2">
              <ZButton size="sm" data-testid="reject-request" @click="handleRejectRequest(request)">
                拒绝
              </ZButton>
              <ZButton
                variant="solid"
                size="sm"
                data-testid="approve-request"
                :disabled="request.selected.length === 0"
                @click="handleApproveRequest(request)"
              >
                批准所选
              </ZButton>
            </div>
          </div>

          <p
            v-if="request.reason"
            class="mx-3.5 mt-2.5 mb-0 rounded-[6px] border border-solid border-[var(--z-divider)] bg-[var(--z-control)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--z-fg-secondary)]"
          >
            {{ request.reason }}
          </p>

          <div class="mx-3.5 mt-3 flex flex-wrap gap-2">
            <ZCheckbox
              v-for="api in request.apis"
              :key="api"
              :model-value="request.selected.includes(api)"
              :value="api"
              :aria-label="api"
              class="api-pill rounded-[6px] border border-solid px-2.5 py-1 transition-colors duration-150"
              :class="
                request.selected.includes(api)
                  ? 'border-[var(--z-selection-border)] bg-[var(--z-selection-bg)]'
                  : 'border-[var(--z-control-border)] bg-[var(--z-control)] hover:bg-[var(--z-control-hover)]'
              "
              @change="togglePendingApi(request, api, $event)"
            >
              <span class="break-all font-mono text-[12px] text-[var(--z-fg)]">{{ api }}</span>
            </ZCheckbox>
          </div>

          <p class="mx-3.5 mt-2.5 mb-0 text-[12px] tabular-nums text-[var(--z-fg-secondary)]">
            已选 {{ request.selected.length }} / {{ request.apis.length }}
          </p>
        </ZCard>
      </transition-group>
    </section>

    <!-- ==================== 已授权插件页签 ==================== -->
    <section v-show="activeTab === 'granted'" class="flex flex-1 flex-col">
      <ZCard
        v-if="loading"
        padding="lg"
        :hoverable="false"
        class="flex min-h-[300px] flex-1 items-center justify-center text-center text-[13px] text-[var(--z-fg-secondary)]"
      >
        加载中…
      </ZCard>

      <ZEmpty
        v-else-if="authorizedPlugins.length === 0"
        title="暂无已授权插件"
        description="插件申请获批或手动授权后会出现在这里"
        class="min-h-[300px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
      />

      <div v-else class="relative flex flex-col gap-2">
        <ZCard
          v-for="grant in authorizedPlugins"
          :key="grant.pluginName"
          role="article"
          padding="none"
          :hoverable="false"
          class="overflow-hidden transition-opacity duration-150"
          :class="{ 'is-disabled opacity-70': grant.disabled }"
          data-testid="permission-grant-card"
        >
          <ZCollapsible
            :open="expandedPluginName === grant.pluginName"
            @update:open="handleExpandChange(grant.pluginName, $event)"
          >
            <template #trigger="{ open }">
              <ZButton
                variant="ghost"
                class="plugin-head !h-auto w-full !justify-start !rounded-none !border-0 !bg-transparent !py-3 !pr-[68px] !pl-3.5 text-left font-normal hover:!bg-[var(--z-surface-hover)] active:enabled:!scale-100 focus-visible:!shadow-[inset_0_0_0_2px_var(--z-accent)]"
                type="button"
              >
                <div class="flex min-w-0 items-center gap-2.5">
                  <ZIcon
                    name="chevron-down"
                    :size="12"
                    :stroke-width="3"
                    class="shrink-0 text-[var(--z-fg-secondary)] transition-transform duration-200"
                    :class="open ? 'rotate-0' : '-rotate-90'"
                  />
                  <ZAdaptiveIcon
                    v-if="grant.logo"
                    :src="grant.logo"
                    class="size-7 shrink-0 rounded-[6px] object-cover"
                    :alt="grant.pluginName"
                  />
                  <ZIconBox v-else size="xs" tone="subtle" class="text-[12.5px] font-semibold">
                    {{ avatarChar(grant.pluginName) }}
                  </ZIconBox>
                  <div class="flex min-w-0 flex-col gap-0.5">
                    <span
                      class="flex flex-wrap items-center gap-1.5 break-all text-[13.5px] font-medium text-[var(--z-fg)]"
                    >
                      {{ grant.pluginName }}
                      <ZBadge v-if="grant.fullAccess" tone="warning">完全授权</ZBadge>
                    </span>
                    <span class="text-[11.5px] tabular-nums text-[var(--z-fg-secondary)]">
                      {{ grantMetaText(grant) }}
                    </span>
                  </div>
                </div>
              </ZButton>
            </template>

            <template #trigger-aside>
              <ZSwitch
                data-testid="grant-toggle"
                size="sm"
                :model-value="!grant.disabled"
                :disabled="togglingPluginName === grant.pluginName"
                :aria-label="
                  grant.disabled ? '开启整个插件的高级 API 授权' : '停用整个插件的高级 API 授权'
                "
                class="disabled:opacity-[0.45]"
                @change="handleToggleGrantAuthorization(grant, $event)"
              />
            </template>

            <!-- 展开区：高度受限 + 内部滚动，避免 API 过多撑高页面 -->
            <div
              class="flex flex-col gap-3 border-t border-solid border-[var(--z-divider)] px-3.5 pt-3 pb-3.5"
            >
              <!-- 完全授权插件：已持有全部通道，移除任一即转为按通道授权 -->
              <p
                v-if="grant.fullAccess"
                class="m-0 text-[12.5px] leading-relaxed text-[var(--z-fg-secondary)]"
              >
                已授予全部高级 API；移除任一权限后将转为按通道授权。
              </p>

              <div class="relative">
                <div
                  class="api-tag-list -m-1 flex max-h-[240px] flex-wrap content-start gap-1.5 overflow-y-auto p-1"
                  :class="grant.apis.length > 20 && 'pb-5'"
                >
                  <span
                    v-for="api in grant.apis"
                    :key="api"
                    class="api-tag inline-flex items-center gap-1.5 rounded-[6px] border border-solid border-[var(--z-success-border)] bg-[var(--z-success-soft)] px-2 py-0.5 font-mono text-[12px] text-[var(--z-fg)]"
                  >
                    <span class="size-1.5 shrink-0 rounded-full bg-[var(--z-success)]" />
                    {{ api }}
                    <ZTooltip content="移除该 API 授权">
                      <ZButton
                        variant="ghost"
                        class="api-tag-remove ml-0.5 !size-[15px] !rounded-full !border-0 !bg-transparent !p-0 text-[var(--z-fg-secondary)] hover:!bg-[var(--z-danger)] hover:!text-white"
                        aria-label="移除该 API 授权"
                        @click="handleRemoveGrantedApi(grant.pluginName, api)"
                      >
                        <ZIcon name="close" :size="9" :stroke-width="3" />
                      </ZButton>
                    </ZTooltip>
                  </span>
                </div>
                <div
                  v-if="grant.apis.length > 20"
                  class="api-tag-scroll-fade pointer-events-none absolute inset-x-0 bottom-0 h-5"
                  aria-hidden="true"
                />
              </div>

              <div class="grant-add-row flex items-center gap-2">
                <!-- 完全授权插件已持有全部通道，无可补录项，仅保留移除入口 -->
                <template v-if="availableOptionsFor(grant.pluginName).length > 0">
                  <ZMultiSelect
                    v-model="addApiSelections[grant.pluginName]"
                    :options="availableOptionsFor(grant.pluginName)"
                    size="md"
                    mono
                    placeholder="选择要追加的 API"
                    class="min-w-0 flex-1"
                  />
                  <ZButton @click="handleAddGrantedApi(grant.pluginName)">追加</ZButton>
                </template>
                <ZButton
                  variant="danger"
                  :class="{ 'ml-auto': availableOptionsFor(grant.pluginName).length === 0 }"
                  data-testid="grant-remove-all"
                  @click="handleRemoveAllGrants(grant.pluginName)"
                >
                  移除全部
                </ZButton>
              </div>
            </div>
          </ZCollapsible>
        </ZCard>
      </div>
    </section>

    <!-- ==================== 手动授权弹窗 ==================== -->
    <BaseDialog
      v-model:visible="showManualDialog"
      title="手动授权"
      subtitle="绕过申请流程，直接为指定插件授予通道级高级 API 权限"
      max-width="460px"
      @close="closeManualDialog"
    >
      <div class="flex flex-col gap-3.5">
        <label class="flex flex-col gap-1.5">
          <span class="text-[12px] font-medium text-[var(--z-fg-secondary)]">插件 name</span>
          <ZInput
            v-model="manualPluginName"
            data-testid="manual-plugin-name"
            type="text"
            class="box-border font-mono text-[12.5px]"
            placeholder="输入插件 name"
          />
        </label>
        <div class="flex flex-col gap-1.5">
          <span class="text-[12px] font-medium text-[var(--z-fg-secondary)]">授权 API</span>
          <ZMultiSelect
            v-model="manualSelectedApis"
            :options="manualApiOptions"
            size="md"
            mono
            :max-tag-count="1"
            :disabled="manualFullAccess"
            placeholder="选择要授权的 API"
            class="w-full"
          />
        </div>
        <div
          class="flex items-center justify-between gap-3 rounded-[8px] border border-solid border-[var(--z-divider)] bg-[var(--z-control)] px-3 py-2.5"
        >
          <span class="text-[13px] font-medium text-[var(--z-fg)]">授予全部高级 API</span>
          <ZSwitch
            v-model="manualFullAccess"
            data-testid="manual-full-access"
            aria-label="授予全部高级 API"
          />
        </div>
      </div>
      <template #footer>
        <ZButton @click="closeManualDialog">取消</ZButton>
        <ZButton variant="solid" data-testid="manual-add-grant" @click="handleManualAddGrant">
          添加授权
        </ZButton>
      </template>
    </BaseDialog>
  </ZPageShell>
</template>

<style scoped>
.api-tag-scroll-fade {
  background: linear-gradient(
    to bottom,
    transparent 0%,
    color-mix(in srgb, var(--z-surface) 88%, transparent) 100%
  );
}

.card-enter-active,
.card-leave-active {
  transition:
    opacity 0.22s ease,
    transform 0.22s ease;
}

.card-leave-active {
  position: absolute;
  inset-inline: 0;
  pointer-events: none;
}

.card-move {
  transition: transform 0.26s ease;
}

.card-enter-from,
.card-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

@media (prefers-reduced-motion: reduce) {
  .card-enter-active,
  .card-leave-active,
  .card-move {
    transition: none;
  }
}
</style>
