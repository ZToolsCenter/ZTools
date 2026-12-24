import { DOMParser } from '@xmldom/xmldom'

export interface WindowsSettingsIndexEntry {
  id: string
  description: string
  keywords: string[]
  page: string
  policyIds: string
  deepLink: string
  icon: string
  condition: string
  host: string
}

/**
 * 读取系统索引中的设置任务、页面映射和本地化资源引用。
 * @param xml Windows 设置索引文本。
 * @returns 按文件顺序排列的索引条目。
 * @throws 索引格式错误或声明了文档类型时抛错。
 */
export function parseWindowsSettingsIndex(xml: string): WindowsSettingsIndexEntry[] {
  // 系统索引无需 DTD。限制可解析的结构，避免加载外部实体或接受残缺索引。
  if (/<!DOCTYPE/i.test(xml)) throw new Error('Windows 设置索引含有不支持的文档类型')
  const doc = new DOMParser({
    onError: (level, message) => {
      if (level !== 'warning') throw new Error(message)
    }
  }).parseFromString(xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml, 'application/xml')
  const nodes = doc.getElementsByTagName('SearchableContent')
  const entries: WindowsSettingsIndexEntry[] = []
  for (let i = 0; i < nodes.length; i++) {
    const entry = nodes.item(i)!
    const id = entry.getElementsByTagName('Filename').item(0)?.textContent?.trim()
    if (!id) continue
    const fields = new Map<string, string>()
    const keywords: string[] = []
    // 只用第一条设置路径，兼容旧版 PageID 和新版 Page 类型节点。
    const firstPath = entry.getElementsByTagName('Path').item(0)
    const scope = firstPath ?? entry
    let page = scope.getElementsByTagName('PageID').item(0)?.textContent?.trim() ?? ''
    if (!page) {
      const pathNodes = scope.getElementsByTagName('Node')
      for (let j = 0; j < pathNodes.length; j++) {
        const node = pathNodes.item(j)!
        if (node.getAttribute('Type') === 'Page') {
          page = node.textContent?.trim() ?? ''
          break
        }
      }
    }
    for (const tag of ['Description', 'DeepLink', 'Icon', 'Condition', 'HostID']) {
      fields.set(tag, entry.getElementsByTagName(tag).item(0)?.textContent?.trim() ?? '')
    }
    for (const tag of ['HighKeywords', 'Keywords']) {
      const list = entry.getElementsByTagName(tag)
      for (let j = 0; j < list.length; j++) {
        const value = list.item(j)?.textContent?.trim() ?? ''
        // 连写资源引用表示多组关键词，每组要独立调用系统解析器。
        if (value.startsWith('@@')) {
          keywords.push(
            ...value
              .slice(2)
              .split('@')
              .filter(Boolean)
              .map((ref) => '@' + ref)
          )
        } else if (value) keywords.push(value)
      }
    }
    entries.push({
      id,
      description: fields.get('Description')!,
      keywords,
      page,
      policyIds: scope.getElementsByTagName('PolicyIds').item(0)?.textContent?.trim() ?? '',
      deepLink: fields.get('DeepLink')!,
      icon: fields.get('Icon')!,
      condition: fields.get('Condition')!,
      host: fields.get('HostID')!
    })
  }
  return entries
}
