import { createApp } from 'vue'
import { detectAndApplyOS } from '@ui/utils/theme'
import FloatingDialogWindow from './components/floatingDialog/FloatingDialogWindow.vue'
import './style.css'

// 在独立页面完成入口加载前注册弹窗消息监听。
detectAndApplyOS()
createApp(FloatingDialogWindow).mount('#floating-dialog-app')
