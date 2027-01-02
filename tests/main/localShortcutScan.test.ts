import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Dirent } from 'node:fs'
import {
  SCAN_SCOPE_CHILD_LIMIT,
  SCAN_SCOPE_READ_TIMEOUT_MS,
  applyScanScopeLimits,
  computeScanSignature,
  isScanNoiseEntry,
  isScanScopeChild,
  isScanScopeRootReachable,
  planScanExpansion,
  readScanScopeChildren,
  resolveLocalShortcutType,
  type LocalScanChild
} from '../../src/main/core/localShortcutScan'

/**
 * 构造一个扫描范围子项，便于限额与预算断言。
 * @param name 子项名称。
 * @param type 子项类型。
 * @returns 仅包含名称、路径与类型的子项。
 */
function createChild(name: string, type: LocalScanChild['type'] = 'file'): LocalScanChild {
  return { name, path: `C:/scope/${name}`, type }
}

/**
 * 构造指定数量的顺序子项。
 * @param count 子项数量。
 * @param prefix 名称前缀，用于区分不同范围。
 * @returns 按序号递增的子项列表。
 */
function createChildren(count: number, prefix = 'item'): LocalScanChild[] {
  return Array.from({ length: count }, (_unused, index) =>
    createChild(`${prefix}-${String(index).padStart(4, '0')}`)
  )
}

describe('扫描范围一级子项', () => {
  let root: string

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ztools-scan-scope-'))
  })

  afterEach(async () => {
    vi.useRealTimers()
    await fs.rm(root, { recursive: true, force: true })
  })

  it('只收录一级文件和目录，不展开子目录内容', async () => {
    await fs.writeFile(path.join(root, 'note.txt'), 'scan scope fixture')
    await fs.mkdir(path.join(root, 'nested'))
    await fs.writeFile(path.join(root, 'nested', 'deep.txt'), 'inner file')

    const result = await readScanScopeChildren(root)

    expect(result.status).toBe('ok')
    expect(result.children.map((child) => child.name)).toEqual(['nested', 'note'])
    expect(result.children.find((child) => child.name === 'nested')).toMatchObject({
      path: path.join(root, 'nested'),
      type: 'folder'
    })
    // 子目录内部的文件不会成为启动项
    expect(result.children.some((child) => child.name === 'deep')).toBe(false)
  })

  it('两次读取得到的顺序一致', async () => {
    for (const name of ['b.txt', 'a.txt', 'c.txt', 'z.txt']) {
      await fs.writeFile(path.join(root, name), name)
    }

    const first = await readScanScopeChildren(root)
    const second = await readScanScopeChildren(root)

    expect(first.children.map((child) => child.path)).toEqual(
      second.children.map((child) => child.path)
    )
    // 顺序必须与名称升序一致，否则搜索结果会抖动
    expect(first.children.map((child) => child.name)).toEqual(
      [...first.children.map((child) => child.name)].sort((left, right) =>
        left.localeCompare(right)
      )
    )
  })

  it('目录不存在时返回失败状态而不是抛错', async () => {
    const result = await readScanScopeChildren(path.join(root, 'missing'))

    expect(result.status).toBe('failed')
    expect(result.error).toBe('enoent')
    // 失败时不能返回空目录冒充“目录为空”
    expect(result.children).toEqual([])
  })

  it('读取超时返回失败状态且不抛错', async () => {
    vi.useFakeTimers()
    const neverResolves = new Promise<Dirent[]>(() => {})
    const pending = readScanScopeChildren(root, { readdir: () => neverResolves })

    await vi.advanceTimersByTimeAsync(SCAN_SCOPE_READ_TIMEOUT_MS)
    const result = await pending

    expect(result.status).toBe('failed')
    expect(result.error).toBe('timeout')
  })

  it('权限不足归类为不可读而不是不存在', async () => {
    const deniedError = Object.assign(new Error('EACCES'), { code: 'EACCES' })
    const result = await readScanScopeChildren(root, {
      readdir: () => Promise.reject(deniedError)
    })

    expect(result.status).toBe('failed')
    expect(result.error).toBe('eacces')
  })

  it('超时后重试不会再次提交底层读取', async () => {
    vi.useFakeTimers()
    const gatePath = path.join(root, 'gate-fixture')
    let readdirCalls = 0
    const hanging = new Promise<Dirent[]>(() => {})
    const deps = {
      readdir: (): Promise<Dirent[]> => {
        readdirCalls += 1
        return hanging
      }
    }

    const first = readScanScopeChildren(gatePath, deps)
    await vi.advanceTimersByTimeAsync(SCAN_SCOPE_READ_TIMEOUT_MS)
    expect(await first).toMatchObject({ status: 'failed', error: 'timeout' })

    const second = readScanScopeChildren(gatePath, deps)
    await vi.advanceTimersByTimeAsync(SCAN_SCOPE_READ_TIMEOUT_MS)

    expect(await second).toMatchObject({ status: 'failed', error: 'timeout' })
    // 上一笔读取仍未归队，不能占用新的线程池槽位
    expect(readdirCalls).toBe(1)
  })

  it('卷根不可访问时判定为不可达', async () => {
    const target = path.join(os.tmpdir(), 'scan-scope-root-fixture')
    const unreachable = {
      access: () => Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
    }
    const reachable = { access: () => Promise.resolve() }

    await expect(isScanScopeRootReachable(target, unreachable)).resolves.toBe(false)
    await expect(isScanScopeRootReachable(target, reachable)).resolves.toBe(true)
  })

  it('只过滤明确的系统与临时噪声', async () => {
    const fileNames = ['desktop.ini', 'Thumbs.db', '.DS_Store', 'note.tmp', '~$report.docx']
    for (const name of [...fileNames, '.gitignore', 'keep.txt']) {
      await fs.writeFile(path.join(root, name), name)
    }

    const result = await readScanScopeChildren(root)
    const names = result.children.map((child) => child.name)

    expect(names).toEqual(['.gitignore', 'keep'])
    // 点开头与隐藏属性不能一刀切过滤
    expect(isScanNoiseEntry('.hidden-config')).toBe(false)
    expect(isScanNoiseEntry('普通文件.txt')).toBe(false)
    expect(isScanNoiseEntry('Desktop.ini')).toBe(true)
  })
})

