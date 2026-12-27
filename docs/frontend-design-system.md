# ZTools 前端设计规范（Frontend Design System）

> 本文档是 ZTools 主程序（Renderer）、内置设置插件（`internal-plugins/setting`）、独立渲染子窗口（更新窗口、分离标题栏、超级面板、跨窗浮层、启动引导弹窗）以及主进程 HTML 弹窗 / 全局 Toast 的唯一前端视觉与工程真相源。

---

## 1. 技术栈、自定义变体与样式边界

- **CSS 引擎**：双端统一 **Tailwind CSS v4**（显式声明 `@layer theme, base, components, utilities;`，导入 `tailwindcss/theme.css` 与 `tailwindcss/utilities.css`，**不引入 Preflight**）。
- **双轨暗色变体（`@custom-variant dark`）**：定义于 [tokens.css](../src/ui/styles/tokens.css)，同时响应显式 `html.dark`（及子树）与未强制 `html.light` 时的 `@media (prefers-color-scheme: dark)`。JS 侧读取明暗状态必须使用 [useColorScheme.ts](../src/ui/composables/useColorScheme.ts)（共享引用计数 `MutationObserver` + `usePreferredDark`），严禁只查 `matchMedia` 忽略显式根节点主题类。
- **高权重焦点环变体（`@custom-variant focus-ring`）**：定义为 `(&&:focus-visible)`，以 `(0,3,0)` 特异性稳定覆盖 `(0,2,0)` 的 `data-[state=*]`、`aria-*` 与 `dark:` 组合选择器，无需滥用 `!important`。
- **交互原语（`@ui`）**：统一使用 **Reka UI** 封装在 [src/ui/index.ts](../src/ui/index.ts) 中的设计系统组件：
  - 表单与触发：`ZButton`、`ZBackButton`、`ZInput`、`ZNumberInput`、`ZTextarea`、`ZSelect`、`ZMultiSelect`、`ZColorPicker`、`ZDateTimePicker`、`ZTimePicker`、`ZSwitch`、`ZCheckbox`、`ZRadioGroup`、`ZToggleGroup`、`ZSlider`
  - 承载与结构：`ZPageShell`、`ZNavigationStack`、`ZNavItem`、`ZCard`、`ZSettingGroup`、`ZSettingRow`、`ZAccordion`、`ZCollapsible`、`ZTabs`、`ZSeparator`
  - 浮层与反馈：`ZDialog`、`ZConfirmDialog`、`ZDropdown`、`ZTooltip`、`ZTooltipProvider`、`ZToaster`、`ZAlert`、`ZEmpty`、`ZSpinner`、`ZSkeleton`、`ZProgress`、`ZProgressCircleButton`
  - 视觉与标识：`ZIcon`、`ZIconBox`、`ZAdaptiveIcon`、`ZBadge`、`ZKbd`、`ZJsonViewer`
- **Tooltip 嵌套约束**：使用 `ZTooltip` 包裹自带 `data-state` 状态属性的 Reka UI 交互组件（如 `ZSwitch`、`ZDropdown`、`ZRadioGroup` 色块项）或动态禁用按钮时，必须按需传入 `wrap-trigger`，避免 `TooltipTrigger as-child` 覆盖子元素状态或丢失禁用态悬停。
- **图标体系**：统一使用 [ZIcon.vue](../src/ui/components/ZIcon.vue)（基于 **Lucide** 细线条图标 + ZTools 专属品牌 SVG）；组件内部含 `<clipPath>` 等 SVG ID 引用（如 `linuxdo`）必须使用 Vue `useId()` 生成实例级唯一 ID，防止同页多图标 ID 冲突。禁止新增内联通用 `<svg>` 或旧 `i-z-*` 类名。
- **严禁事项**：
  - **严禁在 Vue SFC `<style scoped>` 中编写 `:global(...) <descendant>` 后代选择器**（Vue scoped 编译器会错误剥离或作用域化后代节点，导致样式失效或污染全局）。需要匹配 `.dark` 或 `html[data-material='...']` 等祖先属性时，必须使用：双轨 `dark:` 工具类、语义 `--z-*` CSS 变量，或独立的**非 scoped `<style>`**（配合唯一语义类名前缀，如 `html[data-material='acrylic'] .window-opacity-setting`）。
  - 禁止在任何渲染进程 `.html` 入口或全局 CSS 中编写**未分层（unlayered）**的 `* { margin: 0; padding: 0; }`，否则会直接覆盖 Tailwind v4 `@layer utilities` 的全部 `p-*` / `m-*` 工具类。所有基础重置必须位于 `@layer base`。
  - 禁止引入 UnoCSS、Less 或第三方重样式组件库。
  - 禁止在常规业务组件中硬编码脱离设计令牌的色值与字体（状态语义色统一消费 `--z-info` / `--z-success` / `--z-warning` / `--z-danger` / `--z-purple` 及其 `-soft` / `-border` / `-solid` 派生令牌）。

---

## 2. 材质与 4 层表面体系（Native Glass First）

