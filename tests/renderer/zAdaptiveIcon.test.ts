import { afterEach, describe, expect, it, vi } from 'vitest'
import { h, nextTick, reactive, ref, type SetupContext } from 'vue'
import { loadVueSfc } from './helpers/loadVueSfc'
import { mountInVirtualDom, TestElement } from './helpers/virtualDomRenderer'

const ZAdaptiveIcon = loadVueSfc('src/ui/components/ZAdaptiveIcon.vue')

type NotifyVisibility = (entries: { isIntersecting: boolean }[]) => void
const observe = vi.fn((_target: unknown, _notify: NotifyVisibility) => ({ isSupported: ref(true) }))
const ObservedIcon = loadVueSfc('src/ui/components/ZAdaptiveIcon.vue', {
  '@vueuse/core': { useIntersectionObserver: observe }
})

describe('ZAdaptiveIcon loading and analysis IPC', () => {
  afterEach(() => {
    observe.mockClear()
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
    const mounted = mountInVirtualDom(ZAdaptiveIcon, { src, loading: 'lazy', decoding: 'async' })
    try {
      await nextTick()
      expect(mounted.container.querySelector('img')?.getAttribute('src')).toBe(src)
      expect(mounted.container.querySelector('img')?.getAttribute('loading')).toBe('eager')
      if (shouldAnalyze) expect(analyzeImage).toHaveBeenCalledExactlyOnceWith(src)
      else expect(analyzeImage).not.toHaveBeenCalled()
    } finally {
      mounted.unmount()
    }
  })

  it('uses the final intersection and loads once without a second lazy gate', async () => {
    const src = './plugin/icon.png'
    const analyzeImage = vi.fn().mockResolvedValue({ needsAdaptation: false })
    vi.stubGlobal('window', { ztools: { analyzeImage } })
    const mounted = mountInVirtualDom(ObservedIcon, { src, loading: 'lazy' })
    try {
      const img = mounted.container.querySelector('img')!
      const notify = observe.mock.calls[0][1]
      // 同批最后一次已经离开时，不应提前请求图片或分析。
      notify([{ isIntersecting: true }, { isIntersecting: false }])
      await nextTick()
      expect(img.getAttribute('src')).toBeNull()
      expect(analyzeImage).not.toHaveBeenCalled()

      // 分析进行中和完成后的重复可见通知都应复用同一请求。
      notify([{ isIntersecting: false }, { isIntersecting: true }])
      notify([{ isIntersecting: true }])
      await nextTick()
      expect(img.getAttribute('src')).toBe(src)
      expect(img.getAttribute('loading')).toBe('eager')
      notify([{ isIntersecting: false }])
      notify([{ isIntersecting: true }])
      expect(analyzeImage).toHaveBeenCalledExactlyOnceWith(src)
    } finally {
      mounted.unmount()
    }
  })

  it('keeps a promoted source offscreen until the icon changes', async () => {
    const props = reactive({ src: './first.png', loading: 'lazy' })
    const analyzeImage = vi.fn().mockResolvedValue({ needsAdaptation: false })
    vi.stubGlobal('window', { ztools: { analyzeImage } })
    const mounted = mountInVirtualDom(() => h(ObservedIcon, { ...props }))
    try {
      const img = mounted.container.querySelector('img')!
      props.loading = 'eager'
      await nextTick()
      expect(img.getAttribute('src')).toBe(props.src)
      props.loading = 'lazy'
      await nextTick()
      expect(img.getAttribute('src')).toBe(props.src)
      expect(analyzeImage).not.toHaveBeenCalled()

      // 离屏复用组件时，新图源必须重新等待可见性。
      props.src = './next.png'
      await nextTick()
      expect(img.getAttribute('src')).toBeNull()
      observe.mock.calls[0][1]([{ isIntersecting: true }])
      await nextTick()
      expect(img.getAttribute('src')).toBe(props.src)
      expect(analyzeImage).toHaveBeenCalledExactlyOnceWith(props.src)
    } finally {
      mounted.unmount()
    }
  })

  it('requests only the first six rows on expand and prioritizes the first row and selection', async () => {
    vi.stubGlobal('HTMLElement', TestElement)
    const analyzeImage = vi.fn()
    vi.stubGlobal('window', { ztools: { analyzeImage } })
    // 保留真实折叠列表、网格和图标，仅替换与加载无关的拖拽和展示组件。
    const CollapsibleList = loadVueSfc('src/renderer/src/components/common/CollapsibleList.vue', {
      'vue-draggable-plus': { useDraggable: vi.fn() },
      '../../utils/highlight': { highlightMatch: (name: string) => name },
      '@ui/components/ZTooltip.vue': (_props: unknown, { slots }: SetupContext) =>
        slots.default?.(),
      '@ui/components/ZEmpty.vue': {},
      '@ui/components/ZIcon.vue': {},
      '@ui/components/ZAppIcon.vue': loadVueSfc('src/ui/components/ZAppIcon.vue', {
        './ZAdaptiveIcon.vue': ObservedIcon
      })
    })
    const apps = Array.from({ length: 80 }, (_, i) => ({
      name: String(i),
      path: String(i),
      icon: `./${i}.png`
    }))
    const expanded = ref(false)
    const mounted = mountInVirtualDom(() =>
      h(CollapsibleList, {
        title: '最近使用',
        apps,
        selectedIndex: 47,
        defaultVisibleRows: 2,
        expanded: expanded.value,
        'onUpdate:expanded': (value: boolean) => (expanded.value = value)
      })
    )
    try {
      const { container } = mounted
      expect(container.querySelectorAll('img')).toHaveLength(16)
      expect(container.querySelectorAll('img[src]')).toHaveLength(8)
      container.querySelector('.section-header')!.trigger('click')
      await nextTick()

      // 观察器尚未回调时，第六行末尾已经有真实图源，第七行继续等待。
      const images = container.querySelectorAll('img')
      expect(images).toHaveLength(80)
      expect(container.querySelectorAll('img[src]')).toHaveLength(48)
      expect(images[47].getAttribute('src')).toBe(apps[47].icon)
      expect(images[48].getAttribute('src')).toBeNull()
      expect(images[7].getAttribute('fetchpriority')).toBe('high')
      expect(images[8].getAttribute('fetchpriority')).toBe('auto')
      expect(images[47].getAttribute('fetchpriority')).toBe('high')
      expect(analyzeImage).not.toHaveBeenCalled()

      images[47].trigger('error')
      await nextTick()
      expect(container.querySelector('.z-app-icon-placeholder')?.textContent).toBe('4')
    } finally {
      mounted.unmount()
    }
  })
})
