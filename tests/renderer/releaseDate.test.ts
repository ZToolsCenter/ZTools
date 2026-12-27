import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchReleaseDate } from '../../internal-plugins/setting/src/views/AboutSetting/releaseDate'

describe('关于页发布日期', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('按安装的完整 Beta 标签查询，使用本地时区显示发布时间', async () => {
    const publishedAt = '2026-12-12T19:15:00Z'
    const request = vi
      .fn()
      .mockResolvedValue(Response.json({ tag_name: 'v3.3.1-beta.2', published_at: publishedAt }))
    vi.stubGlobal('fetch', request)

    expect(await fetchReleaseDate('3.3.1-beta.2')).toBe(
      new Date(publishedAt).toLocaleDateString('zh-CN')
    )
    expect(request).toHaveBeenCalledWith(
      'https://api.github.com/repos/ZToolsCenter/ZTools/releases/tags/v3.3.1-beta.2',
      expect.objectContaining({ credentials: 'omit', referrerPolicy: 'no-referrer' })
    )
  })

  it.each([
    { tag_name: 'v3.3.1', published_at: '2026-12-12T15:38:03Z' },
    { tag_name: 'v3.3.0', published_at: '2026-02-30T12:00:00Z' },
    { tag_name: 'v3.3.0', published_at: null }
  ])('忽略其他版本和无效发布日期 %o', async (release) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(release)))
    expect(await fetchReleaseDate('3.3.0')).toBe('')
  })

  it('版本未知时不发请求，离线或没有对应发布记录时不显示日期', async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
    vi.stubGlobal('fetch', request)

    expect(await fetchReleaseDate('未知')).toBe('')
    expect(request).not.toHaveBeenCalled()
    expect(await fetchReleaseDate('3.3.0')).toBe('')
    expect(await fetchReleaseDate('3.3.0')).toBe('')
  })
})
