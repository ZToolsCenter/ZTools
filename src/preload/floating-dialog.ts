import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { FloatingDialogWindowBridge } from '@shared/floatingDialog'

/**
 * 订阅弹窗专用消息，只向渲染器转发应用数据。
 * @param channel 预加载脚本定义的 IPC 通道。
 * @param callback 接收消息载荷的回调。
 * @returns 解除本次订阅的函数。
 */
function listen<T>(channel: string, callback: (data: T) => void): () => void {
  /**
   * 隐藏 Electron 事件对象并将载荷交给页面。
   * @param _event Electron 原始事件。
   * @param data 主进程发布的数据。
   * @returns 无返回值。
   */
  const receive = (_event: IpcRendererEvent, data: T): void => callback(data)
  ipcRenderer.on(channel, receive)

  /**
   * 移除本次注册的 IPC 监听器。
   * @returns 无返回值。
   */
  return (): void => {
    ipcRenderer.removeListener(channel, receive)
  }
}

const bridge: FloatingDialogWindowBridge = {
  /**
   * 通知主进程正文已挂载，可以显示原生窗口。
   * @returns 无返回值。
   */
  ready: () => ipcRenderer.send('floating-dialog:ready'),
  /**
   * 取消编辑并关闭原生窗口。
   * @returns 无返回值。
   */
  cancel: () => ipcRenderer.send('floating-dialog:cancel'),
  /**
   * 向宿主提交外观草稿。
   * @param value 当前草稿，null 表示恢复默认。
   * @returns 无返回值。
   */
  submit: (value) => ipcRenderer.send('floating-dialog:submit', value),
  /**
   * 通知主进程消息框正文已挂载并报告所需高度。
   * @param height 内容的自然高度，单位为 CSS 像素。
   * @returns 无返回值。
   */
  messageBoxReady: (height) => ipcRenderer.send('floating-dialog:message-box-ready', height),
  /**
   * 回传用户选择的按钮索引。
   * @param index 按钮在打开消息框时的原始索引。
   * @returns 无返回值。
   */
  respondToMessageBox: (index) => ipcRenderer.send('floating-dialog:message-box-response', index),
  /**
   * 接收打开弹窗时提供的数据和外观。
   * @param callback 接收初始数据的回调。
   * @returns 解除本次订阅的函数。
   */
  onOpen: (callback) => listen('floating-dialog:init', callback),
  /**
   * 接收宿主返回的保存错误。
   * @param callback 接收错误提示的回调。
   * @returns 解除本次订阅的函数。
   */
  onError: (callback) => listen('floating-dialog:error', callback),
  /**
   * 接收宿主发布的实时主题色。
   * @param callback 接收主题色更新的回调。
   * @returns 解除本次订阅的函数。
   */
  onPrimaryColor: (callback) => listen('update-primary-color', callback),
  /**
   * 接收宿主发布的实时背景色。
   * @param callback 接收背景色更新的回调。
   * @returns 解除本次订阅的函数。
   */
  onWindowBackground: (callback) => listen('update-window-background', callback)
}

contextBridge.exposeInMainWorld('floatingDialog', bridge)
