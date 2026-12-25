<script setup lang="ts">
import { useIntervalFn, useTimeoutFn } from '@vueuse/core'
import {
  ZAlert,
  ZBadge,
  ZButton,
  ZCard,
  ZEmpty,
  ZIcon,
  ZInput,
  ZPageShell,
  ZSettingGroup,
  ZSettingRow,
  ZSwitch,
  ZTabs,
  type ZTabItem
} from '@ui'
import { onActivated, onMounted, onUnmounted, ref, computed } from 'vue'
import { useToast, DetailPanel } from '@/components'
import { ONLINE_SYNC_SERVER_URL } from '@/composables/useZToolsAccount'
import { normalizeSyncServerUrl } from '@shared/syncServerUrl'
import OfficialSyncSubscription from './OfficialSyncSubscription.vue'

const { success, error, warning, confirm } = useToast()
type DeploymentMode = 'official' | 'private'

// 同步配置
const syncEnabled = ref(false)
const config = ref({
  provider: 'official' as DeploymentMode,
  serverUrl: ONLINE_SYNC_SERVER_URL,
  syncInterval: 30,
  lastSyncTime: 0
})
const deploymentMode = ref<DeploymentMode>('official')
const deploymentSwitching = ref(false)
const privateFormDirty = ref(false)
const privateServerUrl = ref('')
const privateUsername = ref('')
const privatePassword = ref('')
const privateLoginLoading = ref(false)
const privateLogoutLoading = ref(false)
const privateConnectionTesting = ref(false)
const privateConnectionMessage = ref('')
const privateConnectionSucceeded = ref(false)
const officialAccountLoggedIn = ref(false)
const officialAccountUsername = ref('')
const privateSessionLoggedIn = ref(false)
const savedPrivateServerUrl = ref('')
const savedPrivateUsername = ref('')

// 是否已登录（有 token）
const loggedIn = ref(false)
const loggedUser = ref('')

// 状态
const syncState = ref<string>('disconnected')
const unsyncedCount = ref(0)
const conflictCount = ref(0)
const retryStatus = ref<{
  pendingPushBatches: number
  pendingUploads: number
  pendingDownloads: number
  failedPermanent: number
  authRequired: number
  lastError?: string
  nextRetryAt?: number
} | null>(null)
const currentLevel = ref<'main' | 'conflictList' | 'conflictDetail'>('main')
const conflictItems = ref<
  Array<{
    docId: string
    winningRev?: string
    conflictCount: number
    deleted: boolean
    lastModified?: number
  }>
>([])
const selectedConflictDocId = ref('')
const conflictDetail = ref<{
  docId: string
  winningRev?: string
  deleted: boolean
  winner: any
  conflicts: any[]
} | null>(null)
let conflictDiffCache = new WeakMap<object, ConflictDiffView>()

// 状态映射
const stateLabels: Record<string, string> = {
  disconnected: '未连接',
  connecting: '连接中...',
  authenticating: '认证中...',
  pulling: '拉取数据...',
  pushing: '推送数据...',
  live: '实时同步中',
  'subscription-required': '同步已暂停，请开通或续费',
  error: '连接异常'
}

const stateColors: Record<string, string> = {
  disconnected: 'var(--z-fg-secondary)',
  connecting: 'var(--z-warning)',
  authenticating: 'var(--z-warning)',
  pulling: 'var(--z-accent)',
  pushing: 'var(--z-accent)',
  live: 'var(--z-success)',
  'subscription-required': 'var(--z-warning)',
  error: 'var(--z-danger)'
}

const stateLabel = computed(() => stateLabels[syncState.value] || syncState.value)
const stateColor = computed(() => stateColors[syncState.value] || 'var(--z-fg-secondary)')
const isConnected = computed(() => syncState.value === 'live')
const subscriptionRequired = computed(() => syncState.value === 'subscription-required')
const isPrivateMode = computed(() => deploymentMode.value === 'private')
const deploymentModeTabs = computed<ZTabItem[]>(() => {
  const disabled =
    deploymentSwitching.value || privateLoginLoading.value || privateLogoutLoading.value
  return [
    { value: 'official', label: '官方服务', testId: 'sync-mode-official', disabled },
    { value: 'private', label: '私有部署', testId: 'sync-mode-private', disabled }
  ]
})

/**
 * 响应服务模式分段标签切换并交由带确认弹窗的切换流程处理。
 *
 * @param value ZTabs 派发的目标服务模式键值。
 * @returns 无返回值。
 */
function handleDeploymentTabChange(value: string): void {
  // 受控模式下仅在用户确认并持久化成功后才真正变更 deploymentMode。
  const nextMode: DeploymentMode = value === 'private' ? 'private' : 'official'
  void handleDeploymentModeChange(nextMode)
}
const retryPendingTotal = computed(() => {
  const status = retryStatus.value
  if (!status) return 0
  return status.pendingPushBatches + status.pendingUploads + status.pendingDownloads
})
const retryNextTime = computed(() => {
  const next = retryStatus.value?.nextRetryAt
  if (!next) return ''
  const diff = Math.max(0, next - Date.now())
  if (diff < 1000) return '即将重试'
  return `${Math.ceil(diff / 1000)} 秒后重试`
})

/**
 * 汇总弱网重试队列数量、鉴权提示与最近一次错误文案。
 *
 * @returns 用于设置行副标题展示的重试摘要。
 */
const retrySummary = computed(() => {
  // 拼接待处理批次与上传下载计数作为基础描述。
  const parts = [
    `文档批次 ${retryStatus.value?.pendingPushBatches || 0}`,
    `上传 ${retryStatus.value?.pendingUploads || 0}`,
    `下载 ${retryStatus.value?.pendingDownloads || 0}`
  ]
  // 追加鉴权失效、永久失败、倒计时及错误详情。
  if (retryStatus.value?.authRequired) parts.push('需要重新登录')
  if (retryStatus.value?.failedPermanent) {
    parts.push(`${retryStatus.value.failedPermanent} 个失败`)
  }
  if (retryNextTime.value) parts.push(retryNextTime.value)
  if (retryStatus.value?.lastError) parts.push(retryStatus.value.lastError)
  return parts.join('，')
})

