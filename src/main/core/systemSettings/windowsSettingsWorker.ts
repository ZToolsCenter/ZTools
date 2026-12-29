import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { release } from 'node:os'
import { join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { parseWindowsSettingsIndex, type WindowsSettingsIndexEntry } from './windowsSettingsIndex'

export interface WindowsSettingsIndexSnapshot {
  fingerprint: string
  indexes: WindowsSettingsIndexEntry[][]
}

/**
 * 在独立线程读取系统索引并按内容规模排列版本。
 * @param root 本机 Windows 目录。
 * @returns 供主进程本地化的索引快照。
 * @throws 系统索引目录无法读取时抛错。
 */
async function readIndexes(root: string): Promise<WindowsSettingsIndexSnapshot> {
  const directory = join(root, 'ImmersiveControlPanel', 'Settings')
  const names = (await readdir(directory)).filter((name) =>
    /^AllSystemSettings_.*\.xml$/i.test(name)
  )
  const fingerprint = createHash('sha256').update(release())
  const indexes: WindowsSettingsIndexEntry[][] = []

  // 同一系统可能保留多套索引，个别版本不可读时继续使用其它版本。
  for (const name of names.sort()) {
    try {
      const file = join(directory, name)
      const info = await stat(file)
      if (!info.isFile() || info.size > 32 * 1024 * 1024) continue
      const bytes = await readFile(file)
      const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8'
      const rows = parseWindowsSettingsIndex(new TextDecoder(encoding).decode(bytes))
      if (!rows.length) continue
      fingerprint.update(JSON.stringify([name, info.size, info.mtimeMs]))
      indexes.push(rows)
    } catch {
      // 保留这次成功读取的版本，避免单个损坏文件使整个目录失效。
    }
  }
  indexes.sort((a, b) => b.length - a.length)
  return { fingerprint: fingerprint.digest('hex'), indexes }
}

// Worker 错误由创建它的主进程接收，并回退到静态目录。
void readIndexes(workerData.root).then(
  (snapshot) => parentPort?.postMessage(snapshot),
  (error) => {
    throw error
  }
)
