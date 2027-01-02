const electron = require('electron')
// 在 preload 上下文中解析模块，避免页面通过 contextBridge 取值时触发文件访问。
const { ZBrowserClient } = require('./zbrowser/client')
const pluginWindowCreationChannel = 'plugin-window:creation-complete'

// ── plugin.api 统一 IPC 公共方法（与 utools 写法一致）──

/**
 * 将响应式或跨上下文对象递归转换为 Electron IPC 可克隆的普通数据。
 * @param {unknown} value 待转换的数据
 * @param {WeakSet<object>} ancestors 当前递归路径中的对象集合
 * @returns {unknown} 仅包含普通对象、数组和基础类型的等价值
 * @throws {Error} 数据包含循环引用或不可传输类型时抛出
 */
function toIpcCloneable(value, ancestors = new WeakSet()) {
  if (value === null || ['string', 'boolean'].includes(typeof value)) return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'undefined') return undefined
  if (typeof value !== 'object') {
    throw new Error(`IPC 参数包含不可传输的数据类型：${typeof value}`)
  }
  if (ancestors.has(value)) throw new Error('IPC 参数包含循环引用，无法发送到主进程')

  // 只保留当前递归路径，允许不同字段复用同一份源数据。
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item) => {
        const cloned = toIpcCloneable(item, ancestors)
        return typeof cloned === 'undefined' ? null : cloned
      })
    }

    const result = {}
    for (const [key, item] of Object.entries(value)) {
      const cloned = toIpcCloneable(item, ancestors)
      if (typeof cloned !== 'undefined') result[key] = cloned
    }
    return result
  } finally {
    // 无论转换成功或失败都清理路径标记，避免后续字段被误判为循环引用。
    ancestors.delete(value)
  }
}

/**
 * 同步 IPC 调用 - 通过 plugin.api 通道发送同步消息
 * 如果主进程返回 Error 实例，自动抛出异常
 */
const ipcSendSync = (apiName, args) => {
  const result = electron.ipcRenderer.sendSync('plugin.api', apiName, args)
  if (result instanceof Error) throw result
  return result
}

/**
 * 异步 IPC 调用 - 通过 plugin.api 通道发送异步消息
 * 主进程 throw 的错误会被 Electron 包裹，这里去除前缀后重新抛出
 */
const ipcInvoke = async (apiName, args) => {
  try {
    return await electron.ipcRenderer.invoke('plugin.api', apiName, args)
  } catch (e) {
    throw new Error(e.message.replace(/^.*?Error:/, '').trim())
  }
}

/**
 * 单向 IPC 发送 - 通过 plugin.api 通道发送消息，不等待返回值
 */
const ipcSend = (apiName, args) => {
  electron.ipcRenderer.send('plugin.api', apiName, args)
}

// 为已弃用的 ipcRenderer.sendTo 添加 polyfill
// 通过主进程转发消息到目标 webContents
if (!electron.ipcRenderer.sendTo) {
  electron.ipcRenderer.sendTo = function (webContentsId, channel, ...args) {
    electron.ipcRenderer.send('ipc-send-to', webContentsId, channel, ...args)
  }
}

// senderId 兼容层：接收主进程中继消息并分发到原始通道
electron.ipcRenderer.on('__ipc_sendto_relay__', (_event, payload) => {
  // 仅处理约定结构，避免异常 payload 影响插件运行
  if (!payload || typeof payload !== 'object') return
  const { senderId, channel, args } = payload
  if (typeof senderId !== 'number') return
  if (typeof channel !== 'string' || !channel) return
  // 禁止中继递归分发或冒充宿主的窗口创建通知和定时任务。
  if (
    channel === '__ipc_sendto_relay__' ||
    channel === pluginWindowCreationChannel ||
    channel.startsWith('plugin:scheduled-tasks:')
  )
    return
  if (!Array.isArray(args)) return

  // 兼容边界：只补 senderId，不模拟完整 IpcRendererEvent
  electron.ipcRenderer.emit(channel, { senderId }, ...args)
})

// 事件监听采用单回调模式：重复注册会替换之前的回调，避免插件热重载时累积多个监听器
let enterCallback = null
// 进入事件粘性缓存：解决 onPluginEnter 晚绑定导致的事件丢失
let pendingEnterPayload = null
let clipboardChangeCallback = null
let subInputChangeCallback = null
let pluginOutCallback = null
let pluginDetachCallback = null
let mainPushCallback = null // { callback, selectCallback }
const hotkeyRecordedCallbacks = new Set()
let themeChangeCallback = null
let logEntriesCallback = null
let foundInPageCallback = null
let internalApiPermissionsChangedCallback = null
let scheduledTaskSubscription = null
// 插件侧注册的 MCP 工具处理器，实际执行时由主进程回调到这里。
const registeredTools = new Map()
// 插件侧注册的 provider 处理器，按 type 存放，由主进程聚合后调用。
const registeredProviders = new Map()
// 创建回调只属于发起创建的文档和返回的窗口 ID。
const pluginWindowCallbacks = new Map()

/**
 * 创建懒注册的 IPC 事件监听器。
 * 仅在首次设置回调时注册 ipcRenderer.on，回调置空后可通过 detach 移除监听。
 * @param {string} channel  IPC 通道名
 * @param {function} handler 接收 (event, ...args) 的处理函数
 * @returns {{ attach: function, detach: function }}
 */
function lazyListen(channel, handler) {
  let listening = false
  return {
    attach() {
      if (!listening) {
        electron.ipcRenderer.on(channel, handler)
        listening = true
      }
    },
    detach() {
      if (listening) {
        electron.ipcRenderer.removeListener(channel, handler)
        listening = false
      }
    }
  }
}

// ── 懒注册 IPC 事件实例 ──
// 以下事件仅在插件调用对应 onXxx 注册回调后才开始监听，避免未订阅时产生无效 IPC 通信

/**
 * 消费窗口创建通知；失败或关闭时仅清理回调。
 * @param {Electron.IpcRendererEvent} _event 主进程发送的通知事件。
 * @param {number} winId 独立窗口 ID。
 * @param {boolean} ready 窗口是否已到达首次 DOM 就绪。
 * @returns {void} 无返回值。
 */
function completePluginWindowCreation(_event, winId, ready) {
  // 先清理再执行用户回调，允许回调中继续创建其他窗口。
  const callback = pluginWindowCallbacks.get(winId)
  if (!pluginWindowCallbacks.delete(winId)) return
  if (pluginWindowCallbacks.size === 0) lazyPluginWindowCreation.detach()
  if (!ready) return

  try {
    callback()
  } catch (error) {
    console.warn('[pluginWindow:callback] 窗口创建回调执行失败:', error)
  }
}

const lazyPluginWindowCreation = lazyListen(
  pluginWindowCreationChannel,
  completePluginWindowCreation
)

// 剪贴板变化事件（由 clipboard.onChange 触发注册）
const lazyClipboardChange = lazyListen('clipboard-change', (_e, item) => {
  if (clipboardChangeCallback) clipboardChangeCallback(item)
})

// 插件退出事件（由 onPluginOut 触发注册）
const lazyPluginOut = lazyListen('plugin-out', (_e, isKill) => {
  if (pluginOutCallback) pluginOutCallback(isKill)
})

// 插件分离事件（由 onPluginDetach 触发注册）
const lazyPluginDetach = lazyListen('plugin-detach', () => {
  if (pluginDetachCallback) pluginDetachCallback()
})

// mainPush 查询请求（由 onMainPush 触发注册，搜索时主进程转发）
const lazyMainPushQuery = lazyListen('main-push-query', async (event, { queryData, callId }) => {
  try {
    let allResults = []
    if (mainPushCallback) {
      try {
        let results = await mainPushCallback.callback(queryData)
        // MainPush结果可能是一个对象，需要提取 data 字段
        if (results && results.type === 'list' && Array.isArray(results.data)) {
          results = results.data
        }
        if (Array.isArray(results) && results.length > 0) {
          allResults = allResults.concat(results)
        }
      } catch (e) {
        console.error('mainPush callback error:', e)
      }
    }
    electron.ipcRenderer.send(`main-push-result-${callId}`, {
      success: true,
      results: allResults
    })
  } catch (error) {
    electron.ipcRenderer.send(`main-push-result-${callId}`, {
      success: false,
      error: error.message
    })
  }
})

// mainPush 选择事件（由 onMainPush 触发注册，用户选择搜索结果时触发）
const lazyMainPushSelect = lazyListen('main-push-select', (event, { selectData, callId }) => {
  try {
    let shouldEnterPlugin = false
    if (
      mainPushCallback &&
      mainPushCallback.selectCallback &&
      typeof mainPushCallback.selectCallback === 'function'
    ) {
      try {
        const result = mainPushCallback.selectCallback(selectData)
        if (result === true) {
          shouldEnterPlugin = true
        }
      } catch (e) {
        console.error('mainPush selectCallback error:', e)
      }
    }
    electron.ipcRenderer.send(`main-push-select-result-${callId}`, {
      success: true,
      shouldEnterPlugin
    })
  } catch (error) {
    electron.ipcRenderer.send(`main-push-select-result-${callId}`, {
      success: false,
      error: error.message
    })
  }
})

// 快捷键录制事件（由 internal.onHotkeyRecorded 触发注册，全部取消订阅后自动解绑）
const lazyHotkeyRecorded = lazyListen('hotkey-recorded', (_e, shortcut) => {
  console.log('收到快捷键录制事件:', shortcut)
  for (const cb of [...hotkeyRecordedCallbacks]) {
    cb(shortcut)
  }
})

// 主题信息更新事件（由 onThemeChange 触发注册）
const lazyThemeChange = lazyListen('update-theme-info', (_e, themeInfo) => {
  if (themeChangeCallback) themeChangeCallback(themeInfo)
})

// 调试日志推送事件（由 internal.onLogEntries 触发注册）
const lazyLogEntries = lazyListen('log-entries', (_e, entries) => {
  if (logEntriesCallback) logEntriesCallback(entries)
})

// 高级 API 权限数据变化事件（由 internal.onInternalApiPermissionsChanged 触发注册）
const lazyInternalApiPermissionsChanged = lazyListen('internal-api-permissions-changed', (_e) => {
  if (internalApiPermissionsChangedCallback) internalApiPermissionsChangedCallback()
})

// 页面内查找结果事件（由 onFindInPageResult 触发注册）
const lazyFoundInPage = lazyListen('found-in-page-result', (_e, result) => {
  if (foundInPageCallback) foundInPageCallback(result)
})

/**
 * 统一派发插件进入事件（已注册回调时调用）。
 * @param launchParam 本次插件进入参数
 * @returns 无返回值
 */
function dispatchPluginEnter(launchParam) {
  if (!enterCallback) return
  // 参数已由宿主按本次启动固定，直接交给当前注册的回调。
  enterCallback(launchParam)
}

/**
 * 回放缓存的进入事件（仅保留最新一条）。
 * @returns 无返回值
 */
function replayPendingPluginEnterIfNeeded() {
  if (!enterCallback || !pendingEnterPayload) return
  const replayPayload = pendingEnterPayload
  // 清空后再异步回放，避免重复触发
  pendingEnterPayload = null
  queueMicrotask(() => {
    dispatchPluginEnter(replayPayload)
  })
}

// 获取操作系统类型
const osType = electron.ipcRenderer.sendSync('get-os-type')

// ── zbrowser 客户端工厂（每次调用 getter 返回新实例）──

/**
 * 创建 zbrowser 客户端实例
 *
 * 为每个实例注入 run()，通过 IPC 将操作队列交给主进程执行。
 *
 * @returns {object} ZBrowserClient 实例（带 run 方法）
 */
function createZBrowserClient() {
  const client = new ZBrowserClient()
  client.run = async function (ubrowserIdOrOptions, options) {
    if (this._queue.length === 0) throw new Error('no actions run')
    // 复制队列并清空（允许客户端实例复用）
    const queue = [...this._queue]
    this._queue = []

    // 解析参数：run() / run(options) / run(ubrowserId) / run(ubrowserId, options)
    let ubrowserId
    let runOptions = {}
    if (typeof ubrowserIdOrOptions === 'number') {
      ubrowserId = ubrowserIdOrOptions
      if (typeof options === 'object' && options !== null) runOptions = options
    } else if (typeof ubrowserIdOrOptions === 'object' && ubrowserIdOrOptions !== null) {
      runOptions = ubrowserIdOrOptions
    }
    // 如果未指定 ubrowserId 但实例上有保留的 _windowId，自动复用
    if (ubrowserId === undefined && this._windowId) {
      ubrowserId = this._windowId
    }

    const result = await ipcInvoke('runZBrowser', { ubrowserId, options: runOptions, queue })
    if (result.error) {
      const err = new Error(result.message)
      err.data = result.data
      throw err
    }
    // 如果窗口保留（可见窗口加入空闲池），记录 windowId 以便后续 run() 复用
    if (result.windowId) {
      this._windowId = result.windowId
    }
    // uTools 兼容：返回数组，最后一个元素是窗口信息对象
    const data = result.data || []
    if (result.windowInfo) {
      data.push(result.windowInfo)
    }
    return data
  }
  return client
}

/**
 * 发起当前插件的商品付款，并监听一次服务端确认后的成功回调。
 * @param {{productId:string,orderNo:string,ext?:object}} input 商品及业务订单。
 * @param {(order:object)=>void} callback 支付成功回调。
 * @returns {Promise<object>} 创建结果，返回不代表付款成功。
 * @throws {Error} 参数错误、取消或网络请求失败时抛出。
 */
async function requestPluginPayment(input, callback) {
  if (typeof callback !== 'function') throw new Error('请提供支付成功回调')
  const requestId = require('node:crypto').randomUUID()
  let timer
  /**
   * 清理本次调用的监听器。
   * @returns {void} 无返回值。
   */
  const cleanup = () => {
    clearTimeout(timer)
    electron.ipcRenderer.removeListener('plugin-payment-result', listener)
    window.removeEventListener('unload', cleanup)
  }
  /**
   * 仅消费属于本次请求的支付通知。
   * @param {unknown} _event IPC 事件。
   * @param {object} result 主进程确认结果。
   * @returns {void} 无返回值。
   */
  const listener = (_event, result) => {
    if (result?.requestId !== requestId) return
    cleanup()
    if (result.status === 'paid') {
      try {
        Promise.resolve(callback(result.order)).catch((error) =>
          console.error('【插件支付】回调失败', error)
        )
      } catch (error) {
        console.error('【插件支付】回调失败', error)
      }
    }
  }
  // 先注册再发 IPC，覆盖复用已支付订单时立即成功的情况。
  electron.ipcRenderer.on('plugin-payment-result', listener)
  window.addEventListener('unload', cleanup, { once: true })
  timer = setTimeout(cleanup, 31 * 60_000)
  try {
    return await ipcInvoke('requestPayment', { ...toIpcCloneable(input), requestId })
  } catch (error) {
    cleanup()
    throw error
  }
}

