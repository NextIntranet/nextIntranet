/**
 * App-wide wrappers around react-select. Import `Select`, `AsyncSelect` or
 * `CreatableSelect` from here instead of from "react-select" directly; types can
 * still come from "react-select".
 *
 * The wrappers fix two problems the bare components have in this app:
 *
 * 1. Menus inside a modal Sheet / Dialog (Radix). A menu portaled to
 *    `document.body` sits outside the modal, where Radix disables pointer events
 *    and scrolling, so the list opens but its options cannot be clicked. A menu
 *    rendered inline is clipped by the sheet's scroll container instead. Here the
 *    menu is always portaled: into the surrounding dialog when there is one, into
 *    `document.body` otherwise, and its position is corrected when the dialog is
 *    transformed (centered dialogs use `translate`).
 *
 * 2. Clicking into the field while the list is open closed the list (react-select
 *    toggles the menu on every click of the control), so it felt as if one could
 *    not click into the input. Now a click into an open, searchable field keeps the
 *    list open and the caret in the input; the dropdown arrow still toggles it.
 */
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
} from "react"
import BaseSelect, {
  components as rsComponents,
  type ControlProps,
  type CSSObjectWithLabel,
  type GroupBase,
  type Props as SelectProps,
  type SelectComponentsConfig,
  type StylesConfig,
} from "react-select"
import BaseAsyncSelect, { type AsyncProps } from "react-select/async"
import BaseCreatableSelect, { type CreatableProps } from "react-select/creatable"

const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]'

/** A click into an open, searchable field keeps the menu open. */
function KeepOpenControl<Option, IsMulti extends boolean, Group extends GroupBase<Option>>(
  props: ControlProps<Option, IsMulti, Group>,
) {
  const { innerProps, menuIsOpen, isFocused, selectProps } = props
  const originalMouseDown = innerProps.onMouseDown
  const onMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    // The dropdown and clear indicators handle their own clicks and mark the event.
    if (
      !event.defaultPrevented &&
      menuIsOpen &&
      isFocused &&
      selectProps.isSearchable !== false
    ) {
      const target = event.target as HTMLElement
      if (target.tagName !== "INPUT" && target.tagName !== "TEXTAREA") {
        // Keep focus in the input (and the caret visible) instead of closing.
        event.preventDefault()
      }
      return
    }
    originalMouseDown?.(event)
  }
  return <rsComponents.Control {...props} innerProps={{ ...innerProps, onMouseDown }} />
}

type PortalState = { target: HTMLElement | null; dialog: HTMLElement | null }

function useMenuPortal() {
  const anchorRef = useRef<HTMLSpanElement | null>(null)
  const [state, setState] = useState<PortalState>({ target: null, dialog: null })

  useLayoutEffect(() => {
    const anchor = anchorRef.current
    if (!anchor || typeof document === "undefined") return
    const dialog = anchor.closest<HTMLElement>(DIALOG_SELECTOR)
    setState({ target: dialog ?? document.body, dialog })
  }, [])

  return { anchorRef, ...state }
}

/**
 * `position: fixed` inside a transformed element is relative to that element,
 * not to the viewport. Shift the menu by the dialog's offset (and scroll) then.
 */
function createsFixedContainingBlock(element: HTMLElement): boolean {
  const style = getComputedStyle(element)
  const set = (value: string | null | undefined) => Boolean(value) && value !== "none"
  return (
    set(style.transform) ||
    // Tailwind v4 centers dialogs with the individual `translate` property.
    set(style.translate) ||
    set(style.scale) ||
    set(style.rotate) ||
    set(style.perspective) ||
    set(style.filter) ||
    set(style.backdropFilter) ||
    /paint|layout|strict|content/.test(style.contain || "") ||
    /transform|translate|scale|rotate|perspective|filter/.test(style.willChange || "")
  )
}

function correctForDialog(base: CSSObjectWithLabel, dialog: HTMLElement | null): CSSObjectWithLabel {
  if (!dialog || !createsFixedContainingBlock(dialog)) return base
  const rect = dialog.getBoundingClientRect()
  const left = typeof base.left === "number" ? base.left : Number(base.left ?? 0)
  const top = typeof base.top === "number" ? base.top : Number(base.top ?? 0)
  return {
    ...base,
    left: left - rect.left - dialog.clientLeft + dialog.scrollLeft,
    top: top - rect.top - dialog.clientTop + dialog.scrollTop,
  }
}

type CommonProps<Option, IsMulti extends boolean, Group extends GroupBase<Option>> = {
  components?: SelectComponentsConfig<Option, IsMulti, Group>
  styles?: StylesConfig<Option, IsMulti, Group>
  menuPortalTarget?: HTMLElement | null
  menuPosition?: "absolute" | "fixed"
}

function useEnhancedProps<
  Option,
  IsMulti extends boolean,
  Group extends GroupBase<Option>,
  P extends CommonProps<Option, IsMulti, Group>,
>(props: P) {
  const { anchorRef, target, dialog } = useMenuPortal()
  const { components, styles } = props

  const mergedComponents = useMemo(
    () => ({ Control: KeepOpenControl, ...components }) as SelectComponentsConfig<Option, IsMulti, Group>,
    [components],
  )

  const mergedStyles = useMemo<StylesConfig<Option, IsMulti, Group>>(
    () => ({
      ...styles,
      menuPortal: (base, state) => {
        const custom = styles?.menuPortal ? styles.menuPortal(base, state) : base
        return correctForDialog({ zIndex: 10000, ...custom }, dialog)
      },
    }),
    [styles, dialog],
  )

  // An explicit portal target to document.body is redirected into the dialog,
  // since body is not interactive while a modal is open.
  const requested = props.menuPortalTarget
  const portalTarget =
    requested === undefined || (typeof document !== "undefined" && requested === document.body)
      ? target
      : requested

  const enhanced = {
    ...props,
    components: mergedComponents,
    styles: mergedStyles,
    menuPortalTarget: portalTarget ?? undefined,
    menuPosition: props.menuPosition ?? "fixed",
  }

  return { anchorRef, enhanced }
}

const anchorStyle = { display: "contents" } as const

export function Select<
  Option = unknown,
  IsMulti extends boolean = false,
  Group extends GroupBase<Option> = GroupBase<Option>,
>(props: SelectProps<Option, IsMulti, Group>): ReactElement {
  const { anchorRef, enhanced } = useEnhancedProps<Option, IsMulti, Group, typeof props>(props)
  return (
    <span ref={anchorRef} style={anchorStyle}>
      <BaseSelect<Option, IsMulti, Group> {...enhanced} />
    </span>
  )
}

export function AsyncSelect<
  Option = unknown,
  IsMulti extends boolean = false,
  Group extends GroupBase<Option> = GroupBase<Option>,
>(props: AsyncProps<Option, IsMulti, Group>): ReactElement {
  const { anchorRef, enhanced } = useEnhancedProps<Option, IsMulti, Group, typeof props>(props)
  return (
    <span ref={anchorRef} style={anchorStyle}>
      <BaseAsyncSelect<Option, IsMulti, Group> {...enhanced} />
    </span>
  )
}

export function CreatableSelect<
  Option = unknown,
  IsMulti extends boolean = false,
  Group extends GroupBase<Option> = GroupBase<Option>,
>(props: CreatableProps<Option, IsMulti, Group>): ReactElement {
  const { anchorRef, enhanced } = useEnhancedProps<Option, IsMulti, Group, typeof props>(props)
  return (
    <span ref={anchorRef} style={anchorStyle}>
      <BaseCreatableSelect<Option, IsMulti, Group> {...enhanced} />
    </span>
  )
}

export default Select
