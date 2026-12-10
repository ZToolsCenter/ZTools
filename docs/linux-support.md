# Linux 支持说明

ZTools 上游仅官方支持 macOS 与 Windows。本文记录 Linux 移植的实现方式与已知限制。

验证环境：Ubuntu 26.04、GNOME 50.1、**Wayland** 会话、x86_64、Electron 41.4.0。

所有 Linux 改动均以 `process.platform === 'linux'` 守卫，不影响 macOS/Windows 行为。

## 运行

```bash
pnpm install
pnpm dev            # 开发模式，会同时启动设置插件的 dev server（必需）
pnpm build:linux    # 生成 AppImage 与 deb
```

`pnpm build && electron .` 直接运行构建产物时设置页打不开：内置插件的
`development.main` 指向 `http://localhost:5177`，没有 dev server 就会
`ERR_CONNECTION_REFUSED`。这是既有开发流程约定，用 `pnpm dev` 或打包产物即可。

## Wayland 后端

`src/main/index.ts` 检测到 Wayland 会话时会带上 `--ozone-platform=x11` 重新 exec 自身
（`ZTOOLS_NATIVE_WAYLAND=1` 可关闭）。原生 Wayland 下这些能力全部失效：

| 能力                                   | 原生 Wayland        | XWayland  |
| -------------------------------------- | ------------------- | --------- |
| `setPosition` / `getCursorScreenPoint` | 无效 / 恒为 `(0,0)` | 正常      |
| `alwaysOnTop`                          | 不支持              | 正常      |
| `globalShortcut.register()`            | 全部返回 false      | 返回 true |

注意 `app.commandLine.appendSwitch()` 与 `ELECTRON_OZONE_PLATFORM_HINT` 实测**只对渲染层生效**，
`globalShortcut` 仍走 Wayland 分支并全部失败，因此必须把参数放到真实命令行上重新 exec。

## 全局唤起快捷键

XWayland 下 `register()` 虽返回 true，但底层是 X11 被动抓键，只在 XWayland 窗口持有焦点时
才收得到按键，且抓键泄漏会卡死桌面输入。因此 Linux 改用**系统持有按键**的方案：
托盘菜单「安装系统唤出快捷键…」把唤出键注册为 GNOME 自定义快捷键，按下时执行
`ztools --toggle`，该进程通过 `second-instance` 通知主实例切换窗口
（`src/main/core/linuxShortcutIntegration.ts`）。

手动配置等价于在「设置 → 键盘 → 自定义快捷键」中把快捷键绑定到：

```
"<可执行文件路径>" ["<项目路径>"] --toggle
```

## 已知限制

以下功能需要全局输入钩子或输入注入协议，GNOME Wayland 均不提供，属于平台限制：

- 双击修饰键呼出（需要全局键盘钩子；超级面板鼠标触发已改用 `uiohook-napi` 实现）
- 自动粘贴到上一个应用（需要 `zwp_virtual_keyboard_v1` 类协议，可选方案是外部 `ydotool`）
- 读取选中文本（无可用的辅助功能 API）

超级面板在 Linux 下的触发与限制：

- 鼠标中键/侧键触发通过 `uiohook-napi` 实现，支持点击与长按两种模式（在设置中选择）；
  触发坐标取自全局鼠标事件的物理像素并按显示器缩放换算为 DIP，因此面板会出现在光标处。
  由于无法拦截原始事件，触发键仍会传递给下层应用（例如浏览器的中键自动滚动）。
- XWayland 会话下可捕获全局鼠标事件；原生 Wayland 应用或未启用 XWayland 时可能收不到。
- 因缺少选中文本与自动复制能力，面板只显示已固定的指令宫格。
- 也可手动弹出：托盘菜单「打开超级面板」，或将自定义快捷键绑定到
  `"<可执行文件路径>" --super-panel`（对齐 `--toggle` 的第二实例机制）。

此外：

- 剪贴板只轮询 `readText()`，图片与文件的捕获尚未实现
- `skipTaskbar` 是 macOS/Windows-only，窗口会出现在任务栏与 Alt-Tab 中
- 开机自启开关依赖 `app.setLoginItemSettings`，Linux 需改为写 XDG autostart
- 窗口背景色/不透明度：Linux 主窗口改为透明窗口，正文按「明亮/暗黑」两套 RGBA 叠色绘制，
  不透明度 30–100% 对应叠色 Alpha。整窗 `setOpacity` 在 Linux 上不再使用（GNOME 无效且会与
  叠色 Alpha 叠加）。分离窗口仍是实色底，暂不跟随明暗叠色。
- 毛玻璃模糊（X11）：Linux 没有跨桌面的窗口材质 API，`backdrop-filter` 只能模糊页面自身内容。
  因此在窗口唤出**之前**用 `desktopCapturer` 截取窗口所在显示器的桌面画面，降采样后在渲染层
  用 `filter: blur()` 绘制为窗口底层背景（模糊层在最底、RGBA 叠色层在其上、正文再在其上），
  从而在 Cinnamon / GNOME / MATE / XFCE 等 X11 桌面得到真实的磨砂玻璃效果。主窗口与超级面板
  都支持。`setContentProtection` 在 X11 无法把自身窗口排除出截屏，所以必须「先截屏、后显示」，
  避免截到窗口自身。**每次唤出都预先截屏并缓存快照**（即使当前不透明），这样之后在设置里
  调低不透明度时只是叠色 Alpha 变化，模糊层数据已就绪，可瞬间生效而无需重新截屏；窗口移动/
  缩放时仅重算背景定位、不重新截屏。**Wayland 会话降级为无模糊的纯半透明**：X11 截屏拿不到
  真实桌面内容，KWin 的模糊协议 Electron 也无法设置；此时透明与叠色仍生效。
- 拖动跟随（X11）：拖动窗口时**不重新截屏**，而是渲染层用 `requestAnimationFrame` 读取
  `window.screenX/screenY`，按约 30fps 增量更新背景 `background-position`，让毛玻璃跟着窗口
  平滑移动，零闪烁。拖动只改定位、不改快照内容；跨显示器拖动沿用原快照（下次唤出重新截屏）。
- 背景刷新：**不做定时刷新**。显示期间重新截屏必然要让窗口短暂不可见（抓全屏约 50ms），
  会产生可见闪烁，因此不提供实时刷新；背景为唤出时截取的快照，桌面内容变化后重新唤出即更新。
  拖动时由渲染层按约 30fps 移动背景（见上），不重新截屏。

## 调试

```bash
ZTOOLS_NATIVE_WAYLAND=1 pnpm dev     # 强制原生 Wayland（定位与快捷键降级）
gsettings get org.gnome.settings-daemon.plugins.media-keys custom-keybindings
```

日志中 `[Bootstrap]` 会说明是否重新 exec，快捷键注册结果也会明确打印。
