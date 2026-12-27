import {
  expect,
  test,
  _electron as electron,
  type ElectronApplication,
  type Locator
} from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const projectRoot = path.resolve(__dirname, '../..')
const columns = 8
const collapsedCount = columns * 2

interface IconSample {
  timeMs: number
  windowHeight: number
  viewportBottom: number
  scrollTop: number
  icons: Array<{
    index: number
    visible: boolean
    src?: string | null
    complete?: boolean
    naturalWidth?: number
    loaded?: boolean
    loading?: string
    priority?: string
  }>
}

/**
 * 采集最近使用各格的可见性与图片状态，保留尚未挂载图片或已回退为占位符的格子。
 * @param section 最近使用分组
 * @returns 同一次布局下的滚动位置、窗口尺寸和图标状态
 */
async function readIcons(section: Locator): Promise<IconSample> {
  return section.evaluate((root) => {
    // 窗口扩高与列表展开异步完成，用两者交集判断图标是否真的进入可见区域。
    const scroller = root.closest<HTMLElement>('.scrollable-content')!
    const bounds = scroller.getBoundingClientRect()
    const top = Math.max(0, bounds.top)
    const bottom = Math.min(innerHeight, bounds.bottom)
    const icons = Array.from(root.querySelectorAll('.app-item'), (item, index) => {
      const image = item.querySelector('img')
      const rect = item.querySelector('.app-icon-wrap')!.getBoundingClientRect()
      return {
        index,
        visible: rect.bottom > top && rect.top < bottom && rect.height > 0,
        src: image?.getAttribute('src'),
        complete: image?.complete,
        naturalWidth: image?.naturalWidth,
        loaded: image?.classList.contains('is-loaded'),
        loading: image?.loading,
        priority: image?.fetchPriority
      }
    })
    return {
      timeMs: performance.now(),
      windowHeight: innerHeight,
      viewportBottom: bounds.bottom,
      scrollTop: scroller.scrollTop,
      icons
    }
  })
}

test('最近使用反复展开后首屏及滚动到底的最后两行图标均加载完成', async ({
  playwright: _playwright
}, testInfo) => {
  test.setTimeout(60_000)
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-recent-icons-'))
  const legacy = path.join(dataRoot, 'legacy')
  const samples: unknown[] = []
  let app: ElectronApplication | undefined
  try {
    // 使用各自独立的本地文件，避免首行缓存掩盖后续行的加载问题。
    await fs.mkdir(legacy)
    const now = Date.now()
    const history = await Promise.all(
      Array.from({ length: columns * 8 }, async (_, index) => {
        const name = `recent-${index}`
        const file = path.join(dataRoot, `${name}.svg`)
        await fs.writeFile(
          file,
          `<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36"><rect width="36" height="36" fill="hsl(${index * 5},70%,50%)"/></svg>`
        )
        return {
          name,
          path: file,
          type: 'file',
          icon: pathToFileURL(file).href,
          lastUsed: now - index,
          useCount: 1
        }
      })
    )
    app = await electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] => !!entry[1])
        ),
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacy,
        ZTOOLS_E2E: '1',
        ZTOOLS_SETTING_DEV_SERVER_URL: 'http://127.0.0.1:15177'
      }
    })
    const page = await app.firstWindow()
    await expect(page.locator('.search-input')).toBeVisible()
    // 等初始目录发布，避免首次后台校准重置折叠状态。
    await page.evaluate(async () => {
      await window.ztools.commands.getCatalog()
    })
    // 走真实数据库更新通知，让主页自行恢复历史并渲染折叠列表。
    const saved = await page.evaluate(
      (items) => window.ztools.dbPut('command-history', items),
      history
    )
    expect(saved?.ok).toBe(true)
    const section = page.locator('.collapsible-section').filter({ hasText: '最近使用' })
    const toggle = section.getByRole('button', { name: /最近使用/ })
    const items = section.locator('.app-item')
    const scroller = page.locator('.scrollable-content')

    for (const round of [1, 2]) {
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await expect(items).toHaveCount(collapsedCount)
      samples.push({ round, stage: '展开前', ...(await readIcons(section)) })
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await expect(items).toHaveCount(history.length)
      // 即使当前机器把窗口扩高分成多帧通知，也要覆盖新增首屏的实际请求优先级。
      const expanded = await readIcons(section)
      samples.push({ round, stage: '展开后', ...expanded })
      expect(expanded.icons.slice(0, columns).every((icon) => icon.priority === 'high')).toBe(true)
      expect(
        expanded.icons
          .slice(0, columns * 6)
          .every((icon) => icon.src === history[icon.index].icon && icon.loading === 'eager')
      ).toBe(true)
      expect(expanded.icons.at(-1)?.src).toBeNull()

      for (const stage of ['首屏', '底部']) {
        // 首屏未验证前不滚动，避免滚动触发观察器而掩盖展开时的漏载。
        if (stage === '底部') {
          await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight))
        }
        await expect
          .poll(
            async () => {
              const sample = await readIcons(section)
              samples.push({ round, stage, ...sample })
              const visible = sample.icons.filter((icon) => icon.visible)
              // 等窗口容纳滚动容器，再检查新增行或末尾两整行，防止空集合通过。
              if (sample.viewportBottom > sample.windowHeight + 1) return '等待窗口扩高'
              if (stage === '首屏') {
                if (sample.scrollTop !== 0 || visible.length <= collapsedCount)
                  return '等待首屏展开'
              } else if (
                sample.scrollTop <= 0 ||
                !sample.icons.slice(-2 * columns).every((icon) => icon.visible)
              ) {
                return '等待最后两行进入视口'
              }
              return visible.filter(
                (icon) =>
                  icon.src !== history[icon.index].icon ||
                  !icon.complete ||
                  !icon.naturalWidth ||
                  !icon.loaded
              )
            },
            { message: `第 ${round} 次展开，${stage}图标应全部加载` }
          )
          .toEqual([])
      }
      // 返回顶部后收起，第二次展开覆盖缓存命中与组件重新挂载。
      await scroller.evaluate((element) => element.scrollTo(0, 0))
      await toggle.click()
      await expect(items).toHaveCount(collapsedCount)
    }
  } finally {
    // 失败时也保留每次轮询的时序和未加载图片信息。
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
    await testInfo.attach('recent-icons.json', {
      body: JSON.stringify(samples, null, 2),
      contentType: 'application/json'
    })
  }
})
