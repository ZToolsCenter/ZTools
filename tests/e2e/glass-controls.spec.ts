import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')
const settingsUrl = 'http://127.0.0.1:15177'

/**
 * 在控件所在的主题中解析预期背景色。
 * @param item 提供主题变量的控件。
 * @param token 背景色变量名。
 * @returns 浏览器解析后的背景色。
 */
async function resolveBackground(item: Locator, token: string): Promise<string> {
  // 使用独立节点解析颜色，避免读取控件自身正在过渡的背景。
  return item.evaluate((element, variable) => {
    const probe = document.createElement('span')
    probe.style.cssText = `display:none;background-color:var(${variable})`
    element.append(probe)
    const color = getComputedStyle(probe).backgroundColor
    probe.remove()
    return color
  }, token)
}

/**
 * 验证设置导航当前项使用无静态高光的中性底色和左侧主题色竖条。
 * @param item 设置侧栏中应当激活的按钮。
 * @returns 样式与当前主题一致后结束的 Promise。
 * @throws 当前项标记或渲染样式不符合预期时抛出断言错误。
 */
async function expectCurrentItem(item: Locator): Promise<void> {
  await expect(item).toHaveAttribute('aria-current', 'page')
  // 由浏览器在当前主题下解析颜色，避免直接比较不同格式的 CSS 变量值。
  const colors = await item.evaluate((button) => {
    const probe = document.createElement('span')
    probe.style.cssText = 'display:none;color:var(--z-accent);background:var(--z-selection-bg)'
    button.append(probe)
    const { color, backgroundColor } = getComputedStyle(probe)
    probe.remove()
    return { accent: color, selection: backgroundColor }
  })
  await expect(item).toHaveCSS('background-color', colors.selection)
  // Tailwind 可能保留零尺寸阴影层，静止时不应出现有尺寸的顶光。
  await expect(item).toHaveCSS(
    'box-shadow',
    /^(?:none|(?:[^()]+\([^()]*\) 0px 0px 0px 0px(?: inset)?(?:, |$))+)$/
  )
  await expect(item).toHaveCSS('left', '3px', { pseudo: 'before' })
  await expect(item).toHaveCSS('width', '3px', { pseudo: 'before' })
  await expect(item).toHaveCSS('height', '14px', { pseudo: 'before' })
  await expect(item).toHaveCSS('background-color', colors.accent, { pseudo: 'before' })
}

/**
 * 在主窗口实测不同平台与材质属性下外层容器的圆角与根节点背景色解析结果，防止 Windows 10 直角窗出现圆角露底。
 *
 * @param host 主渲染进程窗口页面。
 * @returns 校验完成并恢复页面原始属性后结束的 Promise。
 * @throws 计算样式与预期圆角或背景色不一致时抛出断言错误。
 */
