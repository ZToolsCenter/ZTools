<template>
  <ZTooltipProvider>
    <div class="window-blur-layer" aria-hidden="true"></div>
    <div class="window-tint-layer" aria-hidden="true"></div>
    <div
      class="app-container relative z-[2] flex w-full flex-col overflow-hidden outline-none"
      :class="{
        'app-container__plugin rounded-none': currentView === ViewMode.Plugin,
        'rounded-[8px]': currentView !== ViewMode.Plugin,
        'has-search-wallpaper': hasSearchWallpaper
      }"
    >
      <div
        v-if="hasSearchWallpaper"
        class="search-wallpaper-layer pointer-events-none absolute z-0 bg-cover bg-center bg-no-repeat select-none"
        :style="searchWallpaperStyle"
      ></div>
      <div class="search-window relative z-[1] flex size-full flex-col" :inert="appearanceOpen">
        <div class="search-box-wrapper shrink-0">
          <SearchBox
            ref="searchBoxRef"
            v-model:pasted-image="pastedImageData"
            v-model:pasted-files="pastedFilesData"
            v-model:pasted-text="pastedTextData"
            :model-value="searchQuery"
            :current-view="currentView"
            @update:model-value="handleSearchQueryChange"
            @composing="handleComposing"
            @arrow-keydown="handleArrowKeydown"
            @close-plugin="handleClosePlugin"
          />
        </div>

        <!-- 搜索结果组件 -->
        <SearchResults
          v-if="currentView === ViewMode.Search"
          ref="searchResultsRef"
          :search-query="searchQuery"
          :pasted-image="pastedImageData"
          :pasted-files="pastedFilesData"
          :pasted-text="pastedTextData"
          @height-changed="updateWindowHeight"
          @focus-input="handleFocusInput"
          @restore-match="handleRestoreMatch"
          @edit-appearance="editAppearance"
        />

        <!-- 插件占位区域 -->
        <div
          v-if="currentView === ViewMode.Plugin"
          class="plugin-placeholder flex-1 bg-transparent select-none [-webkit-app-region:no-drag]"
        >
          <!-- 插件内容由 BrowserView 渲染，这里只是占位 -->
        </div>
      </div>
    </div>
  </ZTooltipProvider>
</template>

<script setup lang="ts">
import ZTooltipProvider from '@ui/components/ZTooltipProvider.vue'
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import SearchBox from './components/search/SearchBox.vue'
import SearchResults from './components/search/SearchResults.vue'
import { useCommandDataStore, type Command } from './stores/commandDataStore'
import {
  getCommandAppearance,
  saveCommandAppearance,
  useCommandAppearances
} from './stores/commandAppearances'
import { useWindowStore } from './stores/windowStore'
import {
  NavDirectionKey,
  convertToElectronKeyboardEvent,
  readModifiers
} from '@renderer/utils/convertKeyboardEvent'
import { createModifierForwarder } from '@renderer/utils/modifierForwarding'
import type { FloatingDialogClosed, FloatingDialogSubmit } from '@shared/floatingDialog'
import type { MainSearchInput } from '@shared/mainSearch'

// FileItem 接口（从剪贴板管理器返回的格式）
interface FileItem {
  path: string
  name: string
  isDirectory: boolean
}

enum ViewMode {
  Search = 'search',
  Plugin = 'plugin'
}

const windowStore = useWindowStore()
const commandDataStore = useCommandDataStore()

const searchQuery = ref('')
const isComposing = ref(false)
const currentView = ref<ViewMode>(ViewMode.Search)
let searchFocusVersion = 0
const searchBoxRef = ref<{ focus: () => void; selectAll: () => void } | null>(null)
const searchResultsRef = ref<{
  handleKeydown: (e: KeyboardEvent) => void
  handleListQuickLaunchKeydown: (event: KeyboardEvent) => boolean
  handleListQuickLaunchKeyup: (event: KeyboardEvent) => void
  resetSelection: () => void
  resetCollapseState: () => void
} | null>(null)
let removeAutoCheckUpdateChangedListener: (() => void) | null = null
let removeSearchWallpaperListener: (() => void) | null = null
let removeSearchPreferencesListener: (() => void) | null = null
let removeCompactMainWindowHeaderListener: (() => void) | null = null
let removeHideMainWindowOnPluginEscListener: (() => void) | null = null

// 子输入框持有焦点时，把修饰键按下与抬起同步给插件，使插件能监听 Shift/Ctrl/Alt/Meta。
const modifierForwarder = createModifierForwarder(
  (event) => window.ztools.sendInputEvent(event),
  () => currentView.value === ViewMode.Plugin && Boolean(windowStore.currentPlugin)
)

/**
 * 判断键盘事件是否来自子输入框。
 * @param event 键盘事件对象。
 * @returns 事件目标为子输入框时返回 true。
 */
function isSubInputEventTarget(event: KeyboardEvent): boolean {
  return event.target instanceof HTMLInputElement && event.target.classList.contains('search-input')
}

// 粘贴的图片数据
const pastedImageData = ref<string | null>(null)
// 粘贴的文件数据
const pastedFilesData = ref<FileItem[] | null>(null)
// 粘贴的文本数据
const pastedTextData = ref<string | null>(null)

const hasSearchWallpaper = computed(
  () => currentView.value === ViewMode.Search && windowStore.searchWallpaper !== null
)
const searchWallpaperStyle = computed(() => {
  const wallpaper = windowStore.searchWallpaper
  if (!wallpaper) return {}

  // 扩大图片层覆盖范围，避免 filter blur 在窗口边缘产生透明缝隙。
  const blurOverflow = Math.ceil(wallpaper.blur * 2)
  return {
    backgroundImage: `url("${wallpaper.url}")`,
    opacity: wallpaper.opacity,
    filter: `blur(${wallpaper.blur}px)`,
    inset: `-${blurOverflow}px`
  }
})

