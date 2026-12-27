/* eslint-disable vue/one-component-per-file -- 仅在单测内定义多个 Reka 组件替身。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref, toRaw, watch, type Component } from 'vue'
import { loadVueSfc } from './helpers/loadVueSfc'
import { mountInVirtualDom, TestElement } from './helpers/virtualDomRenderer'

/**
 * 创建仅透传属性与插槽的轻量占位组件，便于在虚拟 DOM 单测中隔离 Reka UI 浏览器依赖。
 *
 * @param tag 渲染的原生标签名。
 * @param part 可选测试定位标识（写入 `data-test-part`）。
 * @returns Vue 组件定义。
 */
function createPassthroughComponent(tag = 'div', part?: string): Component {
  return defineComponent({
    inheritAttrs: false,
    setup(_, { attrs, slots }) {
      return () => h(tag, part ? { ...attrs, 'data-test-part': part } : attrs, slots.default?.())
    }
  })
}

/**
 * 为元素树补齐最小 `contains` 实现，模拟浏览器 DOM 的节点包含判断。
 *
 * @param root 容器元素。
 * @param candidate 待检测节点。
 * @returns `candidate` 位于 `root` 子树中时返回 true。
 */
function elementContains(root: TestElement, candidate: unknown): boolean {
  let cursor = candidate as TestElement | null
  while (cursor) {
    // 内存元素是可代理的普通对象，按原始实例比较才能复现 DOM 节点身份。
    if (toRaw(cursor) === toRaw(root)) return true
    cursor = cursor.parentNode
  }
  return false
}

