import { z } from 'zod'

/**
 * 读取当前安装版本的 GitHub Release 日期，包含完整的预发布标签。
 * @param version 宿主应用版本号，不含前导 v。
 * @returns 按本地时区格式化的日期；无法确认发布时间时返回空字符串。
 */
export async function fetchReleaseDate(version: string): Promise<string> {
  if (!version || version === '未知') return ''

  // 更新目录中的发布日期属于待更新版本，这里只查询本机版本对应的标签。
  const tag = `v${version}`
  try {
    const response = await fetch(
      `https://api.github.com/repos/ZToolsCenter/ZTools/releases/tags/${encodeURIComponent(tag)}`,
      {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(5000)
      }
    )
    if (!response.ok) return ''

    // 只展示匹配标签的有效发布时间，不用创建时间或打包时间替代。
    const release = z
      .object({ tag_name: z.literal(tag), published_at: z.iso.datetime() })
      .safeParse(await response.json())
    return release.success ? new Date(release.data.published_at).toLocaleDateString('zh-CN') : ''
  } catch {
    // 日期是可选信息，离线或响应无法解析时仍可正常查看版本和检查更新。
    return ''
  }
}