// 将当前搜索输入和粘贴态同步到主进程，供应用快捷键启动时复用
function syncLaunchContext(): void {
  window.ztools.updateLaunchContext({
    searchQuery: searchQuery.value,
    pastedImage: pastedImageData.value,
    pastedFiles: pastedFilesData.value
      ? pastedFilesData.value.map((file) => ({
          path: file.path,
          name: file.name,
          isDirectory: file.isDirectory
        }))
      : null,
    pastedText: pastedTextData.value
  })
}

// 处理搜索框输入变化（由 SearchBox @update:model-value 触发，仅用户输入会触发）
function handleSearchQueryChange(value: string): void {
  searchQuery.value = value
  // 如果在插件模式下，通知主进程，由主进程转发给插件（同时更新缓存）
  if (currentView.value === ViewMode.Plugin && windowStore.currentPlugin) {
    window.ztools.notifySubInputChange(value)
  }
}

// 监听粘贴图片数据变化
watch(pastedImageData, (newValue) => {
  // 粘贴图片时清空其他粘贴内容（但保留搜索框文本，用于搜索指令）
  if (newValue) {
    pastedFilesData.value = null
    pastedTextData.value = null
  }
})

// 监听粘贴文件数据变化
watch(pastedFilesData, (newValue) => {
  // 粘贴文件时清空其他粘贴内容（但保留搜索框文本，用于搜索指令）
  if (newValue) {
    pastedImageData.value = null
    pastedTextData.value = null
  }
})

// 监听粘贴文本数据变化
watch(pastedTextData, (newValue) => {
  // 粘贴文本时清空其他粘贴内容（但保留搜索框文本，用于搜索指令）
  if (newValue) {
    pastedImageData.value = null
    pastedFilesData.value = null
  }
})

// 监听搜索输入和粘贴态变化，同步到主进程
watch([searchQuery, pastedImageData, pastedFilesData, pastedTextData], () => {
  syncLaunchContext()
})

let scheduledHeightUpdate: Promise<void> | undefined
useCommandAppearances()
const appearanceTarget = shallowRef<Command>()
const appearanceOpen = computed(() => appearanceTarget.value !== undefined)
const appearanceDialog = window.ztools.floatingDialog
let appearanceRequestId = 0
let appearanceSaving = false

/**
 * 将开发服务器下已显示的本地图标转换为沙箱子窗可加载的预览。
 * @param icon 指令原始图标地址。
 * @returns 仅供本次预览的 PNG，其他来源保持原地址。
 */
function getAppearancePreviewIcon(icon?: string): string | undefined {
  if (!import.meta.env.DEV || !icon?.startsWith('file:')) return icon
  // HTTP 开发页不能在沙箱中直接引用 file:，复用宿主已解码的图标，避免阻塞弹窗。
  const image = new Image()
  image.src = icon
  if (!image.complete || !image.naturalWidth || !image.naturalHeight) return icon
  try {
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 96 / Math.max(image.naturalWidth, image.naturalHeight))
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) return icon
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png')
  } catch {
    // 预览失败不影响编辑标题和上传新图标。
    return icon
  }
}

/**
 * 以右键命中的原始指令打开外观编辑器。
 * @param app 搜索或主页中的指令
 * @returns 无返回值
 */
function editAppearance(app: Command): void {
  if (appearanceOpen.value || appearanceSaving) return
  // 作废唤出时尚未返回的自动粘贴，避免编辑期间切换搜索结果。
  searchFocusVersion++
  appearanceTarget.value = app
  const appearance = getCommandAppearance(app)
  appearanceDialog.open({
    id: ++appearanceRequestId,
    payload: {
      kind: 'command-appearance',
      name: app.name,
      icon: getAppearancePreviewIcon(app.icon),
      appearance: appearance && { ...appearance }
    }
  })
}

/**
 * 保存或恢复外观，失败时保留编辑状态。
 * @param request 当前独立窗口提交的草稿，null 表示恢复默认。
 * @returns 保存尝试完成后结束的 Promise
 */
async function saveAppearance({ id, value }: FloatingDialogSubmit): Promise<void> {
  const target = appearanceTarget.value
  if (!target || id !== appearanceRequestId || appearanceSaving) return
  // 保留启动编辑时的原始指令，同时避免前一次写入尚未完成时打开新编辑。
  appearanceSaving = true
  try {
    await saveCommandAppearance(target, value)
    appearanceDialog.finishSubmit({ id })
  } catch (error) {
    appearanceDialog.finishSubmit({
      id,
      error: (error instanceof Error && error.message) || '保存指令外观失败'
    })
  } finally {
    appearanceSaving = false
  }
}

/**
 * 结束当前窗口会话，在宿主可见且仍处于搜索时恢复输入焦点。
 * @param result 主进程返回的关闭状态。
 * @returns 无返回值。
 */
function finishEditingAppearance(result: FloatingDialogClosed): void {
  if (result.id !== appearanceRequestId) return
  // 先恢复宿主交互，再在 DOM 更新后聚焦仍可用的搜索输入。
  appearanceTarget.value = undefined
  if (result.error) console.error(result.error)
  if (result.restoreFocus && currentView.value === ViewMode.Search) void nextTick(handleFocusInput)
}

const removeAppearanceSubmit = appearanceDialog.onSubmit(saveAppearance)
const removeAppearanceClosed = appearanceDialog.onClosed(finishEditingAppearance)
onUnmounted(() => {
  // 宿主卸载后不再消费当前会话的消息。
  removeAppearanceSubmit()
  removeAppearanceClosed()
  if (appearanceOpen.value) appearanceDialog.close(appearanceRequestId)
})

