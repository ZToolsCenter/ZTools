import { cva, type VariantProps } from 'class-variance-authority'

/**
 * 控件表面通用变体定义，统一 ZInput、ZTextarea、ZNumberInput、ZDateTimePicker、ZTimePicker（field 轻内凹域）
 * 与 ZSelect、ZMultiSelect、ZColorPicker（control 轻高光触发器）的 7px 圆角、只读/禁用态与均匀 1px 细框聚焦反馈。
 */
export const zControlSurfaceVariants = cva(
  'group rounded-[7px] border border-solid text-[var(--z-fg)] transition-[background-color,border-color,box-shadow] duration-150 ease-out motion-reduce:transition-none',
  {
    variants: {
      size: {
        sm: 'h-[28px] min-h-[28px] px-2.5 text-[12.5px]',
        md: 'h-[32px] min-h-[32px] px-3 text-[13px]',
        lg: 'h-[36px] min-h-[36px] px-3.5 text-[13.5px]',
        'multi-sm': 'min-h-[28px] px-2 py-[3px] text-[12.5px]',
        'multi-md': 'min-h-[32px] px-2.5 py-[4px] text-[13px]',
        'multi-lg': 'min-h-[36px] px-3 py-[5px] text-[13.5px]',
        none: ''
      },
      surface: {
        field: '',
        control: ''
      },
      focusMode: {
        within: '',
        visible:
          'cursor-pointer select-none outline-none focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)] disabled:opacity-45 disabled:cursor-not-allowed',
        interactive:
          'select-none outline-none focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)]'
      },
      open: {
        true: 'border-[var(--z-accent)] shadow-[var(--z-focus-inset-shadow)]',
        false: ''
      },
      readonly: {
        true: '',
        false: ''
      },
      disabled: {
        true: 'opacity-45 pointer-events-none',
        false: ''
      }
    },
    compoundVariants: [
      {
        surface: 'field',
        readonly: false,
        open: false,
        class:
          'border-[var(--z-field-border)] bg-[var(--z-field-bg)] shadow-[var(--z-field-shadow)]'
      },
      {
        surface: 'field',
        readonly: true,
        open: false,
        class: 'border-[var(--z-divider)] bg-[var(--z-field-readonly)] shadow-none'
      },
      {
        surface: 'field',
        open: true,
        class: 'bg-[var(--z-field-focus)]'
      },
      {
        surface: 'control',
        open: false,
        class:
          'border-[var(--z-control-border)] bg-[var(--z-control)] shadow-[var(--z-control-shadow)]'
      },
      {
        surface: 'control',
        open: true,
        class: 'bg-[var(--z-control-hover)]'
      },
      {
        focusMode: 'within',
        readonly: false,
        disabled: false,
        open: false,
        class: 'hover:bg-[var(--z-field-hover)] hover:border-[var(--z-field-border-hover)]'
      },
      {
        focusMode: 'within',
        readonly: false,
        class:
          'focus-within-ring:bg-[var(--z-field-focus)] focus-within-ring:border-[var(--z-accent)] focus-within-ring:shadow-[var(--z-focus-inset-shadow)]'
      },
      {
        focusMode: 'within',
        readonly: true,
        class:
          'focus-within-ring:bg-[var(--z-field-readonly)] focus-within-ring:border-[var(--z-border-strong)] focus-within-ring:shadow-none'
      },
      {
        focusMode: 'visible',
        open: false,
        class:
          'hover:enabled:not-focus-visible:bg-[var(--z-control-hover)] hover:enabled:not-focus-visible:border-[var(--z-border-strong)]'
      },
      {
        focusMode: 'interactive',
        disabled: false,
        open: false,
        class:
          'cursor-pointer hover:border-[var(--z-border-strong)] hover:bg-[var(--z-control-hover)]'
      },
      {
        focusMode: 'interactive',
        disabled: false,
        open: true,
        class: 'cursor-pointer'
      },
      {
        focusMode: 'interactive',
        disabled: true,
        class: 'cursor-not-allowed pointer-events-auto'
      }
    ],
    defaultVariants: {
      size: 'md',
      surface: 'field',
      focusMode: 'within',
      open: false,
      readonly: false,
      disabled: false
    }
  }
)

export type ZControlSurfaceProps = VariantProps<typeof zControlSurfaceVariants>
export type ZControlSize = 'sm' | 'md' | 'lg'

const BUTTON_NEUTRAL_FOCUS_CLASSES =
  'focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)]'

const BUTTON_SOLID_FOCUS_CLASSES =
  'focus-ring:[outline:1.5px_solid_var(--z-focus-outline)] focus-ring:outline-offset-2'

