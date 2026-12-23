import type { HwEvent, ScannerDelivery, ScannerFeedbackResult } from "./types"

/** Last focused tab of this browser; written on every change of focus, read by all tabs. */
const ACTIVE_TAB_KEY = "nextIO.scannerTab"
/** `DeliverySetting`, shared by all tabs. */
const DELIVERY_KEY = "nextIO.scannerDelivery"
/** The id this tab had before a reload, to stay the fixed one. */
const LAST_ID_KEY = "nextIO.scannerTabId"
const CHANNEL = "nextIO.scanner"
/** How long the tab holding the scanner waits for the active tab before it takes the scan itself. */
const ACK_TIMEOUT_MS = 400

interface DeliverySetting {
  mode: ScannerDelivery
  /** The fixed tab; empty before one is chosen, while it is reloading and after it was closed. */
  tab?: string
  /** Id of a fixed tab that went away, so it can take its place back after a reload. */
  left?: string
}

function readDelivery(): DeliverySetting {
  try {
    const stored = JSON.parse(window.localStorage.getItem(DELIVERY_KEY) || "null") as DeliverySetting | null
    if (stored && ["fixed", "focused"].includes(stored.mode)) return stored
  } catch {
    // Fall through to the default.
  }
  return { mode: "fixed" }
}

type TabMessage = { from: string } & (
  | { type: "scan"; to: string; scanId: string; event: HwEvent }
  | { type: "ack"; scanId: string }
  | { type: "feedback"; deviceId: string; result: ScannerFeedbackResult }
  /** Browser scanners the sending tab holds open; `ask` wants the other tabs to answer with theirs. */
  | { type: "devices"; deviceIds: string[]; ask?: boolean }
)

type WithoutSender<T> = T extends unknown ? Omit<T, "from"> : never

interface ScannerTabsOptions {
  /** A scan another tab's scanner read while this tab is the active one. */
  onScan: (event: HwEvent) => void
  /** A good/bad reply for a scanner that may be held open by this tab. */
  onFeedback: (deviceId: string, result: ScannerFeedbackResult) => void
  /** The active tab or the devices of other tabs changed. */
  onChange: () => void
  ownDeviceIds: () => string[]
}

/**
 * Makes one tab of the browser the place where scans are handled, see `ScannerDelivery`.
 * A browser (Web Serial) scanner is open in a single tab, which passes its scans to the active one;
 * a station sends its scans to every tab, and the others drop them.
 */
export class ScannerTabs {
  // Per page load on purpose: sessionStorage would be copied into a duplicated tab.
  private readonly id = Math.random().toString(36).slice(2)
  private readonly channel: BroadcastChannel | null = null
  private readonly pending = new Map<string, () => void>()
  private readonly remoteDevices = new Map<string, string[]>()
  private focusedId: string | null = null
  private delivery: DeliverySetting = { mode: "fixed" }

