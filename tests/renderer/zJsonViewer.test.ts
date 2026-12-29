import { afterEach, describe, expect, it, vi } from 'vitest'
import { h, nextTick, ref, type Component } from 'vue'
import {
  JSON_VIEWER_VIRTUAL_ITEM_HEIGHT,
  normalizeJsonViewerVirtualHeight,
  useJsonViewerState
} from '@ui/composables/useJsonViewerState'
import { loadVueSfc } from './helpers/loadVueSfc'
import { mountInVirtualDom, type TestElement } from './helpers/virtualDomRenderer'

const ZJsonViewer = loadVueSfc('src/ui/components/ZJsonViewer.vue')

/**
 * 构造多层嵌套的大型 JSON 对象，节点总数超过默认虚拟滚动阈值（200）。
 *
 * @param groupCount 顶层分组数。
 * @returns 深层嵌套对象，用于在 deep=3 时存在可折叠节点。
 */
function buildLargeNestedJson(groupCount = 24): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (let i = 0; i < groupCount; i += 1) {
    result[`group_${i}`] = {
      meta: {
        level2: {
          level3: {
            level4: {
              value: `deep-item-${i}`,
              tags: [`a-${i}`, `b-${i}`, `c-${i}`]
            }
          }
        }
      },
      summary: `summary-${i}`
    }
  }
  return result
}

/**
 * 构造包含超过 100 行的扁平 JSON 对象，用于验证虚拟滚动滚至最底部的末行渲染完整性。
 *
 * @param count 键值对数量。
 * @returns 包含指定数量键的扁平对象。
 */
function buildFlatJson(count: number): Record<string, string> {
  const result: Record<string, string> = {}
  for (let index = 0; index < count; index += 1) {
    const key = `item_${String(index).padStart(3, '0')}`
    result[key] = `value-${index}`
  }
  return result
}

/**
 * 读取虚拟滚动树中元素内联高度数值（像素）。
 *
 * @param el 目标元素节点。
 * @returns 解析出的像素高度。
 */
function parseElementHeight(el: { style: Record<string, string> } | null): number {
  if (!el?.style.height) return 0
  return Number.parseFloat(el.style.height)
}

/**
 * 定位标准工具栏中的展开全部 / 收起切换按钮。
 *
 * @param root 已挂载容器根节点。
 * @returns 匹配的按钮元素。
 */
function findToggleExpandButton(
  root: ReturnType<typeof mountInVirtualDom>['container']
): TestElement | undefined {
  return root
    .querySelectorAll('button')
    .find((btn) => btn.textContent.includes('展开全部') || btn.textContent.includes('收起'))
}

/**
 * 构造挂载真实 ZJsonViewer 的测试宿主组件（避免单文件内重复调用 defineComponent）。
 *
 * @param renderProps 返回当前渲染 props 的 getter。
 * @returns Vue 组件配置对象。
 */
function createJsonViewerHost(renderProps: () => Record<string, unknown>): Component {
  return {
    setup() {
      return () => h(ZJsonViewer, renderProps())
    }
  }
}

