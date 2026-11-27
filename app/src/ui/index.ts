/* Catstep MD 4.6 headless component library — barrel re-export.
 *
 * Every primitive is styled exclusively via the design tokens in
 * styles/tokens.css. Import from here, e.g.
 *   import { DsButton, DsModal, DsSegmented } from '@/ui';
 *
 * Switch & tab standard: prefer <DsSegmented>, <DsTabs>, or the global
 * `v-jelly-glider` directive so all switch buttons inherit Scheme 1 jelly
 * sliding motion automatically.
 */
export { default as DsButton } from './DsButton.vue';
export { default as DsInput } from './DsInput.vue';
export { default as DsTextarea } from './DsTextarea.vue';
export { default as DsSelect } from './DsSelect.vue';
export { default as DsDropdown } from './DsDropdown.vue';
export { default as DsModal } from './DsModal.vue';
export { default as DsPopover } from './DsPopover.vue';
export { default as DsChip } from './DsChip.vue';
export { default as DsPanel } from './DsPanel.vue';
export { default as DsListRow } from './DsListRow.vue';
export { default as DsTooltip } from './DsTooltip.vue';
export { default as DsTabs } from './DsTabs.vue';
export { default as DsSegmented } from './DsSegmented.vue';

export type { DsSelectOption } from './DsSelect.vue';
export type { DsDropdownItem } from './DsDropdown.vue';
export type { DsTab } from './DsTabs.vue';
export type { DsSegmentedOption } from './DsSegmented.vue';