const BUTTON_OUTLINE_OPEN_CLASSES =
  'data-[state=open]:bg-[var(--z-control)] data-[state=open]:border-[var(--z-accent)] data-[state=open]:shadow-[var(--z-focus-inset-shadow)] hover:enabled:data-[state=open]:bg-[var(--z-control)] hover:enabled:data-[state=open]:border-[var(--z-accent)]'

const BUTTON_OUTLINE_CLASSES = `border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-fg)] shadow-[var(--z-control-shadow)] hover:enabled:bg-[var(--z-control-hover)] hover:enabled:not-focus-visible:border-[var(--z-border-strong)] active:enabled:bg-[var(--z-control-active)] active:enabled:scale-[0.985] ${BUTTON_OUTLINE_OPEN_CLASSES} ${BUTTON_NEUTRAL_FOCUS_CLASSES}`

/**
 * ZButton 多维变体定义；统一 7px 圆角与克制轻高光，soft 采用中性控件底与主题色前景，
 * 描边与下拉触发器展开及键盘聚焦采用均匀 1px 细框，实心按钮键盘聚焦采用清晰外偏细轮廓，
 * active 去冗余底线，统一以中性选中底、清晰边框、加粗与主题色图标表达激活态，图标尺寸与 icon 变体突出主题色前景。
 */
