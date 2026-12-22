import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react"

/** Delays keep a mouse passing over a table from opening (and fetching) every row. */
const HOVER_OPEN_DELAY = 150
const HOVER_CLOSE_DELAY = 150

/**
 * State of a popover that opens on click and, with `openOnHover`, also when the mouse rests on its
 * trigger. A click on a hover-opened popover pins it instead of closing it.
 * Spread `triggerProps` on `PopoverTrigger` and `contentProps` on `PopoverContent`.
 */
export function useHoverPopover(openOnHover: boolean) {
  const [open, setOpen] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  const openedByHover = useRef(false)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const onOpenChange = (next: boolean) => {
    window.clearTimeout(timer.current)
    openedByHover.current = false
    setOpen(next)
  }
  // Touch also fires enter/leave around a tap; only a mouse hovers.
  const onPointerEnter = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return
    window.clearTimeout(timer.current)
    if (open) return
    timer.current = window.setTimeout(() => {
      openedByHover.current = true
      setOpen(true)
    }, HOVER_OPEN_DELAY)
  }
  const onPointerLeave = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return
    window.clearTimeout(timer.current)
    if (!openedByHover.current) return
    timer.current = window.setTimeout(() => onOpenChange(false), HOVER_CLOSE_DELAY)
  }
  const onClick = (event: MouseEvent) => {
    if (!open || !openedByHover.current) return
    event.preventDefault()
    onOpenChange(true)
  }

  return {
    open,
    onOpenChange,
    triggerProps: openOnHover ? { onPointerEnter, onPointerLeave, onClick } : {},
    contentProps: openOnHover
      ? { onPointerEnter, onPointerLeave, onOpenAutoFocus: (event: Event) => event.preventDefault() }
      : {},
  }
}
