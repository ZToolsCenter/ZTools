import { describe, expect, it, vi } from 'vitest'
import { h, nextTick, ref } from 'vue'
import { loadVueSfc } from './helpers/loadVueSfc'
import { mountInVirtualDom } from './helpers/virtualDomRenderer'

const ZAppIcon = loadVueSfc('src/ui/components/ZAppIcon.vue')

const APPROVED_PALETTE = new Set([
  '#2E7CE8',
  '#29A65B',
  '#E35648',
  '#8C54EA',
  '#DE8A18',
  '#209C8B',
  '#6355DC',
  '#E86F24'
])

describe('ZAppIcon 应用与指令图标', () => {
  it.each([
    ['  设置', '设'],
    ['\t editor', 'E'],
    ['Figma', 'F'],
    ['👩🏽‍💻开发', '👩🏽‍💻']
  ])('缺图时按完整字素取「%s」的首字并使用实色纯白样式', (name, expected) => {
    const mounted = mountInVirtualDom(ZAppIcon, { src: '  ', name })
    try {
      const placeholder = mounted.container.querySelector('.z-app-icon-placeholder')!
      expect(placeholder.textContent).toBe(expected)
      expect(placeholder.getAttribute('aria-hidden')).toBe('true')
      expect(placeholder.hasClass('text-white')).toBe(true)
      expect(placeholder.hasClass('border')).toBe(false)
      expect(APPROVED_PALETTE.has(placeholder.style.backgroundColor)).toBe(true)
      expect(mounted.container.querySelector('img')).toBeNull()
    } finally {
      mounted.unmount()
    }
  })

  it.each(['', '   ', '\t\n'])('名称为空白「%s」时渲染灰蓝底白色四宫格占位图形', (name) => {
    const mounted = mountInVirtualDom(ZAppIcon, { src: '', name })
    try {
      const placeholder = mounted.container.querySelector('.z-app-icon-placeholder')!
      expect(placeholder.style.backgroundColor).toBe('#6E7B8C')
      expect(placeholder.textContent).toBe('')
      expect(placeholder.querySelector('.z-app-icon-glyph')).toBeNull()
      const motif = placeholder.querySelector('svg.z-app-icon-empty-motif')!
      expect(motif).not.toBeNull()
      expect(motif.querySelectorAll('rect')).toHaveLength(4)
    } finally {
      mounted.unmount()
    }
  })

  it('大尺寸支持双字符常见缩写，小尺寸与 fill 模式保持单字清晰度', () => {
    const cases: Array<{ name: string; size: number | 'fill'; expected: string }> = [
      { name: 'VS Code', size: 54, expected: 'VS' },
      { name: 'VS Code', size: 36, expected: 'VS' },
      { name: '7-Zip', size: 54, expected: '7Z' },
      { name: '7-Zip', size: 36, expected: '7Z' },
      { name: 'Figma', size: 54, expected: 'F' },
      { name: '飞书文档', size: 54, expected: '飞' },
      { name: 'VS Code', size: 24, expected: 'V' },
      { name: '7-Zip', size: 24, expected: '7' },
      { name: 'VS Code', size: 'fill', expected: 'V' },
      { name: '7-Zip', size: 'fill', expected: '7' }
    ]

    for (const item of cases) {
      const mounted = mountInVirtualDom(ZAppIcon, { name: item.name, size: item.size })
      try {
        const placeholder = mounted.container.querySelector('.z-app-icon-placeholder')!
        expect(placeholder.textContent).toBe(item.expected)
      } finally {
        mounted.unmount()
      }
    }
  })

  it('同名保持确定性底色，不同名称具备多色区分且名称切换时实时更新', async () => {
    const name = ref('VS Code')
    const mounted = mountInVirtualDom(() => h(ZAppIcon, { name: name.value, size: 54 }))
    const duplicate = mountInVirtualDom(ZAppIcon, { name: '  vs code  ', size: 24 })
    try {
      const firstPlaceholder = mounted.container.querySelector('.z-app-icon-placeholder')!
      const dupPlaceholder = duplicate.container.querySelector('.z-app-icon-placeholder')!
      const vsCodeColor = firstPlaceholder.style.backgroundColor
      expect(APPROVED_PALETTE.has(vsCodeColor)).toBe(true)
      expect(dupPlaceholder.style.backgroundColor).toBe(vsCodeColor)

      // 验证多组应用名会落入调色板中的多种颜色，而不是单一固定色。
      const observedColors = new Set<string>([vsCodeColor])
      for (const sample of ['飞书文档', '微信读书', 'Figma', '7-Zip', 'Chrome', 'Notion']) {
        name.value = sample
        await nextTick()
        const current = mounted.container.querySelector('.z-app-icon-placeholder')!
        expect(APPROVED_PALETTE.has(current.style.backgroundColor)).toBe(true)
        observedColors.add(current.style.backgroundColor)
      }
      expect(observedColors.size).toBeGreaterThanOrEqual(3)

      // 切换为空名称后切回四宫格灰蓝占位，再切回原名称恢复同一底色。
      name.value = '   '
      await nextTick()
      const emptyPlaceholder = mounted.container.querySelector('.z-app-icon-placeholder')!
      expect(emptyPlaceholder.style.backgroundColor).toBe('#6E7B8C')
      expect(emptyPlaceholder.querySelector('svg.z-app-icon-empty-motif')).not.toBeNull()

      name.value = 'VS Code'
      await nextTick()
      const restored = mounted.container.querySelector('.z-app-icon-placeholder')!
      expect(restored.textContent).toBe('VS')
      expect(restored.style.backgroundColor).toBe(vsCodeColor)
    } finally {
      mounted.unmount()
      duplicate.unmount()
    }
  })

  it('保留图片属性，加载失败后显示带替代文本的首字，切换图源后允许重试', async () => {
    const src = ref('ztools-icon://first')
    const onError = vi.fn()
    const mounted = mountInVirtualDom(() =>
      h(ZAppIcon, {
        src: src.value,
        name: 'editor',
        size: 32,
        alt: '编辑器',
        decoding: 'async',
        fetchpriority: 'high',
        onError
      })
    )
    try {
      const { container } = mounted
      const first = container.querySelector('img')!
      expect(first.getAttribute('src')).toBe(src.value)
      expect(first.getAttribute('alt')).toBe('编辑器')
      expect(first.getAttribute('draggable')).toBe('false')
      expect(first.getAttribute('decoding')).toBe('async')
      expect(first.getAttribute('fetchpriority')).toBe('high')
      expect(container.querySelector('.z-app-icon')?.style.width).toBe('32px')

      // 同一实例失败后应切换为可访问的首字占位。
      const error = first.trigger('error')
      await nextTick()
      expect(onError).toHaveBeenCalledExactlyOnceWith(error)
      expect(container.querySelector('img')).toBeNull()
      const placeholder = container.querySelector('.z-app-icon-placeholder')!
      expect(placeholder.textContent).toBe('E')
      expect(placeholder.getAttribute('role')).toBe('img')
      expect(placeholder.getAttribute('aria-label')).toBe('编辑器')

      // 先切到新图源，再回到曾经失败的地址，验证失败状态不会永久缓存。
      src.value = 'ztools-icon://second'
      await nextTick()
      expect(container.querySelector('img')?.getAttribute('src')).toBe(src.value)
      src.value = 'ztools-icon://first'
      await nextTick()
      expect(container.querySelector('img')?.getAttribute('src')).toBe(src.value)
      expect(container.querySelector('.z-app-icon-placeholder')).toBeNull()
    } finally {
      mounted.unmount()
    }
  })

  it('忽略已切换图源的迟到错误', async () => {
    const src = ref('ztools-icon://old')
    const onError = vi.fn()
    const mounted = mountInVirtualDom(() => h(ZAppIcon, { src: src.value, onError }))
    try {
      const oldImage = mounted.container.querySelector('img')!
      src.value = 'ztools-icon://new'
      await nextTick()
      const currentImage = mounted.container.querySelector('img')!
      expect(currentImage).not.toBe(oldImage)

      // 将旧请求的事件送到当前处理器，确保图源归属校验生效。
      currentImage.trigger('error', { target: oldImage })
      await nextTick()
      expect(onError).not.toHaveBeenCalled()
      expect(mounted.container.querySelector('img')?.getAttribute('src')).toBe(src.value)
    } finally {
      mounted.unmount()
    }
  })

  it('等待负缓存过期后以原 URL 恢复本地图标，并忽略同 URL 旧元素的迟到错误', async () => {
    vi.useFakeTimers()
    const src = 'ztools-icon://editor%2Eexe'
    const onError = vi.fn()
    const mounted = mountInVirtualDom(ZAppIcon, { src, name: 'editor', onError })
    try {
      const { container } = mounted
      const firstImage = container.querySelector('img')!
      const firstError = firstImage.trigger('error')
      firstImage.trigger('error')
      await nextTick()
      expect(onError).toHaveBeenCalledExactlyOnceWith(firstError)
      expect(container.querySelector('.z-app-icon-placeholder')?.textContent).toBe('E')

      // 整个负缓存期间维持占位，计时到期才用原地址创建新图片。
      await vi.advanceTimersByTimeAsync(30_000)
      expect(container.querySelector('img')).toBeNull()
      await vi.advanceTimersByTimeAsync(1_000)
      const retriedImage = container.querySelector('img')!
      expect(retriedImage).not.toBe(firstImage)
      expect(retriedImage.getAttribute('src')).toBe(src)

      retriedImage.trigger('error', { target: firstImage })
      retriedImage.trigger('load')
      await vi.advanceTimersByTimeAsync(120_000)
      expect(onError).toHaveBeenCalledExactlyOnceWith(firstError)
      expect(container.querySelector('img')).toBe(retriedImage)
      expect(container.querySelector('.z-app-icon-placeholder')).toBeNull()
    } finally {
      mounted.unmount()
      vi.useRealTimers()
    }
  })

  it('本地图标持续失败时最多重试两次并保留兜底插槽', async () => {
    vi.useFakeTimers()
    const src = 'ztools-icon://missing'
    const onError = vi.fn()
    const mounted = mountInVirtualDom(() =>
      h(ZAppIcon, { src, onError }, { fallback: () => h('span', { class: 'missing-icon' }) })
    )
    try {
      const { container } = mounted
      for (const delay of [31_000, 62_000]) {
        container.querySelector('img')!.trigger('error')
        await vi.advanceTimersByTimeAsync(delay - 1)
        expect(container.querySelector('.missing-icon')).not.toBeNull()
        expect(container.querySelector('img')).toBeNull()
        await vi.advanceTimersByTimeAsync(1)
        expect(container.querySelector('img')?.getAttribute('src')).toBe(src)
      }

      container.querySelector('img')!.trigger('error')
      await vi.advanceTimersByTimeAsync(120_000)
      expect(container.querySelector('.missing-icon')).not.toBeNull()
      expect(container.querySelector('img')).toBeNull()
      expect(onError).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      mounted.unmount()
      vi.useRealTimers()
    }
  })

  it('切换图源和卸载时取消尚未执行的重试', async () => {
    vi.useFakeTimers()
    const src = ref('ztools-icon://first')
    const mounted = mountInVirtualDom(() => h(ZAppIcon, { src: src.value }))
    try {
      mounted.container.querySelector('img')!.trigger('error')
      expect(vi.getTimerCount()).toBe(1)
      src.value = 'ztools-icon://second'
      await nextTick()
      expect(vi.getTimerCount()).toBe(0)
      const secondImage = mounted.container.querySelector('img')!
      expect(secondImage.getAttribute('src')).toBe(src.value)

      secondImage.trigger('error')
      expect(vi.getTimerCount()).toBe(1)
    } finally {
      mounted.unmount()
      const timerCount = vi.getTimerCount()
      vi.useRealTimers()
      expect(timerCount).toBe(0)
    }
  })

  it.each(['https://example.com/icon.png', 'data:image/png;base64,broken', 'file:///icon.png'])(
    '非本地图标协议 %s 失败后保持占位',
    async (src) => {
      vi.useFakeTimers()
      const mounted = mountInVirtualDom(ZAppIcon, { src, name: 'editor' })
      try {
        mounted.container.querySelector('img')!.trigger('error')
        await nextTick()
        expect(mounted.container.querySelector('.z-app-icon-placeholder')?.textContent).toBe('E')
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        mounted.unmount()
        vi.useRealTimers()
      }
    }
  )

  it('无图和加载失败时使用专用插槽，存在图源时优先展示图片', async () => {
    const src = ref<string>()
    const mounted = mountInVirtualDom(() =>
      h(
        ZAppIcon,
        { src: src.value, name: 'folder', size: 'fill' },
        {
          fallback: ({ initial }: { initial: string }) => h('span', { class: 'folder' }, initial)
        }
      )
    )
    try {
      const { container } = mounted
      expect(container.querySelector('.folder')?.textContent).toBe('F')
      expect(container.querySelector('.z-app-icon-placeholder')).toBeNull()

      // 加入真实图源时隐藏专用图形，失败后恢复插槽。
      src.value = 'ztools-icon://folder'
      await nextTick()
      expect(container.querySelector('.folder')).toBeNull()
      container.querySelector('img')!.trigger('error')
      await nextTick()
      expect(container.querySelector('.folder')?.textContent).toBe('F')
      expect(container.querySelector('.z-app-icon-placeholder')).toBeNull()
    } finally {
      mounted.unmount()
    }
  })
})
