import { win32 as path } from 'node:path'

const guid = '\\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\\}'
const shellTarget = new RegExp(`^shell:::${guid}(?:\\\\[0-9]+)?(?:\\\\::${guid})?$`, 'i')
export const WINDOWS_SETTINGS_APP_ICON =
  'shell:AppsFolder\\windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel'
export const WINDOWS_CONTROL_PANEL_ICON = 'shell:::{26EE0668-A00A-44D7-9371-BEB064C98683}'
export const WINDOWS_RECYCLE_BIN_ICON = 'shell:::{645FF040-5081-101B-9F08-00AA002F954E}'
export const WINDOWS_SETTING_ICON_PREFIX = 'windows-setting:'

export type WindowsSettingTarget =
  | { kind: 'uri'; uri: string }
  | { kind: 'process'; file: string; args: string[]; requires: string[] }

/**
 * 转换 Windows 索引的受支持入口，限制进程和模块只能从系统目录加载。
 * @param link 系统索引中的 DeepLink 或静态系统工具名。
 * @param root 本机 Windows 目录。
 * @returns 可直接启动的已校验目标，不支持的格式返回 undefined。
 */
export function resolveWindowsSettingTarget(
  link: string,
  root: string
): WindowsSettingTarget | undefined {
  if (/^ms-settings:[\w-]+(?:\?[\w=&.%+-]+)?$/i.test(link) || shellTarget.test(link))
    return { kind: 'uri', uri: link }

  const system32 = path.join(root, 'System32')
  const canonical = /^(Microsoft\.[a-z0-9]+)(?:\\([a-z0-9?=&_-]+))?$/i.exec(link)
  if (canonical) {
    // 控制面板的规范名称和页签分别传入参数，避免拼成 Shell 命令。
    const file = path.join(system32, 'control.exe')
    const args = ['/name', canonical[1]]
    if (canonical[2]) args.push('/page', canonical[2])
    return { kind: 'process', file, args, requires: [file] }
  }

  const systemFile =
    /^(?:(?:%windir%|%systemroot%)\\system32\\)?([\w.-]+\.(exe|msc|cpl))(?: +([\w /,{}@%.\\=#-]+))?$/i.exec(
      link
    )
  if (!systemFile) return undefined
  const [, name, extension, argumentText] = systemFile
  const target = path.join(system32, name)
  if (extension.toLowerCase() === 'msc' || extension.toLowerCase() === 'cpl') {
    if (argumentText) return undefined
    const file = path.join(system32, extension.toLowerCase() === 'msc' ? 'mmc.exe' : 'control.exe')
    return { kind: 'process', file, args: [target], requires: [file, target] }
  }

  // 将系统目录变量解析为绝对路径，防止 Rundll32、MMC 从工作目录寻找模块。
  const args = (argumentText?.trim().split(/ +/) || []).map((arg) =>
    arg.replace(/^(?:%windir%|%systemroot%)\\system32\\/i, () => system32 + '\\')
  )
  const requires = [target]
  if (name.toLowerCase() === 'rundll32.exe') {
    const [module, entry, ...options] = args[0]?.split(',') ?? []
    if (!module || !entry || !/^(?:\w+|#\d+)$/.test(entry)) return undefined
    const moduleFile = path.basename(module)
    if (!/^[\w.-]+\.(?:dll|cpl)$/i.test(moduleFile)) return undefined
    const modulePath = path.join(system32, moduleFile)
    if (module !== moduleFile && module.toLowerCase() !== modulePath.toLowerCase()) return undefined
    requires.push(modulePath)
    args[0] = [modulePath, entry, ...options].join(',')
    // Control_RunDLL 的第二个目标同样是系统文件，保留原始页签参数。
    if (entry.toLowerCase() === 'control_rundll' && args[1]) {
      const [applet, ...page] = args[1].split(',')
      const appletName = path.basename(applet)
      const appletPath = path.join(system32, appletName)
      if (!/^[\w.-]+\.(?:dll|cpl)$/i.test(appletName)) return undefined
      if (applet !== appletName && applet.toLowerCase() !== appletPath.toLowerCase())
        return undefined
      requires.push(appletPath)
      args[1] = [appletPath, ...page].join(',')
    }
  } else if (name.toLowerCase() === 'mmc.exe') {
    if (args.length !== 1) return undefined
    const consoleFile = path.basename(args[0])
    const consolePath = path.join(system32, consoleFile)
    if (!/^[\w.-]+\.msc$/i.test(consoleFile)) return undefined
    if (args[0] !== consoleFile && args[0].toLowerCase() !== consolePath.toLowerCase())
      return undefined
    requires.push(consolePath)
    args[0] = consolePath
  } else if (args.some((arg) => /[%\\]/.test(arg))) return undefined
  return { kind: 'process', file: target, args, requires }
}

/**
 * 构建由图标协议识别的系统图标地址。
 * @param source 索引中的模块资源、Shell 项或本机路径。
 * @returns 用于延迟加载的图标 URL。
 */
export function windowsSettingIconUrl(source: string): string {
  return `ztools-icon://${encodeURIComponent(WINDOWS_SETTING_ICON_PREFIX + source)}`
}
