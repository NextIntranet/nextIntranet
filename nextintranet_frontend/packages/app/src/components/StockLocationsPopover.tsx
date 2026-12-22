import { useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { ChevronRight, Warehouse } from "lucide-react"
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

interface StockNode {
  path: string
  label: string
  quantity: number
  /** Bags in this subtree. */
  bagCount: number
  locationId: string | null
  children: StockNode[]
  /** Bags stored directly in this location, ordered by S-number. */
  bags: StockPacket[]
}

const formatQuantity = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 3 })

/** Stocked packets, ordered by location and then by S-number. */
export function stockedPackets(packets: StockPacket[]): StockPacket[] {
  return packets
    .filter((packet) => packetStateOf(packet) === "stocked")
    .sort((a, b) => {
      const byLocation = (a.location?.full_path || "~").localeCompare(b.location?.full_path || "~")
      return byLocation || (a.serial_number ?? 0) - (b.serial_number ?? 0)
    })
}

/** Stocked packets as a location tree (by `full_path`) with sums on every level and the bags as leaves. */
export function buildStockTree(packets: StockPacket[]): StockNode[] {
  const root: StockNode = { path: "", label: "", quantity: 0, bagCount: 0, locationId: null, children: [], bags: [] }
  const byPath = new Map<string, StockNode>([["", root]])
  for (const packet of stockedPackets(packets)) {
    const quantity = Number(packet.count) || 0
    const parts = (packet.location?.full_path || "Without location").split("/").map((part) => part.trim())
    root.quantity += quantity
    root.bagCount += 1
    let parent = root
    parts.forEach((part, index) => {
      const path = parts.slice(0, index + 1).join("/")
      let node = byPath.get(path)
      if (!node) {
        node = { path, label: part, quantity: 0, bagCount: 0, locationId: null, children: [], bags: [] }
        byPath.set(path, node)
        parent.children.push(node)
      }
      node.quantity += quantity
      node.bagCount += 1
      if (index === parts.length - 1) {
        if (packet.location) node.locationId = packet.location.id
        node.bags.push(packet)
      }
      parent = node
    })
  }
  const sort = (nodes: StockNode[]) => {
    nodes.sort((a, b) => a.label.localeCompare(b.label))
    nodes.forEach((node) => sort(node.children))
  }
  sort(root.children)
  return root.children
}

const indent = (depth: number) => ({ paddingLeft: depth * 12 + 4 })

function StockTreeRows({ nodes, depth }: { nodes: StockNode[]; depth: number }) {
  return (
    <>
      {nodes.map((node) => (
        <StockTreeRow key={node.path} node={node} depth={depth} />
      ))}
    </>
  )
}

function BagRow({ packet, depth }: { packet: StockPacket; depth: number }) {
  return (
    <Link
      to={`/store/packet/${packet.id}`}
      className="flex items-center gap-1.5 rounded px-1 py-0.5 text-xs text-foreground hover:bg-muted/60"
      style={indent(depth)}
      title={packet.description || undefined}
    >
      <SerialBadge code={serialCodeFromPacket(packet) || "—"} className="w-12 justify-center" />
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{packet.description || ""}</span>
      <span className="shrink-0 tabular-nums">{formatQuantity(Number(packet.count) || 0)}</span>
      <span className="w-10 shrink-0" />
    </Link>
  )
}

function StockTreeRow({ node, depth }: { node: StockNode; depth: number }) {
  // Collapse single-child chains without bags of their own ("Prague / Lab") into one row.
  let shown = node
  const labels = [node.label]
  while (shown.children.length === 1 && shown.bags.length === 0) {
    shown = shown.children[0]
    labels.push(shown.label)
  }
  const [open, setOpen] = useState(true)
  const label = labels.join(" / ")
  return (
    <>
      <div className="flex items-center gap-1 rounded px-1 py-0.5 text-xs hover:bg-muted/60" style={indent(depth)}>
        <button type="button" onClick={() => setOpen((value) => !value)} className="text-muted-foreground">
          <ChevronRight className={cn("h-3 w-3 transition-transform", open && "rotate-90")} />
        </button>
        {shown.locationId ? (
          <Link to={`/store/location/${shown.locationId}`} className="min-w-0 flex-1 truncate hover:underline" title={label}>
            {label}
          </Link>
        ) : (
          <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
        )}
        <span className="shrink-0 font-medium tabular-nums">{formatQuantity(shown.quantity)}</span>
        <span className="w-10 shrink-0 text-right text-[10px] text-muted-foreground">
          {shown.bagCount} bag{shown.bagCount === 1 ? "" : "s"}
        </span>
      </div>
      {open && (
        <>
          <StockTreeRows nodes={shown.children} depth={depth + 1} />
          {shown.bags.map((packet) => (
            <BagRow key={packet.id} packet={packet} depth={depth + 1} />
          ))}
        </>
      )}
    </>
  )
}