export const zButtonVariants = cva(
  'appearance-none font-[inherit] leading-none inline-flex shrink-0 items-center justify-center rounded-[7px] font-medium whitespace-nowrap cursor-pointer select-none outline-none transition-[background-color,border-color,color,box-shadow,transform,filter] duration-150 ease-out disabled:opacity-45 disabled:cursor-not-allowed motion-reduce:transition-none motion-reduce:active:enabled:scale-100 [&_svg]:block [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: BUTTON_OUTLINE_CLASSES,
        solid: `border border-solid border-transparent bg-[var(--z-accent-solid)] text-[var(--z-accent-solid-fg)] shadow-[var(--z-solid-shadow)] hover:enabled:bg-[var(--z-accent-solid-hover)] hover:enabled:border-transparent hover:enabled:text-[var(--z-accent-solid-fg)] active:enabled:bg-[var(--z-accent-solid-active)] active:enabled:scale-[0.985] ${BUTTON_SOLID_FOCUS_CLASSES}`,
        soft: `border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-accent)] shadow-[var(--z-control-shadow)] hover:enabled:bg-[var(--z-control-hover)] hover:enabled:not-focus-visible:border-[var(--z-border-strong)] hover:enabled:text-[var(--z-accent)] active:enabled:bg-[var(--z-control-active)] active:enabled:not-focus-visible:border-[var(--z-border-strong)] active:enabled:scale-[0.985] ${BUTTON_OUTLINE_OPEN_CLASSES} ${BUTTON_NEUTRAL_FOCUS_CLASSES}`,
        ghost: `border border-solid border-transparent bg-transparent text-[var(--z-fg-secondary)] hover:enabled:bg-[var(--z-hover)] hover:enabled:text-[var(--z-fg)] active:enabled:bg-[var(--z-active)] active:enabled:scale-[0.985] data-[state=open]:bg-[var(--z-selection-bg)] data-[state=open]:text-[var(--z-fg)] hover:enabled:data-[state=open]:bg-[var(--z-selection-bg)] hover:enabled:data-[state=open]:text-[var(--z-fg)] ${BUTTON_NEUTRAL_FOCUS_CLASSES}`,
        link: 'rounded-[4px] border border-solid border-transparent bg-transparent text-[var(--z-accent)] shadow-none hover:enabled:text-[var(--z-accent-hover)] hover:enabled:underline hover:enabled:underline-offset-[3px] active:enabled:opacity-80 focus-ring:border-transparent focus-ring:underline focus-ring:underline-offset-[3px] focus-ring:shadow-[0_0_0_2px_var(--z-accent-ring)]',
        icon: `border border-solid border-transparent bg-transparent text-[var(--z-fg-secondary)] shrink-0 hover:enabled:bg-[var(--z-hover)] hover:enabled:text-[var(--z-fg)] active:enabled:bg-[var(--z-active)] active:enabled:scale-[0.96] data-[state=open]:bg-[var(--z-selection-bg)] data-[state=open]:text-[var(--z-fg)] hover:enabled:data-[state=open]:bg-[var(--z-selection-bg)] hover:enabled:data-[state=open]:text-[var(--z-fg)] ${BUTTON_NEUTRAL_FOCUS_CLASSES}`,
        'danger-icon': `border border-solid border-transparent bg-transparent text-[var(--z-fg-secondary)] shrink-0 hover:enabled:bg-[var(--z-danger-soft)] hover:enabled:text-[var(--z-danger)] active:enabled:bg-[color-mix(in_srgb,var(--z-danger)_22%,transparent)] active:enabled:text-[var(--z-danger)] active:enabled:scale-[0.96] data-[state=open]:bg-[var(--z-danger-soft)] data-[state=open]:text-[var(--z-danger)] hover:enabled:data-[state=open]:bg-[var(--z-danger-soft)] hover:enabled:data-[state=open]:text-[var(--z-danger)] ${BUTTON_NEUTRAL_FOCUS_CLASSES}`,
        'warning-icon': `border border-solid border-transparent bg-transparent text-[var(--z-fg-secondary)] shrink-0 hover:enabled:bg-[var(--z-warning-soft)] hover:enabled:text-[var(--z-warning)] active:enabled:bg-[color-mix(in_srgb,var(--z-warning)_22%,transparent)] active:enabled:text-[var(--z-warning)] active:enabled:scale-[0.96] data-[state=open]:bg-[var(--z-warning-soft)] data-[state=open]:text-[var(--z-warning)] hover:enabled:data-[state=open]:bg-[var(--z-warning-soft)] hover:enabled:data-[state=open]:text-[var(--z-warning)] ${BUTTON_NEUTRAL_FOCUS_CLASSES}`,
        danger: `border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-danger)] shadow-[var(--z-control-shadow)] hover:enabled:bg-[var(--z-danger-soft)] hover:enabled:not-focus-visible:border-[var(--z-danger-border)] hover:enabled:text-[var(--z-danger)] active:enabled:scale-[0.985] ${BUTTON_OUTLINE_OPEN_CLASSES} ${BUTTON_NEUTRAL_FOCUS_CLASSES}`,
        'danger-solid': `border border-solid border-transparent bg-[var(--z-danger-solid)] text-white shadow-[0_1px_2px_rgba(0,0,0,0.18),inset_0_1px_0_rgba(255,255,255,0.22)] dark:shadow-[var(--z-solid-shadow)] hover:enabled:bg-[var(--z-danger-solid-hover)] hover:enabled:border-transparent hover:enabled:text-white active:enabled:bg-[var(--z-danger-solid-active)] active:enabled:scale-[0.985] ${BUTTON_SOLID_FOCUS_CLASSES}`,
        'danger-ghost': `border border-solid border-transparent bg-transparent text-[var(--z-danger)] hover:enabled:bg-[var(--z-danger-soft)] hover:enabled:text-[var(--z-danger)] active:enabled:bg-[color-mix(in_srgb,var(--z-danger)_22%,transparent)] active:enabled:scale-[0.985] data-[state=open]:bg-[var(--z-danger-soft)] data-[state=open]:text-[var(--z-danger)] hover:enabled:data-[state=open]:bg-[var(--z-danger-soft)] hover:enabled:data-[state=open]:text-[var(--z-danger)] ${BUTTON_NEUTRAL_FOCUS_CLASSES}`,
        warning: `border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] text-[var(--z-warning)] shadow-[var(--z-control-shadow)] hover:enabled:bg-[var(--z-warning-soft)] hover:enabled:not-focus-visible:border-[var(--z-warning-border)] hover:enabled:text-[var(--z-warning)] active:enabled:scale-[0.985] ${BUTTON_OUTLINE_OPEN_CLASSES} ${BUTTON_NEUTRAL_FOCUS_CLASSES}`,
        'warning-solid': `border border-solid border-transparent bg-[var(--z-warning-solid)] text-white shadow-[0_1px_2px_rgba(0,0,0,0.18),inset_0_1px_0_rgba(255,255,255,0.22)] dark:shadow-[var(--z-solid-shadow)] hover:enabled:bg-[var(--z-warning-solid-hover)] hover:enabled:border-transparent hover:enabled:text-white active:enabled:bg-[var(--z-warning-solid-active)] active:enabled:scale-[0.985] ${BUTTON_SOLID_FOCUS_CLASSES}`
      },
      size: {
        xs: 'h-[24px] px-2 text-[11.5px] gap-1',
        sm: 'h-[28px] px-2.5 text-[12px] gap-1.5',
        md: 'h-[32px] px-3.5 text-[13px] gap-1.5',
        lg: 'h-[36px] px-4 text-[13.5px] gap-2',
        icon: 'size-8 p-0',
        'icon-sm': 'size-7 p-0',
        'icon-xs': 'size-5 p-0'
      },
      active: {
        true: '',
        false: ''
      }
    },
    compoundVariants: [
      {
        variant: ['icon', 'danger-icon', 'warning-icon'],
        size: undefined,
        class: 'size-7 p-0'
      },
      {
        variant: 'link',
        size: undefined,
        class: 'h-auto px-0 py-0 text-[12.5px] gap-1'
      },
      {
        variant: 'link',
        class: 'h-auto px-0 py-0'
      },
      {
        variant: [
          'default',
          'solid',
          'soft',
          'ghost',
          'danger',
          'danger-solid',
          'danger-ghost',
          'warning',
          'warning-solid'
        ],
        size: undefined,
        class: 'h-[32px] px-3.5 text-[13px] gap-1.5'
      },
      {
        variant: ['default', 'soft', 'ghost'],
        active: true,
        class:
          'border-[var(--z-selection-border)] bg-[var(--z-selection-bg)] font-semibold shadow-[var(--z-selection-shadow)] [&_svg]:text-[var(--z-accent)] hover:enabled:not-focus-visible:border-[var(--z-border-strong)] hover:enabled:bg-[color-mix(in_srgb,var(--z-selection-bg)_86%,var(--z-fg)_6%)] active:enabled:not-focus-visible:border-[var(--z-border-strong)] active:enabled:bg-[var(--z-active)]'
      },
      {
        variant: ['default', 'soft', 'ghost'],
        size: undefined,
        active: true,
        class: 'text-[var(--z-fg)] hover:enabled:text-[var(--z-fg)]'
      },
      {
        variant: ['default', 'soft', 'ghost'],
        size: ['xs', 'sm', 'md', 'lg'],
        active: true,
        class: 'text-[var(--z-fg)] hover:enabled:text-[var(--z-fg)]'
      },
      {
        variant: ['default', 'soft', 'ghost'],
        size: ['icon', 'icon-sm', 'icon-xs'],
        active: true,
        class: 'text-[var(--z-accent)] hover:enabled:text-[var(--z-accent)]'
      },
      {
        variant: 'icon',
        active: true,
        class:
          'border-[var(--z-selection-border)] bg-[var(--z-selection-bg)] text-[var(--z-accent)] shadow-[var(--z-selection-shadow)] hover:enabled:not-focus-visible:border-[var(--z-border-strong)] hover:enabled:bg-[color-mix(in_srgb,var(--z-selection-bg)_86%,var(--z-fg)_6%)] hover:enabled:text-[var(--z-accent)] active:enabled:not-focus-visible:border-[var(--z-border-strong)] active:enabled:bg-[var(--z-active)]'
      },
      {
        variant: ['danger', 'danger-ghost', 'danger-icon'],
        active: true,
        class:
          'border-[var(--z-danger-border)] bg-[var(--z-danger-soft)] font-semibold text-[var(--z-danger)] shadow-none hover:enabled:not-focus-visible:border-[var(--z-danger)] hover:enabled:bg-[color-mix(in_srgb,var(--z-danger)_20%,transparent)] hover:enabled:text-[var(--z-danger)] active:enabled:bg-[color-mix(in_srgb,var(--z-danger)_26%,transparent)]'
      },
      {
        variant: 'danger-solid',
        active: true,
        class:
          'border-transparent bg-[var(--z-danger-solid-active)] font-semibold text-white hover:enabled:bg-[var(--z-danger-solid-hover)] hover:enabled:border-transparent hover:enabled:text-white'
      },
      {
        variant: ['warning', 'warning-icon'],
        active: true,
        class:
          'border-[var(--z-warning-border)] bg-[var(--z-warning-soft)] font-semibold text-[var(--z-warning)] shadow-none hover:enabled:not-focus-visible:border-[var(--z-warning)] hover:enabled:bg-[color-mix(in_srgb,var(--z-warning)_20%,transparent)] hover:enabled:text-[var(--z-warning)] active:enabled:bg-[color-mix(in_srgb,var(--z-warning)_26%,transparent)]'
      },
      {
        variant: 'warning-solid',
        active: true,
        class:
          'border-transparent bg-[var(--z-warning-solid-active)] font-semibold text-white hover:enabled:bg-[var(--z-warning-solid-hover)] hover:enabled:border-transparent hover:enabled:text-white'
      },
      {
        variant: 'solid',
        active: true,
        class:
          'border-transparent bg-[var(--z-accent-solid-active)] font-semibold text-[var(--z-accent-solid-fg)] shadow-[var(--z-solid-shadow)] hover:enabled:bg-[var(--z-accent-solid-hover)] hover:enabled:border-transparent hover:enabled:text-[var(--z-accent-solid-fg)]'
      },
      {
        variant: 'link',
        active: true,
        class: 'font-semibold text-[var(--z-accent-hover)] underline underline-offset-[3px]'
      }
    ],
    defaultVariants: {
      variant: 'default',
      active: false
    }
  }
)

