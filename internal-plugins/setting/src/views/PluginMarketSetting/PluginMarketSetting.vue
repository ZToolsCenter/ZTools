<script setup lang="ts">
import { useIntervalFn } from '@vueuse/core'
import { vImgFade, ZButton, ZCard, ZEmpty, ZIcon, ZPageShell, ZSkeleton } from '@ui'
import { Search, Store } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import { useToast } from '@/components'
import type { PluginUninstallOptions, TabId } from '@/components'
import { compareVersions, weightedSearch } from '@/utils'
import { PluginDetail, PluginCard, CategoryCard, CategoryDetail, RefreshButton } from './components'
import type { Plugin, CategoryInfo, CategoryLayoutSection } from './components'
import { useMarketPluginActions } from '@/composables/useMarketPluginActions'
import { useEscapeHandler, useJumpFunction, useZtoolsSubInput } from '@/composables'
import { PluginMarketSettingJumpFunction } from '@/views/PluginMarketSetting/PluginMarketSetting'
import { getMarketCategoryIcon } from './marketAssets'

const { success, error, confirm } = useToast()

interface BannerItem {
  image: string
  url?: string
  height?: number
}

interface CategorySummary {
  key: string
  title: string
  description?: string
  icon?: string
  showDescription: boolean
  pluginCount?: number
}

interface StorefrontSection {
  type: 'banner' | 'navigation' | 'fixed' | 'random'
  key: string
  title?: string
  height?: number
  items?: BannerItem[]
  categories?: CategorySummary[]
  plugins?: Plugin[]
}

interface StorefrontCategoryPayload {
  key: string
  title: string
  description?: string
  icon?: string
  plugins: Array<{ name: string }>
}

interface StorefrontPayload {
  sections: StorefrontSection[]
  categories?: Record<string, StorefrontCategoryPayload>
  categoryLayouts?: Record<string, CategoryLayoutSection[]>
}

interface MarketPlugin extends Omit<Plugin, 'installed'> {}

interface InstalledPlugin {
  name: string
  path: string
  version: string
}

interface PluginMarketResponse {
  success: boolean
  data?: MarketPlugin[]
  storefront?: StorefrontPayload
  error?: string
}

const plugins = ref<Plugin[]>([])
const pluginMap = ref<Map<string, Plugin>>(new Map())
const storefrontSections = ref<StorefrontSection[]>([])
const storefrontCategories = ref<Record<string, CategoryInfo>>({})
const categoryLayouts = ref<Record<string, CategoryLayoutSection[]>>({})
const isLoading = ref(false)
const {
  installingPlugin,
  downloadStates,
  upgradePlugin,
  installPlugin,
  cancelDownload,
  openPlugin: handleOpenPlugin
} = useMarketPluginActions()
const bannerActiveIndexes = ref<Record<string, number>>({})

const { value: searchQuery, setSubInput } = useZtoolsSubInput('', '搜索插件市场...')

// 搜索模式：有搜索词时使用扁平搜索
const isSearchMode = computed(() => (searchQuery.value || '').trim().length > 0)

const filteredPlugins = computed(() =>
  weightedSearch(plugins.value, searchQuery.value || '', [
    { value: (p) => p.title || p.name || '', weight: 10 },
    { value: (p) => p.description || '', weight: 5 }
  ])
)

// 是否有 storefront 数据可用
const hasStorefront = computed(() => storefrontSections.value.length > 0)

// 插件详情面板状态
const isDetailVisible = ref(false)
// 入场期间允许请求 README，面板就位后再解析和显示正文。
const detailEntered = ref(false)
const selectedPlugin = ref<Plugin | null>(null)
const pendingDetailPluginName = ref<string | null>(null)
const pendingDetailTab = ref<TabId | undefined>()
const pendingCommentId = ref<number | null>(null)
const activeDetailTab = ref<TabId | undefined>()
const activeCommentId = ref<number | null>(null)

// 分类详情面板状态
const isCategoryDetailVisible = ref(false)
const selectedCategory = ref<CategoryInfo | null>(null)

// 是否显示主滚动内容（任一覆盖面板打开时隐藏）
const showScrollableContent = computed(
  () => !isDetailVisible.value && !isCategoryDetailVisible.value
)

/**
 * 在插件列表就绪后打开通知或跳转请求指定的插件详情。
 * @returns 无返回值。
 */
