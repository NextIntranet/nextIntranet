import { useEffect, useRef, useSyncExternalStore } from "react"
import { nextIO, type HwEvent } from "@nextintranet/core"

export interface ScanSourceContext {
  stationId?: string | null
  agentId?: string | null
  deviceId?: string | null
}

/**
 * Handles a scan on behalf of a page. `source` says which scanner it came from, so a page can audit
 * the scan like the global lookup does; `event` is missing for camera scans.
 */
export type PageScanHandler = (text: string, source?: ScanSourceContext, event?: HwEvent) => void

/**
 * Who gets hardware scans in this browser tab:
 * - auto: the page when it uses the scanner, otherwise the global lookup
 * - page: only the page, never the lookup
 * - lookup: always the lookup, even on pages that use the scanner
 * - off: nobody
 * A focused `ScanInput` comes before all of them.
 */
export type ScannerMode = "auto" | "page" | "lookup" | "off"

interface PageRegistration {
  label: string
  hardwareOnly: boolean
  handle: PageScanHandler
}

interface ScannerRoutingState {
  mode: ScannerMode
  /** Page handlers, the one registered last (e.g. a sheet over a page) is in charge. */
  pages: PageRegistration[]
  /** Name of the text field that takes the scans now. */
  field: string | null
  lastScan: { text: string; ts: number } | null
}

const MODE_KEY = "ni.scanner.mode"
const MODES: ScannerMode[] = ["auto", "page", "lookup", "off"]

function storedMode(): ScannerMode {
  const stored = window.sessionStorage.getItem(MODE_KEY) as ScannerMode | null
  return stored && MODES.includes(stored) ? stored : "auto"
}

let state: ScannerRoutingState = { mode: storedMode(), pages: [], field: null, lastScan: null }
const listeners = new Set<() => void>()

function update(patch: Partial<ScannerRoutingState>) {
  state = { ...state, ...patch }
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const getScannerRouting = () => state
export const useScannerRouting = () => useSyncExternalStore(subscribe, getScannerRouting)

/** The mode belongs to the browser tab and survives a reload. */
export function setScannerMode(mode: ScannerMode) {
  window.sessionStorage.setItem(MODE_KEY, mode)
  update({ mode })
}

export function noteScan(text: string) {
  update({ lastScan: { text, ts: Date.now() } })
}

/** Pages where a scan never opens the found item by itself: it would take the user off their work. */
export const isLookupBlocked = (pathname: string) =>
  pathname.startsWith("/store/inventory") || pathname.startsWith("/production")

export type ScanTarget =
  | { kind: "field"; label: string }
  | { kind: "page"; label: string; handle: PageScanHandler }
  | { kind: "lookup" }
  | { kind: "none" }
  | { kind: "off" }

/** Where the next hardware scan goes. */
export function scanTarget({ mode, pages, field }: ScannerRoutingState, pathname: string): ScanTarget {
  if (field !== null) return { kind: "field", label: field }
  if (mode === "off") return { kind: "off" }
  if (mode === "lookup") return { kind: "lookup" }
  const page = pages[pages.length - 1]
  if (page) return { kind: "page", label: page.label, handle: page.handle }
  return mode === "page" || isLookupBlocked(pathname) ? { kind: "none" } : { kind: "lookup" }
}

/** Page handler for a camera scan; pages can opt out with `hardwareOnly`. */
export function cameraPageHandler(): PageScanHandler | null {
  const page = state.pages[state.pages.length - 1]
  return page && !page.hardwareOnly ? page.handle : null
}

/** Write scans into a text field until the returned function is called. Used by `ScanInput`. */
export function captureScansInField(label: string, onScan: (text: string) => void): () => void {
  const release = nextIO.interceptScans((text) => {
    noteScan(text.trim())
    onScan(text)
  })
  update({ field: label })
  return () => {
    release()
    update({ field: null })
  }
}

/**
 * Let a page (or a sheet) take the scanner while it is mounted and `enabled`. `label` is shown in
 * the header as the place where scans go.
 */
export function usePageScanner(
  label: string,
  handler: PageScanHandler,
  { enabled = true, hardwareOnly = false }: { enabled?: boolean; hardwareOnly?: boolean } = {},
) {
  const handlerRef = useRef(handler)
  useEffect(() => {
    handlerRef.current = handler
  })
  useEffect(() => {
    if (!enabled) return
    const registration: PageRegistration = {
      label,
      hardwareOnly,
      handle: (text, source, event) => handlerRef.current(text, source, event),
    }
    update({ pages: [...state.pages, registration] })
    return () => update({ pages: state.pages.filter((page) => page !== registration) })
  }, [enabled, hardwareOnly, label])
}
