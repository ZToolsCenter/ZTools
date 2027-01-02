import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import {
  WINDOWS_INSTALL_INFO_FILE,
  WINDOWS_NSIS_INSTALL_MARKER_FILE
} from '../../runtimeCompatibility'
import { getZToolsRoot, setPortableDataRoot } from './appDataPaths'

const LEGACY_USER_DATA_ENV = 'ZTOOLS_LEGACY_USER_DATA_PATH'

/**
 * 在 Electron 就绪和申请单实例锁前配置当前进程的数据目录。
 * @returns 已启用的便携数据目录，其他模式返回 undefined。
 * @throws 选定的数据目录无法使用或 Electron 路径配置失败时抛出错误。
 */
export function configureAppDataRoot(): string | undefined {
  const portableRoot = configurePortableDataRoot()
  if (portableRoot) return portableRoot

  // 普通模式保存原有旧数据来源，供升级时检测。
  if (!process.env[LEGACY_USER_DATA_ENV]) {
    process.env[LEGACY_USER_DATA_ENV] = app.getPath('userData')
  }
  const root = getZToolsRoot()
  if (app.getPath('userData') !== root) {
    app.setPath('userData', root)
  }
  return undefined
}

/**
 * 为主动启用便携数据的 Windows ZIP 包准备数据目录与 Electron 会话路径。
 * @returns 已配置的便携数据目录，未启用时返回 undefined。
 * @throws 便携数据目录无法写入或配置失败时抛出包含路径的错误。
 */
function configurePortableDataRoot(): string | undefined {
  // 数据根目录覆盖用于隔离测试，优先于便携包的目录选择。
  if (process.env.ZTOOLS_DATA_ROOT || process.platform !== 'win32' || !app.isPackaged) return

  const candidate = path.join(path.dirname(app.getPath('exe')), '.ztools')
  try {
    // 只接受用户预先创建的目录，避免首次启动改变现有 ZIP 用户的数据位置。
    const entry = fs.lstatSync(candidate, { throwIfNoEntry: false })
    if (!entry) return
    // 旧版和 NSIS 安装版继续使用用户目录。更新源配置异常不能改变数据位置。
    const resources = process.resourcesPath
    if (
      !fs.existsSync(path.join(resources, WINDOWS_INSTALL_INFO_FILE)) ||
      fs.existsSync(path.join(resources, WINDOWS_NSIS_INSTALL_MARKER_FILE))
    ) {
      return
    }
    if (!entry.isDirectory()) throw new Error('请在 ZTools.exe 旁创建 .ztools 文件夹。')

    // 实际创建临时目录以验证 Windows 写入权限，使用真实路径统一单实例锁的身份。
    const root = fs.realpathSync.native(candidate)
    fs.rmdirSync(fs.mkdtempSync(path.join(root, '.write-test-')))
    app.setPath('userData', root)
    app.setPath('sessionData', root)
    setPortableDataRoot(root)
    return root
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`无法使用便携数据目录 ${candidate}\n请确认该目录存在且可写。\n${detail}`, {
      cause: error
    })
  }
}