function openPendingPluginDetail(): void {
  const pluginName = pendingDetailPluginName.value
  if (!pluginName) return

  const plugin = pluginMap.value.get(pluginName)
  if (!plugin) return

  pendingDetailPluginName.value = null
  activeDetailTab.value = pendingDetailTab.value
  activeCommentId.value = pendingCommentId.value
  pendingDetailTab.value = undefined
  pendingCommentId.value = null
  openPluginDetail(plugin, true)
}

// 将市场插件数据标记已安装状态
function enrichPlugins(
  marketPlugins: MarketPlugin[],
  installedPlugins: InstalledPlugin[]
): Plugin[] {
  return marketPlugins.map((plugin) => {
    const installedPlugin = installedPlugins.find((item) => item.name === plugin.name)
    return {
      ...plugin,
      installed: !!installedPlugin,
      path: installedPlugin?.path,
      localVersion: installedPlugin?.version
    }
  })
}

/**
 * 加载市场首页、分类和标签的插件，并关联本机安装状态。
 * @returns 市场列表加载结束后的 Promise。
 */
async function fetchPlugins(): Promise<void> {
  isLoading.value = true
  try {
    const [marketResult, installedPlugins] = await Promise.all([
      window.ztools.internal.fetchPluginMarket(),
      window.ztools.internal.getPlugins()
    ])

    const typedMarketResult = marketResult as PluginMarketResponse
    const typedInstalledPlugins = installedPlugins as InstalledPlugin[]

    if (typedMarketResult.success && typedMarketResult.data) {
      const marketPlugins = typedMarketResult.data

      // 构建带安装状态的插件扁平列表（用于搜索）
      plugins.value = enrichPlugins(marketPlugins, typedInstalledPlugins)

      // 构建 pluginMap
      const pMap = new Map<string, Plugin>()
      for (const p of plugins.value) {
        if (p.name) pMap.set(p.name, p)
      }
      pluginMap.value = pMap

      // 构建 storefront sections
      storefrontCategories.value = {}
      categoryLayouts.value = {}

      if (typedMarketResult.storefront?.sections) {
        // 处理 categories（从后端返回的完整分类数据）
        if (typedMarketResult.storefront.categories) {
          const cats: Record<string, CategoryInfo> = {}
          for (const [key, cat] of Object.entries(typedMarketResult.storefront.categories)) {
            const categoryPlugins = cat.plugins
              .map((plugin) => pMap.get(plugin.name))
              .filter((plugin): plugin is Plugin => !!plugin)
            cats[key] = {
              key: cat.key,
              title: cat.title,
              description: cat.description,
              icon: cat.icon || getMarketCategoryIcon(cat.key),
              plugins: categoryPlugins
            }
          }
          storefrontCategories.value = cats
        }

        // 处理 categoryLayouts
        if (typedMarketResult.storefront.categoryLayouts) {
          categoryLayouts.value = typedMarketResult.storefront.categoryLayouts
        }

        // 处理 sections：将 fixed/random 中的插件替换为带安装状态的版本
        storefrontSections.value = typedMarketResult.storefront.sections
          .map((section) => {
            if (section.type === 'banner') {
              return section
            }

            if (section.type === 'navigation' && Array.isArray(section.categories)) {
              return {
                ...section,
                categories: section.categories.map((cat) => ({
                  ...cat,
                  icon: cat.icon || getMarketCategoryIcon(cat.key)
                }))
              }
            }

            if (
              (section.type === 'fixed' || section.type === 'random') &&
              Array.isArray(section.plugins)
            ) {
              return {
                ...section,
                plugins: section.plugins
                  .map((p) => pMap.get(p.name))
                  .filter((p): p is Plugin => !!p)
              }
            }
            return section
          })
          .filter((section) =>
            section.type === 'banner'
              ? (section.items?.length ?? 0) > 0
              : section.type === 'navigation'
                ? (section.categories?.length ?? 0) > 0
                : (section.plugins?.length ?? 0) > 0
          )
        resetBannerActiveIndexes()
      } else {
        storefrontSections.value = []
        bannerActiveIndexes.value = {}
      }
    } else {
      console.error('获取插件市场列表失败:', typedMarketResult.error)
    }
    openPendingPluginDetail()
  } catch (error) {
    console.error('获取插件列表出错:', error)
  } finally {
    isLoading.value = false
  }
}

