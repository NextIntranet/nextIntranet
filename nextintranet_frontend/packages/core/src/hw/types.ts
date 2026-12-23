export type HwEventType = "scanner.data" | "serial.data" | "print.job" | "weight.value"

export interface HwEvent<TPayload = unknown> {
  id?: string
  type: HwEventType | string
  stationId?: string | null
  deviceId?: string | null
  ts?: number
  payload?: TPayload
  agentId: string
  /**
   * scanner.data only: set (synchronously, inside the handler) by a page that will send its own
   * good/bad reply to the scanner via `nextIO.scannerFeedback`. Unclaimed scans get an automatic
   * "good" reply so scanners in Host ACK mode never wait for a timeout.
   */
  feedbackClaimed?: boolean
}

/** Whether a scan was accepted; serial scanners can be told so they sound their good/bad tone. */
export type ScannerFeedbackResult = "good" | "bad"

/**
 * Bytes written back to a serial scanner after a scan. Many scanners wait for a host reply and
 * pick their tone/LED from it. Strings accept escapes: \xHH, \r, \n, \t, \e (ESC), \0 and \\.
 */
export interface ScannerFeedbackConfig {
  good?: string
  bad?: string
}

export type AgentConfig = {
  print?: {
    defaultPrinter?: string
    options?: Record<string, string>
    format?: "pdf" | "raw"
  }
  serial?: {
    defaultPort?: string
    baudrate?: number
  }
  scanner?: {
    defaultPort?: string
    baudrate?: number
    feedback?: ScannerFeedbackConfig
  }
  [key: string]: unknown
}

export interface AgentProfile {
  id: string
  label?: string
  baseUrl: string
  token?: string
  capabilities?: string[]
  config?: AgentConfig
}

export type BrowserDeviceType = "web-serial" | "keyboard-wedge" | string

/**
 * Which tab of this browser handles scans:
 * - fixed: always the same one: where the scanner was connected, or the one that took it over since;
 *   while there is none, the one the user used last
 * - focused: the one the user used last
 */
export type ScannerDelivery = "fixed" | "focused"

/** A configured station or browser scanner and whether it is reachable from this browser tab. */
export interface HardwareDeviceStatus {
  id: string
  label: string
  /** A station only tells that it is online, not whether its scanner is plugged in. */
  kind: "station" | "browser"
  connected: boolean
  /** A browser scanner held open by another tab; its scans still come to the active tab. */
  otherTab: boolean
  /** What it may be used for (a station's capability filter in its settings). */
  scanner: boolean
  print: boolean
}

export interface BrowserSerialDeviceParams {
  [key: string]: unknown
  mode?: "scanner" | "serial"
  baudrate?: number
  feedback?: ScannerFeedbackConfig
  portInfo?: {
    usbVendorId?: number
    usbProductId?: number
  }
}

export interface BrowserDeviceProfile {
  id: string
  type: BrowserDeviceType
  label?: string
  params?: Record<string, unknown>
}

export interface StationProfile {
  version: 1
  stationId?: string | null
  agentsEnabled?: boolean
  agents: AgentProfile[]
  browserDevices?: BrowserDeviceProfile[]
}

export interface SerialOpenRequest {
  agentId: string
  path: string
  baudrate?: number
  mode?: "scanner" | "serial"
}

export interface SerialWriteRequest {
  agentId: string
  deviceId: string
  text?: string
  dataBase64?: string
  encoding?: string
  appendNewline?: boolean
}

export interface SerialCloseRequest {
  agentId: string
  deviceId: string
}

export interface PrintJobRequest {
  agentId: string
  printer: string
  dataBase64?: string
  fileUrl?: string
  headers?: Record<string, string>
  title?: string
  format?: "pdf" | "raw"
  options?: Record<string, string>
}