export type ZButtonVariant = NonNullable<VariantProps<typeof zButtonVariants>['variant']>
export type ZButtonSize = NonNullable<VariantProps<typeof zButtonVariants>['size']>

/**
 * ZNavItem 侧栏导航项变体定义，统一主设置菜单与二级来源侧栏的无框中性选中底、3×14px 主题色竖条、清晰键盘焦点与无抖动按压反馈。
 */
export const zNavItemVariants = cva(
  'group relative appearance-none font-[inherit] inline-flex h-[31px] w-full shrink-0 items-center justify-start gap-[10px] rounded-[7px] border border-solid border-transparent bg-transparent px-[10px] py-0 text-left text-[13px] leading-none text-[var(--z-fg)] cursor-pointer select-none outline-none transition-[background-color,border-color,box-shadow,color] duration-150 ease-out focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)] disabled:opacity-45 disabled:cursor-not-allowed motion-reduce:transition-none [&_svg]:block [&_svg]:shrink-0',
  {
    variants: {
      active: {
        true: "active bg-[var(--z-selection-bg)] font-medium hover:enabled:bg-[color-mix(in_srgb,var(--z-selection-bg)_88%,var(--z-fg)_4%)] active:enabled:bg-[var(--z-selection-bg)] before:pointer-events-none before:absolute before:top-1/2 before:left-[3px] before:h-[14px] before:w-[3px] before:-translate-y-1/2 before:rounded-full before:bg-[var(--z-accent)] before:content-['']",
        false: 'font-normal hover:enabled:bg-[var(--z-hover)] active:enabled:bg-[var(--z-active)]'
      }
    },
    defaultVariants: {
      active: false
    }
  }
)