/**
 * 打开插件详情，并按调用来源决定是否保留通知定位目标。
 * @param plugin 要打开的插件。
 * @param preserveNotificationTarget 是否保留留言标签和评论定位参数。
 * @returns 无返回值。
 */
function openPluginDetail(plugin: Plugin, preserveNotificationTarget = false): void {
  if (!preserveNotificationTarget) {
    activeDetailTab.value = undefined
    activeCommentId.value = null
  }
  selectedPlugin.value = plugin
  isDetailVisible.value = true
}

function closePluginDetail(): void {
  isDetailVisible.value = false
  selectedPlugin.value = null
}

/**
 * 打开分类卡片对应的市场详情。
 * @param categorySummary 点击的分类卡片。
 * @returns 无返回值。
 */
function openCategoryDetail(categorySummary: CategorySummary): void {
  const category = storefrontCategories.value[categorySummary.key]
  if (category) {
    selectedCategory.value = category
    isCategoryDetailVisible.value = true
  }
}

function closeCategoryDetail(): void {
  isCategoryDetailVisible.value = false
  selectedCategory.value = null
}

/**
 * 在系统文件管理器中显示已安装插件的位置。
 * @param plugin 要显示目录的插件信息
 * @returns 完成文件管理器调用后结束的 Promise
 */
async function handleOpenFolder(plugin: Plugin): Promise<void> {
  // 市场详情也可能展示尚未安装的插件，先阻止无效路径调用。
  if (!plugin.path) {
    error('无法打开插件目录: 路径未知')
    return
  }

  try {
    // 交由主进程按当前平台打开并选中插件文件。
    await window.ztools.internal.revealInFinder(plugin.path)
  } catch (err: unknown) {
    console.error('打开插件目录失败:', err)
    error(`打开插件目录失败: ${err instanceof Error ? err.message : '未知错误'}`)
  }
}

function canUpgrade(plugin: Plugin): boolean {
  if (!plugin.installed || !plugin.localVersion || !plugin.version) return false
  return compareVersions(plugin.localVersion, plugin.version) < 0
}

/**
 * 升级市场插件，下载期间再次点击则取消当前任务。
 * @param plugin 已安装且存在新版本的市场插件。
 * @returns 升级或取消处理完成后结束的 Promise。
 */
async function handleUpgradePlugin(plugin: Plugin): Promise<void> {
  // 下载可取消，安装阶段保持原子发布，不允许中断。
  const currentState = downloadStates.value[plugin.name]
  if (installingPlugin.value === plugin.name && currentState?.status === 'downloading') {
    await cancelDownload(plugin.name)
    return
  }
  if (installingPlugin.value) return
  if (!plugin.path) {
    error('无法升级：找不到插件路径')
    return
  }

  const confirmUpgrade = await confirm({
    title: '升级插件',
    message: `发现新版本 ${plugin.version}，当前版本 ${plugin.localVersion}，是否升级？\n\n升级将覆盖安装并保留插件数据。`,
    type: 'warning',
    confirmText: '升级',
    cancelText: '取消'
  })
  // 确认期间可能启动了其他安装，避免重复创建任务。
  if (!confirmUpgrade || installingPlugin.value) return

  try {
    const upgradeResult = await upgradePlugin({ name: plugin.name, path: plugin.path }, plugin)
    if (upgradeResult.success) {
      plugin.installed = true
      plugin.localVersion = plugin.version
      if (upgradeResult.plugin && upgradeResult.plugin.path) {
        plugin.path = upgradeResult.plugin.path
      }
      await fetchPlugins()
    } else if (!upgradeResult.cancelled) {
      throw new Error(upgradeResult.error || '升级失败')
    }
  } catch (err: unknown) {
    console.error('升级出错:', err)
    error(`升级出错: ${err instanceof Error ? err.message : '未知错误'}`)
    await fetchPlugins()
  }
}

/**
 * 从市场卡片或详情下载插件，重复点击下载中的按钮可取消。
 * @param plugin 用户操作的市场条目。
 * @returns 下载或取消请求结束的 Promise。
 */
async function downloadPlugin(plugin: Plugin): Promise<void> {
  if (downloadStates.value[plugin.name]?.status === 'downloading') {
    await cancelDownload(plugin.name)
    return
  }
  try {
    const result = await installPlugin(plugin)
    if (!result) return
    // 安装成功后使用宿主正式注册的路径切换为打开按钮。
    plugin.installed = true
    plugin.localVersion = plugin.version
    if (result.plugin?.path) plugin.path = result.plugin.path
  } catch (err) {
    error(err instanceof Error ? err.message : '安装失败')
  }
}

