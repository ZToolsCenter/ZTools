import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const projectRoot = path.resolve(__dirname, '../..')

test('搜索框粘贴和拖入文件时按首项显示缩略图，加载失败后换图可恢复', async ({
  playwright: _playwright
}, testInfo) => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-thumbnail-'))
  const legacy = path.join(dataRoot, 'legacy')
  let app: ElectronApplication | undefined
  try {
    // 用真实文件覆盖 URL 特殊字符、普通文件和扩展名正确但无法解码的图片。
    await fs.mkdir(legacy)
    const image = path.join(dataRoot, '照片 #50%.png')
    const text = path.join(dataRoot, '说明.txt')
    const broken = path.join(dataRoot, '损坏.png')
    await fs.copyFile(
      path.join(projectRoot, 'internal-plugins/system/public/screenshot.png'),
      image
    )
    await fs.writeFile(text, '说明')
    await fs.writeFile(broken, 'invalid png')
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
    const search = page.locator('.search-input')
    await expect(search).toBeVisible()
    // 只替换隔离实例的剪贴板查询，保留搜索框原有粘贴事件处理。
    await app.evaluate(
      ({ ipcMain }, file) => {
        ipcMain.removeHandler('get-last-copied-content')
        ipcMain.handle('get-last-copied-content', () => ({ type: 'file', data: [file] }))
      },
      { path: image, name: path.basename(image), isDirectory: false }
    )
    await page.evaluate(async () => {
      await window.ztools.commands.getCatalog()
      const input = document.createElement('input')
      input.type = 'file'
      input.multiple = true
      input.hidden = true
      document.querySelector('.search-box')!.append(input)
    })
    const picker = page.locator('.search-box input[type=file]')
    const files = page.locator('.pasted-files')
    const thumbnail = files.locator('img.file-thumbnail')
    const icon = files.locator('.file-icon')

    // 后续拖入时让有效图片排在非图和坏图之后，验证不会越过首项取图。
    for (const paths of [[image], [text, image], [broken, image], [image, text]]) {
      if (paths.length === 1) {
        await search.dispatchEvent('paste')
      } else {
        // 让事件从文件输入框冒泡到搜索框，保留 Electron 可解析的磁盘路径。
        await picker.setInputFiles(paths)
        await picker.evaluate((input: HTMLInputElement) => {
          const dataTransfer = new DataTransfer()
          for (const file of Array.from(input.files!)) dataTransfer.items.add(file)
          input.dispatchEvent(
            new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true })
          )
        })
      }
      await expect(files.locator('.file-name')).toHaveText(path.basename(paths[0]))
      await expect(files.locator('.file-count')).toHaveText(paths.length === 1 ? [] : ['2'])
      await expect(page.locator('.pasted-image-thumbnail')).toHaveCount(0)
      if (paths[0] !== image) {
        await expect(icon).toBeVisible()
        await expect(thumbnail).toHaveCount(0)
        continue
      }
      await expect(thumbnail).toBeVisible()
      await thumbnail.evaluate((img: HTMLImageElement) => img.decode())
      await expect(icon).toHaveCount(0)
      if (paths.length === 1) {
        // 单文件专属命令出现后再截取当前视口，避免截到首页或空白结果。
        await expect(page.getByText('复制路径', { exact: true }).first()).toBeVisible()
        await page.screenshot({ path: testInfo.outputPath('thumbnail.png') })
      }
    }
  } finally {
    // 先释放 Electron 持有的文件，再移除隔离数据。
    await app?.close()
    await fs.rm(dataRoot, { recursive: true, force: true })
  }
})