const lastSyncTime = computed(() => {
  if (!config.value.lastSyncTime) return '从未同步'
  const diff = Date.now() - config.value.lastSyncTime
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  return `${Math.floor(hours / 24)} 天前`
})

/**
 * 将主进程持久化的同步状态映射到当前服务模式，并避免轮询覆盖用户正在填写的私服表单。
 * @param status 主进程返回的同步状态快照。
 * @returns 无返回值。
 */
function applySyncStatus(status: any): void {
  const nextConfig = status?.profile || status?.config || null
  const nextMode: DeploymentMode = nextConfig?.provider === 'private' ? 'private' : 'official'

  if (nextConfig) {
    deploymentMode.value = nextMode
  }
  const configMatchesSelection = Boolean(nextConfig && deploymentMode.value === nextMode)

  syncEnabled.value = Boolean(configMatchesSelection && nextConfig?.enabled)
  config.value.provider = nextMode
  config.value.serverUrl =
    nextMode === 'official' ? ONLINE_SYNC_SERVER_URL : nextConfig?.serverUrl || ''
  config.value.syncInterval = nextConfig?.syncInterval || 30
  config.value.lastSyncTime = status?.lastSyncTime || nextConfig?.lastSyncTime || 0
  syncState.value = status?.state || 'disconnected'
  unsyncedCount.value = status?.unsyncedCount || 0
  conflictCount.value = status?.conflictCount || 0
  retryStatus.value = status?.retryStatus || null

  officialAccountLoggedIn.value = Boolean(status?.officialAccount?.loggedIn)
  officialAccountUsername.value = status?.officialAccount?.username || ''
  privateSessionLoggedIn.value = Boolean(status?.privateSession?.loggedIn)
  savedPrivateServerUrl.value = status?.privateSession?.serverUrl || ''
  savedPrivateUsername.value = status?.privateSession?.username || ''

  if (!privateFormDirty.value) {
    privateServerUrl.value = savedPrivateServerUrl.value
    privateUsername.value = savedPrivateUsername.value
  }
  updateSelectedLoginState()
}

/**
 * 根据当前选择的服务类型展示对应且彼此独立的登录状态。
 * @returns 无返回值。
 */
function updateSelectedLoginState(): void {
  if (deploymentMode.value === 'official') {
    loggedIn.value = officialAccountLoggedIn.value
    loggedUser.value = officialAccountUsername.value
    return
  }
  loggedIn.value = privateSessionLoggedIn.value
  loggedUser.value = savedPrivateUsername.value
}

/**
 * 标记私服表单已被用户编辑，防止后台状态轮询覆盖输入。
 * @returns 无返回值。
 */
function markPrivateFormDirty(): void {
  privateFormDirty.value = true
  privateConnectionMessage.value = ''
  privateConnectionSucceeded.value = false
}

/**
 * 提示用户确认并持久化目标同步服务，成功后再切换页面状态。
 * @param mode 用户选择的同步服务类型。
 * @returns 服务模式切换完成后的 Promise。
 */
async function handleDeploymentModeChange(mode: DeploymentMode): Promise<void> {
  if (mode === deploymentMode.value || privateLoginLoading.value || deploymentSwitching.value) {
    return
  }

  deploymentSwitching.value = true
  try {
    const targetLabel = mode === 'private' ? '私有部署' : '官方服务'
    const confirmed = await confirm({
      title: '切换同步服务',
      message: syncEnabled.value
        ? `切换到${targetLabel}后，当前同步连接将停止。官方账号与私有服务账号相互独立，请确认目标服务已登录后重新开启同步。`
        : `确定切换到${targetLabel}吗？官方账号与私有服务账号相互独立，切换后请确认目标服务的登录状态。`,
      type: 'warning',
      confirmText: `切换到${targetLabel}`,
      cancelText: '取消'
    })
    if (!confirmed) return

    // 将服务选择和关闭状态一次性保存；主进程会在保存成功后停止旧同步客户端。
    const targetServerUrl =
      mode === 'official' ? ONLINE_SYNC_SERVER_URL : savedPrivateServerUrl.value
    const result = await window.ztools.internal.syncSaveConfig({
      provider: mode,
      enabled: false,
      serverUrl: targetServerUrl,
      syncInterval: config.value.syncInterval
    })
    if (!result.success) throw new Error(result.error || '保存同步服务失败')

    // 持久化成功后再更新界面，失败时保持原服务和开关状态。
    deploymentMode.value = mode
    syncEnabled.value = false
    config.value.provider = mode
    config.value.serverUrl = targetServerUrl
    syncState.value = 'disconnected'
    privateConnectionMessage.value = ''
    privateConnectionSucceeded.value = false
    privatePassword.value = ''

    if (mode === 'private' && !savedPrivateServerUrl.value) {
      privateServerUrl.value = ''
      privateUsername.value = ''
      privateFormDirty.value = false
    }
    updateSelectedLoginState()
    success(`已切换到${targetLabel}，同步保持关闭`)
  } catch (err: any) {
    error(`切换同步服务失败：${err.message}`)
  } finally {
    deploymentSwitching.value = false
  }
}

/**
 * 校验私服表单并返回规范化后的连接参数。
 * @returns 规范化的服务器地址和已去除首尾空格的用户名。
 * @throws 当服务器地址、用户名或密码缺失或不合法时抛出错误。
 */
function validatePrivateLoginForm(): { serverUrl: string; username: string } {
  const serverUrl = normalizeSyncServerUrl(privateServerUrl.value)
  const username = privateUsername.value.trim()
  if (!username) throw new Error('请填写用户名')
  if (!privatePassword.value) throw new Error('请填写密码')
  return { serverUrl, username }
}

/**
 * 测试当前私服地址是否能建立 WebSocket 连接。
 * @returns 连接测试完成后的 Promise。
 */
async function handlePrivateConnectionTest(): Promise<void> {
  privateConnectionTesting.value = true
  privateConnectionMessage.value = ''
  privateConnectionSucceeded.value = false
  try {
    const serverUrl = normalizeSyncServerUrl(privateServerUrl.value)
    const result = await window.ztools.internal.syncTestConnection({ serverUrl })
    if (!result.success) throw new Error(result.error || '无法连接服务器')
    privateServerUrl.value = serverUrl
    privateConnectionSucceeded.value = true
    privateConnectionMessage.value = '连接正常'
  } catch (err: any) {
    privateConnectionMessage.value = err.message
  } finally {
    privateConnectionTesting.value = false
  }
}

