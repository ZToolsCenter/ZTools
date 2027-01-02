import { fork, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const projectRoot = path.resolve(__dirname, '../..')
const runnerPath = path.join(projectRoot, 'resources', 'windows-shortcut-scanner-runner.cjs')
const addonPath = path.join(projectRoot, 'resources', 'lib', 'win', 'ztools_native.node')
const children = new Set<ChildProcess>()

type RunnerResponse = { type: 'result'; entries: unknown[] } | { type: 'error'; error: string }

/**
 * 启动正式 scanner runner 并发送一次 IPC 请求。
 *
 * @param message 待发送给 runner 的扫描请求。
 * @param nativeAddonPath runner 加载的 native 模块路径。
 * @returns runner 返回的结果或错误消息。
 * @throws runner 启动失败、提前退出或超时时抛出。
 */
function requestRunner(
  message: unknown,
  nativeAddonPath: string = addonPath
): Promise<RunnerResponse> {
  return new Promise((resolve, reject) => {
    const child = fork(runnerPath, [nativeAddonPath], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    })
    children.add(child)
    let settled = false

    /**
     * 完成测试请求并清理子进程。
     *
     * @param error 失败原因；成功时为 null。
     * @param response runner 成功发送的响应。
     * @returns 无返回值。
     */
    const finish = (error: Error | null, response?: RunnerResponse): void => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      children.delete(child)
      if (child.connected) child.disconnect()
      if (!child.killed) child.kill()

      if (error) reject(error)
      else resolve(response!)
    }

    const timeout = setTimeout(() => finish(new Error('runner test timed out')), 10_000)
    child.once('error', (error) => finish(error))
    child.once('exit', (code, signal) => {
      finish(new Error(`runner exited early: code=${code}, signal=${signal}`))
    })
    child.once('message', (response) => finish(null, response as RunnerResponse))
    child.send(message)
  })
}

afterEach(() => {
  // 失败断言也必须回收所有仍存活的 runner。
  for (const child of children) {
    if (child.connected) child.disconnect()
    if (!child.killed) child.kill()
  }
  children.clear()
})

describe.runIf(process.platform === 'win32')('Windows shortcut scanner runner', () => {
  it.each([
    ['应用协议', 'URL=steam://rungameid/12345', true],
    ['普通网页', 'URL=http://example.com', false],
    ['加密网页', 'URL=https://example.com', false],
    ['缺少 URL', 'IconIndex=0', false],
    ['来源目录已消失', null, false]
  ] as const)('由原生扫描器解析 .url 快捷方式：%s', async (_, value, accepted) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-url-'))
    try {
      // 只向正式 runner 暴露隔离样本，避免扫描真实桌面。
      const icon = 'C:\\Windows\\System32\\notepad.exe'
      const sample = path.join(root, '测试协议.url')
      if (value !== null) {
        await fs.writeFile(sample, `[InternetShortcut]\r\n${value}\r\nIconFile=${icon}\r\n`)
      }
      const response = await requestRunner({
        type: 'scan',
        scanPaths: [value === null ? path.join(root, 'missing') : root],
        rootScanPaths: [],
        skipFolders: []
      })
      expect(response).toMatchObject({
        type: 'result',
        entries: accepted ? [{ path: 'steam://rungameid/12345', icon }] : []
      })
    } finally {
      // 仅移除本次用例创建的临时目录。
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('单个 .url 文件被独占时仍返回同目录的可读应用', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-locked-url-'))
    try {
      // 使用 Windows 文件共享锁模拟扫描时的读取失败，不改用户文件或 ACL。
      await fs.writeFile(path.join(root, 'locked.url'), '[InternetShortcut]\r\nURL=steam://locked')
      await fs.writeFile(path.join(root, 'valid.url'), '[InternetShortcut]\r\nURL=steam://valid')
      const locker = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$ErrorActionPreference='Stop'; " +
            "$f=[IO.File]::Open((Resolve-Path locked.url).Path,'Open','Read','None'); " +
            "try { [Console]::WriteLine('ready'); [Console]::ReadLine() } finally { $f.Dispose() }"
        ],
        { cwd: root, windowsHide: true, timeout: 12_000 }
      )
      const closed = once(locker, 'close')
      try {
        // 确认锁已经生效再发起扫描，避免仅因文件内容无效而误通过。
        expect(String(await Promise.race([once(locker.stdout, 'data'), closed])).trim()).toBe(
          'ready'
        )
        await expect(fs.readFile(path.join(root, 'locked.url'))).rejects.toThrow()
        const result = await requestRunner({
          type: 'scan',
          scanPaths: [root],
          rootScanPaths: [],
          skipFolders: []
        })
        expect(result).toMatchObject({ type: 'result', entries: [{ path: 'steam://valid' }] })
      } finally {
        locker.stdin.end()
        await closed
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  }, 15_000)

  it('扫描中文空目录并返回空结果', async () => {
    const testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-scanner-runner-'))
    const scanPath = path.join(testRoot, 'OneDrive', '桌面')
    await fs.mkdir(scanPath, { recursive: true })

    try {
      const response = await requestRunner({
        type: 'scan',
        scanPaths: [scanPath],
        rootScanPaths: [],
        skipFolders: []
      })

      expect(response).toMatchObject({ type: 'result', entries: [] })
      expect(response.type).toBe('result')
      expect(response).toHaveProperty('nativeElapsedMs', expect.any(Number))
    } finally {
      // 临时样本必须精确限定在本测试创建的目录内。
      await fs.rm(testRoot, { recursive: true, force: true })
    }
  })

  it('拒绝非法 IPC 请求而不崩溃', async () => {
    const response = await requestRunner({ type: 'scan', scanPaths: 'invalid' })
    expect(response).toEqual({ type: 'error', error: 'Invalid Windows shortcut scan request' })
  })

  it('native 加载失败只终止 runner', async () => {
    const missingAddonPath = path.join(os.tmpdir(), 'missing-ztools-native.node')
    await expect(requestRunner({ type: 'scan' }, missingAddonPath)).rejects.toThrow(
      /runner exited early/
    )

    // 当前 Vitest worker 能继续执行即证明父进程未被 runner 失败带走。
    expect(process.pid).toBeGreaterThan(0)
  })
})
