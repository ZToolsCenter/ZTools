<script lang="ts">
import {
  Transition,
  defineComponent,
  h,
  vShow,
  withDirectives,
  type HTMLAttributes,
  type PropType,
  type SlotsType,
  type VNode
} from 'vue'
import { cn } from '../utils/cn'

export type ZNavigationStackDepth = 0 | 1 | 2

/**
 * 共享 2/3 级子页面水平推拉导航容器原语（配套 tokens.css 中的 z-nav-prev / z-nav-next）。
 * 通过渲染函数直接将插槽原始 VNode 透传给 Vue Transition，避免模板 `<slot />` 产生的 Fragment 包裹吞掉子页面离场过渡。
 */
export default defineComponent({
  name: 'ZNavigationStack',
  inheritAttrs: false,
  props: {
    /** 当前激活的层级深度：0 为主视图、1 为二级页面、2 为三级页面。 */
    depth: {
      type: Number as PropType<ZNavigationStackDepth>,
      default: 0
    },
    /** 是否存在挂载中的二级中间层（供 3 级导航栈使用；2 级页面无需传入，直接使用 #detail）。 */
    hasLevel1: {
      type: Boolean,
      default: false
    },
    /** 是否省略外层容器 div 直接返回子节点列表（用于宿主根容器需直接承载 > .detail-panel 的场景）。 */
    bare: {
      type: Boolean,
      default: false
    },
    /** 根容器附加类名。 */
    class: {
      type: [String, Object, Array] as PropType<HTMLAttributes['class']>,
      default: undefined
    },
    /** 主视图（Level 0）包裹层附加类名。 */
    rootClass: {
      type: [String, Object, Array] as PropType<HTMLAttributes['class']>,
      default: undefined
    },
    /** 二级中间层（Level 1）容器附加类名。 */
    level1Class: {
      type: [String, Object, Array] as PropType<HTMLAttributes['class']>,
      default: undefined
    }
  },
  emits: ['level1BeforeEnter', 'level1AfterEnter', 'detailBeforeEnter', 'detailAfterEnter'],
  slots: Object as SlotsType<{
    default?: () => VNode[]
    level1?: (props: { visible: boolean }) => VNode[]
    detail?: () => VNode[]
    extra?: () => VNode[]
  }>,
  /**
   * 构造 2/3 级推拉导航栈渲染函数，统一管理主视图保活、inert 焦点隔离与无 Fragment 干扰的进退场过渡。
   *
   * @param props 组件属性，包含当前深度、三级中间层状态与容器类名。
   * @param context 组件上下文，提供透传属性、事件派发与命名插槽。
   * @returns 渲染导航栈根容器或其子节点列表的渲染函数。
   */
  setup(props, { attrs, emit, slots }) {
    return () => {
      const children: VNode[] = []

      // Level 0：主视图通过 vShow 保活滚动位置，离场时附加 inert 阻断隐藏态键盘焦点。
      children.push(
        h(
          Transition,
          { name: 'z-nav-prev' },
          {
            default: () =>
              withDirectives(
                h(
                  'div',
                  {
                    inert: props.depth !== 0,
                    class: cn('absolute inset-0', props.rootClass)
                  },
                  slots.default?.()
                ),
                [[vShow, props.depth === 0]]
              )
          }
        )
      )

      // Level 1：可选二级中间层（3 级栈专用）；外层承载 0↔1 推拉，内层承载 1↔2 推拉并保活滚动位置。
      if (slots.level1) {
        children.push(
          h(
            Transition,
            {
              name: 'z-nav-next',
              onBeforeEnter: () => emit('level1BeforeEnter'),
              onAfterEnter: () => emit('level1AfterEnter')
            },
            {
              default: () =>
                props.hasLevel1
                  ? h(
                      'div',
                      {
                        inert: props.depth > 1,
                        class: cn('absolute inset-0 z-10', props.level1Class)
                      },
                      [
                        h(
                          Transition,
                          { name: 'z-nav-prev' },
                          {
                            default: () => slots.level1?.({ visible: props.depth === 1 })
                          }
                        )
                      ]
                    )
                  : null
            }
          )
        )
      }

      // Detail / Level 2：直接透传原始插槽 VNode 给 Transition，确保进退场动画直接作用于 .detail-panel。
      if (slots.detail) {
        children.push(
          h(
            Transition,
            {
              name: 'z-nav-next',
              onBeforeEnter: () => emit('detailBeforeEnter'),
              onAfterEnter: () => emit('detailAfterEnter')
            },
            {
              default: () => slots.detail?.()
            }
          )
        )
      }

      // Extra：弹窗、Teleport 挂载宿等不参与水平推拉的辅助浮层。
      if (slots.extra) {
        children.push(...slots.extra())
      }

      // bare 模式交由调用方根容器承载定位与裁切，保留直系子选择器与组件实例引用。
      if (props.bare) {
        return children
      }

      return h(
        'div',
        {
          ...attrs,
          class: cn('relative h-full overflow-hidden bg-[var(--z-canvas)]', props.class)
        },
        children
      )
    }
  }
})
</script>
