import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/**
 * 合并条件类名并按 Tailwind CSS v4 规则自动消除冲突。
 *
 * @param inputs 任意数量的类名、对象或数组。
 * @returns 去重且无冲突的最终类名字符串。
 */
export function cn(...inputs: ClassValue[]): string {
  // 先展开条件类名，再交给 tailwind-merge 解析后写优先冲突。
  return twMerge(clsx(inputs))
}