/**
 * 使用账号密码登录私有同步服务器，并保存不包含明文密码的同步配置。
 * @returns 私服登录和配置切换完成后的 Promise。
 */
async function handlePrivateLogin(): Promise<void> {
  privateLoginLoading.value = true
  privateConnectionMessage.value = ''
  try {
    const { serverUrl, username } = validatePrivateLoginForm()

    // 登录前先验证 WebSocket 入口，给地址或反向代理配置错误更明确的反馈。
    const connection = await window.ztools.internal.syncTestConnection({ serverUrl })
    if (!connection.success) throw new Error(connection.error || '无法连接服务器')

    const login = await window.ztools.internal.syncLoginPrivate({
      serverUrl,
      username,
      password: privatePassword.value
    })
    if (!login.success || !login.token) throw new Error(login.error || '登录失败')

    let previousServerUrl = savedPrivateServerUrl.value
    try {
      previousServerUrl = normalizeSyncServerUrl(previousServerUrl)
    } catch {
      // 历史配置无法规范化时按服务已切换处理，确保不会复用旧同步状态。
    }
    const serverChanged = previousServerUrl !== serverUrl
    const saved = await window.ztools.internal.syncSaveConfig({
      provider: 'private',
      enabled: false,
      serverUrl,
      syncInterval: config.value.syncInterval
    })
    if (!saved.success) throw new Error(saved.error || '保存登录状态失败')

    // 服务地址变化时自动重置本机进度，让文档和附件完整进入新服务的同步队列。
    if (serverChanged) {
      const reset = await window.ztools.internal.syncResetLocalSyncState()
      if (!reset.success) {
        warning(`已登录，但重置本机同步状态失败：${reset.error || '未知错误'}`)
      }
    }

    privateSessionLoggedIn.value = true
    savedPrivateServerUrl.value = serverUrl
    savedPrivateUsername.value = username
    privateServerUrl.value = serverUrl
    privateUsername.value = username
    privatePassword.value = ''
    privateFormDirty.value = false
    privateConnectionSucceeded.value = true
    privateConnectionMessage.value = '已登录'
    updateSelectedLoginState()
    success('私有同步服务器登录成功')
    await refreshSyncStatus()
  } catch (err: any) {
    error(`私有服务器登录失败：${err.message}`)
  } finally {
    // 密码只用于本次认证请求，成功或失败后都不继续保留在页面内存中。
    privatePassword.value = ''
    privateLoginLoading.value = false
  }
}

/**
 * 确认后注销当前私服会话，并保留服务器地址和用户名供再次登录。
 * @returns 私服注销和状态刷新完成后的 Promise。
 */
async function handlePrivateLogout(): Promise<void> {
  const confirmed = await confirm({
    title: '注销私有同步服务器',
    message: '注销会停止当前私服同步并清除登录令牌，但不会删除本地文档和附件。',
    type: 'danger',
    confirmText: '注销登录',
    cancelText: '取消'
  })
  if (!confirmed) return

  privateLogoutLoading.value = true
  try {
    const result = await window.ztools.internal.syncLogoutPrivate()
    if (!result.success) throw new Error(result.error || '注销失败')

    // 立即收敛本地界面状态，避免等待状态通知期间仍显示已连接。
    syncEnabled.value = false
    syncState.value = 'disconnected'
    privateSessionLoggedIn.value = false
    loggedIn.value = false
    privatePassword.value = ''
    privateConnectionMessage.value = ''
    privateConnectionSucceeded.value = false
    privateFormDirty.value = false
    privateServerUrl.value = savedPrivateServerUrl.value
    privateUsername.value = savedPrivateUsername.value

    await refreshSyncStatus()
    success('已注销私有同步服务器')
  } catch (err: any) {
    error(`注销失败：${err.message}`)
  } finally {
    privateLogoutLoading.value = false
  }
}

async function refreshSyncStatus(): Promise<void> {
  try {
    const result = await window.ztools.internal.syncGetStatus()
    if (result.success) {
      applySyncStatus(result.status || {})
      await refreshVisibleConflictPanel()
    }
  } catch (err) {
    console.error('加载同步状态失败:', err)
  }
}

async function refreshVisibleConflictPanel(): Promise<void> {
  if (currentLevel.value === 'conflictList') {
    await loadConflictList()
    return
  }
  if (currentLevel.value === 'conflictDetail' && selectedConflictDocId.value) {
    const result = await window.ztools.internal.syncGetConflictDetail(selectedConflictDocId.value)
    if (result.success) {
      conflictDiffCache = new WeakMap<object, ConflictDiffView>()
      conflictDetail.value = result.detail || null
    }
  }
}

async function loadConflictList(): Promise<void> {
  try {
    const result = await window.ztools.internal.syncListConflicts()
    if (result.success) {
      conflictItems.value = result.items || []
    }
  } catch (err) {
    console.error('加载冲突列表失败:', err)
  }
}

async function openConflictList(): Promise<void> {
  await loadConflictList()
  currentLevel.value = 'conflictList'
}

async function openConflictDetail(docId: string): Promise<void> {
  selectedConflictDocId.value = docId
  try {
    const result = await window.ztools.internal.syncGetConflictDetail(docId)
    if (result.success) {
      conflictDiffCache = new WeakMap<object, ConflictDiffView>()
      conflictDetail.value = result.detail || null
      currentLevel.value = 'conflictDetail'
    }
  } catch (err) {
    console.error('加载冲突详情失败:', err)
  }
}

function closeConflictList(): void {
  currentLevel.value = 'main'
}

function closeConflictDetail(): void {
  currentLevel.value = 'conflictList'
  conflictDetail.value = null
  selectedConflictDocId.value = ''
}