/**
 * 测量搜索内容，等待查询结果期间保留上次高度。
 * @returns DOM 更新与高度调整完成的 Promise
 */
function updateWindowHeight(): Promise<void> {
  // 同一轮分组、折叠和选择变更只测量一次最终 DOM。
  if (scheduledHeightUpdate) return scheduledHeightUpdate
  scheduledHeightUpdate = nextTick(() => {
    scheduledHeightUpdate = undefined
    // 插件高度由主进程和插件 API 控制，丢弃切换前已排队的搜索测量。
    if (currentView.value !== ViewMode.Search) return
    if (commandDataStore.searchPending) return
    const container = document.querySelector('.app-container')
    if (container) {
      window.ztools.resizeWindow(container.scrollHeight + 1)
    }
  })
  return scheduledHeightUpdate
}

// 聚焦输入框（由 SearchResults 组件 emit）
function handleFocusInput(): void {
  searchBoxRef.value?.focus()
}

// 恢复上次匹配状态
function handleRestoreMatch(state: any): void {
  console.log('恢复上次匹配状态:', state)
  // 恢复输入框状态
  searchQuery.value = state.searchQuery || ''
  pastedImageData.value = state.pastedImage || null
  pastedFilesData.value = state.pastedFiles || null
  pastedTextData.value = state.pastedText || null
  // 聚焦输入框
  nextTick(() => {
    searchBoxRef.value?.focus()
  })
}

/**
 * 同步输入法组合状态并结束可能已经按下的列表快捷键。
 * @param composing 搜索输入框是否正在进行输入法组合。
 * @returns 无返回值。
 */
function handleComposing(composing: boolean): void {
  // 组合期间数字键可能用于选词，立即收起列表快捷编号。
  isComposing.value = composing
  if (composing) windowStore.listQuickLaunchActive = false
}

// 关闭插件，返回搜索页（胶囊标签关闭按钮）
function handleClosePlugin(): void {
  exitPluginToSearch()
}

/**
 * 退出当前插件并返回搜索视图（主窗口）
 */
function exitPluginToSearch(): void {
  currentView.value = ViewMode.Search
  searchQuery.value = ''
  window.ztools.hidePlugin()
  focusSearchAfterPluginExit()
  console.log('[PluginExit] 已退出插件并返回搜索视图')
}

function focusSearchAfterPluginExit(): void {
  nextTick(() => {
    updateWindowHeight()
    searchBoxRef.value?.focus()
  })
}

/**
 * 处理插件模式下的分步退出：先清空包含空白字符的输入，再清理粘贴态，最后退出或隐藏。
 * @returns 无返回值。
 */
function handlePluginStepExit(): void {
  if (searchQuery.value.length > 0) {
    // 空白字符同样属于待清空的输入，清空后通知插件刷新搜索状态。
    searchQuery.value = ''
    window.ztools.notifySubInputChange('')
    return
  }

  if (pastedImageData.value || pastedFilesData.value || pastedTextData.value) {
    // 与现有 ESC 逻辑一致：第二步清理粘贴态
    pastedImageData.value = null
    pastedFilesData.value = null
    pastedTextData.value = null
    return
  }

  if (windowStore.hideMainWindowOnPluginEsc) {
    // 仅替换原流程的最终退出动作，确保顶部输入和粘贴态仍按顺序清理。
    console.log('[PluginExit] 分步退出完成，直接隐藏主窗口')
    window.ztools.hideWindow()
    return
  }

  // 第三步：按原有行为退出插件返回搜索。
  exitPluginToSearch()
}

/**
 * 处理搜索框转发的导航按键事件（方向键、回车键、Tab 键）。
 * @param event 原生键盘事件。
 * @param direction 按键动作名称。
 * @returns 操作完成后的 Promise。
 */
async function handleArrowKeydown(event: KeyboardEvent, direction: NavDirectionKey): Promise<void> {
  // 仅在插件模式且存在活动插件时转发按键事件
  if (currentView.value !== ViewMode.Plugin || !windowStore.currentPlugin) {
    return
  }

  // 阻止上下方向键与 Tab 键的默认行为（避免光标跳动或触发表头 DOM 焦点切换），左右方向键放行以允许移动光标
  if (direction === 'up' || direction === 'down' || direction === 'tab') {
    event.preventDefault()
    event.stopPropagation()
  }

  // 读取当前按下的修饰键状态（Shift/Ctrl/Alt/Meta）
  const modifiers = readModifiers(event)

  // 转换为 Electron 输入事件数据
  const keyDownEvent = convertToElectronKeyboardEvent(direction, 'keyDown', modifiers)
  const keyUpEvent = convertToElectronKeyboardEvent(direction, 'keyUp', modifiers)

  // 依次向主进程发送 keyDown 与延迟的 keyUp 事件，模拟真实的按键时序
  try {
    await window.ztools.sendInputEvent(keyDownEvent)
    await new Promise((resolve) => setTimeout(resolve, 10))
    await window.ztools.sendInputEvent(keyUpEvent)
  } catch (error) {
    console.error('发送按键事件失败:', error)
  }
}

/**
 * 根据精确名称交由主进程解析 Tab 目标及匹配型 payload。
 * @param target 配置的指令名称
 * @param text 当前文本内容
 * @returns 操作结束的 Promise
 */
async function launchTabTarget(target: string, text: string): Promise<void> {
  const result = await window.ztools.commands.execute({
    target,
    context: { searchQuery: '', pastedText: text, pastedImage: null, pastedFiles: null }
  })
  if (!result.success) new Notification('ZTools', { body: result.error || '无法启动 Tab 目标指令' })
}

