import './style.css'
import { createApp } from 'vue'
import UpdateWindow from './components/updater/UpdateWindow.vue'

const app = createApp(UpdateWindow)
app.mount('#updater-app')