async function handleResolveConflict(
  sourceRev: string,
  mode: 'winner' | 'conflict' = 'conflict'
): Promise<void> {
  if (!selectedConflictDocId.value) return

  const keepWinner = mode === 'winner'
  const confirmed = await confirm({
    title: keepWinner ? '保留当前版本' : '使用冲突版本',
    message: keepWinner
      ? `确定保留当前 winner ${sourceRev} 并解决冲突吗？这会生成一个新的 resolve revision，并清理其他冲突版本。`
      : `确定要将 revision ${sourceRev} 设为当前结果吗？这会生成一个新的 resolve revision 并继续同步到其他设备。`,
    type: 'warning',
    confirmText: keepWinner ? '保留当前版本' : '确认切换',
    cancelText: '取消'
  })
  if (!confirmed) return

  try {
    const result = await window.ztools.internal.syncResolveConflict(
      selectedConflictDocId.value,
      sourceRev
    )
    if (!result.success) {
      error(`解决冲突失败：${result.error || '未知错误'}`)
      return
    }

    success(keepWinner ? '已保留当前版本并解决冲突' : '已生成新的当前版本')
    await refreshSyncStatus()
    await loadConflictList()
    await openConflictDetail(selectedConflictDocId.value)
  } catch (err: any) {
    error(`解决冲突失败：${err.message}`)
  }
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Object.prototype.toString.call(value) === '[object Object]'
}

function sortForDisplay(value: any): any {
  if (Array.isArray(value)) {
    return value.map((item) => sortForDisplay(item))
  }

  if (isPlainObject(value)) {
    return Object.keys(value)
      .sort()
      .reduce<Record<string, any>>((out, key) => {
        out[key] = sortForDisplay(value[key])
        return out
      }, {})
  }

  return value
}

function stringifyForDiff(value: any): string {
  return JSON.stringify(sortForDisplay(value), null, 2)
}

type DiffLineType = 'equal' | 'changed' | 'added' | 'removed' | 'empty'

interface DiffSideLine {
  lineNo: number | null
  text: string
  type: DiffLineType
}

interface DiffRow {
  left: DiffSideLine
  right: DiffSideLine
}

interface ConflictDiffView {
  rows: DiffRow[]
  changed: number
  added: number
  removed: number
}

function createDiffSideLine(lineNo: number | null, text: string, type: DiffLineType): DiffSideLine {
  return { lineNo, text, type }
}

function splitDiffLines(value: any): string[] {
  return stringifyForDiff(value).split('\n')
}

function alignChangedBlocks(leftBlock: string[], rightBlock: string[], rows: DiffRow[]): void {
  const max = Math.max(leftBlock.length, rightBlock.length)
  for (let index = 0; index < max; index += 1) {
    const leftText = leftBlock[index]
    const rightText = rightBlock[index]
    if (leftText !== undefined && rightText !== undefined) {
      rows.push({
        left: createDiffSideLine(null, leftText, 'changed'),
        right: createDiffSideLine(null, rightText, 'changed')
      })
    } else if (leftText !== undefined) {
      rows.push({
        left: createDiffSideLine(null, leftText, 'removed'),
        right: createDiffSideLine(null, '', 'empty')
      })
    } else if (rightText !== undefined) {
      rows.push({
        left: createDiffSideLine(null, '', 'empty'),
        right: createDiffSideLine(null, rightText, 'added')
      })
    }
  }
}

function numberDiffRows(rows: DiffRow[]): DiffRow[] {
  let leftLineNo = 1
  let rightLineNo = 1
  return rows.map((row) => {
    const left = { ...row.left }
    const right = { ...row.right }
    if (left.type !== 'empty') {
      left.lineNo = leftLineNo
      leftLineNo += 1
    }
    if (right.type !== 'empty') {
      right.lineNo = rightLineNo
      rightLineNo += 1
    }
    return { left, right }
  })
}

function buildJsonSideBySideDiff(winner: any, loser: any): ConflictDiffView {
  const leftLines = splitDiffLines(winner)
  const rightLines = splitDiffLines(loser)
  const leftLength = leftLines.length
  const rightLength = rightLines.length
  const lcs: number[][] = Array.from({ length: leftLength + 1 }, () =>
    Array(rightLength + 1).fill(0)
  )

  for (let i = leftLength - 1; i >= 0; i -= 1) {
    for (let j = rightLength - 1; j >= 0; j -= 1) {
      if (leftLines[i] === rightLines[j]) {
        lcs[i][j] = lcs[i + 1][j + 1] + 1
      } else {
        lcs[i][j] = Math.max(lcs[i + 1][j], lcs[i][j + 1])
      }
    }
  }

  const rows: DiffRow[] = []
  let i = 0
  let j = 0
  let leftBlock: string[] = []
  let rightBlock: string[] = []

  const flushBlocks = (): void => {
    if (leftBlock.length === 0 && rightBlock.length === 0) return
    alignChangedBlocks(leftBlock, rightBlock, rows)
    leftBlock = []
    rightBlock = []
  }

  while (i < leftLength || j < rightLength) {
    if (i < leftLength && j < rightLength && leftLines[i] === rightLines[j]) {
      flushBlocks()
      rows.push({
        left: createDiffSideLine(null, leftLines[i], 'equal'),
        right: createDiffSideLine(null, rightLines[j], 'equal')
      })
      i += 1
      j += 1
      continue
    }

    if (j >= rightLength || (i < leftLength && lcs[i + 1][j] >= lcs[i][j + 1])) {
      leftBlock.push(leftLines[i])
      i += 1
    } else {
      rightBlock.push(rightLines[j])
      j += 1
    }
  }
  flushBlocks()

  const numberedRows = numberDiffRows(rows)
  return {
    rows: numberedRows,
    changed: numberedRows.filter(
      (row) => row.left.type === 'changed' || row.right.type === 'changed'
    ).length,
    added: numberedRows.filter((row) => row.right.type === 'added').length,
    removed: numberedRows.filter((row) => row.left.type === 'removed').length
  }
}

function getConflictDiffView(conflict: any): ConflictDiffView {
  if (conflict && typeof conflict === 'object') {
    const cached = conflictDiffCache.get(conflict)
    if (cached) return cached
    const next = buildJsonSideBySideDiff(conflictDetail.value?.winner, conflict)
    conflictDiffCache.set(conflict, next)
    return next
  }
  return buildJsonSideBySideDiff(conflictDetail.value?.winner, conflict)
}

function getConflictDiffSummary(conflict: any): {
  changed: number
  added: number
  removed: number
} {
  const diff = getConflictDiffView(conflict)
  return {
    changed: diff.changed,
    added: diff.added,
    removed: diff.removed
  }
}

