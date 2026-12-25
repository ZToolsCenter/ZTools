# ZTools 前端设计规范（Frontend Design System）

> 本文档是 ZTools 主程序（Renderer）、内置设置插件（`internal-plugins/setting`）及所有独立子窗口（更新窗口、分离标题栏、超级面板、启动引导弹窗等）的统一前端视觉与工程规范。

---

## 1. 技术栈与样式边界

- **CSS 引擎**：双端统一 **Tailwind CSS v4**（显式导入 `tailwindcss/theme.css` 与 `tailwindcss/utilities.css`，**不引入 Preflight**）。
- **交互原语**：统一使用 **Reka UI** 封装在 [src/ui/index.ts](../src/ui/index.ts) 中的 `@ui` 组件（`ZButton`、`ZInput`、`ZTextarea`、`ZSwitch`、`ZSelect`、`ZSlider`、`ZDialog`、`ZConfirmDialog`、`ZDropdown`、`ZTooltip`、`ZTabs`、`ZCard`、`ZSettingGroup`、`ZSettingRow`、`ZBadge`、`ZKbd`、`ZEmpty`）。
- **图标体系**：统一使用 [ZIcon.vue](../src/ui/components/ZIcon.vue)（基于 **Lucide** 细线条图标 + ZTools 专属品牌 SVG），禁止新增内联通用 `<svg>` 或旧 `i-z-*` 图标类名。
- **严禁事项**：
  - 禁止在任何 `.html` 入口或全局 CSS 中编写**未分层（unlayered）**的 `* { margin: 0; padding: 0; }`，否则会直接覆盖 Tailwind v4 `@layer utilities` 的全部 `p-*` / `m-*` 工具类。所有基础重置必须位于 `@layer base`。
  - 禁止引入 UnoCSS、Less 或第三方重样式组件库。
  - 禁止在组件样式中写死 `#3b82f6`、`#1e1e1e`、`#333`、`Arial` 等脱离设计令牌的硬编码色值与字体（状态语义色除外，且应优先使用 `--z-success` / `--z-warning` / `--z-danger` 或对应语义色阶）。

---

## 2. 材质与 4 层表面体系（Native Glass First）

ZTools 的核心视觉基因是**跨平台原生毛玻璃透传**（Windows 11 Acrylic / Mica 预留、macOS Vibrancy、Linux 透明模糊）与 Windows 10 / 实色模式无损降级。唯一令牌真相源位于 [tokens.css](../src/ui/styles/tokens.css)。

所有窗口启动必须接入 [useWindowBootstrap.ts](../src/ui/composables/useWindowBootstrap.ts)，同步 `html.os-*`、`data-material`、用户主题色（`--primary-color` / `--z-accent`）与亚克力叠色透明度。

| 层级 | 令牌 / Tailwind 类 | 用途与规则 |
|---|---|---|
| **L0 窗口画布** | `--z-canvas` / `bg-canvas` | 亚克力 / Mica / macOS Vibrancy / Linux 透明下保持 `transparent` 透出原生材质；关闭特效（`data-material="none"`）时回退实色底（亮 `#f3f4f6` / 暗 `#242528`）。禁止用不透明纯白/纯黑覆盖原生材质画布。 |
| **L1 分组卡片与承载面板** | `--z-surface` / `bg-surface` | 设置页分组卡片（`ZSettingGroup`）、更新日志卡片、独立面板承载层。统一 `rounded-[10px]` + `1px` 细描边（`--z-divider` / `--z-control-border`）+ 暗色微高光，行间用 `1px` 细分割线。 |
| **L2 交互控件** | `--z-control` / `bg-control` | 按钮、输入框、选择器、滑块、开关、胶囊标签。统一 **`1px` 细描边 + 微受光立体感**（亮色轻底阴影、暗色顶部 `inset 0 1px 0` 高光），hover 走中性提亮/微暗，**告别旧版 `2px` 粗边框与 hover 整块染主题色**。 |
| **L3 浮层与弹窗** | `--z-popover` / `--z-dialog-bg` | 下拉菜单、Select 弹层、Tooltip、Dialog 面板。Electron 环境下拉与右键菜单优先走独立原生玻璃弹窗（继承宿主 Acrylic / Vibrancy）；页内弹窗与回退浮层使用高不透明度叠色底（`~97%`，跟随 `--window-background-*`）+ 细描边与 `--z-shadow-popover` / `--z-shadow-dialog`，不施加整块重度 `backdrop-filter`；关闭特效时自动降级为 100% 高对比实色浮层。 |

