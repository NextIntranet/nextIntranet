import { useMemo, useState, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { Warehouse } from "lucide-react"
import { Link } from "react-router-dom"

import { SerialBadge, serialCodeFromPacket } from "@/components/packetSerial"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { packetStateOf } from "@/lib/packetState"
import { cn } from "@/lib/utils"

interface StockPacket {
  id: string
  serial_number?: number | null
  serial_code?: string | null
  count: number | string | null
  state?: string | null
  is_active?: boolean
  description?: string | null
  location?: { id: string; full_path: string } | null
}

interface ComponentStock {
  id: string
  name: string
  packets?: StockPacket[]
  inventory_summary?: {
    total_quantity?: number
    home_quantity?: number | null
  } | null
}

const formatQuantity = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 3 })

/** Stocked packets, one row each, ordered by location and then by S-number. */
export function stockedPackets(packets: StockPacket[]): StockPacket[] {
  return packets
    .filter((packet) => packetStateOf(packet) === "stocked")
    .sort((a, b) => {
      const byLocation = (a.location?.full_path || "~").localeCompare(b.location?.full_path || "~")
      return byLocation || (a.serial_number ?? 0) - (b.serial_number ?? 0)
    })
}

interface StockLocationsPopoverProps {
  componentId: string
  /** Quantity shown on the badge, e.g. stock in the user's home warehouse. */
  quantity?: number | null
  /** What the badge quantity means, shown as its tooltip ("in Prague"). */
  quantityLabel?: string
  /** Custom trigger instead of the badge. */
  children?: ReactNode
}

/**
 * Badge with a stock quantity; a click opens the stocked packets (bags) of the component, one row
 * per packet with its S-number, position and count. Several bags in one position are separate rows.
 */
export function StockLocationsPopover({ componentId, quantity, quantityLabel, children }: StockLocationsPopoverProps) {
  const [open, setOpen] = useState(false)
  // Same query key as ComponentInfoPopover / ComponentRef, so the detail is fetched once.
  const { data, isLoading } = useQuery<ComponentStock>({
    queryKey: ["component-ref", componentId],
    queryFn: () => apiFetch<ComponentStock>(`/api/v1/store/component/${componentId}/`),
    staleTime: 60_000,
    enabled: open && !!componentId,
  })
  const packets = useMemo(() => stockedPackets(data?.packets || []), [data?.packets])
  const total = packets.reduce((sum, packet) => sum + (Number(packet.count) || 0), 0)
  const empty = quantity != null && quantity <= 0

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {children ?? (
          <button
            type="button"
            title={quantityLabel ? `${formatQuantity(quantity ?? 0)} ${quantityLabel} — show bags` : "Show bags in stock"}
            className={cn(
              "inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-1.5 text-[11px] font-medium tabular-nums",
              "ring-1 ring-inset transition-colors hover:bg-muted",
              empty
                ? "text-muted-foreground ring-border"
                : "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-200 dark:ring-emerald-900",
            )}
          >
            <Warehouse className="h-3 w-3" />
            {quantity != null ? formatQuantity(quantity) : null}
            <span className="sr-only">Stock locations</span>
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96 p-2">
        <div className="mb-1 flex items-center justify-between px-1">
          <span className="text-xs font-semibold">Bags in stock</span>
          {data && (
            <span className="text-xs text-muted-foreground">
              {packets.length} bag{packets.length === 1 ? "" : "s"} · {formatQuantity(total)} pcs
            </span>
          )}
        </div>
        {isLoading ? (
          <div className="space-y-1">
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-3/4" />
          </div>
        ) : packets.length ? (
          <div className="max-h-72 overflow-y-auto">
            {packets.map((packet) => {
              const code = serialCodeFromPacket(packet)
              return (
                <Link
                  key={packet.id}
                  to={`/store/packet/${packet.id}`}
                  className="flex items-center gap-2 rounded px-1 py-1 text-xs hover:bg-muted/60"
                  title={packet.description || undefined}
                >
                  <SerialBadge code={code || "—"} className="w-12 justify-center" />
                  <span className="min-w-0 flex-1 truncate" title={packet.location?.full_path}>
                    {packet.location?.full_path || "Without location"}
                  </span>
                  <span className="shrink-0 font-medium tabular-nums">{formatQuantity(Number(packet.count) || 0)}</span>
                </Link>
              )
            })}
          </div>
        ) : (
          <p className="px-1 py-2 text-xs text-muted-foreground">Not in stock.</p>
        )}
      </PopoverContent>
    </Popover>
  )
}