async function handleUninstallPlugin(
  plugin: Plugin,
  options: PluginUninstallOptions
): Promise<void> {
  if (!plugin.path) {
    error('无法卸载：找不到插件路径')
    return
  }

  try {
    const deleteResult = await window.ztools.internal.deletePlugin(plugin.path, options)
    if (!deleteResult.success) {
      error(`卸载失败: ${deleteResult.error}`)
      return
    }

    success(options.deleteData ? '插件已卸载，插件数据已删除' : '插件已卸载，插件数据已保留')

    plugin.installed = false
    plugin.localVersion = undefined
    plugin.path = undefined

    closePluginDetail()
    await fetchPlugins()
  } catch (err: unknown) {
    console.error('卸载出错:', err)
    error(`卸载出错: ${err instanceof Error ? err.message : '未知错误'}`)
  }
}

function handleBannerClick(item: BannerItem): void {
  if (!item.url) return
  void window.ztools.hideMainWindow(false)
  window.ztools.shellOpenExternal(item.url)
}

function getBannerActiveIndex(section: StorefrontSection): number {
  return bannerActiveIndexes.value[section.key] || 0
}

function setBannerActiveIndex(section: StorefrontSection, index: number): void {
  const count = section.items?.length || 0
  if (count <= 0) return
  bannerActiveIndexes.value = {
    ...bannerActiveIndexes.value,
    [section.key]: ((index % count) + count) % count
  }
}

function resetBannerActiveIndexes(): void {
  const nextIndexes: Record<string, number> = {}
  for (const section of storefrontSections.value) {
    if (section.type === 'banner' && (section.items?.length || 0) > 0) {
      const current = bannerActiveIndexes.value[section.key] || 0
      nextIndexes[section.key] = Math.min(current, (section.items?.length || 1) - 1)
    }
  }
  bannerActiveIndexes.value = nextIndexes
}

function rotateBanners(): void {
  for (const section of storefrontSections.value) {
    if (section.type !== 'banner' || (section.items?.length || 0) <= 1) continue
    setBannerActiveIndex(section, getBannerActiveIndex(section) + 1)
  }
}

async function shuffleRandomSection(section: StorefrontSection): Promise<void> {
  if (section.type !== 'random' || !section.plugins) return
  try {
    const [recommendations, installedPlugins] = await Promise.all([
      window.ztools.internal.fetchPluginMarketRecommendations(section.plugins.length || 12),
      window.ztools.internal.getPlugins()
    ])
    const enriched = enrichPlugins(
      recommendations as MarketPlugin[],
      installedPlugins as InstalledPlugin[]
    )
    if (enriched.length > 0) {
      section.plugins = enriched
      for (const plugin of enriched) {
        if (plugin.name) {
          pluginMap.value.set(plugin.name, plugin)
        }
      }
    }
  } catch (err) {
    console.error('获取推荐插件失败:', err)
    error(`获取推荐插件失败: ${err instanceof Error ? err.message : '未知错误'}`)
  }
}

/**
 * 按插件详情优先于分类详情的顺序消费 ESC 并逐级返回。
 *
 * @param _event 当前键盘事件。
 * @returns 已关闭当前子面板时返回 true。
 */
function handleEscape(_event: KeyboardEvent): boolean {
  // 优先关闭最顶层的插件详情，再关闭分类详情。
  if (isDetailVisible.value) {
    closePluginDetail()
    return true
  }
  if (isCategoryDetailVisible.value) {
    closeCategoryDetail()
    return true
  }
  return false
}

// 低于弹窗优先级（300）且高于通用 DetailPanel（50），确保嵌套确认框优先关闭。
useEscapeHandler(handleEscape, {
  enabled: () => isDetailVisible.value || isCategoryDetailVisible.value,
  priority: 100
})

/**
 * 选择分类布局，标签使用完整列表以保持服务端顺序。
 * @param categoryKey 当前分类的标识。
 * @returns 分类详情的布局配置。
 */
function getCategoryLayout(categoryKey: string): CategoryLayoutSection[] {
  if (categoryKey.startsWith('tag-')) return []
  return categoryLayouts.value[categoryKey] || categoryLayouts.value['default'] || []
}

