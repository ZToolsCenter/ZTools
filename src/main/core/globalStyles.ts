/**
 * 全局样式定义
 * 用于注入到插件 WebContentsView 和独立窗口
 *
 * 注意：这些样式与 src/ui/styles/tokens.css 中的滚动条样式保持 1:1 一致
 * 宿主窗口与设置插件使用 tokens.css，第三方插件使用这里的注入样式
 */

/**
 * 全局浮动内嵌胶囊滚动条样式
 * 通过 3px 透明边框 + background-clip: content-box 避免贴边被窗口边框截断
 */
export const GLOBAL_SCROLLBAR_CSS = `
  /* 全局滚动条样式 - 仅在插件未自定义时生效 */
  ::-webkit-scrollbar {
    width: 10px !important;
    height: 10px !important;
  }

  ::-webkit-scrollbar-track {
    background: transparent !important;
    margin: 4px 0 !important;
  }

  ::-webkit-scrollbar-thumb {
    border: 3px solid transparent !important;
    background-clip: content-box !important;
    border-radius: 9999px !important;
    transition:
      background-color 0.2s ease,
      border-width 0.15s ease !important;
  }

  ::-webkit-scrollbar-thumb:hover {
    border-width: 2px !important;
  }

  ::-webkit-scrollbar-corner {
    background: transparent !important;
  }

  /* 亮色模式滚动条 */
  @media (prefers-color-scheme: light) {
    ::-webkit-scrollbar-thumb {
      background-color: rgba(0, 0, 0, 0.16) !important;
    }

    ::-webkit-scrollbar-thumb:hover {
      background-color: rgba(0, 0, 0, 0.28) !important;
    }

    ::-webkit-scrollbar-thumb:active {
      background-color: rgba(0, 0, 0, 0.4) !important;
    }
  }

  /* 暗色模式滚动条 */
  @media (prefers-color-scheme: dark) {
    ::-webkit-scrollbar-thumb {
      background-color: rgba(255, 255, 255, 0.18) !important;
    }

    ::-webkit-scrollbar-thumb:hover {
      background-color: rgba(255, 255, 255, 0.32) !important;
    }

    ::-webkit-scrollbar-thumb:active {
      background-color: rgba(255, 255, 255, 0.46) !important;
    }
  }
`