async function expectWin10SquareCornerBehavior(host: Page): Promise<void> {
  // 在页面内临时切换根节点平台类与材质属性，并在 finally 中恢复原始状态。
  const snapshot = await host.evaluate(() => {
    const root = document.documentElement
    const app = document.querySelector('#app') as HTMLElement | null
    const container = document.querySelector('.app-container') as HTMLElement | null
    const blurLayer = document.querySelector('.window-blur-layer') as HTMLElement | null
    const tintLayer = document.querySelector('.window-tint-layer') as HTMLElement | null
    const originalClass = root.className
    const originalMaterial = root.getAttribute('data-material')
    const originalWindowBlur = root.getAttribute('data-window-blur')
    const originalLightBg = root.style.getPropertyValue('--window-background-light')
    const originalDarkBg = root.style.getPropertyValue('--window-background-dark')

    /**
     * 读取 body、#app 与主容器当前计算后的圆角值。
     *
     * @returns 三层外框的 computed borderRadius 映射。
     */
    const readRadii = (): { body: string; app: string; container: string } => ({
      body: getComputedStyle(document.body).borderRadius,
      app: app ? getComputedStyle(app).borderRadius : '',
      container: container ? getComputedStyle(container).borderRadius : ''
    })

    try {
      // 1. 验证 Windows 10 实色模式（data-material="none"）：直角无裁切，且 :root 保持不透明画布、仅 body 承载半透明自定义色，避免双重叠加 Alpha。
      root.className = 'os-windows light'
      root.setAttribute('data-material', 'none')
      root.style.setProperty('--window-background-light', 'rgba(220, 38, 38, 0.5)')
      root.style.setProperty('--window-background-dark', 'rgba(185, 28, 28, 0.5)')
      const winNoneLight = {
        radii: readRadii(),
        rootBg: getComputedStyle(root).backgroundColor,
        bodyBg: getComputedStyle(document.body).backgroundColor
      }

      root.className = 'os-windows dark'
      const winNoneDark = {
        rootBg: getComputedStyle(root).backgroundColor,
        bodyBg: getComputedStyle(document.body).backgroundColor
      }

      // 2. 验证 Windows 11 亚克力模式保留 8px 圆角。
      root.className = 'os-windows light'
      root.setAttribute('data-material', 'acrylic')
      const winAcrylic = readRadii()

      // 3. 验证 Linux 透明窗口保留 8px 圆角，且模糊层/着色层定位在 #app 内不被 fixed 逃逸破坏圆角。
      root.className = 'os-linux light'
      root.removeAttribute('data-material')
      root.setAttribute('data-window-blur', 'on')
      const linux = {
        radii: readRadii(),
        appPosition: app ? getComputedStyle(app).position : '',
        blurPosition: blurLayer ? getComputedStyle(blurLayer).position : '',
        tintPosition: tintLayer ? getComputedStyle(tintLayer).position : '',
        blurOffsetParentId: blurLayer?.offsetParent?.id ?? '',
        tintOffsetParentId: tintLayer?.offsetParent?.id ?? ''
      }

      return { winNoneLight, winNoneDark, winAcrylic, linux }
    } finally {
      // 恢复主窗口原有平台类、材质属性与背景色变量，不影响后续用例。
      root.className = originalClass
      if (originalMaterial === null) {
        root.removeAttribute('data-material')
      } else {
        root.setAttribute('data-material', originalMaterial)
      }
      if (originalWindowBlur === null) {
        root.removeAttribute('data-window-blur')
      } else {
        root.setAttribute('data-window-blur', originalWindowBlur)
      }
      if (originalLightBg) {
        root.style.setProperty('--window-background-light', originalLightBg)
      } else {
        root.style.removeProperty('--window-background-light')
      }
      if (originalDarkBg) {
        root.style.setProperty('--window-background-dark', originalDarkBg)
      } else {
        root.style.removeProperty('--window-background-dark')
      }
    }
  })

  expect(snapshot.winNoneLight.radii).toEqual({ body: '0px', app: '0px', container: '0px' })
  expect(snapshot.winNoneLight.rootBg).toBe('rgb(244, 244, 244)')
  expect(snapshot.winNoneLight.bodyBg).toBe('rgba(220, 38, 38, 0.5)')
  expect(snapshot.winNoneDark.rootBg).toBe('rgb(48, 49, 51)')
  expect(snapshot.winNoneDark.bodyBg).toBe('rgba(185, 28, 28, 0.5)')
  expect(snapshot.winAcrylic).toEqual({ body: '8px', app: '8px', container: '8px' })
  expect(snapshot.linux).toEqual({
    radii: { body: '8px', app: '8px', container: '8px' },
    appPosition: 'relative',
    blurPosition: 'absolute',
    tintPosition: 'absolute',
    blurOffsetParentId: 'app',
    tintOffsetParentId: 'app'
  })
}

