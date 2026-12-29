import { createPinia } from 'pinia'
import { createApp } from 'vue'
import { detectAndApplyOS } from '@ui/utils/theme'
import App from './App.vue'
import './style.css'

// 在应用初始化前统一写入 html.os-* 平台标识。
detectAndApplyOS()

const app = createApp(App)
const pinia = createPinia()

app.use(pinia)
app.mount('#app')