/**
 * 注册当前插件文档接收定时任务的回调，新注册会替换旧回调。
 * @param {Function} callback 接收任务触发信息，可返回 Promise。
 * @returns {() => void} 注销本次注册的函数。
 * @throws {TypeError} 回调不是函数时抛出。
 */
function onScheduledTask(callback) {
  if (typeof callback !== 'function') throw new TypeError('定时任务回调必须是函数')
  // 用独立的注册对象标记订阅，旧的注销函数不会清掉后续注册。
  const subscription = { callback }
  scheduledTaskSubscription = subscription
  return () => {
    if (scheduledTaskSubscription === subscription) scheduledTaskSubscription = null
  }
}

electron.ipcRenderer.on('plugin:scheduled-tasks:has-handler', (_event, { callId }) => {
  electron.ipcRenderer.send(`plugin:scheduled-tasks:handler-${callId}`, !!scheduledTaskSubscription)
})

electron.ipcRenderer.on('plugin:scheduled-tasks:run', async (_event, { callId, trigger }) => {
  const channel = `plugin:scheduled-tasks:result-${callId}`
  const callback = scheduledTaskSubscription?.callback
  if (!callback) {
    electron.ipcRenderer.send(channel, { success: false, error: '插件未注册定时任务回调' })
    return
  }

  // 等回调完成后报告结果，避免把仍在运行的任务提前记为成功。
  try {
    await callback(trigger)
    electron.ipcRenderer.send(channel, { success: true })
  } catch (error) {
    electron.ipcRenderer.send(channel, {
      success: false,
      error: error instanceof Error ? error.message : String(error)
    })
  }
})

const isSettingDialogHost =
  process.isMainFrame && process.argv.includes('--ztools-setting-dialog-host')
if (isSettingDialogHost) {
  /**
   * 将原生窗口销毁通知转发给原设置页面中对应的会话。
   * @param {Electron.IpcRendererEvent} _event 私有 IPC 事件，仅在 preload 内使用。
   * @param {string[]} names 按嵌套窗口从上到下排列的窗口名。
   * @returns {void} 无返回值。
   */
  function notifySettingDialogsClosed(_event, names) {
    // 同步通知整个批次，使内层确认框的取消回调先于外层表单执行。
    for (const name of names) {
      window.dispatchEvent(new CustomEvent('ztools-setting-dialog-closed', { detail: name }))
    }
  }

  electron.ipcRenderer.on('setting-dialog:closed', notifySettingDialogsClosed)
}

