import { existsSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import path from 'path'
import {
  getProcessedVersion,
  isDevBuild,
  getDownloadUrl,
  generateDownloadLinksMarkdown
} from './version-utils.mjs'
import {
  mergeMacUpdateMetadata,
  readUpdateMetadata,
  selectMacUpdateZip,
  validateReferencedAsset,
  withReleaseNotes,
  writeUpdateMetadata
} from './update-metadata.mjs'

// 读取 changelog.md
let changelog = readFileSync('changelog.md', 'utf-8')

// 获取处理后的版本号
const version = getProcessedVersion()
const isDev = isDevBuild()
const downloadUrl = getDownloadUrl(isDev, version)

console.log(`📦 生成更新信息...`)
console.log(`版本号: ${version}`)
console.log(`构建类型: ${isDev ? 'dev' : 'release'}`)
console.log(`下载地址: ${downloadUrl}`)

// 使用待上传的实际文件名，避免 x64 和 ARM64 的命名差异导致链接失效。
const linuxDownloads = []
for (const [arch, directory] of [
  ['x64', process.env.LINUX_X64_ARTIFACT_DIR],
  ['ARM64', process.env.LINUX_ARM64_ARTIFACT_DIR]
]) {
  if (!directory) continue
  const files = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
  const installers = files.filter((file) => file.endsWith('.deb'))
  const archives = files.filter((file) => file.endsWith('.tar.gz'))
  if (installers.length !== 1 || archives.length !== 1) {
    throw new Error(`Linux ${arch} 产物目录必须包含一个 .deb 和一个 .tar.gz：${directory}`)
  }
  linuxDownloads.push({ arch, installer: installers[0], archive: archives[0] })
}

// 将快捷下载区追加到 GitHub Release 使用的 changelog。
const downloadLinks = generateDownloadLinksMarkdown(downloadUrl, version, linuxDownloads)
const updatedChangelog = changelog + downloadLinks

// CI 使用独立目录避免两个 macOS job 的同名 latest-mac.yml 相互覆盖。
const windowsMetadataPath = process.env.WINDOWS_UPDATE_METADATA || 'dist/latest.yml'
const macX64MetadataPath = process.env.MAC_X64_UPDATE_METADATA
const macArm64MetadataPath = process.env.MAC_ARM64_UPDATE_METADATA
const metadataOutputDir =
  process.env.UPDATE_METADATA_OUTPUT_DIR || path.dirname(windowsMetadataPath)
const requireUpdateMetadata = process.env.REQUIRE_UPDATE_METADATA === 'true'

if (existsSync(windowsMetadataPath)) {
  const windowsMetadata = withReleaseNotes(readUpdateMetadata(windowsMetadataPath), changelog)
  const windowsOutputPath = path.join(metadataOutputDir, 'latest.yml')
  writeUpdateMetadata(windowsOutputPath, windowsMetadata)
  console.log(`✅ 已生成 ${windowsOutputPath}`)
} else {
  const message = `未找到 Windows 更新元数据: ${windowsMetadataPath}`
  if (requireUpdateMetadata) throw new Error(message)
  console.warn(`⚠️ ${message}`)
}

if (macX64MetadataPath || macArm64MetadataPath) {
  if (!macX64MetadataPath || !macArm64MetadataPath) {
    throw new Error('必须同时提供 MAC_X64_UPDATE_METADATA 和 MAC_ARM64_UPDATE_METADATA')
  }

  const x64Metadata = readUpdateMetadata(macX64MetadataPath)
  const arm64Metadata = readUpdateMetadata(macArm64MetadataPath)
  const x64Zip = selectMacUpdateZip(x64Metadata, 'x64')
  const arm64Zip = selectMacUpdateZip(arm64Metadata, 'arm64')

  // 发布前确认 YAML 中的两个完整 ZIP 确实随构建产物存在。
  validateReferencedAsset(macX64MetadataPath, x64Zip)
  validateReferencedAsset(macArm64MetadataPath, arm64Zip)

  const macMetadata = mergeMacUpdateMetadata(x64Metadata, arm64Metadata, changelog)
  const macOutputPath = path.join(metadataOutputDir, 'latest-mac.yml')
  writeUpdateMetadata(macOutputPath, macMetadata)
  console.log(`✅ 已生成 ${macOutputPath}`)
} else if (requireUpdateMetadata) {
  throw new Error('缺少 macOS 双架构更新元数据路径')
}

writeFileSync('changelog.md', updatedChangelog)

console.log(`✅ 标准更新元数据已保留 files 中 electron-builder 生成的 SHA-512`)
console.log(`✅ 已更新 changelog.md（添加下载链接）`)