describe('扫描范围收录限额', () => {
  it('单范围最多收录 500 项', () => {
    const children = createChildren(SCAN_SCOPE_CHILD_LIMIT + 100)
    const limited = applyScanScopeLimits(children, 10_000)

    expect(limited.children).toHaveLength(SCAN_SCOPE_CHILD_LIMIT)
    expect(limited.truncated).toBe(true)
    // 保留名称排序后的前 N 项
    expect(limited.children[0]).toEqual(children[0])
  })

  it('未超上限时不标记截断', () => {
    const limited = applyScanScopeLimits(createChildren(3), 10)

    expect(limited.children).toHaveLength(3)
    expect(limited.truncated).toBe(false)
  })

  it('全局预算不足时按剩余额度截断', () => {
    const limited = applyScanScopeLimits(createChildren(10), 4)

    expect(limited.children).toHaveLength(4)
    expect(limited.truncated).toBe(true)
  })

  it('预算耗尽后返回值不再收录任何子项', () => {
    const limited = applyScanScopeLimits(createChildren(5), 0)

    expect(limited.children).toEqual([])
    expect(limited.truncated).toBe(true)
  })
})

describe('多范围收录计划', () => {
  it('先在显式条目去重后再截断，显式条目优先', () => {
    const children = createChildren(4)
    // 第一条已被显式添加，扫描范围不再重复收录
    const plan = planScanExpansion([children[0].path], [{ scopePath: 'C:/scope', children }], 2)

    expect(plan[0].children.map((child) => child.name)).toEqual([
      children[1].name,
      children[2].name
    ])
    expect(plan[0].truncated).toBe(true)
  })

  it('显式条目与父条目不占用全局预算', () => {
    const scopeChildren = createChildren(3)
    const plan = planScanExpansion(
      ['C:/explicit.exe', 'C:/scope'],
      [{ scopePath: 'C:/scope', children: scopeChildren }],
      3
    )

    expect(plan[0].children).toHaveLength(3)
    expect(plan[0].truncated).toBe(false)
  })

  it('多范围按登记顺序消耗预算，后到的范围被截断', () => {
    const first = createChildren(4, 'a')
    const second = createChildren(4, 'b')
    const plan = planScanExpansion(
      [],
      [
        { scopePath: 'C:/first', children: first },
        { scopePath: 'C:/second', children: second }
      ],
      5
    )

    expect(plan[0].children).toHaveLength(4)
    expect(plan[0].truncated).toBe(false)
    expect(plan[1].children).toHaveLength(1)
    expect(plan[1].truncated).toBe(true)
  })

  it('相同路径的跨范围子项只收录一次', () => {
    const shared = createChild('shared')
    const plan = planScanExpansion(
      [],
      [
        { scopePath: 'C:/first', children: [shared] },
        { scopePath: 'C:/second', children: [shared] }
      ],
      10
    )

    expect(plan[0].children).toHaveLength(1)
    expect(plan[1].children).toHaveLength(0)
    // 去重导致的减少不算上限截断
    expect(plan[1].truncated).toBe(false)
  })

  it('脏路径数据不参与展开也不抛错', () => {
    const dirtyChildren = [
      { name: 'bad', path: 123 as unknown as string, type: 'file' as const },
      { name: 'empty', path: '', type: 'file' as const },
      createChild('ok')
    ]

    const plan = planScanExpansion(
      [null as unknown as string, 'C:/scope'],
      [
        { scopePath: 'C:/scope', children: dirtyChildren },
        { scopePath: undefined as unknown as string, children: [] }
      ],
      10
    )

    expect(plan).toHaveLength(1)
    expect(plan[0].scopePath).toBe('C:/scope')
    expect(plan[0].children.map((child) => child.name)).toEqual(['ok'])
  })
})