// 分离当前插件到独立窗口
async function detachCurrentPlugin(): Promise<void> {
  try {
    const result = await window.ztools.detachPlugin()
    if (!result.success) {
      console.error('分离插件失败:', result.error)
    }
  } catch (error: any) {
    console.error('分离插件失败:', error)
  }
}

// 监听视图变化，调整窗口高度
watch(currentView, (newView) => {
  if (newView === ViewMode.Plugin) {
    return
  }

  // 退出插件前清空宿主侧按键记录，避免状态残留。
  modifierForwarder.clear()
  updateWindowHeight()
})

/**
 * 将弹窗内的按键留给弹窗，避免宿主提前分发数字快捷键等搜索操作。
 * @param event 键盘事件对象。
 * @returns 无返回值。
 */
function handleHostKeydown(event: KeyboardEvent): void {
  // 独立弹窗和页内回退弹窗均应隔离宿主按键。
  if (
    appearanceOpen.value ||
    (event.target instanceof Element && event.target.closest('[role="dialog"]'))
  ) {
    return
  }
  void handleKeydown(event)
}

/**
 * 分发快捷键、Tab 导航和分步退出；退格仅在按键前输入已为空时进入退出流程。
 * @param event 键盘事件对象。
 * @returns 操作完成后的 Promise。
 */
async function handleKeydown(event: KeyboardEvent): Promise<void> {
  // 在组合开始通知和原生按键时序不一致时也保护输入法。
  if (isComposing.value || event.isComposing || event.keyCode === 229) {
    windowStore.listQuickLaunchActive = false
    return
  }

  // 搜索列表先处理数字快捷键，其余按键沿用宿主和插件分发。
  if (
    currentView.value === ViewMode.Search &&
    searchResultsRef.value?.handleListQuickLaunchKeydown(event)
  ) {
    return
  }

  // 只转发子输入框收到的修饰键，避免插件自身持有焦点时重复发送。
  if (isSubInputEventTarget(event)) {
    modifierForwarder.handleKeydown(event)
  }

  // Cmd/Ctrl + D: 分离插件到独立窗口
  if ((event.key === 'd' || event.key === 'D') && (event.metaKey || event.ctrlKey)) {
    console.log('检测到 Cmd+D 快捷键，当前视图:', currentView.value)
    event.preventDefault()
    if (currentView.value === ViewMode.Plugin && windowStore.currentPlugin) {
      console.log('正在分离插件...')
      detachCurrentPlugin()
    }
    return
  }

  // Cmd/Ctrl + Q: 在插件内终止插件
  if ((event.key === 'q' || event.key === 'Q') && (event.metaKey || event.ctrlKey)) {
    const settings = (await window.ztools.dbGet('settings-general')) || {}
    const isEnabled = settings?.builtinAppShortcutsEnabled?.killPlugin !== false
    if (!isEnabled) {
      return
    }
    console.log('检测到 Cmd+Q/Ctrl+Q 快捷键，当前视图:', currentView.value)
    event.preventDefault()
    if (currentView.value === ViewMode.Plugin && windowStore.currentPlugin) {
      // 终止插件并返回搜索页面（与右上角菜单"结束运行"相同）
      console.log('终止插件并返回搜索页面')
      try {
        const result = await window.ztools.killPluginAndReturn(windowStore.currentPlugin.path, {
          mainWindowOnly: true
        })
        if (!result.success) {
          console.error('终止插件失败:', result.error)
        }
      } catch (error: any) {
        console.error('终止插件失败:', error)
      }
    } else {
      window.ztools.hideWindow()
    }
    return
  }

  // Tab 键：搜索模式下执行目标指令或切换选中项，插件模式下拦截默认行为并转发给插件
  if (event.key === 'Tab') {
    if (currentView.value === ViewMode.Search) {
      if (windowStore.tabKeyFunction === 'target-command') {
        const target = windowStore.tabTargetCommand
        if (target) {
          event.preventDefault()
          launchTabTarget(target, searchQuery.value)
        }
        return
      } else {
        searchResultsRef.value?.handleKeydown(event)
        return
      }
    } else if (currentView.value === ViewMode.Plugin && windowStore.currentPlugin) {
      // 插件模式下若未被输入框拦截（如焦点位于窗口其他区域），同样拦截并转发 Tab，避免在宿主 DOM 间跳转
      if (!event.defaultPrevented) {
        event.preventDefault()
        const modifiers = readModifiers(event)
        const keyDownEvent = convertToElectronKeyboardEvent('tab', 'keyDown', modifiers)
        const keyUpEvent = convertToElectronKeyboardEvent('tab', 'keyUp', modifiers)
        try {
          await window.ztools.sendInputEvent(keyDownEvent)
          await new Promise((resolve) => setTimeout(resolve, 10))
          await window.ztools.sendInputEvent(keyUpEvent)
        } catch (error) {
          console.error('发送 Tab 键事件失败:', error)
        }
      }
      return
    }
  }

  // 是否为不带修饰键的裸 Backspace
  const isPlainBackspace =
    event.key === 'Backspace' &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey

  // 事件目标是否为主窗口搜索输入框（子输入框）
  const isSearchInputTarget =
    event.target instanceof HTMLInputElement && event.target.classList.contains('search-input')

  // 非空输入（含纯空白）交给原生编辑，删除最后一个字符的这次按键不能同时退出。
  if (
    isPlainBackspace &&
    currentView.value === ViewMode.Plugin &&
    windowStore.subInputVisible &&
    isSearchInputTarget &&
    searchQuery.value.length === 0
  ) {
    // SearchBox 可能已拦截 Backspace（如清理粘贴态），避免重复处理
    if (event.defaultPrevented) {
      console.log('[PluginExit] Backspace 跳过处理：事件已被其他逻辑消费')
      return
    }

    event.preventDefault()
    console.log('[PluginExit] Backspace 命中条件：空输入 Backspace，进入分步退出逻辑')
    handlePluginStepExit()
    return
  }

  // Escape 键特殊处理
  if (event.key === 'Escape') {
    if (!windowStore.builtInEscShortcutEnabled) {
      return
    }

    event.preventDefault()

    if (currentView.value === ViewMode.Plugin) {
      console.log('[PluginExit] ESC 触发分步退出逻辑')
      handlePluginStepExit()
      return
    }

    // 搜索页面 - 分步清除
    if (searchQuery.value.length > 0) {
      // 第一步先清除所有输入字符，纯空白也不能跳过此步直接隐藏窗口。
      searchQuery.value = ''
    } else if (pastedImageData.value || pastedFilesData.value || pastedTextData.value) {
      // 第二步：清除粘贴内容
      pastedImageData.value = null
      pastedFilesData.value = null
      pastedTextData.value = null
    } else {
      // 第三步：关闭窗口
      window.ztools.hideWindow()
    }
    return
  }

  // 如果不在搜索页面,不处理键盘导航
  if (currentView.value !== ViewMode.Search) {
    return
  }

  // 其他键盘事件委托给 SearchResults 组件处理
  searchResultsRef.value?.handleKeydown(event)
}

