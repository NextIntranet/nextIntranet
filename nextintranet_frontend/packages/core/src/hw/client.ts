import { RealtimeClient } from "../realtime/client"
import { BrowserSerialManager, type BrowserSerialPort } from "./browserSerial"
import { loadStationProfile, saveStationProfile } from "./profile"
import { bytesToBase64, feedbackBytes } from "./scannerFeedback"
import { ScannerTabs } from "./scannerTabs"
import type {
  AgentConfig,
  AgentProfile,
  AgentStatus,
  BrowserDeviceProfile,
  BrowserSerialDeviceParams,
  HwEvent,
  PrintJobRequest,
  HardwareDeviceStatus,
  ScannerDelivery,
  ScannerFeedbackResult,
  SerialCloseRequest,
  SerialOpenRequest,
  SerialWriteRequest,
  StationProfile,
} from "./types"

type EventHandler = (event: HwEvent) => void

type ScanInterceptor = (text: string, event: HwEvent) => void


type AgentRequestInit = Omit<RequestInit, "headers"> & { headers?: Record<string, string> }

function stripAgentId<T extends { agentId: string }>(request: T): Omit<T, "agentId"> {
  const { agentId: _agentId, ...rest } = request
  return rest
}

function toWsBaseUrl(baseUrl: string): string {
  if (baseUrl.startsWith("ws")) {
    return baseUrl
  }
  if (baseUrl.startsWith("http")) {
    return baseUrl.replace(/^http/, "ws")
  }
  return baseUrl
}

async function agentFetch<T>(agent: AgentProfile, path: string, init?: AgentRequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  if (agent.token) {
    headers.set("X-Agent-Token", agent.token)
  }
  const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData
  if (!headers.has("Content-Type") && !isFormData) {
    headers.set("Content-Type", "application/json")
  }

  const response = await fetch(`${agent.baseUrl}${path}`, {
    ...init,
    headers,
  })

  if (!response.ok) {
    let errorData: unknown
    try {
      errorData = await response.json()
    } catch {
      errorData = await response.text()
    }
    const message = `Agent error: ${response.status} ${response.statusText}`
    const error = new Error(message) as Error & { data?: unknown }
    error.data = errorData
    throw error
  }

  if (response.status === 204 || response.headers.get("Content-Length") === "0") {
    return undefined as T
  }

  return response.json() as Promise<T>
}

class AgentConnection {
  private realtime?: RealtimeClient
  private unsubscribe?: () => void
  private connected = false
  /** Last `/v1/status` while connected. */
  private status: AgentStatus | null = null

  constructor(
    private profile: AgentProfile,
    private stationId: string | null,
    private emit: EventHandler,
    private onStateChange: () => void,
  ) {}

  connect(): void {
    if (typeof window === "undefined") return
    const wsBaseUrl = toWsBaseUrl(this.profile.baseUrl)
    this.realtime = new RealtimeClient(wsBaseUrl, () => this.profile.token ?? null)
    this.realtime.initialize()
    if (this.stationId) {
      this.realtime.setStation(this.stationId)
    }
    this.unsubscribe = this.realtime.onMessage((event) => {
      if (event.type === "scanner.state") void this.loadStatus()
      this.emit({ ...event, agentId: this.profile.id })
    })
    this.realtime.onConnectionState((state) => {
      const connected = state.events === "connected"
      if (connected && !this.connected) void this.loadStatus()
      if (!connected) this.status = null
      this.connected = connected
      this.onStateChange()
    })
  }

  private async loadStatus(): Promise<void> {
    try {
      const status = await this.request<AgentStatus>("/v1/status")
      if (!this.connected) return
      this.status = status
      this.onStateChange()
    } catch {
      // Keep what is known; the station is asked again on the next change or connection.
    }
  }

  getStatus(): AgentStatus | null {
    return this.status
  }

  /** Settings of the station, overridden by those stored in this browser. */
  getConfig(): AgentConfig {
    const { print } = this.status ?? {}
    const own = this.profile.config
    return {
      ...own,
      print: {
        defaultPrinter: own?.print?.defaultPrinter ?? print?.defaultPrinter ?? undefined,
        format: own?.print?.format ?? print?.format ?? undefined,
        options: own?.print?.options ?? print?.options,
      },
    }
  }