/**
 * ZAlert 容器变体定义；五种色调均无侧边色条与顶部反光，以均匀细边框、克制语义底与语义图标区分。
 */
export const zAlertVariants = cva(
  'flex items-start border border-solid transition-[background-color,border-color,color,box-shadow] duration-150 motion-reduce:transition-none',
  {
    variants: {
      tone: {
        info: 'border-[var(--z-alert-info-border)] bg-[var(--z-alert-info-bg)] text-[var(--z-fg)]',
        accent: 'border-[var(--z-card-border)] bg-[var(--z-alert-accent-bg)] text-[var(--z-fg)]',
        warning:
          'border-[var(--z-alert-warning-border)] bg-[var(--z-alert-warning-bg)] text-[var(--z-fg)]',
        danger:
          'border-[var(--z-alert-danger-border)] bg-[var(--z-alert-danger-bg)] text-[var(--z-danger)]',
        success:
          'border-[var(--z-alert-success-border)] bg-[var(--z-alert-success-bg)] text-[var(--z-fg)]'
      },
      compact: {
        true: 'gap-2 rounded-[8px] px-3 py-2.5 text-[12px] leading-[1.5]',
        false: 'gap-3 rounded-[10px] px-4 py-3 text-[12.5px] leading-[1.55]'
      }
    },
    defaultVariants: {
      tone: 'info',
      compact: false
    }
  }
)

/**
 * ZAlert 左侧语义图标色彩变体定义。
 */
export const zAlertIconVariants = cva('mt-[2px] inline-flex shrink-0 items-center justify-center', {
  variants: {
    tone: {
      info: 'text-[var(--z-info)]',
      accent: 'text-[var(--z-accent)]',
      warning: 'text-[var(--z-warning)]',
      danger: 'text-[var(--z-danger)]',
      success: 'text-[var(--z-success)]'
    }
  },
  defaultVariants: {
    tone: 'info'
  }
})

/**
 * ZAlert 标题色彩与字号变体定义。
 */
export const zAlertTitleVariants = cva('font-semibold leading-snug', {
  variants: {
    tone: {
      info: 'text-[var(--z-info)]',
      accent: 'text-[var(--z-accent)]',
      warning: 'text-[var(--z-warning)]',
      danger: 'text-[var(--z-danger)]',
      success: 'text-[var(--z-success)]'
    },
    compact: {
      true: 'text-[12.5px]',
      false: 'text-[13.5px]'
    }
  },
  defaultVariants: {
    tone: 'info',
    compact: false
  }
})

export type ZAlertTone = NonNullable<VariantProps<typeof zAlertVariants>['tone']>

/**
 * ZBadge 语义标签变体定义（色调 × 尺寸规格 × 轮廓形态）；全色调统一无框平底，accent 采用轻量主题色平底配主题前景。
 */
export const zBadgeVariants = cva(
  'inline-flex items-center justify-center gap-1 border border-solid border-transparent font-medium select-none whitespace-nowrap',
  {
    variants: {
      tone: {
        neutral: 'bg-[color-mix(in_srgb,var(--z-fg)_6%,transparent)] text-[var(--z-fg-secondary)]',
        accent:
          'bg-[color-mix(in_srgb,var(--z-accent)_11%,transparent)] dark:bg-[color-mix(in_srgb,var(--z-accent)_14%,transparent)] text-[var(--z-accent)]',
        info: 'bg-[var(--z-info-soft)] text-[var(--z-info)]',
        success: 'bg-[var(--z-success-soft)] text-[var(--z-success)]',
        warning: 'bg-[var(--z-warning-soft)] text-[var(--z-warning)]',
        danger: 'bg-[var(--z-danger-soft)] text-[var(--z-danger)]',
        purple: 'bg-[var(--z-purple-soft)] text-[var(--z-purple)]'
      },
      size: {
        xs: 'h-[18px] min-w-[20px] px-1.5 text-[11px] leading-none tabular-nums',
        sm: 'h-[20px] px-2 text-[11px] leading-none',
        md: 'h-[24px] px-2.5 text-[12px] leading-none'
      },
      shape: {
        pill: 'rounded-full',
        tag: 'rounded-[4px]'
      }
    },
    defaultVariants: {
      tone: 'neutral',
      size: 'sm',
      shape: 'pill'
    }
  }
)

