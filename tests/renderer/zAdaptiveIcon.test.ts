import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { loadVueSfc } from './helpers/loadVueSfc'
import { mountInVirtualDom } from './helpers/virtualDomRenderer'

const ZAdaptiveIcon = loadVueSfc('src/ui/components/ZAdaptiveIcon.vue')

describe('ZAdaptiveIcon analysis IPC', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ['ztools-icon://encoded-app.exe', false],
    ['https://example.com/icon.png', false],
    ['http://example.com/icon.png', false],
    ['file:///plugin/icon.png', true],
    ['./plugin/icon.png', true],
    ['data:image/png;base64,cG5n', true]
  ])('handles %s with analysis IPC enabled = %s', async (src, shouldAnalyze) => {
    const analyzeImage = vi.fn().mockResolvedValue({ needsAdaptation: false })
    vi.stubGlobal('window', { ztools: { internal: { analyzeImage } } })

    // 虚拟 DOM 没有 IntersectionObserver，组件会通过其真实挂载逻辑立即加载。
    const mounted = mountInVirtualDom(ZAdaptiveIcon, { src, loading: 'eager', decoding: 'async' })
    try {
      await nextTick()
      expect(mounted.container.querySelector('img')?.getAttribute('src')).toBe(src)
      if (shouldAnalyze) expect(analyzeImage).toHaveBeenCalledExactlyOnceWith(src)
      else expect(analyzeImage).not.toHaveBeenCalled()
    } finally {
      mounted.unmount()
    }
  })
})