function shouldEmphasizeText(left: DiffSideLine, right: DiffSideLine): boolean {
  return (
    left.type === 'changed' && right.type === 'changed' && left.text.trim() !== right.text.trim()
  )
}

function splitComparableLine(line: string): { prefix: string; value: string } {
  const separatorIndex = line.indexOf(':')
  if (separatorIndex === -1) {
    return { prefix: '', value: line }
  }
  return {
    prefix: line.slice(0, separatorIndex + 1),
    value: line.slice(separatorIndex + 1)
  }
}

function getInlineParts(
  line: DiffSideLine,
  peer: DiffSideLine
): { prefix: string; value: string; changed: boolean } {
  if (!shouldEmphasizeText(line, peer)) {
    return { prefix: '', value: line.text, changed: false }
  }
  const current = splitComparableLine(line.text)
  const other = splitComparableLine(peer.text)
  if (current.prefix && current.prefix === other.prefix) {
    return { prefix: current.prefix, value: current.value, changed: true }
  }
  return { prefix: '', value: line.text, changed: true }
}

function lineClass(line: DiffSideLine): string {
  return `diff-line diff-line-${line.type}`
}

function sideLabel(type: DiffLineType): string {
  switch (type) {
    case 'added':
      return '+'
    case 'removed':
      return '-'
    case 'changed':
      return '~'
    default:
      return ''
  }
}

function summaryLabel(conflict: any): string {
  const summary = getConflictDiffSummary(conflict)
  return `修改 ${summary.changed} 行 · 新增 ${summary.added} 行 · 删除 ${summary.removed} 行`
}

/**
 * 保存当前服务的同步启停状态，并在未登录时阻止误开启。
 * @returns 配置保存和状态刷新完成后的 Promise。
 */
async function handleSyncToggle(): Promise<void> {
  try {
    if (!syncEnabled.value) {
      syncState.value = 'disconnected'
      await window.ztools.internal.syncStopAutoSync()
    }

    if (syncEnabled.value && !loggedIn.value) {
      warning(isPrivateMode.value ? '请先登录私有同步服务器' : '请先通过左下角登录 ZTools 账号')
      syncEnabled.value = false
      return
    }

    if (syncEnabled.value) {
      syncState.value = 'connecting'
    }

    const result = await window.ztools.internal.syncSaveConfig({
      provider: deploymentMode.value,
      enabled: syncEnabled.value,
      serverUrl: isPrivateMode.value
        ? normalizeSyncServerUrl(privateServerUrl.value || savedPrivateServerUrl.value)
        : ONLINE_SYNC_SERVER_URL,
      syncInterval: config.value.syncInterval
    })
    if (!result.success) {
      error(`保存失败：${result.error}`)
      syncEnabled.value = !syncEnabled.value
      await refreshSyncStatus()
    }
  } catch (err: any) {
    error(`操作失败：${err.message}`)
    syncEnabled.value = !syncEnabled.value
    await refreshSyncStatus()
  }
}

/**
 * 手动重新连接，并按当前状态提示用户操作结果。
 * @returns 启动同步或重新连接后的 Promise。
 */
async function syncNow(): Promise<void> {
  const reconnecting = subscriptionRequired.value
  try {
    const result = await window.ztools.internal.syncPerformSync()
    if (result.success) {
      success(reconnecting ? '正在尝试重新连接' : '已触发重新同步')
      setTimeout(() => {
        void refreshSyncStatus()
      }, 3000)
    } else {
      error(`同步失败：${result.error}`)
    }
  } catch (err: any) {
    error(`同步失败：${err.message}`)
  }
}

async function retryNow(): Promise<void> {
  try {
    const result = await window.ztools.internal.syncRetryNow()
    if (result.success) {
      success('已触发重试')
      await refreshSyncStatus()
    } else {
      error(`重试失败：${result.error}`)
    }
  } catch (err: any) {
    error(`重试失败：${err.message}`)
  }
}

// 强制全量推送
const forcePushing = ref(false)
async function forcePushAll(): Promise<void> {
  forcePushing.value = true
  try {
    const result = await window.ztools.internal.syncForcePushAll()
    if (result.success) {
      success('已触发全量推送，请等待完成')
      setTimeout(() => {
        void refreshSyncStatus()
      }, 5000)
    } else {
      error(`推送失败：${result.error}`)
    }
  } catch (err: any) {
    error(`推送失败：${err.message}`)
  } finally {
    forcePushing.value = false
  }
}

const resettingSyncState = ref(false)
/**
 * 重置当前服务的本地 checkpoint，并触发该目标重新同步本地快照。
 * @returns 操作和状态刷新完成后的 Promise。
 */
async function resetLocalSyncState(): Promise<void> {
  const confirmed = await confirm({
    title: '重置本机同步状态',
    message:
      '确定要重置当前服务的本机同步进度吗？这不会删除本地文档、附件或其他同步服务的进度；下次同步会重新上传当前数据。',
    type: 'warning',
    confirmText: '重置进度',
    cancelText: '取消'
  })
  if (!confirmed) return

  resettingSyncState.value = true
  try {
    const result = await window.ztools.internal.syncResetLocalSyncState()
    if (!result.success) {
      error(`重置失败：${result.error || '未知错误'}`)
      return
    }

    success(`已将 ${result.documentsQueued || 0} 个文档加入当前服务的同步队列`)
    await refreshSyncStatus()
  } catch (err: any) {
    error(`重置失败：${err.message}`)
  } finally {
    resettingSyncState.value = false
  }
}

// 轮询与延迟刷新（通过 VueUse 托管，卸载时自动清理定时器）
let stopSyncStatusListener: (() => void) | null = null
let pendingRefreshDelay = 120

const { start: startStatusRefreshTimer, stop: stopStatusRefreshTimer } = useTimeoutFn(
  () => {
    void refreshSyncStatus()
  },
  () => pendingRefreshDelay,
  { immediate: false }
)

const { resume: startStatePolling } = useIntervalFn(
  () => {
    scheduleStatusRefresh(0)
  },
  5000,
  { immediate: false }
)

/**
 * 按指定延迟合并并触发一次同步状态刷新。
 *
 * @param delay 延迟毫秒数，默认 120ms 用于防抖连续事件。
 * @returns 无返回值。
 */