window.ztools = {
  // 只在内置设置主视图提供私有消息桥，身份和窗口归属由主进程再次校验。
  ...(isSettingDialogHost
    ? {
        /**
         * 查询该设置子窗初始化后实际启用的材质。
         * @param {string} name 当前设置文档创建的窗口名。
         * @returns {Promise<'acrylic' | 'none' | undefined>} 子窗材质，窗口失效时为 undefined。
         */
        __settingDialogMaterial(name) {
          // 主进程按发送框架和窗口名校验归属。
          return electron.ipcRenderer.invoke('setting-dialog:material', name)
        },
        /**
         * 通知主进程正文就绪，或更新已挂载窗口的尺寸。
         * @param {string} name 原设置页面创建的子窗名称。
         * @param {number} width 期望宽度，单位为 CSS 像素。
         * @param {number} height 期望高度，单位为 CSS 像素。
         * @returns {void} 无返回值。
         */
        __settingDialogReady(name, width, height) {
          electron.ipcRenderer.send('setting-dialog:ready', name, width, height)
        },
        /**
         * 仅在原设置页面确认关闭后请求销毁子窗。
         * @param {string} name 当前页面的子窗名称。
         * @returns {void} 无返回值。
         */
        __settingDialogClose(name) {
          electron.ipcRenderer.send('setting-dialog:close', name)
        }
      }
    : {}),
  scheduledTasks: {
    create: (options) =>
      electron.ipcRenderer.invoke('plugin:scheduled-tasks:create', toIpcCloneable(options)),
    list: () => electron.ipcRenderer.invoke('plugin:scheduled-tasks:list'),
    remove: (code) => electron.ipcRenderer.invoke('plugin:scheduled-tasks:remove', code),
    on: onScheduledTask
  },
  requestPayment: requestPluginPayment,
  getPaymentRecords: (query = {}) => ipcInvoke('getPaymentRecords', toIpcCloneable(query)),
  getAppName: () => 'ZTools',
  // 获取拖放文件的路径（Electron webUtils）
  getPathForFile: (file) => electron.webUtils.getPathForFile(file),
  // 平台检测
  isMacOs: () => osType === 'Darwin',
  isMacOS: () => osType === 'Darwin',
  isWindows: () => osType === 'Windows_NT',
  isLinux: () => osType === 'Linux',
  // 获取设备唯一标识符（32位字符串）
  getNativeId: () => electron.ipcRenderer.sendSync('get-native-id'),
  // 获取应用版本号
  getAppVersion: () => electron.ipcRenderer.sendSync('get-app-version'),
  // 获取窗口类型
  getWindowType: () => electron.ipcRenderer.sendSync('get-window-type'),
  // 是否深色主题
  isDarkColors: () => electron.ipcRenderer.sendSync('is-dark-colors'),
  // 获取当前登录用户的公开资料
  getUser: () => ipcSendSync('getUser'),
  // 获取当前插件访问 ZTools 服务端的短期鉴权令牌
  getUserTempToken: () => ipcInvoke('getUserTempToken'),
  // 获取当前主题信息（isDark, primaryColor, customColor, windowMaterial）
  getThemeInfo: () => ipcSendSync('getThemeInfo'),
  // 监听主题变更
  onThemeChange: (callback) => {
    if (typeof callback === 'function') {
      themeChangeCallback = callback
      lazyThemeChange.attach()
    }
  },
  sendInputEvent: async (event) => await electron.ipcRenderer.invoke('send-input-event', event),
  // 在当前页面中查找文本
  findInPage: (text, options) => electron.ipcRenderer.invoke('find-in-page', text, options),
  // 停止查找
  stopFindInPage: (action = 'clearSelection') =>
    electron.ipcRenderer.invoke('stop-find-in-page', action),
  // 监听页面查找结果
  onFindInPageResult: (callback) => {
    if (callback && typeof callback === 'function') {
      foundInPageCallback = callback
      lazyFoundInPage.attach()
    }
  },
  // 取消监听页面查找结果
  offFindInPageResult: (callback) => {
    if (foundInPageCallback === callback) {
      foundInPageCallback = null
      lazyFoundInPage.detach()
    }
  },
  // 模拟键盘按键
  simulateKeyboardTap: (key, ...modifiers) => {
    console.log('插件请求模拟键盘按键:', { key, modifiers })
    return electron.ipcRenderer.sendSync('simulate-keyboard-tap', key, modifiers)
  },
  // 模拟鼠标移动
  simulateMouseMove: (x, y) => {
    console.log('插件请求 simulateMouseMove', { x, y })
    return electron.ipcRenderer.sendSync('simulate-mouse-move', x, y)
  },
  // 模拟鼠标左键单击
  simulateMouseClick: (x, y) => {
    console.log('插件请求 simulateMouseClick', { x, y })
    return electron.ipcRenderer.sendSync('simulate-mouse-click', x, y)
  },
  // 模拟鼠标左键双击
  simulateMouseDoubleClick: (x, y) => {
    console.log('插件请求 simulateMouseDoubleClick', { x, y })
    return electron.ipcRenderer.sendSync('simulate-mouse-double-click', x, y)
  },
  // 模拟鼠标右键单击
  simulateMouseRightClick: (x, y) => {
    console.log('插件请求 simulateMouseRightClick', { x, y })
    return electron.ipcRenderer.sendSync('simulate-mouse-right-click', x, y)
  },
  /**
   * 注册插件进入回调，并补发注册前收到的最新一次进入事件。
   * @param callback 插件进入回调
   * @returns 回调注册完成后结束的 Promise
   */
  onPluginEnter: async (callback) => {
    console.log('插件请求onPluginEnter')
    enterCallback = callback
    // 重复注册替换旧回调，晚注册仍可收到最近一次进入参数。
    replayPendingPluginEnterIfNeeded()
  },
  // 插件退出事件
  onPluginOut: async (callback) => {
    console.log('插件请求onPluginOut')
    if (callback && typeof callback === 'function') {
      pluginOutCallback = callback
      lazyPluginOut.attach()
    }
  },
  // 插件分离事件
  onPluginDetach: async (callback) => {
    console.log('插件请求onPluginDetach')
    if (callback && typeof callback === 'function') {
      pluginDetachCallback = callback
      lazyPluginDetach.attach()
    }
  },
  // 监听主搜索推送（mainPush 功能）
  onMainPush: (callback, selectCallback) => {
    console.log('插件注册 onMainPush')
    if (callback && typeof callback === 'function') {
      mainPushCallback = { callback, selectCallback }
      lazyMainPushQuery.attach()
      lazyMainPushSelect.attach()
    }
  },
  /**
   * 兼容旧进入 API，与 onPluginEnter 共用同一个回调和晚绑定缓存。
   * @param callback 插件进入回调
   * @returns 回调注册完成后结束的 Promise
   */
  onPluginReady: async (callback) => {
    console.log('插件请求onPluginReady')
    enterCallback = callback
    // 保持旧 API 与新 API 后注册覆盖前注册的兼容语义。
    replayPendingPluginEnterIfNeeded()
  },
  // 显示系统通知
  showNotification: async (body) => {
    return await electron.ipcRenderer.invoke('show-notification', body)
  },
  // 显示 toast 提示
  showToast: async (message, options = {}) => {
    const toastOptions = {
      message,
      ...options
    }
    return await electron.ipcRenderer.invoke('plugin:show-toast', toastOptions)
  },
  // 设置插件高度
  setExpendHeight: async (height) => {
    return await electron.ipcRenderer.invoke('set-expend-height', height)
  },
  // 设置子输入框 (插件模式下的搜索框)
  setSubInput: async (onChange, placeholder, isFocus = true) => {
    console.log('插件设置子输入框:', { placeholder, isFocus })
    // 保存回调（替换之前的）
    if (onChange && typeof onChange === 'function') {
      subInputChangeCallback = onChange
    }
    // 通知主进程更新 placeholder，并传递 isFocus 参数
    return await electron.ipcRenderer.invoke('set-sub-input', placeholder, isFocus)
  },
  // 移除子输入框（隐藏）
  removeSubInput: async () => {
    console.log('插件移除子输入框')
    subInputChangeCallback = null
    return await electron.ipcRenderer.invoke('remove-sub-input')
  },
  // 设置子输入框的值
  setSubInputValue: async (text) => {
    console.log('插件设置子输入框值:', text)
    return await electron.ipcRenderer.invoke('set-sub-input-value', text)
  },
  // 聚焦子输入框
  subInputFocus: () => {
    console.log('插件请求聚焦子输入框')
    return electron.ipcRenderer.sendSync('sub-input-focus')
  },
  // 子输入框失去焦点，插件应用获得焦点
  subInputBlur: () => {
    console.log('插件请求子输入框失去焦点')
    return electron.ipcRenderer.sendSync('sub-input-blur')
  },
  // 子输入框获得焦点并选中内容
  subInputSelect: () => {
    console.log('插件请求选中子输入框内容')
    return electron.ipcRenderer.sendSync('sub-input-select')
  },
  // 标准数据库 API - 完全兼容 UTools
  // 同步版本（供插件使用）
  db: {
    put: (doc) => electron.ipcRenderer.sendSync('db:put', doc),
    get: (id) => electron.ipcRenderer.sendSync('db:get', id),
    remove: (docOrId) => electron.ipcRenderer.sendSync('db:remove', docOrId),
    bulkDocs: (docs) => electron.ipcRenderer.sendSync('db:bulk-docs', docs),
    allDocs: (key) => electron.ipcRenderer.sendSync('db:all-docs', key),
    postAttachment: (id, attachment, type) =>
      electron.ipcRenderer.sendSync('db:post-attachment', id, attachment, type),
    getAttachment: (id) => electron.ipcRenderer.sendSync('db:get-attachment', id),
    getAttachmentType: (id) => electron.ipcRenderer.sendSync('db:get-attachment-type', id),

    // Promise API（供渲染进程使用）
    promises: {
      put: async (doc) => await electron.ipcRenderer.invoke('db:put', doc),
      get: async (id) => await electron.ipcRenderer.invoke('db:get', id),
      remove: async (docOrId) => await electron.ipcRenderer.invoke('db:remove', docOrId),
      bulkDocs: async (docs) => await electron.ipcRenderer.invoke('db:bulk-docs', docs),
      allDocs: async (key) => await electron.ipcRenderer.invoke('db:all-docs', key),
      postAttachment: async (id, attachment, type) =>
        await electron.ipcRenderer.invoke('db:post-attachment', id, attachment, type),
      getAttachment: async (id) => await electron.ipcRenderer.invoke('db:get-attachment', id),
      getAttachmentType: async (id) =>
        await electron.ipcRenderer.invoke('db:get-attachment-type', id)
    }
  },

  // dbStorage API - 类似 localStorage 的简化接口
  dbStorage: {
    setItem: (key, value) => electron.ipcRenderer.sendSync('db-storage:set-item', key, value),
    getItem: (key) => electron.ipcRenderer.sendSync('db-storage:get-item', key),
    removeItem: (key) => electron.ipcRenderer.sendSync('db-storage:remove-item', key)
  },

  // 动态 Feature API
  // 获取动态添加的 features（可选参数：指定要获取的 feature codes）
  getFeatures: (codes) => electron.ipcRenderer.sendSync('get-features', codes),
  // 设置动态 feature（如果已存在则更新）
  setFeature: (feature) => electron.ipcRenderer.sendSync('set-feature', feature),
  // 删除指定的动态 feature
  removeFeature: (code) => electron.ipcRenderer.sendSync('remove-feature', code),

  // 剪贴板相关API
  clipboard: {
    /**
     * 分页读取历史，默认沿用三参数查询。
     * @param {number} page 页码。
     * @param {number} pageSize 每页条数。
     * @param {string} [filter] 搜索关键词。
     * @param {{type?: 'text' | 'image' | 'file', projection?: 'full' | 'summary'}} [options] 分页前筛选的类型和返回内容的投影方式。
     * @returns {Promise<object>} 当前页及筛选后的总数，指定类型时回传 type。
     */
    getHistory: async (page, pageSize, filter, options) =>
      await electron.ipcRenderer.invoke(
        'clipboard:get-history',
        page,
        pageSize,
        filter,
        ...(options === undefined ? [] : [options])
      ),
    /**
     * 获取历史图片的显示路径。
     * @param {string} idOrPath 图片的历史 ID 或原图绝对路径。
     * @returns {Promise<string | null>} 缩略图路径或 null。
     */
    getImageThumbnail: async (idOrPath) =>
      await electron.ipcRenderer.invoke('clipboard:get-thumbnail', idOrPath),
    search: async (keyword) => await electron.ipcRenderer.invoke('clipboard:search', keyword),
    delete: async (id) => await electron.ipcRenderer.invoke('clipboard:delete', id),
    clear: async (type) => await electron.ipcRenderer.invoke('clipboard:clear', type),
    getStatus: async () => await electron.ipcRenderer.invoke('clipboard:get-status'),
    write: async (id, shouldPaste = true) =>
      await electron.ipcRenderer.invoke('clipboard:write', id, shouldPaste),
    // 写入内容到剪贴板（file 类型的 content 支持单路径或路径数组）
    writeContent: async (data, shouldPaste = true) =>
      await electron.ipcRenderer.invoke('clipboard:write-content', data, shouldPaste),
    updateConfig: async (config) =>
      await electron.ipcRenderer.invoke('clipboard:update-config', config),
    // 监听剪贴板变化事件
    onChange: async (callback) => {
      clipboardChangeCallback = callback
      if (callback) {
        lazyClipboardChange.attach()
      }
    }
  },
  // 复制文本到剪贴板
  copyText: (text) => electron.ipcRenderer.sendSync('copy-text', text),
  // 复制图片到剪贴板
  copyImage: (image) => electron.ipcRenderer.sendSync('copy-image', image),
  // 复制文件到剪贴板
  copyFile: (filePath) => electron.ipcRenderer.sendSync('copy-file', filePath),
  // 获取剪贴板中复制的文件列表
  getCopyedFiles: () => electron.ipcRenderer.sendSync('get-copyed-files'),
  // 获取系统路径
  getPath: (name) => electron.ipcRenderer.sendSync('get-path', name),
  // 显示文件保存对话框
  // 显示文件保存对话框
  showSaveDialog: (options) => electron.ipcRenderer.sendSync('show-save-dialog', options),
  // 显示文件打开对话框
  showOpenDialog: (options) => {
    const data = electron.ipcRenderer.sendSync('show-open-dialog', options)
    return data
  },
  /**
   * 启动宿主截图，结束后保持主窗口隐藏。
   * @param {Function | undefined} callback 接收截图和选区的回调。
   * @returns {Promise<void>} 截图结束并回调后完成的 Promise。
   */
  screenCapture: async (callback) => {
    // 由宿主统一安排隐藏窗口和取帧的时机。
    const { image, bounds } = await electron.ipcRenderer.invoke('screen-capture')
    if (typeof callback === 'function') callback(image, bounds)
  },
  // 屏幕取色
  screenColorPick: async (callback) => {
    const result = await electron.ipcRenderer.invoke('screen-color-pick')
    if (result.success && callback && typeof callback === 'function') {
      callback({ hex: result.hex, rgb: result.rgb })
    }
  },
  /**
   * 同步请求显示主窗口。
   * @returns {boolean} 显示成功时返回 true，分离窗口、自建窗口或唤起失败时返回 false。
   */
  showMainWindow: () => electron.ipcRenderer.sendSync('show-main-window'),
  // 拖动文件到外部
  startDrag: (filePath) => electron.ipcRenderer.send('start-drag-file', filePath),
  // 隐藏主窗口
  hideMainWindow: async (isRestorePreWindow = true) => {
    return await electron.ipcRenderer.invoke('hide-main-window', isRestorePreWindow)
  },
  // 隐藏窗口并粘贴文本到外部应用
  hideMainWindowPasteText: (text) => {
    return electron.ipcRenderer.sendSync('hide-main-window-paste-text', text)
  },
  // 隐藏窗口并粘贴图片到外部应用
  hideMainWindowPasteImage: (image) => {
    return electron.ipcRenderer.sendSync('hide-main-window-paste-image', image)
  },
  // 隐藏窗口并粘贴文件到外部应用
  hideMainWindowPasteFile: (filePath) => {
    return electron.ipcRenderer.sendSync('hide-main-window-paste-file', filePath)
  },
  // 隐藏窗口并模拟键入字符串到外部应用
  hideMainWindowTypeString: (text) => {
    return electron.ipcRenderer.sendSync('hide-main-window-type-string', text)
  },
  /**
   * 创建插件独立窗口并挂载允许调用的代理方法。
   * @param {string} url 窗口的本地页面地址。
   * @param {object} options 窗口创建配置。
   * @param {Function} [callback] 此窗口首次 DOM 就绪时执行的可选回调。
   * @returns {object} 包含窗口 ID 和可用窗口方法的代理。
   * @throws {Error} 主进程拒绝创建或窗口配置无效时抛出错误。
   */
  createBrowserWindow: (url, options, callback) => {
    // 同步创建窗口，返回 { id, methods[], invokes[], webContents: { id, methods[], invokes[] } }
    const wantsCallback = typeof callback === 'function'
    const result = ipcSendSync('createBrowserWindow', { url, options, wantsCallback })
    const winId = result.id

    // 创建通知经异步 IPC 送达，当前同步调用会先登记返回的窗口 ID。
    if (wantsCallback) {
      pluginWindowCallbacks.set(winId, callback)
      lazyPluginWindowCreation.attach()
    }

    // ── 挂载 BrowserWindow 同步方法 ──
    result.methods.forEach((method) => {
      result[method] = (...args) =>
        ipcSendSync('pluginBrowserWindowMethod', { id: winId, method, args })
    })
    delete result.methods

    // ── 挂载 BrowserWindow 异步方法 ──
    result.invokes.forEach((method) => {
      result[method] = (...args) =>
        ipcInvoke('pluginBrowserWindowInvoke', { id: winId, method, args })
    })
    delete result.invokes

    // ── 挂载 WebContents 同步方法 ──
    result.webContents.methods.forEach((method) => {
      result.webContents[method] = (...args) =>
        ipcSendSync('pluginBrowserWindowMethod', {
          id: winId,
          target: 'webContents',
          method,
          args
        })
    })
    delete result.webContents.methods

    // ── 挂载 WebContents 异步方法 ──
    result.webContents.invokes.forEach((method) => {
      result.webContents[method] = (...args) =>
        ipcInvoke('pluginBrowserWindowInvoke', {
          id: winId,
          target: 'webContents',
          method,
          args
        })
    })
    delete result.webContents.invokes

    return result
  },
  // 退出插件
  outPlugin: async (isKill = false) => {
    return await electron.ipcRenderer.invoke('out-plugin', isKill)
  },
  // 发送消息到父窗口
  sendToParent: (channel, ...args) => {
    electron.ipcRenderer.send('send-to-parent', channel, ...args)
  },
  // 获取主显示器信息
  getPrimaryDisplay: () => electron.ipcRenderer.sendSync('get-primary-display'),
  // 获取所有显示器
  getAllDisplays: () => electron.ipcRenderer.sendSync('get-all-displays'),
  // 获取鼠标光标的屏幕坐标
  getCursorScreenPoint: () => electron.ipcRenderer.sendSync('get-cursor-screen-point'),
  // 获取最接近指定点的显示器
  getDisplayNearestPoint: (point) =>
    electron.ipcRenderer.sendSync('get-display-nearest-point', point),
  // 获取桌面捕获源
  desktopCaptureSources: async (options) =>
    await electron.ipcRenderer.invoke('desktop-capture-sources', options),
  // DIP 坐标转屏幕物理坐标
  dipToScreenPoint: (point) => electron.ipcRenderer.sendSync('dip-to-screen-point', point),
  // 屏幕物理坐标转 DIP 坐标
  screenToDipPoint: (point) => electron.ipcRenderer.sendSync('screen-to-dip-point', point),
  // DIP 区域转屏幕物理区域
  dipToScreenRect: (rect) => electron.ipcRenderer.sendSync('dip-to-screen-rect', rect),
  // 检查当前插件是否处于开发模式
  isDev: () => electron.ipcRenderer.sendSync('is-dev'),
  // 获取当前 WebContents ID
  getWebContentsId: () => electron.ipcRenderer.sendSync('get-web-contents-id'),
  // 使用系统默认程序打开 URL
  shellOpenExternal: (url) => electron.ipcRenderer.sendSync('shell-open-external', url),
  // 使用系统默认方式打开文件或文件夹
  shellOpenPath: (fullPath) => electron.ipcRenderer.sendSync('shell-open-path', fullPath),
  // 在文件管理器中显示文件
  shellShowItemInFolder: (fullPath) =>
    electron.ipcRenderer.sendSync('shell-show-item-in-folder', fullPath),
  // 播放系统提示音
  shellBeep: () => electron.ipcRenderer.sendSync('shell-beep'),
  // 将文件移动到回收站
  shellTrashItem: (fullPath) => electron.ipcRenderer.invoke('shell-trash-item', fullPath),
  // 读取当前文件管理器窗口的文件夹路径（macOS: Finder / Windows: Explorer）
  readCurrentFolderPath: () => electron.ipcRenderer.invoke('plugin:read-current-folder-path'),
  // 读取当前浏览器窗口 URL（前提当前活动系统窗口是受支持浏览器）
  readCurrentBrowserUrl: () => electron.ipcRenderer.invoke('plugin:read-current-browser-url'),
  // 申请宿主高级 API（internal）使用权限，附带要申请的 API 通道名列表与用途说明
  requestInternalApiPermissions: (apis, reason) =>
    electron.ipcRenderer.invoke('plugin:request-internal-api-permissions', apis, reason),
  // 等待用户处理本次申请，再返回本次申请中已生效的通道。
  requestInternalApiPermissionsAndWait: (apis, reason) =>
    electron.ipcRenderer.invoke('plugin:request-internal-api-permissions-and-wait', apis, reason),
  // 查询当前插件自身的高级 API 授权状态（fullAccess / granted / pending）
  getInternalApiPermissions: () =>
    electron.ipcRenderer.invoke('plugin:get-internal-api-permissions'),
  // 获取文件系统图标（返回 base64 Data URL，同步）
  getFileIcon: (filePath) => electron.ipcRenderer.sendSync('get-file-icon', filePath),
  // 插件跳转
  redirect: (label, payload) =>
    electron.ipcRenderer.sendSync('ztools-redirect', { label, payload }),
  // 跳转到快捷键设置
  redirectHotKeySetting: (cmdLabel) =>
    electron.ipcRenderer.sendSync('ztools-redirect-hotkey-setting', cmdLabel),
  // 跳转到 AI 模型设置
  redirectAiModelsSetting: () => electron.ipcRenderer.sendSync('ztools-redirect-ai-models-setting'),
  // HTTP 请求头设置
  http: {
    // 设置请求头
    setHeaders: (headers) => electron.ipcRenderer.sendSync('http-set-headers', headers),
    // 获取当前请求头配置
    getHeaders: () => electron.ipcRenderer.sendSync('http-get-headers'),
    // 清除请求头配置
    clearHeaders: () => electron.ipcRenderer.sendSync('http-clear-headers')
  },

  // 注册插件工具处理器（用于 MCP 工具暴露）。
  registerTool: (name, handler) => {
    const toolName = typeof name === 'string' ? name.trim() : ''
    if (!toolName) {
      throw new Error('工具名称不能为空')
    }
    if (typeof handler !== 'function') {
      throw new Error(`工具 "${toolName}" 的处理器必须是函数`)
    }

    registeredTools.set(toolName, handler)
    const result = electron.ipcRenderer.sendSync('plugin:tool-register', toolName)
    if (!result?.success) {
      registeredTools.delete(toolName)
      throw new Error(result?.error || `工具 "${toolName}" 注册失败`)
    }
  },

  // 由主进程回调执行已注册的工具处理器，不对插件开发者直接暴露。
  __invokeRegisteredTool: async (name, input) => {
    const toolName = typeof name === 'string' ? name.trim() : ''
    const handler = registeredTools.get(toolName)
    if (!handler) {
      throw new Error(`工具 "${toolName}" 未注册`)
    }
    return await handler(input ?? {})
  },

  // 注册 provider（翻译、OCR 等）处理器。
  // 首参 key 需与 plugin.json 的 providers 字段 key 一致；type 由声明决定。
  // 一个插件可对同一 type 声明多条（如 baidu / google 都为 translation），只要 key 不同。
  registerProvider: (key, handler) => {
    const providerKey = typeof key === 'string' ? key.trim() : ''
    if (!providerKey) {
      throw new Error('provider key 不能为空')
    }
    if (typeof handler !== 'function') {
      throw new Error(`provider "${providerKey}" 的处理器必须是函数`)
    }

    registeredProviders.set(providerKey, handler)
    const result = electron.ipcRenderer.sendSync('plugin:provider-register', providerKey)
    if (!result?.success) {
      registeredProviders.delete(providerKey)
      throw new Error(result?.error || `provider "${providerKey}" 注册失败`)
    }
  },

  // 由主进程回调执行已注册的 provider 处理器，不对插件开发者直接暴露。
  __invokeRegisteredProvider: async (key, input) => {
    const providerKey = typeof key === 'string' ? key.trim() : ''
    const handler = registeredProviders.get(providerKey)
    if (!handler) {
      throw new Error(`provider "${providerKey}" 未注册`)
    }
    return await handler(input ?? {})
  },

  // ==================== 作为消费方调用其它 provider 的能力 ====================
  // 查询/调用入口统一经 plugin.api 分发器走主进程 providerManager，不在 preload 侧持有状态。
  providers: {
    // 查询某 type 下全部渠道，每个渠道带 isDefault 标记。type 缺省时返回所有 type 的渠道。
    getProviders: async (type) => {
      return await ipcInvoke('providersGetProviders', { type })
    },
    // 单独查询某 type 的默认渠道（无可用时返回 null）。
    getDefaultProvider: async (type) => {
      return await ipcInvoke('providersGetDefault', { type })
    },
    // 统一调用入口：providerId 可选，缺省走该 type 的默认渠道。
    invokeProvider: async (type, input, providerId) => {
      return await ipcInvoke('providersInvoke', { type, input, providerId })
    }
  },

  // 翻译便捷封装：ztools.translate(text, { from?, to?, providerId? }) → { text, detectedFrom? }
  translate: async (text, options = {}) => {
    const { from, to, providerId } = options || {}
    return await ipcInvoke('providersInvoke', {
      type: 'translation',
      input: { text, from, to },
      providerId
    })
  },

  // OCR 便捷封装：ztools.ocr(image, { lang?, providerId? }) → { text, blocks?, confidence? }
  ocr: async (image, options = {}) => {
    const { lang, providerId } = options || {}
    return await ipcInvoke('providersInvoke', {
      type: 'ocr',
      input: { image, lang },
      providerId
    })
  },

  // AI 调用 API
  ai: (option, streamCallback) => {
    const requestId = Math.random().toString(36).substr(2, 9)

    // 创建 PromiseLike 对象
    const promiseLike = {
      abort: () => {
        electron.ipcRenderer.invoke('plugin:ai-abort', requestId)
      }
    }

    if (streamCallback && typeof streamCallback === 'function') {
      // 流式调用
      const streamListener = (event, chunk) => {
        streamCallback(chunk)
      }

      // 监听流式数据
      electron.ipcRenderer.on(`plugin:ai-stream-${requestId}`, streamListener)

      // 创建 Promise
      const promise = electron.ipcRenderer
        .invoke('plugin:ai-call-stream', requestId, option)
        .then((result) => {
          // 移除监听器
          electron.ipcRenderer.removeListener(`plugin:ai-stream-${requestId}`, streamListener)
          if (!result.success) {
            throw new Error(result.error || 'AI 调用失败')
          }
        })
        .catch((error) => {
          // 移除监听器
          electron.ipcRenderer.removeListener(`plugin:ai-stream-${requestId}`, streamListener)
          throw error
        })

      // 合并 Promise 和 abort 方法
      Object.setPrototypeOf(promiseLike, promise)
      promiseLike.then = promise.then.bind(promise)
      promiseLike.catch = promise.catch.bind(promise)
      promiseLike.finally = promise.finally.bind(promise)

      return promiseLike
    } else {
      // 非流式调用
      const promise = electron.ipcRenderer
        .invoke('plugin:ai-call', requestId, option)
        .then((result) => {
          if (!result.success) {
            throw new Error(result.error || 'AI 调用失败')
          }
          return result.data
        })

      // 合并 Promise 和 abort 方法
      Object.setPrototypeOf(promiseLike, promise)
      promiseLike.then = promise.then.bind(promise)
      promiseLike.catch = promise.catch.bind(promise)
      promiseLike.finally = promise.finally.bind(promise)

      return promiseLike
    }
  },

  /**
   * 发起一次不会自动执行工具的流式 AI 请求。
   * @param {Record<string, unknown>} option 模型、消息、工具和生成选项
   * @param {(event: Record<string, unknown>) => void} eventCallback 流式协议事件回调
   * @returns {Promise<Record<string, unknown>> & {abort: () => void}} 可中止的完整响应 Promise
   */
  aiChat: (option, eventCallback) => {
    const requestId = Math.random().toString(36).slice(2, 11)
    const eventName = `plugin:ai-chat-event-${requestId}`
    let finishEventDelivery
    let deliveryTimer
    const eventDelivery = new Promise((resolve) => {
      finishEventDelivery = resolve
      // 宿主异常退出时不能让插件请求永久挂起，超时仅作为旧宿主兼容兜底。
      deliveryTimer = setTimeout(resolve, 1_000)
    })
    const listener = (_event, payload) => {
      if (payload?.type === '__ztools_ai_chat_delivery_end__') {
        clearTimeout(deliveryTimer)
        finishEventDelivery()
        return
      }
      if (typeof eventCallback === 'function') eventCallback(payload)
    }
    electron.ipcRenderer.on(eventName, listener)

    // IPC 只传递普通对象；在插件侧恢复带稳定字段的 Error。
    const promise = electron.ipcRenderer
      .invoke('plugin:ai-chat', requestId, option)
      .then(async (result) => {
        // 等待普通流事件通道的结束哨兵，保证 await 返回时增量回调已经完整执行。
        await eventDelivery
        if (result?.success) return result.data
        const failure =
          result?.error && typeof result.error === 'object'
            ? result.error
            : { message: result?.error || 'AI 调用失败', code: 'UNKNOWN' }
        const error = new Error(failure.message || 'AI 调用失败')
        Object.assign(error, failure, { failure })
        throw error
      })
      .finally(() => {
        // 成功、失败和取消都必须释放本请求的事件监听器。
        clearTimeout(deliveryTimer)
        electron.ipcRenderer.removeListener(eventName, listener)
      })
    promise.abort = () => {
      electron.ipcRenderer.invoke('plugin:ai-abort', requestId)
    }
    return promise
  },

  // 获取所有可用 AI 模型
  allAiModels: async () => {
    const result = await electron.ipcRenderer.invoke('plugin:ai-all-models')
    if (!result.success) {
      throw new Error(result.error || '获取 AI 模型列表失败')
    }
    return result.data || []
  },

  // 内置插件专用 API（仅限内置插件调用）
  internal: {
    // ==================== 数据库 API (ZTOOLS/ 命名空间) ====================
    dbPut: async (key, value) => await electron.ipcRenderer.invoke('internal:db-put', key, value),
    dbGet: async (key) => await electron.ipcRenderer.invoke('internal:db-get', key),
    /**
     * 把给定字段合并到主进程中的最新通用设置。
     * @param {Record<string, unknown>} patch 本次要写入的字段。
     * @returns {Promise<object>} 数据库写入结果。
     */
    patchGeneralSettings: (patch) =>
      electron.ipcRenderer.invoke('internal:patch-general-settings', patch),

    // ==================== 应用启动 API ====================
    launch: async (params) => await electron.ipcRenderer.invoke('internal:launch', params),
    quitApp: async () => await electron.ipcRenderer.invoke('internal:quit-app'),

    // ==================== 指令管理 API ====================
    // 返回设置插件使用的原始指令快照，用于构建 alias 可选目标列表。
    // 这里返回的是主进程整理后的 canonical commands，不包含主窗口搜索阶段注入的 alias 搜索字段。
    getCommands: async () => await electron.ipcRenderer.invoke('internal:get-commands'),
    // 保存完整 alias store。主进程会负责归一化、持久化，并触发 commands cache 失效与主窗口刷新。
    updateCommandAliases: async (aliases) =>
      await electron.ipcRenderer.invoke('internal:update-command-aliases', aliases),

    // ==================== 本地启动管理 API ====================
    localShortcuts: {
      getAll: async () => await electron.ipcRenderer.invoke('local-shortcuts:get-all'),
      add: async (type) => await electron.ipcRenderer.invoke('local-shortcuts:add', type),
      addByPath: async (filePath) =>
        await electron.ipcRenderer.invoke('local-shortcuts:add-by-path', filePath),
      delete: async (id) => await electron.ipcRenderer.invoke('local-shortcuts:delete', id),
      deleteWhenNotExist: async () =>
        await electron.ipcRenderer.invoke('local-shortcuts:delete-when-not-exist'),
      open: async (path) => await electron.ipcRenderer.invoke('local-shortcuts:open', path),
      updateAlias: async (id, alias) =>
        await electron.ipcRenderer.invoke('local-shortcuts:update-alias', id, alias),
      // 手动重新扫描单个扫描范围，返回本次读取状态
      rescan: async (id) => await electron.ipcRenderer.invoke('local-shortcuts:rescan', id),
      // 请求主进程后台校验所有扫描范围签名
      verifyScanScopes: async () =>
        await electron.ipcRenderer.invoke('local-shortcuts:verify-scan-scopes')
    },

    // ==================== 插件管理 API ====================
    getPlugins: async () => await electron.ipcRenderer.invoke('internal:get-plugins'),
    getDisabledPlugins: async () =>
      await electron.ipcRenderer.invoke('internal:get-disabled-plugins'),
    setPluginDisabled: async (pluginPath, disabled) =>
      await electron.ipcRenderer.invoke('internal:set-plugin-disabled', pluginPath, disabled),
    getAllPlugins: async () => await electron.ipcRenderer.invoke('internal:get-all-plugins'),
    setPluginMainPushEnabled: async (pluginName, enabled) =>
      await electron.ipcRenderer.invoke(
        'internal:set-plugin-main-push-enabled',
        pluginName,
        enabled
      ),
    selectPluginFile: async () => await electron.ipcRenderer.invoke('internal:select-plugin-file'),
    importPlugin: async () => await electron.ipcRenderer.invoke('internal:import-plugin'),
    getDevProjects: async () => await electron.ipcRenderer.invoke('internal:get-dev-projects'),
    updateDevProjectsOrder: async (pluginNames) =>
      await electron.ipcRenderer.invoke('internal:update-dev-projects-order', pluginNames),
    readPluginInfoFromZpx: async (zpxPath) =>
      await electron.ipcRenderer.invoke('internal:read-plugin-info-from-zpx', zpxPath),
    installPluginFromPath: async (zpxPath) =>
      await electron.ipcRenderer.invoke('internal:install-plugin-from-path', zpxPath),
    importDevPlugin: async (pluginPath) =>
      await electron.ipcRenderer.invoke('internal:import-dev-plugin', pluginPath),
    scaffoldDevProject: async (params) =>
      await electron.ipcRenderer.invoke('internal:scaffold-dev-project', params),
    updateDevProjectMeta: async (projectName, meta) =>
      await electron.ipcRenderer.invoke('internal:update-dev-project-meta', projectName, meta),
    upsertDevProjectByConfigPath: async (pluginJsonPath) =>
      await electron.ipcRenderer.invoke(
        'internal:upsert-dev-project-by-config-path',
        pluginJsonPath
      ),
    removeDevProject: async (pluginName) =>
      await electron.ipcRenderer.invoke('internal:remove-dev-project', pluginName),
    installDevPlugin: async (pluginPath) =>
      await electron.ipcRenderer.invoke('internal:install-dev-plugin', pluginPath),
    uninstallDevPlugin: async (pluginPath) =>
      await electron.ipcRenderer.invoke('internal:uninstall-dev-plugin', pluginPath),
    validateDevProject: async (pluginName) =>
      await electron.ipcRenderer.invoke('internal:validate-dev-project', pluginName),
    selectDevProjectConfig: async (pluginName, configPath) =>
      await electron.ipcRenderer.invoke(
        'internal:select-dev-project-config',
        pluginName,
        configPath
      ),
    packageDevProject: async (pluginName, packagePath, version, outputMode) =>
      await electron.ipcRenderer.invoke(
        'internal:package-dev-project',
        pluginName,
        packagePath,
        version,
        outputMode
      ),
    deletePlugin: async (pluginPath, options) =>
      await electron.ipcRenderer.invoke('internal:delete-plugin', pluginPath, options),
    getRunningPlugins: async () =>
      await electron.ipcRenderer.invoke('internal:get-running-plugins'),
    killPlugin: async (pluginPath) =>
      await electron.ipcRenderer.invoke('internal:kill-plugin', pluginPath),
    /**
     * 读取当前账号的市场安装记录。
     * @returns {Promise<Array>} 按安装时间排序的记录。
     */
    getMarketInstallHistory: () =>
      electron.ipcRenderer.invoke('internal:get-market-install-history'),
    /**
     * 删除当前账号所选未安装插件的历史。
     * @param {string} username 设置页显示的账号。
     * @param {string[]} names 选中的插件名称。
     * @returns {Promise<{removed: number, installed: number, failed: number, error?: string}>} 删除结果。
     */
    deleteMarketInstallHistory: (username, names) =>
      electron.ipcRenderer.invoke('internal:delete-market-install-history', username, names),
    /**
     * 将本机兼容的市场插件合并到当前账号记录。
     * @param {string} username 设置页显示的账号。
     * @returns {Promise<{added: number, failed: number, error?: string}>} 合并结果。
     */
    mergeLocalMarketInstallHistory: (username) =>
      electron.ipcRenderer.invoke('internal:merge-local-market-install-history', username),
    fetchPluginMarket: async () =>
      await electron.ipcRenderer.invoke('internal:fetch-plugin-market'),
    fetchPluginMarketPlatforms: async (name) =>
      await electron.ipcRenderer.invoke('internal:fetch-plugin-market-platforms', name),
    fetchPluginMarketRecommendations: async (limit) =>
      await electron.ipcRenderer.invoke('internal:fetch-plugin-market-recommendations', limit),
    fetchPluginMarketComments: async (pluginName, page, pageSize, anchorId) =>
      await electron.ipcRenderer.invoke(
        'internal:fetch-plugin-market-comments',
        pluginName,
        page,
        pageSize,
        anchorId
      ),
    createPluginMarketComment: async (input) =>
      await electron.ipcRenderer.invoke('internal:create-plugin-market-comment', input),
    togglePluginMarketCommentLike: async (commentId) =>
      await electron.ipcRenderer.invoke('internal:toggle-plugin-market-comment-like', commentId),
    deletePluginMarketComment: async (commentId) =>
      await electron.ipcRenderer.invoke('internal:delete-plugin-market-comment', commentId),
    notificationSummary: async () =>
      await electron.ipcRenderer.invoke('internal:notification-summary'),
    notificationList: async (beforeId, limit, unreadOnly) =>
      await electron.ipcRenderer.invoke('internal:notification-list', beforeId, limit, unreadOnly),
    notificationMarkRead: async (id) =>
      await electron.ipcRenderer.invoke('internal:notification-mark-read', id),
    notificationMarkAllRead: async () =>
      await electron.ipcRenderer.invoke('internal:notification-mark-all-read'),
    notificationArchive: async (id) =>
      await electron.ipcRenderer.invoke('internal:notification-archive', id),
    installPluginFromMarket: async (plugin) =>
      await electron.ipcRenderer.invoke('internal:install-plugin-from-market', plugin),
    cancelPluginMarketDownload: async (pluginNameOrTaskId) =>
      await electron.ipcRenderer.invoke(
        'internal:cancel-plugin-market-download',
        pluginNameOrTaskId
      ),
    onPluginMarketDownloadProgress: (callback) => {
      const handler = (_event, payload) => callback(payload)
      electron.ipcRenderer.on('plugin-market-download-progress', handler)
      return () => {
        electron.ipcRenderer.removeListener('plugin-market-download-progress', handler)
      }
    },
    installPluginFromNpm: async (options) =>
      await electron.ipcRenderer.invoke('internal:install-plugin-from-npm', options),
    getPluginReadme: async (pluginPathOrName, pluginName) =>
      await electron.ipcRenderer.invoke('internal:get-plugin-readme', pluginPathOrName, pluginName),
    getPluginReleaseHistory: async (pluginName, offset) =>
      await electron.ipcRenderer.invoke('internal:get-plugin-release-history', pluginName, offset),
    getPluginDocKeys: async (pluginRef) =>
      await electron.ipcRenderer.invoke('internal:get-plugin-doc-keys', pluginRef),
    getPluginDoc: async (pluginRef, docKey) =>
      await electron.ipcRenderer.invoke('internal:get-plugin-doc', pluginRef, docKey),
    deletePluginDoc: async (pluginRef, docKey) =>
      await electron.ipcRenderer.invoke('internal:delete-plugin-doc', pluginRef, docKey),
    exportPluginDoc: async (pluginRef, docKey) =>
      await electron.ipcRenderer.invoke('internal:export-plugin-doc', pluginRef, docKey),
    getPluginDataStats: async () =>
      await electron.ipcRenderer.invoke('internal:get-plugin-data-stats'),
    clearPluginData: async (pluginRef) =>
      await electron.ipcRenderer.invoke('internal:clear-plugin-data', pluginRef),
    exportAllPlugins: async () => await electron.ipcRenderer.invoke('internal:export-all-plugins'),
    getPluginMemoryInfo: async (pluginPath) =>
      await electron.ipcRenderer.invoke('internal:get-plugin-memory-info', pluginPath),

    // ==================== 全局快捷键 API ====================
    registerGlobalShortcut: async (shortcut, target, autoCopy, preScreenshotOptimization) =>
      await electron.ipcRenderer.invoke(
        'internal:register-global-shortcut',
        shortcut,
        target,
        autoCopy,
        preScreenshotOptimization
      ),
    unregisterGlobalShortcut: async (shortcut) =>
      await electron.ipcRenderer.invoke('internal:unregister-global-shortcut', shortcut),
    updateGlobalShortcutConfig: async (shortcut, config) =>
      await electron.ipcRenderer.invoke('internal:update-global-shortcut-config', shortcut, config),
    startHotkeyRecording: async () =>
      await electron.ipcRenderer.invoke('internal:start-hotkey-recording'),
    updateShortcut: async (shortcut) =>
      await electron.ipcRenderer.invoke('internal:update-shortcut', shortcut),
    getCurrentShortcut: async () =>
      await electron.ipcRenderer.invoke('internal:get-current-shortcut'),
    /**
     * 监听主进程广播的快捷键录制结果。
     * @param {(shortcut: string) => void} callback 接收快捷键字符串的回调函数。
     * @returns {() => void} 用于移除本次录制监听的清理函数。
     */
    onHotkeyRecorded: (callback) => {
      if (callback && typeof callback === 'function') {
        // 按实例登记回调并在存在订阅方时挂载底层 IPC 监听。
        hotkeyRecordedCallbacks.add(callback)
        lazyHotkeyRecorded.attach()
        return () => {
          // 清理当前实例回调；全部实例卸载后同步释放 IPC 监听避免残留泄漏。
          hotkeyRecordedCallbacks.delete(callback)
          if (hotkeyRecordedCallbacks.size === 0) {
            lazyHotkeyRecorded.detach()
          }
        }
      }
      return () => {}
    },

    // ==================== 应用快捷键 API ====================
    registerAppShortcut: async (shortcut, target) =>
      await electron.ipcRenderer.invoke('internal:register-app-shortcut', shortcut, target),
    unregisterAppShortcut: async (shortcut) =>
      await electron.ipcRenderer.invoke('internal:unregister-app-shortcut', shortcut),

    // ==================== 系统设置 API ====================
    setWindowOpacity: async (opacity) =>
      await electron.ipcRenderer.invoke('internal:set-window-opacity', opacity),
    /**
     * 读取宿主窗口当前显示的明暗背景覆盖值。
     * @returns {Promise<Partial<Record<'light' | 'dark', string>>>} 当前背景覆盖值的 Promise。
     */
    getWindowBackground: async () =>
      await electron.ipcRenderer.invoke('internal:get-window-background'),
    /**
     * 监听宿主窗口背景覆盖值的变化。
     * @param {(background: Partial<Record<'light' | 'dark', string>>) => void} callback 接收最新背景的回调。
     * @returns {() => void} 用于移除本次监听的清理函数。
     */
    onUpdateWindowBackground: (callback) => {
      /**
       * 将背景数据传给插件回调。
       * @param {Electron.IpcRendererEvent} _event IPC 事件，仅在预加载侧使用。
       * @param {Partial<Record<'light' | 'dark', string>>} background 最新的背景覆盖值。
       * @returns {void} 无返回值。
       */
      const handler = (_event, background) => callback(background)

      // 为本次订阅单独注册监听器，供清理时精确移除。
      electron.ipcRenderer.on('update-window-background', handler)
      /**
       * 移除本次注册的背景监听。
       * @returns {void} 无返回值。
       */
      return () => {
        electron.ipcRenderer.removeListener('update-window-background', handler)
      }
    },
    /**
     * 预览、保存或重置指定主题的窗口背景色。
     * @param {'light' | 'dark'} mode 要更新的主题
     * @param {string | null} color RGBA 色值，null 在预览时恢复保存值，在保存时移除覆盖值
     * @param {boolean} preview 是否仅更新窗口预览
     * @returns {Promise<void>} 主进程完成更新后结束的 Promise
     */
    updateWindowBackground: (mode, color, preview) =>
      electron.ipcRenderer.invoke('internal:update-window-background', mode, color, preview),
    setWindowDefaultHeight: async (height) =>
      await electron.ipcRenderer.invoke('internal:set-window-default-height', height),
    /**
     * 将主窗口顶部栏密度切换同步到宿主运行时。
     * @param {boolean} enabled 是否启用紧凑顶部栏
     * @returns {Promise<object>} 主进程返回的应用结果
     */
    setCompactMainWindowHeader: async (enabled) =>
      await electron.ipcRenderer.invoke('internal:set-compact-main-window-header', enabled),
    getWindowMaterial: async () =>
      await electron.ipcRenderer.invoke('internal:get-window-material'),
    selectAvatar: async () => await electron.ipcRenderer.invoke('internal:select-avatar'),
    setTheme: async (theme) => await electron.ipcRenderer.invoke('internal:set-theme', theme),
    setTrayIconVisible: async (visible) =>
      await electron.ipcRenderer.invoke('internal:set-tray-icon-visible', visible),
    setLaunchAtLogin: async (enabled) =>
      await electron.ipcRenderer.invoke('internal:set-launch-at-login', enabled),
    getLaunchAtLogin: async () => await electron.ipcRenderer.invoke('internal:get-launch-at-login'),
    selectImageFile: async () => await electron.ipcRenderer.invoke('internal:select-image-file'),
    /**
     * 选择并托管主搜索窗口壁纸，超宽图片由主进程负责压缩。
     * @returns {Promise<object>} 托管壁纸文件信息或错误结果
     */
    selectSearchWallpaper: async () =>
      await electron.ipcRenderer.invoke('internal:select-search-wallpaper'),
    setProxyConfig: async (config) =>
      await electron.ipcRenderer.invoke('internal:set-proxy-config', config),
    getAppVersion: async () => await electron.ipcRenderer.invoke('get-app-version'),
    getSystemVersions: async () => await electron.ipcRenderer.invoke('get-system-versions'),
    getPlatform: () => electron.ipcRenderer.sendSync('internal:get-platform'),

    // 通知主渲染进程更新搜索框提示文字
    updatePlaceholder: async (placeholder) =>
      await electron.ipcRenderer.invoke('internal:update-placeholder', placeholder),
    // 通知主渲染进程更新头像
    updateAvatar: async (avatar) =>
      await electron.ipcRenderer.invoke('internal:update-avatar', avatar),
    // 通知主渲染进程更新自动粘贴配置
    updateAutoPaste: async (autoPaste) =>
      await electron.ipcRenderer.invoke('internal:update-auto-paste', autoPaste),
    // 通知主渲染进程更新自动清空配置
    updateAutoClear: async (autoClear) =>
      await electron.ipcRenderer.invoke('internal:update-auto-clear', autoClear),
    // 通知主渲染进程更新自动返回搜索配置
    updateAutoBackToSearch: async (autoBackToSearch) =>
      await electron.ipcRenderer.invoke('internal:update-auto-back-to-search', autoBackToSearch),
    /**
     * 更新插件内按 ESC 时是否直接隐藏主窗口。
     * @param {boolean} enabled 是否直接隐藏主窗口
     * @returns {Promise<object>} 主进程返回的应用结果
     */
    updateHideMainWindowOnPluginEsc: async (enabled) =>
      await electron.ipcRenderer.invoke('internal:update-hide-main-window-on-plugin-esc', enabled),
    updateWindowPositionStrategy: async (strategy) =>
      await electron.ipcRenderer.invoke('internal:update-window-position-strategy', strategy),
    // 通知主渲染进程更新显示最近使用配置
    updateShowRecentInSearch: async (showRecentInSearch) =>
      await electron.ipcRenderer.invoke(
        'internal:update-show-recent-in-search',
        showRecentInSearch
      ),
    // 通知主渲染进程更新匹配推荐配置
    updateMatchRecommendation: async (showMatchRecommendation) =>
      await electron.ipcRenderer.invoke(
        'internal:update-match-recommendation',
        showMatchRecommendation
      ),
    // 通知主渲染进程更新最近使用行数
    updateRecentRows: async (rows) =>
      await electron.ipcRenderer.invoke('internal:update-recent-rows', rows),
    // 通知主渲染进程更新固定栏行数
    updatePinnedRows: async (rows) =>
      await electron.ipcRenderer.invoke('internal:update-pinned-rows', rows),
    // 通知主渲染进程更新搜索框模式
    updateSearchMode: async (mode) =>
      await electron.ipcRenderer.invoke('internal:update-search-mode', mode),
    /**
     * 将已保存的搜索偏好发送给宿主搜索页。
     * @param {object} preferences 完整的主搜索偏好。
     * @returns {Promise<object>} IPC 返回的更新结果。
     */
    updateSearchPreferences: async (preferences) => {
      // 四项偏好作为一份快照转发，宿主无需分别监听每个开关。
      return await electron.ipcRenderer.invoke('internal:update-search-preferences', preferences)
    },
    // 通知主渲染进程更新 Tab 键功能配置
    updateTabKeyFunction: async (mode) =>
      await electron.ipcRenderer.invoke('internal:update-tab-key-function', mode),
    // 通知主渲染进程更新 Tab 键目标指令
    updateTabTarget: async (target) =>
      await electron.ipcRenderer.invoke('internal:update-tab-target', target),
    // 通知主渲染进程更新空格打开指令配置
    updateSpaceOpenCommand: async (enabled) =>
      await electron.ipcRenderer.invoke('internal:update-space-open-command', enabled),
    // 通知主渲染进程更新悬浮球双击目标指令
    updateFloatingBallDoubleClickCommand: async (command) =>
      await electron.ipcRenderer.invoke(
        'internal:update-floating-ball-double-click-command',
        command
      ),
    // 通知主渲染进程更新本地应用搜索配置
    updateLocalAppSearch: async (enabled) =>
      await electron.ipcRenderer.invoke('internal:update-local-app-search', enabled),
    // 通知主渲染进程更新主题色
    updatePrimaryColor: async (primaryColor, customColor) =>
      await electron.ipcRenderer.invoke('internal:update-primary-color', primaryColor, customColor),
    /**
     * 在独立菜单窗口中显示插件操作菜单。
     * @param {object[]} items 可跨进程传输的菜单条目。
     * @param {object} [options] 菜单触发器锚点及定位选项。
     * @returns {Promise<string | null>} 选中的菜单项 ID，取消时为 null。
     */
    showGlassContextMenu: async (items, options) =>
      await electron.ipcRenderer.invoke('internal:show-glass-context-menu', items, options),
    /**
     * 请求立即关闭该插件视图打开的独立菜单。
     * @param {number} [callerRequestId] 可选的调用方请求序号，传入时仅关闭指定菜单。
     * @returns {Promise<boolean>} 菜单是否已关闭。
     */
    closeGlassContextMenu: (callerRequestId) =>
      electron.ipcRenderer.invoke('internal:close-glass-context-menu', callerRequestId),
    /**
     * 为插件视图打开一个独立浮层会话。
     * @param {object} request 会话 ID、锚点与浮层载荷。
     * @returns {Promise<boolean>} 主进程是否接受请求。
     */
    openFloatingPopover: (request) =>
      electron.ipcRenderer.invoke('internal:floating-popover-open', request),
    /**
     * 同步插件视图所持有会话的载荷。
     * @param {string} sessionId 调用方会话 ID。
     * @param {object} payload 更新后的浮层载荷。
     * @param {object} [anchor] 可选的调用方视口锚点。
     * @returns {Promise<boolean>} 主进程是否接收更新。
     */
    syncFloatingPopover: (sessionId, payload, anchor) =>
      electron.ipcRenderer.invoke('internal:floating-popover-sync', sessionId, payload, anchor),
    /**
     * 关闭插件视图所持有的浮层会话。
     * @param {string} sessionId 调用方会话 ID。
     * @returns {Promise<boolean>} 主进程是否关闭了该会话。
     */
    closeFloatingPopover: (sessionId) =>
      electron.ipcRenderer.invoke('internal:floating-popover-close', sessionId),
    /**
     * 订阅属于本插件页面的浮层事件。
     * @param {Function} callback 接收浮层事件的函数。
     * @returns {Function} 移除本次订阅的函数。
     */
    onFloatingPopoverEvent: (callback) => {
      /**
       * 转发会话数据，避免向插件暴露 Electron 事件对象。
       * @param {object} _event Electron IPC 事件。
       * @param {object} data 浮层更新或关闭数据。
       * @returns {void} 无返回值。
       */
      const handler = (_event, data) => callback(data)
      electron.ipcRenderer.on('floating-popover:event', handler)
      /**
       * 移除这次注册的事件监听。
       * @returns {void} 无返回值。
       */
      return () => {
        electron.ipcRenderer.removeListener('floating-popover:event', handler)
      }
    },
    // 通知主渲染进程更新亚克力透明度
    updateAcrylicOpacity: async (lightOpacity, darkOpacity) =>
      await electron.ipcRenderer.invoke(
        'internal:update-acrylic-opacity',
        lightOpacity,
        darkOpacity
      ),
    /**
     * 通知主搜索窗口更新本地壁纸配置。
     * @param {object|null} wallpaper 壁纸配置；null 表示清除壁纸
     * @returns {Promise<{success: boolean}>} 主窗口接收结果
     */
    updateSearchWallpaper: async (wallpaper) =>
      await electron.ipcRenderer.invoke('internal:update-search-wallpaper', wallpaper),

    // ==================== 应用更新 API ====================
    updaterCheckUpdate: async () =>
      await electron.ipcRenderer.invoke('internal:updater-check-update'),
    updaterStartUpdate: async () =>
      await electron.ipcRenderer.invoke('internal:updater-start-update'),
    updaterSetAutoCheck: async (enabled) =>
      await electron.ipcRenderer.invoke('internal:updater-set-auto-check', enabled),

    // ==================== 数据同步 API ====================
    syncTestConnection: async (config) =>
      await electron.ipcRenderer.invoke('sync:test-connection', config),
    syncGetCaptchaConfig: async (params) =>
      await electron.ipcRenderer.invoke('sync:get-captcha-config', params),
    accountGetSession: async () => await electron.ipcRenderer.invoke('account:get-session'),
    accountLogin: async (params) => await electron.ipcRenderer.invoke('account:login', params),
    accountSaveSession: async (params) =>
      await electron.ipcRenderer.invoke('account:save-session', params),
    accountLogout: async () => await electron.ipcRenderer.invoke('account:logout'),
    /**
     * 修改当前官方账号密码，并在成功后退出本地登录。
     * @param {{currentPassword: string, newPassword: string}} params 密码修改参数
     * @returns {Promise<{success: boolean, error?: string}>} 修改结果
     */
    accountChangePassword: async (params) =>
      await electron.ipcRenderer.invoke('account:change-password', params),
    /**
     * 永久删除当前官方账号及其服务端数据。
     * @returns {Promise<{success: boolean, error?: string}>} 删除账号和本地退出结果
     */
    accountDelete: async () => await electron.ipcRenderer.invoke('account:delete'),
    syncLogin: async (params) => await electron.ipcRenderer.invoke('sync:login', params),
    syncLoginPrivate: async (params) =>
      await electron.ipcRenderer.invoke('sync:login-private', params),
    /**
     * 注销当前私有同步服务器会话。
     * @returns {Promise<{success: boolean, error?: string}>} 主进程注销结果
     */
    syncLogoutPrivate: async () => await electron.ipcRenderer.invoke('sync:logout-private'),
    syncSaveConfig: async (config) => await electron.ipcRenderer.invoke('sync:save-config', config),
    syncGetConfig: async () => await electron.ipcRenderer.invoke('sync:get-config'),
    syncGetState: async () => await electron.ipcRenderer.invoke('sync:get-state'),
    syncGetStatus: async () => await electron.ipcRenderer.invoke('sync:get-status'),
    syncGetDefaultImportStatus: async () =>
      await electron.ipcRenderer.invoke('sync:get-default-import-status'),
    syncImportDefaultData: async () =>
      await electron.ipcRenderer.invoke('sync:import-default-data'),
    syncSkipDefaultImport: async () =>
      await electron.ipcRenderer.invoke('sync:skip-default-import'),
    syncGetRetryStatus: async () => await electron.ipcRenderer.invoke('sync:get-retry-status'),
    syncGetAccountStats: async () => await electron.ipcRenderer.invoke('sync:get-account-stats'),
    /**
     * 获取当前官方账号的 AI 积分。
     * @returns {Promise<unknown>} 积分查询结果
     */
    syncGetAccountCredits: async () =>
      await electron.ipcRenderer.invoke('sync:get-account-credits'),
    /**
     * 获取官方 AI 每日签到状态。
     * @returns {Promise<unknown>} 签到状态查询结果
     */
    syncGetAICheckinStatus: async () =>
      await electron.ipcRenderer.invoke('sync:get-ai-checkin-status'),
    /**
     * 执行当前账号今天的官方 AI 签到。
     * @returns {Promise<unknown>} 签到执行结果
     */
    syncAICheckin: async () => await electron.ipcRenderer.invoke('sync:ai-checkin'),
    /**
     * 创建当前账号的微信支付订单。
     * @param {string} uid 当前账号。
     * @param {'zcoin'|'support'} kind 支付业务。
     * @param {number} amount Z 币整数或赞助分数。
     * @param {string} requestKey 本次购买的去重请求号。
     * @returns {Promise<object>} 订单结果。
     */
    syncCreateWeChatOrder: (uid, kind, amount, requestKey) =>
      electron.ipcRenderer.invoke('sync:create-wechat-order', uid, kind, amount, requestKey),
    /**
     * 查询当前账号的微信支付订单。
     * @param {string} uid 当前账号。
     * @param {'zcoin'|'support'} kind 支付业务。
     * @param {string} id 订单号。
     * @returns {Promise<object>} 支付结果。
     */
    syncGetWeChatOrder: (uid, kind, id) =>
      electron.ipcRenderer.invoke('sync:get-wechat-order', uid, kind, id),
    /**
     * 使用当前账号的 Z 币兑换 AI 积分。
     * @param {string} uid 当前账号。
     * @param {number} amount 要扣除的 Z 币数量。
     * @param {string} requestKey 本次兑换的去重请求号。
     * @returns {Promise<unknown>} 兑换结果。
     */
    syncExchangeZCoins: (uid, amount, requestKey) =>
      electron.ipcRenderer.invoke('sync:exchange-zcoins', uid, amount, requestKey),
    /**
     * 查询当前账号已提交的兑换结果。
     * @param {string} uid 当前账号。
     * @param {string} id 兑换记录号。
     * @returns {Promise<unknown>} 兑换状态。
     */
    syncGetZCoinExchange: (uid, id) =>
      electron.ipcRenderer.invoke('sync:get-zcoin-exchange', uid, id),
    /**
     * 获取当前官方账号的同步套餐状态。
     * @param {string} uid 当前官方账号。
     * @returns {Promise<object>} 同步套餐、到期时间和 Z 币余额。
     */
    syncGetOfficialSubscription: (uid) =>
      electron.ipcRenderer.invoke('sync:get-official-subscription', uid),
    /**
     * 使用 Z 币开通或续费官方同步。
     * @param {{uid: string, planId: string, requestKey: string}} input 账号、套餐和去重请求号。
     * @returns {Promise<object>} 最新套餐和余额，或错误。
     */
    syncPurchaseOfficialSubscription: (input) =>
      electron.ipcRenderer.invoke('sync:purchase-official-subscription', input),
    syncGetAccountProfile: async () =>
      await electron.ipcRenderer.invoke('sync:get-account-profile'),
    /**
     * 通过主进程为当前官方账号领取当日夸克推广。
     * @param {string} uid 设置界面当前展示的账号。
     * @returns {Promise<object>} 推广条目或调用错误。
     */
    syncClaimQuarkPromotion: (uid) =>
      electron.ipcRenderer.invoke('sync:claim-quark-promotion', uid),
    /**
     * 将条目 ID 和校验码交给主进程校验。
     * @param {{uid: string, id: number, verificationCode: string}} input 当前账号和校验参数。
     * @returns {Promise<object>} 校验状态、余额及剩余尝试次数，或调用错误。
     */
    syncVerifyQuarkPromotion: (input) =>
      electron.ipcRenderer.invoke('sync:verify-quark-promotion', input),
    syncUploadAccountAvatar: async (avatarPath) =>
      await electron.ipcRenderer.invoke('sync:upload-account-avatar', avatarPath),
    syncRetryNow: async () => await electron.ipcRenderer.invoke('sync:retry-now'),
    syncPerformSync: async () => await electron.ipcRenderer.invoke('sync:perform-sync'),
    syncStopAutoSync: async () => await electron.ipcRenderer.invoke('sync:stop-auto-sync'),
    syncGetUnsyncedCount: async () => await electron.ipcRenderer.invoke('sync:get-unsynced-count'),
    syncGetConflictCount: async () => await electron.ipcRenderer.invoke('sync:get-conflict-count'),
    syncListConflicts: async () => await electron.ipcRenderer.invoke('sync:list-conflicts'),
    syncGetConflictDetail: async (docId) =>
      await electron.ipcRenderer.invoke('sync:get-conflict-detail', docId),
    syncResolveConflict: async (docId, sourceRev) =>
      await electron.ipcRenderer.invoke('sync:resolve-conflict', { docId, sourceRev }),
    storageGetInitState: async () => await electron.ipcRenderer.invoke('storage:get-init-state'),
    storageStartFresh: async () => await electron.ipcRenderer.invoke('storage:start-fresh'),
    storageImportLegacy: async (options) =>
      await electron.ipcRenderer.invoke('storage:import-legacy', options),
    syncResetLocalSyncState: async () =>
      await electron.ipcRenderer.invoke('sync:reset-local-sync-state'),
    syncForcePushAll: async () => await electron.ipcRenderer.invoke('sync:force-push-all'),
    // GitHub OAuth 登录（轮询方式）
    syncGithubInitSession: async (params) =>
      await electron.ipcRenderer.invoke('sync:github-init-session', params),
    syncGithubOpenBrowser: async (params) =>
      await electron.ipcRenderer.invoke('sync:github-open-browser', params),
    syncGithubPollStatus: async (params) =>
      await electron.ipcRenderer.invoke('sync:github-poll-status', params),
    /**
     * 在宿主中发起或完成 LINUX DO 授权。
     * @param {object} request 授权操作及其会话参数。
     * @returns {Promise<object>} 授权状态或结果。
     */
    syncLinuxDOAuth: (request) => electron.ipcRenderer.invoke('sync:linuxdo-auth', request),
    // 更新用户昵称
    syncUpdateNickname: async (params) =>
      await electron.ipcRenderer.invoke('sync:update-nickname', params),
    onSyncStatusChanged: (callback) => {
      const handler = (_event, payload) => {
        if (typeof callback === 'function') callback(payload || {})
      }
      electron.ipcRenderer.on('sync:status-changed', handler)
      return () => electron.ipcRenderer.removeListener('sync:status-changed', handler)
    },
    onSyncAccountStorageChanged: (callback) => {
      const handler = (_event, payload) => {
        if (typeof callback === 'function') callback(payload)
      }
      electron.ipcRenderer.on('sync:account-storage-changed', handler)
      return () => electron.ipcRenderer.removeListener('sync:account-storage-changed', handler)
    },
    onLocalShortcutsChanged: (callback) => {
      const handler = (_event) => {
        if (typeof callback === 'function') callback()
      }
      electron.ipcRenderer.on('local-shortcuts-changed', handler)
      return () => electron.ipcRenderer.removeListener('local-shortcuts-changed', handler)
    },
    onAppsChanged: (callback) => {
      const handler = (_event) => {
        if (typeof callback === 'function') callback()
      }
      electron.ipcRenderer.on('apps-changed', handler)
      return () => electron.ipcRenderer.removeListener('apps-changed', handler)
    },
    onCommandAliasesChanged: (callback) => {
      const handler = (_event) => {
        if (typeof callback === 'function') callback()
      }
      electron.ipcRenderer.on('command-aliases-changed', handler)
      return () => electron.ipcRenderer.removeListener('command-aliases-changed', handler)
    },

    // ==================== 定时任务 API ====================
    getScheduledTasks: async () =>
      await electron.ipcRenderer.invoke('internal:get-scheduled-tasks'),
    previewScheduledTask: (schedule) =>
      electron.ipcRenderer.invoke('internal:preview-scheduled-task', toIpcCloneable(schedule)),
    saveScheduledTask: async (draft) =>
      await electron.ipcRenderer.invoke('internal:save-scheduled-task', draft),
    deleteScheduledTask: async (id) =>
      await electron.ipcRenderer.invoke('internal:delete-scheduled-task', id),
    runScheduledTask: async (id) =>
      await electron.ipcRenderer.invoke('internal:run-scheduled-task', id),
    onScheduledTasksChanged: (callback) => {
      const handler = (_event) => {
        if (typeof callback === 'function') callback()
      }
      electron.ipcRenderer.on('scheduled-tasks-changed', handler)
      return () => electron.ipcRenderer.removeListener('scheduled-tasks-changed', handler)
    },

    // ==================== 其他 API ====================
    revealInFinder: async (path) =>
      await electron.ipcRenderer.invoke('internal:reveal-in-finder', path),

    // 通知主渲染进程禁用指令列表已更改
    notifyDisabledCommandsChanged: async () =>
      await electron.ipcRenderer.invoke('internal:notify-disabled-commands-changed'),

    // 通知主渲染进程插件列表已更改（失效指令缓存并刷新已安装列表与搜索索引）
    notifyPluginsChanged: async () =>
      await electron.ipcRenderer.invoke('internal:notify-plugins-changed'),

    // 采纳插件目录中已存在的实体并登记到已安装注册表（同名已注册时为 no-op）
    adoptPluginEntity: async (entityPath) =>
      await electron.ipcRenderer.invoke('internal:adopt-plugin-entity', entityPath),

    // ==================== 高级 API 权限管理（设置页） ====================
    // 读取待审申请、按通道授权名单、完全授权名单与可用通道清单
    getInternalApiGrants: async () =>
      await electron.ipcRenderer.invoke('internal:get-internal-api-grants'),
    // 设置指定插件的授权通道列表（空数组等价移除全部授权）
    setPluginInternalApiGrants: async (pluginName, apis) =>
      await electron.ipcRenderer.invoke(
        'internal:set-plugin-internal-api-grants',
        pluginName,
        apis
      ),
    // 整体启停插件的高级 API 授权（停用仅挂起配置，不清除既有授权）
    setPluginInternalApiDisabled: async (pluginName, disabled) =>
      await electron.ipcRenderer.invoke(
        'internal:set-plugin-internal-api-disabled',
        pluginName,
        disabled
      ),
    // 设置插件完全授权（全部高级 API）状态；降级时按通道明细由调用方随后写入
    setPluginInternalApiFullAccess: async (pluginName, fullAccess) =>
      await electron.ipcRenderer.invoke(
        'internal:set-plugin-internal-api-full-access',
        pluginName,
        fullAccess
      ),
    // 审批（传入通道数组）或驳回（传 null）插件的授权申请
    resolveInternalApiRequest: async (pluginName, grantedApis) =>
      await electron.ipcRenderer.invoke(
        'internal:resolve-internal-api-request',
        pluginName,
        grantedApis
      ),
    // 监听授权数据变化（申请提交 / 审批 / 名单变更时触发）
    onInternalApiPermissionsChanged: (callback) => {
      if (callback && typeof callback === 'function') {
        internalApiPermissionsChangedCallback = callback
        lazyInternalApiPermissionsChanged.attach()
      }
    },

    // 固定/取消固定指令到搜索窗口
    pinApp: async (app) => await electron.ipcRenderer.invoke('internal:pin-app', app),
    unpinApp: async (appPath, featureCode, name) =>
      await electron.ipcRenderer.invoke('internal:unpin-app', appPath, featureCode, name),

    // ==================== 图片分析 API ====================
    analyzeImage: async (imagePath) =>
      await electron.ipcRenderer.invoke('internal:analyze-image', imagePath),

    // ==================== 超级面板 API ====================
    updateSuperPanelConfig: async (config) =>
      await electron.ipcRenderer.invoke('internal:update-super-panel-config', config),
    updateSuperPanelBlockedApps: async (blockedApps) =>
      await electron.ipcRenderer.invoke('internal:update-super-panel-blocked-apps', blockedApps),
    getSuperPanelState: async () =>
      await electron.ipcRenderer.invoke('internal:get-super-panel-state'),
    mutateSuperPanelPinned: async (operation) =>
      await electron.ipcRenderer.invoke('internal:mutate-super-panel-pinned', operation),
    getCurrentWindowInfo: async () =>
      await electron.ipcRenderer.invoke('internal:get-current-window-info'),

    // ==================== 唤醒黑名单 API ====================
    updateWakeupBlacklist: async (blacklist) =>
      await electron.ipcRenderer.invoke('internal:update-wakeup-blacklist', blacklist),

    setGameMode: async (v) => await electron.ipcRenderer.invoke('internal:set-game-mode', v),

    setIgnoreHotkeysOnFullscreen: async (v) =>
      await electron.ipcRenderer.invoke('internal:set-ignore-hotkeys-on-fullscreen', v),

    // 超级面板翻译
    updateSuperPanelTranslate: async (enabled) =>
      await electron.ipcRenderer.invoke('internal:update-super-panel-translate', enabled),
    getTranslationStatus: async () =>
      await electron.ipcRenderer.invoke('internal:get-translation-status'),

    pinToSuperPanel: async (command) =>
      await electron.ipcRenderer.invoke('super-panel:pin-command', command),
    unpinSuperPanelCommand: async (path, featureCode) =>
      await electron.ipcRenderer.invoke('super-panel:unpin-command', path, featureCode),
    getSuperPanelPinned: async () => await electron.ipcRenderer.invoke('super-panel:get-pinned'),
    onSuperPanelPinnedChanged: (callback) => {
      const handler = (_event) => {
        if (typeof callback === 'function') callback()
      }
      electron.ipcRenderer.on('super-panel-pinned-changed', handler)
      return () => electron.ipcRenderer.removeListener('super-panel-pinned-changed', handler)
    },

    // ==================== AI 供应商管理 API ====================
    aiProviders: {
      /**
       * 获取完整 AI 供应商配置。
       * @returns 供应商配置查询结果
       */
      getAll: async () => await electron.ipcRenderer.invoke('internal:ai-providers-get-all'),
      /**
       * 获取只读的 ZTools 官方模型和登录状态。
       * @returns {Promise<unknown>} 官方模型查询结果
       */
      getOfficial: async () =>
        await electron.ipcRenderer.invoke('internal:ai-providers-get-official'),
      /**
       * 添加 AI 供应商。
       * @param {object} provider 供应商连接信息和已选模型
       * @returns {Promise<unknown>} 供应商新增结果
       * @throws {Error} 供应商配置包含 IPC 不可传输数据时抛出
       */
      add: async (provider) =>
        await electron.ipcRenderer.invoke('internal:ai-providers-add', toIpcCloneable(provider)),
      /**
       * 更新 AI 供应商。
       * @param {object} provider 带内部 ID 的供应商配置
       * @returns {Promise<unknown>} 供应商更新结果
       * @throws {Error} 供应商配置包含 IPC 不可传输数据时抛出
       */
      update: async (provider) =>
        await electron.ipcRenderer.invoke('internal:ai-providers-update', toIpcCloneable(provider)),
      /**
       * 删除 AI 供应商。
       * @param {string} providerId 供应商内部 ID
       * @returns 供应商删除结果
       */
      delete: async (providerId) =>
        await electron.ipcRenderer.invoke('internal:ai-providers-delete', providerId),
      /**
       * 开启或关闭 AI 供应商。
       * @param {string} providerId 供应商内部 ID
       * @param {boolean} enabled 是否允许插件发现和调用该供应商
       * @returns 供应商状态更新结果
       */
      setEnabled: async (providerId, enabled) =>
        await electron.ipcRenderer.invoke('internal:ai-providers-set-enabled', providerId, enabled),
      /**
       * 拉取 OpenAI 兼容供应商的模型列表。
       * @param {string} apiUrl 供应商接口基础地址
       * @param {string} apiKey 供应商 API 密钥
       * @returns 远端模型查询结果
       */
      fetchModels: async (apiUrl, apiKey) =>
        await electron.ipcRenderer.invoke('internal:ai-providers-fetch-models', apiUrl, apiKey)
    },

    // ==================== Provider（翻译 / OCR 等）管理 API ====================
    providers: {
      getAll: async (type) => await electron.ipcRenderer.invoke('internal:providers-get-all', type),
      getSettings: async () => await electron.ipcRenderer.invoke('internal:providers-get-settings'),
      setEnabled: async (providerId, enabled) =>
        await electron.ipcRenderer.invoke('internal:providers-set-enabled', providerId, enabled),
      setDefault: async (type, providerId) =>
        await electron.ipcRenderer.invoke('internal:providers-set-default', type, providerId),
      getParams: async (providerId) =>
        await electron.ipcRenderer.invoke('internal:providers-get-params', providerId),
      setParams: async (providerId, params) =>
        await electron.ipcRenderer.invoke('internal:providers-set-params', providerId, params),
      // 翻译引擎（内置 Bergamot）状态与总开关
      getTranslationStatus: async () =>
        await electron.ipcRenderer.invoke('internal:providers-translation-status'),
      setTranslationEnabled: async (enabled) =>
        await electron.ipcRenderer.invoke('internal:providers-translation-set-enabled', enabled)
    },

    // ==================== 网页快开 API ====================
    webSearch: {
      getAll: async () => await electron.ipcRenderer.invoke('internal:web-search-get-all'),
      add: async (engine) => await electron.ipcRenderer.invoke('internal:web-search-add', engine),
      update: async (engine) =>
        await electron.ipcRenderer.invoke('internal:web-search-update', engine),
      delete: async (engineId) =>
        await electron.ipcRenderer.invoke('internal:web-search-delete', engineId),
      fetchFavicon: async (url) =>
        await electron.ipcRenderer.invoke('internal:web-search-fetch-favicon', url)
    },

    // ==================== 悬浮球 API ====================
    setFloatingBallEnabled: async (enabled) =>
      await electron.ipcRenderer.invoke('floating-ball:set-enabled', enabled),
    /**
     * 订阅悬浮球状态变更。
     * @param {(enabled: boolean) => void} callback 接收悬浮球开关状态的回调。
     * @returns {() => void} 移除本次监听的函数。
     */
    onFloatingBallEnabledChanged: (callback) => {
      /**
       * 转发开关状态，隐藏原始 IPC 事件。
       * @param {Electron.IpcRendererEvent} _event IPC 事件。
       * @param {boolean} enabled 当前悬浮球开关状态。
       * @returns {void} 无返回值。
       */
      const handler = (_event, enabled) => callback(enabled)
      electron.ipcRenderer.on('floating-ball-enabled-changed', handler)
      return () => electron.ipcRenderer.removeListener('floating-ball-enabled-changed', handler)
    },
    getFloatingBallEnabled: async () =>
      await electron.ipcRenderer.invoke('floating-ball:get-enabled'),

    // ==================== HTTP 服务 API ====================
    httpServerGetConfig: async () =>
      await electron.ipcRenderer.invoke('internal:http-server-get-config'),
    httpServerSaveConfig: async (config) =>
      await electron.ipcRenderer.invoke('internal:http-server-save-config', config),
    httpServerRegenerateKey: async () =>
      await electron.ipcRenderer.invoke('internal:http-server-regenerate-key'),
    httpServerStatus: async () => await electron.ipcRenderer.invoke('internal:http-server-status'),

    // ==================== MCP 服务 API ====================
    // 获取 MCP 服务配置（端口、密钥、启用状态）
    mcpServerGetConfig: async () =>
      await electron.ipcRenderer.invoke('internal:mcp-server-get-config'),
    // 保存 MCP 服务配置，保存后会自动启停服务
    mcpServerSaveConfig: async (config) =>
      await electron.ipcRenderer.invoke('internal:mcp-server-save-config', config),
    // 重新生成 MCP 访问密钥
    mcpServerRegenerateKey: async () =>
      await electron.ipcRenderer.invoke('internal:mcp-server-regenerate-key'),
    // 查询 MCP 服务运行状态
    mcpServerStatus: async () => await electron.ipcRenderer.invoke('internal:mcp-server-status'),
    // 获取所有已安装插件中声明的 MCP 工具列表
    mcpServerTools: async () => await electron.ipcRenderer.invoke('internal:mcp-server-tools'),

    // ==================== 调试日志 API ====================
    logEnable: async () => await electron.ipcRenderer.invoke('internal:log-enable'),
    logDisable: async () => await electron.ipcRenderer.invoke('internal:log-disable'),
    logGetBuffer: async () => await electron.ipcRenderer.invoke('internal:log-get-buffer'),
    logIsEnabled: async () => await electron.ipcRenderer.invoke('internal:log-is-enabled'),
    logSubscribe: async () => await electron.ipcRenderer.invoke('internal:log-subscribe'),
    onLogEntries: (callback) => {
      if (callback && typeof callback === 'function') {
        logEntriesCallback = callback
        lazyLogEntries.attach()
      }
    },
    offLogEntries: (callback) => {
      if (logEntriesCallback === callback) {
        logEntriesCallback = null
        lazyLogEntries.detach()
      }
    }
  },

  // ── zbrowser / ubrowser 浏览器自动化 API ──

  /** zbrowser 客户端（核心实现），每次访问返回新的 Builder 实例 */
  get zbrowser() {
    return createZBrowserClient()
  },
  /** ubrowser 兼容入口（转发到 zbrowser），与 uTools API 一致 */
  get ubrowser() {
    return createZBrowserClient()
  },
  /** 获取当前插件的空闲 zbrowser 窗口列表（同步 API） */
  getIdleUBrowsers: () => ipcSendSync('getIdleZBrowsers'),
  /**
   * 设置 zbrowser Session 代理
   * ⚠️ 破坏性变更：uTools 为同步 API，ZTools 改为异步（返回 Promise<boolean>）
   */
  setUBrowserProxy: (config) => ipcInvoke('setZBrowserProxy', config),
  /**
   * 清除 zbrowser Session 缓存
   * ⚠️ 破坏性变更：uTools 为同步 API，ZTools 改为异步（返回 Promise<boolean>）
   */
  clearUBrowserCache: () => ipcInvoke('clearZBrowserCache'),
  /** ubrowserLogin 兼容桩（ZTools 暂不支持，返回 null） */
  ubrowserLogin: () => ipcInvoke('ubrowserLogin'),
  // ── FFmpeg API ──
  // 注意：runFFmpeg 在 preload 端直接 spawn 子进程，而非走 IPC 转发到主进程。
  // 原因：onProgress 回调需要实时推送 stderr 数据，走 IPC 会引入延迟且无法直接传递回调函数。

  /**
   * 执行 FFmpeg 命令（在插件进程中直接 spawn）
   * @param {string[]} args - FFmpeg 命令行参数
   * @param {Function|Object} [options] - 回调函数（兼容旧版）或选项对象 { onProgress, onLog }
   * @returns {Promise<void> & {kill: Function, quit: Function}} 可终止的 Promise
   */
  runFFmpeg: (args, options) => {
    if (!Array.isArray(args)) throw new Error('参数错误')

    let onProgress, onLog

    // 兼容旧版：第二参数为函数时视为 onProgress
    if (typeof options === 'function') {
      onProgress = options
    } else if (options) {
      if (typeof options !== 'object') throw new Error('参数错误')
      if (typeof options.onLog === 'function') onLog = options.onLog
      if (typeof options.onProgress === 'function') onProgress = options.onProgress
    }

    let proc = null
    let killed = false

    const promise = new Promise((resolve, reject) => {
      ipcInvoke('getFFmpegPath')
        .then((ffmpegPath) => {
          try {
            proc = require('child_process').spawn(ffmpegPath, args, {
              stdio: ['pipe', 'ignore', 'pipe']
            })
          } catch (e) {
            return reject(e)
          }

          // 保留最近几行 stderr 输出，用于错误退出时提取错误信息
          const MAX_ERROR_LINES = 5
          const lines = []
          let answeredYN = false
          let totalDuration = null

          proc.stderr.on('data', (data) => {
            const text = data.toString()
            const trimmed = text.trim()

            if (onLog) onLog(trimmed)

            // ffmpeg 覆盖已存在文件时会询问 [y/N]，自动回答 N 拒绝覆盖
            if (
              trimmed.endsWith(']') &&
              ((lines.length > 0 ? lines[lines.length - 1] : '') + trimmed).endsWith('[y/N]')
            ) {
              answeredYN = true
              try {
                proc.stdin.write('N\n')
              } catch {}
              return
            }

            // 从 stderr 头部解析输入文件总时长，用于计算进度百分比
            if (onProgress && totalDuration === null) {
              const m = trimmed.match(/Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/)
              if (m)
                totalDuration =
                  3600 * parseInt(m[1], 10) + 60 * parseInt(m[2], 10) + parseFloat(m[3])
            }

            // 解析 ffmpeg 进度行（格式: "frame=... fps=... time=00:01:23 ..."）
            if (/time=\d+:\d{2}:\d{2}/.test(trimmed)) {
              if (onProgress) {
                const info = {}
                // 按非值内空格分割 key=value 对（跳过 "=" 或值内的空格）
                trimmed.split(/(?<!(?:=|\s))\s/).forEach((pair) => {
                  const kv = pair.split('=')
                  if (kv.length === 2) {
                    const v = kv[1].trim()
                    info[kv[0].trim()] = /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v
                  }
                })
                if (info.time && totalDuration) {
                  const tp = info.time.split(':')
                  const cur =
                    3600 * parseInt(tp[0], 10) + 60 * parseInt(tp[1], 10) + parseFloat(tp[2])
                  info.percent = (cur / totalDuration) * 100
                }
                if (info.time) onProgress(info)
              }
            } else {
              lines.push(text)
              if (lines.length > MAX_ERROR_LINES) lines.shift()
            }
          })

          proc.on('close', (code) => {
            if (killed) return reject(new Error('已被主动终止'))
            if (code !== 0 || answeredYN) {
              if (lines.length === 0)
                return reject(new Error(`ffmpeg process exited with code ${code}`))
              let msg
              if (lines.length > 1) lines.shift()
              if (answeredYN) {
                // 自动拒绝覆盖后，提取最后一行的错误描述（去掉 ffmpeg 模块前缀）
                msg = lines[lines.length - 1].replace(/^\[[^\]]+ @ [^\]]+\]\s*/gm, '')
              } else {
                const combined = lines.join('').trim()
                const errs = combined
                  .split('\n')
                  .filter((l) => /error|invalid|failed|no such file|unable/i.test(l))
                  .map((l) => l.replace(/^\[[^\]]+ @ [^\]]+\]\s*/, '').trim())
                msg = errs.length === 0 ? combined : errs.join('\n')
              }
              reject(new Error(msg))
            } else {
              resolve()
            }
          })

          proc.on('error', reject)
        })
        .catch(reject)
    })

    /** 强制终止 ffmpeg 进程（SIGTERM） */
    promise.kill = () => {
      if (!proc) throw new Error('未运行')
      if (proc.exitCode !== null) throw new Error('已结束运行')
      killed = true
      proc.kill()
    }

    /** 向 ffmpeg stdin 发送 'q' 优雅退出 */
    promise.quit = () => {
      if (!proc) throw new Error('未运行')
      if (proc.exitCode !== null) throw new Error('已结束运行')
      try {
        proc.stdin.write('q\n')
        proc.stdin.end()
      } catch {}
    }

    return promise
  }
}