ZTools 的核心视觉基因是**跨平台原生毛玻璃透传**（Windows 11 Acrylic / Mica、macOS Vibrancy、Linux 透明模糊）与 Windows 10 / 实色模式无损降级。唯一 CSS 令牌真相源位于 [tokens.css](../src/ui/styles/tokens.css)，跨进程 TypeScript 表面令牌镜像位于 [theme.ts](../src/shared/theme.ts)。

所有渲染窗口启动必须接入 [useWindowBootstrap.ts](../src/ui/composables/useWindowBootstrap.ts)，同步 `html.os-*`、`data-material`、用户主题色（`--z-accent` / `--z-accent-solid`）与亚克力叠色遮罩。

| 层级                      | 令牌 / Tailwind 类                                             | 用途与规则                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **L0 窗口画布**           | `--z-canvas` / `bg-canvas`                                     | 亚克力 / Mica / macOS Vibrancy / Linux 透明下保持 `transparent`（或宿主叠色）透出原生材质；关闭特效（`:root` 默认与 `data-material="none"`）时回退标准实色底（**亮 `#f4f4f4` / 暗 `#303133`**）。禁止用不透明纯白/纯黑覆盖原生毛玻璃画布。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **L1 分组卡片与承载面板** | `--z-surface` / `bg-surface`                                   | 设置页分组卡片（`ZSettingGroup`）、列表卡片（`ZCard`）、空态承载框（`ZEmpty framed`）、顶部主开关胶囊（`.header-toggle`）。统一 `rounded-[10px]`（紧凑胶囊 `8px`）+ `1px` 细描边（`--z-card-border`）+ `--z-card-shadow` 微高光，行间用 `1px` `--z-divider` 分割。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **L2 交互控件**           | `--z-control` / `bg-control`                                   | 按钮、输入框、数字步进器、选择器、滑块、胶囊标签、键帽。统一 **`1px` 细描边（`--z-control-border`）+ 微受光立体感（`--z-control-shadow`）**。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **L3 浮层与弹窗**         | `--z-popover` / `--z-dialog-bg` / `--z-dialog-backdrop-filter` | 下拉菜单、Select / ColorPicker / DateTime 弹层、Tooltip、Dialog、Toast。Electron 下拉与右键菜单优先走独立原生玻璃浮层窗；Toast 与跨进程主进程弹窗对齐实底基准表面（**亮 `#ffffff` / 暗 `#333437`**）；页内模态弹窗（`ZDialog`、`ZConfirmDialog`）按宿主合成能力自适应：**macOS / Linux**（GPU 合成生效）采用高不透明度微透毛玻璃（亮 `0.87`–`0.88` / 暗 `0.85`–`0.86`，仅对弹窗本体施加 `.z-dialog-glass` 的 `blur(20px) saturate(150%–160%)`）；**Windows**（因软件合成 `disable-gpu-compositing` 下 CSS `backdrop-filter` 不生效）与实色模式（`data-material="none"`）统一采用 `/ 1` 不透明深中性实底（先剥离宿主透明度防 `color-mix` 稀释，杜绝透字重影）且 `--z-dialog-backdrop-filter: none`；全屏遮罩 `--z-dialog-overlay` 使用轻盈半透明暗幕（亮 `0.18` / 暗 `0.40`）配合微高光内描边 `--z-shadow-dialog`。 |

### 2.1 四档材质自动换挡矩阵（全收口于 `tokens.css`）

| 材质模式                                         | 亮色 L0 / L1 卡片 / L2 控件 / L3 弹窗                                                                             | 暗色 L0 / L1 卡片 / L2 控件 / L3 弹窗                                                                                    | 设计要点                                                                      |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| **Windows Acrylic / Linux 透明模糊**             | L0 `transparent` · L1 `0.42` · L2 `0.62` · L3 弹窗 Win `/ 1` 实底 / Linux `0.88` + `blur(20px)`                   | L0 `transparent` · L1 `0.045` · L2 `0.065` · L3 弹窗 Win 深中性 `/ 1` 实底 / Linux `0.86` + `blur(20px)`                 | 穿透动态桌面背景，Win 规避软件合成无模糊透字，保持清晰前景隔离与 `1px` 细边   |
| **macOS Vibrancy（原生毛玻璃）**                 | L0 `var(--window-background-light)` · L1 `0.36` · L2 `0.58` · L3 弹窗 `0.87` + `blur(20px) saturate(160%)`        | L0 `var(--window-background-dark)` · L1 `0.055` · L2 `0.075` · L3 弹窗 `0.85` + `blur(20px) saturate(150%)`              | 贴合 macOS 系统设置与 Raycast 柔和通透层次                                    |
| **Windows Mica（Fluent 2 云母）**                | L0 `transparent` · L1 `0.65` · L2 `0.78` · L3 弹窗 `/ 1` 实底 + `backdrop-filter: none`                           | L0 `transparent` · L1 `0.05` · L2 `0.06` · L3 弹窗深中性 `/ 1` 实底 + `backdrop-filter: none`                            | 贴合 Win11 原生 Fluent 2 柔光质感，深中性实底杜绝背后文字穿透                 |
| **关闭特效 / 实色模式 (`data-material="none"`)** | L0 `#f4f4f4` · L1 `#ffffff` · L2 `#ffffff` + `rgba(0,0,0,0.12)` 边 · L3 弹窗 `/ 1` 实底 + `backdrop-filter: none` | L0 `#303133` · L1 `rgba(255,255,255,0.045)` · L2 `rgba(255,255,255,0.07)` · L3 弹窗 `/ 1` 实底 + `backdrop-filter: none` | 关闭特效后依然层次分明，无冗余模糊开销，与 `#f4f4f4` / `#303133` 画布清晰分层 |