useJumpFunction<PluginMarketSettingJumpFunction>((state) => {
  if (state.payload && state.type === 'over') {
    setSubInput(state.payload)
  } else if (state.payload && state.type === 'detail') {
    pendingDetailPluginName.value = state.payload
    pendingDetailTab.value = state.tab
    pendingCommentId.value = state.commentId || null
    openPendingPluginDetail()
  }
})

// 轮播横幅每 5 秒切换一次，组件卸载时由 VueUse 自动停止。
const { resume: startBannerRotation } = useIntervalFn(rotateBanners, 5000, { immediate: false })

onMounted(() => {
  fetchPlugins()
  startBannerRotation()
})
</script>
<template>
  <div class="plugin-market relative flex h-full flex-col overflow-hidden bg-[var(--z-canvas)]">
    <!-- 可滚动内容区 -->
    <Transition name="market-list">
      <ZPageShell
        v-show="showScrollableContent"
        max-width="xl"
        title="插件市场"
        :description="
          isSearchMode ? `找到 ${filteredPlugins.length} 个插件` : '发现并安装社区与官方插件'
        "
        class="scrollable-content absolute inset-0"
        :aria-busy="isLoading"
      >
        <template #actions>
          <ZButton size="sm" :loading="isLoading" @click="fetchPlugins">
            <ZIcon v-if="!isLoading" name="refresh" :size="14" />
            <span>刷新</span>
          </ZButton>
        </template>

        <div
          v-if="isLoading"
          class="market-skeleton pointer-events-none flex flex-col gap-5"
          role="status"
        >
          <span class="sr-only">正在加载插件市场</span>
          <ZSkeleton v-if="!isSearchMode" rounded="lg" class="banner-stage" />
          <div
            v-for="group in isSearchMode ? ['plugins'] : ['categories', 'plugins']"
            :key="group"
            class="storefront-section flex flex-col gap-2"
            :class="{ 'skeleton-categories': group === 'categories' }"
            aria-hidden="true"
          >
            <ZSkeleton v-if="!isSearchMode" rounded="sm" class="h-3.5 w-[5em]" />
            <div class="grid grid-cols-2 gap-2.5">
              <ZCard
                v-for="n in group === 'categories' ? 4 : 6"
                :key="n"
                padding="none"
                :hoverable="false"
                class="card skeleton-card flex min-w-0 items-center gap-3"
                :class="group === 'categories' ? 'px-[15px] py-[13px]' : 'px-3.5 py-3'"
              >
                <ZSkeleton
                  :rounded="group === 'categories' ? 'md' : 'lg'"
                  class="skeleton-icon aspect-square shrink-0"
                  :class="group === 'categories' ? 'w-9' : 'w-11 !rounded-[10px]'"
                />
                <div class="grid flex-1 gap-[7px]">
                  <ZSkeleton rounded="sm" class="h-3 w-[60%]" />
                  <ZSkeleton rounded="sm" class="h-2.5 w-[88%]" />
                </div>
                <ZSkeleton
                  v-if="group === 'plugins'"
                  rounded="md"
                  class="h-[22px] w-8 !rounded-[6px]"
                />
              </ZCard>
            </div>
          </div>
        </div>

        <!-- 搜索模式：扁平网格 -->
        <template v-else-if="isSearchMode">
          <ZEmpty
            v-if="filteredPlugins.length === 0"
            :icon="Search"
            title="未找到匹配的插件"
            description="尝试使用其他关键词搜索"
            class="min-h-[300px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
          />
          <div v-else class="grid grid-cols-2 gap-2.5">
            <PluginCard
              v-for="plugin in filteredPlugins"
              :key="plugin.name"
              :plugin="plugin"
              :installing-plugin="installingPlugin"
              :download-state="downloadStates[plugin.name]"
              :can-upgrade="canUpgrade(plugin)"
              @click="openPluginDetail(plugin)"
              @open="handleOpenPlugin(plugin)"
              @download="downloadPlugin(plugin)"
              @upgrade="handleUpgradePlugin(plugin)"
            />
          </div>
        </template>

        <!-- 首页模式：storefront 布局 -->
        <template v-else-if="hasStorefront">
          <div class="flex flex-col gap-5">
            <template v-for="section in storefrontSections" :key="section.key">
              <!-- Banner 区块 -->
              <div v-if="section.type === 'banner'" class="storefront-banner relative">
                <div
                  v-if="(section.items?.length || 0) > 0"
                  class="banner-stage bg-[var(--z-surface)]"
                >
                  <ZButton
                    v-for="(item, idx) in section.items"
                    :key="`${section.key}-${idx}-${item.image}`"
                    variant="ghost"
                    class="banner-item !rounded-none !border-0 !p-0 leading-[normal] font-[inherit] whitespace-normal hover:enabled:!bg-transparent active:enabled:!scale-100 active:enabled:!bg-transparent focus-visible:!shadow-[inset_0_0_0_2px_var(--z-accent)]"
                    :class="{
                      active: idx === getBannerActiveIndex(section),
                      clickable: !!item.url
                    }"
                    type="button"
                    :aria-hidden="idx !== getBannerActiveIndex(section)"
                    :tabindex="idx === getBannerActiveIndex(section) ? 0 : -1"
                    @click="handleBannerClick(item)"
                  >
                    <img
                      v-img-fade
                      :src="item.image"
                      alt=""
                      class="block size-full rounded-[11px] object-cover"
                      draggable="false"
                    />
                  </ZButton>
                </div>
                <div v-if="(section.items?.length || 0) > 1" class="banner-dots">
                  <ZButton
                    v-for="(_, idx) in section.items"
                    :key="idx"
                    variant="ghost"
                    class="banner-dot !border-0 leading-[normal] font-[inherit] whitespace-normal"
                    :class="{ active: idx === getBannerActiveIndex(section) }"
                    type="button"
                    :aria-label="`切换到第 ${idx + 1} 张 Banner`"
                    @click.stop="setBannerActiveIndex(section, idx)"
                  />
                </div>
              </div>

              <!-- 分类导航区块 -->
              <div
                v-else-if="section.type === 'navigation'"
                class="storefront-section flex flex-col gap-2"
              >
                <div v-if="section.title" class="flex items-center justify-between px-1">
                  <h2
                    class="m-0 text-[11.5px] font-semibold tracking-[0.015em] text-[var(--z-fg-secondary)]"
                  >
                    {{ section.title }}
                  </h2>
                </div>
                <div class="grid auto-rows-fr grid-cols-2 gap-2.5">
                  <CategoryCard
                    v-for="cat in section.categories"
                    :key="cat.key"
                    :title="cat.title"
                    :description="cat.description"
                    :icon="cat.icon"
                    :show-description="cat.showDescription"
                    :plugin-count="cat.pluginCount"
                    @click="openCategoryDetail(cat)"
                  />
                </div>
              </div>

              <!-- Fixed / Random 区块 -->
              <div
                v-else-if="section.type === 'fixed' || section.type === 'random'"
                class="storefront-section flex flex-col gap-2"
              >
                <div
                  v-if="section.title || section.type === 'random'"
                  class="flex items-center justify-between px-1"
                >
                  <h2
                    v-if="section.title"
                    class="m-0 text-[11.5px] font-semibold tracking-[0.015em] text-[var(--z-fg-secondary)]"
                  >
                    {{ section.title }}
                  </h2>
                  <RefreshButton
                    v-if="section.type === 'random'"
                    @click="shuffleRandomSection(section)"
                  />
                </div>
                <div class="grid grid-cols-2 gap-2.5">
                  <PluginCard
                    v-for="plugin in section.plugins"
                    :key="plugin.name"
                    :plugin="plugin"
                    :installing-plugin="installingPlugin"
                    :download-state="downloadStates[plugin.name]"
                    :can-upgrade="canUpgrade(plugin)"
                    @click="openPluginDetail(plugin)"
                    @open="handleOpenPlugin(plugin)"
                    @download="downloadPlugin(plugin)"
                    @upgrade="handleUpgradePlugin(plugin)"
                  />
                </div>
              </div>
            </template>
          </div>
        </template>

        <!-- 降级模式：无 storefront 时平铺展示 -->
        <template v-else>
          <ZEmpty
            v-if="plugins.length === 0"
            :icon="Store"
            title="暂无插件"
            description="稍后刷新再试"
            class="min-h-[300px] flex-1 rounded-[10px] border border-solid border-[var(--z-card-border)] bg-[var(--z-surface)] shadow-[var(--z-card-shadow)]"
          />
          <div v-else class="grid grid-cols-2 gap-2.5">
            <PluginCard
              v-for="plugin in plugins"
              :key="plugin.name"
              :plugin="plugin"
              :installing-plugin="installingPlugin"
              :download-state="downloadStates[plugin.name]"
              :can-upgrade="canUpgrade(plugin)"
              @click="openPluginDetail(plugin)"
              @open="handleOpenPlugin(plugin)"
              @download="downloadPlugin(plugin)"
              @upgrade="handleUpgradePlugin(plugin)"
            />
          </div>
        </template>
      </ZPageShell>
    </Transition>

    <!-- 外层负责首页与分类的切换，内层与插件详情同帧滑动并保留分类滚动位置。 -->
    <Transition name="market-page">
      <div
        v-if="isCategoryDetailVisible && selectedCategory"
        class="absolute inset-0 z-10"
        :inert="isDetailVisible"
      >
        <Transition name="market-list">
          <CategoryDetail
            v-show="!isDetailVisible"
            :category="selectedCategory"
            :layout="getCategoryLayout(selectedCategory.key)"
            :installing-plugin="installingPlugin"
            :download-states="downloadStates"
            :plugin-map="pluginMap"
            :can-upgrade="canUpgrade"
            @back="closeCategoryDetail"
            @click-plugin="openPluginDetail"
            @open-plugin="handleOpenPlugin"
            @download-plugin="downloadPlugin"
            @upgrade-plugin="handleUpgradePlugin"
          />
        </Transition>
      </div>
    </Transition>

    <!-- 插件详情覆盖面板组件 -->
    <Transition
      name="market-page"
      @before-enter="detailEntered = false"
      @after-enter="detailEntered = true"
    >
      <PluginDetail
        v-if="isDetailVisible && selectedPlugin"
        :plugin="selectedPlugin"
        :defer-readme="!detailEntered"
        :is-loading="installingPlugin === selectedPlugin.name"
        :download-state="downloadStates[selectedPlugin.name]"
        :initial-tab="activeDetailTab"
        :target-comment-id="activeCommentId"
        @back="closePluginDetail"
        @open="handleOpenPlugin(selectedPlugin)"
        @open-folder="handleOpenFolder(selectedPlugin)"
        @download="downloadPlugin(selectedPlugin)"
        @upgrade="handleUpgradePlugin(selectedPlugin)"
        @uninstall="handleUninstallPlugin(selectedPlugin, $event)"
      />
    </Transition>
  </div>
