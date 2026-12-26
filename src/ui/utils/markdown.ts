import DOMPurify from 'dompurify'
import { marked } from 'marked'

/**
 * 将外部 Markdown 文本渲染为经过 XSS 消毒的安全 HTML。
 *
 * 适用于插件 README、插件更新日志与客户端更新说明等不受信任的外部内容，
 * 禁止注入脚本、内联样式表及交互式表单控件。
 *
 * @param source 原始 Markdown 文本。
 * @returns 可直接交给 v-html 渲染的安全 HTML 字符串；空输入返回空字符串。
 */
export function renderSafeMarkdown(source: string): string {
  // 空输入直接短路返回，避免无意义的解析和消毒开销。
  if (!source) return ''

  // 通过单次解析选项启用 GFM 与软换行，不修改 marked 全局默认配置。
  const rawHtml = marked.parse(source, {
    async: false,
    gfm: true,
    breaks: true
  })

  // 对解析后的 HTML 执行白名单消毒，屏蔽样式表和表单元素。
  return DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button']
  })
}