---

## 3. 五级色彩与视觉重量体系、选中态与悬停极性二分法

### 3.1 五级色彩与视觉重量体系（90 / 5 / 5 配额法则）

ZTools 全局界面遵循 **90% 中性原生毛玻璃表面 + 5% 克制主题强调色 + 5% 独立语义状态色** 的视觉重量配额，杜绝“彩斑污染”与焦点争抢：

| 层级                      | 核心令牌                                                                                                      | 适用场景与配额约束                                                                                                                                                                                                                                  | 严禁误用                                                                                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tier 1 实心强强调**     | `--z-accent-solid` + `--z-accent-solid-fg`；`--z-danger-solid` / `--z-warning-solid` + `white`                | **单视口最多 1 个**主 CTA（`ZButton[solid]`）、二元开启态表单控件（`ZSwitch`、`ZCheckbox`、`ZRadioGroup[default]`、`ZSlider`）、高危二次确认主按钮。                                                                                                | 禁止将辅助「复制」、页头次级入口、或并行多张列表卡片中的重复动作设为 `solid`；严禁同屏出现两个互抢焦点的 `solid` 主按钮。                                |
| **Tier 2 柔光次强调**     | `--z-accent-soft` + `--z-accent-border` + `--z-accent`                                                        | 表单选中态（`ZButton[active]`、`ZToggleGroup`、`ZRadioGroup[pills\|card\|cards]`）、正向轻量引导（`ZButton[soft]`：可更新胶囊、每日签到、免费领币、并行多条待审卡批准）、图标盒强调态（`ZIconBox[accent]`）与轻量语义标记（如超级面板「译」标签）。 | 禁止用高饱和实心色块替代静态标签或轻量入口。                                                                                                             |
| **Tier 3 线性与文字点缀** | `--z-accent` / `--z-accent-hover` / `--z-accent-ring`                                                         | 侧栏 `3×14px` 激活竖条与激活图标（`ZNavItem`）、键盘 `focus-ring`、行内文字动作（`ZButton[link]`：修改、充值、兑换、重试、作者主页）、`ZSpinner` / `ZProgress`、Markdown 链接。                                                                     | **严禁用于不可点击的静态只读文本或代码块**（如只读 HTTP Header 示例）。                                                                                  |
| **Tier 4 独立语义状态色** | `--z-info` / `--z-success` / `--z-warning` / `--z-danger` / `--z-purple`（含 `-soft` / `-border` / `-solid`） | **与用户主题色彻底解耦**，亮色前景均校准至 WCAG AA ≥ 4.5:1 对比度（见 3.1.1 映射表）。                                                                                                                                                              | 禁止用 `danger` 表示“可更新”等正向引导；禁止用 `success` 表示 `INFO` 信息日志；禁止用 `warning` 表示“文件夹”等静态分类；禁止将 `info` 绑定到用户主题色。 |
| **Tier 5 搜索匹配高亮**   | `--z-highlight`                                                                                               | 4 档材质统一不透明实色（**亮 `#c2410c` / 暗 `#fb923c`**），专用于搜索结果命中词 `<mark class="highlight">`。                                                                                                                                        | 禁止半透明混色降低可读性，禁止挪作普通标签或按钮底色。                                                                                                   |

#### 3.1.1 独立语义状态色映射表（Tier 4）

| 语义角色                   | 亮色前景 / 暗色前景   | 柔光底 / 柔光边（亮 → 暗）                                                 | 规范用途                                                                                               |
| -------------------------- | --------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **`info`（信息）**         | `#0369a1` / `#38bdf8` | `#e0f2fe` / `#7dd3fc` → `rgba(56,189,248,0.16)` / `0.36`                   | `ZAlert[info]`、`ZBadge[info]`、`ZIconBox[info]`、`ZToaster` 与全局 Toast `info` 图标、`INFO` 日志级别 |
| **`success`（成功/在线）** | `#047857` / `#34d399` | `#ecfdf5` / `#a7f3d0` → `rgba(52,211,153,0.16)` / `0.34`                   | 运行中状态、服务在线、同步实时、成功反馈、`ZIconBox[success]`                                          |
| **`warning`（告警/受限）** | `#b45309` / `#fbbf24` | `#fef3c7` / `#fcd34d` → `rgba(251,191,36,0.16)` / `0.34`                   | `WARN` 日志、已禁用状态、终止运行（`ZButton[warning-icon]`）、重置/完全授权风险提示                    |
| **`danger`（危险/错误）**  | `#b91c1c` / `#f87171` | `#fee2e2` / `#fca5a5` → `rgba(248,113,113,0.16)` / `0.36`                  | `ERROR` 日志、删除/卸载/永久注销、未读角标与待审高危计数（实心角标用 `--z-danger-solid` + 纯白字）     |
| **`purple`（扩展分类）**   | `#7c3aed` / `#a78bfa` | `#f3e8ff` / `#d8b4fe` → `rgba(139,92,246,0.18)` / `rgba(167,139,250,0.36)` | **限定用于**扩展/插件提供商能力、附件类型、正则/`TRACE` 技术分类                                       |