function scheduleStatusRefresh(delay = 120): void {
  // 重置已有倒计时并按最新延迟重新安排刷新。
  stopStatusRefreshTimer()
  pendingRefreshDelay = delay
  startStatusRefreshTimer()
}

function bindSyncStatusListener(): void {
  if (typeof window.ztools.internal.onSyncStatusChanged !== 'function') return
  stopSyncStatusListener =
    window.ztools.internal.onSyncStatusChanged((payload = {}) => {
      if ('state' in payload) {
        syncState.value = payload.state || 'disconnected'
      }
      if ('retryStatus' in payload) {
        retryStatus.value = payload.retryStatus || null
      }
      if ('lastSyncTime' in payload) {
        config.value.lastSyncTime = payload.lastSyncTime || 0
      }
      if (payload.refresh !== false) {
        scheduleStatusRefresh()
      }
    }) || null
}

onMounted(() => {
  void refreshSyncStatus()
  bindSyncStatusListener()
  startStatePolling()
})

onActivated(() => {
  scheduleStatusRefresh(0)
})

onUnmounted(() => {
  stopSyncStatusListener?.()
})
</script>

<template>
  <div class="relative h-full overflow-hidden bg-[var(--z-canvas)]">
    <ZPageShell
      v-show="currentLevel === 'main'"
      title="数据同步"
      description="跨设备实时同步插件数据与系统配置"
      class="absolute inset-0"
    >
      <template #actions>
        <div class="header-toggle flex shrink-0 items-center gap-2">
          <span class="text-[12.5px] text-[var(--z-fg-secondary)]">
            {{ syncEnabled ? '已启用' : '已禁用' }}
          </span>
          <ZSwitch
            v-model="syncEnabled"
            :disabled="!loggedIn || deploymentSwitching || privateLogoutLoading"
            aria-label="开启同步"
            @change="handleSyncToggle"
          />
        </div>
      </template>

      <!-- 服务模式分段控制（受控 ZTabs，保留确认弹窗拦截与 data-testid） -->
      <template #toolbar>
        <ZTabs
          :model-value="deploymentMode"
          :items="deploymentModeTabs"
          aria-label="同步服务"
          @update:model-value="handleDeploymentTabChange"
        />
      </template>

      <ZCard padding="lg" :hoverable="false" data-testid="sync-service-settings">
        <div v-if="!isPrivateMode" class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-3 text-[12.5px]">
            <span class="font-medium text-[var(--z-fg)]">使用 ZTools 官方同步服务</span>
            <span class="text-[12px] text-[var(--z-fg-secondary)]">
              {{ loggedIn ? `当前账号：${loggedUser}` : '请通过左下角登录 ZTools 账号' }}
            </span>
          </div>
          <ZAlert tone="info" compact>
            <p class="m-0">
              官方同步将于
              <time datetime="2027-01-01" class="font-medium whitespace-nowrap text-[var(--z-fg)]"
                >2027 年 1 月 1 日</time
              >起收费，标准月费为
              <strong class="font-medium whitespace-nowrap text-[var(--z-fg)]"
                >20 Z 币（约 2 元）</strong
              >。
            </p>
            <p class="m-0">
              随着服务器开销增加，免费服务已难以持续。感谢你对 ZTools 的理解与支持。
            </p>
          </ZAlert>
          <OfficialSyncSubscription :key="loggedUser" :uid="loggedIn ? loggedUser : ''" />
        </div>

        <div
          v-else-if="privateSessionLoggedIn"
          class="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center"
          data-testid="private-sync-session"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:gap-10">
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <span class="text-[11.5px] text-[var(--z-fg-secondary)]">同步服务器</span>
              <span
                class="break-all font-mono text-[13px] leading-snug text-[var(--z-fg)]"
                data-testid="private-sync-current-server"
              >
                {{ savedPrivateServerUrl }}
              </span>
            </div>
            <div class="flex min-w-0 flex-col gap-1">
              <span class="text-[11.5px] text-[var(--z-fg-secondary)]">当前登录用户</span>
              <span
                class="break-all text-[13px] leading-snug text-[var(--z-fg)]"
                data-testid="private-sync-current-user"
              >
                {{ savedPrivateUsername }}
              </span>
            </div>
          </div>
          <ZButton
            variant="danger"
            size="sm"
            type="button"
            data-testid="private-sync-logout"
            class="shrink-0 self-end sm:self-center"
            :disabled="privateLogoutLoading"
            @click="handlePrivateLogout"
          >
            {{ privateLogoutLoading ? '注销中...' : '注销登录' }}
          </ZButton>
        </div>

        <form
          v-else
          class="grid grid-cols-1 items-end gap-3 sm:grid-cols-2"
          @submit.prevent="handlePrivateLogin"
        >
          <div class="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
            <label
              for="private-sync-server"
              class="text-[12px] font-medium text-[var(--z-fg-secondary)]"
            >
              服务器地址
            </label>
            <div class="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
              <ZInput
                id="private-sync-server"
                v-model.trim="privateServerUrl"
                data-testid="private-sync-server"
                inputmode="url"
                autocomplete="url"
                class="box-border font-mono text-[12.5px]"
                type="url"
                placeholder="https://sync.example.com"
                @input="markPrivateFormDirty"
              />
              <ZButton
                type="button"
                :disabled="privateConnectionTesting || !privateServerUrl"
                @click="handlePrivateConnectionTest"
              >
                {{ privateConnectionTesting ? '测试中...' : '测试连接' }}
              </ZButton>
            </div>
          </div>
          <div class="flex min-w-0 flex-col gap-1.5">
            <label
              for="private-sync-username"
              class="text-[12px] font-medium text-[var(--z-fg-secondary)]"
            >
              用户名
            </label>
            <ZInput
              id="private-sync-username"
              v-model.trim="privateUsername"
              data-testid="private-sync-username"
              autocomplete="username"
              class="box-border"
              type="text"
              placeholder="同步服务器账号"
              @input="markPrivateFormDirty"
            />
          </div>
          <div class="flex min-w-0 flex-col gap-1.5">
            <label
              for="private-sync-password"
              class="text-[12px] font-medium text-[var(--z-fg-secondary)]"
            >
              密码
            </label>
            <ZInput
              id="private-sync-password"
              v-model="privatePassword"
              data-testid="private-sync-password"
              autocomplete="current-password"
              class="box-border"
              type="password"
              placeholder="输入密码"
              @input="markPrivateFormDirty"
            />
          </div>
          <div class="flex min-h-[30px] items-center justify-end gap-3 sm:col-span-2">
            <span
              v-if="privateConnectionMessage"
              class="flex-1 text-[12px]"
              :class="
                privateConnectionSucceeded ? 'text-[var(--z-success)]' : 'text-[var(--z-danger)]'
              "
            >
              {{ privateConnectionMessage }}
            </span>
            <ZButton
              variant="solid"
              size="sm"
              type="submit"
              data-testid="private-sync-login"
              :disabled="privateLoginLoading"
            >
              {{ privateLoginLoading ? '登录中...' : '登录服务器' }}
            </ZButton>
          </div>
        </form>
      </ZCard>

      <!-- ==================== 同步状态与维护 ==================== -->
      <ZSettingGroup title="同步状态与操作">
        <template v-if="syncEnabled">
          <ZSettingRow label="同步状态">
            <template #badge>
              <span class="inline-flex items-center gap-1.5 text-[12px]">
                <span class="size-2 shrink-0 rounded-full" :style="{ background: stateColor }" />
                <span :style="{ color: stateColor }">{{ stateLabel }}</span>
              </span>
              <ZBadge v-if="unsyncedCount > 0" tone="warning" class="tabular-nums">
                {{ unsyncedCount }} 待同步
              </ZBadge>
              <ZBadge v-if="conflictCount > 0" tone="danger" class="tabular-nums">
                {{ conflictCount }} 冲突
              </ZBadge>
            </template>
            <ZButton
              variant="primary"
              size="sm"
              :disabled="!isConnected && !subscriptionRequired"
              @click="syncNow"
            >
              {{ subscriptionRequired ? '重新连接' : '立即同步' }}
            </ZButton>
          </ZSettingRow>

          <ZSettingRow label="最后同步">
            <span class="text-[13px] tabular-nums text-[var(--z-fg-secondary)]">
              {{ lastSyncTime }}
            </span>
          </ZSettingRow>

          <ZSettingRow label="待同步文档">
            <span class="text-[13px] tabular-nums text-[var(--z-fg-secondary)]">
              {{ unsyncedCount }} 个
            </span>
          </ZSettingRow>

          <ZSettingRow label="弱网重试" :description="retrySummary">
            <ZButton
              size="sm"
              :disabled="retryPendingTotal === 0 || subscriptionRequired"
              @click="retryNow"
            >
              立即重试
            </ZButton>
          </ZSettingRow>

          <ZSettingRow
            label="冲突文档"
            description="查看当前保留的冲突文档与 revisions"
            role="button"
            tabindex="0"
            class="cursor-pointer outline-none hover:bg-[var(--z-surface-hover)] focus-visible:shadow-[inset_0_0_0_2px_var(--z-accent)]"
            @click="openConflictList"
            @keydown.enter.prevent="openConflictList"
            @keydown.space.prevent="openConflictList"
          >
            <div class="flex items-center gap-1.5 text-[var(--z-fg-secondary)]">
              <span class="text-[13px] tabular-nums">{{ conflictCount }} 个</span>
              <ZIcon name="chevron-right" :size="14" />
            </div>
          </ZSettingRow>

          <ZSettingRow
            v-if="unsyncedCount > 0"
            label="全量推送"
            description="将本地所有数据强制推送到云端（首次同步或数据不一致时使用）"
          >
            <ZButton size="sm" :disabled="!isConnected || forcePushing" @click="forcePushAll">
              {{ forcePushing ? '推送中...' : '强制推送' }}
            </ZButton>
          </ZSettingRow>
        </template>

        <ZSettingRow
          label="重置同步状态"
          description="重置当前服务的本机进度，保留本地数据和其他服务的同步进度"
        >
          <ZButton
            variant="warning"
            size="sm"
            :disabled="!loggedIn || resettingSyncState"
            @click="resetLocalSyncState"
          >
            {{ resettingSyncState ? '重置中...' : '重置进度' }}
          </ZButton>
        </ZSettingRow>
      </ZSettingGroup>
    </ZPageShell>

    <Transition name="slide">
      <DetailPanel
        v-if="currentLevel === 'conflictList'"
        title="冲突文档"
        @back="closeConflictList"
      >
        <div class="mx-auto flex min-h-full w-full max-w-[840px] flex-col px-5 py-4">
          <ZEmpty
            v-if="conflictItems.length === 0"
            title="当前没有冲突文档"
            description="所有设备数据版本保持一致"
            class="min-h-[280px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
          />
          <div v-else class="flex flex-col gap-2.5">
            <ZCard
              v-for="item in conflictItems"
              :key="item.docId"
              clickable
              role="button"
              tabindex="0"
              padding="md"
              class="outline-none focus-visible:border-[var(--z-accent)] focus-visible:shadow-[0_0_0_2.5px_var(--z-accent-ring)]"
              @click="openConflictDetail(item.docId)"
              @keydown.enter.prevent="openConflictDetail(item.docId)"
              @keydown.space.prevent="openConflictDetail(item.docId)"
            >
              <div class="flex flex-col gap-1.5">
                <div class="font-mono text-[13.5px] font-semibold text-[var(--z-fg)]">
                  {{ item.docId }}
                </div>
                <div
                  class="flex flex-wrap items-center gap-2.5 text-[12px] text-[var(--z-fg-secondary)]"
                >
                  <span class="font-mono">当前 winner: {{ item.winningRev || '未知' }}</span>
                  <span class="tabular-nums">冲突 leaf: {{ item.conflictCount }}</span>
                  <ZBadge v-if="item.deleted" tone="danger">已删除</ZBadge>
                </div>
              </div>
            </ZCard>
          </div>
        </div>
      </DetailPanel>
    </Transition>

    <Transition name="slide">
      <DetailPanel
        v-if="currentLevel === 'conflictDetail'"
        :title="selectedConflictDocId || '冲突详情'"
        @back="closeConflictDetail"
      >
        <div class="mx-auto flex min-h-full w-full max-w-[980px] flex-col px-5 py-4">
          <ZEmpty
            v-if="!conflictDetail"
            title="暂无冲突详情"
            class="min-h-[280px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
          />
          <div v-else class="space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div class="space-y-1">
                <div class="text-[14px] font-semibold text-[var(--z-fg)]">版本对比</div>
                <div
                  class="flex flex-wrap items-center gap-2 text-[12px] text-[var(--z-fg-secondary)]"
                >
                  <span class="font-mono">Winner: {{ conflictDetail.winningRev || '未知' }}</span>
                  <ZBadge v-if="conflictDetail.deleted" tone="warning">
                    当前 winner 为 tombstone
                  </ZBadge>
                </div>
              </div>
              <ZButton
                variant="solid"
                size="sm"
                :disabled="!conflictDetail.winningRev"
                @click="handleResolveConflict(conflictDetail.winningRev!, 'winner')"
              >
                保留当前版本并解决冲突
              </ZButton>
            </div>

            <ZEmpty v-if="conflictDetail.conflicts.length === 0" title="暂无 loser leaf" />
            <div v-else class="flex flex-col gap-3">
              <ZCard
                v-for="(item, index) in conflictDetail.conflicts"
                :key="item._rev || index"
                padding="md"
                :hoverable="false"
              >
                <div class="mb-2.5 flex items-start justify-between gap-3">
                  <div class="space-y-1">
                    <div class="font-mono text-[13px] font-semibold text-[var(--z-fg)]">
                      Conflict: {{ item._rev || '未知' }}
                    </div>
                    <div
                      class="flex flex-wrap items-center gap-2 text-[12px] text-[var(--z-fg-secondary)]"
                    >
                      <span class="tabular-nums">{{ summaryLabel(item) }}</span>
                      <ZBadge v-if="item._deleted" tone="warning">tombstone</ZBadge>
                    </div>
                  </div>
                  <ZButton size="sm" @click="handleResolveConflict(item._rev)">
                    使用此版本
                  </ZButton>
                </div>

                <div class="side-by-side-diff">
                  <div class="diff-pane-header">
                    <div>Winner</div>
                    <div>Conflict</div>
                  </div>
                  <div class="diff-body select-text">
                    <div
                      v-for="(row, rowIndex) in getConflictDiffView(item).rows"
                      :key="`${item._rev || index}-${rowIndex}`"
                      class="diff-row"
                    >
                      <div :class="lineClass(row.left)">
                        <span class="diff-marker">{{ sideLabel(row.left.type) }}</span>
                        <span class="diff-line-no">{{ row.left.lineNo || '' }}</span>
                        <code>
                          <template v-if="getInlineParts(row.left, row.right).prefix">
                            {{ getInlineParts(row.left, row.right).prefix
                            }}<mark>{{ getInlineParts(row.left, row.right).value }}</mark>
                          </template>
                          <template v-else-if="getInlineParts(row.left, row.right).changed">
                            <mark>{{ getInlineParts(row.left, row.right).value }}</mark>
                          </template>
                          <template v-else>{{ row.left.text }}</template>
                        </code>
                      </div>
                      <div :class="lineClass(row.right)">
                        <span class="diff-marker">{{ sideLabel(row.right.type) }}</span>
                        <span class="diff-line-no">{{ row.right.lineNo || '' }}</span>
                        <code>
                          <template v-if="getInlineParts(row.right, row.left).prefix">
                            {{ getInlineParts(row.right, row.left).prefix
                            }}<mark>{{ getInlineParts(row.right, row.left).value }}</mark>
                          </template>
                          <template v-else-if="getInlineParts(row.right, row.left).changed">
                            <mark>{{ getInlineParts(row.right, row.left).value }}</mark>
                          </template>
                          <template v-else>{{ row.right.text }}</template>
                        </code>
                      </div>
                    </div>
                  </div>
                </div>
              </ZCard>
            </div>
          </div>
        </div>
      </DetailPanel>
    </Transition>
  </div>
