import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react"
import { nextIO } from "@nextintranet/core"
import { ScanBarcode } from "lucide-react"

import { Input, type InputProps } from "@/components/ui/input"
import { cn } from "@/lib/utils"

/** The same code read again this soon is one scan reported twice. */
const DEDUPE_MS = 800

export interface ScanInputProps extends InputProps {
  /** What a scan does with the text already there: replace it, or add to it ("SN1, SN2"). */
  scanMode?: "replace" | "append"
  /** Classes of the box around the field, e.g. its width in a flex row; `className` styles the field. */
  wrapperClassName?: string
}

/** Barcodes such as ISO 15434 carry control characters that do not belong in a text field. */
const cleanScan = (text: string) => text.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim()

/** Change the value the way typing does, so the field's own `onChange` runs. */
function typeValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

/**
 * Text field that takes scans from the hardware barcode scanner. While it has focus (click into it
 * or on its scanner icon), a scanned code is written here and nothing else reacts to that scan.
 * A drop-in replacement for `Input`.
 */
export const ScanInput = forwardRef<HTMLInputElement, ScanInputProps>(function ScanInput(
  { scanMode = "replace", wrapperClassName, className, onFocus, onBlur, disabled, readOnly, ...props },
  ref,
) {
  const inputRef = useRef<HTMLInputElement>(null)
  useImperativeHandle(ref, () => inputRef.current as HTMLInputElement, [])
  const [focused, setFocused] = useState(false)
  const editable = !disabled && !readOnly
  const listening = focused && editable

  useEffect(() => {
    if (!listening) return
    let last: { text: string; ts: number } | null = null
    return nextIO.interceptScans((raw) => {
      const input = inputRef.current
      const text = cleanScan(raw)
      if (!input || !text) return
      const now = Date.now()
      const repeated = last?.text === text && now - last.ts < DEDUPE_MS
      last = { text, ts: now }
      if (repeated) return
      const current = input.value.trim()
      typeValue(input, scanMode === "append" && current ? `${current.replace(/,$/u, "")}, ${text}` : text)
    })
  }, [listening, scanMode])

  const label = listening ? "Scanner writes here — click to stop" : "Scan into this field"
  return (
    <div className={cn("relative w-full", wrapperClassName)}>
      <Input
        ref={inputRef}
        className={cn(className, editable && "pr-8")}
        disabled={disabled}
        readOnly={readOnly}
        onFocus={(event) => {
          setFocused(true)
          onFocus?.(event)
        }}
        onBlur={(event) => {
          // Switching to another window also blurs, but the field stays the active one.
          if (document.activeElement !== event.currentTarget) setFocused(false)
          onBlur?.(event)
        }}
        {...props}
      />
      {editable && (
        <button
          type="button"
          tabIndex={-1}
          title={label}
          aria-label={label}
          aria-pressed={listening}
          // Keep the focus in the field, so the click below can tell on from off.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => (listening ? inputRef.current?.blur() : inputRef.current?.focus())}
          className={cn(
            "absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded transition-colors",
            listening ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          <ScanBarcode className="h-4 w-4" />
        </button>
      )}
    </div>
  )
})
