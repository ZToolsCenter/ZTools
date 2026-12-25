import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import { fileURLToPath, URL } from 'node:url'

const officialSyncServerUrl =
  process.env.ZTOOLS_OFFICIAL_SYNC_SERVER_URL?.trim() || 'https://z-tools.top'

// https://vitejs.dev/config/
export default defineConfig({
  base: './',
  define: {
    __ZTOOLS_OFFICIAL_SYNC_SERVER_URL__: JSON.stringify(officialSyncServerUrl)
  },
  server: {
    port: 5177, // 设置插件开发服务器端口（避免与主程序 5173 冲突）
    strictPort: true,
    open: false
  },
  plugins: [
    vue(),
    tailwindcss(),
    {
      name: 'configure-response-headers',
      configureServer: (server) => {
        server.middlewares.use((_req, res, next) => {
          // 允许加载自定义协议（ztools-icon://）和本地文件（file://）
          res.setHeader(
            'Content-Security-Policy',
            "default-src * 'unsafe-inline' 'unsafe-eval' data: blob: ztools-icon: file:; img-src * data: blob: ztools-icon: file:;"
          )
          next()
        })
      }
    }
  ],
  resolve: {
    dedupe: [
      'vue',
      'reka-ui',
      'lucide-vue-next',
      '@vueuse/core',
      '@tanstack/vue-virtual',
      'vue-json-pretty',
      'class-variance-authority',
      'vue-draggable-plus',
      'zod'
    ],
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': fileURLToPath(new URL('../../src/shared', import.meta.url)),
      '@ui': fileURLToPath(new URL('../../src/ui', import.meta.url))
    }
  }
})
