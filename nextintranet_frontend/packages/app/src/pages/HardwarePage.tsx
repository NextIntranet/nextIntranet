import { useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { nextIO, loadStationProfile } from "@nextintranet/core"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

import type {
  AgentProfile,
  BrowserDeviceProfile,
  BrowserSerialDeviceParams,
  BrowserSerialPort,
  BrowserSerialPortInfo,
  StationProfile,
} from "@nextintranet/core"

const createAgentId = () => {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID()
  }
  return `agent-${Date.now()}`
}

const createBrowserDeviceId = () => {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID()
  }
  return `browser-device-${Date.now()}`
}

const formatUsbId = (value?: number) => {
  if (value === undefined || value === null) {
    return "unknown"
  }
  return `0x${value.toString(16).padStart(4, "0")}`
}

const formatPortInfo = (info?: BrowserSerialPortInfo | null) => {
  if (!info) {
    return "Unknown"
  }
  return `${formatUsbId(info.usbVendorId)}:${formatUsbId(info.usbProductId)}`
}

const parseBaudrate = (value: string) => {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null
  }
  return parsed
}

type AgentDraft = {
  id: string
  label: string
  baseUrl: string
  token: string
  capabilities: string
  config: string
}

type BrowserScannerDraft = {
  /** Set when editing an existing device; port and baudrate are then fixed. */
  editingId: string | null
  label: string
  baudrate: string
  port: BrowserSerialPort | null
  portInfo: BrowserSerialPortInfo | null
  /** Bytes sent back after an accepted / rejected scan (escapes like \x07, \r allowed). */
  feedbackGood: string
  feedbackBad: string
}

const createDraftFromAgent = (agent: AgentProfile): AgentDraft => ({
  id: agent.id,
  label: agent.label ?? "",
  baseUrl: agent.baseUrl,
  token: agent.token ?? "",
  capabilities: (agent.capabilities ?? []).join(", "),
  config: agent.config ? JSON.stringify(agent.config, null, 2) : "",
})

const createEmptyDraft = (): AgentDraft => ({
  id: createAgentId(),
  label: "",
  baseUrl: "",
  token: "",
  capabilities: "",
  config: "",
})

const createScannerDraft = (): BrowserScannerDraft => ({
  editingId: null,
  label: "",
  baudrate: "115200",
  port: null,
  portInfo: null,
  feedbackGood: "",
  feedbackBad: "",
})

/**
 * Known scanner replies. Honeywell Host ACK (Voyager 1470g/1472g user guide, "Host ACK Responses"):
 * ESC 1 = green LED 135 ms, ESC 7 = good-read beep, ESC 8 twice = error tone; each command ends
 * with a comma. The scanner needs Host ACK On (menu HSTACK1) and an RS232 / USB COM interface.
 */
const SCANNER_FEEDBACK_PRESETS = [
  {
    label: "Honeywell Host ACK",
    good: "\\e1,\\e7,",
    bad: "\\e8,\\e8,",
    hint: "Honeywell Voyager/Xenon/Granit in Host ACK mode: green LED + good beep, or error tone",
  },
] as const

const scannerFeedbackFromDraft = (draft: BrowserScannerDraft) => {
  const good = draft.feedbackGood.trim() ? draft.feedbackGood : undefined
  const bad = draft.feedbackBad.trim() ? draft.feedbackBad : undefined
  return good || bad ? { good, bad } : undefined
}