/**
 * 将修饰键释放交给当前搜索列表或插件子输入框。
 * @param event 键盘事件对象。
 * @returns 无返回值。
 */
function handleKeyup(event: KeyboardEvent): void {
  // 根据当前视图清理按键状态，避免搜索快捷键进入插件。
  if (currentView.value === ViewMode.Search) {
    searchResultsRef.value?.handleListQuickLaunchKeyup(event)
  } else if (isSubInputEventTarget(event)) {
    modifierForwarder.handleKeyup(event)
  }
}

/**
 * 搜索框或子输入框失焦时清空宿主侧按键记录。
 * @param event 焦点事件。
 * @returns 无返回值。
 */
function handleSubInputFocusout(event: FocusEvent): void {
  if (event.target instanceof HTMLInputElement && event.target.classList.contains('search-input')) {
    // 焦点可能转到插件 WebContents，后续释放事件无法送达当前输入框。
    modifierForwarder.clear()
    windowStore.listQuickLaunchActive = false
  }
}

/**
 * 在宿主失焦或卸载时清除搜索和子输入框的修饰键状态。
 * @returns 无返回值。
 */
function clearHostModifiers(): void {
  // 失焦后系统可能把松键发给其他窗口，因此同时清理两种视图的按键状态。
  modifierForwarder.clear()
  windowStore.listQuickLaunchActive = false
}

/**
 * 主进程已释放插件后提交搜索状态，保留普通搜索拖入文件前的关键词。
 * @param input 本次显式输入，省略时清空搜索。
 * @returns 无返回值。
 */
function enterSearch(input?: MainSearchInput): void {
  // 插件子输入不属于主搜索，不能跟随文件传给下一次查询。
  const previousQuery = currentView.value === ViewMode.Search ? searchQuery.value : ''
  currentView.value = ViewMode.Search
  windowStore.updateCurrentPlugin(null)
  windowStore.updateSubInputVisible(false)
  windowStore.subInputPlaceholder = '搜索'
  isComposing.value = false
  windowStore.listQuickLaunchActive = false

  // 同一轮更新中替换粘贴态，防止上一份文本或图片参与匹配。
  searchQuery.value = input?.type === 'text' ? input.text : input ? previousQuery : ''
  pastedFilesData.value = input?.type === 'files' ? input.files : null
  pastedImageData.value = null
  pastedTextData.value = null
}

/**
 * 注册主搜索宿主事件，恢复休眠输入并独立加载主页内容。
 * @returns 宿主就绪后完成的 Promise。
 */