describe('扫描范围签名', () => {
  it('内容相同签名相同，内容变化签名改变', () => {
    const base = createChildren(3)
    const sameSignature = computeScanSignature(createChildren(3))
    const changedSignature = computeScanSignature(createChildren(4))

    expect(computeScanSignature(base)).toBe(computeScanSignature(base))
    expect(sameSignature).toBe(computeScanSignature(base))
    expect(changedSignature).not.toBe(computeScanSignature(base))
  })

  it('名称相同但类型变化也会改变签名', () => {
    const asFile = [createChild('item', 'file')]
    const asFolder = [createChild('item', 'folder')]

    expect(computeScanSignature(asFile)).not.toBe(computeScanSignature(asFolder))
  })
})

describe('扫描范围路径判定', () => {
  it('只有父目录命中扫描范围时才算一级子项', async () => {
    const scope = path.join(os.tmpdir(), 'scan-scope-path-fixture')
    await fs.mkdir(path.join(scope, 'nested'), { recursive: true })

    expect(isScanScopeChild([scope], path.join(scope, 'note.txt'))).toBe(true)
    expect(isScanScopeChild([scope], path.join(scope, 'nested', 'deep.txt'))).toBe(false)
    expect(isScanScopeChild([scope], scope)).toBe(false)
    expect(isScanScopeChild([], path.join(scope, 'note.txt'))).toBe(false)

    await fs.rm(scope, { recursive: true, force: true })
  })

  it('按平台约定区分应用、文件夹和普通文件', () => {
    const base = os.tmpdir()

    expect(resolveLocalShortcutType(path.join(base, 'folder'), true)).toBe('folder')
    expect(resolveLocalShortcutType(path.join(base, 'note.txt'), false)).toBe('file')
    if (process.platform === 'win32') {
      expect(resolveLocalShortcutType(path.join(base, 'tool.exe'), false)).toBe('app')
      expect(resolveLocalShortcutType(path.join(base, 'tool.lnk'), false)).toBe('app')
    }
  })
})