export type ZBadgeTone = NonNullable<VariantProps<typeof zBadgeVariants>['tone']>
export type ZBadgeSize = NonNullable<VariantProps<typeof zBadgeVariants>['size']>
export type ZBadgeShape = NonNullable<VariantProps<typeof zBadgeVariants>['shape']>

/**
 * ZIconBox 图标容器变体定义（尺寸 × 色调 × 贴边裁切）；默认装饰态去盒底与边框，仅保留尺寸与语义前景，flush 模式保留轻描边裁切贴边图片。
 */
export const zIconBoxVariants = cva(
  'inline-flex shrink-0 items-center justify-center select-none',
  {
    variants: {
      size: {
        xs: 'size-7 rounded-[6px]',
        sm: 'size-8 rounded-[8px]',
        md: 'size-9 rounded-[8px]',
        lg: 'size-10 rounded-[9px]'
      },
      tone: {
        default: 'text-[var(--z-fg-secondary)]',
        subtle: 'text-[var(--z-fg-muted)]',
        accent: 'text-[var(--z-accent)]',
        info: 'text-[var(--z-info)]',
        success: 'text-[var(--z-success)]',
        warning: 'text-[var(--z-warning)]',
        danger: 'text-[var(--z-danger)]'
      },
      flush: {
        true: 'overflow-hidden border border-solid border-[var(--z-card-border)] bg-[var(--z-control)]',
        false: ''
      }
    },
    defaultVariants: {
      size: 'md',
      tone: 'default',
      flush: false
    }
  }
)

export type ZIconBoxSize = NonNullable<VariantProps<typeof zIconBoxVariants>['size']>
export type ZIconBoxTone = NonNullable<VariantProps<typeof zIconBoxVariants>['tone']>

/**
 * ZCard 玻璃卡片变体定义（内边距 × 悬浮反馈 × 可点击卡片交互语法）；
 * 静态卡片保持弱底去顶光与细边界，并为内部嵌套分组/手风琴提供降噪作用域；可点击卡片在悬停时轻盈抬升并在键盘聚焦时保持独立外偏轮廓与主题描边。
 */
export const zCardVariants = cva(
  'z-card rounded-[10px] bg-[var(--z-surface)] border border-solid transition-[background-color,border-color,box-shadow] duration-150 ease-out select-none motion-reduce:transition-none',
  {
    variants: {
      padding: {
        none: 'p-0',
        sm: 'p-2.5',
        md: 'p-3.5',
        lg: 'p-4'
      },
      hoverable: {
        true: '',
        false: ''
      },
      clickable: {
        true: 'cursor-pointer border-[var(--z-control-border)] outline-none hover:bg-[var(--z-surface-hover)] hover:border-[var(--z-border-strong)] hover:shadow-[var(--z-card-clickable-hover-shadow)] active:bg-[var(--z-surface-hover)] focus-ring:border-[var(--z-accent)] focus-ring:[outline:1.5px_solid_var(--z-focus-outline)] focus-ring:outline-offset-2',
        false: 'border-[var(--z-card-border)] shadow-[var(--z-card-shadow)]'
      }
    },
    compoundVariants: [
      {
        hoverable: true,
        clickable: false,
        class: 'hover:bg-[var(--z-surface-hover)] hover:border-[var(--z-control-border)]'
      }
    ],
    defaultVariants: {
      padding: 'md',
      hoverable: false,
      clickable: false
    }
  }
)

export type ZCardPadding = NonNullable<VariantProps<typeof zCardVariants>['padding']>

/**
 * ZToggleGroup 单项按钮变体定义；采用 7px 圆角，选中项沿用实心主题色与低投影微高光，键盘聚焦使用清晰外偏细轮廓。
 */
