import type { WinkInkApi } from './index'

declare global {
  interface Window {
    winkink: WinkInkApi
  }
}

export {}
