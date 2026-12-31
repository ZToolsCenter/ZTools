import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import * as Vue from 'vue'
import * as RekaUI from 'reka-ui'
import * as LucideVueNext from 'lucide-vue-next'
import * as VueUseCore from '@vueuse/core'
import VueJsonPretty from 'vue-json-pretty'
import { compileScript, parse } from 'vue/compiler-sfc'
import ts from 'typescript'
import type { Component } from 'vue'

// 共享与 Vitest 宿主一致的 ESM 模块实例，避免 Vue 运行时 CJS/ESM 双实例导致上下文失效。
const SHARED_RUNTIME_MODULES: Record<string, unknown> = {
  vue: Vue,
  'reka-ui': RekaUI,
  'lucide-vue-next': LucideVueNext,
  '@vueuse/core': VueUseCore,
  'vue-json-pretty': { __esModule: true, default: VueJsonPretty }
}

const compiledModuleCache = new Map<string, Record<string, unknown>>()

/**
 * 解析相对模块路径，依次尝试精确文件、.ts、.vue 及目录 index.ts。
 *
 * @param baseDir 当前模块所在目录。
 * @param specifier 相对导入路径。
 * @returns 解析出的绝对文件路径。
 * @throws 目标模块不存在时抛出 Error。
 */
function resolveRelativeFile(baseDir: string, specifier: string): string {
  const candidate = resolve(baseDir, specifier)
  const paths = [
    candidate,
    `${candidate}.ts`,
    `${candidate}.vue`,
    `${candidate}.js`,
    resolve(candidate, 'index.ts')
  ]
  for (const filePath of paths) {
    if (existsSync(filePath)) return filePath
  }
  throw new Error(`[loadVueSfc] 无法解析相对模块: ${specifier} (baseDir=${baseDir})`)
}

/**
 * 编译并执行本地 TypeScript 模块，返回其导出对象。
 *
 * @param filePath TypeScript 模块绝对路径。
 * @param overrides 可选模块替身映射。
 * @returns 模块 exports 对象。
 */
function loadLocalTsModule(
  filePath: string,
  overrides: Record<string, unknown>
): Record<string, unknown> {
  const cached = compiledModuleCache.get(filePath)
  if (cached) return cached

  const source = readFileSync(filePath, 'utf8')
  const transpiled = ts.transpileModule(source, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    }
  })

  const moduleObj: { exports: Record<string, unknown> } = { exports: {} }
  compiledModuleCache.set(filePath, moduleObj.exports)
  const localRequire = createModuleResolver(filePath, overrides)
  const fn = new Function('exports', 'require', 'module', transpiled.outputText) as (
    exports: Record<string, unknown>,
    requireFn: (id: string) => unknown,
    moduleArg: { exports: Record<string, unknown> }
  ) => void
  fn(moduleObj.exports, localRequire, moduleObj)
  compiledModuleCache.set(filePath, moduleObj.exports)
  return moduleObj.exports
}

/**
 * 为已编译的 SFC / TS 模块解析相对路径、@shared 别名与共享运行时，并忽略样式。
 *
 * @param currentFilePath 当前正在执行的模块绝对路径。
 * @param overrides 调用方提供的模块覆盖映射。
 * @returns 模块加载函数。
 */
function createModuleResolver(
  currentFilePath: string,
  overrides: Record<string, unknown>
): (specifier: string) => unknown {
  const nodeRequire = createRequire(currentFilePath)
  const baseDir = dirname(currentFilePath)

  return (specifier: string): unknown => {
    if (specifier in overrides) return overrides[specifier]
    if (specifier in SHARED_RUNTIME_MODULES) return SHARED_RUNTIME_MODULES[specifier]
    // Node 单测环境下忽略纯样式副作用导入。
    if (specifier.endsWith('.css')) return {}

    // 递归编译的模块不经过 Vite，需在这里还原共享源码目录。
    const shared = specifier.startsWith('@shared/')
    if (shared || specifier.startsWith('.')) {
      const resolvedPath = shared
        ? resolveRelativeFile(resolve('src/shared'), specifier.slice('@shared/'.length))
        : resolveRelativeFile(baseDir, specifier)
      if (resolvedPath in overrides) return overrides[resolvedPath]
      if (resolvedPath.endsWith('.vue')) {
        return { __esModule: true, default: loadVueSfc(resolvedPath, overrides) }
      }
      if (resolvedPath.endsWith('.ts')) {
        return loadLocalTsModule(resolvedPath, overrides)
      }
      return nodeRequire(resolvedPath)
    }

    return nodeRequire(specifier)
  }
}

/**
 * 使用 vue/compiler-sfc 与 TypeScript 实时编译并加载真实 Vue 单文件组件，供 Vitest Node 单测直接挂载验证。
 *
 * @param sfcPath Vue 单文件组件绝对或项目相对路径。
 * @param overrides 可选模块覆盖映射，用于按需注入依赖。
 * @returns 可直接传入 mountInVirtualDom 的真实 Vue 组件定义。
 * @throws 编译结果缺少默认导出时抛出 Error。
 */
export function loadVueSfc(sfcPath: string, overrides: Record<string, unknown> = {}): Component {
  const absPath = resolve(sfcPath)
  const useCache = Object.keys(overrides).length === 0
  if (useCache) {
    const cached = compiledModuleCache.get(absPath)
    if (cached?.default) return cached.default as Component
  }

  const source = readFileSync(absPath, 'utf8')
  const { descriptor, errors } = parse(source, { filename: absPath })
  if (errors.length > 0) {
    throw new Error(`[loadVueSfc] 解析 ${absPath} 失败: ${errors[0].message}`)
  }

  // 使用 inlineTemplate 将 <script setup> 与 <template> 编译为完整真实组件定义。
  const compiled = compileScript(descriptor, {
    id: absPath,
    inlineTemplate: true
  })
  const transpiled = ts.transpileModule(compiled.content, {
    fileName: absPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    }
  })

  const moduleObj: { exports: Record<string, unknown> } = { exports: {} }
  const localRequire = createModuleResolver(absPath, overrides)
  const fn = new Function('exports', 'require', 'module', transpiled.outputText) as (
    exports: Record<string, unknown>,
    requireFn: (id: string) => unknown,
    moduleArg: { exports: Record<string, unknown> }
  ) => void
  fn(moduleObj.exports, localRequire, moduleObj)

  const component = moduleObj.exports.default as Component | undefined
  if (!component) {
    throw new Error(`[loadVueSfc] 组件 ${absPath} 未导出默认组件`)
  }
  if (useCache) {
    compiledModuleCache.set(absPath, moduleObj.exports)
  }
  return component
}
