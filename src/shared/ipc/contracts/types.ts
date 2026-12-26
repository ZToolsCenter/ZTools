declare const invokeTypes: unique symbol

export interface IpcInvokeContract<TArgs extends readonly unknown[], TResult> {
  readonly channel: string
  readonly [invokeTypes]?: { args: TArgs; result: TResult }
}

/**
 * 声明一个可在主进程与 preload 共用的调用通道。
 * @param channel 现有的 IPC 通道名。
 * @returns 运行时只携带通道名的类型契约。
 */
export function defineIpcContract<TArgs extends readonly unknown[], TResult>(
  channel: string
): IpcInvokeContract<TArgs, TResult> {
  return { channel }
}