export const zToggleGroupItemVariants = cva(
  'appearance-none font-[inherit] leading-none inline-flex shrink-0 items-center justify-center rounded-[7px] border border-solid border-[var(--z-control-border)] bg-[var(--z-control)] font-medium text-[var(--z-fg-secondary)] shadow-[var(--z-control-shadow)] cursor-pointer select-none outline-none transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out hover:enabled:bg-[var(--z-control-hover)] hover:enabled:border-[var(--z-border-strong)] hover:enabled:text-[var(--z-fg)] active:enabled:scale-[0.985] data-[state=on]:border-transparent data-[state=on]:bg-[var(--z-accent-solid)] data-[state=on]:font-semibold data-[state=on]:text-[var(--z-accent-solid-fg)] data-[state=on]:shadow-[var(--z-solid-shadow)] hover:enabled:data-[state=on]:border-transparent hover:enabled:data-[state=on]:bg-[var(--z-accent-solid-hover)] hover:enabled:data-[state=on]:text-[var(--z-accent-solid-fg)] focus-ring:[outline:1.5px_solid_var(--z-focus-outline)] focus-ring:outline-offset-2 disabled:opacity-45 disabled:cursor-not-allowed motion-reduce:transition-none',
  {
    variants: {
      size: {
        sm: 'h-[28px] min-w-[36px] px-2 text-[12.5px]',
        md: 'h-[32px] min-w-[40px] px-3 text-[13px]'
      }
    },
    defaultVariants: {
      size: 'md'
    }
  }
)

export type ZToggleGroupSize = NonNullable<VariantProps<typeof zToggleGroupItemVariants>['size']>

/**
 * ZRadioGroup 单选项交互表面变体定义（覆盖 default / card / cards / pills / swatches）；
 * default 保持实心单选圆点与外偏焦点轮廓，card、cards 与 pills 未选态去叠底以细分割线收口，
 * 选中态收敛为无底线的中性选中面与清晰边框，并确保在浅色实底与弹窗内仍具明确对比，swatches 保持原语义。
 */
export const zRadioGroupItemVariants = cva('cursor-pointer select-none outline-none', {
  variants: {
    variant: {
      default:
        'mt-[2px] appearance-none p-0 inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-solid border-[var(--z-check-border)] bg-[var(--z-control)] shadow-[var(--z-field-shadow)] transition-[background-color,border-color,box-shadow] duration-150 ease-out motion-reduce:transition-none hover:enabled:bg-[var(--z-control-hover)] hover:enabled:border-[var(--z-check-border-hover)] data-[state=checked]:border-[var(--z-accent-solid)] data-[state=checked]:bg-[var(--z-accent-solid)] data-[state=checked]:shadow-none focus-ring:[outline:1.5px_solid_var(--z-focus-outline)] focus-ring:outline-offset-2 disabled:cursor-not-allowed',
      card: 'group appearance-none font-[inherit] text-left w-full grid grid-cols-[auto_1fr_auto] items-center gap-2.5 rounded-[8px] border border-solid px-3 py-2.5 transition-[background-color,border-color,color,box-shadow] duration-150 ease-out motion-reduce:transition-none border-[var(--z-divider)] bg-transparent shadow-none hover:enabled:bg-[var(--z-hover)] hover:enabled:not-focus-visible:border-[var(--z-control-border)] data-[state=checked]:border-[var(--z-selection-border)] data-[state=checked]:bg-[var(--z-selection-bg)] data-[state=checked]:shadow-none hover:enabled:data-[state=checked]:not-focus-visible:border-[var(--z-selection-border)] hover:enabled:data-[state=checked]:bg-[color-mix(in_srgb,var(--z-selection-bg)_88%,var(--z-fg)_4%)] focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)] disabled:opacity-45 disabled:cursor-not-allowed',
      cards:
        'group appearance-none font-[inherit] flex items-start gap-2.5 rounded-[10px] border border-solid border-[var(--z-divider)] bg-transparent p-3.5 text-left shadow-none transition-[border-color,background-color,box-shadow] duration-150 ease-out motion-reduce:transition-none hover:enabled:bg-[var(--z-hover)] hover:enabled:not-focus-visible:border-[var(--z-control-border)] data-[state=checked]:border-[var(--z-selection-border)] data-[state=checked]:bg-[var(--z-selection-bg)] data-[state=checked]:shadow-none hover:enabled:data-[state=checked]:not-focus-visible:border-[var(--z-selection-border)] hover:enabled:data-[state=checked]:bg-[color-mix(in_srgb,var(--z-selection-bg)_88%,var(--z-fg)_4%)] focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)] disabled:opacity-65 disabled:cursor-not-allowed',
      pills:
        'group appearance-none font-[inherit] inline-flex min-w-0 flex-col items-center justify-center rounded-[7px] border border-solid border-[var(--z-divider)] bg-transparent px-2 py-2 text-center text-[13px] font-medium text-[var(--z-fg-secondary)] shadow-none transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out motion-reduce:transition-none motion-reduce:active:enabled:scale-100 hover:enabled:bg-[var(--z-hover)] hover:enabled:not-focus-visible:border-[var(--z-control-border)] hover:enabled:text-[var(--z-fg)] active:enabled:scale-[0.985] data-[state=checked]:border-[var(--z-selection-border)] data-[state=checked]:bg-[var(--z-selection-bg)] data-[state=checked]:font-semibold data-[state=checked]:text-[var(--z-fg)] data-[state=checked]:shadow-none hover:enabled:data-[state=checked]:not-focus-visible:border-[var(--z-selection-border)] hover:enabled:data-[state=checked]:bg-[color-mix(in_srgb,var(--z-selection-bg)_88%,var(--z-fg)_4%)] hover:enabled:data-[state=checked]:text-[var(--z-fg)] focus-ring:border-[var(--z-accent)] focus-ring:shadow-[var(--z-focus-inset-shadow)] disabled:opacity-45 disabled:cursor-not-allowed',
      swatches:
        'relative inline-flex size-[22px] shrink-0 items-center justify-center rounded-full border-0 p-0 outline-2 outline-offset-2 outline-transparent transition-[transform,outline-color,box-shadow] duration-150 ease-out hover:enabled:scale-[1.08] data-[state=checked]:scale-[1.04] data-[state=checked]:outline-[var(--z-accent)] focus-ring:outline-[var(--z-accent)] disabled:opacity-45 disabled:cursor-not-allowed motion-reduce:transition-none'
    }
  },
  defaultVariants: {
    variant: 'default'
  }
})

