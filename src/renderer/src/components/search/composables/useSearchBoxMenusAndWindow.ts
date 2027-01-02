import { computed, onMounted, onScopeDispose, type ComputedRef, type Ref } from 'vue'
import type { AiRequestStatusChange } from '@shared/aiRequestStatus'
import type { GlassContextMenuItem } from '@shared/contextMenu'
import { normalizeConfigList } from '@shared/pluginSettings'
import {
  resolveMainPushMenuState,
  toggleMainPushSetting
} from '@renderer/composables/useMainPushSetting'
import type { useWindowStore } from '@renderer/stores/windowStore'

interface MenusAndWindow {
  handleMouseDown: (event: MouseEvent) => Promise<void>
  handleDoubleClick: () => Promise<void>
  handleSettingsClick: () => Promise<void>
  updateActionTitle: ComputedRef<string>
  handleUpdateClick: () => Promise<void>
  handleDismissUpdateNotification: () => void
}

/**
 * 管理搜索框顶部栏的窗口拖动、操作菜单和主程序更新操作。
 * @param props 提供当前视图的组件属性。
 * @param windowStore 提供插件、AI 状态与主程序更新操作的窗口状态。
 * @param inputRef 拖动结束后恢复焦点的搜索输入框。
 * @param platform 当前运行平台，用于显示菜单快捷键。
 * @param showErrorToast 向宿主发布错误提示的函数。
 * @returns 模板所需的顶部栏事件处理函数与更新提示。
 */
