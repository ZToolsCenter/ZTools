export {
  getZToolsBridgeCandidates,
  resolveZToolsBridge,
  resolveZToolsBridgeMethod
} from './utils/bridge'
export { cn } from './utils/cn'
export { renderSafeMarkdown } from './utils/markdown'
export {
  PRIMARY_COLOR_PALETTE,
  PRIMARY_SOLID_PALETTE,
  SHARED_FONT_MONO,
  SHARED_FONT_SANS,
  SHARED_SURFACE_TOKENS,
  adjustColorForTheme,
  applyAcrylicOverlay,
  applyCustomColor,
  applyPrimaryColor,
  applyWindowMaterial,
  clearCustomColorOverride,
  detectAndApplyOS,
  isDarkColorScheme,
  normalizePrimaryColor,
  normalizeTheme,
  resolveContrastForeground,
  resolvePrimaryColorHex,
  resolvePrimarySolidColorHex,
  resolvePrimarySolidForeground,
  resolveSharedSurfaceTokens,
  type DesktopOS,
  type PrimaryColorName,
  type SharedSurfaceTokens,
  type ThemeMode,
  type WindowMaterialType
} from './utils/theme'

export {
  validateNumberInputValue,
  type ZNumberInputInvalidReason,
  type ZNumberInputValidationConstraints,
  type ZNumberInputValidationResult
} from './utils/numberInput'

export {
  copyTextToClipboard,
  useClipboardCopy,
  type UseClipboardCopyOptions,
  type UseClipboardCopyReturn
} from './composables/useClipboardCopy'
export { useColorScheme } from './composables/useColorScheme'
export {
  computeChildPopoverPosition,
  provideDialogWindowContext,
  useDialogWindowContext,
  type ChildPopoverAnchorOptions,
  type ChildPopoverPositionResult,
  type DialogWindowContext
} from './composables/useDialogWindowContext'
export {
  parseSettingDialogWidth,
  resolveSettingDialogBridge,
  useSettingDialogWindow,
  type SettingDialogBridge,
  type SettingDialogMeasureTargets,
  type UseSettingDialogWindowOptions,
  type UseSettingDialogWindowReturn
} from './composables/useSettingDialogWindow'
export { useWindowBootstrap, type WindowBootstrapOptions } from './composables/useWindowBootstrap'
export { vImgFade } from './directives/imgFade'

export {
  zAlertIconVariants,
  zAlertTitleVariants,
  zAlertVariants,
  zBadgeVariants,
  zButtonVariants,
  zCardVariants,
  zControlSurfaceVariants,
  zIconBoxVariants,
  zNavItemVariants,
  zRadioGroupItemVariants,
  zSkeletonVariants,
  zSpinnerVariants,
  zToasterIconVariants,
  zToasterVariants,
  zToggleGroupItemVariants,
  type ZCardPadding,
  type ZControlSize,
  type ZControlSurfaceProps
} from './styles/variants'

export { default as ZAccordion, type ZAccordionItem } from './components/ZAccordion.vue'
export { default as ZAdaptiveIcon } from './components/ZAdaptiveIcon.vue'
export { default as ZAlert, type ZAlertTone } from './components/ZAlert.vue'
export { default as ZAppIcon, type ZAppIconSize } from './components/ZAppIcon.vue'
export { default as ZBackButton, type ZBackButtonSize } from './components/ZBackButton.vue'
export {
  default as ZBadge,
  type ZBadgeShape,
  type ZBadgeSize,
  type ZBadgeTone
} from './components/ZBadge.vue'
export { default as ZButton, type ZButtonSize, type ZButtonVariant } from './components/ZButton.vue'
export { default as ZCard } from './components/ZCard.vue'
export { default as ZCheckbox } from './components/ZCheckbox.vue'
export { default as ZCollapsible } from './components/ZCollapsible.vue'
export { default as ZColorPicker, type ZColorPickerSize } from './components/ZColorPicker.vue'
export { default as ZConfirmDialog, type ZConfirmTone } from './components/ZConfirmDialog.vue'
export { default as ZDateTimePicker } from './components/ZDateTimePicker.vue'
export { default as ZDialog } from './components/ZDialog.vue'
export { default as ZDropdown, type ZDropdownItem } from './components/ZDropdown.vue'
export { default as ZEmpty } from './components/ZEmpty.vue'
export { default as ZIcon, type ZBrandIconName } from './components/ZIcon.vue'
export {
  default as ZIconBox,
  type ZIconBoxSize,
  type ZIconBoxTone
} from './components/ZIconBox.vue'
export { default as ZInput, type ZInputSize } from './components/ZInput.vue'
export { default as ZJsonViewer } from './components/ZJsonViewer.vue'
export { default as ZKbd } from './components/ZKbd.vue'
export {
  default as ZMultiSelect,
  type ZMultiSelectOption,
  type ZMultiSelectSize,
  type ZMultiSelectValue
} from './components/ZMultiSelect.vue'
export { default as ZNavItem } from './components/ZNavItem.vue'
export {
  default as ZNavigationStack,
  type ZNavigationStackDepth
} from './components/ZNavigationStack.vue'
export { default as ZNumberInput, type ZNumberInputSize } from './components/ZNumberInput.vue'
export { default as ZPageShell, type ZPageMaxWidth } from './components/ZPageShell.vue'
export { default as ZProgress } from './components/ZProgress.vue'
export { default as ZProgressCircleButton } from './components/ZProgressCircleButton.vue'
export {
  default as ZRadioGroup,
  type ZRadioOption,
  type ZRadioValue,
  type ZRadioVariant
} from './components/ZRadioGroup.vue'
export {
  default as ZSelect,
  type ZSelectOption,
  type ZSelectSize,
  type ZSelectValue
} from './components/ZSelect.vue'
export { default as ZSeparator, type ZSeparatorOrientation } from './components/ZSeparator.vue'
export { default as ZSettingGroup } from './components/ZSettingGroup.vue'
export { default as ZSettingRow } from './components/ZSettingRow.vue'
export { default as ZSkeleton, type ZSkeletonRounded } from './components/ZSkeleton.vue'
export { default as ZSlider } from './components/ZSlider.vue'
export { default as ZSpinner, type ZSpinnerSize } from './components/ZSpinner.vue'
export { default as ZSwitch, type ZSwitchSize } from './components/ZSwitch.vue'
export { default as ZTabs, type ZTabBadgeTone, type ZTabItem } from './components/ZTabs.vue'
export { default as ZTextarea } from './components/ZTextarea.vue'
export { default as ZTimePicker } from './components/ZTimePicker.vue'
export { default as ZToaster, type ZToastItem, type ZToastType } from './components/ZToaster.vue'
export {
  default as ZToggleGroup,
  type ZToggleGroupOption,
  type ZToggleGroupSize,
  type ZToggleGroupValue
} from './components/ZToggleGroup.vue'
export { default as ZTooltip } from './components/ZTooltip.vue'
export { default as ZTooltipProvider } from './components/ZTooltipProvider.vue'
