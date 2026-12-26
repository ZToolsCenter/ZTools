import { defineConfig } from 'vitest/config'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const packageJson = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8'))
const pluginZipWorkerPathId = '\0plugin-zip-worker-path'
const electronAssetPrefix = '\0electron-vite-asset:'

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
    },
    {
      name: 'electron-vite-asset-query',
      enforce: 'pre',
      /**
       * 在 Vitest 中接管 electron-vite 的 `?asset` 静态资源路径查询，返回真实文件路径。
       * @param id 导入标识符。
       * @param importer 发起导入的模块路径。
       * @returns 虚拟资源模块标识符；非 `?asset` 查询返回 undefined。
       */
      async resolveId(id, importer) {
        if (!id.endsWith('?asset')) return
        // 去除 ?asset 后交由 Vite 解析别名与相对路径，保持与 electron-vite 一致的真实文件路径。
        const cleanId = id.slice(0, -'?asset'.length)
        const resolved = await this.resolve(cleanId, importer, { skipSelf: true })
        if (!resolved) return
        return `${electronAssetPrefix}${resolved.id}`
      },
      /**
       * 将虚拟 `?asset` 模块转为默认导出绝对路径字符串的 ESM 模块。
       * @param id 待加载的模块标识符。
       * @returns 导出真实文件路径字符串的模块代码，或 undefined。
       */
      load(id) {
        if (!id.startsWith(electronAssetPrefix)) return
        const filePath = id.slice(electronAssetPrefix.length)
        return `export default ${JSON.stringify(filePath)}`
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
