import { useState, useSyncExternalStore } from "react"
import { useQueries } from "@tanstack/react-query"
import { nextIO, type HardwareDeviceStatus, type ScannerDelivery } from "@nextintranet/core"
import { Printer, ScanBarcode, Settings } from "lucide-react"
import { Link, useLocation } from "react-router-dom"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { scanTarget, setScannerMode, useScannerRouting, type ScannerMode, type ScanTarget } from "@/lib/scannerRouting"
import { cn } from "@/lib/utils"

const MODES: Array<{ value: ScannerMode; label: string; hint: string }> = [
  { value: "auto", label: "Automatic", hint: "The page when it uses the scanner, otherwise lookup" },
  { value: "page", label: "Page only", hint: "Never opens the scanned item" },
  { value: "lookup", label: "Global lookup", hint: "Always opens the scanned item, on any page" },
  { value: "off", label: "Off", hint: "Ignore scans in this browser tab" },
]

const targetLabel = (target: ScanTarget) => {
  if (target.kind === "field" || target.kind === "page") return target.label
  if (target.kind === "lookup") return "Lookup"
  return target.kind === "off" ? "Off" : "Not used here"
}

interface StationPrinter {
  name: string
  info?: string | null
  isDefault?: boolean
}

const subscribeDevices = (listener: () => void) => nextIO.onDevices(listener)
const getDevices = () => nextIO.getDevices()
const getDelivery = () => nextIO.getScannerDelivery()
const isFixedTab = () => nextIO.isFixedScannerTab()
const isScannerTab = () => nextIO.isScannerTab()

function Dot({ connected, className }: { connected: boolean; className?: string }) {
  return (
    <span className={cn("h-2 w-2 shrink-0 rounded-full", connected ? "bg-emerald-500" : "bg-muted-foreground/40", className)} />
  )
}

/**
 * Header widget: whether a scanner and a printer are at hand, the stations and scanners behind them,
 * where the next scan goes, and the scanner mode of this tab.
 */
