import type { BrowserWindow } from 'electron'
import { HiddenWindowSleep } from '../../common/hiddenWindowSleep'
import type { SleepingSearch } from '../../../shared/mainWindowSleep'

interface MainWindowSleepHost {
  getWindow(): BrowserWindow | null
  clearWindow(): void
  createWindow(): BrowserWindow
  bindRecreatedWindow(window: BrowserWindow): void
  isQuitting(): boolean
  hasAttachedPlugin(): boolean
  cancelAutoBackToSearch(): void
  getSearchContext(): Omit<SleepingSearch, 'lastShownAt'>
}

/** 回收长期隐藏的宿主，重建窗口时等待搜索页完成绑定。 */
export class MainWindowSleepController {
  private readonly sleep = new HiddenWindowSleep(() => this.destroyHiddenMainWindow())
  /**
   * 子窗口关闭后的下一轮事件循环中再检查父子关系。
   * @returns 无返回值。
   */
  private readonly onSleepChildClosed = (): void => {
    setImmediate(() => this.scheduleMainWindowSleep())
  }
  private sleeping = false
  private readonly readyWindows = new WeakSet<BrowserWindow>()
  private restoring: Promise<BrowserWindow | null> | null = null
  private lastShownAt = Date.now()
  private savedSearch: SleepingSearch | null = null

  /**
   * 绑定主窗口生命周期及休眠时需要读取的搜索状态。
   * @param host 操作当前宿主的回调。
   * @returns 主窗口休眠控制器。
   */
  constructor(private readonly host: MainWindowSleepHost) {}