describe('UI 无障碍与交互修复回归测试', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('ZSlider 使用无单位比例计算 tooltip 位置，端点、中点与边界值均正确且无百分比除法', async () => {
    const ZSlider = loadVueSfc('src/ui/components/ZSlider.vue', {
      'reka-ui': {
        SliderRoot: createPassthroughComponent('div', 'slider-root'),
        SliderTrack: createPassthroughComponent('div', 'slider-track'),
        SliderRange: createPassthroughComponent('div', 'slider-range'),
        SliderThumb: createPassthroughComponent('div', 'slider-thumb')
      }
    })

    const cases = [
      { modelValue: 0, min: 0, max: 100, expected: 'calc(0 * (100% - 16px) + 8px)' },
      { modelValue: 50, min: 0, max: 100, expected: 'calc(0.5 * (100% - 16px) + 8px)' },
      { modelValue: 100, min: 0, max: 100, expected: 'calc(1 * (100% - 16px) + 8px)' },
      { modelValue: 40, min: 20, max: 60, expected: 'calc(0.5 * (100% - 16px) + 8px)' },
      { modelValue: -10, min: 0, max: 100, expected: 'calc(0 * (100% - 16px) + 8px)' },
      { modelValue: 150, min: 0, max: 100, expected: 'calc(1 * (100% - 16px) + 8px)' },
      { modelValue: Number.NaN, min: 0, max: 100, expected: 'calc(0 * (100% - 16px) + 8px)' },
      { modelValue: 50, min: 50, max: 50, expected: 'calc(0 * (100% - 16px) + 8px)' }
    ]

    for (const testCase of cases) {
      const mounted = mountInVirtualDom(ZSlider, {
        modelValue: testCase.modelValue,
        min: testCase.min,
        max: testCase.max,
        showTooltip: true
      })
      try {
        await nextTick()
        const wrapper = mounted.container.children[0]
        wrapper.trigger('pointerdown')
        await nextTick()
        const tooltip = mounted.container
          .querySelectorAll('div')
          .find((el) => typeof el.style.left === 'string' && el.style.left.startsWith('calc('))
        expect(tooltip?.style.left).toBe(testCase.expected)
        expect(tooltip?.style.left).not.toContain('/ 100%')
      } finally {
        mounted.unmount()
      }
    }
  })

  it('ZConfirmDialog 限制 420px 网格轨道并支持标题正文任意断行，且使用 motion-safe 状态动画', async () => {
    const ZConfirmDialog = loadVueSfc('src/ui/components/ZConfirmDialog.vue', {
      'reka-ui': {
        AlertDialogRoot: createPassthroughComponent('div', 'alert-root'),
        AlertDialogPortal: createPassthroughComponent('div', 'alert-portal'),
        AlertDialogOverlay: createPassthroughComponent('div', 'alert-overlay'),
        AlertDialogContent: createPassthroughComponent('div', 'alert-content'),
        AlertDialogTitle: createPassthroughComponent('h2', 'alert-title'),
        AlertDialogDescription: createPassthroughComponent('p', 'alert-desc'),
        AlertDialogCancel: createPassthroughComponent('span', 'alert-cancel')
      }
    })

    const longKey = `plugin_data/${'very_long_ascii_document_key_segment_'.repeat(6)}`
    const mounted = mountInVirtualDom(ZConfirmDialog, {
      open: true,
      title: `删除文档 ${longKey}`,
      message: `确定要删除 ${longKey} 吗？`
    })
    try {
      await nextTick()
      const overlay = mounted.container.querySelector('[data-test-part="alert-overlay"]')!
      const content = mounted.container.querySelector('[data-test-part="alert-content"]')!
      const title = mounted.container.querySelector('[data-test-part="alert-title"]')!
      const desc = mounted.container.querySelector('[data-test-part="alert-desc"]')!
      const footer = mounted.container.querySelector('.dialog-footer')!

      // 网格单列限制为 minmax(0, 1fr) 并禁止水平溢出，防止长 ASCII 键撑出按钮。
      expect(content.hasClass('max-w-[420px]')).toBe(true)
      expect(content.hasClass('grid-cols-[minmax(0,1fr)]')).toBe(true)
      expect(content.hasClass('overflow-x-hidden')).toBe(true)
      expect(title.hasClass('[overflow-wrap:anywhere]')).toBe(true)
      expect(title.hasClass('min-w-0')).toBe(true)
      expect(desc.hasClass('[overflow-wrap:anywhere]')).toBe(true)
      expect(desc.hasClass('min-w-0')).toBe(true)
      expect(footer.hasClass('min-w-0')).toBe(true)

      // 仅在 motion-safe 下启用开关状态动画，移除特异性失效的 motion-reduce:animate-none。
      expect(overlay.className).toContain(
        'motion-safe:data-[state=open]:animate-[z-dialog-overlay-in_0.15s_ease-out_forwards]'
      )
      expect(overlay.className).toContain(
        'motion-safe:data-[state=closed]:animate-[z-dialog-overlay-out_0.12s_ease-in_forwards]'
      )
      expect(overlay.className).not.toContain('motion-reduce:animate-none')
      expect(content.className).toContain(
        'motion-safe:data-[state=open]:animate-[z-dialog-in_0.16s_cubic-bezier(0.22,1,0.36,1)_forwards]'
      )
      expect(content.className).toContain(
        'motion-safe:data-[state=closed]:animate-[z-dialog-out_0.12s_ease-in_forwards]'
      )
      expect(content.className).not.toContain('motion-reduce:animate-none')
    } finally {
      mounted.unmount()
    }
  })

  it('ZDialog 居中与底部抽屉均采用 motion-safe 状态动画，并支持 onOpenAutoFocus 自定义初始焦点', async () => {
    vi.stubGlobal('HTMLElement', TestElement)

    const ZDialog = loadVueSfc('src/ui/components/ZDialog.vue', {
      'reka-ui': {
        DialogRoot: createPassthroughComponent('div', 'dialog-root'),
        DialogPortal: createPassthroughComponent('div', 'dialog-portal'),
        DialogOverlay: createPassthroughComponent('div', 'dialog-overlay'),
        DialogContent: createPassthroughComponent('section', 'dialog-content'),
        DialogTitle: createPassthroughComponent('h2', 'dialog-title'),
        DialogDescription: createPassthroughComponent('p', 'dialog-desc'),
        DialogClose: createPassthroughComponent('button', 'dialog-close')
      }
    })

    for (const placement of ['center', 'bottom'] as const) {
      const customFocus = vi.fn((event: Event) => {
        event.preventDefault()
      })
      const Host = defineComponent({
        setup() {
          return () =>
            h(
              ZDialog,
              {
                open: true,
                title: '测试弹窗',
                placement,
                onOpenAutoFocus: customFocus
              },
              {
                default: () => [h('input', { type: 'text' })]
              }
            )
        }
      })

      const mounted = mountInVirtualDom(Host)
      try {
        await nextTick()
        const overlay = mounted.container.querySelector('[data-test-part="dialog-overlay"]')!
        const content = mounted.container.querySelector('[data-test-part="dialog-content"]')!
        const input = mounted.container.querySelector('input')!

        expect(overlay.className).toContain('motion-safe:data-[state=open]:animate-')
        expect(overlay.className).toContain('motion-safe:data-[state=closed]:animate-')
        expect(overlay.className).not.toContain('motion-reduce:animate-none')
        expect(content.className).toContain('motion-safe:data-[state=open]:animate-')
        expect(content.className).toContain('motion-safe:data-[state=closed]:animate-')
        expect(content.className).not.toContain('motion-reduce:animate-none')

        // 调用方拦截初始焦点后，不再落到正文 input。
        content.trigger('openautofocus')
        expect(customFocus).toHaveBeenCalledTimes(1)
        expect(input.focused).toBe(false)
      } finally {
        mounted.unmount()
      }
    }
  })

  it('ContextMenuWindow 为 menu/listbox 维护有效稳定的 aria-activedescendant，覆盖无高亮、禁用、分隔与多级', async () => {
    let positionedHandler: ((data: any) => void) | null = null
    let submenuStateHandler: ((data: any) => void) | null = null
    let keydownHandler: ((event: any) => void) | null = null

    vi.stubGlobal('document', {
      fonts: { status: 'loaded', ready: Promise.resolve() },
      documentElement: { scrollTop: 0 },
      body: { scrollTop: 0 }
    })
    vi.stubGlobal('window', {
      requestAnimationFrame: (cb: () => void) => {
        cb()
        return 1
      },
      ztools: {
        onContextMenuPositioned: (fn: (data: any) => void) => {
          positionedHandler = fn
          return () => {}
        },
        onContextMenuSubmenuState: (fn: (data: any) => void) => {
          submenuStateHandler = fn
          return () => {}
        },
        sendContextMenuReady: vi.fn(),
        sendContextMenuSelect: vi.fn(),
        sendContextMenuClose: vi.fn(),
        sendContextMenuOpenSubmenu: vi.fn(),
        sendContextMenuCloseSubmenus: vi.fn(),
        sendContextMenuSubmenuEnter: vi.fn()
      }
    })

    const ContextMenuWindow = loadVueSfc(
      'src/renderer/src/components/contextMenu/ContextMenuWindow.vue',
      {
        '@vueuse/core': {
          useEventListener: (_target: unknown, eventName: string, fn: (event: any) => void) => {
            if (eventName === 'keydown') keydownHandler = fn
          }
        },
        '@ui/components/ZIcon.vue': {
          __esModule: true,
          default: createPassthroughComponent('span', 'z-icon')
        },
        '@renderer/utils/waitForPaint': {
          createPaintWaiter: () => ({
            wait: () => Promise.resolve(),
            cancel: () => {}
          })
        }
      }
    )

    const menuData = ref<any>({
      requestId: 10,
      depth: 0,
      levelId: 1,
      role: 'menu',
      workArea: { width: 800, height: 600 },
      items: [
        { id: 'disabled-item', label: '禁用项', disabled: true },
        { type: 'separator' },
        {
          id: 'parent-item',
          label: '子菜单',
          submenu: [{ id: 'sub-1', label: '子项 1' }]
        },
        { id: 'normal-item', label: '普通项' }
      ]
    })

    const Host = defineComponent({
      setup() {
        return () => h(ContextMenuWindow, { data: menuData.value })
      }
    })

    const mounted = mountInVirtualDom(Host)
    try {
      await nextTick()
      await Promise.resolve()
      await nextTick()

      const getSurface = (): TestElement => mounted.container.querySelector('.glass-context-menu')!
      // 1. 普通菜单初始无高亮时不应输出 aria-activedescendant，分割线也不应分配交互 ID。
      expect(getSurface().getAttribute('role')).toBe('menu')
      expect(getSurface().getAttribute('aria-activedescendant')).toBeNull()
      expect(getSurface().querySelector('[role="separator"]')?.getAttribute('id')).toBeNull()

      // 定位后跳过禁用项与分隔线，多级子菜单状态仅接受有效可用父条目。
      positionedHandler?.({ requestId: 10, depth: 0, levelId: 1, focusFirst: false })
      await nextTick()
      expect(getSurface().focused).toBe(true)

      // 非法指向禁用项或分隔线时，aria-activedescendant 仍保持为空。
      submenuStateHandler?.({ requestId: 10, depth: 0, levelId: 1, parentIndex: 0 })
      await nextTick()
      expect(getSurface().getAttribute('aria-activedescendant')).toBeNull()
      submenuStateHandler?.({ requestId: 10, depth: 0, levelId: 1, parentIndex: 1 })
      await nextTick()
      expect(getSurface().getAttribute('aria-activedescendant')).toBeNull()

      // 指向有效父条目时回退暴露该行稳定 ID，并同步 aria-expanded。
      submenuStateHandler?.({ requestId: 10, depth: 0, levelId: 1, parentIndex: 2 })
      await nextTick()
      const parentRow = getSurface().querySelector('[data-row="2"]')!
      expect(parentRow.getAttribute('id')).toBe('context-menu-10-0-1-row-2')
      // 内存渲染器将布尔 true 保存为空字符串，false 则移除属性。
      expect(parentRow.getAttribute('aria-expanded')).toBe('')
      expect(getSurface().getAttribute('aria-activedescendant')).toBe('context-menu-10-0-1-row-2')

      // 方向键向下从展开中的父条目 2 移至 3，再循环跳过禁用项 0 与分隔线 1 回到 2。
      keydownHandler?.({ key: 'ArrowDown', preventDefault: vi.fn() })
      await nextTick()
      expect(getSurface().getAttribute('aria-activedescendant')).toBe('context-menu-10-0-1-row-3')
      keydownHandler?.({ key: 'ArrowDown', preventDefault: vi.fn() })
      await nextTick()
      expect(getSurface().getAttribute('aria-activedescendant')).toBe('context-menu-10-0-1-row-2')

      // 2. 切换为 listbox 模式：跳过已勾选的禁用项，初始高亮首个已勾选且可用选项。
      menuData.value = {
        requestId: 11,
        depth: 0,
        levelId: 2,
        role: 'listbox',
        workArea: { width: 800, height: 600 },
        items: [
          { id: 'opt-0', label: '禁用已选', type: 'checkbox', checked: true, disabled: true },
          { id: 'opt-1', label: '可用已选', type: 'checkbox', checked: true },
          { id: 'opt-2', label: '其他选项', type: 'checkbox', checked: false }
        ]
      }
      await nextTick()
      await Promise.resolve()
      await nextTick()

      expect(getSurface().getAttribute('role')).toBe('listbox')
      expect(getSurface().getAttribute('aria-activedescendant')).toBe('context-menu-11-0-2-row-1')
      expect(getSurface().querySelector('[data-row="0"]')?.getAttribute('aria-disabled')).toBe(
        'true'
      )

      // 3. 全部禁用菜单在 focusFirst 展开后不产生悬挂引用。
      menuData.value = {
        requestId: 12,
        depth: 1,
        levelId: 3,
        role: 'menu',
        workArea: { width: 800, height: 600 },
        items: [{ id: 'only-disabled', label: '不可用', disabled: true }]
      }
      await nextTick()
      await Promise.resolve()
      await nextTick()
      positionedHandler?.({ requestId: 12, depth: 1, levelId: 3, focusFirst: true })
      await nextTick()
      expect(getSurface().getAttribute('aria-activedescendant')).toBeNull()
    } finally {
      mounted.unmount()
    }
  })

  it('ZMultiSelectPanel 优先聚焦已选可用项或首个可用项，异值同步不夺走用户停留项，且 FloatingOverlayWindow 后续同步和测量不抢焦点', async () => {
    const highlightedKeys: string[] = []
    const focusState: { current: TestElement | null } = { current: null }
    let mountedPanelContainer: TestElement | null = null

    const proto = TestElement.prototype as TestElement & {
      getBoundingClientRect?: () => { width: number; height: number }
      contains?: (node: unknown) => boolean
    }
    const originalFocus = TestElement.prototype.focus
    proto.getBoundingClientRect = () => ({ width: 220, height: 140 })
    proto.contains = function (node: unknown): boolean {
      return elementContains(this, node)
    }
    TestElement.prototype.focus = function (): void {
      originalFocus.call(this)
      focusState.current = toRaw(this)
    }

    try {
      const ListboxRootStub = defineComponent({
        inheritAttrs: false,
        props: {
          modelValue: { type: Array, default: () => [] },
          keepFocusOnValueChange: { type: Boolean, default: false }
        },
        setup(props, { slots, expose }) {
          expose({
            highlightItem: (value: string) => {
              highlightedKeys.push(value)
              const matched = mountedPanelContainer
                ?.querySelectorAll('[role="option"]')
                .find((el) => el.getAttribute('data-option-key') === value)
              if (matched) {
                for (const opt of mountedPanelContainer?.querySelectorAll('[role="option"]') ??
                  []) {
                  opt.removeAttribute('data-highlighted')
                }
                matched.setAttribute('data-highlighted', '')
                matched.focus()
              }
            }
          })

          // 复现 Reka 2.12 ListboxRoot.vue:649：即使开启 keepFocusOnValueChange，面板内已聚焦时异值同步仍会重设焦点到新已选项。
          watch(
            () => props.modelValue as string[],
            (nextKeys) => {
              if (!mountedPanelContainer || !focusState.current) return
              if (!elementContains(mountedPanelContainer, focusState.current)) return
              const firstKey = nextKeys[0]
              if (!firstKey) return
              const hijacked = mountedPanelContainer
                .querySelectorAll('[role="option"]')
                .find(
                  (el) =>
                    el.getAttribute('data-option-key') === firstKey &&
                    el.getAttribute('data-disabled') === null
                )
              if (hijacked) {
                for (const opt of mountedPanelContainer.querySelectorAll('[role="option"]')) {
                  opt.removeAttribute('data-highlighted')
                }
                hijacked.setAttribute('data-highlighted', '')
                hijacked.focus()
              }
            }
          )

          return () =>
            h(
              'div',
              {
                'data-test-part': 'listbox-root',
                'data-keep-focus': props.keepFocusOnValueChange ? 'true' : 'false'
              },
              slots.default?.()
            )
        }
      })

      const ListboxItemStub = defineComponent({
        inheritAttrs: false,
        props: {
          value: { type: String, required: true },
          disabled: { type: Boolean, default: false }
        },
        setup(props, { attrs, slots }) {
          return () =>
            h(
              'div',
              {
                ...attrs,
                role: 'option',
                'data-disabled': props.disabled ? '' : undefined,
                'aria-disabled': props.disabled ? 'true' : undefined
              },
              slots.default?.()
            )
        }
      })

      vi.stubGlobal('document', {
        get activeElement() {
          return focusState.current
        },
        documentElement: { scrollTop: 0 },
        body: { scrollTop: 0 }
      })

      const ZMultiSelectPanel = loadVueSfc('src/ui/components/panels/ZMultiSelectPanel.vue', {
        'reka-ui': {
          ListboxRoot: ListboxRootStub,
          ListboxContent: createPassthroughComponent('div', 'listbox-content'),
          ListboxItem: ListboxItemStub,
          ListboxItemIndicator: createPassthroughComponent('span', 'listbox-indicator')
        }
      })

      // 1. 存在已选禁用项与已选可用项时，跳过禁用项聚焦首个已选可用项。
      const panelValues = ref<Array<string | number>>(['a', 'c'])
      const panelOptions = ref([
        { label: 'A', value: 'a', disabled: true },
        { label: 'B', value: 'b' },
        { label: 'C', value: 'c' }
      ])
      let panelInstance: { focusInitialOption: () => boolean } | null = null
      const PanelHost = defineComponent({
        setup() {
          return () =>
            h(ZMultiSelectPanel, {
              ref: (inst: unknown) => {
                panelInstance = inst as { focusInitialOption: () => boolean } | null
              },
              values: panelValues.value,
              options: panelOptions.value
            })
        }
      })

      const mountedPanel = mountInVirtualDom(PanelHost)
      mountedPanelContainer = mountedPanel.container
      try {
        await nextTick()
        expect(
          mountedPanel.container
            .querySelector('[data-test-part="listbox-root"]')
            ?.getAttribute('data-keep-focus')
        ).toBe('true')
        expect(panelInstance?.focusInitialOption()).toBe(true)
        expect(highlightedKeys).toEqual(['string:c'])
        expect(mountedPanel.container.querySelector('[data-option-index="2"]')?.focused).toBe(true)

        // 2. 用户焦点停留在 B，宿主异值同步选中 A 后，即便 Reka 试图把焦点拉去 A，仍保持在 B。
        panelOptions.value = [
          { label: 'A', value: 'a' },
          { label: 'B', value: 'b' },
          { label: 'C', value: 'c' }
        ]
        panelValues.value = []
        // 下一次键盘导航发生在当前同步触发的所有 Vue 微任务结束后。
        await new Promise<void>((resolve) => setImmediate(resolve))
        const optionB = mountedPanel.container.querySelector('[data-option-index="1"]')!
        optionB.focus()
        optionB.setAttribute('data-highlighted', '')
        highlightedKeys.length = 0

        panelValues.value = ['a']
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(focusState.current).toBe(optionB)
        expect(highlightedKeys.at(-1)).toBe('string:b')

        // 3. 无已选项时初始打开回退首个可用项（跳过首项禁用项）。
        focusState.current = null
        highlightedKeys.length = 0
        panelOptions.value = [
          { label: 'A', value: 'a', disabled: true },
          { label: 'B', value: 'b' },
          { label: 'C', value: 'c' }
        ]
        panelValues.value = []
        await nextTick()
        expect(panelInstance?.focusInitialOption()).toBe(true)
        expect(highlightedKeys).toEqual(['string:b'])
        expect(mountedPanel.container.querySelector('[data-option-index="1"]')?.focused).toBe(true)

        // 4. 全禁用或空列表时安全返回 false。
        panelOptions.value = [{ label: 'OnlyDisabled', value: 'd', disabled: true }]
        await nextTick()
        expect(panelInstance?.focusInitialOption()).toBe(false)
      } finally {
        mountedPanelContainer = null
        mountedPanel.unmount()
      }

      // 5. 验证 FloatingOverlayWindow：首次打开聚焦一次，后续 syncPopover 与 ResizeObserver 测量绝不抢焦点，且同步 --z-accent-solid-mix。
      let openPopoverHandler: ((data: any) => Promise<void>) | null = null
      let syncPopoverHandler: ((data: any) => void) | null = null
      let windowFocusHandler: (() => void) | null = null
      let resizeObserverCallback: (() => void) | null = null
      let windowHasFocus = false
      const focusInitialSpy = vi.fn(() => true)

      const rootClassList = {
        toggle: vi.fn(),
        add: vi.fn(),
        remove: vi.fn(),
        contains: vi.fn(() => false)
      }
      const rootStyleMap = new Map<string, string>()
      const rootStyle = {
        colorScheme: 'light',
        setProperty: vi.fn((key: string, value: string) => rootStyleMap.set(key, value)),
        removeProperty: vi.fn((key: string) => rootStyleMap.delete(key))
      }
      vi.stubGlobal('document', {
        get activeElement() {
          return focusState.current
        },
        hasFocus: () => windowHasFocus,
        fonts: { status: 'loaded', ready: Promise.resolve() },
        documentElement: {
          dataset: {} as Record<string, string>,
          classList: rootClassList,
          style: rootStyle,
          scrollTop: 0
        },
        body: { scrollTop: 0 }
      })
      vi.stubGlobal('window', {
        ztools: {
          getPlatform: () => 'win32',
          onContextMenuOpen: () => () => {},
          onContextMenuReset: () => () => {},
          onFloatingPopoverOpen: (fn: (data: any) => Promise<void>) => {
            openPopoverHandler = fn
            return () => {}
          },
          onFloatingPopoverSync: (fn: (data: any) => void) => {
            syncPopoverHandler = fn
            return () => {}
          },
          onFloatingPopoverReset: () => () => {},
          onUpdatePrimaryColor: () => () => {},
          sendFloatingPopoverReady: vi.fn(),
          sendFloatingPopoverUpdate: vi.fn(),
          sendFloatingPopoverClose: vi.fn()
        }
      })

      const MultiSelectSpyPanel = defineComponent({
        props: {
          values: { type: Array, default: () => [] },
          options: { type: Array, default: () => [] }
        },
        setup(props, { expose }) {
          expose({ focusInitialOption: focusInitialSpy })
          return () =>
            h(
              'div',
              { class: 'multi-select-stub' },
              (props.options as Array<{ label: string; value: string }>).map((opt, idx) =>
                h('div', { role: 'option', 'data-option-index': String(idx) }, opt.label)
              )
            )
        }
      })

      const FloatingOverlayWindow = loadVueSfc(
        'src/renderer/src/components/floatingOverlay/FloatingOverlayWindow.vue',
        {
          '@vueuse/core': {
            useEventListener: (_target: unknown, eventName: string, fn: () => void) => {
              if (eventName === 'focus') windowFocusHandler = fn
            },
            usePreferredDark: () => ref(false),
            useResizeObserver: (_target: unknown, cb: () => void) => {
              resizeObserverCallback = cb
            }
          },
          '@shared/windowBackground': {
            getDefaultWindowBackground: () => ({ light: '#ffffff', dark: '#222222' })
          },
          '@ui/utils/theme': {
            applyPrimaryColor: vi.fn(),
            applyWindowMaterial: vi.fn(),
            normalizePrimaryColor: (c: string) => c || 'green',
            resolveContrastForeground: () => '#ffffff',
            resolvePrimaryColorHex: (_c: string, custom?: string) => custom || '#059669',
            resolvePrimarySolidColorHex: (_c: string, custom?: string) => custom || '#04855d',
            resolvePrimarySolidForeground: (c: string, custom?: string) =>
              c === 'custom' && custom === '#888888' ? '#111827' : '#ffffff'
          },
          '@renderer/utils/waitForPaint': {
            createPaintWaiter: () => ({
              wait: () => Promise.resolve(),
              cancel: () => {}
            })
          },
          '../contextMenu/ContextMenuWindow.vue': {
            __esModule: true,
            default: createPassthroughComponent('div', 'context-menu-stub')
          },
          '@ui/components/panels/ZColorPickerPanel.vue': {
            __esModule: true,
            default: createPassthroughComponent('div', 'color-panel-stub')
          },
          '@ui/components/panels/ZDateTimePickerPanel.vue': {
            __esModule: true,
            default: createPassthroughComponent('div', 'datetime-panel-stub')
          },
          '@ui/components/panels/ZTimePickerPanel.vue': {
            __esModule: true,
            default: createPassthroughComponent('div', 'time-panel-stub')
          },
          '@ui/components/panels/ZMultiSelectPanel.vue': {
            __esModule: true,
            default: MultiSelectSpyPanel
          }
        }
      )

      const mountedOverlay = mountInVirtualDom(FloatingOverlayWindow)
      try {
        await nextTick()
        await openPopoverHandler?.({
          sessionId: 'session-1',
          isDark: true,
          primaryColor: 'custom',
          customColor: '#888888',
          material: 'none',
          windowBackground: {},
          workArea: { width: 800, height: 600 },
          payload: {
            kind: 'multi-select',
            values: ['b'],
            options: [
              { label: 'A', value: 'a' },
              { label: 'B', value: 'b' }
            ]
          }
        })
        // 暗色自定义 #888888 搭深前景时同步 white 混色方向，保持三态对比度不退化。
        expect(rootStyleMap.get('--z-accent-solid-fg')).toBe('#111827')
        expect(rootStyleMap.get('--z-accent-solid-mix')).toBe('white')

        const surfaceEl = mountedOverlay.container.querySelector('.floating-popover-surface')!
        // 隐藏窗口预测量阶段先尝试初始聚焦一次。
        expect(focusInitialSpy).toHaveBeenCalledTimes(1)

        // 首次窗口获焦时若浏览器尚未把焦点落到选项上，补做一次并永久消费本次会话标记。
        windowHasFocus = true
        focusState.current = null
        windowFocusHandler?.()
        expect(focusInitialSpy).toHaveBeenCalledTimes(2)

        // 模拟用户已将焦点切到第 1 项：后续 syncPopover、ResizeObserver 测量与再次 window focus 均不得抢焦点。
        const option0 = surfaceEl.querySelector('[data-option-index="0"]')!
        focusState.current = option0
        syncPopoverHandler?.({
          sessionId: 'session-1',
          payload: {
            kind: 'multi-select',
            values: ['a', 'b'],
            options: [
              { label: 'A', value: 'a' },
              { label: 'B', value: 'b' }
            ]
          }
        })
        await nextTick()
        resizeObserverCallback?.()
        windowFocusHandler?.()
        expect(focusInitialSpy).toHaveBeenCalledTimes(2)

        // 已获焦窗口打开预设主题色新会话时仅聚焦一次，并恢复 black 混色方向。
        focusState.current = null
        await openPopoverHandler?.({
          sessionId: 'session-2',
          isDark: true,
          primaryColor: 'blue',
          material: 'none',
          windowBackground: {},
          workArea: { width: 800, height: 600 },
          payload: {
            kind: 'multi-select',
            values: [],
            options: [{ label: 'X', value: 'x' }]
          }
        })
        expect(rootStyleMap.get('--z-accent-solid-fg')).toBe('#ffffff')
        expect(rootStyleMap.get('--z-accent-solid-mix')).toBe('black')
        expect(focusInitialSpy).toHaveBeenCalledTimes(3)
        windowFocusHandler?.()
        syncPopoverHandler?.({
          sessionId: 'session-2',
          payload: {
            kind: 'multi-select',
            values: ['x'],
            options: [{ label: 'X', value: 'x' }]
          }
        })
        await nextTick()
        resizeObserverCallback?.()
        expect(focusInitialSpy).toHaveBeenCalledTimes(3)
      } finally {
        mountedOverlay.unmount()
      }
    } finally {
      TestElement.prototype.focus = originalFocus
      delete proto.getBoundingClientRect
      delete proto.contains
    }
  })

  it('SuperPanel 窗口匹配抽屉首次聚焦结果列表并维护活动项，保留 Tab 进关闭按钮原生行为及空态/Esc 逻辑', async () => {
    vi.stubGlobal('HTMLElement', TestElement)
    const originalClosest = TestElement.prototype.closest
    TestElement.prototype.closest = function (selector: string): TestElement | null {
      for (const part of selector.split(',')) {
        const matched = originalClosest.call(this, part.trim())
        if (matched) return matched
      }
      return null
    }

    let windowCommandsHandler: ((data: any) => void) | null = null
    const launchSpy = vi.fn().mockResolvedValue({ success: true })

    vi.stubGlobal('document', {
      querySelector: () => null
    })
    vi.stubGlobal('window', {
      close: vi.fn(),
      matchMedia: () => ({ matches: false }),
      ztools: {
        getPlatform: () => 'win32',
        onSuperPanelData: () => {},
        onSuperPanelWindowCommandsData: (fn: (data: any) => void) => {
          windowCommandsHandler = fn
        },
        onUpdateAvatar: () => {},
        onSuperPanelTranslation: () => {},
        onContextMenuCommand: () => () => {},
        superPanelReady: vi.fn(),
        superPanelReleaseSearch: vi.fn(),
        superPanelSearchWindowCommands: vi.fn(),
        superPanelLaunch: launchSpy
      }
    })

    const ZDialogStub = defineComponent({
      inheritAttrs: false,
      props: {
        open: { type: Boolean, default: false },
        onOpenAutoFocus: { type: Function, default: undefined }
      },
      setup(props, { attrs, slots }) {
        return () =>
          props.open
            ? h(
                'section',
                {
                  ...attrs,
                  'data-test-dialog': 'true',
                  onOpenautofocus: (event: Event) => {
                    props.onOpenAutoFocus?.(event)
                  }
                },
                slots.default?.()
              )
            : null
      }
    })

    const SuperPanel = loadVueSfc('src/renderer/src/components/SuperPanel.vue', {
      '@vueuse/core': {
        useEventListener: vi.fn()
      },
      '@ui/components/ZTooltipProvider.vue': {
        __esModule: true,
        default: createPassthroughComponent('div')
      },
      '@ui/components/ZTooltip.vue': {
        __esModule: true,
        default: createPassthroughComponent('span')
      },
      '@ui/components/ZAdaptiveIcon.vue': {
        __esModule: true,
        default: createPassthroughComponent('img')
      },
      '@ui/components/ZBackButton.vue': {
        __esModule: true,
        default: createPassthroughComponent('button')
      },
      '@ui/components/ZBadge.vue': {
        __esModule: true,
        default: createPassthroughComponent('span')
      },
      '@ui/components/ZButton.vue': {
        __esModule: true,
        default: createPassthroughComponent('button')
      },
      '@ui/components/ZDialog.vue': {
        __esModule: true,
        default: ZDialogStub
      },
      '@ui/components/ZEmpty.vue': {
        __esModule: true,
        default: createPassthroughComponent('div', 'z-empty')
      },
      '@ui/components/ZIcon.vue': {
        __esModule: true,
        default: createPassthroughComponent('span')
      },
      '@ui/components/ZInput.vue': {
        __esModule: true,
        default: createPassthroughComponent('input')
      },
      '@ui/components/ZSpinner.vue': {
        __esModule: true,
        default: createPassthroughComponent('div')
      },
      '@ui/composables/useWindowBootstrap': {
        useWindowBootstrap: vi.fn()
      },
      '@ui/utils/cn': {
        cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ')
      },
      '../composables/useSuperPanelDrag': {
        useSuperPanelDrag: () => ({
          rootGrid: ref(null),
          folderGrid: ref(null),
          dragging: ref(false),
          draggedOut: ref(false),
          targetKey: ref(null),
          begin: vi.fn(),
          cancel: vi.fn(),
          guardClick: vi.fn(),
          itemStyle: () => ({})
        })
      },
      '@shared/assets/icons/ztools-logo.png': {
        __esModule: true,
        default: 'default-avatar.png'
      }
    })

    const mounted = mountInVirtualDom(SuperPanel)
    try {
      await nextTick()
      windowCommandsHandler?.({
        results: [
          { name: '命令一', path: '/cmd-1' },
          { name: '命令二', path: '/cmd-2' }
        ],
        snapshot: { requestId: 'req-1' }
      })
      await nextTick()

      // 1. 打开窗口匹配抽屉：初始焦点落到结果列表而非关闭按钮，并暴露首项活动 ID。
      mounted.container.querySelector('[aria-label="窗口匹配"]')!.trigger('click')
      await nextTick()
      const dialog = mounted.container.querySelector('.window-match-panel')!
      const list = dialog.querySelector('.window-match-list')!
      const closeBtn = dialog.querySelector('[aria-label="关闭窗口匹配"]')!
      const autoFocusEvent = dialog.trigger('openautofocus')

      expect(autoFocusEvent.defaultPrevented).toBe(true)
      expect(list.focused).toBe(true)
      expect(closeBtn.focused).toBe(false)
      expect(list.getAttribute('role')).toBe('listbox')
      expect(list.getAttribute('aria-activedescendant')).toBe('window-match-option-0')

      // 2. 方向键下移后按 Enter 启动第二项指令，不误触发关闭按钮。
      list.trigger('keydown', { key: 'ArrowDown', bubbles: true })
      await nextTick()
      expect(list.getAttribute('aria-activedescendant')).toBe('window-match-option-1')

      list.trigger('keydown', { key: 'Enter', bubbles: true })
      await nextTick()
      expect(launchSpy).toHaveBeenCalledTimes(1)
      expect(launchSpy.mock.calls[0][0]).toMatchObject({ name: '命令二', path: '/cmd-2' })

      // 3. 重新打开后模拟 Tab 主动进入关闭按钮：放行 Enter 原生激活，不改写列表选中项，Esc 仍可关闭。
      launchSpy.mockClear()
      mounted.container.querySelector('[aria-label="窗口匹配"]')!.trigger('click')
      await nextTick()
      const reopenedDialog = mounted.container.querySelector('.window-match-panel')!
      const reopenedList = reopenedDialog.querySelector('.window-match-list')!
      const reopenedCloseBtn = reopenedDialog.querySelector('[aria-label="关闭窗口匹配"]')!

      reopenedCloseBtn.trigger('keydown', { key: 'ArrowDown', bubbles: true })
      await nextTick()
      expect(reopenedList.getAttribute('aria-activedescendant')).toBe('window-match-option-0')

      const enterOnClose = reopenedCloseBtn.trigger('keydown', { key: 'Enter', bubbles: true })
      expect(enterOnClose.defaultPrevented).toBe(false)
      expect(launchSpy).not.toHaveBeenCalled()

      const escOnClose = reopenedCloseBtn.trigger('keydown', { key: 'Escape', bubbles: true })
      await nextTick()
      expect(escOnClose.defaultPrevented).toBe(true)
      expect(mounted.container.querySelector('.window-match-panel')).toBeNull()

      // 4. 无匹配结果时：初始聚焦列表且无 aria-activedescendant，Enter 安全忽略，Esc 正常关闭。
      windowCommandsHandler?.({ results: [], snapshot: undefined })
      await nextTick()
      mounted.container.querySelector('[aria-label="窗口匹配"]')!.trigger('click')
      await nextTick()
      const emptyDialog = mounted.container.querySelector('.window-match-panel')!
      const emptyList = emptyDialog.querySelector('.window-match-list')!
      emptyDialog.trigger('openautofocus')
      expect(emptyList.focused).toBe(true)
      expect(emptyList.getAttribute('aria-activedescendant')).toBeNull()
      expect(emptyList.getAttribute('role')).toBeNull()

      emptyList.trigger('keydown', { key: 'Enter', bubbles: true })
      await nextTick()
      expect(launchSpy).not.toHaveBeenCalled()
      expect(mounted.container.querySelector('.window-match-panel')).not.toBeNull()

      emptyList.trigger('keydown', { key: 'Escape', bubbles: true })
      await nextTick()
      expect(mounted.container.querySelector('.window-match-panel')).toBeNull()
    } finally {
      mounted.unmount()
      TestElement.prototype.closest = originalClosest
    }
  })
})