export type ZRadioVariant = NonNullable<VariantProps<typeof zRadioGroupItemVariants>['variant']>

/**
 * ZSkeleton 骨架占位块圆角变体定义。
 */
export const zSkeletonVariants = cva('z-skeleton block', {
  variants: {
    rounded: {
      sm: 'rounded-[4px]',
      md: 'rounded-[8px]',
      lg: 'rounded-[12px]',
      full: 'rounded-full'
    }
  },
  defaultVariants: {
    rounded: 'sm'
  }
})

export type ZSkeletonRounded = NonNullable<VariantProps<typeof zSkeletonVariants>['rounded']>

/**
 * ZSpinner 加载图标尺寸变体定义。
 */
export const zSpinnerVariants = cva(
  'shrink-0 animate-spin text-[var(--z-accent)] motion-reduce:animate-none',
  {
    variants: {
      size: {
        xs: 'size-3.5',
        sm: 'size-4',
        md: 'size-5',
        lg: 'size-6'
      }
    },
    defaultVariants: {
      size: 'md'
    }
  }
)

export type ZSpinnerSize = NonNullable<VariantProps<typeof zSpinnerVariants>['size']>

/**
 * ZToaster 单条通知根容器变体定义（按语义类型附加对应类名以兼容既有样式与选择器）。
 */
export const zToasterVariants = cva(
  'toast pointer-events-auto relative inline-flex w-fit max-w-[min(420px,calc(100vw-32px))] items-center gap-2 rounded-[10px] border border-solid border-[var(--z-dialog-border)] bg-[var(--z-popover)] py-[9px] pr-2.5 pl-3.5 font-sans text-[13px] font-medium leading-[1.4] text-[var(--z-fg)] shadow-[var(--z-shadow-popover)] select-none outline-none will-change-[opacity,transform] data-[state=open]:animate-[z-toast-in_160ms_cubic-bezier(0.22,1,0.36,1)_forwards] data-[state=closed]:animate-[z-toast-out_140ms_ease-in_forwards] data-[swipe=move]:translate-y-[var(--reka-toast-swipe-move-y)] data-[swipe=cancel]:translate-y-0 data-[swipe=cancel]:transition-transform data-[swipe=cancel]:duration-200 data-[swipe=end]:animate-[z-toast-swipe-out_120ms_ease-out_forwards] motion-reduce:animate-none motion-reduce:transition-none',
  {
    variants: {
      type: {
        success: 'toast-success',
        error: 'toast-error',
        warning: 'toast-warning',
        info: 'toast-info'
      }
    },
    defaultVariants: {
      type: 'info'
    }
  }
)

/**
 * ZToaster 通知语义图标基座变体定义。
 */
export const zToasterIconVariants = cva(
  'toast-icon inline-flex size-5 shrink-0 items-center justify-center rounded-full',
  {
    variants: {
      type: {
        success: 'toast-icon-success bg-[var(--z-success-soft)] text-[var(--z-success)]',
        error: 'toast-icon-error bg-[var(--z-danger-soft)] text-[var(--z-danger)]',
        warning: 'toast-icon-warning bg-[var(--z-warning-soft)] text-[var(--z-warning)]',
        info: 'toast-icon-info bg-[var(--z-info-soft)] text-[var(--z-info)]'
      }
    },
    defaultVariants: {
      type: 'info'
    }
  }
)

export type ZToastType = NonNullable<VariantProps<typeof zToasterVariants>['type']>