/**
 * 接收宿主进入通知，回调未注册时仅保留最新一次参数。
 * @param _event Electron IPC 事件
 * @param launchParam 本次插件进入参数
 * @returns 无返回值
 */
function receivePluginEnter(_event, launchParam) {
  console.log('插件进入参数:', launchParam)
  if (enterCallback) {
    dispatchPluginEnter(launchParam)
    return
  }

  // 晚绑定场景：先缓存最近一次 enter，待 onPluginEnter 注册后回放
  pendingEnterPayload = launchParam
}

electron.ipcRenderer.on('on-plugin-enter', receivePluginEnter)

// 监听子输入框变化事件
electron.ipcRenderer.on('sub-input-change', (event, details) => {
  console.log('子输入框变化:', details)
  if (subInputChangeCallback) subInputChangeCallback(details)
})

// 监听主进程的插件方法调用请求（用于无界面插件）
electron.ipcRenderer.on('call-plugin-method', async (event, { featureCode, action, callId }) => {
  try {
    // 检查 window.exports 是否存在
    if (!window.exports) {
      electron.ipcRenderer.send(`plugin-method-result-${callId}`, {
        success: false,
        error: 'window.exports is not defined'
      })
      return
    }

    // 获取对应的 feature
    const feature = window.exports[featureCode]
    if (!feature) {
      electron.ipcRenderer.send(`plugin-method-result-${callId}`, {
        success: false,
        error: `Feature "${featureCode}" not found`
      })
      return
    }

    // 检查 mode
    if (feature.mode !== 'none') {
      electron.ipcRenderer.send(`plugin-method-result-${callId}`, {
        success: false,
        error: `Mode "${feature.mode}" is not supported`
      })
      return
    }

    // 检查 enter 方法
    if (!feature.args || typeof feature.args.enter !== 'function') {
      electron.ipcRenderer.send(`plugin-method-result-${callId}`, {
        success: false,
        error: 'Feature does not have a valid enter function'
      })
      return
    }

    // 调用方法
    const result = await feature.args.enter(action)

    // 返回成功结果
    electron.ipcRenderer.send(`plugin-method-result-${callId}`, {
      success: true,
      result
    })
  } catch (error) {
    // 返回错误
    electron.ipcRenderer.send(`plugin-method-result-${callId}`, {
      success: false,
      error: error.message || String(error)
    })
    throw error
  }
})

