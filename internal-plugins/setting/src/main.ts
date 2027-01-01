import { createApp } from 'vue'
import { setupDesktopHover } from '@ui/utils/desktopHover'
import App from './App.vue'
import './assets/styles'
import { router, enterSetting, leaveSetting } from './router'
import { initZtoolsBaseEventHandler } from '@/events'
import { refreshAccountProfile } from '@/composables'
// 单独导入注册事件
import './events/allCodeEvent'

ztools.onPluginEnter((action) => {
  console.log('[插件事件: onPluginEnter]', action)
  enterSetting(action)
  // 设置视图会被宿主缓存复用，每次重新进入都要从服务端刷新账号资料。
  void refreshAccountProfile({ force: true })
})

ztools.onPluginOut(leaveSetting)

// 检测操作系统并添加类名到 html 元素
function detectOS(): void {
  if (window.ztools.isWindows()) {
    document.documentElement.classList.add('os-windows')
  } else if (window.ztools.isMacOS()) {
    document.documentElement.classList.add('os-mac')
  } else {
    document.documentElement.classList.add('os-linux')
  }
}

// 设置插件使用独立的渲染页面，同步初始化平台标识和触摸悬停保护。
detectOS()
setupDesktopHover()

const app = createApp(App)
// 注册路由
app.use(router)

app.mount('#app')

// 注册 ztools 关键字跳转事件
initZtoolsBaseEventHandler()
