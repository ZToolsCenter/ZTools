import { is } from '@electron-toolkit/utils'
import crypto from 'crypto'
import { app, ipcMain, nativeImage } from 'electron'
import fs from 'fs/promises'
import { LRUCache } from 'lru-cache'
import path from 'path'
import { fileURLToPath } from 'url'

const analysisCache = new LRUCache<string, ImageAnalysisResult>({ max: 512 })
const fileAnalysisCache = new LRUCache<string, FileAnalysisEntry>({ max: 512 })
const analysisInFlight = new Map<string, Promise<ImageAnalysisResult>>()

interface ImageAnalysisResult {
  isSimpleIcon: boolean // 是否是简单图标
  mainColor: string | null // 主色调（RGB hex）
  isDark: boolean // 主色调是否为深色
  needsAdaptation: boolean // 是否需要自适应
}

interface FileAnalysisEntry {
  mtimeMs: number
  ctimeMs: number
  size: number
  dev: number
  ino: number
  result: ImageAnalysisResult
}

/**
 * 生成无需反色适配的默认结果。
 * @returns 默认图片分析结果。
 */
function defaultAnalysis(): ImageAnalysisResult {
  return { isSimpleIcon: false, mainColor: null, isDark: false, needsAdaptation: false }
}

/**
 * 将文件 URL 和应用资源路径转换为统一的本地路径。
 * @param source 本地图片路径或文件 URL。
 * @returns 规范化的图片路径，不支持的 Vite 资源返回 undefined。
 * @throws 文件 URL 无法转换或开发图标无法解析时抛出错误。
 */