  updateStation(stationId: string | null): void {
    this.stationId = stationId
    this.realtime?.setStation(stationId)
  }

  disconnect(): void {
    if (this.unsubscribe) {
      this.unsubscribe()
      this.unsubscribe = undefined
    }
    this.realtime?.destroy()
    this.realtime = undefined
  }

  isConnected(): boolean {
    return this.connected
  }

  request<T>(path: string, init?: AgentRequestInit): Promise<T> {
    return agentFetch<T>(this.profile, path, init)
  }

  getProfile(): AgentProfile {
    return this.profile
  }
}

export class NextIOClient {
  private profile: StationProfile
  private connections = new Map<string, AgentConnection>()
  private handlers = new Map<string, Set<EventHandler>>()
  private scanInterceptor: ScanInterceptor | null = null
  private devices: HardwareDeviceStatus[] = []
  private deviceListeners = new Set<() => void>()
  private browserSerialManager = new BrowserSerialManager(
    (event) => this.emit(event),
    () => {
      this.refreshDevices()
      this.scannerTabs.announceDevices()
    },
  )
  private scannerTabs = new ScannerTabs({
    onScan: (event) => this.dispatch(event),
    onFeedback: (deviceId, result) => {
      if (!this.browserSerialManager.getConnectedDeviceIds().includes(deviceId)) return
      void this.scannerFeedback({ agentId: `browser:${deviceId}`, deviceId }, result)
    },
    onChange: () => {
      this.refreshDevices()
      this.deviceListeners.forEach((listener) => listener())
    },
    ownDeviceIds: () => this.browserSerialManager.getConnectedDeviceIds(),
  })

  constructor(initialProfile?: StationProfile) {
    this.profile = initialProfile ?? loadStationProfile()
    this.syncConnections()
    this.browserSerialManager.setStationId(this.profile.stationId ?? null)
  }

  getProfile(): StationProfile {
    return this.profile
  }

  setProfile(profile: StationProfile): void {
    this.profile = profile
    saveStationProfile(profile)
    this.syncConnections()
    this.browserSerialManager.setStationId(profile.stationId ?? null)
    const browserIds = new Set((profile.browserDevices ?? []).map((device) => device.id))
    this.browserSerialManager.syncDevices(browserIds)
    this.refreshDevices()
  }

  setStationId(stationId: string | null): void {
    this.profile = {
      ...this.profile,
      stationId,
    }
    saveStationProfile(this.profile)
    for (const connection of this.connections.values()) {
      connection.updateStation(stationId)
    }
    this.browserSerialManager.setStationId(stationId)
  }

  on(eventType: string, handler: EventHandler): () => void {
    const existing = this.handlers.get(eventType) ?? new Set<EventHandler>()
    existing.add(handler)
    this.handlers.set(eventType, existing)
    return () => {
      existing.delete(handler)
    }
  }

  /**
   * Take over all scans, e.g. while a text field is waiting for one: `scanner.data` handlers are
   * skipped until the returned function is called. The latest interceptor wins.
   */
  interceptScans(interceptor: ScanInterceptor): () => void {
    this.scanInterceptor = interceptor
    return () => {
      if (this.scanInterceptor === interceptor) this.scanInterceptor = null
    }
  }

  /** Configured stations and browser scanners; the same array until something changes. */
  getDevices(): HardwareDeviceStatus[] {
    return this.devices
  }

  onDevices(listener: () => void): () => void {
    this.deviceListeners.add(listener)
    return () => {
      this.deviceListeners.delete(listener)
    }
  }

  /**
   * Whether scans are handled in this tab, see `ScannerDelivery`. Changes of this and of the
   * delivery are reported through `onDevices`.
   */
  isScannerTab(): boolean {
    return this.scannerTabs.isActive()
  }

  getScannerDelivery(): ScannerDelivery {
    return this.scannerTabs.getDelivery()
  }

  /** Whether this very tab is the one that always takes scans. */
  isFixedScannerTab(): boolean {
    return this.scannerTabs.isFixedHere()
  }

