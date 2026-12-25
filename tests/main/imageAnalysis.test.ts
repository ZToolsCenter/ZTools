import { describe, expect, it, vi } from 'vitest'

const createFromBuffer = vi.hoisted(() => vi.fn(() => ({ isEmpty: () => true })))

vi.mock('electron', () => ({ app: {}, ipcMain: {}, nativeImage: { createFromBuffer } }))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))

import { analyzeImage } from '../../src/main/api/shared/imageAnalysis'

/**
 * 生成具有不同字节内容的图片输入。
 * @param index 用于区分图片内容的数字。
 * @returns 图片分析入口支持的 Data URL。
 */
function image(index: number): string {
  return `data:image/png;base64,${Buffer.from(String(index)).toString('base64')}`
}

describe('image analysis cache', () => {
  it('evicts the least recently used result when the cache reaches 512 entries', async () => {
    for (let index = 0; index < 512; index++) await analyzeImage(image(index))
    expect(createFromBuffer).toHaveBeenCalledTimes(512)

    await analyzeImage(image(0))
    await analyzeImage(image(512))
    await analyzeImage(image(0))
    expect(createFromBuffer).toHaveBeenCalledTimes(513)

    await analyzeImage(image(1))
    expect(createFromBuffer).toHaveBeenCalledTimes(514)
  })
})
