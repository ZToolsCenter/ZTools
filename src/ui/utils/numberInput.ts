export type ZNumberInputInvalidReason = 'empty' | 'below-min' | 'above-max' | 'not-integer'

export interface ZNumberInputValidationConstraints {
  /** 允许的最小值。 */
  min?: number
  /** 允许的最大值。 */
  max?: number
  /** 是否要求为安全整数。 */
  integer?: boolean
}

export type ZNumberInputValidationResult =
  | { valid: true; value: number }
  | { valid: false; rawValue: number | undefined; reason: ZNumberInputInvalidReason }

/**
 * 读取指定 locale 下数字格式化使用的小数点与分组分隔符。
 *
 * @param locale 区域设置字符串（如 `zh-CN`）。
 * @returns 小数点与分组分隔符。
 */
function getLocaleNumberSeparators(locale: string): { decimal: string; group: string } {
  try {
    const parts = new Intl.NumberFormat(locale, { useGrouping: true }).formatToParts(1234.5)
    const decimal = parts.find((part) => part.type === 'decimal')?.value ?? '.'
    const group = parts.find((part) => part.type === 'group')?.value ?? ','
    return { decimal, group }
  } catch {
    return { decimal: '.', group: ',' }
  }
}

/**
 * 在 Reka UI 格式化舍入前直接解析并校验原始输入文本，防止 `0.9999`、`1.0001` 等小数被四舍五入为合法整数。
 *
 * @param rawText 输入框在提交瞬间保留的未格式化原始字符串。
 * @param fallbackValue 当原始文本包含非 ASCII 数字等特殊格式时回退使用的解析数值。
 * @param constraints 当前数值输入框的上下限与整数约束。
 * @param locale 区域设置，用于识别本地化小数点与分组分隔符。
 * @returns 校验通过时返回规范化数值，失败时返回原始数值与具体原因。
 */
export function validateRawNumberInputText(
  rawText: string,
  fallbackValue: number | undefined,
  constraints: ZNumberInputValidationConstraints = {},
  locale = 'zh-CN'
): ZNumberInputValidationResult {
  const trimmed = rawText.trim()
  // 空白输入直接归类为空值，交由调用方恢复默认值或原值。
  if (!trimmed) {
    return { valid: false, rawValue: undefined, reason: 'empty' }
  }

  // 归一化本地化分隔符与 Unicode 负号，便于直接识别未舍入的小数文本。
  const { decimal, group } = getLocaleNumberSeparators(locale)
  let normalized = trimmed.replace(/\u2212/g, '-')
  if (group && group !== decimal) {
    normalized = normalized.split(group).join('')
  }
  if (decimal && decimal !== '.') {
    normalized = normalized.split(decimal).join('.')
  }

  // 去除所有内部空白字符（含人为键入空格或本地化窄空格），避免 NumberParser 剥离空白后把超长小数舍入为合法整数。
  const compact = normalized.replace(/\s+/g, '')

  // 标准十进制文本按未舍入原文校验，避免 4 位及以上小数或含空白的超长小数在 Reka UI 内被提前四舍五入。
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(compact)) {
    const parsed = Number(compact)
    if (!Number.isFinite(parsed)) {
      return { valid: false, rawValue: undefined, reason: 'empty' }
    }

    if (constraints.integer) {
      const dotIndex = compact.indexOf('.')
      const hasNonZeroFraction = dotIndex !== -1 && /[1-9]/.test(compact.slice(dotIndex + 1))
      // 超长小数（如 21 位小数或含空格的 0.999999999 999999999）即使在 IEEE-754 中近似为整数，也必须按非整数或越界拒绝。
      if (hasNonZeroFraction) {
        const isNegative = compact.startsWith('-')
        const intPartRaw = dotIndex > 0 ? compact.slice(0, dotIndex).replace(/^[+-]/, '') : '0'
        const intPart = Number(intPartRaw || '0')
        if (constraints.min !== undefined) {
          const roundedUpToMin =
            !isNegative && parsed === constraints.min && intPart < constraints.min
          if (parsed < constraints.min || roundedUpToMin) {
            return { valid: false, rawValue: parsed, reason: 'below-min' }
          }
        }
        if (constraints.max !== undefined) {
          const roundedDownToMax =
            !isNegative && parsed === constraints.max && intPart >= constraints.max
          if (parsed > constraints.max || roundedDownToMax) {
            return { valid: false, rawValue: parsed, reason: 'above-max' }
          }
        }
        return { valid: false, rawValue: parsed, reason: 'not-integer' }
      }
    }

    return validateNumberInputValue(parsed, constraints)
  }

  // 科学计数法文本：整数模式直接拒绝（防止 0.999999999999999999e0 经 Number() 舍入成合法整数 1），非整数模式按 Number 解析校验。
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)[eE][+-]?\d+$/.test(compact)) {
    const parsed = Number(compact)
    if (constraints.integer) {
      if (!Number.isFinite(parsed)) {
        return { valid: false, rawValue: undefined, reason: 'empty' }
      }
      return { valid: false, rawValue: parsed, reason: 'not-integer' }
    }
    return validateNumberInputValue(parsed, constraints)
  }

  // 整数模式下拒绝无法验证原文精度的回退值，防止本地化或含特殊分隔符的小数经 NumberParser 舍入后绕过校验。
  if (constraints.integer) {
    if (fallbackValue === undefined || !Number.isFinite(fallbackValue)) {
      return { valid: false, rawValue: undefined, reason: 'empty' }
    }
    return { valid: false, rawValue: fallbackValue, reason: 'not-integer' }
  }

  // 非整数模式下对其余本地化数字回退到 Reka UI 解析结果进行统一校验。
  return validateNumberInputValue(fallbackValue, constraints)
}

/**
 * 校验数值输入框提交的原始数值，区分空值、非整数与越界场景，避免手动键入被静默钳制。
 *
 * @param rawValue Reka UI 在非钳制模式下解析出的原始数值，空白或不可解析时为 undefined / NaN。
 * @param constraints 当前数值输入框的上下限与整数约束。
 * @returns 校验通过时返回规范化后的数值，失败时返回原始值与具体原因。
 */
export function validateNumberInputValue(
  rawValue: number | undefined,
  constraints: ZNumberInputValidationConstraints = {}
): ZNumberInputValidationResult {
  // 空白输入、NaN 或无穷大统一视作空/非法输入，交由上层恢复默认值或上次有效值。
  if (rawValue === undefined || !Number.isFinite(rawValue)) {
    return { valid: false, rawValue: undefined, reason: 'empty' }
  }

  // 先校验上下限再校验整数，便于业务层按 below-min/above-max 做明确兜底。
  if (constraints.min !== undefined && rawValue < constraints.min) {
    return { valid: false, rawValue, reason: 'below-min' }
  }

  if (constraints.max !== undefined && rawValue > constraints.max) {
    return { valid: false, rawValue, reason: 'above-max' }
  }

  if (constraints.integer && !Number.isSafeInteger(rawValue)) {
    return { valid: false, rawValue, reason: 'not-integer' }
  }

  return { valid: true, value: rawValue }
}