async function resolveImagePath(source: string): Promise<string | undefined> {
  // /@fs/ 是 Vite 的资源 URL，不能把它当作盘符根目录下的文件，也不能直接剥掉前缀读盘。
  if (source.startsWith('/@fs/')) {
    if (!is.dev) return
    const requested = decodeURIComponent(source.slice('/@fs/'.length).split(/[?#]/, 1)[0])
    const name = path.posix.basename(requested)
    if (!/^[\w-]+\.png$/i.test(name)) return

    // 仅从项目内的共享图标目录构造候选路径，兼容 Vite 对 POSIX 根斜杠的省略。
    const directory = path.join(app.getAppPath(), 'src', 'shared', 'assets', 'icons')
    const candidate = path.join(directory, name)
    const expected = candidate.replaceAll('\\', '/')
    if (requested !== expected && `/${requested}` !== expected) return

    // 拒绝通过图标符号链接跳到目录外，真实路径继续复用本地文件分析缓存。
    const [root, target] = await Promise.all([fs.realpath(directory), fs.realpath(candidate)])
    return path.dirname(target) === root ? target : undefined
  }
  const filePath = source.startsWith('file:') ? fileURLToPath(source) : source

  // Windows 会把 /src/ 判为绝对路径，先按 Vite 开发资源解析。
  if (filePath.startsWith('/src/')) {
    return path.join(app.getAppPath(), 'src', 'renderer', filePath.substring(1))
  }
  if (filePath.startsWith('./assets/') || filePath.startsWith('assets/')) {
    const appPath = app.getAppPath()
    const assetPath = filePath.replace(/^\.\//, '')
    const distPath = path.join(appPath, 'out', 'renderer', assetPath)

    // 开发模式优先使用已有的构建资源，缺失时回落到源码目录。
    if (is.dev) {
      try {
        await fs.access(distPath)
      } catch {
        return path.join(appPath, 'src', 'renderer', assetPath)
      }
    }
    return distPath
  }
  // 绝对路径保留原样交给文件系统解析，避免 path.normalize 在符号链接解析前错误折叠 `..`。
  return path.isAbsolute(filePath) ? filePath : path.join(app.getAppPath(), filePath)
}

/**
 * 用真实文件身份与元数据跳过未变化图片的读取、内容散列和像素分析。
 * @param filePath 本地图片路径（保留原始路径以维持符号链接解析语义）。
 * @returns 图片分析结果。
 * @throws 文件读取或图片处理失败时抛出错误。
 */
async function analyzeFile(filePath: string): Promise<ImageAnalysisResult> {
  const [stat, cacheKey] = await Promise.all([
    fs.stat(filePath).catch(() => undefined),
    typeof fs.realpath === 'function'
      ? fs.realpath(filePath).catch(() => filePath)
      : Promise.resolve(filePath)
  ])
  const cached = fileAnalysisCache.get(cacheKey)
  // 校验 mtimeMs/ctimeMs/size/dev/ino，避免保留修改时间的文件替换或符号链接切换命中旧结果。
  if (
    stat &&
    cached &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.ctimeMs === stat.ctimeMs &&
    cached.size === stat.size &&
    cached.dev === stat.dev &&
    cached.ino === stat.ino
  ) {
    return cached.result
  }

  // 元数据不可用时仍尝试读取图片，只有成功获取文件版本才写入前置缓存。
  const result = analyzeBuffer(await fs.readFile(filePath))
  if (stat) {
    fileAnalysisCache.set(cacheKey, {
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      size: stat.size,
      dev: stat.dev,
      ino: stat.ino,
      result
    })
  }
  return result
}

/**
 * 按图片内容分析像素，并复用相同图片内容的结果。
 * @param imageBuffer 原始图片内容。
 * @returns 图片颜色和自适应结果。
 */
function analyzeBuffer(imageBuffer: Buffer): ImageAnalysisResult {
  // 内容相同的不同来源共享分析结果。
  const bufferHash = crypto.createHash('md5').update(imageBuffer).digest('hex')
  const cached = analysisCache.get(bufferHash)
  if (cached) return cached

  const image = nativeImage.createFromBuffer(imageBuffer)
  if (image.isEmpty()) {
    const result = defaultAnalysis()
    analysisCache.set(bufferHash, result)
    return result
  }

  // 直接读取原始像素均匀采样，避免缩放插值产生杂色。
  const size = image.getSize()
  const data = image.toBitmap()
  const totalPixels = size.width * size.height
  const targetSamples = 1600 // 相当于分析一张 40x40 的图片
  const step = Math.max(1, Math.floor(totalPixels / targetSamples))

  const colorMap = new Map<string, number>()
  let opaquePixels = 0
  let totalSampled = 0
  let mainColor = ''
  let maxCount = 0

  // 按 BGRA 格式采样，忽略极低透明度像素对主色的干扰。
  for (let i = 0; i < data.length; i += 4 * step) {
    if (i + 3 >= data.length) break

    const a = data[i + 3]
    totalSampled++

    if (a > 20) {
      opaquePixels++
      const b = data[i]
      const g = data[i + 1]
      const r = data[i + 2]

      const key = `${r},${g},${b}`
      const count = (colorMap.get(key) || 0) + 1
      colorMap.set(key, count)

      if (count > maxCount) {
        maxCount = count
        mainColor = key
      }
    }
  }

  if (opaquePixels === 0) {
    const result = defaultAnalysis()
    analysisCache.set(bufferHash, result)
    return result
  }

  const [mainR, mainG, mainB] = mainColor.split(',').map(Number)
  const colorThreshold = 30
  let similarPixels = 0

  // 再次读取采样点即可统计与主色相近的像素，避免为采样结果分配对象。
  for (let i = 0; i < data.length; i += 4 * step) {
    if (i + 3 >= data.length) break

    const a = data[i + 3]

    if (a > 20) {
      const b = data[i]
      const g = data[i + 1]
      const r = data[i + 2]

      const distance = Math.sqrt(
        Math.pow(r - mainR, 2) + Math.pow(g - mainG, 2) + Math.pow(b - mainB, 2)
      )

      if (distance < colorThreshold) {
        similarPixels++
      }
    }
  }

  // 要求主色相似度超过 85%，并保留透明度和有效采样数要求以排除满铺图片。
  const transparencyRatio = (totalSampled - opaquePixels) / totalSampled
  const similarityRatio = similarPixels / opaquePixels
  const isPureColorIcon = similarityRatio > 0.85 && transparencyRatio > 0.1 && opaquePixels > 20

  if (!isPureColorIcon) {
    const result = defaultAnalysis()
    analysisCache.set(bufferHash, result)
    return result
  }

  const [r, g, b] = mainColor.split(',').map(Number)
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  const hexColor = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
  const result = {
    isSimpleIcon: true,
    mainColor: hexColor,
    isDark: luminance < 0.5,
    needsAdaptation: true
  }
  analysisCache.set(bufferHash, result)
  return result
}

/**
 * 分析图片主色，合并同一来源正在进行的分析。
 * @param imagePath 本地图片路径、文件 URL 或 Data URL。
 * @returns 图片颜色和自适应结果。不支持或处理失败时返回默认结果。
 */
export async function analyzeImage(imagePath: string): Promise<ImageAnalysisResult> {
  try {
    // 动态应用图标和远程图片不参与颜色分析。
    if (
      imagePath.startsWith('ztools-icon://') ||
      imagePath.startsWith('http://') ||
      imagePath.startsWith('https://')
    ) {
      return defaultAnalysis()
    }

    // 在查询进行中的任务前统一文件 URL 与本地路径，合并同文件的不同写法。
    const isDataUrl = imagePath.startsWith('data:image/')
    const source = isDataUrl ? imagePath : await resolveImagePath(imagePath)
    if (source === undefined) return defaultAnalysis()
    const pending = analysisInFlight.get(source)
    if (pending) return pending

    const task = Promise.resolve()
      .then(() => {
        if (!isDataUrl) return analyzeFile(source)
        return analyzeBuffer(Buffer.from(source.split(',')[1], 'base64'))
      })
      .catch((error: unknown) => {
        console.error('[ImageAnalysis] 图片分析失败:', error)
        return defaultAnalysis()
      })
      .finally(() => {
        // 完成或失败后释放来源，允许文件版本变化或瞬时故障恢复。
        analysisInFlight.delete(source)
      })
    analysisInFlight.set(source, task)
    return task
  } catch (error) {
    console.error('[ImageAnalysis] 图片分析失败:', error)
    return defaultAnalysis()
  }
}

/**
 * 注册图片分析 IPC 处理器。
 * @returns 无返回值。
 */
export function setupImageAnalysisAPI(): void {
  ipcMain.handle('analyze-image', (_event, imagePath: string) => analyzeImage(imagePath))
}
