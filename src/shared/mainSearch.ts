/** 显式唤出搜索时的输入，文件可与已有主搜索词组合，文本替换整次输入。 */
export type MainSearchInput =
  | { type: 'files'; files: Array<{ path: string; name: string; isDirectory: boolean }> }
  | { type: 'text'; text: string }