  /** Setting of the whole browser; "fixed" makes this tab the one that takes scans. */
  setScannerDelivery(delivery: ScannerDelivery): void {
    this.scannerTabs.setDelivery(delivery)
  }

  status(): Promise<Record<string, AgentStatus>> {
    const promises = this.profile.agents.map(async (agent) => {
      const connection = this.getConnection(agent.id)
      const status = await connection.request<AgentStatus>("/v1/status")
      return [agent.id, status] as const
    })
    return Promise.all(promises).then((entries) => Object.fromEntries(entries))
  }

  serial = {
    listPorts: (agentId: string) => this.getConnection(agentId).request("/v1/serial/ports"),
    open: (request: SerialOpenRequest) =>
      this.getConnection(request.agentId).request("/v1/serial/open", {
        method: "POST",
        body: JSON.stringify(stripAgentId(request)),
      }),
    write: (request: SerialWriteRequest) =>
      this.getConnection(request.agentId).request("/v1/serial/write", {
        method: "POST",
        body: JSON.stringify(stripAgentId(request)),
      }),
    close: (request: SerialCloseRequest) =>
      this.getConnection(request.agentId).request("/v1/serial/close", {
        method: "POST",
        body: JSON.stringify(stripAgentId(request)),
      }),
  }

  scanner = {
    listPorts: (agentId: string) => this.serial.listPorts(agentId),
    open: (request: SerialOpenRequest) =>
      this.serial.open({ ...request, mode: "scanner" }),
    close: (request: SerialCloseRequest) => this.serial.close(request),
  }

  /**
   * Tell the scanner that produced `source` whether its scan was accepted, by writing the reply
   * configured for it (in the station's configuration file, agent `config.scanner.feedback` or
   * browser device `params.feedback`).
   * Resolves to true when something was sent; never throws — a missing reply must not break scanning.
   */
  async scannerFeedback(
    source: { agentId?: string | null; deviceId?: string | null } | null | undefined,
    result: ScannerFeedbackResult,
  ): Promise<boolean> {
    const agentId = source?.agentId
    const deviceId = source?.deviceId
    if (!agentId || !deviceId) return false
    try {
      if (agentId.startsWith("browser:")) {
        if (!this.browserSerialManager.getConnectedDeviceIds().includes(deviceId)) {
          return this.scannerTabs.forwardFeedback(deviceId, result)
        }
        const device = (this.profile.browserDevices ?? []).find((item) => item.id === deviceId)
        const params = (device?.params ?? {}) as BrowserSerialDeviceParams
        const bytes = feedbackBytes(params.feedback, result)
        if (!bytes.length) return false
        await this.browserSerialManager.write(deviceId, bytes)
        return true
      }
      const agent = this.profile.agents.find((item) => item.id === agentId)
      if (!agent) return false
      if (!agent.config?.scanner?.feedback) {
        const connection = this.getConnection(agentId)
        const scanner = connection.getStatus()?.scanners?.find((item) => item.deviceId === deviceId)
        if (!scanner?.feedback.includes(result)) return false
        const reply = await connection.request<{ sent: boolean }>("/v1/scanner/feedback", {
          method: "POST",
          body: JSON.stringify({ deviceId, result }),
        })
        return reply.sent
      }
      const bytes = feedbackBytes(agent.config.scanner.feedback, result)
      if (!bytes.length) return false
      await this.serial.write({ agentId, deviceId, dataBase64: bytesToBase64(bytes) })
      return true
    } catch {
      return false
    }
  }

  print = {
    listPrinters: (agentId: string) => this.getConnection(agentId).request("/v1/print/printers"),
    submitJob: (request: PrintJobRequest) =>
      this.getConnection(request.agentId).request("/v1/print/job", {
        method: "POST",
        body: JSON.stringify(stripAgentId(request)),
      }),
  }

