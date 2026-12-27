import './style.css'
import { createApp } from 'vue'
import { detectAndApplyOS } from '@ui/utils/theme'
import SuperPanel from './components/SuperPanel.vue'

// 在应用初始化前统一写入 html.os-* 平台标识。
detectAndApplyOS()

// 创建超级面板应用（不需要 Pinia store）
const app = createApp(SuperPanel)
app.mount('#super-panel-app')

console.log('[超级面板] 独立入口已加载')
