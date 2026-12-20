import { useMemo, useState, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { ChevronRight, MapPin, Warehouse } from "lucide-react"
import { Link } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { packetStateOf } from "@/lib/packetState"
import { cn } from "@/lib/utils"

interface StockPacket {
  id: string
  count: number | string | null
  state?: string | null
  is_active?: boolean
  location?: { id: string; full_path: string } | null
}

interface ComponentStock {
  id: string
  name: string
  packets?: StockPacket[]
  inventory_summary?: {
    total_quantity?: number
    reserved_quantity?: number
    warehouses?: Array<{
      warehouse_id: string | null
      warehouse_name: string | null
      on_hand: number
      reserved: number
      free: number
      incoming?: number
    }>
  } | null
}

interface StockNode {
  path: string
  label: string
  quantity: number
  packets: number
  locationId: string | null
  children: StockNode[]
}

const formatQuantity = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 3 })

/** Stocked packets grouped into the location tree (by `full_path`), with sums on every level. */
export function buildStockTree(packets: StockPacket[]): StockNode[] {
  const root: StockNode = { path: "", label: "", quantity: 0, packets: 0, locationId: null, children: [] }
  const byPath = new Map<string, StockNode>([["", root]])
  for (const packet of packets) {
    if (packetStateOf(packet) !== "stocked") continue
    const quantity = Number(packet.count) || 0
    const parts = (packet.location?.full_path || "Without location").split("/").map((part) => part.trim())
    root.quantity += quantity
    root.packets += 1
    let parent = root
    parts.forEach((part, index) => {
      const path = parts.slice(0, index + 1).join("/")
      let node = byPath.get(path)
      if (!node) {
        node = { path, label: part, quantity: 0, packets: 0, locationId: null, children: [] }
        byPath.set(path, node)
        parent.children.push(node)
      }
      node.quantity += quantity
      node.packets += 1
      if (index === parts.length - 1 && packet.location) node.locationId = packet.location.id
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

function StockTreeRows({ nodes, depth }: { nodes: StockNode[]; depth: number }) {
  return (
    <>
      {nodes.map((node) => (
        <StockTreeRow key={node.path} node={node} depth={depth} />
      ))}
    </>
  )
}

function StockTreeRow({ node, depth }: { node: StockNode; depth: number }) {
  // Collapse single-child chains ("Prague / Room 1 / Cabinet") into one row.
  let shown = node
  const labels = [node.label]
  while (shown.children.length === 1 && !shown.locationId) {
    shown = shown.children[0]
    labels.push(shown.label)
  }
  const [open, setOpen] = useState(depth < 1)
  const hasChildren = shown.children.length > 0
  const label = labels.join(" / ")
  return (
    <>
      <div
        className="flex items-center gap-1 rounded px-1 py-0.5 text-xs hover:bg-muted/60"
        style={{ paddingLeft: depth * 12 + 4 }}
      >
        {hasChildren ? (
          <button type="button" onClick={() => setOpen((value) => !value)} className="text-muted-foreground">
            <ChevronRight className={cn("h-3 w-3 transition-transform", open && "rotate-90")} />
          </button>
        ) : (
          <MapPin className="h-3 w-3 text-muted-foreground" />
        )}
        {shown.locationId && !hasChildren ? (
          <Link to={`/store/location/${shown.locationId}`} className="min-w-0 flex-1 truncate hover:underline" title={label}>
            {label}
          </Link>
        ) : (
          <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
        )}
        <span className="shrink-0 tabular-nums font-medium">{formatQuantity(shown.quantity)}</span>
        <span className="w-10 shrink-0 text-right text-[10px] text-muted-foreground">
          {shown.packets} pk
        </span>
      </div>
      {hasChildren && open && <StockTreeRows nodes={shown.children} depth={depth + 1} />}
    </>
  )
}

interface StockLocationsPopoverProps {
  componentId: string
  children?: ReactNode
  /** Shown next to the icon in the default trigger, e.g. the total on hand. */
  label?: ReactNode
}

/** Click-to-open popover with the component's stock as a warehouse tree with counts per position. */
export function StockLocationsPopover({ componentId, children, label }: StockLocationsPopoverProps) {
  const [open, setOpen] = useState(false)
  // Same query key as ComponentInfoPopover / ComponentRef, so the detail is fetched once.
  const { data, isLoading } = useQuery<ComponentStock>({
    queryKey: ["component-ref", componentId],
    queryFn: () => apiFetch<ComponentStock>(`/api/v1/store/component/${componentId}/`),
    staleTime: 60_000,
    enabled: open && !!componentId,
  })
  const tree = useMemo(() => buildStockTree(data?.packets || []), [data?.packets])
  const warehouses = data?.inventory_summary?.warehouses || []

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {children ?? (
          <Button variant="ghost" size="sm" type="button" className="h-7 gap-1 px-1.5 text-xs">
            <Warehouse className="h-3.5 w-3.5" />
            {label}
            <span className="sr-only">Stock locations</span>
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-2">
        <div className="mb-1 flex items-center justify-between px-1">
          <span className="text-xs font-semibold">Stock locations</span>
          {data && (
            <span className="text-xs text-muted-foreground">
              {formatQuantity(data.inventory_summary?.total_quantity ?? 0)} on hand
            </span>
          )}
        </div>
        {isLoading ? (
          <div className="space-y-1">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : tree.length ? (
          <div className="max-h-72 overflow-y-auto">
            <StockTreeRows nodes={tree} depth={0} />
          </div>
        ) : (
          <p className="px-1 py-2 text-xs text-muted-foreground">Not in stock.</p>
        )}
        {warehouses.length > 0 && (
          <div className="mt-2 border-t pt-1.5">
            {warehouses.map((warehouse) => (
              <div key={warehouse.warehouse_id ?? "none"} className="flex items-center gap-2 px-1 text-[11px]">
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {warehouse.warehouse_name || "Outside any warehouse"}
                </span>
                <span title="Free">{formatQuantity(warehouse.free)} free</span>
                {warehouse.reserved > 0 && (
                  <span className="text-muted-foreground" title="Reserved">{formatQuantity(warehouse.reserved)} res.</span>
                )}
                {!!warehouse.incoming && (
                  <span className="text-muted-foreground" title="Incoming">+{formatQuantity(warehouse.incoming)}</span>
                )}
              </div>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
