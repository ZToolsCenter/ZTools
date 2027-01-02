# 5.0.0-beta.2

## 新功能 (Feat)

- 新增 Linux 测试版，提供 x64 和 ARM64 的 `.deb` 安装包及 `.tar.gz` 便携包。发布页的「下载地址」可按架构直接下载
- Linux 支持在 Wayland 会话下通过 XWayland 运行，可从托盘安装 GNOME 系统唤出快捷键，并在通用设置中开启开机自启（PR [#682](https://github.com/ZToolsCenter/ZTools/pull/682)、[#746](https://github.com/ZToolsCenter/ZTools/pull/746)、[#748](https://github.com/ZToolsCenter/ZTools/pull/748)，感谢 [@lzjtugjc](https://github.com/lzjtugjc)、[@lzx8589561](https://github.com/lzx8589561) 和 [@LightPolarisCN](https://github.com/LightPolarisCN) 的贡献 🎉）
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
- 插件顶部输入框支持向插件转发 Shift、Ctrl、Alt 和 Meta 的按下及松开事件，适用于主窗口和分离窗口（PR [#754](https://github.com/ZToolsCenter/ZTools/pull/754)，感谢 [@Particaly](https://github.com/Particaly) 的贡献 🎉）
- Linux 主窗口与超级面板支持按明暗主题调整背景色和不透明度。X11 下可显示随窗口拖动更新的毛玻璃背景，Wayland 会话显示半透明背景（PR [#758](https://github.com/ZToolsCenter/ZTools/pull/758)，感谢 [@LightPolarisCN](https://github.com/LightPolarisCN) 的贡献 🎉）
- Linux 托盘新增「打开超级面板」，也可将 `--super-panel` 启动参数绑定到系统快捷键，在光标处唤出面板（PR [#756](https://github.com/ZToolsCenter/ZTools/pull/756)，感谢 [@LightPolarisCN](https://github.com/LightPolarisCN) 的贡献 🎉）
- Windows 支持按本机系统设置的名称和关键词搜索，选中结果即可打开对应设置页
- 「快捷键与别名」新增「超级面板」标签页，支持添加、删除和拖拽排序固定指令。可将指令合并为文件夹，移出其中的指令，或重命名、解散文件夹（PR [#766](https://github.com/ZToolsCenter/ZTools/pull/766)，感谢 [@Particaly](https://github.com/Particaly) 的贡献 🎉）
- Linux 外观设置新增「毛玻璃模糊」开关，默认开启。模糊强度可在 8–32 px 之间调整，支持在明亮和暗黑模式下预览（PR [#760](https://github.com/ZToolsCenter/ZTools/pull/760)，感谢 [@LightPolarisCN](https://github.com/LightPolarisCN) 的贡献 🎉）
- 系统指令支持在 Windows 和 Linux 上「清空回收站」，在 macOS 上「清倒废纸篓」。执行前会检查回收站状态并在有内容时请求确认（PR [#770](https://github.com/ZToolsCenter/ZTools/pull/770)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 剪贴板历史按设置的保存天数清理，取消了 1,000 条记录的上限和图片总容量限制
- `ztools.clipboard.getHistory` 支持按文本、图片或文件筛选后分页读取，可选择只返回摘要。插件可通过 `ztools.clipboard.getImageThumbnail` 获取图片缩略图（PR [#770](https://github.com/ZToolsCenter/ZTools/pull/770)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 主搜索框支持用 `Shift` 配合方向键选择文字。粘贴或拖入文件时，若首个文件是图片，搜索框会显示其缩略图（PR [#770](https://github.com/ZToolsCenter/ZTools/pull/770)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 主搜索列表模式新增「列表数字快捷启动」。开启后，按住选定的修饰键即可查看当前可见结果的编号，按 `1`–`9` 直接启动。滚动列表时编号随之更新，并避让已注册的快捷键（PR [#779](https://github.com/ZToolsCenter/ZTools/pull/779)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 「通用设置」支持分别隐藏主搜索框的提示文字和右侧 Logo。聚合模式可开启「网格同行左右循环」，用左右方向键在同一行的首尾之间切换（PR [#779](https://github.com/ZToolsCenter/ZTools/pull/779)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- Windows 上选中支持「以管理员身份运行」的本地搜索结果后，可按 `Shift + Enter` 以管理员身份启动（PR [#779](https://github.com/ZToolsCenter/ZTools/pull/779)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 右键点击搜索结果，选择「自定义外观」即可更换指令的显示名称和图标。主搜索和超级面板同步显示新外观，仍可用原名搜索，也可随时恢复默认（PR [#780](https://github.com/ZToolsCenter/ZTools/pull/780)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 插件市场详情新增「市场可用平台」，可查看哪些平台有可下载的版本。已安装插件列表和详情也会显示插件声明的支持平台（PR [#780](https://github.com/ZToolsCenter/ZTools/pull/780)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- Windows ZIP 版支持便携数据目录。启动前在 `ZTools.exe` 旁创建 `.ztools` 文件夹，即可将设置、插件和插件数据保存在程序目录中。首次使用空目录时不会自动迁移原有数据（PR [#780](https://github.com/ZToolsCenter/ZTools/pull/780)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）

## 修复 (Fix)

- 修复账号数据同步可能一直停留在「正在同步」的问题，分页拉取中断后可从已保存的进度继续
- 修复多显示器下分离窗口总在主屏打开的问题，分离窗口现在会在鼠标所在的显示器打开
- 修复主窗口重新唤出时残留的悬停高亮，以及插件空搜索框首次无法拖动窗口的问题
- 修复插件分离和关闭窗口时的动画与焦点切换，避免搜索焦点被交还给错误的窗口
- 高级 API 授权弹窗显示在发起申请的插件窗口上方，申请时保持已打开的主窗口可见
- 移除原生菜单的刷新与强制刷新快捷键，避免在搜索页或内嵌插件中按 `⌘R` 或 `Ctrl+R` 时重载主界面
- 修复 macOS 主窗口唤出动画期间点击其他应用后未自动隐藏的问题，并保留从窗外拖入文件的行为
- 修复 Windows 主窗口唤出和收起时的过渡及焦点恢复，并恢复桌面上的「复制路径」和「在终端打开」指令
- 修复 Linux 上沙箱权限导致应用无法启动、系统终止时进程未正常退出的问题（PR [#748](https://github.com/ZToolsCenter/ZTools/pull/748)，感谢 [@LightPolarisCN](https://github.com/LightPolarisCN) 的贡献 🎉）
- 改善 Linux 应用扫描和启动。安装或卸载应用后会刷新搜索列表，支持识别 Flatpak 等通过符号链接导出的桌面入口，并改善终端应用的启动兼容性（PR [#682](https://github.com/ZToolsCenter/ZTools/pull/682)、[#748](https://github.com/ZToolsCenter/ZTools/pull/748)，感谢 [@lzjtugjc](https://github.com/lzjtugjc) 和 [@LightPolarisCN](https://github.com/LightPolarisCN) 的贡献 🎉）
- 修复 Linux 分离窗口缺少窗口按钮、最大化尺寸和标题栏配色异常的问题。当前平台尚无更新包时，更新检查会显示暂无更新（PR [#748](https://github.com/ZToolsCenter/ZTools/pull/748)，感谢 [@LightPolarisCN](https://github.com/LightPolarisCN) 的贡献 🎉）
- 修复开发模式下 `zbrowser` 客户端加载失败的问题（Issue [#698](https://github.com/ZToolsCenter/ZTools/issues/698)）
- 统一系统截图和插件截图的窗口隐藏行为，截图结束后主窗口保持隐藏。macOS 和 Windows 在主窗口隐藏后获取新画面，避免把主窗口或阴影截进去。macOS 普通收起主窗口时保留动画
- 修复 Windows 在副屏截图时取色不准确的问题（Issue [#729](https://github.com/ZToolsCenter/ZTools/issues/729)）
- 修复 macOS 将插件移到分离窗口时应用可能崩溃的问题（Issue [#757](https://github.com/ZToolsCenter/ZTools/issues/757)）
- 修复 macOS 通过全局快捷键触发自动复制取词失败的问题，并修复插件调用屏幕点坐标转换接口时无响应的问题
- 修复 Linux 无法用全局鼠标点击或长按唤出超级面板的问题，并修正缩放显示器上的弹出位置（PR [#756](https://github.com/ZToolsCenter/ZTools/pull/756)，感谢 [@LightPolarisCN](https://github.com/LightPolarisCN) 的贡献 🎉）
- 修复 Linux 超级面板圆角外露白边的问题（PR [#758](https://github.com/ZToolsCenter/ZTools/pull/758)，感谢 [@LightPolarisCN](https://github.com/LightPolarisCN) 的贡献 🎉）
- 修复粘贴文本后 `over` 指令重复显示的问题，保留推荐指令的置顶顺序
- 将 FFmpeg 下载源切换至 npmmirror，改善下载可用性
- 修复从插件跳转到「添加全局快捷键」时未自动选中目标指令的问题
- 修复部分 Windows 10 环境下 FFmpeg 解包失败的问题
- 修复从超级面板启动截图时，截图中可能残留面板画面的问题（PR [#766](https://github.com/ZToolsCenter/ZTools/pull/766)，感谢 [@Particaly](https://github.com/Particaly) 的贡献 🎉）
- 修复 Linux 桌面空白时毛玻璃消失、背景出现窗口残影，以及高 DPI 屏幕上背景放大、错位和边缘发虚的问题。拖动主窗口或超级面板时，背景随窗口移动，跨屏后会重新获取目标屏幕的桌面画面（PR [#760](https://github.com/ZToolsCenter/ZTools/pull/760)，感谢 [@LightPolarisCN](https://github.com/LightPolarisCN) 的贡献 🎉）
- 修复「前往文件夹」无法识别带前导空格的路径的问题
- 修复主搜索框在行首粘贴时插入位置错误的问题（PR [#770](https://github.com/ZToolsCenter/ZTools/pull/770)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复快速点击后右键菜单延迟弹出、点击菜单外部未关闭菜单，以及 macOS 上菜单获得焦点时原窗口毛玻璃效果消失的问题（PR [#770](https://github.com/ZToolsCenter/ZTools/pull/770)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复在不同缩放比例的显示器之间拖动窗口时，主窗口、悬浮球和弹出菜单位置偏移、插件内容被裁切的问题（PR [#772](https://github.com/ZToolsCenter/ZTools/pull/772)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复重新进入设置页时偶尔出现空白的问题，恢复插件详情和更新日志中 Markdown 列表的缩进（PR [#772](https://github.com/ZToolsCenter/ZTools/pull/772)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复同步写入失败后可能跳过部分变更的问题，重连后会从上次成功保存的位置继续（PR [#770](https://github.com/ZToolsCenter/ZTools/pull/770)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复使用 ZIP 包更新插件时，解压或登记失败可能导致原版本丢失的问题（PR [#770](https://github.com/ZToolsCenter/ZTools/pull/770)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复主窗口拖动中断后插件无法展开、通用设置卡在「正在加载设置」以及代理配置异常导致插件迟迟无法打开的问题（PR [#774](https://github.com/ZToolsCenter/ZTools/pull/774)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- Linux 上新增或修改全局快捷键和应用快捷键时，会将旧版配置中的 `Option` 识别为 `Alt`，避免重复绑定（PR [#779](https://github.com/ZToolsCenter/ZTools/pull/779)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复 Windows 连续分离插件时出现白屏、从菜单分离后主窗口未收起的问题。分离失败时会恢复原窗口中的插件内容
- 修复同一插件多开时快捷键和搜索词影响其他窗口的问题。分离窗口标题栏加载或重载后会恢复本窗口的最新搜索状态
- 修复同一插件指令在文本变化、重复按下全局快捷键或重新唤醒分离窗口时未触发 `onPluginEnter` 的问题。前台重复选择完全相同的搜索结果时仍保留已输入的搜索词（PR [#785](https://github.com/ZToolsCenter/ZTools/pull/785)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复插件调用 `outPlugin` 时重复收到退出通知、后台插件退出时误关前台插件的问题。子窗口可退出所属插件实例，从主窗口终止插件也不会误关同一插件的分离窗口（PR [#785](https://github.com/ZToolsCenter/ZTools/pull/785)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复卸载插件并删除数据后仍残留登录状态、本地存储和缓存的问题。选择保留数据时会保留插件配置，重装后新写入的数据也不会在下次启动时被误删（PR [#783](https://github.com/ZToolsCenter/ZTools/pull/783)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复 Windows 卸载插件时文件仍被占用却提示成功的问题。安装或升级插件时，若登记失败会回滚已写入的文件（PR [#783](https://github.com/ZToolsCenter/ZTools/pull/783)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复插件从分离窗口或子窗口调用 `ztools.screenCapture()` 时把调用窗口截入画面的问题。Windows 上先隐藏主窗口再立即截图时，会等待隐藏动画结束后再取新画面（PR [#786](https://github.com/ZToolsCenter/ZTools/pull/786)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复 Windows 上 QQ、微信等同时复制位图和临时图片文件时，截图被记为文件的问题。仅复制图片文件时仍按文件记录（PR [#788](https://github.com/ZToolsCenter/ZTools/pull/788)，感谢 [@Micah123321](https://github.com/Micah123321) 的贡献 🎉）
- 修复剪贴板保存天数异常或写回失败时可能误删历史、单条记录损坏导致整页为空的问题（PR [#788](https://github.com/ZToolsCenter/ZTools/pull/788)，感谢 [@Micah123321](https://github.com/Micah123321) 的贡献 🎉）
- 修复清空剪贴板历史后，清空前复制的内容可能重新出现的问题
- 修复 Windows 搜索不到腾讯文档、石墨文档和金山文档的问题（PR [#789](https://github.com/ZToolsCenter/ZTools/pull/789)，感谢 [@jay23606](https://github.com/jay23606) 的贡献 🎉）
- 修复 Windows 使用软件渲染时，透明插件窗口从完全透明恢复后画面不再刷新的问题（PR [#781](https://github.com/ZToolsCenter/ZTools/pull/781)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复悬浮球被主窗口遮挡的问题，调整窗口层级时不会抢走当前输入焦点（PR [#784](https://github.com/ZToolsCenter/ZTools/pull/784)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复 Windows 10 直角窗口边角露出底色、Linux 主窗口圆角丢失的问题（PR [#776](https://github.com/ZToolsCenter/ZTools/pull/776)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 修复重新唤出主窗口后悬浮提示残留，以及触控设备上鼠标悬停失效、点按后高亮不消失的问题

## 优化 (Optimize)

- 移除安装包中与应用代码重复打包的依赖，并保留静态第三方许可证声明 `THIRD-PARTY-NOTICES.txt`
- 插件市场根据当前平台批量加载标签和插件，按服务端顺序展示，并完善分类入口与空列表提示
- 个人中心与插件市场统一加载骨架屏并遵循系统减少动态效果设置，同时优化弹窗布局和定时任务列表的悬停反馈
- 主搜索框支持按 `⌘`（macOS）或 `Ctrl`（Windows）配合左右方向键逐字符移动光标，单按方向键仍可导航搜索结果
- 统一主搜索、设置页、插件市场和超级面板的控件、图标与明暗主题样式。悬浮球显示账号头像或应用图标，外环跟随主题色变化（PR [#770](https://github.com/ZToolsCenter/ZTools/pull/770)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 搜索结果按功能合并重复指令，各项的别名和禁用状态仍可单独设置。「所有指令」支持按组展开和收起相关指令
- 优先加载首页指令和可见图标，后台刷新应用列表，并修复展开「最近使用」后末行图标缺失的问题（PR [#770](https://github.com/ZToolsCenter/ZTools/pull/770)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 「我的插件」先显示本机已有的安装记录，再从插件市场补全信息（PR [#772](https://github.com/ZToolsCenter/ZTools/pull/772)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 加快超级面板唤出速度，等待选中文本的匹配结果时即可操作固定指令。连续唤出时保留当前操作和前台应用焦点（PR [#772](https://github.com/ZToolsCenter/ZTools/pull/772)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 优化同步冲突的并排对比和差异高亮，改善长列表的滚动体验。JSON 预览支持展开、折叠和复制原文（PR [#770](https://github.com/ZToolsCenter/ZTools/pull/770)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 剪贴板历史将重复复制的内容移到最前，重启或切换账号后也能识别连续重复的内容。文件和同路径文本分别保留，图片超出大小限制时会保留之前已保存的原图（PR [#788](https://github.com/ZToolsCenter/ZTools/pull/788)，感谢 [@Micah123321](https://github.com/Micah123321) 的贡献 🎉）
- 改善使用高回报率鼠标拖动 Windows 11 亚克力主窗口时的卡顿。修复快速松手时窗口未跟上指针、跨屏时未及时适配目标屏幕缩放比例的问题（PR [#788](https://github.com/ZToolsCenter/ZTools/pull/788)，感谢 [@Micah123321](https://github.com/Micah123321) 的贡献 🎉）
- 设置表单、二次确认和应用提示改用独立弹窗。下拉菜单会跟随弹窗移动，关闭多层弹窗时焦点逐层返回。Linux 登录保留页内弹窗，避免中断第三方授权（PR [#780](https://github.com/ZToolsCenter/ZTools/pull/780)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 加快通用设置加载速度。分离窗口中的插件首次加载失败时会自动重试一次，仍未成功时在标题栏显示错误提示（PR [#774](https://github.com/ZToolsCenter/ZTools/pull/774)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 统一主界面与设置页的字体、字号和字距。本地应用图标临时加载失败后会自动重试（PR [#776](https://github.com/ZToolsCenter/ZTools/pull/776)、[#780](https://github.com/ZToolsCenter/ZTools/pull/780)，感谢 [@Yueby](https://github.com/Yueby) 的贡献 🎉）

## 其他 (Chore)

- 升级打包工具以修复本地构建 Linux RPM 时的兼容性问题，并同步设置插件的类型检查工具与锁文件（PR [#682](https://github.com/ZToolsCenter/ZTools/pull/682)、[#748](https://github.com/ZToolsCenter/ZTools/pull/748)，感谢 [@lzjtugjc](https://github.com/lzjtugjc) 和 [@LightPolarisCN](https://github.com/LightPolarisCN) 的贡献 🎉）
- 补充分离插件终止后 macOS 系统退出的回归测试（PR [#750](https://github.com/ZToolsCenter/ZTools/pull/750)，感谢 [@williamHappy](https://github.com/williamHappy) 的贡献 🎉）
- 中英文 README 新增对 LINUX DO 社区的致谢，页脚署名更新为 ZToolsCenter
- 补充截图、LINUX DO 登录、插件生命周期、FFmpeg 下载和 Windows 系统设置搜索相关的自动化测试
- 补充修饰键转发和 Linux 毛玻璃背景的自动化测试（PR [#754](https://github.com/ZToolsCenter/ZTools/pull/754)、[#758](https://github.com/ZToolsCenter/ZTools/pull/758)，感谢 [@Particaly](https://github.com/Particaly) 和 [@LightPolarisCN](https://github.com/LightPolarisCN) 的贡献 🎉）
- 补充跨屏缩放、超级面板管理与截图、剪贴板分类分页及回收站操作的自动化测试（PR [#766](https://github.com/ZToolsCenter/ZTools/pull/766)、[#770](https://github.com/ZToolsCenter/ZTools/pull/770)、[#772](https://github.com/ZToolsCenter/ZTools/pull/772)，感谢 [@Particaly](https://github.com/Particaly) 和 [@Yueby](https://github.com/Yueby) 的贡献 🎉）
- 更新中英文 README 的演示动图和界面截图，中文 README 补充 Windows ZIP 版便携数据目录的使用说明
- 补充搜索快捷键、指令外观、独立弹窗、插件多开与卸载、截图窗口隐藏、剪贴板去重和窗口拖动的回归测试