interface StockLocationsPopoverProps {
  componentId: string
  /** Quantity shown on the badge, e.g. stock in the user's home warehouse. */
  quantity?: number | null
  /** What the badge quantity means, shown as its tooltip ("in Prague"). */
  quantityLabel?: string
  /** Custom trigger instead of the badge. */
  children?: ReactNode
  /** Open when the mouse rests on the trigger; a click or tap still works. */
  openOnHover?: boolean
}

/** Delays keep a mouse passing over a table from opening (and fetching) every row. */
const HOVER_OPEN_DELAY = 150
const HOVER_CLOSE_DELAY = 150

/**
 * Badge with a stock quantity; a click (or hover with `openOnHover`) opens the component's stock as
 * a location tree with sums per level, and under each position its bags, one row each with S-number
 * and count.
 */
export function StockLocationsPopover({
  componentId,
  quantity,
  quantityLabel,
  children,
  openOnHover = false,
}: StockLocationsPopoverProps) {
  const [open, setOpen] = useState(false)
  const hoverTimer = useRef<number | undefined>(undefined)
  const openedByHover = useRef(false)
  useEffect(() => () => window.clearTimeout(hoverTimer.current), [])

  const changeOpen = (next: boolean) => {
    window.clearTimeout(hoverTimer.current)
    openedByHover.current = false
    setOpen(next)
  }
  // Touch also fires enter/leave around a tap; only a mouse hovers.
  const hoverEnter = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return
    window.clearTimeout(hoverTimer.current)
    if (open) return
    hoverTimer.current = window.setTimeout(() => {
      openedByHover.current = true
      setOpen(true)
    }, HOVER_OPEN_DELAY)
  }
  const hoverLeave = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return
    window.clearTimeout(hoverTimer.current)
    if (!openedByHover.current) return
    hoverTimer.current = window.setTimeout(() => changeOpen(false), HOVER_CLOSE_DELAY)
  }
  // A click on a hover-opened popover pins it instead of closing it.
  const pinOnClick = (event: MouseEvent) => {
    if (!open || !openedByHover.current) return
    event.preventDefault()
    changeOpen(true)
  }

  // Same query key as ComponentInfoPopover / ComponentRef, so the detail is fetched once.
  const { data, isLoading } = useQuery<ComponentStock>({
    queryKey: ["component-ref", componentId],
    queryFn: () => apiFetch<ComponentStock>(`/api/v1/store/component/${componentId}/`),
    staleTime: 60_000,
    enabled: open && !!componentId,
  })
  const tree = useMemo(() => buildStockTree(data?.packets || []), [data?.packets])
  const bagCount = tree.reduce((sum, node) => sum + node.bagCount, 0)
  const total = tree.reduce((sum, node) => sum + node.quantity, 0)
  const empty = quantity != null && quantity <= 0

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger
        asChild
        onPointerEnter={openOnHover ? hoverEnter : undefined}
        onPointerLeave={openOnHover ? hoverLeave : undefined}
        onClick={openOnHover ? pinOnClick : undefined}
      >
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
      <PopoverContent
        align="start"
        className="w-96 p-2"
        onOpenAutoFocus={openOnHover ? (event) => event.preventDefault() : undefined}
        onPointerEnter={openOnHover ? hoverEnter : undefined}
        onPointerLeave={openOnHover ? hoverLeave : undefined}
      >
        <div className="mb-1 flex items-center justify-between px-1">
          <span className="text-xs font-semibold">Stock locations</span>
          {data && (
            <span className="text-xs text-muted-foreground">
              {bagCount} bag{bagCount === 1 ? "" : "s"} · {formatQuantity(total)} pcs
            </span>
          )}
        </div>
        {isLoading ? (
          <div className="space-y-1">
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-3/4" />
          </div>
        ) : tree.length ? (
          <div className="max-h-80 overflow-y-auto">
            <StockTreeRows nodes={tree} depth={0} />
          </div>
        ) : (
          <p className="px-1 py-2 text-xs text-muted-foreground">Not in stock.</p>
        )}
      </PopoverContent>
    </Popover>
  )
}