</template>

<style scoped>
.side-by-side-diff {
  --diff-pane-min-width: 520px;
  overflow-x: auto;
  overflow-y: hidden;
  border: 1px solid var(--z-card-border);
  border-radius: 8px;
  background: var(--z-control);
}

.diff-pane-header {
  display: grid;
  grid-template-columns: minmax(var(--diff-pane-min-width), 1fr) minmax(
      var(--diff-pane-min-width),
      1fr
    );
  min-width: calc(var(--diff-pane-min-width) * 2);
  border-bottom: 1px solid var(--z-divider);
  background: var(--z-surface);
  color: var(--z-fg-secondary);
  font-size: 12px;
  font-weight: 600;
}

.diff-pane-header > div {
  padding: 8px 12px;
}

.diff-pane-header > div:first-child {
  border-right: 1px solid var(--z-divider);
}

.diff-body {
  font-family: var(--z-font-mono);
  font-size: 12px;
  line-height: 1.55;
}

.diff-row {
  display: grid;
  grid-template-columns: minmax(var(--diff-pane-min-width), 1fr) minmax(
      var(--diff-pane-min-width),
      1fr
    );
  min-width: calc(var(--diff-pane-min-width) * 2);
}

.diff-line {
  display: grid;
  grid-template-columns: 18px 42px minmax(0, 1fr);
  min-height: 22px;
  padding-right: 10px;
  white-space: pre;
}

.diff-line:first-child {
  border-right: 1px solid var(--z-divider);
}

.diff-marker,
.diff-line-no {
  user-select: none;
  -webkit-user-select: none;
  color: var(--z-fg-secondary);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.diff-marker {
  padding-right: 4px;
  font-weight: 700;
}

.diff-line-no {
  padding-right: 8px;
  opacity: 0.72;
}

.diff-line code {
  overflow: visible;
  color: var(--z-fg);
  font-family: inherit;
}

.diff-line mark {
  border-radius: 3px;
  background: color-mix(in srgb, var(--z-warning), transparent 70%);
  color: inherit;
}

.diff-line-changed {
  background: color-mix(in srgb, var(--z-warning), transparent 86%);
}

.diff-line-added {
  background: color-mix(in srgb, var(--z-success), transparent 84%);
}

.diff-line-added .diff-marker {
  color: var(--z-success);
}

.diff-line-removed {
  background: color-mix(in srgb, var(--z-danger), transparent 86%);
}

.diff-line-removed .diff-marker {
  color: var(--z-danger);
}

.diff-line-empty {
  background: color-mix(in srgb, var(--z-fg-secondary), transparent 94%);
}
</style>
