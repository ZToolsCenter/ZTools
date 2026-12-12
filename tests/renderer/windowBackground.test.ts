import { describe, expect, it } from 'vitest'
import { getDefaultWindowBackground, normalizeWindowBackground } from '@shared/windowBackground'

describe('getDefaultWindowBackground', () => {
  it('Linux 默认使用不透明实色，由透明窗口和用户 alpha 共同实现半透明', () => {
    expect(getDefaultWindowBackground('linux')).toEqual({
      light: '#f4f4f4ff',
      dark: '#303133ff'
    })
  })

  it('Windows 仍按宿主材质选择亚克力或实色默认值', () => {
    expect(getDefaultWindowBackground('win32', 'acrylic')).toEqual({
      light: '#f5f5f7b8',
      dark: '#161616b8'
    })
    expect(getDefaultWindowBackground('win32', 'none')).toEqual({
      light: '#f4f4f4ff',
      dark: '#303133ff'
    })
  })

  it('macOS 继续使用原生材质默认叠色', () => {
    expect(getDefaultWindowBackground('darwin')).toEqual({
      light: '#f4f4f45c',
      dark: '#3031335c'
    })
  })
})

describe('normalizeWindowBackground', () => {
  it('保留八位 RGBA 并为旧六位色值补回默认 Alpha', () => {
    expect(
      normalizeWindowBackground({
        light: '#AABBCCDD',
        dark: '#293846'
      })
    ).toEqual({
      light: '#aabbccdd',
      dark: '#293846ab'
    })
  })

  it('忽略无效主题值', () => {
    expect(normalizeWindowBackground({ light: 'red', dark: 123 })).toEqual({})
  })
})
