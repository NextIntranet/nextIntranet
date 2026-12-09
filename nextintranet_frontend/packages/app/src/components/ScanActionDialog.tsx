import { useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { AlertTriangle, ChevronRight, Loader2 } from "lucide-react"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"

export type ScanOperation = "FIND" | "SOURCED" | "PLACED"

export type ScanActionTarget = {
  barcode: string
  /** Bag the scanned code resolved to (the code itself may be a URL, ISO 15434 data, a serial...). */
  scannedPacketId?: string | null
  lineId: string
  componentId: string | null
  componentName: string
  lineRefLabel: string
  lineValue: string
  needed: number
  sourced: number
  placed: number
  /** Pieces of this part on one board. */
  perBoard?: number | null
  /** Boards planned in the series. */
  boards?: number | null
  /** Preselected action (e.g. when opened from a Source/Place button); falls back to `defaultOperation`. */
  operation?: ScanOperation
}

type PacketItem = {
  id: string
  count?: string | number | null
  is_active?: boolean
  location?: { name?: string; full_path?: string } | null
}

type Paginated<T> = { results: T[] }

const unwrap = <T,>(data: T[] | Paginated<T> | undefined): T[] =>
  !data ? [] : Array.isArray(data) ? data : data.results || []

const toNumber = (value: string | number | null | undefined) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

const formatQty = (value: number) => {
  if (!Number.isFinite(value)) return "0"
  if (Math.abs(value - Math.round(value)) < 1e-6) return String(Math.round(value))
  return value.toFixed(2).replace(/\.?0+$/, "")
}

const isInHome = (packet: PacketItem, homePath?: string | null) => {
  if (!homePath) return false
  const path = packet.location?.full_path || packet.location?.name || ""
  return path === homePath || path.startsWith(`${homePath}/`)
}

type ScanActionDialogProps = {
  target: ScanActionTarget | null
  defaultOperation: ScanOperation
  homePath?: string | null
  isPending?: boolean
  /**
   * Commit a Source/Place. `barcode` is the scanned code or a chosen bag id. `bagCountAfter`
   * (Place only, optional) is what the operator counted in that bag after placing.
   */
  onCommit: (operation: "SOURCED" | "PLACED", qty: number, barcode: string, bagCountAfter?: number | null) => void
  /** Find = just keep the focused row, no commit. */
  onFind: () => void
  onClose: () => void
}

export function ScanActionDialog({
  target,
  defaultOperation,
  homePath = null,
  isPending = false,
  onCommit,
  onFind,
  onClose,
}: ScanActionDialogProps) {
  const open = Boolean(target)
  const [operation, setOperation] = useState<ScanOperation>(defaultOperation)
  const [qtyInput, setQtyInput] = useState("1")
  const [bagCountOpen, setBagCountOpen] = useState(false)
  const [bagCountInput, setBagCountInput] = useState("")

  const remaining = useMemo(() => {
    if (!target) return 0
    const progress = operation === "PLACED" ? target.placed : target.sourced
    return Math.max(0, target.needed - progress)
  }, [target, operation])

  useEffect(() => {
    if (!target) return
    setOperation(target.operation ?? defaultOperation)
    setBagCountOpen(false)
    setBagCountInput("")
  }, [target, defaultOperation])

  const { data, isLoading } = useQuery<PacketItem[] | Paginated<PacketItem>>({
    queryKey: ["scan-action-bags", target?.componentId],
    queryFn: () =>
      apiFetch<PacketItem[] | Paginated<PacketItem>>(
        `/api/v1/store/packet/?page_size=300&component=${target?.componentId}`,
      ),
    enabled: open && Boolean(target?.componentId),
  })

  const scannedId = target?.scannedPacketId || target?.barcode || null

  const bags = useMemo(() => {
    // Empty or retired bags are hidden — except the scanned one, which must stay visible.
    const rows = unwrap(data).filter(
      (p) => p.id === scannedId || (p.is_active !== false && toNumber(p.count) > 0),
    )
    // The bag that was just scanned always leads, then home-location bags, then the rest.
    return rows
      .map((packet, index) => ({ packet, index }))
      .sort((a, b) => {
        const aScanned = a.packet.id === scannedId ? 0 : 1
        const bScanned = b.packet.id === scannedId ? 0 : 1
        if (aScanned !== bScanned) return aScanned - bScanned
        const ah = isInHome(a.packet, homePath) ? 0 : 1
        const bh = isInHome(b.packet, homePath) ? 0 : 1
        return ah - bh || a.index - b.index
      })
      .map((entry) => entry.packet)
  }, [data, homePath, scannedId])

  // Only a code that resolved to a concrete bag limits the quantity; a component barcode doesn't.
  const scannedBag = useMemo(
    () => (target?.scannedPacketId ? bags.find((packet) => packet.id === target.scannedPacketId) ?? null : null),
    [bags, target?.scannedPacketId],
  )
  const scannedBagCount = scannedBag ? toNumber(scannedBag.count) : null
  const bagShort = operation !== "FIND" && scannedBagCount !== null && scannedBagCount < remaining

  // Prefill what is left to do, capped by what the scanned bag actually holds.
  useEffect(() => {
    if (!target) return
    const wanted = remaining > 0 ? remaining : 1
    const capped = scannedBagCount !== null && scannedBagCount > 0 ? Math.min(wanted, scannedBagCount) : wanted
    setQtyInput(formatQty(capped))
  }, [target, operation, remaining, scannedBagCount])

  const enteredQty = Number(qtyInput)
  const exceedsBag =
    operation !== "FIND" && scannedBagCount !== null && Number.isFinite(enteredQty) && enteredQty > scannedBagCount

  // What NextIntranet will expect in the scanned bag once this placement is booked.
  const expectedBagCount =
    scannedBagCount !== null && Number.isFinite(enteredQty) ? scannedBagCount - enteredQty : null
  const bagCountEntered = bagCountInput.trim() !== ""
  const bagCount = Number(bagCountInput)
  const bagCountValid = !bagCountEntered || (Number.isFinite(bagCount) && bagCount >= 0)
  const bagCountDifference =
    bagCountEntered && bagCountValid && expectedBagCount !== null ? bagCount - expectedBagCount : null

  const scannedBagRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) return
    const handle = window.setTimeout(() => {
      scannedBagRef.current?.scrollIntoView({ block: "nearest" })
    }, 50)
    return () => window.clearTimeout(handle)
  }, [open, scannedId, bags])

  if (!target) return null

  const commit = (barcode: string) => {
    if (operation === "FIND") {
      onFind()
      return
    }
    const qty = Number(qtyInput)
    if (!Number.isFinite(qty) || qty <= 0) return
    if (operation === "PLACED" && bagCountEntered) {
      if (!bagCountValid) {
        setBagCountOpen(true)
        return
      }
      onCommit(operation, qty, barcode, bagCount)
      return
    }
    onCommit(operation, qty, barcode)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{target.componentName}</DialogTitle>
          <DialogDescription>
            Reference {target.lineRefLabel} · {target.lineValue}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="grid grid-cols-4 divide-x divide-border/60 rounded-md border border-border/60 text-center">
            {[
              { label: "Per board", value: target.perBoard },
              { label: "Boards", value: target.boards },
              { label: "Needed total", value: target.needed },
              {
                label: operation === "SOURCED" ? "Sourced" : "Placed",
                value: operation === "SOURCED" ? target.sourced : target.placed,
              },
            ].map((item) => (
              <div key={item.label} className="px-2 py-1.5">
                <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{item.label}</div>
                <div className="text-lg font-semibold tabular-nums">
                  {item.value != null ? formatQty(item.value) : "–"}
                </div>
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            {(["FIND", "SOURCED", "PLACED"] as const).map((op) => (
              <Button
                key={op}
                type="button"
                size="sm"
                variant={operation === op ? "default" : "outline"}
                onClick={() => setOperation(op)}
              >
                {op === "FIND" ? "Find" : op === "SOURCED" ? "Source" : "Place"}
              </Button>
            ))}
          </div>

          {operation !== "FIND" ? (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-3 rounded-md border border-border/60 bg-muted/30 px-4 py-2">
                <span className="text-sm font-medium text-muted-foreground">
                  Remaining to {operation === "SOURCED" ? "source" : "place"}
                </span>
                <span
                  className={cn(
                    "text-4xl font-bold tabular-nums leading-none",
                    remaining > 0 ? "text-foreground" : "text-emerald-600",
                  )}
                >
                  {formatQty(remaining)}
                </span>
              </div>
              {bagShort ? (
                <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    The scanned bag holds only <strong>{formatQty(scannedBagCount ?? 0)}</strong> pcs —{" "}
                    <strong>{formatQty(remaining - (scannedBagCount ?? 0))}</strong> short. Quantity is set to the bag
                    content; scan another bag for the rest.
                  </span>
                </div>
              ) : null}
              {exceedsBag && !bagShort ? (
                <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>More than the scanned bag holds ({formatQty(scannedBagCount ?? 0)} pcs) — the bag will go negative.</span>
                </div>
              ) : null}
              <label className="grid gap-1">
                <span className="text-sm font-medium text-foreground">Quantity</span>
                <Input
                  type="number"
                  min="0"
                  step="any"
                  value={qtyInput}
                  autoFocus
                  onChange={(e) => setQtyInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault()
                      commit(target.barcode)
                    }
                  }}
                />
              </label>
            </div>
          ) : null}

          {target.componentId ? (
            <div>
              <div className="mb-1 text-xs font-medium text-muted-foreground">Bags (home first)</div>
              <div className="max-h-[40vh] divide-y divide-border/50 overflow-auto rounded-md border border-border/70">
                {isLoading ? (
                  <div className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" /> Loading bags...
                  </div>
                ) : bags.length === 0 ? (
                  <div className="p-3 text-sm text-muted-foreground">No bags with stock.</div>
                ) : (
                  bags.map((packet) => {
                    const isScanned = packet.id === scannedId
                    return (
                    <div
                      key={packet.id}
                      ref={isScanned ? scannedBagRef : undefined}
                      className={cn(
                        "flex items-center justify-between gap-2 px-3 py-1.5 text-[11px]",
                        isScanned ? "bg-sky-100/70 ring-2 ring-inset ring-sky-400/70" : undefined,
                      )}
                    >
                      <div className="leading-tight">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono">{packet.id}</span>
                          {isScanned ? (
                            <span className="inline-flex rounded bg-sky-100 px-1 py-0.5 text-[9px] font-semibold uppercase text-sky-800">
                              scanned
                            </span>
                          ) : null}
                          {isInHome(packet, homePath) ? (
                            <span className="inline-flex rounded bg-emerald-100 px-1 py-0.5 text-[9px] font-semibold uppercase text-emerald-800">
                              home
                            </span>
                          ) : null}
                        </div>
                        <div className="text-muted-foreground">
                          {packet.location?.full_path || packet.location?.name || "-"} · qty {formatQty(toNumber(packet.count))}
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-[11px]"
                        disabled={isPending || operation === "FIND"}
                        onClick={() => commit(packet.id)}
                      >
                        Use
                      </Button>
                    </div>
                    )
                  })
                )}
              </div>
            </div>
          ) : null}
        </div>

        {operation === "PLACED" ? (
          <Collapsible
            open={bagCountOpen}
            onOpenChange={setBagCountOpen}
            className="rounded-md border border-border/60"
          >
            <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium hover:bg-accent/50">
              <ChevronRight className={cn("h-4 w-4 shrink-0 transition-transform", bagCountOpen && "rotate-90")} />
              <span className="flex-1">Count the bag after placing</span>
              <span className="text-xs font-normal text-muted-foreground">
                {bagCountEntered && bagCountValid ? `${formatQty(bagCount)} pcs left` : "optional"}
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-2 border-t border-border/60 px-3 py-2">
              <label className="grid gap-1">
                <span className="text-sm text-foreground">Pieces left in the bag</span>
                <Input
                  type="number"
                  min="0"
                  step="any"
                  value={bagCountInput}
                  placeholder={expectedBagCount !== null ? `Expected ${formatQty(expectedBagCount)}` : "Count"}
                  className={cn(!bagCountValid && "border-rose-400 focus-visible:ring-rose-400")}
                  onChange={(e) => setBagCountInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault()
                      commit(target.barcode)
                    }
                  }}
                />
              </label>
              {bagCountDifference !== null && Math.abs(bagCountDifference) > 1e-9 ? (
                <div
                  className={cn(
                    "rounded-md px-2 py-1 text-xs",
                    bagCountDifference < 0
                      ? "bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
                      : "bg-sky-50 text-sky-900 dark:bg-sky-950/40 dark:text-sky-200",
                  )}
                >
                  {bagCountDifference < 0
                    ? `${formatQty(-bagCountDifference)} pcs fewer than expected — booked as a stock adjustment.`
                    : `${formatQty(bagCountDifference)} pcs more than expected — booked as a stock adjustment.`}
                </div>
              ) : bagCountDifference !== null ? (
                <div className="text-xs text-emerald-700 dark:text-emerald-400">Matches the expected count.</div>
              ) : null}
              <p className="text-xs text-muted-foreground">
                Sets the bag you place from to this count. A difference from what NextIntranet expects is booked as
                a stock adjustment on the bag. Leave empty to skip.
              </p>
            </CollapsibleContent>
          </Collapsible>
        ) : null}

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={isPending} onClick={() => commit(target.barcode)}>
            {operation === "FIND" ? "Close" : "Confirm"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