  browserSerial = {
    isSupported: () => this.browserSerialManager.isSupported(),
    getConnectedDeviceIds: () => this.browserSerialManager.getConnectedDeviceIds(),
    requestPort: () => this.browserSerialManager.requestPort(),
    /** Also makes this tab the one that takes scans, unless they follow the focus. */
    connectDevice: async (device: BrowserDeviceProfile, port?: BrowserSerialPort) => {
      await this.browserSerialManager.connectDevice(device, port)
      if (this.getScannerDelivery() === "fixed") this.setScannerDelivery("fixed")
    },
    disconnectDevice: (deviceId: string) => this.browserSerialManager.disconnectDevice(deviceId),
  }

  isAgentsEnabled(): boolean {
    return this.profile.agentsEnabled !== false
  }

  setAgentsEnabled(enabled: boolean): void {
    this.profile = { ...this.profile, agentsEnabled: enabled }
    saveStationProfile(this.profile)
    this.syncConnections()
  }

  private syncConnections(): void {
    // Disconnect all existing connections first
    for (const connection of this.connections.values()) {
      connection.disconnect()
    }

    const next = new Map<string, AgentConnection>()

    if (this.profile.agentsEnabled !== false) {
      const stationId = this.profile.stationId ?? null
      for (const agent of this.profile.agents) {
        const connection = new AgentConnection(agent, stationId, (event) => this.emit(event), () => this.refreshDevices())
        connection.connect()
        next.set(agent.id, connection)
      }
    }

    this.connections = next
    this.refreshDevices()
  }

  private refreshDevices(): void {
    const stations = this.profile.agentsEnabled === false ? [] : this.profile.agents
    const connectedBrowserIds = this.browserSerialManager.getConnectedDeviceIds()
    const otherTabIds = this.scannerTabs.otherDeviceIds()
    const devices: HardwareDeviceStatus[] = [
      ...stations.map((agent) => ({
        id: agent.id,
        label: agent.label || agent.baseUrl,
        kind: "station" as const,
        connected: this.connections.get(agent.id)?.isConnected() ?? false,
        otherTab: false,
        scanners: this.connections.get(agent.id)?.getStatus()?.scanners,
        config: this.connections.get(agent.id)?.getConfig(),
        scanner: !agent.capabilities?.length || agent.capabilities.includes("scanner"),
        print: !agent.capabilities?.length || agent.capabilities.includes("print"),
      })),
      ...(this.profile.browserDevices ?? [])
        .filter((device) => device.type === "web-serial")
        .map((device) => ({
          id: device.id,
          label: device.label || "Browser scanner",
          kind: "browser" as const,
          connected: connectedBrowserIds.includes(device.id) || otherTabIds.includes(device.id),
          otherTab: !connectedBrowserIds.includes(device.id) && otherTabIds.includes(device.id),
          scanner: true,
          print: false,
        })),
    ]
    if (JSON.stringify(devices) === JSON.stringify(this.devices)) return
    this.devices = devices
    this.deviceListeners.forEach((listener) => listener())
  }

  private emit(event: HwEvent): void {
    if (event.type === "scanner.data" && !this.scannerTabs.isActive()) {
      // A station sent the scan to the active tab as well; a browser scanner only to this one.
      if (event.agentId.startsWith("browser:")) {
        this.scannerTabs.forward(event, () => this.dispatch(event))
      }
      return
    }
    this.dispatch(event)
  }

  private dispatch(event: HwEvent): void {
    const scanText = event.type === "scanner.data" ? (event.payload as { text?: string } | undefined)?.text : undefined
    if (this.scanInterceptor && scanText?.trim()) {
      this.scanInterceptor(scanText, event)
    } else {
      const directHandlers = this.handlers.get(event.type) ?? new Set<EventHandler>()
      for (const handler of directHandlers) {
        handler(event)
      }
    }

    const wildcardHandlers = this.handlers.get("*") ?? new Set<EventHandler>()
    for (const handler of wildcardHandlers) {
      handler(event)
    }

    // A scanner waiting for a host reply (e.g. Honeywell Host ACK) must always get one.
    if (event.type === "scanner.data" && !event.feedbackClaimed) {
      void this.scannerFeedback(event, "good")
    }
  }

  private getConnection(agentId: string): AgentConnection {
    const connection = this.connections.get(agentId)
    if (!connection) {
      throw new Error(`Unknown agentId: ${agentId}`)
    }
    return connection
  }
}

export const nextIO = new NextIOClient()