### 3.2 双轨主题色与自定义色对比度

- **双轨主题色（`--z-accent` vs `--z-accent-solid`）**：支持 6 套预设（翡翠绿 `green`、天空蓝 `blue`、罗兰紫 `purple`、活力橙 `orange`、宝石红 `red`、樱花粉 `pink`）与 `custom` 自定义色，唯一色值表位于 [theme.ts](../src/shared/theme.ts)（`PRIMARY_COLOR_PALETTE` 与 `PRIMARY_SOLID_PALETTE`）：
  - `--z-accent`（暗色自动提亮）：用于 Tier 2 / Tier 3 柔光边框、激活图标、文字链接、焦点环与 `3px` 导航指示条；暗色悬停 `--z-accent-hover` 统一按 `color-mix(in srgb, var(--z-accent), white 12%)` 独立派生（不借用 `--z-accent-fg`）。
  - `--z-accent-solid`（亮/暗统一沉稳色阶，配 `--z-accent-solid-fg`）：专用于 Tier 1 实心主按钮（`ZButton variant="solid"`）与开启态二元控件。
  - 自定义色通过 `adjustColorForTheme()` 与 `resolveContrastForeground()` 按 WCAG 2.x 相对亮度自动择优 `#111827` 或 `#ffffff` 前景色，杜绝极亮/极暗自定义色不可读。

### 3.3 选中态二分法（Navigation vs Form Selection）

1. **导航、菜单、分段标签与列表高亮**：统一采用**纯中性玻璃选中态 `--z-selection-bg`**（亮 `rgba(0,0,0,0.075)` / 暗 `rgba(255,255,255,0.11)`），绝不整块染成刺眼主题色：
   - 侧边导航栏（`LeftMenu`、`AllCommandsSetting` 来源侧栏）：统一使用 `ZNavItem`，激活项 `bg-[var(--z-selection-bg)]` + 左侧 `3px × 14px` `--z-accent` 圆角竖条 + 图标染 `--z-accent`；悬停 `--z-hover`、按压 `--z-active`（无缩放抖动、禁止 Material 水波纹涟漪）。
   - 分段标签（`ZTabs`）：激活滑块 `bg-[var(--z-selection-bg)]` + 微内高光阴影 + `font-semibold`。
   - 命令列表与下拉项（`CommandList`、`ZDropdown`）：高亮行采用 `--z-selection-bg`。
2. **表单切换、筛选按钮与可勾选卡片**：统一采用**语义强调柔光态 `--z-accent-soft` + `--z-accent-border` + `--z-accent`**：
   - 覆盖 `ZButton[active]`、`ZToggleGroup`、`ZRadioGroup`（`pills` / `card` / `cards` 变体）。

### 3.4 悬停极性二分法（Borderless vs Bordered Hover）

1. **无边框透明控件（Ghost / Icon / Nav / Row）**：悬停与按压使用半透明叠层 **`--z-hover` / `--z-active`**（覆盖 `ZButton[ghost|icon]`、`ZNavItem`、`ZSettingRow[clickable]`、`ZTabs` 未激活项、弹窗关闭按钮、主进程弹窗「稍后处理」按钮）。
2. **有边框 L2 实体控件（Default Button / Input / Select）**：悬停与按压使用控件表面色阶 **`--z-control-hover` + `--z-border-strong` / `--z-control-active`**（覆盖 `ZButton[default]`、`ZInput`、`ZNumberInput`、`ZSelect`、`ZMultiSelect`、`ZColorPicker` 等）。
3. **可交互 L1 卡片（`ZCard[hoverable|clickable]`）**：悬停使用 **`--z-surface-hover` + `--z-control-border`**。
4. **语义行内操作**：行内删除/归档图标按钮使用 `ZButton variant="danger-icon"`、行内终止运行等风险图标按钮使用 `ZButton variant="warning-icon"`、行内轻量危险文字动作使用 `ZButton variant="danger-ghost"`（默认克制，悬停显对应柔光底与语义前景），禁止手写 `hover:!bg-...` 覆盖类。

---

## 4. 核心原语契约与设置页布局范式

### 4.1 关键 `@ui` 原语规范

