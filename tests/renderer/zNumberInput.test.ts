import { describe, expect, it } from 'vitest'
import { h, nextTick, ref, type Component } from 'vue'
import {
  validateNumberInputValue,
  validateRawNumberInputText,
  type ZNumberInputInvalidReason
} from '@ui/utils/numberInput'
import { loadVueSfc } from './helpers/loadVueSfc'
import { mountInVirtualDom, type TestElement } from './helpers/virtualDomRenderer'

const ZNumberInput = loadVueSfc('src/ui/components/ZNumberInput.vue')

/**
 * 构造挂载真实 ZNumberInput 的测试宿主组件（避免单文件内多次调用 defineComponent）。
 *
 * @param renderProps 返回当前组件 props 的 getter。
 * @returns Vue 组件配置对象。
 */
function createNumberInputHost(renderProps: () => Record<string, unknown>): Component {
  return {
    setup() {
      return () => h(ZNumberInput, renderProps())
    }
  }
}

describe('ZNumberInput', () => {
  it('validateNumberInputValue 与 validateRawNumberInputText 准确拦截空值、越界值与高精度小数', () => {
    expect(validateNumberInputValue(undefined, { min: 1, max: 3650, integer: true })).toEqual({
      valid: false,
      rawValue: undefined,
      reason: 'empty'
    })
    expect(validateNumberInputValue(Number.NaN, { min: 1, max: 3650, integer: true })).toEqual({
      valid: false,
      rawValue: undefined,
      reason: 'empty'
    })
    expect(validateNumberInputValue(0, { min: 1, max: 3650, integer: true })).toEqual({
      valid: false,
      rawValue: 0,
      reason: 'below-min'
    })
    expect(validateNumberInputValue(4000, { min: 1, max: 3650, integer: true })).toEqual({
      valid: false,
      rawValue: 4000,
      reason: 'above-max'
    })
    expect(validateNumberInputValue(1.5, { min: 1, max: 3650, integer: true })).toEqual({
      valid: false,
      rawValue: 1.5,
      reason: 'not-integer'
    })
    expect(validateNumberInputValue(1.5, { min: 1, max: 3650, integer: false })).toEqual({
      valid: true,
      value: 1.5
    })

    // 原始文本直检：4 位及以上小数与 21 位超长小数均不得四舍五入为合法整数 1。
    expect(validateRawNumberInputText('0.9999', 1, { min: 1, max: 3650, integer: true })).toEqual({
      valid: false,
      rawValue: 0.9999,
      reason: 'below-min'
    })
    expect(validateRawNumberInputText('0.9999', 1, { min: 0, max: 3650, integer: true })).toEqual({
      valid: false,
      rawValue: 0.9999,
      reason: 'not-integer'
    })
    expect(validateRawNumberInputText('1.0001', 1, { min: 1, max: 3650, integer: true })).toEqual({
      valid: false,
      rawValue: 1.0001,
      reason: 'not-integer'
    })
    expect(
      validateRawNumberInputText('1.000000000000000000001', 1, {
        min: 1,
        max: 3650,
        integer: true
      })
    ).toEqual({
      valid: false,
      rawValue: 1,
      reason: 'not-integer'
    })
    expect(
      validateRawNumberInputText('0.999999999999999999999', 1, {
        min: 1,
        max: 3650,
        integer: true
      })
    ).toEqual({
      valid: false,
      rawValue: 1,
      reason: 'below-min'
    })
    expect(validateRawNumberInputText('-0.1', -0.1, { min: 1, max: 3650, integer: true })).toEqual({
      valid: false,
      rawValue: -0.1,
      reason: 'below-min'
    })
  })

  it('挂载真实 ZNumberInput.vue：拦截 0.9999/1.0001/-0.1/0/负数，绝不四舍五入或钳制为 1', async () => {
    const retentionDays = ref(30)
    const savedHistory: number[] = []
    const invalidEvents: Array<{
      rawValue: number | undefined
      reason: ZNumberInputInvalidReason
    }> = []

    const Host = createNumberInputHost(() => ({
      modelValue: retentionDays.value,
      min: 1,
      max: 3650,
      step: 1,
      integer: true,
      ariaLabel: '剪贴板历史保存天数',
      'onUpdate:modelValue': (val: number) => {
        retentionDays.value = val
      },
      onChange: (val: number) => {
        savedHistory.push(val)
      },
      onInvalid: (rawValue: number | undefined, reason: ZNumberInputInvalidReason) => {
        invalidEvents.push({ rawValue, reason })
        if (reason === 'empty' || reason === 'below-min') {
          retentionDays.value = 180
          savedHistory.push(180)
        }
      }
    }))

    const mounted = mountInVirtualDom(Host)
    try {
      await nextTick()
      const getInput = (): TestElement => mounted.container.querySelector('input')!
      expect(getInput().value).toBe('30')

      // 1. 手动输入 1.0001 并失焦：必须在格式化前拦截为 not-integer，不得四舍五入成 1 提交。
      getInput().value = '1.0001'
      getInput().trigger('input')
      getInput().trigger('blur')
      await nextTick()
      expect(retentionDays.value).toBe(30)
      expect(savedHistory).toEqual([])
      expect(invalidEvents.at(-1)).toEqual({ rawValue: 1.0001, reason: 'not-integer' })
      expect(getInput().value).toBe('30')

      // 2. 手动输入 0.9999 并回车：识别为 below-min(0.9999) 并恢复默认 180，绝不保存为 1。
      getInput().value = '0.9999'
      getInput().trigger('input')
      getInput().trigger('keydown', { key: 'Enter' })
      await nextTick()
      expect(retentionDays.value).toBe(180)
      expect(savedHistory).toEqual([180])
      expect(invalidEvents.at(-1)).toEqual({ rawValue: 0.9999, reason: 'below-min' })
      expect(getInput().value).toBe('180')

      // 3. 手动输入 -0.1 并失焦：触发 below-min(-0.1) 而非静默钳制为 1。
      retentionDays.value = 45
      await nextTick()
      getInput().value = '-0.1'
      getInput().trigger('input')
      getInput().trigger('blur')
      await nextTick()
      expect(retentionDays.value).toBe(180)
      expect(savedHistory).toEqual([180, 180])
      expect(invalidEvents.at(-1)).toEqual({ rawValue: -0.1, reason: 'below-min' })

      // 4. 21 位超长小数与含内部空白的 0.999999999 999999999 在 integer:true 下同样拒绝，不落盘为 1。
      retentionDays.value = 60
      await nextTick()
      getInput().value = '1.000000000000000000001'
      getInput().trigger('input')
      getInput().trigger('keydown', { key: 'Enter' })
      await nextTick()
      expect(retentionDays.value).toBe(60)
      expect(savedHistory).toEqual([180, 180])
      expect(invalidEvents.at(-1)?.reason).toBe('not-integer')
      expect(getInput().value).toBe('60')

      getInput().value = '0.999999999 999999999'
      getInput().trigger('input')
      getInput().trigger('keydown', { key: 'Enter' })
      await nextTick()
      expect(retentionDays.value).toBe(180)
      expect(savedHistory).toEqual([180, 180, 180])
      expect(invalidEvents.at(-1)?.reason).toBe('below-min')
      expect(getInput().value).toBe('180')

      // 无法验证原文精度的非标准数字串及科学计数法在 integer:true 下绝不采信舍入后的整数。
      expect(
        validateRawNumberInputText('٠.٩٩٩٩٩٩٩٩٩٩٩٩٩٩٩٩٩٩٩٩', 1, {
          min: 1,
          max: 3650,
          integer: true
        })
      ).toEqual({ valid: false, rawValue: 1, reason: 'not-integer' })
      expect(
        validateRawNumberInputText('0.999999999999999999e0', 1, {
          min: 1,
          max: 3650,
          integer: true
        })
      ).toEqual({ valid: false, rawValue: 1, reason: 'not-integer' })
      expect(
        validateRawNumberInputText('0.999999999 999999999e0', 1, {
          min: 1,
          max: 3650,
          integer: true
        })
      ).toEqual({ valid: false, rawValue: 1, reason: 'not-integer' })

      // 5. 到达下限 min=1 时，减少按钮禁用，ArrowDown 钳制在 1 不触发 invalid，ArrowUp 正常步进至 2。
      retentionDays.value = 1
      await nextTick()
      const decBtn = mounted.container.querySelector('[aria-label="减少数值"]')!
      const incBtn = mounted.container.querySelector('[aria-label="增加数值"]')!
      expect(decBtn.disabled).toBe(true)
      expect(incBtn.disabled).toBe(false)

      const invalidCountBeforeArrow = invalidEvents.length
      getInput().trigger('keydown', { key: 'ArrowDown' })
      await nextTick()
      expect(retentionDays.value).toBe(1)
      expect(invalidEvents.length).toBe(invalidCountBeforeArrow)

      getInput().trigger('keydown', { key: 'ArrowUp' })
      await nextTick()
      expect(retentionDays.value).toBe(2)
      expect(savedHistory.at(-1)).toBe(2)

      // 6. 到达上限 max=3650 时，增加按钮禁用。
      retentionDays.value = 3650
      await nextTick()
      expect(mounted.container.querySelector('[aria-label="增加数值"]')!.disabled).toBe(true)
      expect(mounted.container.querySelector('[aria-label="减少数值"]')!.disabled).toBe(false)
    } finally {
      mounted.unmount()
    }
  })

  it('挂载真实 ZNumberInput.vue：清空失焦恢复原显示，且连续两次输入相同非法值每次都触发 invalid 并恢复显示', async () => {
    const modelValue = ref<number | undefined>(30)
    const invalidEvents: Array<{
      rawValue: number | undefined
      reason: ZNumberInputInvalidReason
    }> = []
    const changeEvents: number[] = []

    const Host = createNumberInputHost(() => ({
      modelValue: modelValue.value,
      min: 1,
      max: 3650,
      step: 1,
      integer: true,
      ariaLabel: '测试整数输入',
      'onUpdate:modelValue': (val: number) => {
        modelValue.value = val
      },
      onChange: (val: number) => {
        changeEvents.push(val)
      },
      onInvalid: (rawValue: number | undefined, reason: ZNumberInputInvalidReason) => {
        // 业务层保持原值不变，检验组件自身的显示复位与重复非法触发能力。
        invalidEvents.push({ rawValue, reason })
      }
    }))

    const mounted = mountInVirtualDom(Host)
    try {
      await nextTick()
      const getInput = (): TestElement => mounted.container.querySelector('input')!
      expect(getInput().value).toBe('30')

      // 1. 清空输入并失焦 -> 触发 invalid(empty) 并恢复显示为 '30'。
      getInput().value = ''
      getInput().trigger('input')
      await nextTick()
      getInput().trigger('blur')
      await nextTick()
      await nextTick()
      expect(invalidEvents).toEqual([{ rawValue: undefined, reason: 'empty' }])
      expect(changeEvents).toEqual([])
      expect(getInput().value).toBe('30')

      // 2. 连续两次键入相同的非法值 '0'，两次都必须触发 invalid 且恢复显示文本为 '30'。
      for (let round = 1; round <= 2; round += 1) {
        getInput().value = '0'
        getInput().trigger('input')
        await nextTick()
        getInput().trigger('blur')
        await nextTick()
        await nextTick()
        expect(invalidEvents).toHaveLength(1 + round)
        expect(invalidEvents.at(-1)).toEqual({ rawValue: 0, reason: 'below-min' })
        expect(getInput().value).toBe('30')
      }

      // 3. 连续两次键入相同的非法小数 '0.9999'（且当前合法值恰好是 1），两次均拒绝并恢复 '1'。
      modelValue.value = 1
      await nextTick()
      expect(getInput().value).toBe('1')
      for (let round = 1; round <= 2; round += 1) {
        getInput().value = '0.9999'
        getInput().trigger('input')
        await nextTick()
        getInput().trigger('keydown', { key: 'Enter' })
        await nextTick()
        await nextTick()
        expect(invalidEvents).toHaveLength(3 + round)
        expect(invalidEvents.at(-1)).toEqual({ rawValue: 0.9999, reason: 'below-min' })
        expect(modelValue.value).toBe(1)
        expect(getInput().value).toBe('1')
      }

      // 4. 受控值为 undefined 时连续两次输入 '0'，仍须每次都触发 invalid（不落入 passive 代理吞事件）。
      modelValue.value = undefined
      await nextTick()
      for (let round = 1; round <= 2; round += 1) {
        getInput().value = '0'
        getInput().trigger('input')
        await nextTick()
        getInput().trigger('blur')
        await nextTick()
        await nextTick()
        expect(invalidEvents).toHaveLength(5 + round)
        expect(invalidEvents.at(-1)).toEqual({ rawValue: 0, reason: 'below-min' })
        expect(getInput().value).toBe('')
      }
      expect(changeEvents).toEqual([])
    } finally {
      mounted.unmount()
    }
  })

  it('挂载真实 ZNumberInput.vue：min=0 且 integer=true 时 0.9999 明确报 not-integer 而非四舍五入为 1', async () => {
    const delayValue = ref(5)
    const invalidEvents: Array<{
      rawValue: number | undefined
      reason: ZNumberInputInvalidReason
    }> = []

    const Host = createNumberInputHost(() => ({
      modelValue: delayValue.value,
      min: 0,
      max: 600,
      step: 1,
      integer: true,
      ariaLabel: '插件延时关闭时间',
      'onUpdate:modelValue': (val: number) => {
        delayValue.value = val
      },
      onInvalid: (rawValue: number | undefined, reason: ZNumberInputInvalidReason) => {
        invalidEvents.push({ rawValue, reason })
      }
    }))

    const mounted = mountInVirtualDom(Host)
    try {
      await nextTick()
      const input = mounted.container.querySelector('input')!
      input.value = '0.9999'
      input.trigger('input')
      input.trigger('blur')
      await nextTick()
      expect(delayValue.value).toBe(5)
      expect(invalidEvents).toEqual([{ rawValue: 0.9999, reason: 'not-integer' }])
      expect(input.value).toBe('5')
    } finally {
      mounted.unmount()
    }
  })
})
