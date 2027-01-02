import { createHash } from 'node:crypto'
import path from 'node:path'

const DEFAULT_TTL_MS = 1500
const DEFAULT_PAUSE_MS = 300

/**
 * 计算文本的剪贴板历史哈希。
 * @param text Electron 剪贴板中的纯文本。
 * @returns 文本内容的哈希。
 */
export function computeTextHash(text: string): string {
  return createHash('md5').update(text).digest('hex')
}

/**
 * 计算图片的剪贴板历史哈希。
 * @param buffer Electron NativeImage 转出的 PNG 数据。
 * @returns 图片内容的哈希。
 */
export function computeBufferHash(buffer: Buffer): string {
  return createHash('md5').update(buffer).digest('hex')
}

/**
 * 按系统剪贴板中的路径顺序计算文件列表写入哈希。
 * @param filePaths 写入或读出的文件路径。
 * @returns 规范化绝对路径列表的哈希。
 */
export function computeFilePathsHash(filePaths: readonly string[]): string {
  const normalized = filePaths.map((filePath) => path.resolve(filePath))
  // 保留普通路径的历史哈希，同时区分 POSIX 上文件名中的分隔符。
  const content = normalized.some((filePath) => filePath.includes('|'))
    ? '\0' + JSON.stringify(normalized)
    : normalized.join('|')
  return computeTextHash(content)
}

export class ClipboardWritebackGuard {
  private activeWriteback: { hashes: Set<string>; expiresAt: number } | null = null
  private pausedUntil = 0

  /**
   * 登记一次待识别的应用内写入。
   * @param hash 待识别的内容哈希。
   * @param ttlMs 等待系统通知的最长时间，以毫秒计。
   * @returns 无返回值。
   */
  public suppressHash(hash: string, ttlMs?: number): void {
    this.suppressHashes([hash], ttlMs)
  }

  /**
   * 登记最近一次应用内写入的等价哈希。
   * @param hashes 写入内容的原始哈希与系统读回哈希。
   * @param ttlMs 等待系统通知的最长时间，以毫秒计。
   * @returns 无返回值。
   */
  public suppressHashes(hashes: readonly string[], ttlMs = DEFAULT_TTL_MS): void {
    // 系统剪贴板只保存当前内容，因此新写入替换上一次登记。
    const uniqueHashes = new Set(hashes.filter(Boolean))
    this.activeWriteback = uniqueHashes.size
      ? { hashes: uniqueHashes, expiresAt: Date.now() + ttlMs }
      : null
  }

  /**
   * 消费仍在有效期内的匹配写入。
   * @param hash 系统剪贴板当前内容的哈希。
   * @param alternateHash 同一次通知附带的另一种格式的哈希。
   * @returns 命中待识别写入时为 true。
   */
  public consumeIfSuppressed(hash: string, alternateHash?: string): boolean {
    const writeback = this.activeWriteback
    // 一次通知只能消费一次登记，双格式截图需同时匹配图片和文件两种写入。
    this.clearSuppressedHashes()
    if (!writeback || writeback.expiresAt <= Date.now()) return false
    return writeback.hashes.has(hash) || (!!alternateHash && writeback.hashes.has(alternateHash))
  }

  /**
   * 清除待识别的应用内写入。
   * @returns 无返回值。
   */
  public clearSuppressedHashes(): void {
    this.activeWriteback = null
  }

  /**
   * 为无法提供哈希的调用方短暂暂停采集。
   * @param durationMs 暂停时长，以毫秒计。
   * @returns 无返回值。
   */
  public pauseWatch(durationMs = DEFAULT_PAUSE_MS): void {
    this.pausedUntil = Date.now() + durationMs
  }

  /**
   * 判断当前是否处于兼容暂停期。
   * @returns 暂停期内为 true。
   */
  public isWatchPaused(): boolean {
    return Date.now() < this.pausedUntil
  }
}