  /**
   * 从首次导航前开始跟踪搜索页就绪状态，避免冷启动时丢失显式输入。
   * @param win 新建的搜索宿主。
   * @returns 无返回值。
   */
  public trackSearchPage(win: BrowserWindow): void {
    // 刷新后的页面需要重新安装 IPC 和恢复输入，旧页面的回执随导航失效。
    win.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) this.readyWindows.delete(win)
    })
    win.webContents.ipc.on('main-search-ready', () => this.readyWindows.add(win))
  }

  /**
   * 检查宿主页面是否正在重建和等待就绪。
   * @returns 正在恢复时返回 true。
   */
  public isRestoring(): boolean {
    return this.restoring !== null
  }

  /**
   * 在宿主开始隐藏时启动连续隐藏计时。
   * @returns 无返回值。
   */
  public onHidden(): void {
    this.sleep.hide()
  }

  /**
   * 记录宿主显示时间并取消正在等待的回收。
   * @returns 无返回值。
   */
  public onShown(): void {
    // 搜索快照使用正式显示的时间，休眠计时在此次显示后重新开始。
    this.sleep.reset()
    this.lastShownAt = Date.now()
  }

  /**
   * 判断最后一个窗口消失是否由后台休眠触发。
   * @returns 主进程应继续驻留时为 true。
   */
  public isMainWindowSleeping(): boolean {
    return this.sleeping
  }

  /**
   * 读取休眠前的搜索状态，恢复原有自动清空语义。
   * @returns 休眠快照，普通启动时为 null。
   */
  public takeSleepingSearch(): SleepingSearch | null {
    return this.savedSearch
  }

  /**
   * 根据实际隐藏时长和最近保存的设置调整回收时间。
   * @returns 无返回值。
   */
  public scheduleMainWindowSleep(): void {
    this.sleep.refresh()
  }

  /**
   * 达到隐藏期限后，在插件和子窗口已释放宿主时销毁搜索窗口。
   * @returns 无返回值。
   */
  private destroyHiddenMainWindow(): void {
    const win = this.host.getWindow()
    if (!win || win.isDestroyed() || win.isVisible() || this.restoring || this.host.isQuitting())
      return
    // 插件占位、已挂载插件和子窗口仍依附宿主，等其释放再回收。
    if (this.host.hasAttachedPlugin()) return
    const children = win.getChildWindows()
    if (children.length) {
      // 原生子窗口必须继续拥有父窗口；关闭后重新检查仍然有效的配置和隐藏时长。
      for (const child of children) {
        if (child.listeners('closed').includes(this.onSleepChildClosed)) continue
        child.once('closed', this.onSleepChildClosed)
      }
      return
    }
    // 捕获恢复所需的输入，再移除已休眠的宿主引用。
    this.host.cancelAutoBackToSearch()
    this.savedSearch = { ...this.host.getSearchContext(), lastShownAt: this.lastShownAt }
    this.sleeping = true
    this.host.clearWindow()
    this.sleep.reset()
    win.destroy()
  }

  /**
   * 按需重建休眠的宿主；并发唤醒等待同一个页面装好事件监听。
   * @returns 可接收搜索和插件指令的宿主；退出或加载失败时为 null。
   */
  public ensureMainWindowReady(): Promise<BrowserWindow | null> {
    if (this.restoring) return this.restoring
    if (this.host.isQuitting()) return Promise.resolve(null)
    if (!this.sleeping) {
      const current = this.host.getWindow()
      if (!current || current.isDestroyed()) return Promise.resolve(null)
      return this.waitForSearchPage(current)
    }

    let win: BrowserWindow
    try {
      win = this.host.createWindow()
      // 为重建的渲染页恢复指令和窗口事件。
      this.host.bindRecreatedWindow(win)
    } catch (error) {
      // 回滚部分创建的宿主，保留休眠状态供下一次唤醒重试。
      const incomplete = this.host.getWindow()
      this.host.clearWindow()
      if (incomplete && !incomplete.isDestroyed()) incomplete.destroy()
      console.error('[Window] 重建搜索窗口失败:', error)
      return Promise.resolve(null)
    }
    // 仅休眠重建失败时销毁实例，首次启动的窗口仍可在超时后完成初始化。
    this.restoring = this.waitForSearchPage(win).then((ready) => {
      this.restoring = null
      this.sleeping = !ready
      if (ready) {
        this.savedSearch = null
        if (!win.isVisible()) this.sleep.hide()
      } else if (this.host.getWindow() === win) {
        this.host.clearWindow()
        if (!win.isDestroyed()) win.destroy()
      }
      return ready
    })
    return this.restoring
  }

  /**
   * 首次启动和休眠重建都等待 Vue 完成监听注册及输入恢复。
   * @param win 本次要接收指令的宿主。
   * @returns 就绪的宿主，关闭、渲染失败或超时时返回空值。
   */
  private waitForSearchPage(win: BrowserWindow): Promise<BrowserWindow | null> {
    if (this.readyWindows.has(win)) return Promise.resolve(win)
    // ready-to-show 早于渲染页异步初始化，不能代替搜索页回执。
    return new Promise<BrowserWindow | null>((resolve) => {
      /**
       * 释放本次等待的监听和定时器，拒绝已被替换的窗口。
       * @param ready 宿主页是否已安装完事件监听。
       * @returns 无返回值。
       */
      const finish = (ready: boolean): void => {
        clearTimeout(timeout)
        win.removeListener('closed', failed)
        if (!win.isDestroyed()) {
          win.webContents.ipc.removeListener('main-search-ready', loaded)
          win.webContents.removeListener('render-process-gone', failed)
        }
        resolve(ready && this.host.getWindow() === win && !win.isDestroyed() ? win : null)
      }
      /**
       * 处理搜索页发出的宿主就绪通知。
       * @returns 无返回值。
       */
      const loaded = (): void => finish(true)
      /**
       * 处理恢复超时、渲染进程退出或窗口关闭。
       * @returns 无返回值。
       */
      const failed = (): void => finish(false)
      const timeout = setTimeout(failed, 30000)
      win.webContents.ipc.once('main-search-ready', loaded)
      win.webContents.once('render-process-gone', failed)
      win.once('closed', failed)
    })
  }
}
