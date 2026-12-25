import './assets/titlebar.css'
import { createApp } from 'vue'
import { detectAndApplyOS } from '@ui/utils/theme'
import DetachedTitlebar from './components/detached/DetachedTitlebar.vue'

// 统一在挂载前写入 html.os-* 平台标识。
detectAndApplyOS()

createApp(DetachedTitlebar).mount('#titlebar-app')