- **`ZButton`**：提供语义变体 `default`、`solid`、`soft`、`ghost`、`link`、`icon`、`danger-icon`、`warning-icon`、`danger`、`danger-solid`、`danger-ghost`、`warning`、`warning-solid`（**无 `primary` / `success` / `purple` 变体**，主操作统一用 `variant="solid"`，正向轻量引导用 `variant="soft"`，行内文字动作统一用 `variant="link"`）。`danger` / `warning` 静态即呈克制的 `--z-danger` / `--z-warning` 前景并保留中性 L2 表面，悬停显柔光语义底与边。支持 `active` 布尔属性（自动输出 `aria-pressed`、`data-active` 与主题柔光激活态）。尺寸涵盖 `xs`（`24px`）、`sm`（`28px`）、`md`（`32px`）、`lg`（`36px`）、`icon`（`32px`）、`icon-sm`（`28px`）、`icon-xs`（`20px`，供芯片/徽标内微删除钮使用）；未显式传 `size` 时，`icon` / `danger-icon` / `warning-icon` 默认 `28×28px`，`link` 默认无框无底行内排版，其余变体默认 `md`（`32px`）。全宽整行按钮须传 `active:enabled:scale-100` 防止按压缩放露出容器内角。
  - **图标操作按钮几何统一**：全站独立图标操作按钮（打开、下载、升级、仓库、终止运行、打开目录、置顶、删除、更多等，含 `ZButton[icon]` 与 `ZProgressCircleButton`）统一采用**圆角矩形外框**——列表行与工具栏默认 `28×28px rounded-[6px]`（继承 `ZButton` 默认圆角），详情页头部操作区统一 `36×36px rounded-[8px]`；`ZProgressCircleButton` 仅在内部绘制自适应尺寸的圆形进度环，外框与 `ZButton[icon]` 保持完全一致，确保同一槽位在「下载 → 安装中 → 打开 → 升级」间切换零形状与尺寸跳变。
- **`ZNavItem`**：侧栏导航唯一原语（统一承载 `LeftMenu` 主导航与 `AllCommandsSetting` 来源侧栏）。渲染原生 `<button type="button">`，固定规格 `h-[31px] rounded-[7px] px-[10px] gap-[10px] text-[13px]`，提供 `#leading`、`#default`、`#trailing` 插槽与 `active` / `ariaCurrent` 属性；悬停 `--z-hover`、按压 `--z-active`（无缩放、无涟漪），激活态自动附加 `.active`、`data-active`、`bg-[var(--z-selection-bg)]`、左侧 `3×14px` `--z-accent` 竖条与 `#leading` 图标 `--z-accent` 着色，内置 `focus-ring` 与 `motion-reduce:transition-none`。
- **`ZAccordion`**：`<AccordionTrigger>` 直接作为原生整行语义按钮渲染（内置 `px-4 py-3`、`hover:enabled:bg-[var(--z-surface-hover)]`、`active:enabled:bg-[var(--z-active)]`、内嵌 `focus-ring:shadow-[inset_0_0_0_2px_var(--z-accent)]`，存在 `#trigger-aside` 时自动预留 `pr-[68px]`，并支持 `trigger-class` / `item.triggerClass` 透传），业务侧直接在 `#trigger` 插槽放置内容，**严禁在 `#trigger` 内再套 `<ZButton>` 与 `!` 覆写**。
- **`ZAlert` / `ZBadge` / `ZIconBox` / `ZToaster`**：
  - `ZAlert` 支持 `tone: 'info' | 'accent' | 'warning' | 'danger' | 'success'`，其中 `info` 独立消费 `--z-info-*` 令牌，`accent` 消费 `--z-accent-soft` / `--z-accent-border`（用于进行中/检测中等柔光强调条）。
  - `ZBadge` 支持 `tone: 'neutral' | 'accent' | 'info' | 'success' | 'warning' | 'danger' | 'purple'`。
  - `ZIconBox` 支持 `tone: 'default' | 'subtle' | 'accent' | 'info' | 'success' | 'warning' | 'danger'`，其中 `accent` 统一对齐 `--z-accent-soft` + `--z-accent-border` + `--z-accent`。
  - `ZToaster` 的 `info` 图标基座独立消费 `--z-info-soft` + `--z-info`，不随用户主题色漂移。
- **`ZCard`**：默认 **`hoverable: false`**（静态承载卡片悬停不变色）；交互卡片显式传 `clickable`，组件内部自动补齐 `role="button"`、`tabindex="0"`、`focus-ring` 以及跳过嵌套子按钮/输入框的 `Enter` / `Space` 键盘激活（保持根节点为 `<div>`，避免 `button` 嵌套 `button` 非法 DOM）。
- **`ZSettingGroup` + `ZSettingRow`**：分组眉标为 `11.5px`–`12px font-semibold text-[var(--z-fg-secondary)]`；`ZSettingRow` 统一内边距 **`px-4 py-3`（`min-h-[46px]`、`min-w-0`）**，支持 `label` / `labelClass`、`#leading`、`#title`、`#badge`、`#description`、`#default` 插槽以及 `vertical`、`clickable` 与 `chevron`（内嵌 `inset 0 0 0 2px var(--z-accent)` 焦点环，完美贴合分组卡片 `overflow-hidden` 圆角）。同组内自定义复合设置行必须同样遵守 `px-4 py-3`。
  - **单列进入子页面统一范式**：全站所有单列「点击进入子页面 / 详情面板 / 跨页设置入口」的列表与入口（覆盖已安装插件列表、我的数据 / 数据管理 1/2 级列表、数据同步冲突入口与列表、消息中心列表、个人中心「我的插件」、通用设置跳转行等）统一使用 **`ZSettingGroup` + `ZSettingRow[clickable, chevron]`**，呈现一致的 L1 分组容器、`1px` `--z-divider` 分割线、整行 `--z-hover` / `--z-active` 反馈与右侧 `ChevronRight` 指示箭头；行内附属操作按钮须阻止冒泡（`@click.stop`）。
  - **多列卡片网格与适用边界**：多列进入子页卡片网格（插件市场 2 列 `CategoryCard` / `PluginCard`）统一复用 **`ZSettingRow[card, clickable, chevron]`**（自带独立 L1 玻璃外框、呼吸间距网格适配与统一右侧 `ChevronRight` 指示箭头，不再手写 `ZCard` + `ChevronRight` 样板）；纯外链/展示卡片网格（如关于页 4 列外链卡片）使用独立 `ZCard[clickable]`；非进入子页面的操作行（如我的插件多选历史、本地启动、快捷键、定时任务）及独立空状态（`ZEmpty framed`）保持各自语义容器，不强行套用 `chevron`。
