import { defineIpcContract } from './types'

export type ClipboardType = 'text' | 'image' | 'file'

export interface ClipboardHistoryOptions {
  projection?: 'full' | 'summary'
}

interface ClipboardFile {
  path: string
  name: string
  isDirectory: boolean
  exists?: boolean
}

interface ClipboardItem {
  id: string
  type: ClipboardType
  timestamp: number
  hash: string
  appName?: string
  bundleId?: string
  content?: string
  files?: ClipboardFile[]
  imagePath?: string
  resolution?: string
  preview?: string
  thumbnailPath?: string
  contentLength?: number
  truncated?: boolean
}

export interface ClipboardHistoryPage {
  items: ClipboardItem[]
  total: number
  page: number | null
  pageSize: number | null
}

interface ClipboardStatus {
  isRunning: boolean
  itemCount: number
  imageCount: number
  imageStorageSize: number
}

interface LastCopiedContent {
  type: ClipboardType
  data: string | ClipboardFile[]
  timestamp: number
  sequence: number
}

export type ClipboardWriteContentData =
  | { type: 'text'; content: string }
  | { type: 'image'; content: string }
  | { type: 'file'; content: string | string[] }

export interface ClipboardConfigUpdate {
  maxItems?: number
  maxImageSize?: number
  maxTotalImageSize?: number
  retentionDays?: number
}

type ClipboardMutationResult = { success: boolean }

export const clipboardContracts = {
  getHistory: defineIpcContract<
    [
      page?: number | null,
      pageSize?: number | null,
      filter?: string | null,
      options?: ClipboardHistoryOptions | null
    ],
    ClipboardHistoryPage
  >('clipboard:get-history'),
  getImageThumbnail: defineIpcContract<[idOrPath: string], string | null>(
    'clipboard:get-thumbnail'
  ),
  search: defineIpcContract<[keyword?: string | null], ClipboardItem[]>('clipboard:search'),
  delete: defineIpcContract<[id: string], ClipboardMutationResult>('clipboard:delete'),
  clear: defineIpcContract<
    [type?: ClipboardType | '' | null],
    ClipboardMutationResult & { count: number }
  >('clipboard:clear'),
  getStatus: defineIpcContract<[], ClipboardStatus>('clipboard:get-status'),
  write: defineIpcContract<[id: string, shouldPaste?: boolean | null], ClipboardMutationResult>(
    'clipboard:write'
  ),
  writeContent: defineIpcContract<
    [data: ClipboardWriteContentData, shouldPaste?: boolean | null],
    ClipboardMutationResult
  >('clipboard:write-content'),
  updateConfig: defineIpcContract<[config: ClipboardConfigUpdate], ClipboardMutationResult>(
    'clipboard:update-config'
  )
}

export const rendererClipboardContracts = {
  copyToClipboard: defineIpcContract<[text: string], void>('copy-to-clipboard'),
  getLastCopiedContent: defineIpcContract<[timeLimit?: number], LastCopiedContent | null>(
    'get-last-copied-content'
  )
}
