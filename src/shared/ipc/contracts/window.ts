import type { SleepingSearch } from '../../mainWindowSleep'
import { defineIpcContract } from './types'

export const windowContracts = {
  takeSleepingSearch: defineIpcContract<[], SleepingSearch | null>('take-sleeping-search'),
  getWindowPosition: defineIpcContract<[], { x: number; y: number }>('get-window-position'),
  getWindowMaterial: defineIpcContract<[], 'acrylic' | 'none'>('get-window-material'),
  setTrayIconVisible: defineIpcContract<[visible: boolean], void>('set-tray-icon-visible')
}
