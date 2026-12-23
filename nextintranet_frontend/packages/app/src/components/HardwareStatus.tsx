import { useState, useSyncExternalStore } from "react"
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu"
import { useQueries } from "@tanstack/react-query"
import { nextIO, type HardwareDeviceStatus } from "@nextintranet/core"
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { scanTarget, setScannerMode, useScannerRouting, type ScannerMode, type ScanTarget } from "@/lib/scannerRouting"
import { cn } from "@/lib/utils"

interface ChoiceOption<T extends string> {
  value: T
  label: string
  hint: string
  /** Set for an option that only shows a state and cannot be chosen; the tooltip says why. */
  disabledHint?: string
}

const MODES: Array<ChoiceOption<ScannerMode>> = [
  { value: "auto", label: "Auto", hint: "The page if it uses scans, else lookup" },
  { value: "page", label: "Page", hint: "Only the page, never opens the item" },
  { value: "lookup", label: "Lookup", hint: "Always opens the scanned item" },
  { value: "off", label: "Off", hint: "Scans are ignored in this tab" },
]

type TabChoice = "this" | "other" | "focused"

const TAB_CHOICES: Array<ChoiceOption<TabChoice>> = [
  { value: "this", label: "This tab", hint: "This tab takes all scans" },
  { value: "other", label: "Other tab", hint: "Another tab takes all scans", disabledHint: "To move the scanner, choose This tab in the other tab" },
  { value: "focused", label: "Follow focus", hint: "The tab or window you used last" },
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

/** Whether scans can come from it. A station without its list of scanners is an older one: only online is known. */
const hasReadyScanner = (device: HardwareDeviceStatus) =>
  device.scanner && device.connected && (device.scanners?.some((scanner) => scanner.connected) ?? true)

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

/** One-line choice in the menu; the hint of the chosen option is below it, the others have a tooltip. */
function SegmentedChoice<T extends string>({ label, value, options, onChange }: {
  label: string
  /** Null when none is chosen yet. */
  value: T | null
  options: Array<ChoiceOption<T>>
  onChange: (value: T) => void
}) {
  return (
    <div className="px-2 py-1 text-xs">
      <div className="flex items-center gap-2">
        <span className="w-8 shrink-0 text-muted-foreground">{label}</span>
        <DropdownMenuRadioGroup
          aria-label={label}
          value={value ?? ""}
          onValueChange={(next) => onChange(next as T)}
          className="flex flex-1 rounded-md bg-muted p-0.5"
        >
          {options.map((option) => (
            <DropdownMenuPrimitive.RadioItem
              key={option.value}
              value={option.value}
              disabled={!!option.disabledHint}
              title={option.value === value ? option.hint : option.disabledHint ?? option.hint}
              // Keep the menu open, so the result of the choice is visible.
              onSelect={(event) => event.preventDefault()}
              className={cn(
                "flex-1 cursor-pointer select-none whitespace-nowrap rounded-sm px-2 py-1 text-center text-muted-foreground outline-none",
                "focus:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
                "data-[disabled]:cursor-default data-[disabled]:data-[state=unchecked]:opacity-50",
                "data-[state=checked]:bg-background data-[state=checked]:font-medium data-[state=checked]:text-foreground data-[state=checked]:shadow-sm",
              )}
            >
              {option.label}
            </DropdownMenuPrimitive.RadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </div>
      <div className="truncate pl-10 pt-0.5 text-[11px] text-muted-foreground">
        {options.find((option) => option.value === value)?.hint ?? "Not chosen yet, the one you used last"}
      </div>
    </div>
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
  // The same choice as in the print dialogs.
  const defaultPrinterOf = (index: number) => {
    const printers = printersOf(index)
    const configured = devices[index].config?.print?.defaultPrinter
    return (printers.find((printer) => printer.name === configured) ?? printers.find((printer) => printer.isDefault))?.name
  }
  const printerNames = devices.flatMap((_, index) => printersOf(index).map((printer) => printer.info || printer.name))

  const ready = devices.some(hasReadyScanner)
  const target = scanTarget(routing, pathname)
  // Scans of this browser are handled in one tab, see the delivery setting.
  const label = active ? targetLabel(target) : "Other tab"
  const tabChoice: TabChoice | null =
    delivery === "focused" ? "focused" : fixedHere ? "this" : active ? null : "other"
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
        {devices.length === 0 && <div className="px-2 pb-1 text-xs text-muted-foreground">No station or scanner set up.</div>}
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
            {device.scanner && device.scanners && device.scanners.length > 0 && (
              <div className="space-y-0.5 pl-4 text-muted-foreground">
                {device.scanners.map((scanner) => (
                  <div key={scanner.deviceId} className="flex items-center gap-1.5" title={scanner.error || scanner.path}>
                    <ScanBarcode className="h-3 w-3 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{scanner.name || scanner.path}</span>
                    <span className={cn("shrink-0", !scanner.connected && "text-destructive")}>
                      {scanner.connected ? "Connected" : "Not connected"}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {device.kind === "station" && device.connected && device.print && (
              <div className="space-y-0.5 pl-4 text-muted-foreground">
                {printersOf(index).map((printer) => (
                  <div key={printer.name} className="flex items-center gap-1.5">
                    <Printer className="h-3 w-3 shrink-0" />
                    <span className="min-w-0 truncate" title={printer.name}>{printer.info || printer.name}</span>
                    {printer.name === defaultPrinterOf(index) && <span className="shrink-0 text-[10px]">default</span>}
                  </div>
                ))}
                {printerQueries[index]?.isError && <div>Printers are not available.</div>}
                {printerQueries[index]?.data?.length === 0 && <div>No printers.</div>}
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
        <SegmentedChoice label="Mode" value={routing.mode} options={MODES} onChange={setScannerMode} />
        <SegmentedChoice
          label="Tab"
          value={tabChoice}
          options={TAB_CHOICES}
          onChange={(value) => nextIO.setScannerDelivery(value === "focused" ? "focused" : "fixed")}
        />
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild className="py-1 text-xs">
          <Link to="/setting/hardware">
            <Settings className="mr-2 h-4 w-4" />
            Hardware settings
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
