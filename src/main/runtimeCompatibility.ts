import { GITHUB_LATEST_RELEASE_URL } from '@shared/updateSource'

export const EXPECTED_ELECTRON_VERSION = __ZTOOLS_TARGET_ELECTRON_VERSION__
export const FULL_INSTALL_RELEASE_URL = GITHUB_LATEST_RELEASE_URL
// 启动时辨别 ZIP 与安装版只需要发行标记，不依赖更新器配置和网络。
export const WINDOWS_INSTALL_INFO_FILE = 'ztools-install-info.json'
export const WINDOWS_NSIS_INSTALL_MARKER_FILE = '.ztools-nsis-installed'

export interface RuntimeCompatibilityInput {
  platform: NodeJS.Platform
  isPackaged: boolean
  runtimeElectronVersion: string
  expectedElectronVersion?: string
}

export interface RuntimeCompatibilityResult {
  compatible: boolean
  blocked: boolean
  reason?: string
}

export function checkRuntimeCompatibility({
  platform,
  isPackaged,
  runtimeElectronVersion,
  expectedElectronVersion = EXPECTED_ELECTRON_VERSION
}: RuntimeCompatibilityInput): RuntimeCompatibilityResult {
  if (!isPackaged || (platform !== 'win32' && platform !== 'darwin')) {
    return { compatible: true, blocked: false }
  }

  if (runtimeElectronVersion === expectedElectronVersion) {
    return { compatible: true, blocked: false }
  }

  return {
    compatible: false,
    blocked: true,
    reason: `Electron 版本不匹配（当前 ${runtimeElectronVersion}，需要 ${expectedElectronVersion}）`
  }
}
