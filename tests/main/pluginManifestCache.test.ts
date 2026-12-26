import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { physicalFs } from '../../src/main/utils/physicalFs'
import {
  invalidatePluginManifest,
  readPluginManifest
} from '../../src/main/core/pluginManifestCache'

vi.mock('../../src/main/utils/physicalFs', () => ({
  physicalFs: { statSync: vi.fn() }
}))

it('复用清单解析结果，并在文件变化、显式失效和文件删除时刷新', () => {
  const root = mkdtempSync(join(tmpdir(), 'ztools-manifest-'))
  const file = join(root, 'plugin.json')
  try {
    writeFileSync(file, JSON.stringify({ name: 'demo', tools: {} }))
    const first = readPluginManifest(root)
    expect(first).toEqual({ name: 'demo', tools: {} })
    expect(readPluginManifest(root)).toBe(first)

    invalidatePluginManifest(root)
    const reloaded = readPluginManifest(root)
    expect(reloaded).toEqual(first)
    expect(reloaded).not.toBe(first)

    writeFileSync(file, JSON.stringify({ name: 'demo', providers: { ocr: { type: 'ocr' } } }))
    expect(readPluginManifest(root)?.providers).toEqual({ ocr: { type: 'ocr' } })
    rmSync(file)
    expect(readPluginManifest(root)).toBeUndefined()
    writeFileSync(file, '{')
    expect(readPluginManifest(root)).toBeUndefined()
    writeFileSync(file, JSON.stringify({ name: 'repaired' }))
    expect(readPluginManifest(root)?.name).toBe('repaired')
  } finally {
    invalidatePluginManifest(root)
    rmSync(root, { recursive: true, force: true })
  }
})

it.each([[null], [undefined], [12], [{}], [[]], ['']])('安全跳过无效插件路径 %j', (value) => {
  expect(readPluginManifest(value)).toBeUndefined()
  expect(() => invalidatePluginManifest(value)).not.toThrow()
})

it('使用物理 ASAR 签名判定缓存是否失效，并通过普通文件系统读取清单', () => {
  const root = mkdtempSync(join(tmpdir(), 'ztools-manifest-'))
  const archive = join(root, 'demo.ASAR')
  const physicalStat = vi.mocked(physicalFs.statSync)
  try {
    // Node 测试中用目录模拟 Electron 暴露的 ASAR 文件视图，实体签名单独提供。
    mkdirSync(archive)
    writeFileSync(join(archive, 'plugin.json'), JSON.stringify({ name: 'demo' }))
    const stat = statSync(archive)
    physicalStat
      .mockReturnValueOnce(stat)
      .mockReturnValueOnce(stat)
      .mockReturnValueOnce(Object.assign(statSync(archive), { size: stat.size + 1 }))
    const first = readPluginManifest(archive)
    expect(first).toEqual({ name: 'demo' })
    expect(readPluginManifest(archive)).toBe(first)
    const replaced = readPluginManifest(archive)
    expect(replaced).toEqual(first)
    expect(replaced).not.toBe(first)
    expect(physicalStat.mock.calls).toEqual([[archive], [archive], [archive]])
  } finally {
    invalidatePluginManifest(archive)
    rmSync(root, { recursive: true, force: true })
  }
})
