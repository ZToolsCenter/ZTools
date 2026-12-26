import { createRenderer, type Component, type VNodeProps } from 'vue'

export interface TestNode {
  nodeType: 1 | 3 | 8
  parentNode: TestElement | null
  text: string
}

/**
 * 面向 Node 环境单测的轻量内存 DOM 元素节点，用于通过 Vue createRenderer 挂载真实组件并检查 DOM 结构、样式与事件。
 */
export class TestElement implements TestNode {
  readonly nodeType = 1 as const
  readonly tagName: string
  parentNode: TestElement | null = null
  childNodes: TestNode[] = []
  attrs: Record<string, string> = {}
  style: Record<string, string> = {}
  listeners = new Map<string, Set<(event: any) => void>>()
  captureListeners = new Map<string, Set<(event: any) => void>>()
  value = ''
  disabled = false
  focused = false
  scrollTop = 0
  offsetHeight = 22
  text = ''

  /**
   * 构造指定标签名的内存元素节点。
   *
   * @param tagName HTML 标签名。
   */
  constructor(tagName: string) {
    this.tagName = tagName.toLowerCase()
  }

  /**
   * 获取当前元素下的所有元素子节点。
   *
   * @returns 元素类型的子节点数组。
   */
  get children(): TestElement[] {
    return this.childNodes.filter((node): node is TestElement => node.nodeType === 1)
  }

  /**
   * 读取元素 class 字符串。
   *
   * @returns class 属性值。
   */
  get className(): string {
    return this.attrs.class ?? ''
  }

  /**
   * 设置元素 class 字符串。
   *
   * @param next 新的 class 字符串。
   */
  set className(next: string) {
    this.attrs.class = next
  }

  /**
   * 递归聚合当前子树的所有文本内容。
   *
   * @returns 拼接后的文本字符串。
   */
  get textContent(): string {
    return this.childNodes
      .map((node) => (node.nodeType === 1 ? (node as TestElement).textContent : node.text))
      .join('')
  }

  /**
   * 按属性名读取字符串属性值。
   *
   * @param name 属性名。
   * @returns 属性值，不存在时返回 null。
   */
  getAttribute(name: string): string | null {
    return name in this.attrs ? this.attrs[name] : null
  }

  /**
   * 设置元素属性。
   *
   * @param name 属性名。
   * @param value 属性值。
   * @returns 无返回值。
   */
  setAttribute(name: string, value: string): void {
    this.attrs[name] = String(value)
    if (name === 'disabled') {
      this.disabled = true
    }
  }

  /**
   * 移除元素属性。
   *
   * @param name 属性名。
   * @returns 无返回值。
   */
  removeAttribute(name: string): void {
    delete this.attrs[name]
    if (name === 'disabled') {
      this.disabled = false
    }
  }

  /**
   * 检查元素是否具备指定 class 名称。
   *
   * @param token 单个类名。
   * @returns 包含该类名时返回 true。
   */
  hasClass(token: string): boolean {
    return this.className.split(/\s+/).filter(Boolean).includes(token)
  }

  /**
   * 向上查找首个匹配简单选择器（标签名或单类名）的祖先元素。
   *
   * @param selector 简单 CSS 选择器。
   * @returns 匹配的元素或 null。
   */
  closest(selector: string): TestElement | null {
    if (matchesSimpleSelector(this, selector)) return this
    let cursor: TestElement | null = this.parentNode
    while (cursor) {
      if (matchesSimpleSelector(cursor, selector)) return cursor
      cursor = cursor.parentNode
    }
    return null
  }

  /**
   * 深度优先收集子树中所有匹配简单选择器的元素节点。
   *
   * @param selector 支持标签名、`.class`、`[attr="val"]` 或其组合的简单选择器。
   * @returns 匹配的元素列表。
   */
  querySelectorAll(selector: string): TestElement[] {
    const matched: TestElement[] = []
    const visit = (node: TestElement): void => {
      for (const child of node.children) {
        if (matchesSimpleSelector(child, selector)) {
          matched.push(child)
        }
        visit(child)
      }
    }
    visit(this)
    return matched
  }

  /**
   * 返回子树中首个匹配简单选择器的元素节点。
   *
   * @param selector 简单 CSS 选择器。
   * @returns 首个匹配元素或 null。
   */
  querySelector(selector: string): TestElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  /**
   * 注册事件监听回调，支持冒泡与捕获阶段。
   *
   * @param type 小写事件类型名。
   * @param listener 事件处理函数。
   * @param options 布尔捕获标记或监听选项对象。
   * @returns 无返回值。
   */
  addEventListener(
    type: string,
    listener: (event: any) => void,
    options?: boolean | { capture?: boolean }
  ): void {
    const key = type.toLowerCase()
    const isCapture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const map = isCapture ? this.captureListeners : this.listeners
    const bucket = map.get(key) ?? new Set()
    bucket.add(listener)
    map.set(key, bucket)
  }

