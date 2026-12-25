import { defineConfig } from 'vitest/config'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const packageJson = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8'))
const pluginZipWorkerPathId = '\0plugin-zip-worker-path'

export default defineConfig({
  plugins: [
    {
      name: 'plugin-zip-worker-path',
      enforce: 'pre',
      /**
       * 在 Vitest 中接管 electron-vite 构建时处理的 ZIP Worker 路径查询。
       * @param id 导入标识符。
       * @returns 虚拟模块标识符，其余导入交给 Vite。
       */
      resolveId(id) {
        if (id === './pluginZipWorker.mjs?modulePath') return pluginZipWorkerPathId
      },
      /**
       * 让测试使用同一份 Worker 源码运行真实线程。
       * @param id 待加载的模块标识符。
       * @returns 导出源码绝对路径的模块代码，或 undefined。
       */
      load(id) {
        if (id === pluginZipWorkerPathId) {
          return `export default ${JSON.stringify(resolve(__dirname, 'src/main/core/pluginZipWorker.mjs'))}`
        }
      }
    }
  ],
  define: {
    __ZTOOLS_TARGET_ELECTRON_VERSION__: JSON.stringify(packageJson.devDependencies.electron)
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts']
  },
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer/src'),
      '@shared': resolve('src/shared'),
      '@ui': resolve('src/ui')
    }
  }
})
