import {
  expect,
  test,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')
const SETTINGS_ORIGIN = 'http://127.0.0.1:15177'

/**
 * 启动使用临时数据目录的 Electron 实例。
 * @param dataRoot 测试数据目录。
 * @param legacyRoot 隔离的旧数据目录。
 * @returns 已启动的 Electron 应用。
 */
async function launchTestApp(dataRoot: string, legacyRoot: string): Promise<ElectronApplication> {
  return electron.launch({
    args: [projectRoot],
    cwd: projectRoot,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => !!entry[1])
      ),
      ZTOOLS_DATA_ROOT: dataRoot,
      ZTOOLS_LEGACY_USER_DATA_PATH: legacyRoot,
      ZTOOLS_E2E: '1',
      ZTOOLS_SETTING_DEV_SERVER_URL: SETTINGS_ORIGIN
    }
  })
}

/**
 * 在设置插件页面中执行脚本，返回可序列化结果。
 * @param app 当前 Electron 实例。
 * @param script 要在设置插件页面执行的 JavaScript。
 * @returns 页面脚本返回值。
 */
async function executeInSettings<T>(app: ElectronApplication, script: string): Promise<T> {
  return app.evaluate(
    async ({ webContents }, { source, origin }) => {
      const contents = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith(origin))
      if (!contents) throw new Error('未找到设置插件 WebContentsView')
      return contents.executeJavaScript(source)
    },
    { source: script, origin: SETTINGS_ORIGIN }
  ) as Promise<T>
}

/**
 * 等待原生玻璃浮层菜单打开并返回菜单页面与菜单项定位器。
 * @param app 当前 Electron 实例。
 * @returns 浮层菜单页面及可见状态判断辅助。
 */
async function waitForOverlayMenu(app: ElectronApplication): Promise<Page> {
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some(
          (win) =>
            !win.isDestroyed() &&
            win.isVisible() &&
            win.webContents.getURL().includes('floating-overlay.html')
        )
      )
    )
    .toBe(true)
  return app.windows().find((page) => page.url().includes('floating-overlay.html'))!
}

/**
 * 断言原生玻璃浮层菜单已隐藏关闭。
 * @param app 当前 Electron 实例。
 * @returns 断言通过后结束的 Promise。
 */
async function expectOverlayMenuClosed(app: ElectronApplication): Promise<void> {
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some(
          (win) =>
            !win.isDestroyed() &&
            win.isVisible() &&
            win.webContents.getURL().includes('floating-overlay.html')
        )
      )
    )
    .toBe(false)
}

