import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const PROJECT_ROOT = path.resolve(__dirname, '../..')

/**
 * 读取仓库内指定相对路径的 UTF-8 文本文件内容。
 *
 * @param relativePath 相对于仓库根目录的文件路径。
 * @returns 文件文本内容。
 */
function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(PROJECT_ROOT, relativePath), 'utf8')
}

/**
 * 递归收集目录下指定扩展名的源文件路径，跳过构建产物与依赖目录。
 *
 * @param dirPath 起始目录绝对路径。
 * @param extensions 允许匹配的扩展名集合。
 * @returns 符合条件的文件绝对路径列表。
 */
function collectSourceFiles(dirPath: string, extensions: ReadonlySet<string>): string[] {
  const results: string[] = []
  // 深度遍历目录并跳过 node_modules、dist、out 等非源码目录。
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'out') {
      continue
    }
    const fullPath = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(fullPath, extensions))
    } else if (extensions.has(path.extname(entry.name))) {
      results.push(fullPath)
    }
  }
  return results
}

describe('字体清晰度与 Windows 10 直角窗口回归测试', () => {
  it('resources/preload.js 与 resources/ffmpeg.html 已移除 Inter Variable / MiSans 与 font-feature-settings', () => {
    const preloadSource = readRepoFile('resources/preload.js')
    const ffmpegSource = readRepoFile('resources/ffmpeg.html')

    // 校验两处遗留入口不再包含旧字体栈与 OpenType 特性开关。
    for (const source of [preloadSource, ffmpegSource]) {
      expect(source).not.toMatch(/Inter Variable|['"]Inter['"]|MiSans|font-feature-settings/)
      expect(source).toContain('-apple-system')
      expect(source).toContain('BlinkMacSystemFont')
    }
  })

  it('src、internal-plugins 与 resources 中不再存在 .5px 小数字号，且空闲弹窗/Toast 不常驻 will-change', () => {
    const extensions = new Set(['.vue', '.ts', '.js', '.css', '.html'])
    const roots = ['src', 'internal-plugins', 'resources'].map((dir) =>
      path.join(PROJECT_ROOT, dir)
    )
    const violations: string[] = []

    // 扫描全部前端与资源文件，禁止出现非整数像素字号。
    const fractionalFontPattern = /text-\[\d+\.5px\]|font-size\s*:\s*\d+\.5px/
    for (const root of roots) {
      for (const filePath of collectSourceFiles(root, extensions)) {
        const content = fs.readFileSync(filePath, 'utf8')
        if (fractionalFontPattern.test(content)) {
          violations.push(path.relative(PROJECT_ROOT, filePath))
        }
      }
    }
    expect(violations).toEqual([])

    // 确认 ZDialog、ZConfirmDialog 与 ZToaster 既无常驻 will-change，也不在入场动画上使用 forwards 保留隐式合成层。
    for (const file of [
      'src/ui/components/ZDialog.vue',
      'src/ui/components/ZConfirmDialog.vue',
      'src/ui/styles/variants.ts'
    ]) {
      const source = readRepoFile(file)
      expect(source).not.toContain('will-change-[opacity,transform]')
      expect(source).not.toMatch(/z-(?:dialog|dialog-bottom|toast)-in_[^\]\s]+_forwards/)
    }
  })

  it('Windows 10 实色模式（data-material="none"）各顶层窗口外壳去除圆角裁切，同时保留 acrylic 与 Linux 8px 圆角', () => {
    const styleCss = readRepoFile('src/renderer/src/style.css')
    const appVue = readRepoFile('src/renderer/src/App.vue')
    const superPanelVue = readRepoFile('src/renderer/src/components/SuperPanel.vue')
    const updateWindowVue = readRepoFile('src/renderer/src/components/updater/UpdateWindow.vue')
    const contextMenuVue = readRepoFile(
      'src/renderer/src/components/contextMenu/ContextMenuWindow.vue'
    )
    const floatingOverlayVue = readRepoFile(
      'src/renderer/src/components/floatingOverlay/FloatingOverlayWindow.vue'
    )
    const startupDialogCss = readRepoFile('src/renderer/src/components/startupDialog.css')

    // 1. 共享 style.css：仅对 Windows acrylic 与 Linux 施加 8px 圆角，Win10 none 清零且 :root 保持不透明画布底色避免重复叠加 Alpha。
    expect(styleCss).not.toMatch(/^\s*\.os-windows\s+#app,/m)
    expect(styleCss).toContain(".os-windows[data-material='acrylic'] #app")
    expect(styleCss).toContain(".os-windows[data-material='acrylic'] body")
    expect(styleCss).toContain('.os-linux #app')
    expect(styleCss).toContain('.os-linux body')
    expect(styleCss).toMatch(
      /\.os-windows\[data-material='none'\]\s+#app,\s*\.os-windows\[data-material='none'\]\s+body\s*\{[^}]*border-radius:\s*0;/
    )
    expect(styleCss).toMatch(
      /\.os-windows\[data-material='none'\]:root\s*\{[^}]*background-color:\s*var\(--z-canvas\);/
    )
    expect(styleCss).not.toMatch(
      /\.os-windows\[data-material='none'\]:root(?::where\([^)]*\))*\s*\{[^}]*--window-background-/
    )

    // 2. 主窗口、超级面板、更新窗口、右键菜单、独立浮层与启动引导窗在 Win10 none 下均归零外框圆角，且 Linux 模糊/着色层留在 #app 内以保留 8px 圆角裁切。
    expect(appVue).toMatch(
      /\.window-blur-layer,\s*\.window-tint-layer\s*\{[^}]*position:\s*absolute;/
    )
    expect(appVue).not.toMatch(
      /\.window-blur-layer,\s*\.window-tint-layer\s*\{[^}]*position:\s*fixed;/
    )
    expect(appVue).toMatch(
      /html\.os-windows\[data-material='none'\]\s+\.app-container\s*\{[^}]*border-radius:\s*0;/
    )
    expect(superPanelVue).toMatch(
      /html\.os-windows\[data-material='none'\]\s+\.super-panel[^{]*\{[^}]*border-radius:\s*0;/
    )
    expect(updateWindowVue).toContain(".os-windows[data-material='acrylic'] .update-window")
    expect(updateWindowVue).toMatch(
      /\.os-windows\[data-material='none'\]\s+\.update-window\s*\{[^}]*border-radius:\s*0;/
    )
    expect(contextMenuVue).toMatch(
      /html\.os-windows\[data-material='none'\]\s+\.glass-context-menu\s*\{[^}]*border-radius:\s*0;/
    )
    expect(floatingOverlayVue).toMatch(
      /html\.os-windows\[data-material='none'\]\s+\.floating-popover-surface\s*\{[^}]*border-radius:\s*0;/
    )
    expect(startupDialogCss).toContain(
      ".os-windows[data-material='acrylic'] .startup-dialog-window"
    )
    expect(startupDialogCss).toMatch(
      /\.os-windows\[data-material='none'\]\s+\.startup-dialog-window\s*\{[^}]*border-radius:\s*0;/
    )
  })
})
