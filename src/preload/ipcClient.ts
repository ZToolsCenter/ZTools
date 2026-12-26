import { ipcRenderer } from 'electron'
import type { IpcInvokeContract } from '../shared/ipc/contracts/types'

/**
 * 通过 Electron 发送共享契约声明的参数。
 * @param contract 本次调用使用的通道和响应类型。
 * @param args 按现有通道的参数顺序传递。
 * @returns 主进程处理器返回的异步结果。
 */
export function invokeIpcContract<TArgs extends readonly unknown[], TResult>(
  contract: IpcInvokeContract<TArgs, TResult>,
  ...args: NoInfer<TArgs>
): Promise<TResult> {
  return ipcRenderer.invoke(contract.channel, ...args)
}