  /**
   * 注销事件监听回调，支持冒泡与捕获阶段。
   *
   * @param type 小写事件类型名。
   * @param listener 事件处理函数。
   * @param options 布尔捕获标记或监听选项对象。
   * @returns 无返回值。
   */
  removeEventListener(
    type: string,
    listener: (event: any) => void,
    options?: boolean | { capture?: boolean }
  ): void {
    const key = type.toLowerCase()
    const isCapture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const map = isCapture ? this.captureListeners : this.listeners
    map.get(key)?.delete(listener)
  }

  /**
   * 按 DOM 捕获到目标再到冒泡的顺序触发指定事件监听。
   *
   * @param type 事件类型名（如 `blur`、`keydown`、`input`）。
   * @param payload 事件对象附加字段。
   * @returns 构造并派发后的事件对象。
   */
  trigger(type: string, payload: Record<string, unknown> = {}): Record<string, unknown> {
    let defaultPrevented = false
    let propagationStopped = false
    const event: Record<string, unknown> = {
      type,
      target: this,
      currentTarget: this,
      preventDefault: () => {
        defaultPrevented = true
      },
      stopPropagation: () => {
        propagationStopped = true
      },
      get defaultPrevented() {
        return defaultPrevented
      },
      ...payload
    }
    const key = type.toLowerCase()

    // 收集从根节点向下的祖先链路，先执行捕获阶段监听。
    const ancestors: TestElement[] = []
    let cursor = this.parentNode
    while (cursor) {
      ancestors.unshift(cursor)
      cursor = cursor.parentNode
    }

    for (const ancestor of ancestors) {
      if (propagationStopped) break
      const captureBucket = ancestor.captureListeners.get(key)
      if (captureBucket) {
        event.currentTarget = ancestor
        for (const listener of [...captureBucket]) {
          listener(event)
        }
      }
    }

    // 执行目标元素自身的捕获监听，再执行普通（目标/冒泡）监听。
    if (!propagationStopped) {
      event.currentTarget = this
      const selfCaptureBucket = this.captureListeners.get(key)
      if (selfCaptureBucket) {
        for (const listener of [...selfCaptureBucket]) {
          listener(event)
        }
      }
    }

    if (!propagationStopped) {
      event.currentTarget = this
      const bubbleBucket = this.listeners.get(key)
      if (bubbleBucket) {
        for (const listener of [...bubbleBucket]) {
          listener(event)
        }
      }
    }

    // 若事件允许冒泡且未阻止传播，自底向上执行祖先冒泡监听。
    if (Boolean(payload.bubbles) && !propagationStopped) {
      for (let index = ancestors.length - 1; index >= 0; index -= 1) {
        if (propagationStopped) break
        const ancestor = ancestors[index]
        const ancestorBubbleBucket = ancestor.listeners.get(key)
        if (ancestorBubbleBucket) {
          event.currentTarget = ancestor
          for (const listener of [...ancestorBubbleBucket]) {
            listener(event)
          }
        }
      }
    }

    return event
  }

  /**
   * 模拟原生 focus 方法，供 Reka UI focusOnChange 调用。
   *
   * @returns 无返回值。
   */
  focus(): void {
    this.focused = true
  }
}

/**
 * 判断单个 TestElement 是否匹配由标签、类名及属性选择器组成的复合简单选择器。
 *
 * @param el 待检查元素。
 * @param selector 简单选择器字符串。
 * @returns 匹配时返回 true。
 */
function matchesSimpleSelector(el: TestElement, selector: string): boolean {
  const trimmed = selector.trim()
  if (!trimmed) return false

  // 解析可选的前置标签名（如 input、button）。
  const tagMatch = trimmed.match(/^[a-zA-Z][a-zA-Z0-9-]*/)
  if (tagMatch && el.tagName !== tagMatch[0].toLowerCase()) {
    return false
  }

  // 解析所有 .class 片段并逐一核对。
  const classMatches = trimmed.matchAll(/\.([a-zA-Z0-9_-]+)/g)
  for (const match of classMatches) {
    if (!el.hasClass(match[1])) return false
  }

  // 解析所有 [attr] 或 [attr="value"] 属性选择器。
  const attrMatches = trimmed.matchAll(/\[([a-zA-Z0-9_-]+)(?:=["']?([^"'\]]+)["']?)?\]/g)
  for (const match of attrMatches) {
    const [, attrName, expectedValue] = match
    const actual = el.getAttribute(attrName)
    if (actual === null) return false
    if (expectedValue !== undefined && actual !== expectedValue) return false
  }

  return true
}