  constructor(private options: ScannerTabsOptions) {
    if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return
    this.channel = new BroadcastChannel(CHANNEL)
    this.channel.onmessage = (message) => this.receive(message.data as TabMessage)
    // Set directly: the owner is still being constructed and must not get `onChange` yet.
    if (document.hasFocus()) window.localStorage.setItem(ACTIVE_TAB_KEY, this.id)
    this.focusedId = window.localStorage.getItem(ACTIVE_TAB_KEY)
    this.delivery = readDelivery()
    const lastId = window.sessionStorage.getItem(LAST_ID_KEY)
    if (this.delivery.mode === "fixed" && !this.delivery.tab && lastId && this.delivery.left === lastId) {
      this.delivery = { mode: "fixed", tab: this.id }
      window.localStorage.setItem(DELIVERY_KEY, JSON.stringify(this.delivery))
    }
    window.sessionStorage.setItem(LAST_ID_KEY, this.id)

    const claim = () => this.claim()
    window.addEventListener("focus", claim)
    window.addEventListener("pointerdown", claim, true)
    window.addEventListener("storage", (event) => {
      if (event.key === ACTIVE_TAB_KEY) this.setFocused(event.newValue)
      if (event.key === DELIVERY_KEY) {
        this.delivery = readDelivery()
        this.options.onChange()
      }
    })
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) this.announceDevices()
      if (document.hasFocus()) claim()
    })
    window.addEventListener("pagehide", () => {
      this.send({ type: "devices", deviceIds: [] })
      if (window.localStorage.getItem(ACTIVE_TAB_KEY) === this.id) {
        window.localStorage.removeItem(ACTIVE_TAB_KEY)
        this.focusedId = null
      }
      if (this.isFixedHere()) this.saveDelivery({ mode: "fixed", left: this.id })
    })
    this.send({ type: "devices", deviceIds: [], ask: true })
  }

  /** True when scans belong to this tab; also while no tab has been focused yet. */
  isActive(): boolean {
    const target = this.targetId()
    return target === null || target === this.id
  }

  getDelivery(): ScannerDelivery {
    return this.delivery.mode
  }

  /** Whether this is the tab that always takes scans. */
  isFixedHere(): boolean {
    return this.delivery.mode === "fixed" && this.delivery.tab === this.id
  }

  /** Applies to all tabs; "fixed" makes this one the tab that takes scans. */
  setDelivery(mode: ScannerDelivery): void {
    this.saveDelivery(mode === "fixed" ? { mode, tab: this.id } : { mode })
    this.options.onChange()
  }

  private saveDelivery(delivery: DeliverySetting): void {
    this.delivery = delivery
    window.localStorage.setItem(DELIVERY_KEY, JSON.stringify(delivery))
  }

  private targetId(): string | null {
    return (this.delivery.mode === "fixed" && this.delivery.tab) || this.focusedId
  }

  /** Pass a scan to the active tab; `fallback` runs when that tab does not answer. */
  forward(event: HwEvent, fallback: () => void): void {
    const to = this.targetId()
    if (!this.channel || !to) {
      fallback()
      return
    }
    const scanId = `${this.id}-${Math.random().toString(36).slice(2)}`
    const timer = setTimeout(() => {
      this.pending.delete(scanId)
      fallback()
    }, ACK_TIMEOUT_MS)
    this.pending.set(scanId, () => clearTimeout(timer))
    this.send({ type: "scan", to, scanId, event })
  }

  /** Reply to a scanner that another tab holds open. False when no other tab has it. */
  forwardFeedback(deviceId: string, result: ScannerFeedbackResult): boolean {
    if (!this.otherDeviceIds().includes(deviceId)) return false
    this.send({ type: "feedback", deviceId, result })
    return true
  }

  /** Browser scanners held open by other tabs. */
  otherDeviceIds(): string[] {
    return [...this.remoteDevices.values()].flat()
  }

  announceDevices(): void {
    this.send({ type: "devices", deviceIds: this.options.ownDeviceIds() })
  }

  private claim(): void {
    if (this.focusedId === this.id) return
    window.localStorage.setItem(ACTIVE_TAB_KEY, this.id)
    this.setFocused(this.id)
  }

  private setFocused(id: string | null): void {
    if (this.focusedId === id) return
    this.focusedId = id
    this.options.onChange()
  }

  private send(message: WithoutSender<TabMessage>): void {
    this.channel?.postMessage({ ...message, from: this.id })
  }

  private receive(message: TabMessage): void {
    switch (message.type) {
      case "scan":
        if (message.to !== this.id) return
        this.send({ type: "ack", scanId: message.scanId })
        this.options.onScan(message.event)
        return
      case "ack":
        this.pending.get(message.scanId)?.()
        this.pending.delete(message.scanId)
        return
      case "feedback":
        this.options.onFeedback(message.deviceId, message.result)
        return
      case "devices":
        if (message.ask) {
          if (this.options.ownDeviceIds().length) this.announceDevices()
          return
        }
        if (message.deviceIds.length) this.remoteDevices.set(message.from, message.deviceIds)
        else this.remoteDevices.delete(message.from)
        this.options.onChange()
    }
  }
}