- **`ZPageShell` 头部槽位分工**：
  - `#actions`：仅放置**页面级操作按钮**（统一 `size="sm"`，同一页面最多 1 个 `variant="solid"` 主按钮）或**统一的服务主开关胶囊（`.header-toggle`）**。5 个带服务/全局开关的设置页（`AboutSetting`、`DebugSetting`、`SyncSetting`、`HttpServiceSetting`、`McpServiceSetting`）统一在 `#actions` 使用 `min-h-[32px]` L1 胶囊承载状态圆点 + 标题 + `ZSwitch size="sm"`。
  - `#toolbar`：放置页面级 `<ZTabs>`（默认 `size="md"`）及筛选辅助控件，严禁把主视图 `<ZTabs>` 塞入 `#actions`。
- **`ZNavigationStack`**：共享 2/3 级子页面推拉导航容器原语（配套过渡类名 `z-nav-prev` / `z-nav-next` 统一收口于 [tokens.css](../src/ui/styles/tokens.css)）。通过 `depth: 0 | 1 | 2`、`hasLevel1`（3 级栈专用）、`rootClass` / `level1Class` / `class` 及可选 `bare`（省略外层容器直接挂载到调用方单根节点）统一管理主视图 `v-show` 保活与 `:inert` 隔离；提供 `#default`（Level 0）、`#level1="{ visible }"`（Level 1）、`#detail`（Level 2 / 详情或子编辑器，直接挂载于容器下以满足 `> .detail-panel` 与 `transitionstart` 契约）与 `#extra`（弹窗、Teleport 宿等非滑动浮层）插槽，并透出 `level1BeforeEnter` / `level1AfterEnter` / `detailBeforeEnter` / `detailAfterEnter` 事件。设置插件内全部支持子页面的视图必须统一接入 `ZNavigationStack`，禁止重复手写双层 `<Transition name="z-nav-*">` + `v-show` + `:inert` 壳样板。
- **`ZDialog` 与 `ZConfirmDialog`**：`ZDialog` 默认居中模态（标准宽 `420px`、紧凑 `380px`），并支持 **`placement="bottom"`** 底部抽屉面板（顶边 `rounded-t-[12px]` + `z-dialog-bottom-in/out` 滑入滑出，如插件详情安全卸载抽屉）。确认框默认按钮文案统一为「取消 / 确认」（`size="md"`）。
- **加载与空状态（`ZSpinner` / `ZSkeleton` / `ZEmpty`）**：
  - 加载态统一使用 `<ZSpinner>`（含 `role="status"` 无障碍语义）或 `<ZSkeleton>`（`.z-skeleton` 流光动画，自动响应 `prefers-reduced-motion`），禁止手写裸 `animate-pulse` 占位块、裸 `Loader2` 或纯文本 `"加载中…"` 卡片。
  - 独立区域空状态统一使用 **`<ZEmpty framed />`**（内置标准 L1 卡片边框、背景与阴影），禁止外包多余 `<ZCard>`、混用虚线边框或重复手写边框工具类。

### 4.2 设置页面（Setting Plugin）布局与过渡节奏

- **双栏框架**：左侧固定 `200px` `LeftMenu`（含顶部「常用 / 扩展与 AI / 系统与数据」3 组轻眉标、悬停渐显滚动条、底部账号与消息中心停靠区）+ 右侧 `ZPageShell` 内容区（档位 `md: 780px`、`lg: 840px` 默认、`xl: 980px`、`full: none`）。二级侧栏（如 `AllCommandsSetting` 来源导航）严格复用 `LeftMenu` 的选中指示语法。
- **列表与网格密度标尺**：
  - 列表项卡片内边距：统一 **`px-4 py-3`**
  - 纵向卡片列表间距：统一 **`gap-2`（`8px`）**
  - 多列卡片网格间距：统一 **`gap-2.5`（`10px`）**
  - 行内次级操作按钮：统一 **`size="sm"`（`28px`）**
