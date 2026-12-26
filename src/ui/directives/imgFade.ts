import type { ObjectDirective } from 'vue'

interface ImageFadeState {
  src: string | null
  loaded: boolean
  listeners: AbortController | null
}

const imageStates = new WeakMap<HTMLImageElement, ImageFadeState>()

/**
 * 同步图片当前源的淡入类名和加载监听。
 * @param el 使用淡入效果的图片元素。
 * @returns 无返回值。
 */
function syncImage(el: HTMLImageElement): void {
  const src = el.getAttribute('src')
  const previous = imageStates.get(el)

  // Vue 更新 class 时可能覆盖指令添加的类名，源相同时恢复已有状态。
  el.classList.add('z-img-fade')
  if (previous?.src === src) {
    el.classList.toggle('is-loaded', previous.loaded)
    return
  }

  // 切换源时清理旧监听；缓存命中时直接显示图片。
  previous?.listeners?.abort()
  const state: ImageFadeState = { src, loaded: el.complete && el.naturalWidth > 0, listeners: null }
  imageStates.set(el, state)
  el.classList.toggle('is-loaded', state.loaded)
  if (!src || state.loaded) return

  const listeners = new AbortController()
  state.listeners = listeners

  /**
   * 显示已加载的图片或浏览器的失败状态。
   * @returns 无返回值。
   */
  function settle(): void {
    // 任一事件发生后，同时移除成功和失败监听。
    listeners.abort()
    state.listeners = null
    state.loaded = true
    el.classList.add('is-loaded')
  }

  el.addEventListener('load', settle, { once: true, signal: listeners.signal })
  el.addEventListener('error', settle, { once: true, signal: listeners.signal })
}

export const vImgFade: ObjectDirective<HTMLImageElement> = {
  mounted: syncImage,
  updated: syncImage,

  /**
   * 在图片卸载时清理仍在等待的监听。
   * @param el 即将卸载的图片元素。
   * @returns 无返回值。
   */
  beforeUnmount(el): void {
    // 请求可能尚未结束，主动解除两个事件监听。
    imageStates.get(el)?.listeners?.abort()
    imageStates.delete(el)
  }
}