describe('ZJsonViewer', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('normalizeJsonViewerVirtualHeight 始终返回 22px 的正整数倍', () => {
    expect(normalizeJsonViewerVirtualHeight(360)).toBe(352)
    expect(normalizeJsonViewerVirtualHeight(420)).toBe(418)
    expect(normalizeJsonViewerVirtualHeight(460)).toBe(440)
    expect(normalizeJsonViewerVirtualHeight(10)).toBe(JSON_VIEWER_VIRTUAL_ITEM_HEIGHT)
    expect(normalizeJsonViewerVirtualHeight(352)).toBe(352)
  })

  it('真实 ZJsonViewer.vue 在 360px / 420px 虚拟滚动下滚至底部可完整渲染最后一行', async () => {
    // 同步执行 requestAnimationFrame，确保触发 scroll 后立即完成虚拟切片重算。
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})

    for (const requestedHeight of [360, 420]) {
      const payload = ref<unknown>(buildFlatJson(120))
      const Host = createJsonViewerHost(() => ({
        data: payload.value,
        virtual: true,
        virtualHeight: requestedHeight,
        deep: 3
      }))

      const mounted = mountInVirtualDom(Host)
      try {
        await nextTick()
        const treeEl = mounted.container.querySelector('.vjs-tree')!
        const listEl = mounted.container.querySelector('.vjs-tree-list')!
        const holderEl = mounted.container.querySelector('.vjs-tree-list-holder')!

        const actualViewportHeight = parseElementHeight(listEl)
        const totalHolderHeight = parseElementHeight(holderEl)
        // 视口高度规整为 22px 的精确整数倍，总高度应对应 122 行（{ + 120 键 + }）。
        expect(actualViewportHeight % JSON_VIEWER_VIRTUAL_ITEM_HEIGHT).toBe(0)
        expect(actualViewportHeight).toBe(normalizeJsonViewerVirtualHeight(requestedHeight))
        expect(totalHolderHeight).toBe(122 * JSON_VIEWER_VIRTUAL_ITEM_HEIGHT)

        // 模拟无横向滚动条时滚至精确底部。
        treeEl.scrollTop = totalHolderHeight - actualViewportHeight
        treeEl.trigger('scroll')
        await nextTick()

        const bottomTexts = mounted.container
          .querySelectorAll('.vjs-tree-node')
          .map((node) => node.textContent.trim())
        expect(
          bottomTexts.some((text) => text.includes('"item_119"') && text.includes('"value-119"'))
        ).toBe(true)
        expect(bottomTexts.at(-1)).toBe('}')

        // 模拟存在横向滚动条（额外 14px 底部偏移）时滚至最底部，末行仍必须完整挂载。
        treeEl.scrollTop = totalHolderHeight - actualViewportHeight + 14
        treeEl.trigger('scroll')
        await nextTick()

        const bottomWithHScrollTexts = mounted.container
          .querySelectorAll('.vjs-tree-node')
          .map((node) => node.textContent.trim())
        expect(
          bottomWithHScrollTexts.some(
            (text) => text.includes('"item_119"') && text.includes('"value-119"')
          )
        ).toBe(true)
        expect(bottomWithHScrollTexts.at(-1)).toBe('}')
      } finally {
        mounted.unmount()
      }
    }
  })

  it('虚拟滚动关闭 dynamicHeight 后，展开与收起（3 -> 99 -> 1）实时更新占位高度', async () => {
    const payload = ref<unknown>(buildLargeNestedJson(24))
    const Host = createJsonViewerHost(() => ({
      data: payload.value,
      deep: 3
    }))

    const mounted = mountInVirtualDom(Host)
    try {
      await nextTick()
      const initialHeight = parseElementHeight(
        mounted.container.querySelector('.vjs-tree-list-holder')
      )
      expect(initialHeight).toBeGreaterThan(0)

      // 点击「展开全部」（deep: 3 -> 99），占位总高度应明显增大。
      findToggleExpandButton(mounted.container)!.trigger('click')
      await nextTick()
      const expandedHeight = parseElementHeight(
        mounted.container.querySelector('.vjs-tree-list-holder')
      )
      expect(expandedHeight).toBeGreaterThan(initialHeight)
      expect(expandedHeight % JSON_VIEWER_VIRTUAL_ITEM_HEIGHT).toBe(0)

      // 再次点击「收起」（deep: 99 -> 1），占位总高度回落且小于初始展开态。
      findToggleExpandButton(mounted.container)!.trigger('click')
      await nextTick()
      const collapsedHeight = parseElementHeight(
        mounted.container.querySelector('.vjs-tree-list-holder')
      )
      expect(collapsedHeight).toBeGreaterThan(0)
      expect(collapsedHeight).toBeLessThan(initialHeight)
      expect(collapsedHeight).toBeLessThan(expandedHeight)
      expect(collapsedHeight % JSON_VIEWER_VIRTUAL_ITEM_HEIGHT).toBe(0)
    } finally {
      mounted.unmount()
    }
  })

  it('异步从 null 加载大 JSON 重置默认深度，同文档等价对象刷新保留用户展开态', async () => {
    const payload = ref<unknown>(null)
    const state = useJsonViewerState({
      getData: () => payload.value,
      getDeep: () => 3,
      getVirtual: () => undefined,
      getVirtualThreshold: () => 200
    })

    const Host = createJsonViewerHost(() => ({
      data: payload.value,
      deep: 3
    }))

    const mounted = mountInVirtualDom(Host)
    try {
      await nextTick()
      expect(state.treeResetKey.value).toBe(0)

      // 1. 模拟从 null 异步就绪大文档：必须重置默认深度并递增 treeResetKey。
      payload.value = buildLargeNestedJson(24)
      await nextTick()
      expect(state.treeResetKey.value).toBe(1)
      expect(state.currentDeep.value).toBe(3)
      const defaultHeight = parseElementHeight(
        mounted.container.querySelector('.vjs-tree-list-holder')
      )
      const nodeTexts = mounted.container
        .querySelectorAll('.vjs-tree-node')
        .map((node) => node.textContent)
      expect(nodeTexts.some((text) => text.includes('{...}'))).toBe(true)

      // 2. 用户手动点击「展开全部」。
      state.toggleExpandAll()
      findToggleExpandButton(mounted.container)!.trigger('click')
      await nextTick()
      expect(state.currentDeep.value).toBe(99)
      const expandedHeight = parseElementHeight(
        mounted.container.querySelector('.vjs-tree-list-holder')
      )
      expect(expandedHeight).toBeGreaterThan(defaultHeight)

      // 3. 同一文档重新拉取返回等价的新对象引用：必须保留展开态，不得重置 currentDeep 或递增 treeResetKey。
      payload.value = buildLargeNestedJson(24)
      await nextTick()
      expect(state.treeResetKey.value).toBe(1)
      expect(state.currentDeep.value).toBe(99)
      expect(state.isFullyExpanded.value).toBe(true)
      expect(parseElementHeight(mounted.container.querySelector('.vjs-tree-list-holder'))).toBe(
        expandedHeight
      )
      expect(findToggleExpandButton(mounted.container)!.textContent).toContain('收起')

      // 4. 切换到内容真正变化的新文档：复位默认深度 3 并递增 treeResetKey。
      payload.value = buildLargeNestedJson(12)
      await nextTick()
      expect(state.treeResetKey.value).toBe(2)
      expect(state.currentDeep.value).toBe(3)
      expect(findToggleExpandButton(mounted.container)!.textContent).toContain('展开全部')
    } finally {
      mounted.unmount()
    }
  })
})