export function HardwarePage({ embedded = false }: { embedded?: boolean } = {}) {
  const [profile, setProfile] = useState<StationProfile>(() => loadStationProfile())
  const [statusByAgentId, setStatusByAgentId] = useState<Record<string, Record<string, unknown>>>({})
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null)
  const [draft, setDraft] = useState<AgentDraft>(() => createEmptyDraft())
  /** Settings from before stations had a configuration file; editable only so they can be removed. */
  const hasStoredConfig = Boolean(profile.agents.find((agent) => agent.id === editingAgentId)?.config)
  const browserSupported = nextIO.browserSerial.isSupported()
  const [scannerDialogOpen, setScannerDialogOpen] = useState(false)
  const [scannerDraft, setScannerDraft] = useState<BrowserScannerDraft>(() =>
    createScannerDraft(),
  )
  const [scannerSaving, setScannerSaving] = useState(false)
  const [browserBusyIds, setBrowserBusyIds] = useState<Record<string, boolean>>({})
  const [browserConnectedIds, setBrowserConnectedIds] = useState<string[]>(() =>
    nextIO.browserSerial.getConnectedDeviceIds(),
  )

  const hasAgents = profile.agents.length > 0
  const webSerialDevices = useMemo(
    () =>
      (profile.browserDevices ?? []).filter((device) => device.type === "web-serial"),
    [profile.browserDevices],
  )
  const browserConnectionSet = useMemo(
    () => new Set(browserConnectedIds),
    [browserConnectedIds],
  )

  const sortedAgents = useMemo(
    () => [...profile.agents].sort((a, b) => (a.label ?? a.id).localeCompare(b.label ?? b.id)),
    [profile.agents],
  )

  useEffect(() => {
    const refresh = () => setBrowserConnectedIds(nextIO.browserSerial.getConnectedDeviceIds())
    refresh()
    return nextIO.onDevices(refresh)
  }, [profile])

  const openAddScannerDialog = () => {
    setScannerDraft(createScannerDraft())
    setScannerDialogOpen(true)
  }

  const openEditScannerDialog = (device: BrowserDeviceProfile) => {
    const params = (device.params ?? {}) as BrowserSerialDeviceParams
    setScannerDraft({
      ...createScannerDraft(),
      editingId: device.id,
      label: device.label ?? "",
      baudrate: String(params.baudrate ?? 115200),
      portInfo: params.portInfo ?? null,
      feedbackGood: params.feedback?.good ?? "",
      feedbackBad: params.feedback?.bad ?? "",
    })
    setScannerDialogOpen(true)
  }

  const handleTestScannerFeedback = async (deviceId: string, kind: "good" | "bad") => {
    const sent = await nextIO.scannerFeedback({ agentId: `browser:${deviceId}`, deviceId }, kind)
    if (sent) {
      toast.success(`Sent the ${kind === "good" ? "good-read" : "bad-read"} reply to the scanner.`)
    } else {
      toast.error("Nothing sent — connect the scanner and set its reply first.")
    }
  }

  const refreshBrowserConnections = () => {
    setBrowserConnectedIds(nextIO.browserSerial.getConnectedDeviceIds())
  }

  const setBrowserBusy = (deviceId: string, busy: boolean) => {
    setBrowserBusyIds((prev) => {
      const next = { ...prev }
      if (busy) {
        next[deviceId] = true
      } else {
        delete next[deviceId]
      }
      return next
    })
  }

  const openCreateDialog = () => {
    setEditingAgentId(null)
    setDraft(createEmptyDraft())
    setDialogOpen(true)
  }

  const openEditDialog = (agent: AgentProfile) => {
    setEditingAgentId(agent.id)
    setDraft(createDraftFromAgent(agent))
    setDialogOpen(true)
  }

  const handleSaveAgent = () => {
    if (!draft.baseUrl.trim()) {
      toast.error("Station base URL is required.")
      return
    }

    let parsedConfig: Record<string, unknown> | undefined
    const configValue = draft.config.trim()
    if (configValue) {
      try {
        const parsed = JSON.parse(configValue) as unknown
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          toast.error("Station config must be a JSON object.")
          return
        }
        parsedConfig = parsed as Record<string, unknown>
      } catch (error) {
        const message = error instanceof Error ? error.message : "Invalid JSON"
        toast.error(`Station config must be valid JSON: ${message}`)
        return
      }
    }

    const nextAgent: AgentProfile = {
      id: draft.id,
      label: draft.label.trim() || undefined,
      baseUrl: draft.baseUrl.trim(),
      token: draft.token.trim() || undefined,
      capabilities: draft.capabilities
        .split(",")
        .map((cap) => cap.trim())
        .filter(Boolean),
      config: parsedConfig,
    }

    const nextAgents = editingAgentId
      ? profile.agents.map((agent) => (agent.id === editingAgentId ? nextAgent : agent))
      : [...profile.agents, nextAgent]

    const nextProfile = {
      ...profile,
      agents: nextAgents,
    }

    setProfile(nextProfile)
    nextIO.setProfile(nextProfile)
    setDialogOpen(false)
    toast.success("Station settings saved.")
  }

  const handleRemoveAgent = (agentId: string) => {
    const nextProfile = {
      ...profile,
      agents: profile.agents.filter((agent) => agent.id !== agentId),
    }
    setProfile(nextProfile)
    nextIO.setProfile(nextProfile)
    toast.success("Station removed.")
  }

  const handleProfileChange = (key: "stationId", value: string) => {
    const nextProfile = {
      ...profile,
      [key]: value.trim() ? value.trim() : null,
    }
    setProfile(nextProfile)
  }

  const handleSaveProfile = () => {
    nextIO.setProfile(profile)
    refreshBrowserConnections()
    toast.success("Hardware profile saved.")
  }

  const handleReloadProfile = () => {
    const stored = loadStationProfile()
    setProfile(stored)
    nextIO.setProfile(stored)
    refreshBrowserConnections()
    toast.success("Hardware profile reloaded.")
  }

  const handleRefreshStatus = async () => {
    if (!profile.agents.length) {
      toast.error("No stations configured to check.")
      return
    }

    try {
      const statuses = await nextIO.status()
      setStatusByAgentId(statuses)
      toast.success("Station status updated.")
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error"
      toast.error(`Failed to load station status: ${message}`)
    }
  }

  const handleSelectScannerPort = async () => {
    if (!browserSupported) {
      toast.error("Web Serial is not supported in this browser.")
      return
    }
    try {
      const selection = await nextIO.browserSerial.requestPort()
      setScannerDraft((prev) => ({
        ...prev,
        port: selection.port,
        portInfo: selection.info ?? null,
      }))
      toast.success("Serial port selected.")
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error"
      toast.error(`Failed to select serial port: ${message}`)
    }
  }

  const handleSaveScanner = async () => {
    if (scannerDraft.editingId) {
      const editingId = scannerDraft.editingId
      const nextProfile = {
        ...profile,
        browserDevices: (profile.browserDevices ?? []).map((device) =>
          device.id === editingId
            ? {
                ...device,
                label: scannerDraft.label.trim() || undefined,
                params: { ...(device.params ?? {}), feedback: scannerFeedbackFromDraft(scannerDraft) },
              }
            : device,
        ),
      }
      setProfile(nextProfile)
      nextIO.setProfile(nextProfile)
      setScannerDialogOpen(false)
      toast.success("Scanner saved.")
      return
    }
    if (!scannerDraft.port) {
      toast.error("Select a serial port before saving.")
      return
    }
    const baudrate = parseBaudrate(scannerDraft.baudrate)
    if (!baudrate) {
      toast.error("Baudrate must be a positive number.")
      return
    }

    const deviceId = createBrowserDeviceId()
    const params: BrowserSerialDeviceParams = {
      mode: "scanner",
      baudrate,
      portInfo: scannerDraft.portInfo ?? undefined,
      feedback: scannerFeedbackFromDraft(scannerDraft),
    }
    const device: BrowserDeviceProfile = {
      id: deviceId,
      type: "web-serial",
      label: scannerDraft.label.trim() || undefined,
      params,
    }

    const nextProfile = {
      ...profile,
      browserDevices: [...(profile.browserDevices ?? []), device],
    }
    setProfile(nextProfile)
    nextIO.setProfile(nextProfile)

    setScannerSaving(true)
    try {
      await nextIO.browserSerial.connectDevice(device, scannerDraft.port)
      refreshBrowserConnections()
      setScannerDialogOpen(false)
      toast.success("Scanner connected.")
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error"
      toast.error(`Failed to connect scanner: ${message}`)
    } finally {
      setScannerSaving(false)
    }
  }

  const handleConnectBrowserDevice = async (device: BrowserDeviceProfile) => {
    if (!browserSupported) {
      toast.error("Web Serial is not supported in this browser.")
      return
    }
    setBrowserBusy(device.id, true)
    try {
      await nextIO.browserSerial.connectDevice(device)
      refreshBrowserConnections()
      toast.success("Scanner connected.")
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error"
      toast.error(`Failed to connect scanner: ${message}`)
    } finally {
      setBrowserBusy(device.id, false)
    }
  }

  const handleDisconnectBrowserDevice = async (deviceId: string) => {
    setBrowserBusy(deviceId, true)
    try {
      await nextIO.browserSerial.disconnectDevice(deviceId)
      refreshBrowserConnections()
      toast.success("Scanner disconnected.")
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error"
      toast.error(`Failed to disconnect scanner: ${message}`)
    } finally {
      setBrowserBusy(deviceId, false)
    }
  }

  const handleRemoveBrowserDevice = async (deviceId: string) => {
    setBrowserBusy(deviceId, true)
    try {
      await nextIO.browserSerial.disconnectDevice(deviceId)
    } finally {
      setBrowserBusy(deviceId, false)
    }
    const nextProfile = {
      ...profile,
      browserDevices: (profile.browserDevices ?? []).filter((device) => device.id !== deviceId),
    }
    setProfile(nextProfile)
    nextIO.setProfile(nextProfile)
    refreshBrowserConnections()
    toast.success("Browser device removed.")
  }

  return (
    <div
      className={
        embedded
          ? "flex w-full flex-col gap-6"
          : "mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 lg:px-6"
      }
    >
      {embedded ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="outline" size="sm" onClick={handleReloadProfile}>
            Reload
          </Button>
          <Button size="sm" onClick={handleSaveProfile}>
            Save profile
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-foreground">Hardware</h1>
            <p className="text-sm text-muted-foreground">
              Configure NextIntranet Station connections and this station's settings. Profiles are stored in this browser.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={handleReloadProfile}>
              Reload
            </Button>
            <Button size="sm" onClick={handleSaveProfile}>
              Save profile
            </Button>
          </div>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Station</CardTitle>
          <CardDescription>Used to target station-specific events.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-2 sm:max-w-md">
            <label className="text-sm font-medium text-foreground" htmlFor="station-id">
              Station ID
            </label>
            <Input
              id="station-id"
              placeholder="station-01"
              value={profile.stationId ?? ""}
              onChange={(event) => handleProfileChange("stationId", event.target.value)}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <div>
            <CardTitle>Stations</CardTitle>
            <CardDescription>Local or LAN services that expose HW capabilities.</CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant={profile.agentsEnabled !== false ? "default" : "outline"}
              size="sm"
              onClick={() => {
                const enabled = profile.agentsEnabled === false
                const nextProfile = { ...profile, agentsEnabled: enabled }
                setProfile(nextProfile)
                nextIO.setAgentsEnabled(enabled)
                toast.success(enabled ? "Stations enabled." : "Stations disabled.")
              }}
            >
              {profile.agentsEnabled !== false ? "Enabled" : "Disabled"}
            </Button>
            <Button variant="outline" size="sm" onClick={handleRefreshStatus}>
              Refresh status
            </Button>
            <Button size="sm" onClick={openCreateDialog}>
              Add station
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {hasAgents ? (
            <Table className="w-full">
              <TableHeader className="bg-muted/40">
                <TableRow className="border-border/50">
                  <TableHead className="h-9 px-4 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Station
                  </TableHead>
                  <TableHead className="h-9 px-4 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Base URL
                  </TableHead>
                  <TableHead className="h-9 px-4 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Capabilities
                  </TableHead>
                  <TableHead className="h-9 px-4 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Status
                  </TableHead>
                  <TableHead className="h-9 px-4 text-right text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Actions
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedAgents.map((agent) => {
                  const status = statusByAgentId[agent.id]
                  const capabilities = agent.capabilities?.length
                    ? agent.capabilities.join(", ")
                    : "All"
                  return (
                    <TableRow key={agent.id} className="border-border/40">
                      <TableCell className="px-4 py-3 text-sm">
                        <div className="font-medium text-foreground">
                          {agent.label || agent.id}
                        </div>
                        <div className="text-xs text-muted-foreground">{agent.id}</div>
                      </TableCell>
                      <TableCell className="px-4 py-3 text-sm text-muted-foreground">
                        {agent.baseUrl}
                      </TableCell>
                      <TableCell className="px-4 py-3 text-sm text-muted-foreground">
                        {capabilities}
                      </TableCell>
                      <TableCell className="px-4 py-3 text-sm">
                        {status ? (
                          <span className="rounded-full bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-700">
                            Online
                          </span>
                        ) : (
                          <span className="rounded-full bg-muted px-2 py-1 text-xs font-medium text-muted-foreground">
                            Unknown
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="px-4 py-3 text-right text-sm">
                        <div className="flex items-center justify-end gap-2">
                          <Button variant="ghost" size="sm" onClick={() => openEditDialog(agent)}>
                            Edit
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleRemoveAgent(agent.id)}
                          >
                            Remove
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          ) : (
            <div className="px-6 py-6 text-sm text-muted-foreground">
              No stations configured yet. Install NextIntranet Station on the computer with the printer or scanner and add it here.
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <div>
            <CardTitle>Browser scanners</CardTitle>
            <CardDescription>
              Connect a USB serial barcode scanner directly in Chrome/Chromium via Web Serial.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              onClick={openAddScannerDialog}
              disabled={!browserSupported}
            >
              Add scanner
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {!browserSupported ? (
            <div className="px-6 py-6 text-sm text-muted-foreground">
              Web Serial is not supported in this browser. Use Chrome/Chromium over HTTPS or localhost.
            </div>
          ) : webSerialDevices.length ? (
            <Table className="w-full">
              <TableHeader className="bg-muted/40">
                <TableRow className="border-border/50">
                  <TableHead className="h-9 px-4 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Device
                  </TableHead>
                  <TableHead className="h-9 px-4 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Port
                  </TableHead>
                  <TableHead className="h-9 px-4 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Baudrate
                  </TableHead>
                  <TableHead className="h-9 px-4 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Status
                  </TableHead>
                  <TableHead className="h-9 px-4 text-right text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Actions
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {webSerialDevices.map((device) => {
                  const params = device.params as BrowserSerialDeviceParams | undefined
                  const portInfo = params?.portInfo
                  const baudrate = params?.baudrate ?? 115200
                  const isConnected = browserConnectionSet.has(device.id)
                  const isBusy = Boolean(browserBusyIds[device.id])
                  return (
                    <TableRow key={device.id} className="border-border/40">
                      <TableCell className="px-4 py-3 text-sm">
                        <div className="font-medium text-foreground">
                          {device.label || "Barcode scanner"}
                        </div>
                        <div className="text-xs text-muted-foreground">{device.id}</div>
                        <div className="text-xs text-muted-foreground">
                          {params?.feedback?.good || params?.feedback?.bad
                            ? `Scan reply: good ${params.feedback.good ? `"${params.feedback.good}"` : "—"}, bad ${params.feedback.bad ? `"${params.feedback.bad}"` : "—"}`
                            : "No scan reply configured"}
                        </div>
                      </TableCell>
                      <TableCell className="px-4 py-3 text-sm text-muted-foreground">
                        {formatPortInfo(portInfo)}
                      </TableCell>
                      <TableCell className="px-4 py-3 text-sm text-muted-foreground">
                        {baudrate}
                      </TableCell>
                      <TableCell className="px-4 py-3 text-sm">
                        {isConnected ? (
                          <span className="rounded-full bg-emerald-100 px-2 py-1 text-xs font-medium text-emerald-700">
                            Connected
                          </span>
                        ) : (
                          <span className="rounded-full bg-muted px-2 py-1 text-xs font-medium text-muted-foreground">
                            Disconnected
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="px-4 py-3 text-right text-sm">
                        <div className="flex items-center justify-end gap-2">
                          {isConnected ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleDisconnectBrowserDevice(device.id)}
                              disabled={isBusy}
                            >
                              Disconnect
                            </Button>
                          ) : (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleConnectBrowserDevice(device)}
                              disabled={isBusy}
                            >
                              Connect
                            </Button>
                          )}
                          {isConnected && (params?.feedback?.good || params?.feedback?.bad) ? (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                title="Send the good-read reply to the scanner"
                                onClick={() => void handleTestScannerFeedback(device.id, "good")}
                              >
                                Test good
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                title="Send the bad-read reply to the scanner"
                                onClick={() => void handleTestScannerFeedback(device.id, "bad")}
                              >
                                Test bad
                              </Button>
                            </>
                          ) : null}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => openEditScannerDialog(device)}
                            disabled={isBusy}
                          >
                            Edit
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleRemoveBrowserDevice(device.id)}
                            disabled={isBusy}
                          >
                            Remove
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          ) : (
            <div className="px-6 py-6 text-sm text-muted-foreground">
              No browser scanners configured yet.
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingAgentId ? "Edit station" : "Add station"}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-4">
            <div className="grid gap-2">
              <label className="text-sm font-medium text-foreground" htmlFor="agent-label">
                Label
              </label>
              <Input
                id="agent-label"
                placeholder="Warehouse station"
                value={draft.label}
                onChange={(event) => setDraft((prev) => ({ ...prev, label: event.target.value }))}
              />
            </div>
            <div className="grid gap-2">
              <label className="text-sm font-medium text-foreground" htmlFor="agent-url">
                Base URL
              </label>
              <Input
                id="agent-url"
                placeholder="http://localhost:9101"
                value={draft.baseUrl}
                onChange={(event) => setDraft((prev) => ({ ...prev, baseUrl: event.target.value }))}
              />
            </div>
            <div className="grid gap-2">
              <label className="text-sm font-medium text-foreground" htmlFor="agent-token">
                Token
              </label>
              <Input
                id="agent-token"
                placeholder="Token set on the station"
                value={draft.token}
                onChange={(event) => setDraft((prev) => ({ ...prev, token: event.target.value }))}
              />
            </div>
            <div className="grid gap-2">
              <label className="text-sm font-medium text-foreground" htmlFor="agent-capabilities">
                Capabilities
              </label>
              <Input
                id="agent-capabilities"
                placeholder="serial, scanner, print"
                value={draft.capabilities}
                onChange={(event) => setDraft((prev) => ({ ...prev, capabilities: event.target.value }))}
              />
              <p className="text-xs text-muted-foreground">
                Optional comma-separated list. Leave empty to allow all.
              </p>
            </div>
            {hasStoredConfig ? (
              <div className="grid gap-2">
                <label className="text-sm font-medium text-foreground" htmlFor="agent-config">
                  Station config stored in this browser (JSON)
                </label>
                <textarea
                  id="agent-config"
                  rows={6}
                  placeholder='{"print":{"defaultPrinter":"Zebra","options":{"media":"Custom.63.5x38.1mm"}}}'
                  value={draft.config}
                  onChange={(event) => setDraft((prev) => ({ ...prev, config: event.target.value }))}
                  className="flex min-h-[120px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                />
                <p className="text-xs text-muted-foreground">
                  Overrides the station&apos;s own settings. Move it to the configuration file on the station and clear this field.
                </p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Scanners, the default printer and print options are set in the configuration file on the station.
              </p>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleSaveAgent}>{editingAgentId ? "Save" : "Add"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={scannerDialogOpen} onOpenChange={setScannerDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{scannerDraft.editingId ? "Edit browser scanner" : "Add browser scanner"}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-4">
            <div className="grid gap-2">
              <label className="text-sm font-medium text-foreground" htmlFor="scanner-label">
                Label
              </label>
              <Input
                id="scanner-label"
                placeholder="Honeywell 1400G2D"
                value={scannerDraft.label}
                onChange={(event) =>
                  setScannerDraft((prev) => ({ ...prev, label: event.target.value }))
                }
              />
            </div>
            {scannerDraft.editingId ? null : (
            <>
            <div className="grid gap-2">
              <label className="text-sm font-medium text-foreground" htmlFor="scanner-baudrate">
                Baudrate
              </label>
              <Input
                id="scanner-baudrate"
                type="number"
                value={scannerDraft.baudrate}
                onChange={(event) =>
                  setScannerDraft((prev) => ({ ...prev, baudrate: event.target.value }))
                }
              />
            </div>
            <div className="grid gap-2">
              <label className="text-sm font-medium text-foreground" htmlFor="scanner-port">
                Serial port
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" onClick={handleSelectScannerPort}>
                  Select port
                </Button>
                <span className="text-xs text-muted-foreground">
                  {scannerDraft.portInfo ? formatPortInfo(scannerDraft.portInfo) : "No port selected"}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                The browser will ask for permission to access the scanner.
              </p>
            </div>
            </>
            )}
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="grid gap-2">
                <label className="text-sm font-medium text-foreground" htmlFor="scanner-feedback-good">
                  Good-read reply
                </label>
                <Input
                  id="scanner-feedback-good"
                  className="font-mono"
                  placeholder="e.g. \x06"
                  value={scannerDraft.feedbackGood}
                  onChange={(event) =>
                    setScannerDraft((prev) => ({ ...prev, feedbackGood: event.target.value }))
                  }
                />
              </div>
              <div className="grid gap-2">
                <label className="text-sm font-medium text-foreground" htmlFor="scanner-feedback-bad">
                  Bad-read reply
                </label>
                <Input
                  id="scanner-feedback-bad"
                  className="font-mono"
                  placeholder="e.g. \x15"
                  value={scannerDraft.feedbackBad}
                  onChange={(event) =>
                    setScannerDraft((prev) => ({ ...prev, feedbackBad: event.target.value }))
                  }
                />
              </div>
              <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                <span className="text-xs text-muted-foreground">Preset:</span>
                {SCANNER_FEEDBACK_PRESETS.map((preset) => (
                  <Button
                    key={preset.label}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    title={preset.hint}
                    onClick={() =>
                      setScannerDraft((prev) => ({ ...prev, feedbackGood: preset.good, feedbackBad: preset.bad }))
                    }
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground sm:col-span-2">
                Sent back to the scanner after each scan in production, so it can sound its good or bad
                tone (the scanner must be set to wait for a host reply). Escapes: \xHH, \r, \n, \t, \e, \0.
                Leave empty to send nothing.
              </p>
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setScannerDialogOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleSaveScanner} disabled={scannerSaving}>
              {scannerDraft.editingId ? "Save" : scannerSaving ? "Connecting..." : "Save & connect"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Card>
        <CardHeader>
          <CardTitle>Quick links</CardTitle>
          <CardDescription>NextIntranet Station is a small program installed on the computer with the printer or scanner.</CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Installing it with pip, its options and running it as a service are described in the
          documentation: Settings → Installing NextIntranet Station.
        </CardContent>
      </Card>

      <div className="text-xs text-muted-foreground">
        Looking for print settings? Go to the <Link className="text-primary" to="/print/queue">print queue</Link>.
      </div>
    </div>
  )
}