/**
 * 将插件未自行阻止的 ESC 交给宿主处理，并消费已接管按键的默认行为。
 * @param {KeyboardEvent} event 插件页面冒泡到 window 的键盘事件
 * @returns {void} 无返回值
 */
function handlePluginEscape(event) {
  if (event.key !== 'Escape' || event.defaultPrevented) {
    return
  }

  // 仅在宿主确认接管后阻止默认行为，保留禁用快捷键时的插件原生响应。
  const handled = electron.ipcRenderer.sendSync('plugin-esc-pressed') === true
  if (handled) {
    event.preventDefault()
  }
}

// 使用冒泡阶段监听，让插件可以在事件到达 window 前主动阻止退出。
window.addEventListener('keydown', handlePluginEscape, false)

// 监听主进程获取插件模式的请求
electron.ipcRenderer.on('get-plugin-mode', (_event, { featureCode, callId }) => {
  electron.ipcRenderer.send(`plugin-mode-result-${callId}`, window.exports?.[featureCode]?.mode)
})

// ==================== 列表模式 (mode: 'list') ====================
;(function () {
  var listState = {
    active: false,
    items: [],
    selectedIndex: 0,
    container: null,
    keyHandler: null,
    ignoreMouseHover: false
  }

  var LIST_CSS = [
    '* { margin:0; padding:0; box-sizing:border-box; }',
    'body {',
    '  --z-list-fg:#333333;',
    '  --z-list-fg-secondary:#616161;',
    '  --z-list-divider:rgba(0,0,0,.075);',
    '  --z-list-accent:var(--z-accent,var(--plugin-primary-color,#059669));',
    '  --z-list-hover-bg:rgba(0,0,0,.045);',
    '  --z-list-selected-bg:color-mix(in srgb,var(--z-list-accent) 11%,rgba(0,0,0,.035));',
    '  --z-list-selected-border:color-mix(in srgb,var(--z-list-accent) 26%,rgba(0,0,0,.08));',
    '  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;',
    '  -webkit-font-smoothing:antialiased;',
    '  -moz-osx-font-smoothing:grayscale;',
    '  color:var(--z-list-fg);',
    '  overflow:hidden;',
    '}',
    '.ztools-list { max-height:100vh; overflow-y:auto; overflow-x:hidden; padding:4px 6px; display:flex; flex-direction:column; gap:2px; }',
    '.ztools-li { position:relative; display:flex; align-items:center; gap:12px; padding:8px 12px; border-radius:6px; border:1px solid transparent; cursor:pointer; transition:background-color .15s ease-out,border-color .15s ease-out; user-select:none; -webkit-user-select:none; }',
    '.ztools-li + .ztools-li::before { content:""; position:absolute; top:-2px; left:56px; right:12px; height:1px; background:var(--z-list-divider); pointer-events:none; transition:opacity .15s ease-out; }',
    '.ztools-list:not(.ignore-mouse-hover) .ztools-li:not(.selected):hover { background:var(--z-list-hover-bg); }',
    '.ztools-li.selected { background:var(--z-list-selected-bg); border-color:var(--z-list-selected-border); }',
    '.ztools-li.selected::before, .ztools-li.selected + .ztools-li::before, .ztools-list:not(.ignore-mouse-hover) .ztools-li:hover::before, .ztools-list:not(.ignore-mouse-hover) .ztools-li:hover + .ztools-li::before { opacity:0; }',
    '.ztools-li-icon { flex-shrink:0; width:32px; height:32px; display:flex; align-items:center; justify-content:center; }',
    '.ztools-li-icon img { width:100%; height:100%; object-fit:contain; }',
    '.ztools-li-body { flex:1; min-width:0; display:flex; flex-direction:column; gap:2px; }',
    '.ztools-li-title { font-size:14px; font-weight:500; line-height:1.35; color:var(--z-list-fg); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }',
    '.ztools-li-desc { font-size:12px; line-height:1.4; color:var(--z-list-fg-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }',
    '@media(prefers-color-scheme:dark){',
    '  body {',
    '    --z-list-fg:#f3f4f6;',
    '    --z-list-fg-secondary:#bfc0c3;',
    '    --z-list-divider:rgba(255,255,255,.08);',
    '    --z-list-accent:var(--z-accent,var(--plugin-primary-color,#34d399));',
    '    --z-list-hover-bg:rgba(255,255,255,.07);',
    '    --z-list-selected-bg:color-mix(in srgb,var(--z-list-accent) 14%,rgba(255,255,255,.075));',
    '    --z-list-selected-border:color-mix(in srgb,var(--z-list-accent) 30%,rgba(255,255,255,.11));',
    '  }',
    '}',
    '@media(prefers-reduced-motion:reduce){',
    '  .ztools-li, .ztools-li + .ztools-li::before { transition:none; }',
    '}'
  ].join('\n')

  function injectListUI() {
    document.head.innerHTML = ''
    document.body.innerHTML = ''
    document.body.style.cssText = 'margin:0;padding:0;overflow:hidden;'
    var style = document.createElement('style')
    style.textContent = LIST_CSS
    document.head.appendChild(style)
    var container = document.createElement('div')
    container.className = 'ztools-list'
    document.body.appendChild(container)
    listState.container = container
  }

  function syncMouseHoverState() {
    if (!listState.container) return
    listState.container.classList.toggle('ignore-mouse-hover', !!listState.ignoreMouseHover)
  }

  function renderItems(items, pluginPath) {
    listState.items = items || []
    listState.selectedIndex = 0
    var container = listState.container
    if (!container) return
    syncMouseHoverState()
    container.innerHTML = ''
    for (var i = 0; i < listState.items.length; i++) {
      var item = listState.items[i]
      var div = document.createElement('div')
      div.className = 'ztools-li' + (i === 0 ? ' selected' : '')
      div.dataset.index = i

      var iconDiv = document.createElement('div')
      iconDiv.className = 'ztools-li-icon'
      if (item.icon) {
        var img = document.createElement('img')
        // 解析图标路径
        var iconSrc = item.icon
        if (
          iconSrc &&
          !iconSrc.startsWith('http') &&
          !iconSrc.startsWith('file:') &&
          !iconSrc.startsWith('data:') &&
          pluginPath
        ) {
          iconSrc = 'file://' + pluginPath.replace(/\\/g, '/') + '/' + iconSrc
        }
        img.src = iconSrc
        img.draggable = false
        img.onerror = function () {
          this.style.display = 'none'
        }
        iconDiv.appendChild(img)
      }
      div.appendChild(iconDiv)

      var bodyDiv = document.createElement('div')
      bodyDiv.className = 'ztools-li-body'
      var titleDiv = document.createElement('div')
      titleDiv.className = 'ztools-li-title'
      titleDiv.textContent = item.title || ''
      bodyDiv.appendChild(titleDiv)
      if (item.description) {
        var descDiv = document.createElement('div')
        descDiv.className = 'ztools-li-desc'
        descDiv.textContent = item.description
        bodyDiv.appendChild(descDiv)
      }
      div.appendChild(bodyDiv)
      ;(function (idx) {
        div.addEventListener('mousemove', function () {
          if (listState.ignoreMouseHover) {
            listState.ignoreMouseHover = false
            syncMouseHoverState()
          }
          if (listState.selectedIndex === idx) return
          listState.selectedIndex = idx
          updateSelection()
        })

        div.addEventListener('mouseenter', function () {
          if (listState.ignoreMouseHover) return
          if (listState.selectedIndex === idx) return
          listState.selectedIndex = idx
          updateSelection()
        })
      })(i)
      ;(function (idx) {
        div.addEventListener('click', function () {
          listState.selectedIndex = idx
          updateSelection()
          doSelect()
        })
      })(i)

      container.appendChild(div)
    }
    updateHeight()
  }

  function updateSelection() {
    var nodes = listState.container ? listState.container.querySelectorAll('.ztools-li') : []
    for (var i = 0; i < nodes.length; i++) {
      if (i === listState.selectedIndex) {
        nodes[i].classList.add('selected')
      } else {
        nodes[i].classList.remove('selected')
      }
    }
    var sel = listState.container && listState.container.querySelector('.ztools-li.selected')
    if (sel) sel.scrollIntoView({ block: 'nearest' })
  }

  function updateHeight() {
    var container = listState.container
    if (!container || container.children.length === 0) {
      window.ztools.setExpendHeight(0)
      return
    }
    var height = Math.min(container.scrollHeight, 541)
    window.ztools.setExpendHeight(height)
  }

  function doSelect() {
    var item = listState.items[listState.selectedIndex]
    if (!item || !listState._selectFn) return
    listState._selectFn(listState._action, item, function (items) {
      renderItems(items, listState._pluginPath)
    })
  }

  function handleListKeydown(e) {
    if (!listState.active) return
    var maxIdx = listState.items.length - 1
    if (maxIdx < 0) return
    if (e.key === 'ArrowUp' || e.key === 'Up') {
      e.preventDefault()
      listState.ignoreMouseHover = true
      syncMouseHoverState()
      if (listState.selectedIndex > 0) {
        listState.selectedIndex--
      } else {
        listState.selectedIndex = maxIdx
      }
      updateSelection()
    } else if (e.key === 'ArrowDown' || e.key === 'Down') {
      e.preventDefault()
      listState.ignoreMouseHover = true
      syncMouseHoverState()
      if (listState.selectedIndex < maxIdx) {
        listState.selectedIndex++
      } else {
        listState.selectedIndex = 0
      }
      updateSelection()
    } else if (e.key === 'Enter' || e.key === 'Return') {
      e.preventDefault()
      doSelect()
    }
  }

  electron.ipcRenderer.on('activate-list-mode', function (event, data) {
    var featureCode = data.featureCode
    var action = data.action
    var pluginPath = data.pluginPath
    var feature = window.exports && window.exports[featureCode]
    if (!feature || feature.mode !== 'list') return

    // 注入或重置 UI
    if (!listState.active) {
      injectListUI()
      listState.keyHandler = handleListKeydown
      document.addEventListener('keydown', listState.keyHandler)
      listState.active = true
    } else {
      // 重入：清空列表
      if (listState.container) listState.container.innerHTML = ''
    }

    listState.ignoreMouseHover = false
    syncMouseHoverState()
    listState._action = action
    listState._pluginPath = pluginPath
    listState._selectFn =
      feature.args && typeof feature.args.select === 'function' ? feature.args.select : null

    var callbackSetList = function (items) {
      renderItems(items, pluginPath)
    }

    // 设置子输入框（搜索）
    if (feature.args && typeof feature.args.search === 'function') {
      var searchFn = feature.args.search
      window.ztools.setSubInput(
        function (details) {
          searchFn(action, details.text, callbackSetList)
        },
        feature.args.placeholder || '搜索',
        true
      )
    }

    // 调用 enter
    if (feature.args && typeof feature.args.enter === 'function') {
      feature.args.enter(action, callbackSetList)
    }
  })
})()