</template>

<style scoped>
/* 相邻页面按同一进度移动一个视口宽度，使两页边缘在整个过渡中保持相接。 */
.market-list-enter-active,
.market-list-leave-active,
.market-page-enter-active,
.market-page-leave-active {
  transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
}

.market-list-enter-from,
.market-list-leave-to {
  transform: translateX(-100%);
}

.market-page-enter-from,
.market-page-leave-to {
  transform: translateX(100%);
}

/* Banner 舞台与轮播切换 */
.banner-stage {
  position: relative;
  aspect-ratio: 3.3 / 1;
  border-radius: 12px;
  border: 1px solid var(--z-card-border);
  box-shadow: var(--z-card-shadow);
  overflow: hidden;
}

.banner-item {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  width: 100%;
  height: 100%;
  background: transparent;
  opacity: 0;
  pointer-events: none;
  transform: scale(1.015);
  transition:
    opacity 0.55s ease,
    transform 0.75s ease;
}

.banner-item.active {
  opacity: 1;
  pointer-events: auto;
  transform: scale(1);
}

.banner-item.clickable {
  cursor: pointer;
}

.banner-item.clickable:hover {
  filter: brightness(0.97);
}

.banner-dots {
  position: absolute;
  left: 50%;
  bottom: 10px;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.28);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  pointer-events: auto;
}

.banner-dot {
  width: 6px;
  height: 6px;
  min-width: 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.55);
  cursor: pointer;
  padding: 0;
  transition:
    background-color 180ms ease,
    width 180ms ease;
}

.banner-dot.active {
  width: 16px;
  background: rgba(255, 255, 255, 0.95);
}

@media (prefers-reduced-motion: reduce) {
  .market-list-enter-active,
  .market-list-leave-active,
  .market-page-enter-active,
  .market-page-leave-active,
  .banner-item,
  .banner-dot {
    transition: none;
  }
}
</style>