/**
 * 规范化 Vue 传递的 class 绑定值（字符串、数组或对象）为空格分隔字符串。
 *
 * @param value Vue class 绑定值。
 * @returns 展平后的类名字符串。
 */
function normalizeClass(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value.map(normalizeClass).filter(Boolean).join(' ')
  }
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .filter(([, active]) => Boolean(active))
      .map(([name]) => name)
      .join(' ')
  }
  return ''
}

const renderer = createRenderer<TestNode, TestElement>({
  patchProp(el, key, prevValue, nextValue) {
    if (key === 'class') {
      el.className = normalizeClass(nextValue)
      return
    }
    if (key === 'style') {
      el.style = {}
      if (nextValue && typeof nextValue === 'object') {
        for (const [styleKey, styleVal] of Object.entries(nextValue as Record<string, unknown>)) {
          if (styleVal !== null && styleVal !== undefined) {
            el.style[styleKey] = String(styleVal)
          }
        }
      }
      return
    }
    if (key.startsWith('on') && key.length > 2) {
      // 识别 Vue 编译生成的 Capture 修饰事件名（如 onKeydownCapture -> keydown, capture=true）。
      const isCapture = key.endsWith('Capture') && key.length > 9
      const eventName = (isCapture ? key.slice(2, -7) : key.slice(2)).toLowerCase()
      const removeHandlers = (handler: unknown): void => {
        if (Array.isArray(handler)) {
          handler.forEach(removeHandlers)
        } else if (typeof handler === 'function') {
          el.removeEventListener(eventName, handler as (event: any) => void, isCapture)
        }
      }
      const addHandlers = (handler: unknown): void => {
        if (Array.isArray(handler)) {
          handler.forEach(addHandlers)
        } else if (typeof handler === 'function') {
          el.addEventListener(eventName, handler as (event: any) => void, isCapture)
        }
      }
      removeHandlers(prevValue)
      addHandlers(nextValue)
      return
    }
    if (key === 'value') {
      el.value = nextValue == null ? '' : String(nextValue)
      el.attrs.value = el.value
      return
    }
    if (key === 'disabled') {
      const isDisabled = nextValue === '' || Boolean(nextValue)
      el.disabled = isDisabled
      if (isDisabled) {
        el.attrs.disabled = ''
      } else {
        delete el.attrs.disabled
      }
      return
    }
    if (nextValue === null || nextValue === undefined || nextValue === false) {
      el.removeAttribute(key)
    } else {
      el.setAttribute(key, nextValue === true ? '' : String(nextValue))
    }
  },
  insert(child, parent, anchor) {
    if (child.parentNode) {
      const oldIndex = child.parentNode.childNodes.indexOf(child)
      if (oldIndex >= 0) child.parentNode.childNodes.splice(oldIndex, 1)
    }
    child.parentNode = parent
    if (anchor) {
      const index = parent.childNodes.indexOf(anchor)
      if (index >= 0) {
        parent.childNodes.splice(index, 0, child)
        return
      }
    }
    parent.childNodes.push(child)
  },
  remove(child) {
    const parent = child.parentNode
    if (!parent) return
    const index = parent.childNodes.indexOf(child)
    if (index >= 0) parent.childNodes.splice(index, 1)
    child.parentNode = null
  },
  createElement(tag) {
    return new TestElement(tag)
  },
  createText(text) {
    return { nodeType: 3, parentNode: null, text }
  },
  createComment(text) {
    return { nodeType: 8, parentNode: null, text }
  },
  setText(node, text) {
    node.text = text
  },
  setElementText(el, text) {
    el.childNodes = text ? [{ nodeType: 3, parentNode: el, text }] : []
  },
  parentNode(node) {
    return node.parentNode
  },
  nextSibling(node) {
    const parent = node.parentNode
    if (!parent) return null
    const index = parent.childNodes.indexOf(node)
    return index >= 0 ? (parent.childNodes[index + 1] ?? null) : null
  }
})

export interface MountedTestComponent {
  container: TestElement
  unmount: () => void
}

/**
 * 将指定 Vue 组件挂载到内存 TestElement 容器，返回容器与卸载函数。
 *
 * @param component 待挂载的 Vue 组件定义。
 * @param props 可选的根组件 props。
 * @returns 包含根容器元素及卸载清理函数的句柄。
 */
export function mountInVirtualDom(
  component: Component,
  props?: VNodeProps & Record<string, unknown>
): MountedTestComponent {
  const container = new TestElement('div')
  const app = renderer.createApp(component, props)
  app.mount(container)
  return {
    container,
    unmount: () => app.unmount()
  }
}
