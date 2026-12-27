import { createApp } from 'vue'
import { detectAndApplyOS } from '@ui/utils/theme'
import FloatingOverlayWindow from './components/floatingOverlay/FloatingOverlayWindow.vue'
import './style.css'

// 页面加载完成前挂载浮层并注册 IPC 监听。
detectAndApplyOS()
createApp(FloatingOverlayWindow).mount('#floating-overlay-app')