- **三级页面切换过渡体系**（`z-route-fade` 收口于 [global.css](../internal-plugins/setting/src/assets/styles/css/global.css)，`z-nav-prev` / `z-nav-next` 下沉至 [tokens.css](../src/ui/styles/tokens.css) 并由 `ZNavigationStack` 统一驱动）：
  - **一级侧边栏路由切换（`z-route-fade`）**：`SettingHone.vue` 的 `<router-view>` 使用 `100ms ease-out` **仅入场**微淡入（`opacity: 0 → 1`），不设置离场过渡，旧页立即卸载不重叠，确保透明毛玻璃画布（`--z-canvas: transparent`）下零双层重影；所有一级路由视图必须保持单一根节点。
  - **1→2→3 级子页面推拉（`ZNavigationStack` + `z-nav-prev` / `z-nav-next`）**：所有设置页一级列表与二级/三级 `DetailPanel` / 子编辑器统一由 `ZNavigationStack` 承载，使用唯一语义对 **`z-nav-prev`**（`translateX(-100%)`）与 **`z-nav-next`**（`translateX(100%)`），采用单一 **`200ms cubic-bezier(0.22, 1, 0.36, 1)`** 同帧位移 `100%` 视口宽度（附带 `will-change: transform` 与离场 `pointer-events: none`），保持两页边缘紧贴、上级列表滚动位置保留且零重影。
  - **同页内分段切换（`ZTabs`）**：保持瞬切无整页位移动画，维持高频筛选与标签切换的即时响应。
- **`DetailPanel` 返回按钮零延迟同帧规范**：`DetailPanel` 内置 `ZBackButton` 默认 `backAppearDelay = 0` 并绑定 `:animate="backAppearDelay > 0"`，随详情面板整页同帧进入，彻底消除标题在入场后二次右移的跳动；仅在显式传入正数延迟时启用渐显动画。

---

## 5. 排版、控件尺寸、圆角与徽标标尺

- **零额外体积原生系统字体栈**：不打包内置 WebFont 体积，统一由 `--z-font-sans` / `--z-font-mono`（及 `SHARED_FONT_SANS` / `SHARED_FONT_MONO`）驱动：
  - `--z-font-sans`：`-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif`
  - `--z-font-mono`：`'SFMono-Regular', Consolas, 'Cascadia Code', 'JetBrains Mono', ui-monospace, Menlo, monospace`
  - `button`、`input`、`select`、`textarea` 继承无衬线字体；`ZKbd`（`font-mono`）与 `code` / `pre` / `samp` / `tt` 显式绑定 `--z-font-mono`，避免在 Windows 无 Preflight 下回退为 `Courier New` 或宋体。
- **字号层级**：
  - **主搜索框输入**（[SearchBox.vue](../src/renderer/src/components/search/SearchBox.vue)）：默认 **`22px`**（紧凑顶部栏模式 **`19px`**）；**插件子输入框模式**（`is-plugin-mode`）默认 **`18px`**（紧凑模式 **`16px`**）。
  - 页面主标题（`ZPageShell`）：`17px`（`font-semibold tracking-[-0.015em]`），单行副标题 `12px`（`text-[var(--z-fg-secondary)]`）。
  - 二级详情顶栏标题（`DetailPanel`）与紧凑子窗标题栏：`13.5px`–`14px`（`font-semibold`）。
  - 弹窗标题（`ZDialog` / `ZConfirmDialog` / `pluginRequestDialog`）：`16px`（`font-semibold tracking-[-0.015em]`）。
  - 正文 / 设置项标签 / 标准按钮：`13px`–`13.5px`。
  - 辅助说明 / 代码路径 / 次级按钮：`11.5px`–`12.5px`。
  - 键帽（`ZKbd`）/ 微型计数徽标：`10.5px`–`11px`（数字计数统一加 `tabular-nums`）。
- **表单与交互控件高度标尺**：
  - `xs`（紧凑行内辅助按钮）：`24px`
  - **`sm`（标准行内/页头次级按钮、小号输入与选择控件）：统一 `28px`**
  - **`md`（默认表单控件与弹窗按钮）：统一 `32px`**
  - **`lg`（宽幅主行动按钮与大号输入）：统一 `36px`**
  - `ZSwitch`：`md` `38×21px`，`sm` `32×18px`
  - `ZSlider`：`4px` 圆角细轨道 + `16px` 实体圆钮
- **圆角与徽标（`ZBadge`）**：
  - `4px`（`rounded-xs`）：`ZKbd` 键帽、行内代码、技术方形标签（`ZBadge shape="tag"`，用于日志级别、HTTP Method）
  - `6px`（`rounded-sm`）：按钮、输入框、下拉触发器、指令胶囊（`CommandTag`）、窗口控制按钮
  - `7px`–`8px`（`rounded-md`）：导航菜单项（`7px`）、`ZTabs` 容器、顶部开关胶囊、图标容器
  - `10px`–`12px`（`rounded-lg`）：L1 分组与列表卡片（`10px`）、模态弹窗与大横幅（`12px`）
  - `rounded-full`：状态/计数胶囊（`ZBadge shape="pill"` 默认形态，三档定高 `xs: 18px`、`sm: 20px`、`md: 24px`）、开关轨道

---

## 6. 独立子窗口、跨进程主进程弹窗与品牌豁免规范

### 6.1 Vue 渲染独立子窗（更新窗 / 分离标题栏 / 超级面板 / 引导窗）