test('快捷键设置新增超级面板 tab，仅管理面板内容并支持添加、排序与删除', async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-super-panel-settings-'))
  const legacyRoot = path.join(dataRoot, 'legacy')
  let app: ElectronApplication | undefined

  try {
    await fs.mkdir(legacyRoot)
    app = await launchTestApp(dataRoot, legacyRoot)
    const host = await app.firstWindow()
    await host.locator('.search-input').fill('快捷键')
    await host.locator('.app-item, .list-item').filter({ hasText: '快捷键' }).first().click()
    const pages = host.context()
    await expect
      .poll(() => pages.pages().some((page) => page.url().startsWith(SETTINGS_ORIGIN)))
      .toBe(true)
    const settings = pages.pages().find((page) => page.url().startsWith(SETTINGS_ORIGIN))!
    const list = settings.locator('.scrollable-content')

    await list.getByRole('tab', { name: '超级面板', exact: true }).click()
    // 页面直接展示面板内容区，不再提供自动复制或预截图优化的全局开关。
    await expect(list.locator('.panel-empty-state')).toContainText('超级面板暂无内容')
    await expect(list.locator('.setting-row')).toHaveCount(0)
    await expect(list.getByText('自动复制选区', { exact: true })).toHaveCount(0)
    await expect(list.getByText('预截图优化', { exact: true })).toHaveCount(0)

    // 添加内容：详情层覆盖内容区，列表页隐藏并变为 inert。
    await list.getByRole('button', { name: '添加内容', exact: true }).click()
    const editor = settings.locator('.detail-panel')
    await expect(editor.locator('.topbar-title')).toHaveText('添加面板内容')
    await expect(list).toBeHidden()
    await expect(editor.locator('.editor-main')).toHaveCSS('display', 'grid')

    const groups = editor.locator('.plugin-selector-item')
    await expect(groups.filter({ hasText: '系统设置' })).toBeVisible()
    const settingGroup = groups.filter({ has: settings.getByText('设置', { exact: true }) }).first()
    await expect(settingGroup).toBeVisible()
    await settingGroup.click()
    const firstCommand = editor.locator('.command-selector-item').first()
    await expect(firstCommand).toBeVisible()
    const firstCommandName = (await firstCommand
      .locator('.selector-item-title')
      .textContent())!.trim()
    await firstCommand.click()
    await expect(editor.locator('.target-card')).toBeVisible()
    await editor.getByRole('button', { name: '确定', exact: true }).click()
    await expect(settings.locator('.detail-panel')).toHaveCount(0)
    await expect(list).toBeVisible()
    await expect(list.locator('.pinned-row .item-name').first()).toHaveText(firstCommandName)

    // 再次添加第二个指令，验证已固定项被过滤且可拖动排序。
    await list.getByRole('button', { name: '添加内容', exact: true }).click()
    await editor.locator('.plugin-selector-item').filter({ hasText: '系统设置' }).click()
    const secondCommand = editor.locator('.command-selector-item').nth(1)
    const secondCommandName = (await secondCommand
      .locator('.selector-item-title')
      .textContent())!.trim()
    await secondCommand.click()
    await editor.getByRole('button', { name: '确定', exact: true }).click()
    await expect(list.locator('.pinned-row')).toHaveCount(2)
    await expect(list.locator('.pinned-row .item-name').nth(1)).toHaveText(secondCommandName)

    const firstRow = list.locator('.pinned-row').nth(0)
    const secondRow = list.locator('.pinned-row').nth(1)
    await secondRow.dragTo(firstRow)
    await expect(list.locator('.pinned-row .item-name').nth(0)).toHaveText(secondCommandName)
    await expect
      .poll(() =>
        executeInSettings<any[]>(app!, `window.ztools.internal.dbGet('super-panel-pinned')`)
      )
      .toMatchObject([{ name: secondCommandName }, { name: firstCommandName }])

    // 相邻向下拖动时落到目标之后，不会因插入锚点取原位置而失效。
    await list.locator('.pinned-row').nth(0).dragTo(list.locator('.pinned-row').nth(1))
    await expect(list.locator('.pinned-row .item-name').nth(0)).toHaveText(firstCommandName)
    await expect(list.locator('.pinned-row .item-name').nth(1)).toHaveText(secondCommandName)

    // 拖拽重排过程中按 Escape 取消：先确认拖拽期间临时 DOM 顺序确已变化，再按 Escape 验证回滚且不持久化。
    const cancelSourceBox = (await list.locator('.pinned-row').nth(1).boundingBox())!
    const cancelTargetBox = (await list.locator('.pinned-row').nth(0).boundingBox())!
    await settings.mouse.move(
      cancelSourceBox.x + cancelSourceBox.width / 2,
      cancelSourceBox.y + cancelSourceBox.height / 2
    )
    await settings.mouse.down()
    await settings.mouse.move(
      cancelTargetBox.x + cancelTargetBox.width / 2,
      cancelTargetBox.y + cancelTargetBox.height / 2,
      { steps: 10 }
    )
    await expect(list.locator('.pinned-row .item-name').nth(0)).toHaveText(secondCommandName)
    await settings.keyboard.press('Escape')
    await settings.mouse.up()
    await expect(list.locator('.pinned-row .item-name').nth(0)).toHaveText(firstCommandName)
    await expect(list.locator('.pinned-row .item-name').nth(1)).toHaveText(secondCommandName)
    await settings.waitForTimeout(300)
    await expect
      .poll(() =>
        executeInSettings<any[]>(app!, `window.ztools.internal.dbGet('super-panel-pinned')`)
      )
      .toMatchObject([{ name: firstCommandName }, { name: secondCommandName }])

    // 删除内容需要确认，确认后持久化列表清空。
    await list.locator('.pinned-row').last().locator('.delete-btn').click()
    const dialog = settings.locator('[role="alertdialog"]')
    await expect(dialog.locator('.dialog-message')).toContainText(secondCommandName)
    await dialog.locator('.btn-danger').click()
    await expect(list.locator('.pinned-row')).toHaveCount(1)
    await expect
      .poll(() =>
        executeInSettings<any[]>(app!, `window.ztools.internal.dbGet('super-panel-pinned')`)
      )
      .toMatchObject([{ name: firstCommandName }])

    // 合并菜单：仅剩单个顶层指令时可单独新建文件夹。
    await list.locator('.pinned-row').first().locator('.merge-btn').click()
    let overlayMenu = await waitForOverlayMenu(app)
    await expect(overlayMenu.locator('[role="menuitem"]')).toHaveCount(1)
    await overlayMenu.getByRole('menuitem', { name: '单独新建文件夹', exact: true }).click()
    await expectOverlayMenuClosed(app)
    await expect(list.locator('.folder-card')).toHaveCount(1)
    await expect(list.locator('.folder-card .folder-item')).toHaveCount(1)
    await expect
      .poll(() =>
        executeInSettings<any[]>(app!, `window.ztools.internal.dbGet('super-panel-pinned')`)
      )
      .toMatchObject([{ isFolder: true, items: [{ name: firstCommandName }] }])

    // 点击文件夹名称进入内联改名：Esc 取消不持久化，Enter 确认后持久化新名称。
    await list.locator('.folder-card .folder-name-editable').click()
    const renameInput = list.locator('.folder-card .folder-rename-input')
    await expect(renameInput).toBeFocused()
    await renameInput.fill('临时名称')
    await renameInput.press('Escape')
    await expect(renameInput).toHaveCount(0)
    await expect(list.locator('.folder-card .folder-name-editable')).toHaveText('新文件夹')

    await list.locator('.folder-card .folder-name-editable').click()
    await renameInput.fill('常用工具')
    await renameInput.press('Enter')
    await expect(renameInput).toHaveCount(0)
    await expect(list.locator('.folder-card .folder-name-editable')).toHaveText('常用工具')
    await expect
      .poll(() =>
        executeInSettings<any[]>(app!, `window.ztools.internal.dbGet('super-panel-pinned')`)
      )
      .toMatchObject([{ isFolder: true, name: '常用工具' }])

    // 再添加一个顶层指令后，可通过菜单把它移入已有文件夹。
    await list.getByRole('button', { name: '添加内容', exact: true }).click()
    await editor.locator('.plugin-selector-item').filter({ hasText: '系统设置' }).click()
    const thirdCommand = editor.locator('.command-selector-item').first()
    await thirdCommand.click()
    await editor.getByRole('button', { name: '确定', exact: true }).click()
    await expect(list.locator('.pinned-row')).toHaveCount(1)

    await list.locator('.pinned-row').first().locator('.merge-btn').click()
    overlayMenu = await waitForOverlayMenu(app)
    // 菜单提供单独建组与移入现有文件夹，此时顶层没有其他普通指令可两两合并。
    await expect(overlayMenu.locator('[role="menuitem"]')).toHaveCount(2)
    await overlayMenu.locator('[role="menuitem"]', { hasText: '移入「' }).click()
    await expectOverlayMenuClosed(app)
    await expect(list.locator('.pinned-row')).toHaveCount(0)
    await expect(list.locator('.folder-card .folder-item')).toHaveCount(2)

    // 即使顶层有其他可合并指令，文件夹内子项也不展示合并按钮。
    await list.getByRole('button', { name: '添加内容', exact: true }).click()
    await editor.locator('.plugin-selector-item').filter({ hasText: '系统设置' }).click()
    const fourthCommand = editor.locator('.command-selector-item').first()
    await fourthCommand.click()
    await editor.getByRole('button', { name: '确定', exact: true }).click()
    await expect(list.locator('.pinned-row')).toHaveCount(1)
    await expect(list.locator('.folder-card .folder-item .merge-btn')).toHaveCount(0)

    // 顶层指令仍可通过菜单把自身合并进已有文件夹（沿用改名后的文件夹名）。
    await list.locator('.pinned-row .merge-btn').click()
    overlayMenu = await waitForOverlayMenu(app)
    await overlayMenu.getByRole('menuitem', { name: '移入「常用工具」文件夹', exact: true }).click()
    await expectOverlayMenuClosed(app)
    await expect(list.locator('.pinned-row')).toHaveCount(0)
    await expect(list.locator('.folder-card .folder-item')).toHaveCount(3)

    // 文件夹内部真实鼠标拖拽排序：将第 2 个子项拖到第 1 个子项位置，验证 UI 顺序与数据库持久化一致。
    const folderItems = list.locator('.folder-card .folder-item')
    const beforeFolderOrder = (await folderItems.locator('.item-name').allTextContents()).map(
      (text) => text.trim()
    )
    expect(beforeFolderOrder).toHaveLength(3)
    await folderItems.nth(1).dragTo(folderItems.nth(0))
    const expectedFolderOrder = [beforeFolderOrder[1], beforeFolderOrder[0], beforeFolderOrder[2]]
    await expect
      .poll(async () =>
        (await list.locator('.folder-card .folder-item .item-name').allTextContents()).map((text) =>
          text.trim()
        )
      )
      .toEqual(expectedFolderOrder)
    await expect
      .poll(async () => {
        const pinned = await executeInSettings<any[]>(
          app!,
          `window.ztools.internal.dbGet('super-panel-pinned')`
        )
        const folder = pinned?.find((entry) => entry.isFolder && entry.name === '常用工具')
        return folder?.items?.map((child: any) => child.name)
      })
      .toEqual(expectedFolderOrder)

    // 顶层两个普通指令通过菜单合并为一个新文件夹。
    const mergedPairNames: string[] = []
    for (let index = 0; index < 2; index++) {
      await list.getByRole('button', { name: '添加内容', exact: true }).click()
      await editor.locator('.plugin-selector-item').filter({ hasText: '系统设置' }).click()
      const command = editor.locator('.command-selector-item').first()
      mergedPairNames.push((await command.locator('.selector-item-title').textContent())!.trim())
      await command.click()
      await editor.getByRole('button', { name: '确定', exact: true }).click()
      await expect(list.locator('.pinned-row')).toHaveCount(index + 1)
    }

    await list
      .locator('.pinned-row')
      .filter({ has: settings.getByText(mergedPairNames[1], { exact: true }) })
      .locator('.merge-btn')
      .click()
    overlayMenu = await waitForOverlayMenu(app)
    await overlayMenu
      .getByRole('menuitem', { name: `与「${mergedPairNames[0]}」合并`, exact: true })
      .click()
    await expectOverlayMenuClosed(app)
    await expect(list.locator('.folder-card')).toHaveCount(2)
    await expect(list.locator('.pinned-row')).toHaveCount(0)
    await expect
      .poll(async () => {
        const pinned = await executeInSettings<any[]>(
          app!,
          `window.ztools.internal.dbGet('super-panel-pinned')`
        )
        return (
          Array.isArray(pinned) &&
          pinned.length === 2 &&
          pinned.some(
            (item) =>
              item.isFolder === true &&
              item.name === '常用工具' &&
              Array.isArray(item.items) &&
              item.items.length === 3
          ) &&
          pinned.some(
            (item) =>
              item.isFolder === true &&
              Array.isArray(item.items) &&
              item.items.length === 2 &&
              item.items.some((child: any) => child.name === mergedPairNames[0]) &&
              item.items.some((child: any) => child.name === mergedPairNames[1])
          )
        )
      })
      .toBe(true)

    // 从文件夹内拖到底部移出放置区：拖动时出现放置条，松手后子项追加到顶层末尾。
    const folderAFirstName = (await list
      .locator('.folder-card', { hasText: '常用工具' })
      .locator('.folder-item .item-name')
      .first()
      .textContent())!.trim()
    await settings.evaluate((childName) => {
      const row = Array.from(document.querySelectorAll('.folder-card .folder-item')).find(
        (el) => el.querySelector('.item-name')?.textContent?.trim() === childName
      )
      row?.dispatchEvent(
        new DragEvent('dragstart', {
          bubbles: true,
          cancelable: true,
          dataTransfer: new DataTransfer()
        })
      )
    }, folderAFirstName)
    const moveOutDropzone = list.locator('.move-out-dropzone')
    await expect(moveOutDropzone).toBeVisible()
    await moveOutDropzone.evaluate((zone) => {
      const dataTransfer = new DataTransfer()
      zone.dispatchEvent(
        new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer })
      )
      zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
    })
    await expect(moveOutDropzone).toHaveCount(0)
    await expect(list.locator('.pinned-row')).toHaveCount(1)
    await expect(list.locator('.pinned-row .item-name')).toHaveText(folderAFirstName)
    await expect
      .poll(() =>
        executeInSettings<any[]>(app!, `window.ztools.internal.dbGet('super-panel-pinned')`)
      )
      .toMatchObject([{ isFolder: true }, { isFolder: true }, { name: folderAFirstName }])

    // 拖出到顶层普通指令下半区：插入到该目标之后。
    const secondOutName = (await list
      .locator('.folder-card')
      .filter({ hasNotText: '常用工具' })
      .locator('.folder-item .item-name')
      .first()
      .textContent())!.trim()
    await settings.evaluate(
      ({ sourceName, clientYTargetSelector }) => {
        const row = Array.from(document.querySelectorAll('.folder-card .folder-item')).find(
          (el) => el.querySelector('.item-name')?.textContent?.trim() === sourceName
        )
        row?.dispatchEvent(
          new DragEvent('dragstart', {
            bubbles: true,
            cancelable: true,
            dataTransfer: new DataTransfer()
          })
        )
        const target = document.querySelector(clientYTargetSelector) as HTMLElement
        const rect = target.getBoundingClientRect()
        const dataTransfer = new DataTransfer()
        target.dispatchEvent(
          new DragEvent('drop', {
            bubbles: true,
            cancelable: true,
            clientY: rect.top + rect.height * 0.85,
            dataTransfer
          })
        )
      },
      { sourceName: secondOutName, clientYTargetSelector: '.pinned-row' }
    )
    await expect(list.locator('.pinned-row .item-name')).toHaveCount(3)
    const topNames = await list.locator('.pinned-row .item-name').allTextContents()
    expect(topNames.at(-1)).toBe(secondOutName)
    expect(topNames.indexOf(secondOutName)).toBeGreaterThan(topNames.indexOf(folderAFirstName))

    // 顶层指令真实鼠标拖拽到文件夹标题区：先验证 dragenter 阶段文件夹不提前跳位，再松手合并持久化。
    const mergeTargetFolder = list.locator('.folder-card', { hasText: '常用工具' })
    const beforeHeaderMergeFolderCount = await mergeTargetFolder.locator('.folder-item').count()
    const beforeHeaderMergeTopCount = await list.locator('.pinned-row').count()
    const topRowToMerge = list.locator('.pinned-row').last()
    const mergedToHeaderName = (await topRowToMerge.locator('.item-name').textContent())!.trim()

    // 验证可合并指令进入 .folder-header 时的 dragenter 被拦截并高亮，且不触发 Sortable 提前重排文件夹。
    const folderHeader = mergeTargetFolder.locator('.folder-header')
    const folderIndexBeforeDragEnter = await settings.evaluate(() => {
      const listEl = document.querySelector('.pinned-list')
      if (!listEl) return -1
      return Array.from(listEl.children).findIndex((child) =>
        child.textContent?.includes('常用工具')
      )
    })
    await settings.evaluate((sourceName) => {
      const sourceRow = Array.from(document.querySelectorAll('.pinned-row')).find(
        (el) => el.querySelector('.item-name')?.textContent?.trim() === sourceName
      )
      const header = Array.from(document.querySelectorAll('.folder-card'))
        .find((card) => card.textContent?.includes('常用工具'))
        ?.querySelector('.folder-header')
      const dataTransfer = new DataTransfer()
      sourceRow?.dispatchEvent(
        new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer })
      )
      header?.dispatchEvent(
        new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer })
      )
    }, mergedToHeaderName)
    await expect(folderHeader).toHaveClass(/(?:^|\s)drag-over(?:\s|$)/)
    const folderIndexAfterDragEnter = await settings.evaluate(() => {
      const listEl = document.querySelector('.pinned-list')
      if (!listEl) return -1
      return Array.from(listEl.children).findIndex((child) =>
        child.textContent?.includes('常用工具')
      )
    })
    expect(folderIndexAfterDragEnter).toBe(folderIndexBeforeDragEnter)
    // 清理上述合成 dragenter 会话后再执行真实鼠标拖拽合并。
    await settings.evaluate((sourceName) => {
      const sourceRow = Array.from(document.querySelectorAll('.pinned-row')).find(
        (el) => el.querySelector('.item-name')?.textContent?.trim() === sourceName
      )
      sourceRow?.dispatchEvent(
        new DragEvent('dragend', {
          bubbles: true,
          cancelable: true,
          dataTransfer: new DataTransfer()
        })
      )
    }, mergedToHeaderName)

    await topRowToMerge.dragTo(folderHeader)
    await expect(list.locator('.pinned-row')).toHaveCount(beforeHeaderMergeTopCount - 1)
    await expect(mergeTargetFolder.locator('.folder-item')).toHaveCount(
      beforeHeaderMergeFolderCount + 1
    )
    await expect(mergeTargetFolder.locator('.folder-item .item-name')).toContainText([
      mergedToHeaderName
    ])
    await expect
      .poll(async () => {
        const pinned = await executeInSettings<any[]>(
          app!,
          `window.ztools.internal.dbGet('super-panel-pinned')`
        )
        const folder = pinned?.find((entry) => entry.isFolder && entry.name === '常用工具')
        return (
          Array.isArray(folder?.items) &&
          folder.items.length === beforeHeaderMergeFolderCount + 1 &&
          folder.items.some((child: any) => child.name === mergedToHeaderName)
        )
      })
      .toBe(true)

    // 触摸中断（touchcancel）取消拖拽回归：真实鼠标拖拽使 Sortable 产生临时重排后，
    // 在有效落点上派发 touchcancel 再松手；若无 touchcancel 守卫，该次有效 drop 会持久化新顺序。
    const orderBeforeTouchCancel = (
      await mergeTargetFolder.locator('.folder-item .item-name').allTextContents()
    ).map((text) => text.trim())
    expect(orderBeforeTouchCancel.length).toBeGreaterThanOrEqual(2)
    const touchSourceBox = (await mergeTargetFolder.locator('.folder-item').nth(1).boundingBox())!
    const touchTargetBox = (await mergeTargetFolder.locator('.folder-item').nth(0).boundingBox())!
    await settings.mouse.move(
      touchSourceBox.x + touchSourceBox.width / 2,
      touchSourceBox.y + touchSourceBox.height / 2
    )
    await settings.mouse.down()
    await settings.mouse.move(
      touchTargetBox.x + touchTargetBox.width / 2,
      touchTargetBox.y + touchTargetBox.height / 2,
      { steps: 10 }
    )
    // 确认 Sortable 已将第 2 项临时重排至首位。
    await expect(mergeTargetFolder.locator('.folder-item .item-name').nth(0)).toHaveText(
      orderBeforeTouchCancel[1]
    )
    await settings.evaluate(() => {
      window.dispatchEvent(new Event('touchcancel', { bubbles: true, cancelable: true }))
    })
    await settings.mouse.up()
    await expect
      .poll(async () =>
        (await mergeTargetFolder.locator('.folder-item .item-name').allTextContents()).map((text) =>
          text.trim()
        )
      )
      .toEqual(orderBeforeTouchCancel)
    await settings.waitForTimeout(300)
    const pinnedAfterTouchCancel = await executeInSettings<any[]>(
      app!,
      `window.ztools.internal.dbGet('super-panel-pinned')`
    )
    const folderAfterTouchCancel = pinnedAfterTouchCancel?.find(
      (entry) => entry.isFolder && entry.name === '常用工具'
    )
    expect(folderAfterTouchCancel?.items.map((child: any) => child.name)).toEqual(
      orderBeforeTouchCancel
    )
  } finally {
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
