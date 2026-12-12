# 3.3.1-beta.2

## 新功能 (Feat)

- 新增 Linux 测试版，提供 x64 和 ARM64 的 `.deb` 安装包及 `.tar.gz` 便携包。发布页的「下载地址」可按架构直接下载
- Linux 支持在 Wayland 会话下通过 XWayland 运行，可从托盘安装 GNOME 系统唤出快捷键，并在通用设置中开启开机自启。感谢 @lzjtugjc 和 @LightPolarisCN 的贡献。[PR #682](https://github.com/ZToolsCenter/ZTools/pull/682) · [PR #748](https://github.com/ZToolsCenter/ZTools/pull/748)
- 定时任务支持五段式 Cron，可设置起止时间并预览接下来的运行时间。任务列表会显示「手动添加」或创建任务的插件名称
- 新增插件定时任务 API。插件可经用户确认创建任务、查询和删除本插件的任务，并通过 `ztools.scheduledTasks.on` 接收触发回调。插件未打开时，ZTools 会在后台加载插件执行回调
- 「我的插件」新增「合并本机插件」，可将本机已安装且符合条件的市场插件补录到账号安装记录
- Windows 通用设置支持分别调整明亮和暗黑模式的窗口背景色及不透明度，可实时预览并恢复默认值
- 新增 `ztools.requestInternalApiPermissionsAndWait(apis, reason)`，插件可等待用户处理高级 API 授权申请，并读取本次申请中已生效的权限列表 `grantedApis`
- 个人中心新增 Z 币余额、微信扫码充值和夸克每日免费领币入口。官方 AI 积分可用 Z 币兑换，应用赞助与插件赞赏改用微信扫码支付
- 同步设置支持查看官方同步套餐，并使用 Z 币开通或续费。订阅受限时暂停同步并保留进度和待处理任务，恢复订阅后自动继续
- 支持使用 LINUX DO 登录及绑定已有账号，发起第三方登录时自动收起主窗口
- 「我的插件」支持单条或批量删除已卸载插件的安装记录，删除结果随账号同步，插件数据会保留
- 通用设置新增「插件延时关闭时间」，退出插件或隐藏主窗口后开始计时，重新使用插件时取消计时。默认 30 秒，可按秒或分钟设置，设为 0 可停用
- 插件顶部输入框支持向插件转发 Shift、Ctrl、Alt 和 Meta 的按下及松开事件，适用于主窗口和分离窗口。感谢 @Particaly 的贡献。[PR #754](https://github.com/ZToolsCenter/ZTools/pull/754)
- Linux 主窗口与超级面板支持按明暗主题调整背景色和不透明度。X11 下可显示随窗口拖动更新的毛玻璃背景，Wayland 会话显示半透明背景。感谢 @LightPolarisCN 的贡献。[PR #758](https://github.com/ZToolsCenter/ZTools/pull/758)
- Linux 托盘新增「打开超级面板」，也可将 `--super-panel` 启动参数绑定到系统快捷键，在光标处唤出面板。感谢 @LightPolarisCN 的贡献。[PR #756](https://github.com/ZToolsCenter/ZTools/pull/756)

## 修复 (Fix)

- 修复账号数据同步可能一直停留在「正在同步」的问题，分页拉取中断后可从已保存的进度继续
- 修复多显示器下分离窗口总在主屏打开的问题，分离窗口现在会在鼠标所在的显示器打开
- 修复主窗口重新唤出时残留的悬停高亮，以及插件空搜索框首次无法拖动窗口的问题
- 修复插件分离和关闭窗口时的动画与焦点切换，避免搜索焦点被交还给错误的窗口
- 高级 API 授权弹窗显示在发起申请的插件窗口上方，申请时保持已打开的主窗口可见
- 移除原生菜单的刷新与强制刷新快捷键，避免在搜索页或内嵌插件中按 `⌘R` 或 `Ctrl+R` 时重载主界面
- 修复 macOS 主窗口唤出动画期间点击其他应用后未自动隐藏的问题，并保留从窗外拖入文件的行为
- 修复 Windows 主窗口唤出和收起时的过渡及焦点恢复，并恢复桌面上的「复制路径」和「在终端打开」指令
- 修复 Linux 上沙箱权限导致应用无法启动、系统终止时进程未正常退出的问题
- 改善 Linux 应用扫描和启动。安装或卸载应用后会刷新搜索列表，支持识别 Flatpak 等通过符号链接导出的桌面入口，并改善终端应用的启动兼容性
- 修复 Linux 分离窗口缺少窗口按钮、最大化尺寸和标题栏配色异常的问题。当前平台尚无更新包时，更新检查会显示暂无更新
- 修复开发模式下 `zbrowser` 客户端加载失败的问题。[Issue #698](https://github.com/ZToolsCenter/ZTools/issues/698)
- 统一系统截图和插件截图的窗口隐藏行为，截图结束后主窗口保持隐藏。macOS 和 Windows 在主窗口隐藏后获取新画面，避免把主窗口或阴影截进去。macOS 普通收起主窗口时保留动画
- 修复 Windows 在副屏截图时取色不准确的问题。[Issue #729](https://github.com/ZToolsCenter/ZTools/issues/729)
- 修复 macOS 将插件移到分离窗口时应用可能崩溃的问题。[Issue #757](https://github.com/ZToolsCenter/ZTools/issues/757)
- 修复 macOS 通过全局快捷键触发自动复制取词失败的问题，并修复插件调用屏幕点坐标转换接口时无响应的问题
- 修复 Linux 无法用全局鼠标点击或长按唤出超级面板的问题，并修正缩放显示器上的弹出位置。感谢 @LightPolarisCN 的贡献。[PR #756](https://github.com/ZToolsCenter/ZTools/pull/756)
- 修复 Linux 超级面板圆角外露白边的问题。[PR #758](https://github.com/ZToolsCenter/ZTools/pull/758)
- 修复粘贴文本后 `over` 指令重复显示的问题，保留推荐指令的置顶顺序
- 将 FFmpeg 下载源切换至 npmmirror，改善下载可用性

## 优化 (Optimize)

- 移除安装包中与应用代码重复打包的依赖，并保留静态第三方许可证声明 `THIRD-PARTY-NOTICES.txt`
- 插件市场根据当前平台批量加载标签和插件，按服务端顺序展示，并完善分类入口与空列表提示
- 个人中心与插件市场统一加载骨架屏并遵循系统减少动态效果设置，同时优化弹窗布局和定时任务列表的悬停反馈
- 主搜索框支持按 `⌘`（macOS）或 `Ctrl`（Windows）配合左右方向键逐字符移动光标，单按方向键仍可导航搜索结果

## 其他 (Chore)

- 升级打包工具以修复本地构建 Linux RPM 时的兼容性问题，并同步设置插件的类型检查工具与锁文件
- 补充分离插件终止后 macOS 系统退出的回归测试。感谢 @williamHappy 的贡献。[PR #750](https://github.com/ZToolsCenter/ZTools/pull/750)
- 中英文 README 新增对 LINUX DO 社区的致谢，页脚署名更新为 ZToolsCenter
- 补充截图、LINUX DO 登录、插件生命周期、修饰键转发、Linux 毛玻璃背景与 FFmpeg 下载相关的自动化测试
