import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  invalidatePluginManifest,
  readPluginManifest
} from '../../src/main/core/pluginManifestCache'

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
