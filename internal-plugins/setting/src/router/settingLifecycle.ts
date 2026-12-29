import { ref, type Ref } from 'vue'
import { NavigationFailureType, type Router } from 'vue-router'
import { dispatchZtoolsCodeEvent, type PluginEnterEvent } from '../events'

/**
 * 将设置正文的挂载限制在插件进入后、目标路由就绪的时间内。
 * @param router 设置插件的路由实例。
 * @returns 正文可见状态和宿主进入、退出回调。
 */
export function createSettingLifecycle(router: Router): {
  settingPageVisible: Ref<boolean>
  enterSetting: (action: PluginEnterEvent) => void
  leaveSetting: () => void
} {
  const settingPageVisible = ref(false)
  let pluginActive = false

  // 同页重入可能被路由判为重复，仍需重新挂载正文。退出后完成的导航不能恢复页面。
  router.afterEach((_to, _from, failure) => {
    if (!pluginActive) return
    if (!failure || failure.type === NavigationFailureType.duplicated) {
      settingPageVisible.value = true
    }
  })

  /**
   * 根据宿主入口选择目标，避免先渲染缓存页或通用设置。
   * @param action 本次进入的指令及参数。
   * @returns 无返回值。
   * @throws 指令参数格式错误时由事件解析器抛出错误。
   */
  function enterSetting(action: PluginEnterEvent): void {
    // 默认入口直接打开通用设置，定向跳转和功能指令由原有事件处理器决定目标。
    pluginActive = true
    if (!action.code || action.code === 'main') {
      void router.replace({ name: 'GeneralSetting' }).catch((error) => {
        console.error('[插件事件: onPluginEnter] 打开通用设置失败', error)
      })
    } else {
      dispatchZtoolsCodeEvent(action, router)
    }
  }

  /**
   * 隐藏或终止时卸载正文并阻止未完成的导航重新挂载页面。
   * @returns 无返回值。
   */
  function leaveSetting(): void {
    // 普通隐藏后可能立即终止，两个阶段都不能发起会读取内部数据的新页面导航。
    pluginActive = false
    settingPageVisible.value = false
  }

  return { settingPageVisible, enterSetting, leaveSetting }
}
