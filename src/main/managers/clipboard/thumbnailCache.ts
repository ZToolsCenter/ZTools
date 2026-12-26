import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { nativeImage } from 'electron'
import { computeTextHash } from './writebackGuard'

const THUMBNAIL_WIDTH = 240
const MAX_CONCURRENT_GENERATIONS = 2

/**
 * 读取路径本身的状态，并区分路径不存在与其他读取失败。
 * @param target 要读取的文件或目录路径。
 * @returns 路径状态，不存在时为 null。
 * @throws 路径因其他原因不可读取时抛错。
 */
async function lstatIfExists(target: string): Promise<Awaited<ReturnType<typeof fs.lstat>> | null> {
  try {
    return await fs.lstat(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export class ClipboardThumbnailCache {
  private readonly pending = new Map<string, Promise<string | null>>()
  private readonly waitingGenerations: Array<() => void> = []
  private activeGenerations = 0

  /**
   * 配置原始图片和缩略图的存储目录。
   * @param imageDir 保存原图的目录。
   * @param thumbnailDir 保存缩略图的目录。
   * @returns 无返回值。
   */
  constructor(
    private readonly imageDir: string,
    private readonly thumbnailDir: string
  ) {}

  /**
   * 按需返回缩略图路径，小图直接返回原图路径。
   * @param imagePath 已保存的原图路径。
   * @returns 可读取的图片路径，无效或无法读取时为 null。
   */
  public async getImageThumbnail(imagePath: string): Promise<string | null> {
    const cacheDir = this.getImageCacheDir(imagePath)
    if (!cacheDir) return null

    // 共用进行中的生成操作，避免并发请求重复解码同一张图片。
    const pending = this.pending.get(cacheDir)
    if (pending) return pending
    const generation = this.loadThumbnail(imagePath, cacheDir)
    this.pending.set(cacheDir, generation)
    try {
      return await generation
    } finally {
      this.pending.delete(cacheDir)
    }
  }

  /**
   * 在原图删除后清理该图片的缓存。
   * @param imagePath 原图删除前的路径。
   * @returns 清理完成后结束的 Promise。
   */
  public async removeThumbnail(imagePath: string): Promise<void> {
    const cacheDir = this.getImageCacheDir(imagePath)
    if (!cacheDir) return

    // 等待已有生成操作退出，防止该操作在清理之后重新发布缓存。
    await this.pending.get(cacheDir)
    await this.removeCacheDir(cacheDir)
  }

  /**
   * 清空缩略图缓存，包括无对应历史记录的残留文件。
   * @returns 清理完成后结束的 Promise。
   */
  public async clearThumbnails(): Promise<void> {
    // 等待正在生成和排队的缩略图，避免清理后重新发布文件。
    await Promise.all(this.pending.values())
    await this.removeCacheDir(this.thumbnailDir)
  }

  /**
   * 从图片目录中的直属 PNG 文件路径派生缓存目录。
   * @param imagePath 待验证的原图路径。
   * @returns 该图片的缓存目录，路径无效时为 null。
   */
  private getImageCacheDir(imagePath: string): string | null {
    const isWindows = process.platform === 'win32'
    const segments = imagePath.split(isWindows ? /[\\/]/ : '/')
    if (
      !path.isAbsolute(imagePath) ||
      segments.includes('..') ||
      path.extname(imagePath).toLowerCase() !== '.png'
    ) {
      return null
    }
    const relative = path.relative(this.imageDir, imagePath)
    if (relative !== path.basename(imagePath) || (isWindows && relative.includes(':'))) return null

    const name = isWindows ? relative.toLowerCase() : relative
    return path.join(this.thumbnailDir, computeTextHash(name))
  }

  /**
   * 查找与源文件状态匹配的缓存，或解码原图并原子发布新缩略图。
   * @param imagePath 已通过词法校验的原图路径。
   * @param cacheDir 该图片的缓存目录。
   * @returns 原图或缩略图路径，读取或生成失败时为 null。
   */
  private async loadThumbnail(imagePath: string, cacheDir: string): Promise<string | null> {
    await this.acquireGenerationSlot()
    try {
      // 原图必须是真实文件，解析后的路径也必须留在图片目录。
      const source = await fs.lstat(imagePath)
      if (!source.isFile()) return null
      const [realDir, realImage] = await Promise.all([
        fs.realpath(this.imageDir),
        fs.realpath(imagePath)
      ])
      if (path.relative(realDir, path.dirname(realImage))) return null

      // 命中缓存前逐级验证目录和目标文件，拒绝链接和重定向。
      const filename = `${source.size}-${source.mtimeMs}.png`
      const existingCacheDir = await this.getRealCacheDir(cacheDir)
      if (existingCacheDir) {
        const thumbnail = path.join(existingCacheDir, filename)
        const cached = await lstatIfExists(thumbnail)
        if (cached) {
          if (cached.isSymbolicLink() || !cached.isFile()) return null
          const realThumbnail = await fs.realpath(thumbnail)
          return path.relative(thumbnail, realThumbnail) ? null : path.join(cacheDir, filename)
        }
        await this.removeCacheDir(cacheDir)
      }

      // 在解码原图前创建并验证目录，避免跨异步文件操作持有完整原图。
      const realCacheDir = await this.getRealCacheDir(cacheDir, true)
      if (!realCacheDir) return null
      const png = this.renderThumbnail(realImage)
      if (png === 'original') return imagePath
      if (!png) return null

      const temporary = path.join(realCacheDir, `${randomUUID()}.tmp`)
      try {
        await fs.writeFile(temporary, png, { flag: 'wx' })

        // 只在源文件和缓存目录仍符合校验时发布缩略图。
        const latest = await fs.lstat(realImage)
        if (!latest.isFile() || latest.size !== source.size || latest.mtimeMs !== source.mtimeMs) {
          return null
        }
        const currentCacheDir = await this.getRealCacheDir(cacheDir)
        if (!currentCacheDir || path.relative(realCacheDir, currentCacheDir)) return null
        await fs.rename(temporary, path.join(realCacheDir, filename))
        return path.join(cacheDir, filename)
      } finally {
        // 目录被替换时停止清理，避免通过重定向操作临时文件。
        const currentCacheDir = await this.getRealCacheDir(cacheDir).catch(() => null)
        if (currentCacheDir && !path.relative(realCacheDir, currentCacheDir)) {
          await fs.rm(temporary, { force: true })
        }
      }
    } catch {
      return null
    } finally {
      // 优先把当前名额交给排队请求，避免新请求插队超出上限。
      const next = this.waitingGenerations.shift()
      if (next) next()
      else this.activeGenerations--
    }
  }

  /**
   * 占用一个生成名额，满载时按请求顺序等待。
   * @returns 获得生成名额后结束的 Promise。
   */
  private async acquireGenerationSlot(): Promise<void> {
    if (this.activeGenerations < MAX_CONCURRENT_GENERATIONS) {
      this.activeGenerations++
      return
    }
    await new Promise<void>((resolve) => this.waitingGenerations.push(resolve))
  }

  /**
   * 同步解码并缩放原图，释放原图引用后再写文件。
   * @param realImage 已通过验证的原图真实路径。
   * @returns 缩略图 PNG 数据、小图标记或无效图片的 null。
   */
  private renderThumbnail(realImage: string): Buffer | 'original' | null {
    const image = nativeImage.createFromPath(realImage)
    if (image.isEmpty()) return null
    if (image.getSize().width <= THUMBNAIL_WIDTH) return 'original'
    return image.resize({ width: THUMBNAIL_WIDTH }).toPNG()
  }

  /**
   * 验证缩略图根目录以及指定的直属缓存目录。
   * @param directory 缩略图根目录或某张原图对应的缓存目录。
   * @param create 是否创建不存在的缓存目录。
   * @returns 缓存目录的真实路径，目录不存在时为 null。
   * @throws 目录无法访问、已重定向或类型不符时抛错。
   */
  private async getRealCacheDir(directory: string, create = false): Promise<string | null> {
    // 先解析根目录的父级，兼容 macOS 临时目录等系统路径别名。
    const realParent = await fs.realpath(path.dirname(this.thumbnailDir))
    const realThumbDir = await this.resolveDirectory(this.thumbnailDir, realParent, create)
    if (!realThumbDir || directory === this.thumbnailDir) return realThumbDir

    return this.resolveDirectory(
      path.join(realThumbDir, path.basename(directory)),
      realThumbDir,
      create
    )
  }

  /**
   * 验证目录不是链接，且实际位置与真实父目录下的预期位置一致。
   * @param directory 需要验证的目录路径。
   * @param realParent 已解析的父目录路径。
   * @param create 是否创建不存在的目录。
   * @returns 目录真实路径，目录不存在时为 null。
   * @throws 目录无法访问、已重定向或类型不符时抛错。
   */
  private async resolveDirectory(
    directory: string,
    realParent: string,
    create: boolean
  ): Promise<string | null> {
    const expected = path.join(realParent, path.basename(directory))
    let info = await lstatIfExists(directory)
    if (!info && create) {
      // 只创建当前一级目录，并重新检查其他任务是否在同一位置创建了目录。
      await fs.mkdir(expected).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      })
      info = await lstatIfExists(directory)
    }
    if (!info) return null
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error('缩略图缓存路径必须是真实目录')
    }

    // Windows 的 path.relative 会忽略路径大小写，同时保留目录边界。
    const realDirectory = await fs.realpath(directory)
    if (path.relative(expected, realDirectory)) throw new Error('缩略图缓存目录已重定向')
    return realDirectory
  }

  /**
   * 尝试移除缓存目录，清理失败时仍允许历史记录操作继续。
   * @param directory 要移除的缓存目录。
   * @returns 清理尝试结束的 Promise。
   */
  private async removeCacheDir(directory: string): Promise<void> {
    try {
      // 只对逐级验证过的真实目录执行递归删除。
      const realDirectory = await this.getRealCacheDir(directory)
      if (realDirectory) await fs.rm(realDirectory, { recursive: true, force: true })
    } catch (error) {
      console.warn('[Clipboard] 清理缩略图缓存失败:', error)
    }
  }
}