export function useSearchBoxMenusAndWindow(
  props: { currentView?: string },
  windowStore: Pick<
    ReturnType<typeof useWindowStore>,
    'currentPlugin' | 'setAiRequestStatus' | 'availableUpdateInfo' | 'dismissUpdateNotification'
  >,
  inputRef: Ref<HTMLInputElement | undefined>,
  platform: string,
  showErrorToast: (message: string) => void
): MenusAndWindow {
  let isDragging = false
  let dragReady = false
  let dragSequence = 0
  let offsetX = 0
  let offsetY = 0
  let dragRafId: number | null = null
  let pendingDragPosition: { x: number; y: number } | null = null
  let lastSentDragPosition: { x: number; y: number } | null = null
  let cleanupContextMenuListener: (() => void) | undefined
  let cleanupAiStatusListener: (() => void) | undefined

  /**
   * 取消尚未执行的拖动帧回调并清理坐标节流缓存。
   * @returns 无返回值。
   */
  function clearDragThrottle(): void {
    if (dragRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(dragRafId)
    }
    dragRafId = null
    pendingDragPosition = null
    lastSentDragPosition = null
  }

  /**
   * 发送拖动坐标并在高回报率鼠标下按显示帧率合并中间移动，减少 Windows 亚克力拖动卡顿。
   * @param x 目标窗口横坐标。
   * @param y 目标窗口纵坐标。
   * @returns 无返回值。
   */
  function scheduleWindowDragPosition(x: number, y: number): void {
    const roundedX = Math.round(x)
    const roundedY = Math.round(y)

    // 当前没有挂起的帧节流窗口时立即发送，兼顾首帧跟手与同步测试语义。
    if (dragRafId === null) {
      if (
        !lastSentDragPosition ||
        lastSentDragPosition.x !== roundedX ||
        lastSentDragPosition.y !== roundedY
      ) {
        lastSentDragPosition = { x: roundedX, y: roundedY }
        window.ztools.setWindowPosition(roundedX, roundedY)
      }
      if (typeof requestAnimationFrame !== 'function') return

      dragRafId = requestAnimationFrame(() => {
        dragRafId = null
        if (!isDragging || !pendingDragPosition) return
        const next = pendingDragPosition
        pendingDragPosition = null
        if (
          !lastSentDragPosition ||
          lastSentDragPosition.x !== next.x ||
          lastSentDragPosition.y !== next.y
        ) {
          lastSentDragPosition = next
          window.ztools.setWindowPosition(next.x, next.y)
        }
      })
      return
    }

    // 同一渲染帧内后续鼠标事件只保留最新位置，待下一帧统一提交。
    pendingDragPosition = { x: roundedX, y: roundedY }
  }

  /**
   * 生成主程序更新提示按钮的悬停说明文案。
   * @returns 包含目标版本号（若可用）的更新提示文本
   */
  const updateActionTitle = computed(() => {
    const version = windowStore.availableUpdateInfo.version?.trim()
    if (!version) return '发现新版本，点击更新'
    // 统一版本号前缀展示，避免重复拼接 v。
    const normalizedVersion =
      version.startsWith('v') || version.startsWith('V') ? version : `v${version}`
    return `发现新版本 ${normalizedVersion}，点击更新`
  })

  /**
   * 更新拖动中的窗口位置，或者在松键事件丢失时结束拖动。
   * @param event 文档的鼠标移动事件。
   * @returns 无返回值。
   */
  function onDragMove(event: MouseEvent): void {
    // 鼠标已松开时主动停止，防止窗口继续跟随指针。
    if (event.buttons === 0) {
      cancelDrag()
      return
    }
    if (!isDragging) return
    scheduleWindowDragPosition(event.screenX - offsetX, event.screenY - offsetY)
  }

  /**
   * 结束窗口拖动并按点击位置恢复搜索框焦点。
   * @param event 文档的鼠标松键事件。
   * @returns 无返回值。
   */
  function onDragEnd(event: MouseEvent): void {
    if (!isDragging && !dragReady) return
    cancelDrag()

    // 避免从原生文本选择和右侧操作栏抢走焦点。
    const target = event.target as HTMLElement
    if (!target.closest('input') && !target.closest('.search-actions')) {
      inputRef.value?.focus()
    }
  }

  /**
   * 在文档隐藏时结束拖动，避免窗口收起后漏收鼠标松键事件。
   * @returns 无返回值。
   */
  function onDragVisibilityChange(): void {
    if (document.hidden) cancelDrag()
  }

  /**
   * 取消拖动准备或活动拖动，释放拖动监听和已持有的窗口尺寸锁。
   * @returns 无返回值。
   */
  function cancelDrag(): void {
    const wasDragging = isDragging
    // 让尚未返回的窗口坐标查询失效，并清理拖动节流帧。
    isDragging = false
    dragReady = false
    dragSequence++
    clearDragThrottle()
    document.removeEventListener('mousemove', onDragMove)
    document.removeEventListener('mouseup', onDragEnd)
    document.removeEventListener('pointercancel', cancelDrag)
    document.removeEventListener('visibilitychange', onDragVisibilityChange)
    window.removeEventListener('blur', cancelDrag)
    if (wasDragging) window.ztools.setWindowSizeLock(false)
  }

  /**
   * 在搜索框顶部栏按下鼠标后准备窗口拖动。
   * @param event 顶部栏的鼠标按下事件。
   * @returns 窗口坐标读取并完成拖动准备后结束的 Promise。
   * @throws 无法读取窗口坐标或设置尺寸锁时抛出原始错误。
   */
  async function handleMouseDown(event: MouseEvent): Promise<void> {
    const target = event.target as HTMLElement
    if (target === inputRef.value || target.closest('.search-actions')) return

    // 同步注册监听器，覆盖坐标查询期间的松键、失焦和隐藏。
    const sequence = ++dragSequence
    dragReady = true
    document.addEventListener('mousemove', onDragMove)
    document.addEventListener('mouseup', onDragEnd)
    document.addEventListener('pointercancel', cancelDrag)
    document.addEventListener('visibilitychange', onDragVisibilityChange)
    window.addEventListener('blur', cancelDrag)

    try {
      const { x, y } = await window.ztools.getWindowPosition()
      // 松键、二次按下或卸载后，旧坐标不能启动拖动。
      if (sequence !== dragSequence) return

      offsetX = event.screenX - x
      offsetY = event.screenY - y
      isDragging = true
      window.ztools.setWindowSizeLock(true)
    } catch (error) {
      if (sequence === dragSequence) cancelDrag()
      throw error
    }
  }

  /**
   * 获取当前打开插件的有效名称。
   * @returns 当前插件名称，未打开插件时返回 null。
   */
  function getCurrentPluginName(): string | null {
    return windowStore.currentPlugin?.name ?? null
  }

  /**
   * 切换当前插件在指定行为设置中的选中状态。
   * @param key 要修改的数据库设置键。
   * @returns 配置保存后结束的 Promise。
   * @throws 数据库写入失败时抛出错误。
   */
  async function toggleCurrentPluginVariantSetting(
    key: 'out-kill-plugin' | 'auto-detach-plugin' | 'auto-start-plugin'
  ): Promise<void> {
    const currentPluginName = getCurrentPluginName()
    if (!currentPluginName) {
      return
    }

    let currentList: string[] = []
    try {
      const data = await window.ztools.dbGet(key)
      currentList = normalizeConfigList(data)
    } catch (error) {
      console.debug(`未找到 ${key} 配置`, error)
    }

    // 在同一份配置中保留其他插件的选项。
    const nextList = currentList.includes(currentPluginName)
      ? currentList.filter((n) => n !== currentPluginName)
      : [...currentList, currentPluginName]
    await window.ztools.dbPut(key, nextList)
    console.log(`已更新 ${key} 配置:`, nextList)
  }

  /**
   * 执行菜单窗口派发的当前插件操作。
   * @param command 选中的菜单命令标识。
   * @returns 插件操作完成后结束的 Promise。
   * @throws 打开开发者工具的 IPC 请求被拒绝时抛出原始错误。
   */
  async function handleContextMenuCommand(command: string): Promise<void> {
    if (command === 'open-devtools') {
      const result = await window.ztools.openPluginDevTools()
      if (!result.success && result.error) {
        showErrorToast(result.error)
      }
    } else if (command === 'kill-plugin') {
      try {
        // 调用新接口：仅终止主窗口当前插件并返回搜索页面
        const result = await window.ztools.killPluginAndReturn(windowStore.currentPlugin!.path, {
          mainWindowOnly: true
        })
        if (!result.success) {
          showErrorToast(`终止插件失败: ${result.error}`)
        }
      } catch (error: any) {
        console.error('终止插件失败:', error)
        showErrorToast(`终止插件失败: ${error.message || '未知错误'}`)
      }
    } else if (command === 'detach-plugin') {
      try {
        const result = await window.ztools.detachPlugin()
        if (!result.success) {
          showErrorToast(`分离插件失败: ${result.error}`)
        }
      } catch (error: any) {
        console.error('分离插件失败:', error)
        showErrorToast(`分离插件失败: ${error.message || '未知错误'}`)
      }
    } else if (command === 'toggle-auto-kill') {
      try {
        await toggleCurrentPluginVariantSetting('out-kill-plugin')
      } catch (error: any) {
        console.error('切换自动结束配置失败:', error)
        showErrorToast(`操作失败: ${error.message || '未知错误'}`)
      }
    } else if (command === 'toggle-auto-detach') {
      try {
        await toggleCurrentPluginVariantSetting('auto-detach-plugin')
      } catch (error: any) {
        console.error('切换自动分离配置失败:', error)
        showErrorToast(`操作失败: ${error.message || '未知错误'}`)
      }
    } else if (command === 'toggle-auto-start') {
      try {
        await toggleCurrentPluginVariantSetting('auto-start-plugin')
      } catch (error: any) {
        console.error('切换跟随启动配置失败:', error)
        showErrorToast(`操作失败: ${error.message || '未知错误'}`)
      }
    } else if (command === 'toggle-main-push') {
      try {
        await toggleMainPushSetting(getCurrentPluginName())
      } catch (error: any) {
        console.error('切换搜索栏推送配置失败:', error)
        showErrorToast(`操作失败: ${error.message || '未知错误'}`)
      }
    }
  }

  /**
   * 在插件视图内双击顶部栏时请求分离插件。
   * @returns 分离请求结束后结束的 Promise。
   */
  async function handleDoubleClick(): Promise<void> {
    // 只在插件模式下响应双击事件
    if (props.currentView === 'plugin' && windowStore.currentPlugin) {
      console.log('双击搜索框，触发插件分离')
      try {
        const result = await window.ztools.detachPlugin()
        if (!result.success) {
          console.error('分离插件失败:', result.error)
        }
      } catch (error: any) {
        console.error('分离插件失败:', error)
      }
    }
  }

  /**
   * 显示当前插件的操作菜单，或从搜索页打开应用设置。
   * @returns 菜单关闭或设置调度后结束的 Promise。
   * @throws 加载插件设置或显示菜单的请求被拒绝时抛出错误。
   */
  async function handleSettingsClick(): Promise<void> {
    console.log('点击设置按钮:', {
      currentView: props.currentView,
      currentPlugin: windowStore.currentPlugin
    })

    // 只有在插件视图真正显示时才显示插件菜单
    if (props.currentView === 'plugin' && windowStore.currentPlugin) {
      console.log('显示插件菜单')

      // 从数据库读取配置
      let outKillPlugins: string[] = []
      let autoDetachPlugins: string[] = []
      let autoStartPlugins: string[] = []
      try {
        const killData = await window.ztools.dbGet('out-kill-plugin')
        outKillPlugins = normalizeConfigList(killData)
        const detachData = await window.ztools.dbGet('auto-detach-plugin')
        autoDetachPlugins = normalizeConfigList(detachData)
        const startData = await window.ztools.dbGet('auto-start-plugin')
        autoStartPlugins = normalizeConfigList(startData)
      } catch (error) {
        console.log('读取配置失败（可能不存在）:', error)
      }

      // 检查当前插件是否在列表中
      const currentPluginName = getCurrentPluginName()
      const isAutoKill = !!currentPluginName && outKillPlugins.includes(currentPluginName)
      const isAutoDetach = !!currentPluginName && autoDetachPlugins.includes(currentPluginName)
      const isAutoStart = !!currentPluginName && autoStartPlugins.includes(currentPluginName)
      const mainPushState = await resolveMainPushMenuState(currentPluginName)

      // 根据平台显示不同的快捷键
      const detachShortcut = platform === 'darwin' ? '⌘+D' : 'Ctrl+D'
      const killShortcut = platform === 'darwin' ? '⌘+Q' : 'Ctrl+Q'

      const menuItems: GlassContextMenuItem[] = [
        {
          id: 'detach-plugin',
          label: '分离到独立窗口',
          icon: 'external-link',
          shortcut: detachShortcut
        },
        ...(windowStore.currentPlugin.sourceType === 'closed_source'
          ? []
          : [{ id: 'open-devtools', label: '打开开发者工具', icon: 'terminal' }]),
        {
          label: '插件设置',
          icon: 'settings',
          submenu: [
            ...(mainPushState.supported
              ? [
                  {
                    id: 'toggle-main-push',
                    label: '搜索栏推送',
                    type: 'checkbox' as const,
                    checked: mainPushState.enabled
                  }
                ]
              : []),
            {
              id: 'toggle-auto-kill',
              label: '退出到后台立即结束运行',
              type: 'checkbox',
              checked: isAutoKill
            },
            {
              id: 'toggle-auto-detach',
              label: '自动分离为独立窗口',
              type: 'checkbox',
              checked: isAutoDetach
            },
            {
              id: 'toggle-auto-start',
              label: '跟随主程序同时启动运行',
              type: 'checkbox',
              checked: isAutoStart
            }
          ]
        },
        {
          id: 'kill-plugin',
          label: '结束运行',
          icon: 'stop',
          shortcut: killShortcut,
          danger: true,
          separatorBefore: true
        }
      ]

      // 将菜单交给现有的宿主菜单窗口显示。
      await window.ztools.showContextMenu(menuItems)
    } else {
      // 否则打开设置插件
      console.log('打开设置插件')
      window.ztools.openSettings()
    }
  }

  /**
   * 打开主程序更新向导窗口，失败时通过全局 Toast 反馈错误。
   *
   * @returns 打开更新窗口请求结束后结束的 Promise。
   */
  async function handleUpdateClick(): Promise<void> {
    try {
      const result = await window.ztools.updater.showUpdateWindow()
      if (!result.success) {
        showErrorToast(`打开更新窗口失败: ${result.error}`)
      }
    } catch (error: any) {
      console.error('打开更新窗口失败:', error)
      showErrorToast(`打开更新窗口失败: ${error.message || '未知错误'}`)
    }
  }

  /**
   * 关闭当前版本的更新提示，关闭状态仅在本次应用运行期间有效。
   * @returns 无返回值
   */
  function handleDismissUpdateNotification(): void {
    windowStore.dismissUpdateNotification()
  }

  onMounted(() => {
    // 使用同一 AI 状态频道的可取消订阅，避免搜索框重挂载时累积 IPC 回调。
    cleanupAiStatusListener = window.electron.ipcRenderer.on(
      'ai-status-changed',
      (change: AiRequestStatusChange) => windowStore.setAiRequestStatus(change)
    )
    cleanupContextMenuListener = window.ztools.onContextMenuCommand(handleContextMenuCommand)
  })
  onScopeDispose(() => {
    // 即使在鼠标松开前卸载，也必须释放拖动监听及窗口尺寸锁。
    if (dragReady || isDragging) cancelDrag()
    cleanupContextMenuListener?.()
    cleanupAiStatusListener?.()
    cleanupContextMenuListener = undefined
    cleanupAiStatusListener = undefined
  })

  return {
    handleMouseDown,
    handleDoubleClick,
    handleSettingsClick,
    updateActionTitle,
    handleUpdateClick,
    handleDismissUpdateNotification
  }
}