### 2.1 四档材质自动换挡矩阵（全收口于 `tokens.css`）

| 材质模式 | 亮色 L1 卡片 / L2 控件 | 暗色 L1 卡片 / L2 控件 | 设计要点 |
|---|---|---|---|
| **Windows Acrylic / Linux 透明模糊** | L1 `rgba(255,255,255,0.42)` · L2 `rgba(255,255,255,0.62)` | L1 `rgba(255,255,255,0.045)` · L2 `rgba(255,255,255,0.065)` | 穿透动态窗口背景，需足够清晰的前景隔离与 1px 细边 |
| **macOS Vibrancy（原生毛玻璃）** | L1 `rgba(255,255,255,0.36)` · L2 `rgba(255,255,255,0.58)` | L1 `rgba(255,255,255,0.055)` · L2 `rgba(255,255,255,0.075)` | 贴合 macOS 系统设置与 Raycast 柔和通透层次 |
| **Windows Mica（云母，已预留并配齐）** | L1 `rgba(255,255,255,0.65)` · L2 `rgba(255,255,255,0.78)` | L1 `rgba(255,255,255,0.05)` · L2 `rgba(255,255,255,0.06)` | 贴合 Win11 原生 Fluent 2 柔光质感 |
| **关闭特效 / 实色模式 (`data-material="none"`)** | L1 `#ffffff` · L2 `#ffffff` + `rgba(0,0,0,0.12)` 边与轻阴影 | L1 `rgba(255,255,255,0.045)` · L2 `rgba(255,255,255,0.07)` + 清晰 1px 边 | 关闭特效后依然层次分明，绝不灰蒙扁平 |

---

## 3. 色彩与主题色使用边界

- **主题色（`--z-accent` / `--primary-color`）**：支持 6 套预设（绿/蓝/紫/橙/红/粉）与自定义色。**仅用于**：实心主按钮（`ZButton variant="solid"`）、开关打开态（`ZSwitch`）、激活态菜单项、焦点环（`focus-visible`）与进度条。
- **高对比前景色（`--z-accent-fg`）**：自定义主题色通过 `resolveContrastForeground()` 按 WCAG 相对亮度自动计算深/浅前景色（如纯白自定义主题自动切换 `#111827`），彻底杜绝浅色/纯白主题下的白底白字或开关圆点隐形。
- **分组标题去染色**：设置页分组小标题使用克制的 `12px font-semibold text-fg-secondary`（位于 L1 分组卡片上方），不再用主题色整行染色。
- **中性交互态**：普通按钮、输入框、下拉框、关闭/最小化窗口控制按钮、列表项 hover 统一使用克制的半透明中性叠层。

---

## 4. 设置页面（Setting Plugin）统一布局范式

- **双栏框架**：左侧固定 `200px` 侧栏 + 柔和渐变竖线分割 + 右侧可滚动内容区（最大内容阅读宽度适度收敛，留出呼吸感）。
- **左侧导航栏（`LeftMenu`）**：保留 200px 宽度、底部账号与消息中心停靠区及轻波纹反馈；收紧行高（`py-[7px] px-2.5`、`13px`、`rounded-[7px]`）并将 15 个入口按功能轻分组为 3 区（**常用** / **扩展与 AI** / **系统与数据**），用克制的 `11px` 分组眉标隔开，减少滚动查找成本。
- **设置正文**：所有设置模块统一采用 **L1 半透明毛玻璃分组卡片（`ZSettingGroup` + `ZSettingRow`）**，卡片圆角 `10px`、内行 `px-4 py-3`、行间 `1px` 细线分割；右侧控件统一 `32px` 高与 `6px` 圆角对齐。
- **统一控件尺寸**：按钮/输入框/下拉框标准高 `32px`（小号 `28px`），开关 `38×21px`（小号 `32×18px`），滑块细腻轨道 `4px` + 精致滑块圆钮。
- **语义状态色**：
  - 更新 / 成功：`emerald` / `--z-success`（如搜索框新版本胶囊、已安装标识）
  - 警告：`amber` / `--z-warning`
  - 危险 / 卸载 / 报错：`red` / `--z-danger`
- **双色模式**：所有自定义半透明色必须同时校验 `prefers-color-scheme: light` 与 `dark:`，确保文字对比度清晰、深色不发灰发闷、浅色不刺眼。

---

## 4. 排版、圆角与间距标尺