export function HardwareStatus() {
  const { pathname } = useLocation()
  const routing = useScannerRouting()
  const devices = useSyncExternalStore(subscribeDevices, getDevices)
  const active = useSyncExternalStore(subscribeDevices, isScannerTab)
  const delivery = useSyncExternalStore(subscribeDevices, getDelivery)
  const fixedHere = useSyncExternalStore(subscribeDevices, isFixedTab)
  const [connecting, setConnecting] = useState<string | null>(null)

  // Same query as the print dialogs. A station without CUPS answers with an error.
  const printerQueries = useQueries({
    queries: devices.map((device) => ({
      queryKey: ["agent-printers", device.id],
      queryFn: () => nextIO.print.listPrinters(device.id) as Promise<StationPrinter[]>,
      enabled: device.kind === "station" && device.connected && device.print,
      staleTime: 60_000,
      retry: false,
    })),
  })
  const printersOf = (index: number) => {
    const device = devices[index]
    return device.connected && device.print ? printerQueries[index]?.data ?? [] : []
  }
  const printerNames = devices.flatMap((_, index) => printersOf(index).map((printer) => printer.info || printer.name))

  const ready = devices.some((device) => device.scanner && device.connected)
  const target = scanTarget(routing, pathname)
  // Scans of this browser are handled in one tab, see the delivery setting.
  const label = active ? targetLabel(target) : "Other tab"
  const status = ready ? "Scanner ready" : devices.some((device) => device.scanner) ? "Scanner not connected" : "No scanner set up"

  const connect = async (device: HardwareDeviceStatus) => {
    const profile = nextIO.getProfile().browserDevices?.find((item) => item.id === device.id)
    if (!profile) return
    setConnecting(device.id)
    try {
      await nextIO.browserSerial.connectDevice(profile)
      toast.success("Scanner connected.")
    } catch (error) {
      toast.error(`Failed to connect scanner: ${error instanceof Error ? error.message : "Unknown error"}`)
    } finally {
      setConnecting(null)
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={cn(
            "gap-2",
            (!ready || !active) && "text-muted-foreground",
            ready && active && target.kind === "field" && "bg-primary/10 text-primary",
            routing.mode !== "auto" && "ring-1 ring-inset ring-amber-400",
          )}
          title={`${status}. Scans go to: ${label}${printerNames.length ? `. Printers: ${printerNames.join(", ")}` : ""}`}
        >
          <span className="relative">
            <ScanBarcode className="h-4 w-4" />
            <Dot connected={ready} className="absolute -right-1 -top-1 ring-2 ring-background" />
          </span>
          <span className="hidden max-w-40 truncate text-xs sm:inline">{label}</span>
          {printerNames.length > 0 && <Printer className="h-4 w-4" aria-label="Printer available" />}
          <span className="sr-only">{status}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-80 overflow-y-auto">
        <DropdownMenuLabel>Devices</DropdownMenuLabel>
        {devices.length === 0 && <p className="px-2 pb-1 text-xs text-muted-foreground">No station or scanner set up.</p>}
        {devices.map((device, index) => (
          <div key={device.id} className="px-2 pb-1 text-xs">
            <div className="flex min-h-6 items-center gap-2">
              <Dot connected={device.connected} />
              <span className="min-w-0 flex-1 truncate" title={device.label}>{device.label}</span>
              {device.kind === "browser" && !device.connected ? (
                <DropdownMenuItem
                  className="h-6 px-2 text-xs text-primary"
                  disabled={connecting !== null}
                  onSelect={(event) => {
                    event.preventDefault()
                    void connect(device)
                  }}
                >
                  {connecting === device.id ? "Connecting…" : "Connect"}
                </DropdownMenuItem>
              ) : (
                <span className="text-muted-foreground">
                  {device.kind === "station"
                    ? device.connected ? "Station online" : "Station offline"
                    : device.otherTab ? "Connected in another tab" : "Scanner connected"}
                </span>
              )}
            </div>
            {device.kind === "station" && device.connected && device.print && (
              <div className="space-y-0.5 pl-4 text-muted-foreground">
                {printersOf(index).map((printer) => (
                  <div key={printer.name} className="flex items-center gap-1.5">
                    <Printer className="h-3 w-3 shrink-0" />
                    <span className="min-w-0 truncate" title={printer.name}>{printer.info || printer.name}</span>
                    {printer.isDefault && <span className="shrink-0 text-[10px]">default</span>}
                  </div>
                ))}
                {printerQueries[index]?.isError && <p>Printers are not available.</p>}
                {printerQueries[index]?.data?.length === 0 && <p>No printers.</p>}
              </div>
            )}
          </div>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Scans go to <span className="font-medium text-foreground">{active ? label : "another tab"}</span>
          {routing.lastScan && (
            <span className="block truncate" title={routing.lastScan.text}>
              Last scan {new Date(routing.lastScan.ts).toLocaleTimeString()}:{" "}
              <span className="font-mono">{routing.lastScan.text}</span>
            </span>
          )}
        </DropdownMenuLabel>
        {!active && (
          <DropdownMenuItem className="text-primary" onSelect={() => nextIO.setScannerDelivery("fixed")}>
            <ScanBarcode className="mr-2 h-4 w-4" />
            Use the scanner in this tab
          </DropdownMenuItem>
        )}
        <DropdownMenuRadioGroup value={routing.mode} onValueChange={(value) => setScannerMode(value as ScannerMode)}>
          {MODES.map((mode) => (
            <DropdownMenuRadioItem key={mode.value} value={mode.value}>
              <span>
                {mode.label}
                <span className="block text-xs text-muted-foreground">{mode.hint}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Which tab of this browser takes scans
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={delivery}
          onValueChange={(value) => nextIO.setScannerDelivery(value as ScannerDelivery)}
        >
          <DropdownMenuRadioItem value="fixed">
            <span>
              One tab
              <span className="block text-xs text-muted-foreground">
                {fixedHere
                  ? "This tab takes all scans"
                  : delivery === "fixed" && !active
                    ? "Another tab takes all scans"
                    : "Stays in this tab, wherever you click"}
              </span>
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="focused">
            <span>
              Follow focus
              <span className="block text-xs text-muted-foreground">The tab or window you used last</span>
            </span>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/setting/hardware">
            <Settings className="mr-2 h-4 w-4" />
            Hardware settings
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