onMounted(async () => {
  // 同步注册插件视图与返回搜索 IPC 监听，避免冷启动异步初始化期间丢弃先到达的插件切换事件。
  console.log('监听返回搜索页面事件')
  window.ztools.onBackToSearch(() => {
    console.log('收到返回搜索页面事件')
    searchFocusVersion++
    enterSearch()
    focusSearchAfterPluginExit()
  })

  // 监听插件打开事件
  window.ztools.onPluginOpened((plugin) => {
    console.log('插件已打开:', plugin)
    windowStore.updateCurrentPlugin(plugin)
    // 清除所有粘贴内容
    pastedImageData.value = null
    pastedFilesData.value = null
    pastedTextData.value = null
  })

  // 监听插件加载完成事件
  window.ztools.onPluginLoaded((plugin) => {
    console.log('插件页面加载完成:', plugin)
    windowStore.setPluginLoading(false)
  })

  // 监听插件关闭事件
  window.ztools.onPluginClosed(() => {
    console.log('插件已关闭')
    windowStore.updateCurrentPlugin(null)
    windowStore.setPluginLoading(false)
  })

  // 监听子输入框 placeholder 更新事件
  console.log(
    'onUpdateSubInputPlaceholder 方法存在?',
    typeof window.ztools.onUpdateSubInputPlaceholder
  )
  window.ztools.onUpdateSubInputPlaceholder?.(
    (data: { pluginPath: string; placeholder: string }) => {
      console.log('收到更新子输入框 placeholder 事件:', data)
      windowStore.updateSubInputPlaceholder(data.placeholder)
    }
  )

  // 监听子输入框可见性更新事件（插件调用 removeSubInput 时触发）
  window.ztools.onUpdateSubInputVisible?.((visible: boolean) => {
    if (currentView.value !== ViewMode.Plugin) return
    console.log('收到更新子输入框可见性事件:', visible)
    windowStore.updateSubInputVisible(visible)
  })

  // 监听设置子输入框值事件
  window.ztools.onSetSubInputValue((text: string) => {
    // 已退出的缓存插件仍可能在离开回调中更新子输入。
    if (currentView.value !== ViewMode.Plugin) return
    console.log('收到设置子输入框值事件:', text)
    searchQuery.value = text
  })

  // 监听聚焦子输入框事件
  window.ztools.onFocusSubInput(() => {
    if (currentView.value !== ViewMode.Plugin) return
    console.log('收到聚焦子输入框事件')
    nextTick(() => {
      searchBoxRef.value?.focus()
    })
  })

  // 监听选中子输入框内容事件
  window.ztools.onSelectSubInput(() => {
    if (currentView.value !== ViewMode.Plugin) return
    nextTick(() => {
      searchBoxRef.value?.focus()
      searchBoxRef.value?.selectAll()
    })
  })

  /**
   * 按主进程启动快照切换宿主模式，前台复用时恢复插件的搜索词。
   * @param state 唤起窗口前确定的启动状态
   * @returns 无返回值
   */
  window.ztools.onShowPluginPlaceholder((state) => {
    console.log('显示插件占位区域')
    if (appearanceOpen.value) appearanceDialog.close(appearanceRequestId)
    searchFocusVersion++
    currentView.value = ViewMode.Plugin
    windowStore.listQuickLaunchActive = false
    // 搜索词与进入行为使用同一快照；此时不向尚未切换完成的插件发送搜索通知。
    searchQuery.value = state.subInputValue
    pastedImageData.value = null
    pastedFilesData.value = null
    pastedTextData.value = null
  })

  /**
   * 在唤出时恢复搜索上下文、输入焦点和窗口布局。
   * @param windowInfo 唤出前的活动窗口信息。
   * @param input 显式搜索输入，优先于自动清空和自动粘贴。
   * @returns 本次搜索布局请求完成后结束的 Promise。
   */
  window.ztools.onFocusSearch(async (windowInfo, input) => {
    // 从文件选择框回焦时保留正在编辑的指令和原搜索上下文。
    if (appearanceOpen.value && !input) return
    if (appearanceOpen.value) appearanceDialog.close(appearanceRequestId)
    const version = ++searchFocusVersion
    console.log('窗口聚焦事件:', windowInfo)
    // 更新窗口信息
    if (windowInfo) {
      windowStore.updateWindowInfo(windowInfo)
    }

    if (input) {
      enterSearch(input)
      windowStore.lastShowTime = Date.now()
    } else if (currentView.value === ViewMode.Plugin) {
      return
    }

    // 若首次主页读取失败，下一次唤出可以重试，同时继续恢复焦点。
    void commandDataStore
      .initializeData()
      .catch((error) => console.error('[Commands] 主页加载失败:', error))

    // 根据自动清空配置决定是否清空搜索框（会自动记录时间）
    const shouldClear = !input && windowStore.shouldClearSearch()

    if (shouldClear) {
      searchQuery.value = ''
      pastedImageData.value = null // 清除粘贴的图片
      pastedFilesData.value = null // 清除粘贴的文件
      pastedTextData.value = null // 清除粘贴的文本
    }

    searchResultsRef.value?.resetSelection()
    // 重置所有列表的折叠状态
    searchResultsRef.value?.resetCollapseState()

    // 聚焦输入框
    nextTick(() => {
      if (version !== searchFocusVersion) return
      searchBoxRef.value?.focus()
      // 如果没有清空搜索框，选中所有文本，方便用户直接输入覆盖
      if (!input && !shouldClear && searchQuery.value) {
        searchBoxRef.value?.selectAll()
      }
    })

    // 检查是否需要自动粘贴
    const timeLimit = input ? 0 : windowStore.getAutoPasteTimeLimit()
    if (timeLimit > 0) {
      try {
        const copiedContent = await window.ztools.getLastCopiedContent(timeLimit)
        // 后续唤出也可能仍是搜索页，仅检查视图无法识别过期的剪贴板回复。
        if (version !== searchFocusVersion) return
        if (copiedContent) {
          if (copiedContent.type === 'image') {
            // 自动粘贴图片
            pastedImageData.value = copiedContent.data as string
            console.log('自动粘贴图片')
          } else if (copiedContent.type === 'text') {
            // 自动粘贴文本到粘贴文本区域
            pastedTextData.value = copiedContent.data as string
            console.log('自动粘贴文本:', copiedContent.data)
          } else if (copiedContent.type === 'file') {
            // 自动粘贴文件
            pastedFilesData.value = copiedContent.data as FileItem[]
            console.log('自动粘贴文件:', copiedContent.data)
          }
        }
      } catch (error) {
        console.error('自动粘贴失败:', error)
      }
    }

    if (version !== searchFocusVersion) return

    // 唤出回执等测量和高度请求完成后，再给 Chromium 留出呈现画面的时间。
    await updateWindowHeight()
  })

  // 监听搜索框提示文字更新事件
  window.ztools.onUpdatePlaceholder((placeholder: string) => {
    console.log('更新搜索框提示文字:', placeholder)
    windowStore.updatePlaceholder(placeholder)
  })

  // 监听头像更新事件
  window.ztools.onUpdateAvatar((avatar: string) => {
    console.log('更新头像:', avatar)
    windowStore.updateAvatar(avatar)
  })

  // 壁纸设置只更新宿主搜索视图，不传递到当前插件页面。
  removeSearchWallpaperListener = window.ztools.onUpdateSearchWallpaper((wallpaper) => {
    void windowStore.updateSearchWallpaper(wallpaper)
  })

  removeCompactMainWindowHeaderListener = window.ztools.onUpdateCompactMainWindowHeader(
    (enabled) => {
      windowStore.updateCompactMainWindowHeader(enabled)
      if (currentView.value === ViewMode.Search) {
        updateWindowHeight()
      }
    }
  )
  removeHideMainWindowOnPluginEscListener = window.ztools.onUpdateHideMainWindowOnPluginEsc(
    (enabled) => {
      windowStore.updateHideMainWindowOnPluginEsc(enabled)
    }
  )

  // 监听自动粘贴配置更新事件
  window.ztools.onUpdateAutoPaste((autoPaste: string) => {
    console.log('更新自动粘贴配置:', autoPaste)
    windowStore.updateAutoPaste(autoPaste as any)
  })

  // 监听自动清空配置更新事件
  window.ztools.onUpdateAutoClear((autoClear: string) => {
    console.log('更新自动清空配置:', autoClear)
    windowStore.updateAutoClear(autoClear as any)
  })

  // 监听显示最近使用配置更新事件
  window.ztools.onUpdateShowRecentInSearch((showRecentInSearch: boolean) => {
    windowStore.updateShowRecentInSearch(showRecentInSearch)
  })

  // 监听匹配推荐配置更新事件
  window.ztools.onUpdateMatchRecommendation((showMatchRecommendation: boolean) => {
    windowStore.updateShowMatchRecommendation(showMatchRecommendation)
  })

  // 监听最近使用行数更新事件
  window.ztools.onUpdateRecentRows((rows: number) => {
    windowStore.updateRecentRows(rows)
  })

  // 监听固定栏行数更新事件
  window.ztools.onUpdatePinnedRows((rows: number) => {
    windowStore.updatePinnedRows(rows)
  })

  // 监听 Tab 键目标指令更新事件
  window.ztools.onUpdateTabTarget((target: string) => {
    console.log('更新 Tab 键目标指令:', target)
    windowStore.updateTabTargetCommand(target)
  })

  // 监听 Tab 键功能更新事件
  window.ztools.onUpdateTabKeyFunction((mode: 'navigate' | 'target-command') => {
    console.log('更新 Tab 键功能:', mode)
    windowStore.updateTabKeyFunction(mode)
  })

  // 监听空格打开指令配置更新事件
  window.ztools.onUpdateSpaceOpenCommand((enabled: boolean) => {
    console.log('更新空格打开指令:', enabled)
    windowStore.updateSpaceOpenCommand(enabled)
  })

  // 监听悬浮球双击目标指令更新事件
  window.ztools.onUpdateFloatingBallDoubleClickCommand?.((command: string) => {
    console.log('更新悬浮球双击目标指令:', command)
    windowStore.updateFloatingBallDoubleClickCommand(command)
  })

  // 监听搜索框模式更新事件
  window.ztools.onUpdateSearchMode((mode: string) => {
    windowStore.updateSearchMode(mode as 'aggregate' | 'list')
  })

  // 设置页保存后立即同步宿主的键盘与外观偏好。
  removeSearchPreferencesListener = window.ztools.onUpdateSearchPreferences(
    windowStore.updateSearchPreferences
  )

  // 监听主题色更新事件
  window.ztools.onUpdatePrimaryColor((data: { primaryColor: string; customColor?: string }) => {
    console.log('更新主题色:', data)
    // 更新 store（会自动处理 DOM class 和 CSS 变量）
    windowStore.updatePrimaryColor(data.primaryColor as any)
    if (data.customColor) {
      windowStore.updateCustomColor(data.customColor)
    }
  })

  // 初始化时获取当前窗口材质
  if (window.ztools.getWindowMaterial) {
    window.ztools.getWindowMaterial().then((material) => {
      console.log('主渲染进程初始化材质:', material)
      document.documentElement.setAttribute('data-material', material)
    })
  }

  // 监听应用启动事件（应用启动后）
  window.ztools.onAppLaunched(() => {
    console.log('应用已启动')
    searchFocusVersion++
    enterSearch()
  })

  // 监听全局快捷键触发的启动事件
  window.ztools.onIpcLaunch((options) => {
    console.log('收到 IPC 启动事件:', options)

    // 转换旧的 'app' 类型为新的 'direct' 类型
    const launchOptions: any = {
      ...options,
      type: options.type === 'app' ? ('direct' as const) : options.type
    }

    // 如果是插件类型，且没有传递 param.payload，则使用当前搜索框内容
    // 由于全局快捷键已直接转调主进程直启，这里仅响应旧引用和 renderer 调用
    // 因此这里主动带上输入框的内容作为搜索请求仍是合理的向后兼容逻辑。
    if (options.type === 'plugin' && (!options.param || !options.param.payload)) {
      console.log('[IPC Launch] 使用当前搜索框内容作为 payload:', searchQuery.value)
      launchOptions.param = {
        ...options.param,
        payload: searchQuery.value,
        type: options.cmdType || 'text',
        inputState: {
          searchQuery: searchQuery.value,
          pastedImage: pastedImageData.value,
          pastedFiles: pastedFilesData.value
        }
      }
    }

    window.ztools.launch(launchOptions)
  })

  // 监听悬浮球双击事件
  window.ztools.onFloatingBallDoubleClickCommand?.((command: string) => {
    console.log('收到悬浮球双击事件，目标指令:', command)
    if (!command) return

    // 目标解析失败或复用独立窗口时，不改变当前主窗口的视图。
    void launchTabTarget(command, '')
  })

  // 监听插件重定向搜索事件
  window.ztools.onRedirectSearch((data) => {
    console.log('收到重定向搜索事件:', data)
    // 重定向已由主进程退出插件，只更新渲染页，避免重复执行退出生命周期。
    searchFocusVersion++
    enterSearch({ type: 'text', text: data.cmdName })
    focusSearchAfterPluginExit()
  })

  // 监听插件变化事件（安装、删除、禁用状态变化后刷新相关数据）
  window.ztools.onPluginsChanged(async () => {
    console.log('插件列表已变化，重新加载插件可用性相关数据')
    await commandDataStore.reloadPluginAvailabilityData()
  })

  // 自动检查只更新主窗口提示，不直接弹出更新窗口
  window.ztools.onUpdateAvailable((data) => {
    console.log('发现可用更新:', data)
    windowStore.setAvailableUpdateInfo({
      hasUpdate: true,
      version: data.version,
      changelog: data.changelog
    })
  })

  // 设置插件切换自动检查后，立即同步主窗口提示的可见性。
  removeAutoCheckUpdateChangedListener = window.ztools.onAutoCheckUpdateChanged((enabled) => {
    windowStore.updateAutoCheckUpdateEnabled(enabled)
  })

  // 监听更新下载开始事件
  window.ztools.onUpdateDownloadStart((data) => {
    console.log('开始下载更新:', data)
  })

  // 监听更新下载失败事件
  window.ztools.onUpdateDownloadFailed((data) => {
    console.error('更新下载失败:', data)
  })

  // 恢复已检测到的更新状态
  windowStore.checkUpdateStatus()

  // 全局键盘事件监听
  window.addEventListener('keydown', handleHostKeydown)
  window.addEventListener('keyup', handleKeyup)
  // 窗口失焦时清空记录，不发送合成 keyup 以免触发插件回焦。
  window.addEventListener('blur', clearHostModifiers)
  window.addEventListener('focusout', handleSubInputFocusout)

  // 焦点和启动监听已注册，先恢复休眠输入与自动清空设置，再允许宿主处理唤出。
  const [sleepingSearch] = await Promise.allSettled([
    window.ztools.takeSleepingSearch(),
    windowStore.loadSettings()
  ])
  if (
    sleepingSearch.status === 'fulfilled' &&
    sleepingSearch.value &&
    currentView.value === ViewMode.Search
  ) {
    const snapshot = sleepingSearch.value
    searchQuery.value = snapshot.searchQuery
    pastedImageData.value = snapshot.pastedImage
    pastedTextData.value = snapshot.pastedText
    pastedFilesData.value = snapshot.pastedFiles
    windowStore.lastShowTime = snapshot.lastShownAt
  }
  syncLaunchContext()
  void updateWindowHeight()

  // 主页目录加载独立于唤出回执，失败时仍可输入或在下次唤出时重试。
  window.ztools.mainSearchReady()
  void commandDataStore
    .initializeData()
    .catch((error) => console.error('[Commands] 主页加载失败:', error))
})

