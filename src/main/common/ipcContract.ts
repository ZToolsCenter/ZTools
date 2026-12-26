import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { ZodType } from 'zod'
import type { IpcInvokeContract } from '../../shared/ipc/contracts/types'

interface IpcHandlerOptions<TArgs extends readonly unknown[], TResult> {
  argsSchema: ZodType<TArgs>
  verifySender?: (event: IpcMainInvokeEvent) => boolean
  onValidationError?: (error: Error, args: readonly unknown[]) => TResult
}

/**
 * 注册共享调用契约，校验入参和可选的发送者权限。
 * @param contract 指定通道名和请求、响应类型。
 * @param handler 校验成功后执行的处理器。
 * @param options 主进程专用的校验器和错误回退策略。
 * @returns 无返回值。
 * @throws Electron 拒绝重复注册时抛错。已注册的处理器在校验失败且无回退策略时拒绝调用。
 */
export function defineIpcHandler<TArgs extends readonly unknown[], TResult>(
  contract: IpcInvokeContract<TArgs, TResult>,
  handler: NoInfer<(event: IpcMainInvokeEvent, ...args: TArgs) => TResult | Promise<TResult>>,
  {
    argsSchema,
    verifySender,
    onValidationError
  }: IpcHandlerOptions<NoInfer<TArgs>, NoInfer<TResult>>
): void {
  ipcMain.handle(contract.channel, (event, ...args: unknown[]) => {
    // 在读取参数或执行处理器之前拒绝未受信任的发送者。
    const trusted = !verifySender || verifySender(event)
    const parsed = trusted ? argsSchema.safeParse(args) : undefined
    if (parsed?.success) return handler(event, ...parsed.data)

    // 用通道原有的失败值回退，避免在错误消息中回传原始参数。
    const message = trusted ? 'Invalid IPC arguments' : 'Untrusted IPC sender'
    const error = new Error(`${message}: ${contract.channel}`)
    if (onValidationError) return onValidationError(error, args)
    throw error
  })
}