test('设置导航切换玻璃选中态，搜索开关支持键盘切换并保留焦点环', async ({ playwright }) => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-glass-controls-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let app: ElectronApplication | undefined
  try {
    // 同时隔离新旧数据目录，防止首次启动时迁移本机配置。
    await fs.mkdir(legacyRoot)
    app = await playwright._electron.launch({
      args: [projectRoot],
      cwd: projectRoot,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] => !!entry[1])
        ),
        ZTOOLS_DATA_ROOT: dataRoot,
        ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
        ZTOOLS_E2E: '1',
        ZTOOLS_SETTING_DEV_SERVER_URL: settingsUrl
      }
    })

    // 通过主窗口进入插件前，先在搜索态验证 Windows 10 直角窗口与亚克力/Linux 圆角裁切规则。
    const host = await app.firstWindow()
    await expect(host.locator('.app-container')).toBeVisible()
    await expectWin10SquareCornerBehavior(host)
    await host.locator('.search-input').fill('通用设置')
    await host.locator('.app-item, .list-item').filter({ hasText: '通用设置' }).first().click()
    const context = host.context()
    await expect.poll(() => context.pages().some((p) => p.url().startsWith(settingsUrl))).toBe(true)
    const settings = context.pages().find((p) => p.url().startsWith(settingsUrl))!
    const recent = settings.getByRole('switch', { name: '搜索框显示最近使用' })
    await expect(recent).toBeChecked()
    // 在实际渲染的轨道和滑块上验证高光，避免组件传入了样式类却没有命中按钮。
    await expect(recent).toHaveCSS('box-shadow', /inset/)
    await expect(recent.locator('[data-state="checked"]')).toHaveCSS('box-shadow', /inset/)
    const nav = settings.getByRole('navigation', { name: '设置导航' })
    const general = nav.getByRole('button', { name: '通用设置' })
    const about = nav.getByRole('button', { name: '关于' })
    await settings.mouse.move(0, 0)
    await expectCurrentItem(general)

    // 设置插件独立编译样式；未选中导航项的 hover 和图标的 group-hover 都要生效。
    const aboutIcon = about.locator('svg').first()
    const idleColor = await resolveBackground(about, '--z-fg-secondary')
    const hoverBg = await resolveBackground(about, '--z-hover')
    await about.hover()
    await expect(about).toHaveCSS('background-color', hoverBg)
    await expect(aboutIcon).toHaveCSS('color', await resolveBackground(about, '--z-fg'))

    // 保持 CSS :hover 命中，模拟抬指后浏览器留下的悬停，再切回 Electron 转发的鼠标。
    await about.dispatchEvent('pointerdown', { pointerType: 'touch' })
    await about.dispatchEvent('pointerup', { pointerType: 'touch' })
    await expect(about).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(aboutIcon).toHaveCSS('color', idleColor)
    await about.dispatchEvent('pointermove', { pointerType: '' })
    await expect(about).toHaveCSS('background-color', hoverBg)
    await settings.mouse.move(0, 0)
    await expect(about).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(aboutIcon).toHaveCSS('color', idleColor)

    // 只切换应用内搜索显示偏好，并检查键盘焦点确实绘制了外环。
    await recent.scrollIntoViewIfNeeded()
    await recent.press('Space')
    await expect(recent).not.toBeChecked()
    await expect(recent.locator('[data-state="unchecked"]')).toHaveCSS('box-shadow', /inset/)
    await expect(recent.and(settings.locator(':focus-visible'))).toBeVisible()
    await expect(recent).toHaveCSS('box-shadow', /0px 0px 0px [1-9][\d.]*px(?=,|$)/)

    // 移出指针以检查静止选中态，避免把悬停色当成默认底色。
    await about.click()
    await settings.mouse.move(0, 0)
    await expectCurrentItem(about)
    await expect(general).not.toHaveAttribute('aria-current', 'page')
    await expect(general).toHaveCSS('content', 'none', { pseudo: 'before' })

    // 仅用 Shift 切换到键盘焦点，保持卡片悬停且不触发外链。
    const github = settings.locator('div[role="button"]').filter({ hasText: 'GitHub' })
    await github.hover()
    await github.focus()
    await settings.keyboard.press('Shift')
    await expect(github.and(settings.locator(':focus-visible:hover'))).toBeVisible()
    await expect(github).toHaveCSS('outline-style', 'solid')
    await expect(github).not.toHaveCSS('outline-width', '0px')
    await expect(github).not.toHaveCSS('outline-color', /, 0\)$|\/ 0\)$/)

    // 在任务编辑器中检查选中标签的独立底色，避免旧版横线残留。
    await nav.getByRole('button', { name: '定时任务' }).click()
    await settings.getByRole('button', { name: '添加任务' }).click()
    const weekly = settings.getByRole('tab', { name: '每周' })
    await weekly.click()
    await settings.mouse.move(0, 0)
    await expect(weekly).toHaveAttribute('aria-selected', 'true')
    const activeBg = await resolveBackground(weekly, '--z-tab-active-bg')
    await expect(weekly).toHaveCSS('background-color', activeBg)
    await expect(weekly).toHaveCSS('content', 'none', { pseudo: 'after' })
    const daily = settings.getByRole('tab', { name: '每天', selected: false })
    await expect(daily).not.toHaveCSS('background-color', activeBg)

    // 新任务默认选中工作日，周末应保留未选中的底色。
    const weekdays = settings.locator('[aria-label="重复星期"]')
    const selectedDay = weekdays.locator('[data-state="on"]').first()
    const unselectedDay = weekdays.locator('[data-state="off"]').first()
    const solidBg = await resolveBackground(selectedDay, '--z-accent-solid')
    await expect(selectedDay).toHaveCSS('background-color', solidBg)
    await expect(unselectedDay).not.toHaveCSS('background-color', solidBg)

    // 悬停不能覆盖输入焦点，用相同缩放比例下的主题色细框校验四边。
    const name = settings.locator('#scheduled-task-name')
    await name.fill('每周任务')
    await name.hover()
    await expect(name).toBeFocused()
    const wrapper = name.locator('..')
    await expect(wrapper.and(settings.locator(':hover:focus-within'))).toBeVisible()
    const border = await wrapper.evaluate((field) => {
      const probe = document.createElement('span')
      probe.style.cssText = 'display:none;border:1px solid var(--z-accent)'
      field.append(probe)
      const expected = getComputedStyle(probe).border
      probe.remove()
      return expected
    })
    await expect(wrapper).toHaveCSS('border', border)
    await expect(wrapper).toHaveCSS('box-shadow', /0px 0px 0px 0\.5px inset/)
    // 排除 Tailwind 的零尺寸占位层，其余阴影均应内收。
    const shadows = await wrapper.evaluate((field) => getComputedStyle(field).boxShadow)
    for (const layer of shadows.split(/(?<=px|inset), /)) {
      expect(layer).toMatch(/ inset$| 0px 0px 0px 0px$/)
    }

    // 材质规则不能把浅色控件底色带入暗色主题。只切换测试页的媒体查询，不修改用户偏好。
    const lightSurfaces: string[] = []
    for (const scheme of ['light', 'dark'] as const) {
      await settings.emulateMedia({ colorScheme: scheme })
      await expect(settings.locator('html')).toHaveCSS('color-scheme', scheme)
      const surfaces = await wrapper.evaluate((field) => {
        const style = getComputedStyle(field)
        return ['--z-control', '--z-field-focus', '--z-tab-active-bg'].map((token) =>
          style.getPropertyValue(token).trim()
        )
      })
      expect(surfaces).not.toContain('')
      if (scheme === 'light') {
        lightSurfaces.push(...surfaces)
      } else {
        surfaces.forEach((value, index) => expect(value).not.toBe(lightSurfaces[index]))
      }
    }
  } finally {
    // 关闭实例后再清理本次创建的临时目录。
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