// 清理
onUnmounted(() => {
  // 释放支持主动清理的 IPC 监听器，避免重复挂载后收到多次通知。
  removeAutoCheckUpdateChangedListener?.()
  removeAutoCheckUpdateChangedListener = null
  removeSearchWallpaperListener?.()
  removeSearchWallpaperListener = null
  removeSearchPreferencesListener?.()
  removeSearchPreferencesListener = null
  removeCompactMainWindowHeaderListener?.()
  removeCompactMainWindowHeaderListener = null
  removeHideMainWindowOnPluginEscListener?.()
  removeHideMainWindowOnPluginEscListener = null
  window.removeEventListener('keydown', handleHostKeydown)
  window.removeEventListener('keyup', handleKeyup)
  window.removeEventListener('blur', clearHostModifiers)
  window.removeEventListener('focusout', handleSubInputFocusout)
  clearHostModifiers()
})
</script>

<style scoped>
/* Linux 毛玻璃：模糊层与着色层使用 absolute 留在 #app 内，确保被 .os-linux #app 的 8px 圆角与 overflow: hidden 裁切。 */
.window-blur-layer,
.window-tint-layer {
  position: absolute;
  pointer-events: none;
  user-select: none;
}

/* 只在 Linux 且拿到快照时绘制模糊层；坐标为负代表覆盖窗口左侧与上方的出血区。 */
.window-blur-layer {
  z-index: 0;
  display: none;
  left: var(--window-blur-left, 0px);
  top: var(--window-blur-top, 0px);
  width: var(--window-blur-width, 0px);
  height: var(--window-blur-height, 0px);
  background-image: var(--window-blur-image, none);
  background-size: 100% 100%;
  background-repeat: no-repeat;
  filter: blur(var(--window-blur-radius, 18px));
}

.os-linux[data-window-blur='on'] .window-blur-layer {
  display: block;
}

/* 着色层：相同铺放范围，承载用户设置的 RGBA 叠色，压在模糊层之上。 */
.window-tint-layer {
  z-index: 1;
  inset: 0;
  display: none;
  background-color: var(--z-canvas);
}

.os-linux .window-tint-layer {
  display: block;
}

.search-wallpaper-layer {
  transform: translateZ(0);
  transition:
    opacity 0.2s ease,
    filter 0.2s ease;
  will-change: opacity, filter;
}
</style>

<style>
/* Windows 实色模式去除主容器圆角，使搜索壁纸与背景贴合四角，避免 Win10 直角窗露出四角底色。 */
html.os-windows[data-material='none'] .app-container {
  border-radius: 0;
}
</style>