- 外壳保持透明画布或对应平台材质属性，接入 `useWindowBootstrap()`；无边框顶栏显式声明 `[-webkit-app-region:drag]`，所有可交互控件显式声明 `[-webkit-app-region:no-drag]`。
- 滚动容器统一复用 [tokens.css](../src/ui/styles/tokens.css) 与 [globalStyles.ts](../src/main/core/globalStyles.ts) 注入的 `10px` 浮动内嵌胶囊滚动条（`--z-scrollbar-thumb` 双轨令牌）；Markdown 渲染统一使用 `renderSafeMarkdown()` + `.z-markdown`（`markdown.css` 顶行声明 `@layer theme, base, components, utilities;`）。

### 6.2 跨进程主进程 HTML 弹窗与全局 Toast

- 主进程直接生成 `data:text/html` 的独立窗口——包括 [pluginRequestDialog.ts](../src/main/api/plugin/pluginRequestDialog.ts)（承载高级 API 授权 `internalApiRequestDialog.ts`、定时任务确认 `scheduledTaskRequestDialog.ts`、插件微信支付 `wechatPaymentWindow.ts`）与全局提示 [toast.ts](../src/main/api/plugin/toast.ts)——**严禁自行硬编码独立色板**，必须从 [src/shared/theme.ts](../src/shared/theme.ts) 导入 `SHARED_SURFACE_TOKENS` / `resolveSharedSurfaceTokens()`、`SHARED_FONT_SANS` / `SHARED_FONT_MONO` 及主题色解析函数。
- **实时明暗无损切换**：
  - `renderPluginRequestDialog` 同时内嵌 `:root`（亮色）、`@media (prefers-color-scheme: dark)` 与 `:root[data-theme='dark']` 双轨 CSS 变量；
  - `createPluginRequestWindow` 监听 `nativeTheme.on('updated')` 实时同步 `window.setBackgroundColor(...)`，并在窗口 `closed` 事件中调用 `nativeTheme.off('updated', ...)` 释放监听防泄漏；
  - 系统切换明暗模式时弹窗原地平滑刷新配色，**绝不重载页面或重置用户已勾选的复选框状态**。
- **Toast 对齐**：`toast.ts` 暗色背景严格对齐 `--z-popover`（`#333437`）、文本对齐 `--z-fg`（`#f2f2f2`）、`info` 图标独立消费 `SHARED_SURFACE_TOKENS.info / infoSoft`（保留 `--toast-accent` IPC 同步契约），入场/退场动效节奏与 [ZToaster.vue](../src/ui/components/ZToaster.vue) 保持一致。

### 6.3 视觉特例与品牌海报明确豁免

以下组件因承载外部品牌视觉规范、光学扫码识别率或活动海报构图，明确豁免常规 L1/L2 表面令牌替换：

1. **`QuarkPromotionDialog.vue`（免费领币活动海报弹窗）**：采用 `full-bleed` 海报底图与基于容器查询（`cqw`）的固定坐标叠层配色，确保二维码与校验表单精确落位在海报浅色设计区内。
2. **`WeChatPaymentDialog.vue` 与 `wechatPaymentWindow.ts`（微信支付扫码框与品牌图标）**：付款二维码承载框在亮/暗模式下均强制保持纯白底（`#ffffff` / `bg-white`）以保障手机摄像头扫码识别率，并保留微信支付专属图标蒙版。

---

## 7. 动效与可访问性

- **交互过渡与页面切换节奏**：控件悬停/按压统一 `150ms ease-out`；设置插件一级路由切换采用 `z-route-fade`（`100ms ease-out` 仅入场、旧页瞬卸零重影），1→2→3 级子页推拉统一采用 `z-nav-prev` / `z-nav-next`（`200ms cubic-bezier(0.22, 1, 0.36, 1)` 同帧推拉），同页内 `ZTabs` 保持瞬切，`DetailPanel` 返回按钮默认零延迟同帧进入（`backAppearDelay = 0`）；其余面板展开与浮层入场统一 `160ms`–`200ms cubic-bezier(0.22, 1, 0.36, 1)`。所有自定义 CSS 动画与过渡（含 `z-route-fade`、`z-nav-prev`、`z-nav-next`）必须提供 `@media (prefers-reduced-motion: reduce)` 或 `motion-reduce:` 降级。
- **键盘与无障碍**：所有可交互元素必须使用语义化原生按钮、Reka UI 原语或内置键盘委托的 `ZCard[clickable]` / `ZSettingRow[clickable]`，具备清晰 `focus-ring`；设置插件内所有叠层面板与确认框按优先级接入统一 `useEscapeStack`（弹窗 `300` > 子视图 `100` > 通用 `DetailPanel` `50`）。
- **E2E 契约保护**：重构视图样式时必须完整保留 Playwright 用例依赖的 `role`（`switch`、`checkbox`、`combobox`、`tab`）、`aria-label`、`data-testid` 及语义钩子类名（如 `.header-toggle`、`.window-opacity-setting`、`permission-popup`、`.tab-btn`、`.upgrade-btn`、`.btn-more`、`.plugins-entry`）。
