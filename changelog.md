# 5.0.0-beta.1

## 新功能 (Feat)

- 新增 Linux 测试版，提供 x64 和 ARM64 的 `.deb` 安装包及 `.tar.gz` 便携包。发布页的「下载地址」可按架构直接下载
- Linux 支持在 Wayland 会话下通过 XWayland 运行，可从托盘安装 GNOME 系统唤出快捷键，并在通用设置中开启开机自启。感谢 @lzjtugjc、@lzx8589561 和 @LightPolarisCN 的贡献。[PR #682](https://github.com/ZToolsCenter/ZTools/pull/682) · [PR #746](https://github.com/ZToolsCenter/ZTools/pull/746) · [PR #748](https://github.com/ZToolsCenter/ZTools/pull/748)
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
- Windows 支持按本机系统设置的名称和关键词搜索，选中结果即可打开对应设置页
- 「快捷键与别名」新增「超级面板」标签页，支持添加、删除和拖拽排序固定指令。可将指令合并为文件夹，移出其中的指令，或重命名、解散文件夹。感谢 @Particaly 的贡献。[PR #766](https://github.com/ZToolsCenter/ZTools/pull/766)
- Linux 外观设置新增「毛玻璃模糊」开关，默认开启。模糊强度可在 8–32 px 之间调整，支持在明亮和暗黑模式下预览。感谢 @LightPolarisCN 的贡献。[PR #760](https://github.com/ZToolsCenter/ZTools/pull/760)
- 系统指令支持在 Windows 和 Linux 上「清空回收站」，在 macOS 上「清倒废纸篓」。执行前会检查回收站状态并在有内容时请求确认。感谢 @Yueby 的贡献。[PR #770](https://github.com/ZToolsCenter/ZTools/pull/770)
- 剪贴板历史按设置的保存天数清理，取消了 1,000 条记录的上限和图片总容量限制
- `ztools.clipboard.getHistory` 支持按文本、图片或文件筛选后分页读取，可选择只返回摘要。插件可通过 `ztools.clipboard.getImageThumbnail` 获取图片缩略图。感谢 @Yueby 对历史摘要和图片缩略图功能的贡献。[PR #770](https://github.com/ZToolsCenter/ZTools/pull/770)
- 主搜索框支持用 `Shift` 配合方向键选择文字。粘贴或拖入文件时，若首个文件是图片，搜索框会显示其缩略图。感谢 @Yueby 的贡献。[PR #770](https://github.com/ZToolsCenter/ZTools/pull/770)

## 修复 (Fix)

- 修复账号数据同步可能一直停留在「正在同步」的问题，分页拉取中断后可从已保存的进度继续
- 修复多显示器下分离窗口总在主屏打开的问题，分离窗口现在会在鼠标所在的显示器打开
- 修复主窗口重新唤出时残留的悬停高亮，以及插件空搜索框首次无法拖动窗口的问题
- 修复插件分离和关闭窗口时的动画与焦点切换，避免搜索焦点被交还给错误的窗口
- 高级 API 授权弹窗显示在发起申请的插件窗口上方，申请时保持已打开的主窗口可见
- 移除原生菜单的刷新与强制刷新快捷键，避免在搜索页或内嵌插件中按 `⌘R` 或 `Ctrl+R` 时重载主界面
- 修复 macOS 主窗口唤出动画期间点击其他应用后未自动隐藏的问题，并保留从窗外拖入文件的行为
- 修复 Windows 主窗口唤出和收起时的过渡及焦点恢复，并恢复桌面上的「复制路径」和「在终端打开」指令
- 修复 Linux 上沙箱权限导致应用无法启动、系统终止时进程未正常退出的问题。感谢 @LightPolarisCN 的贡献。[PR #748](https://github.com/ZToolsCenter/ZTools/pull/748)
- 改善 Linux 应用扫描和启动。安装或卸载应用后会刷新搜索列表，支持识别 Flatpak 等通过符号链接导出的桌面入口，并改善终端应用的启动兼容性。感谢 @lzjtugjc 和 @LightPolarisCN 的贡献。[PR #682](https://github.com/ZToolsCenter/ZTools/pull/682) · [PR #748](https://github.com/ZToolsCenter/ZTools/pull/748)
- 修复 Linux 分离窗口缺少窗口按钮、最大化尺寸和标题栏配色异常的问题。当前平台尚无更新包时，更新检查会显示暂无更新。感谢 @LightPolarisCN 的贡献。[PR #748](https://github.com/ZToolsCenter/ZTools/pull/748)
- 修复开发模式下 `zbrowser` 客户端加载失败的问题。[Issue #698](https://github.com/ZToolsCenter/ZTools/issues/698)
- 统一系统截图和插件截图的窗口隐藏行为，截图结束后主窗口保持隐藏。macOS 和 Windows 在主窗口隐藏后获取新画面，避免把主窗口或阴影截进去。macOS 普通收起主窗口时保留动画
- 修复 Windows 在副屏截图时取色不准确的问题。[Issue #729](https://github.com/ZToolsCenter/ZTools/issues/729)
- 修复 macOS 将插件移到分离窗口时应用可能崩溃的问题。[Issue #757](https://github.com/ZToolsCenter/ZTools/issues/757)
- 修复 macOS 通过全局快捷键触发自动复制取词失败的问题，并修复插件调用屏幕点坐标转换接口时无响应的问题
- 修复 Linux 无法用全局鼠标点击或长按唤出超级面板的问题，并修正缩放显示器上的弹出位置。感谢 @LightPolarisCN 的贡献。[PR #756](https://github.com/ZToolsCenter/ZTools/pull/756)
- 修复 Linux 超级面板圆角外露白边的问题。感谢 @LightPolarisCN 的贡献。[PR #758](https://github.com/ZToolsCenter/ZTools/pull/758)
- 修复粘贴文本后 `over` 指令重复显示的问题，保留推荐指令的置顶顺序
- 将 FFmpeg 下载源切换至 npmmirror，改善下载可用性
- 修复从插件跳转到「添加全局快捷键」时未自动选中目标指令的问题
- 修复部分 Windows 10 环境下 FFmpeg 解包失败的问题
- 修复从超级面板启动截图时，截图中可能残留面板画面的问题。感谢 @Particaly 的贡献。[PR #766](https://github.com/ZToolsCenter/ZTools/pull/766)
- 修复 Linux 桌面空白时毛玻璃消失、背景出现窗口残影，以及高 DPI 屏幕上背景放大、错位和边缘发虚的问题。拖动主窗口或超级面板时，背景随窗口移动，跨屏后会重新获取目标屏幕的桌面画面。感谢 @LightPolarisCN 的贡献。[PR #760](https://github.com/ZToolsCenter/ZTools/pull/760)
- 修复「前往文件夹」无法识别带前导空格的路径，以及主搜索框在行首粘贴时插入位置错误的问题。感谢 @Yueby 对行首粘贴修复的贡献。[PR #770](https://github.com/ZToolsCenter/ZTools/pull/770)
- 修复快速点击后右键菜单延迟弹出、点击菜单外部未关闭菜单，以及 macOS 上菜单获得焦点时原窗口毛玻璃效果消失的问题。感谢 @Yueby 对右键菜单修复的贡献。[PR #770](https://github.com/ZToolsCenter/ZTools/pull/770)
- 修复在不同缩放比例的显示器之间拖动窗口时，主窗口、悬浮球和弹出菜单位置偏移、插件内容被裁切的问题。感谢 @Yueby 的贡献。[PR #772](https://github.com/ZToolsCenter/ZTools/pull/772)
- 修复重新进入设置页时偶尔出现空白的问题，恢复插件详情和更新日志中 Markdown 列表的缩进。感谢 @Yueby 的贡献。[PR #772](https://github.com/ZToolsCenter/ZTools/pull/772)
- 修复同步写入失败后可能跳过部分变更的问题，重连后会从上次成功保存的位置继续。感谢 @Yueby 的贡献。[PR #770](https://github.com/ZToolsCenter/ZTools/pull/770)
- 修复使用 ZIP 包更新插件时，解压或登记失败可能导致原版本丢失的问题。感谢 @Yueby 的贡献。[PR #770](https://github.com/ZToolsCenter/ZTools/pull/770)

## 优化 (Optimize)

- 移除安装包中与应用代码重复打包的依赖，并保留静态第三方许可证声明 `THIRD-PARTY-NOTICES.txt`
- 插件市场根据当前平台批量加载标签和插件，按服务端顺序展示，并完善分类入口与空列表提示
- 个人中心与插件市场统一加载骨架屏并遵循系统减少动态效果设置，同时优化弹窗布局和定时任务列表的悬停反馈
- 主搜索框支持按 `⌘`（macOS）或 `Ctrl`（Windows）配合左右方向键逐字符移动光标，单按方向键仍可导航搜索结果
- 统一主搜索、设置页、插件市场和超级面板的控件、图标与明暗主题样式。悬浮球显示账号头像或应用图标，外环跟随主题色变化。感谢 @Yueby 的贡献。[PR #770](https://github.com/ZToolsCenter/ZTools/pull/770)
- 搜索结果按功能合并重复指令，各项的别名和禁用状态仍可单独设置。「所有指令」支持按组展开和收起相关指令
- 优先加载首页指令和可见图标，后台刷新应用列表，并修复展开「最近使用」后末行图标缺失的问题。感谢 @Yueby 的贡献。[PR #770](https://github.com/ZToolsCenter/ZTools/pull/770)
- 「我的插件」先显示本机已有的安装记录，再从插件市场补全信息。感谢 @Yueby 的贡献。[PR #772](https://github.com/ZToolsCenter/ZTools/pull/772)
- 加快超级面板唤出速度，等待选中文本的匹配结果时即可操作固定指令。连续唤出时保留当前操作和前台应用焦点。感谢 @Yueby 的贡献。[PR #772](https://github.com/ZToolsCenter/ZTools/pull/772)
- 优化同步冲突的并排对比和差异高亮，改善长列表的滚动体验。JSON 预览支持展开、折叠和复制原文。感谢 @Yueby 的贡献。[PR #770](https://github.com/ZToolsCenter/ZTools/pull/770)

## 其他 (Chore)

- 升级打包工具以修复本地构建 Linux RPM 时的兼容性问题，并同步设置插件的类型检查工具与锁文件。感谢 @lzjtugjc 和 @LightPolarisCN 的贡献。[PR #682](https://github.com/ZToolsCenter/ZTools/pull/682) · [PR #748](https://github.com/ZToolsCenter/ZTools/pull/748)
- 补充分离插件终止后 macOS 系统退出的回归测试。感谢 @williamHappy 的贡献。[PR #750](https://github.com/ZToolsCenter/ZTools/pull/750)
- 中英文 README 新增对 LINUX DO 社区的致谢，页脚署名更新为 ZToolsCenter
- 补充截图、LINUX DO 登录、插件生命周期、修饰键转发、Linux 毛玻璃背景与 FFmpeg 下载相关的自动化测试。感谢 @Particaly 和 @LightPolarisCN 对修饰键转发和 Linux 毛玻璃测试的贡献。[PR #754](https://github.com/ZToolsCenter/ZTools/pull/754) · [PR #758](https://github.com/ZToolsCenter/ZTools/pull/758)
- 补充 Windows 系统设置搜索、跨屏缩放、超级面板管理与截图、剪贴板分类分页及回收站操作的自动化测试。感谢 @Particaly 和 @Yueby 对超级面板、回收站和跨屏缩放测试的贡献。[PR #766](https://github.com/ZToolsCenter/ZTools/pull/766) · [PR #770](https://github.com/ZToolsCenter/ZTools/pull/770) · [PR #772](https://github.com/ZToolsCenter/ZTools/pull/772)