- **字体族**：统一内置三端一致可变字体栈——西文/数字走 **`Inter Variable`**（开启 `cv02/cv03/cv04/cv11` 提升小字号与数字辨识度）、中文走 **`MiSans VF`**（免费商用 Unicode-range WOFF2 子集）、等宽代码/快捷键/版本号走 **`JetBrains Mono Variable`**，统一由 `--z-font-sans` 与 `--z-font-mono` 提供，禁止写死 `Arial` 或平台专属字体。
- **字号层级**：
  - 主搜索框输入：`25px`（紧凑模式 `20px`），保持原版打磨比例
  - 窗口/弹窗主标题：`16px`–`18px`（`font-semibold`，`tracking-[-0.01em]`）
  - 分组标题 / 副标题：`13px`–`14px`（`font-medium`）
  - 正文 / 设置项标签：`13px`–`14px`（`leading-[1.5]`–`1.6`）
  - 辅助说明 / 版本号 / 徽章：`12px`（`text-fg-secondary`）
  - 键帽 / 微型徽标：`11px`–`11.5px`
- **圆角规范**：
  - `4px`（`rounded-xs`）：键帽、行内代码、微型标签
  - `6px`（`rounded-sm`）：按钮、输入框、下拉触发器、窗口控制按钮
  - `8px`（`rounded-md`）：窗口外框、卡片、列表项、图标容器
  - `12px`（`rounded-lg`）：弹窗容器、品牌 Logo 容器、大卡片
  - `rounded-full`：状态胶囊（如搜索框更新提示）、开关轨道、圆形徽章
- **同心圆角原则**：嵌套元素遵循 `内圆角 = 外圆角 - 内边距`（例如 `32px` 高胶囊内嵌 `18px` 圆形图标，左侧留白 `7px` 实现几何同心）。
- **间距基准**：基于 `4px` 网格（`4 / 6 / 8 / 12 / 16 / 20 / 24px`）。独立弹窗页眉/正文/页脚水平内边距统一为 `20px`（`px-5`），避免元素贴边。

---

## 5. 窗口与独立弹窗规范（更新窗 / 引导窗 / 模态窗）

- **无边框独立子窗**（如 `UpdateWindow`、`LegacyImport`、`AccessibilityPermission`）：
  - 外壳：`h-screen w-screen flex flex-col overflow-hidden bg-canvas text-fg` + `1px` 细腻内外边框高光，透出宿主原生 Acrylic / Vibrancy。
  - **顶栏 Header**：可拖拽（`[-webkit-app-region:drag]`），所有交互按钮显式标记 `[-webkit-app-region:no-drag]`；左侧展示应用 Logo + 标题 + 版本/状态徽章，右侧提供统一的窗口控制按钮（最小化/关闭，`size-7` 或 `size-8` 圆角 `6px`，Lucide 细线条图标，克制 hover 态）。
  - **内容区 Content**：独立滚动区，滚动条样式自动与 [globalStyles.ts](../src/main/core/globalStyles.ts) 一致；Markdown 日志使用清晰层级、柔和代码块与主题色外链，严禁未消毒 HTML。
  - **底栏 Footer**：左辅右主——左侧放置次级选项（如下载渠道 `ZSelect` + 说明 `ZTooltip`）或状态提示，右侧固定 `次操作（取消/稍后）` + `主操作（下载并安装）` 按钮组（`gap-2.5`）。进度条独立置于底栏上方，采用圆角细轨 + `--z-accent` 主题色填充。
- **应用内模态弹窗**：统一通过 `BaseDialog` / `ZDialog`（Reka UI `Dialog`）构建，禁止新写手搓 `fixed inset-0` 遮罩层。

---

## 6. 动效与可访问性

- **交互过渡**：统一 `150ms`–`200ms` 缓出过渡（`ease-out` 或 `cubic-bezier(0.22, 1, 0.36, 1)`），克制不浮夸；所有自定义微动效必须响应 `@media (prefers-reduced-motion: reduce)`。
- **键盘与焦点**：所有可点击元素必须是语义化 `<button>` 或 Reka UI 交互原语，提供清晰 `focus-visible` 焦点环；弹窗支持 `Esc` 关闭/取消、`Enter` 确认（忙碌/输入法组合态除外）。
- **E2E 语义定位**：在 Playwright Electron 用例中通过 `getByRole` 和可访问名称定位 `ZSwitch` 的 `switch`、`ZCheckbox` 的 `checkbox` 和 `ZSelect` 触发器的 `combobox`，并与实际控件交互。
