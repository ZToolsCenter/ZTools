import { computed, onMounted, onScopeDispose, ref, watch, type ComputedRef, type Ref } from 'vue'
import type { useWindowStore } from '@renderer/stores/windowStore'

type PluginUpdateStatus = 'idle' | 'available' | 'upgrading' | 'error'
type PluginMarketDownloadProgress = Parameters<
  Parameters<Window['ztools']['pluginUpdates']['onProgress']>[0]
>[0]

interface PluginUpgrade {
  hasPluginUpdate: ComputedRef<boolean>
  pluginUpdateStatus: Ref<PluginUpdateStatus>
  pluginUpgradeActionText: ComputedRef<string>
  pluginUpgradeTitle: ComputedRef<string>
  handleOpenPluginMarket: () => Promise<void>
  handleUpgradePlugin: () => Promise<void>
}

/**
 * 检查当前插件的市场版本，并管理升级进度与失败反馈。
 * @param windowStore 提供当前插件的窗口状态。
 * @param showErrorToast 向宿主发布错误提示的函数。
 * @returns 模板所需的更新状态、文案和操作。
 */
export function useSearchBoxPluginUpgrade(
  windowStore: Pick<ReturnType<typeof useWindowStore>, 'currentPlugin'>,
  showErrorToast: (message: string) => void
): PluginUpgrade {
  const pluginUpdateStatus = ref<PluginUpdateStatus>('idle')
  const pluginUpdateName = ref('')
  const pluginCurrentVersion = ref('')
  const pluginLatestVersion = ref('')
  const pluginUpgradeProgress = ref<number | null>(null)
  const pluginUpgradeError = ref('')
  let pluginUpdateRequestSequence = 0
  let pluginUpgradeSequence = 0
  let disposed = false

  const hasPluginUpdate = computed(
    () =>
      !!windowStore.currentPlugin &&
      pluginUpdateName.value === windowStore.currentPlugin.name &&
      pluginUpdateStatus.value !== 'idle'
  )
  const pluginUpgradeActionText = computed(() => {
    if (pluginUpdateStatus.value === 'error') return '重试升级'
    if (pluginUpdateStatus.value !== 'upgrading') return '立即升级'
    if (pluginUpgradeProgress.value != null) {
      return `升级 ${Math.round(pluginUpgradeProgress.value)}%`
    }
    return '正在安装'
  })
  const pluginUpgradeTitle = computed(() => {
    if (pluginUpgradeError.value) return pluginUpgradeError.value
    return `发现新版本 ${pluginLatestVersion.value}，当前版本 ${pluginCurrentVersion.value}`
  })
  let cleanupProgressListener: (() => void) | undefined

  /**
   * 检查当前展示的插件是否与发起异步操作时的插件身份一致。
   * @param name 发起操作时的插件名称。
   * @param path 发起操作时的插件路径。
   * @returns 当前插件名称与路径均匹配时为 true。
   */
  function isSameCurrentPlugin(name: string, path: string): boolean {
    return windowStore.currentPlugin?.name === name && windowStore.currentPlugin?.path === path
  }

  /**
   * 检查异步版本查询结果是否仍属于当前插件及当前检查轮次。
   * @param requestSequence 发起操作时的检查序号。
   * @param name 发起操作时的插件名称。
   * @param path 发起操作时的插件路径。
   * @returns 结果仍可发布到当前升级控件时为 true。
   */
  function isCurrentPluginRequest(requestSequence: number, name: string, path: string): boolean {
    return (
      !disposed &&
      requestSequence === pluginUpdateRequestSequence &&
      isSameCurrentPlugin(name, path)
    )
  }

  /**
   * 清空当前插件的更新展示状态。
   * @returns 无返回值
   */
  function resetPluginUpdateState(): void {
    // 刷新目标前清除上一插件的版本、进度和错误提示。
    pluginUpdateStatus.value = 'idle'
    pluginUpdateName.value = ''
    pluginCurrentVersion.value = ''
    pluginLatestVersion.value = ''
    pluginUpgradeProgress.value = null
    pluginUpgradeError.value = ''
  }

  /**
   * 异步检查当前插件的市场版本，并丢弃插件切换后到达的过期响应。
   * @returns 检查完成后结束的 Promise
   */
  async function checkCurrentPluginUpdate(): Promise<void> {
    // 记录本次检查的目标，避免同名插件切换路径后收到旧结果。
    const plugin = windowStore.currentPlugin
    const requestSequence = ++pluginUpdateRequestSequence
    resetPluginUpdateState()
    if (!plugin) return

    try {
      const result = await window.ztools.pluginUpdates.check(plugin.name, plugin.path)
      // 插件切换后不允许旧请求覆盖新插件的界面状态。
      if (!isCurrentPluginRequest(requestSequence, plugin.name, plugin.path)) {
        return
      }
      if (!result.success || !result.updateAvailable || !result.latestVersion) return

      pluginUpdateName.value = plugin.name
      pluginCurrentVersion.value = result.currentVersion || ''
      pluginLatestVersion.value = result.latestVersion
      pluginUpdateStatus.value = 'available'
    } catch (error: unknown) {
      // 更新检查失败不应干扰插件正常打开，只保留调试日志。
      console.debug('[PluginUpdate] 检查更新失败:', error)
    }
  }

  /**
   * 打开当前插件对应的市场详情页。
   *
   * @returns 操作完成后结束的 Promise。
   */
  async function handleOpenPluginMarket(): Promise<void> {
    const pluginName = pluginUpdateName.value
    if (!pluginName || pluginUpdateStatus.value === 'upgrading') return

    try {
      const result = await window.ztools.pluginUpdates.openMarket(pluginName)
      if (!result.success) {
        showErrorToast(`打开插件市场失败: ${result.error || '未知错误'}`)
      }
    } catch (error: unknown) {
      showErrorToast(`打开插件市场失败: ${error instanceof Error ? error.message : '未知错误'}`)
    }
  }

  /**
   * 在同插件恢复后仍归属本次升级时，发布失败态并阻止自动恢复查询覆盖错误提示。
   * @param upgradeSequence 发起本次升级时的序号。
   * @param pluginName 发起本次升级时的插件名称。
   * @param pluginPath 发起本次升级时的插件路径。
   * @param currentVersion 发起本次升级时记录的当前版本。
   * @param latestVersion 发起本次升级时记录的目标版本。
   * @param errorMessage 需要展示给用户的失败原因。
   * @returns 无返回值。
   */
  function applyUpgradeFailure(
    upgradeSequence: number,
    pluginName: string,
    pluginPath: string,
    currentVersion: string,
    latestVersion: string,
    errorMessage: string
  ): void {
    // 卸载、已有更新的升级操作或已切换至其他插件时，忽略过时失败结果。
    if (
      disposed ||
      upgradeSequence !== pluginUpgradeSequence ||
      !isSameCurrentPlugin(pluginName, pluginPath)
    ) {
      return
    }
    // 宿主失败回滚重开同插件会触发新一轮版本查询，推进检查序号以防其覆盖失败态。
    pluginUpdateRequestSequence++
    pluginUpdateName.value = pluginName
    pluginCurrentVersion.value = pluginCurrentVersion.value || currentVersion
    pluginLatestVersion.value = pluginLatestVersion.value || latestVersion
    pluginUpgradeProgress.value = null
    pluginUpdateStatus.value = 'error'
    pluginUpgradeError.value = errorMessage
    showErrorToast(`插件升级失败: ${errorMessage}`)
  }

  /**
   * 立即下载并安装当前插件的市场最新版本。
   *
   * @returns 升级完成后结束的 Promise。
   */
  async function handleUpgradePlugin(): Promise<void> {
    const pluginName = pluginUpdateName.value
    const pluginPath = windowStore.currentPlugin?.path
    if (!pluginName || !pluginPath || pluginUpdateStatus.value === 'upgrading') return

    const requestSequence = pluginUpdateRequestSequence
    const upgradeSequence = ++pluginUpgradeSequence
    const currentVersionSnapshot = pluginCurrentVersion.value
    const latestVersionSnapshot = pluginLatestVersion.value
    // 安装器会先准备新实体，发布前才停止当前插件。
    pluginUpdateStatus.value = 'upgrading'
    pluginUpgradeProgress.value = null
    pluginUpgradeError.value = ''
    try {
      const result = await window.ztools.pluginUpdates.upgrade(pluginName, pluginPath)
      if (!result.success) {
        applyUpgradeFailure(
          upgradeSequence,
          pluginName,
          pluginPath,
          currentVersionSnapshot,
          latestVersionSnapshot,
          result.error || '升级失败'
        )
      } else if (
        upgradeSequence === pluginUpgradeSequence &&
        isCurrentPluginRequest(requestSequence, pluginName, pluginPath)
      ) {
        resetPluginUpdateState()
      }
    } catch (error: unknown) {
      applyUpgradeFailure(
        upgradeSequence,
        pluginName,
        pluginPath,
        currentVersionSnapshot,
        latestVersionSnapshot,
        error instanceof Error ? error.message : '升级失败'
      )
    }
  }

  /**
   * 将主进程发送的市场下载进度同步到当前升级控件。
   * @param payload 下载或安装阶段的进度数据
   * @returns 无返回值
   */
  function handlePluginUpgradeProgress(payload: PluginMarketDownloadProgress): void {
    if (payload.pluginName !== pluginUpdateName.value) return

    if (payload.status === 'downloading') {
      pluginUpgradeProgress.value = payload.progress
    } else if (payload.status === 'installing') {
      pluginUpgradeProgress.value = null
    } else if (payload.status === 'error' || payload.status === 'cancelled') {
      pluginUpdateStatus.value = 'error'
      pluginUpgradeError.value =
        payload.error || (payload.status === 'cancelled' ? '升级已取消' : '升级失败')
    }
  }

  watch(() => windowStore.currentPlugin, checkCurrentPluginUpdate)
  onMounted(() => {
    // 先订阅当前窗口的升级进度，再检查初始插件版本。
    cleanupProgressListener = window.ztools.pluginUpdates.onProgress(handlePluginUpgradeProgress)
    void checkCurrentPluginUpdate()
  })
  onScopeDispose(() => {
    // 使仍在途中的查询和安装结果失效，并移除进度监听。
    disposed = true
    pluginUpdateRequestSequence++
    pluginUpgradeSequence++
    cleanupProgressListener?.()
    cleanupProgressListener = undefined
  })

  return {
    hasPluginUpdate,
    pluginUpdateStatus,
    pluginUpgradeActionText,
    pluginUpgradeTitle,
    handleOpenPluginMarket,
    handleUpgradePlugin
  }
}
