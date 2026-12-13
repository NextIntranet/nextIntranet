import { FormEvent, Fragment, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { IBOM_EVENT_TYPES, apiFetch, getRealtimeClient, nextIO, tokenStorage, useIbomBridge, type IbomValidationPayload } from "@nextintranet/core"
import { DndContext, DragEndEvent, DragOverlay, DragStartEvent, PointerSensor, useSensor, useSensors } from "@dnd-kit/core"
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  CornerDownRight,
  Download,
  Eye,
  EyeOff,
  FilePlus2,
  FileText,
  Folder,
  FolderPlus,
  Link2,
  Link2Off,
  Loader2,
  Lock,
  MapPin,
  MoreHorizontal,
  Package,
  Pencil,
  RefreshCw,
  ScanLine,
  Crosshair,
  PackageCheck,
  ArrowRightLeft,
  ArrowLeft,
  PackageOpen,
  ExternalLink,
  LayoutDashboard,
  ShieldAlert,
  Home,
  Truck,
  ShoppingCart,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  Warehouse,
} from "lucide-react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { ComponentInfoPopover } from "@/components/ComponentInfoPopover"
import { ComponentSearchSheet, type SearchComponentItem } from "@/components/ComponentSearchSheet"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { PacketRef } from "@/components/PacketRef"
import { RequestComponentSheet } from "@/components/RequestComponentSheet"
import { PacketSelectSheet, type PacketLineProgress, type PacketSelectItem } from "@/components/PacketSelectSheet"
import { ScanActionDialog, type ScanActionTarget } from "@/components/ScanActionDialog"
import { Input } from "@/components/ui/input"
import { ProductionTree } from "@/components/production/ProductionTree"
import { AssemblyGuidesCard } from "@/components/assembly/AssemblyGuidesCard"
import { SeriesOutputPanel } from "@/components/assembly/ProductOutputPanel"
import { ComponentAsyncSelect } from "@/components/ComponentAsyncSelect"
import { ExportPdfButton } from "@/components/production/ExportPdfButton"
import { ProductionOverviewTab, bomSummaryQueryKey } from "@/components/production/ProductionOverviewTab"
import { hasAreaLevel, useMe } from "@/hooks/useMe"
import { readLastProductId, rememberLastProductId, useProductionTreeState } from "@/hooks/useProductionTreeState"
import {
  FOLDER_DRAG_PREFIX,
  PRODUCTION_DRAG_PREFIX,
  ROOT_DROP_ID,
  buildProductionTreeRows,
  collectFolderAndDescendantIds,
  findFolderNode,
  findFolderParentId,
  type ProductionFolderNode,
  type ProductionTreeItem,
} from "@/components/production/types"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { isScanSoundMuted, playScanSound, setScanSoundMuted } from "@/lib/scanSound"
import { toSameOriginS3Url } from "@/lib/s3"
import type { ScanSourceContext } from "@/lib/resolveScannedIdentifier"

type Paginated<T> = {
  results: T[]
}

type FolderNode = ProductionFolderNode

type LocationNode = {
  id: string
  name: string
  full_path: string
  children?: LocationNode[]
}

type ProductListItem = {
  id: string
  name: string
  description?: string | null
  folder?: string | null
  folder_name?: string | null
  templates_count?: number
  realizations_count?: number
}

type ProductCreatePayload = {
  name: string
  description?: string | null
  folder: string
}

type FolderCreatePayload = {
  name: string
  parent?: string | null
}

type BomRow = {
  id: string
  template?: string
  component?: string | null
  component_name?: string | null
  component_kicad_footprint?: string | null
  component_detail?: {
    id: string
    name: string
    description?: string | null
    primary_image_url?: string | null
    internal_price?: number | null
    category?: {
      id: string
      name: string
    } | null
  } | null
  source_type: "imported" | "manual"
  ref_group?: string | null
  refs: string[]
  qty_per_board: number
  qty_override_total?: string | number | null
  value?: string | null
  footprint?: string | null
  datasheet?: string | null
  bom_description?: string | null
  dnp: boolean
  exclude_from_bom: boolean
  side: "both" | "top" | "bottom"
  needs_review: boolean
  import_snapshot?: Record<string, unknown> | null
  sourced_total?: string | number | null
  placed_total?: string | number | null
  scans?: BomRowScan[]
  _grouped?: boolean
  _valueMismatch?: boolean
  _footprintMismatch?: boolean
  _bomDescriptionMismatch?: boolean
  _groupedLineIds?: string[]
}

type BomRowScan = {
  id: string
  mode: "sourced" | "placed"
  barcode: string
  resolved_component?: string | null
  resolved_packet_id?: string | null
  qty?: string | number | null
  stock_operation?: string | null
  /** Quantity currently booked out of the warehouse for this scan; 0 once returned. */
  stock_deducted?: number | null
  created_at: string
}

type ScanStockInfo = {
  packet_id: string
  packet_serial?: string | null
  deducted: number
  packet_count_after: number
  negative: boolean
  /** Set when the operator counted the bag after placing. */
  expected_count?: number
  correction?: number
  correction_type?: "adjust" | null
}

type ScanMode = "FIND" | "SOURCED" | "PLACED"

type ScanRequestPayload = {
  mode: ScanMode
  barcode: string
  decision?: string
  line_id?: string
  qty?: number
  /** PLACED only: pieces counted in the bag after placing; the difference is booked. */
  bag_count_after?: number
}

type ScanResponse = {
  result?: string
  line_id?: string
  message?: string
  scan_id?: string
  sourced_total?: number
  placed_total?: number
  mode?: ScanMode
  stock?: ScanStockInfo
  resolved_component?: {
    id: string
    name: string
  }
  resolved_packet_id?: string | null
}

type BomItem = {
  id: string
  production: string
  name: string
  description?: string | null
  series_kind?: "template" | "working"
  source_template?: string | null
  status: "draft" | "in_progress" | "locked" | "finished"
  qty_planned: number
  planned_date?: string | null
  source_url?: string | null
  source_hash?: string | null
  source_file_url?: string | null
  source_imported_at?: string | null
  ibom_url?: string | null
  ibom_file_url?: string | null
  ibom_updated_at?: string | null
  components_count?: number
  components?: BomRow[]
  stock_warehouse?: string | null
  stock_warehouse_name?: string | null
  reserved?: boolean
  reserved_at?: string | null
  created_at: string
}

type ProductDetail = {
  id: string
  name: string
  description?: string | null
  folder?: string | null
  component_reference?: string | null
  component_reference_name?: string | null
  labour_cost?: number | null
  templates: BomItem[]
}

type AvailabilityRow = {
  id: string
  ref_group?: string | null
  value?: string | null
  footprint?: string | null
  dnp: boolean
  exclude_from_bom: boolean
  linked_component?: string | null
  linked_component_name?: string | null
  needed_total: number
  in_stock: number
  total_quantity?: number
  total_in_home?: number
  locations: Array<{
    packet_id: string
    location: string
    quantity: number
    in_home?: boolean
    warehouse_id?: string | null
  }>
  placed_total?: number
  remaining?: number
  here?: {
    warehouse_id: string | null
    on_hand: number
    reserved_by_others: number
    reserved_by_this_line: number
    free: number
    incoming?: number
  } | null
  elsewhere?: Array<{ warehouse_id: string; free: number }>
  status?: "ok" | "incoming" | "elsewhere" | "missing" | "unlinked"
  requested?: {
    open_id: string | null
    open_quantity: number
    ordered_quantity: number
    target_location_id: string | null
    target_location_name: string | null
    transfer_quantity?: number
    transfers?: Array<{ id: string; quantity: number; source_warehouse_id: string; source_warehouse_name: string }>
  } | null
  shortage: boolean
  unlinked: boolean
}

type AvailabilityResponse = {
  bom_id: string
  qty_planned: number
  home_location_full_path?: string | null
  warehouse_id?: string | null
  warehouses?: Array<{ id: string; name: string; full_path: string }>
  reserved?: boolean
  rows: AvailabilityRow[]
}

type TabKey = "overview" | "bom" | "production" | "finalize"

/** Each BOM section is its own URL segment so it can be linked and reached with back/forward. */
const TAB_KEYS: TabKey[] = ["overview", "bom", "production", "finalize"]

type LinkSheetTarget = {
  lineId: string
  value: string
  footprint: string
  refs: string[]
}

type RefAssignTarget = {
  title: string
  componentId: string
  componentName: string
  lineId: string
  refs: string[]
  selected: string[]
  // When present, the user may pick which line's refs to reassign (replace flow).
  lineOptions?: { id: string; label: string; refs: string[] }[]
}

type PacketSheetTarget = {
  lineId?: string
  mode: "SOURCED" | "PLACED"
  componentId?: string
  componentName?: string
  lineProgress?: PacketLineProgress | null
  browseMode?: boolean
  initialSearch?: string
}

type ScannerRow = BomRow & {
  needed: number
  sourced: number
  placed: number
  /** Quantity already booked out of the warehouse by placed scans (returned ones count as 0). */
  deducted: number
  scans: BomRowScan[]
}


type PendingNotInBomConfirmation = {
  mode: ScanMode
  barcode: string
  componentName?: string | null
  componentId?: string | null
}

const unwrap = <T,>(data: T[] | Paginated<T> | undefined): T[] => {
  if (!data) return []
  return Array.isArray(data) ? data : data.results || []
}

const statusBadgeClass = (status: string) => {
  if (status === "locked") return "bg-rose-100 text-rose-800"
  if (status === "in_progress") return "bg-amber-100 text-amber-800"
  if (status === "finished") return "bg-emerald-100 text-emerald-800"
  return "bg-zinc-100 text-zinc-800"
}

// BOM statuses that close the BOM for editing/scanning/finalize.
const isBomClosed = (status?: string) => status === "locked" || status === "finished"

const seriesKindBadgeClass = (seriesKind?: BomItem["series_kind"]) => {
  if (seriesKind === "template") return "bg-sky-100 text-sky-800"
  return "bg-violet-100 text-violet-800"
}

type SeriesTreeNode = {
  bom: BomItem
  children: SeriesTreeNode[]
}

const sortSeriesBoms = (items: BomItem[]) =>
  items.slice().sort((a, b) => {
    const kindOrder = (bom: BomItem) => (bom.series_kind === "template" ? 0 : 1)
    const kindDiff = kindOrder(a) - kindOrder(b)
    if (kindDiff !== 0) return kindDiff
    return (b.planned_date || b.created_at || "").localeCompare(a.planned_date || a.created_at || "")
  })

const buildSeriesTree = (templates: BomItem[]): SeriesTreeNode[] => {
  const byId = new Map(templates.map((item) => [item.id, item]))
  const childrenByParent = new Map<string, BomItem[]>()
  const roots: BomItem[] = []

  for (const bom of templates) {
    const parentId = bom.source_template
    if (parentId && byId.has(parentId)) {
      const siblings = childrenByParent.get(parentId) || []
      siblings.push(bom)
      childrenByParent.set(parentId, siblings)
      continue
    }
    roots.push(bom)
  }

  const toNode = (bom: BomItem): SeriesTreeNode => ({
    bom,
    children: sortSeriesBoms(childrenByParent.get(bom.id) || []).map(toNode),
  })

  return sortSeriesBoms(roots).map(toNode)
}

const lineBadge = (line: BomRow) => {
  if (line.source_type === "manual") return "Manual"
  const snapshot = line.import_snapshot || {}
  const changed =
    String((snapshot as Record<string, unknown>).value ?? "") !== String(line.value ?? "") ||
    String((snapshot as Record<string, unknown>).footprint ?? "") !== String(line.footprint ?? "") ||
    String((snapshot as Record<string, unknown>).bom_description ?? "") !== String(line.bom_description ?? "") ||
    String((snapshot as Record<string, unknown>).datasheet ?? "") !== String(line.datasheet ?? "") ||
    Boolean((snapshot as Record<string, unknown>).dnp) !== Boolean(line.dnp) ||
    Boolean((snapshot as Record<string, unknown>).exclude_from_bom) !== Boolean(line.exclude_from_bom)
  return changed ? "Modified" : "Imported"
}

const toNumber = (value: string | number | null | undefined) => {
  if (value == null) return 0
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** Stock currently booked out by these scans; a returned placement reports 0. */
const deductedOf = (scans: BomRowScan[] | null | undefined) =>
  (scans || []).reduce((sum, scan) => sum + toNumber(scan.stock_deducted), 0)

/** Report the immediate warehouse deduction a PLACED scan made, and warn when a bag went negative. */
const reportScanStock = (stock: ScanStockInfo | undefined, fallback = "Scan saved.") => {
  if (!stock) {
    toast.success(fallback)
    return
  }
  const bag = stock.packet_serial || "bag"
  let message = `Placed ${formatQty(stock.deducted)} pcs — deducted from ${bag}, ${formatQty(stock.packet_count_after)} left`
  if (stock.correction) {
    message +=
      stock.correction < 0
        ? ` (counted: ${formatQty(-stock.correction)} fewer than expected, stock adjusted)`
        : ` (counted: ${formatQty(stock.correction)} more than expected, stock adjusted)`
  }
  if (stock.negative) {
    toast.error(`${message} (bag is now negative)`)
  } else {
    toast.success(message)
  }
}

const priceFormatter = new Intl.NumberFormat("cs-CZ", { style: "currency", currency: "CZK", maximumFractionDigits: 4 })
const formatPrice = (value: number) => priceFormatter.format(value)

const formatQty = (value: number) => {
  if (!Number.isFinite(value)) return "0"
  if (Math.abs(value - Math.round(value)) < 0.000001) {
    return String(Math.round(value))
  }
  return value.toFixed(2).replace(/\.?0+$/, "")
}

const serializeBooleanMap = (refs: Record<string, boolean>) =>
  Object.keys(refs)
    .sort()
    .map((ref) => `${ref}:${refs[ref] ? "1" : "0"}`)
    .join("|")

type ProgressSegments = {
  needed: number
  sourcedSegment: number
  placedSegment: number
  emptySegment: number
  sourcedOverflow: number
  placedOverflow: number
  sourcedPct: number
  placedPct: number
  emptyPct: number
}

const buildProgressSegments = (neededRaw: number, sourcedRaw: number, placedRaw: number): ProgressSegments => {
  const needed = Math.max(0, neededRaw)
  if (needed <= 0) {
    return {
      needed: 0,
      sourcedSegment: 0,
      placedSegment: 0,
      emptySegment: 0,
      sourcedOverflow: Math.max(sourcedRaw, 0),
      placedOverflow: Math.max(placedRaw, 0),
      sourcedPct: 0,
      placedPct: 0,
      emptyPct: 0,
    }
  }

  const placedSegment = Math.min(Math.max(placedRaw, 0), needed)
  const sourcedOnly = Math.max(sourcedRaw - placedRaw, 0)
  const sourcedSegment = Math.min(sourcedOnly, Math.max(needed - placedSegment, 0))
  const emptySegment = Math.max(needed - placedSegment - sourcedSegment, 0)
  const sourcedOverflow = Math.max(sourcedRaw - needed, 0)
  const placedOverflow = Math.max(placedRaw - needed, 0)

  return {
    needed,
    sourcedSegment,
    placedSegment,
    emptySegment,
    sourcedOverflow,
    placedOverflow,
    sourcedPct: (sourcedSegment / needed) * 100,
    placedPct: (placedSegment / needed) * 100,
    emptyPct: (emptySegment / needed) * 100,
  }
}

/**
 * One colored slice of the assembly progress bar. When `otherPct` is a positive portion of
 * `totalPct`, that trailing slice gets a diagonal hatch overlay — quantity belonging to the
 * PCB side not currently selected in the side filter.
 */
function BarSegment({ colorClass, totalPct, otherPct = 0 }: { colorClass: string; totalPct: number; otherPct?: number }) {
  if (totalPct <= 0) return null
  const otherShare = totalPct > 0 ? Math.min(100, (otherPct / totalPct) * 100) : 0
  return (
    <div className={cn("relative h-full overflow-hidden", colorClass)} style={{ width: `${totalPct}%` }}>
      {otherShare > 0 ? (
        <div
          className="absolute inset-y-0 right-0"
          style={{
            width: `${otherShare}%`,
            backgroundImage:
              "repeating-linear-gradient(45deg, rgba(0,0,0,0.32) 0px, rgba(0,0,0,0.32) 3px, transparent 3px, transparent 6px)",
          }}
          title="Other side"
        />
      ) : null}
    </div>
  )
}

/** Need / sourced / placed counters with the two-colour progress bar, shared by the table and tree views. */
function LineProgress({ row }: { row: ScannerRow }) {
  const segments = buildProgressSegments(toNumber(row.needed), toNumber(row.sourced), toNumber(row.placed))
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 leading-tight">
        <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
          Per product: {toNumber(row.qty_per_board)}
        </span>
        <span className="text-[11px] text-muted-foreground">
          Need: <span className="font-medium text-foreground">{toNumber(row.needed)}</span>
        </span>
        <span className="text-[11px] text-amber-700">
          Sourced: <span className="font-medium">{toNumber(row.sourced)}</span>
        </span>
        <span className="text-[11px] text-emerald-700">
          Placed: <span className="font-medium">{toNumber(row.placed)}</span>
        </span>
      </div>
      <div className="mt-1 flex items-center gap-1.5">
        <div className="flex h-1.5 w-full flex-1 overflow-hidden rounded-full bg-muted">
          <div className="bg-amber-400" style={{ width: `${segments.sourcedPct}%` }} />
          <div className="bg-emerald-500" style={{ width: `${segments.placedPct}%` }} />
          <div className="bg-muted" style={{ width: `${segments.emptyPct}%` }} />
        </div>
        {segments.sourcedOverflow > 0 ? (
          <span className="inline-flex rounded border border-amber-300 bg-amber-100 px-1 py-0.5 text-[10px] font-medium text-amber-800">
            (+{formatQty(segments.sourcedOverflow)})
          </span>
        ) : null}
        {segments.placedOverflow > 0 ? (
          <span className="inline-flex rounded border border-emerald-300 bg-emerald-100 px-1 py-0.5 text-[10px] font-medium text-emerald-800">
            (+{formatQty(segments.placedOverflow)})
          </span>
        ) : null}
      </div>
    </>
  )
}

/** Source / Place / Change actions of a production line. */
function LineActionButtons({
  disabled,
  onSource,
  onPlace,
  onChange,
}: {
  disabled: boolean
  onSource: () => void
  onPlace: () => void
  onChange: () => void
}) {
  const segment =
    "inline-flex h-6 items-center gap-1 px-1.5 text-[10px] font-medium transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50"
  return (
    <div className="inline-flex shrink-0 divide-x divide-border overflow-hidden rounded-md border border-border bg-background" role="group">
      <button type="button" className={segment} disabled={disabled} title="Source parts from a bag" onClick={onSource}>
        <PackageOpen className="h-3 w-3" />
        Source
      </button>
      <button type="button" className={segment} disabled={disabled} title="Place parts from a bag" onClick={onPlace}>
        <PackageCheck className="h-3 w-3" />
        Place
      </button>
      <button type="button" className={segment} disabled={disabled} title="Change the linked component" onClick={onChange}>
        <Link2 className="h-3 w-3" />
        Change
      </button>
    </div>
  )
}

/** How lines that are already done (in the current scanner mode) are shown in the production views. */
type PlacedRowsMode = "inline" | "end" | "hidden"

/**
 * A line counts as done once everything it needs has been handled in the current scanner mode:
 * sourced in Source mode, placed in Find and Place mode.
 */
const isLineDone = (row: Pick<ScannerRow, "needed" | "sourced" | "placed"> | undefined, mode: ScanMode) => {
  if (!row) return false
  const needed = toNumber(row.needed)
  if (needed <= 0) return false
  return toNumber(mode === "SOURCED" ? row.sourced : row.placed) >= needed
}

/** In Source mode: take whole bags out to a work bin, or count out exact pieces. */
type SourceKind = "packets" | "count"

/** Lines ticked off by hand. Kept only in this browser (localStorage), never sent to the server. */
const checkedLinesStorageKey = (bomId: string) => `ni.production.checkedLines.${bomId}`

const readCheckedLines = (bomId: string | null | undefined): Set<string> => {
  if (!bomId) return new Set()
  try {
    const raw = window.localStorage.getItem(checkedLinesStorageKey(bomId))
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [])
  } catch {
    return new Set()
  }
}

const writeCheckedLines = (bomId: string, ids: Set<string>) => {
  try {
    if (ids.size === 0) window.localStorage.removeItem(checkedLinesStorageKey(bomId))
    else window.localStorage.setItem(checkedLinesStorageKey(bomId), JSON.stringify([...ids]))
  } catch {
    // Not persisted — the ticks still apply until the page is reloaded.
  }
}

/** All BOM line ids a (possibly grouped) production row stands for. */
const lineIdsOf = (row: Pick<ScannerRow, "id" | "_groupedLineIds">) => [row.id, ...(row._groupedLineIds || [])]

type StockLocation = AvailabilityRow["locations"][number]

/** Location path without the leading warehouse part, which is the same for every chip. */
const relativeLocationPath = (path: string, warehousePath: string | null | undefined) => {
  if (warehousePath && path.startsWith(`${warehousePath}/`)) return path.slice(warehousePath.length + 1)
  return path
}

/**
 * Compact list of the bags a line can be taken from in the BOM's warehouse — location plus
 * pieces in stock — so the operator knows where to go. Clicking a chip opens the scan action
 * for that bag.
 */
function StockLocationChips({
  locations,
  warehousePath,
  disabled,
  onPick,
}: {
  locations: StockLocation[]
  warehousePath: string | null
  disabled: boolean
  onPick: (location: StockLocation) => void
}) {
  if (locations.length === 0) {
    return (
      <div className="flex items-center gap-1.5 px-2 text-[11px] text-amber-700">
        <MapPin className="h-3 w-3 shrink-0" />
        Not in stock in this warehouse.
      </div>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-1 px-2">
      <MapPin className="h-3 w-3 shrink-0 text-muted-foreground" aria-label="Stock locations" />
      {locations.map((location) => (
        <button
          key={location.packet_id}
          type="button"
          disabled={disabled}
          onClick={() => onPick(location)}
          title={`${location.location} — ${formatQty(location.quantity)} pcs. Click to source or place from this bag.`}
          className={cn(
            "inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] leading-tight transition-colors hover:bg-accent disabled:pointer-events-none",
            location.in_home ? "border-sky-300 bg-sky-50 text-sky-900" : "border-border bg-background",
          )}
        >
          <span className="truncate">{relativeLocationPath(location.location, warehousePath)}</span>
          <span className="shrink-0 font-medium tabular-nums text-muted-foreground">{formatQty(location.quantity)}</span>
        </button>
      ))}
    </div>
  )
}

type LocationPacketItem = {
  lineId: string
  componentId: string | null
  componentName: string | null
  packetId: string
  quantity: number
}

function buildPacketsByLocation(availabilityByLineId: Map<string, AvailabilityRow>): Map<string, LocationPacketItem[]> {
  const map = new Map<string, LocationPacketItem[]>()
  availabilityByLineId.forEach((row) => {
    ;(row.locations || []).forEach((loc) => {
      const items = map.get(loc.location) || []
      items.push({
        lineId: row.id,
        componentId: row.linked_component || null,
        componentName: row.linked_component_name || null,
        packetId: loc.packet_id,
        quantity: loc.quantity,
      })
      map.set(loc.location, items)
    })
  })
  return map
}

/**
 * Warehouse location tree, same shape as the Locations page, but with each node showing the
 * packets (bags) stocked there that are actually usable for this BOM — i.e. everything the
 * availability check already resolved for a linked component, listed like the main component
 * table's rows (component link + quantity + packet reference).
 */
function LocationsTreeView({
  locations,
  availabilityByLineId,
  findScannerRow,
  highlightInIbom,
  openScanAction,
  onChangeComponent,
  disabled,
  placedRowsMode,
  doneMode,
}: {
  locations: LocationNode[]
  availabilityByLineId: Map<string, AvailabilityRow>
  findScannerRow: (lineId: string) => ScannerRow | undefined
  highlightInIbom: (ref: string) => void
  openScanAction: (lineId: string, barcode: string, scannedPacketId?: string | null, operation?: "SOURCED" | "PLACED") => void
  onChangeComponent: (row: ScannerRow) => void
  disabled: boolean
  placedRowsMode: PlacedRowsMode
  doneMode: ScanMode
}) {
  const packetsByLocation = useMemo(() => {
    const raw = buildPacketsByLocation(availabilityByLineId)
    if (placedRowsMode === "inline") return raw
    const map = new Map<string, LocationPacketItem[]>()
    raw.forEach((items, path) => {
      const open = items.filter((item) => !isLineDone(findScannerRow(item.lineId), doneMode))
      if (placedRowsMode === "hidden") {
        if (open.length > 0) map.set(path, open)
        return
      }
      map.set(path, [...open, ...items.filter((item) => isLineDone(findScannerRow(item.lineId), doneMode))])
    })
    return map
  }, [availabilityByLineId, doneMode, findScannerRow, placedRowsMode])
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set())

  // Per node: does its subtree hold any bag, and any bag whose line still needs placing?
  const nodeStats = useMemo(() => {
    const stats = new Map<string, { hasPackets: boolean; hasOpen: boolean }>()
    const visit = (node: LocationNode): { hasPackets: boolean; hasOpen: boolean } => {
      const items = packetsByLocation.get(node.full_path) || []
      let hasPackets = items.length > 0
      let hasOpen = items.some((item) => !isLineDone(findScannerRow(item.lineId), doneMode))
      ;(node.children || []).forEach((child) => {
        const childStats = visit(child)
        hasPackets ||= childStats.hasPackets
        hasOpen ||= childStats.hasOpen
      })
      const result = { hasPackets, hasOpen }
      stats.set(node.id, result)
      return result
    }
    locations.forEach(visit)
    return stats
  }, [doneMode, findScannerRow, locations, packetsByLocation])

  const nodeHasPackets = useCallback((node: LocationNode) => Boolean(nodeStats.get(node.id)?.hasPackets), [nodeStats])

  /** With "at end", locations where everything is already placed sink below the rest. */
  const orderNodes = useCallback(
    (nodes: LocationNode[]) => {
      if (placedRowsMode !== "end") return nodes
      const open = nodes.filter((node) => nodeStats.get(node.id)?.hasOpen)
      const done = nodes.filter((node) => !nodeStats.get(node.id)?.hasOpen)
      return [...open, ...done]
    },
    [nodeStats, placedRowsMode],
  )

  const toggleCollapsed = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const renderNode = (node: LocationNode, depth: number): ReactNode => {
    if (!nodeHasPackets(node)) return null
    const items = packetsByLocation.get(node.full_path) || []
    const isCollapsed = collapsedIds.has(node.id)
    return (
      <div key={node.id}>
        <button
          type="button"
          className="flex w-full items-center gap-1.5 py-1 text-left text-xs font-medium hover:text-primary"
          style={{ paddingLeft: `${depth * 16}px` }}
          onClick={() => toggleCollapsed(node.id)}
        >
          {isCollapsed ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronUp className="h-3.5 w-3.5 shrink-0" />}
          <MapPin className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          {node.name}
          {items.length > 0 ? (
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
              {items.length} bag{items.length === 1 ? "" : "s"}
            </span>
          ) : null}
        </button>
        {!isCollapsed ? (
          <div>
            {items.map((item) => {
              const row = findScannerRow(item.lineId)
              const firstRef = row?.refs?.[0]
              const done = isLineDone(row, doneMode)
              return (
                <div
                  key={item.packetId}
                  className={cn(
                    "grid grid-cols-1 items-center gap-x-4 gap-y-1.5 border-b border-border/40 py-1.5 pr-1 text-xs last:border-b-0 md:grid-cols-[minmax(0,1fr)_minmax(220px,1.2fr)_auto]",
                    done && "bg-emerald-50/40 text-muted-foreground opacity-60 hover:opacity-100",
                  )}
                  style={{ paddingLeft: `${depth * 16 + 22}px` }}
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
                    {item.componentId ? (
                      <Link to={`/store/component/${item.componentId}`} className="text-primary hover:underline">
                        {item.componentName || item.componentId}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">Unlinked</span>
                    )}
                    <span className="text-muted-foreground">×{formatQty(item.quantity)}</span>
                    <PacketRef packetId={item.packetId} className="text-[11px] text-muted-foreground" />
                  </div>
                  <div>{row ? <LineProgress row={row} /> : null}</div>
                  <div className="flex shrink-0 items-center gap-1 md:justify-end">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      disabled={!firstRef}
                      title="Show in iBOM"
                      onClick={() => firstRef && highlightInIbom(firstRef)}
                    >
                      <Crosshair className="h-3.5 w-3.5" />
                    </Button>
                    <LineActionButtons
                      disabled={disabled || !row}
                      onSource={() => openScanAction(item.lineId, item.packetId, item.packetId, "SOURCED")}
                      onPlace={() => openScanAction(item.lineId, item.packetId, item.packetId, "PLACED")}
                      onChange={() => row && onChangeComponent(row)}
                    />
                  </div>
                </div>
              )
            })}
            {orderNodes(node.children || []).map((child) => renderNode(child, depth + 1))}
          </div>
        ) : null}
      </div>
    )
  }

  const rendered = orderNodes(locations).map((node) => renderNode(node, 0)).filter(Boolean)

  return (
    <div className="rounded-lg border border-border/70 p-2">
      {rendered.length > 0 ? (
        rendered
      ) : (
        <p className="p-2 text-xs text-muted-foreground">
          {placedRowsMode === "hidden"
            ? `No stocked bags left for lines that still need ${doneMode === "SOURCED" ? "sourcing" : "placing"}.`
            : "No stocked bags match this BOM’s linked components."}
        </p>
      )}
    </div>
  )
}

const flattenFolders = (nodes: FolderNode[], depth = 0): Array<{ id: string; label: string }> => {
  const rows: Array<{ id: string; label: string }> = []
  nodes.forEach((node) => {
    rows.push({ id: node.id, label: `${"  ".repeat(depth)}${node.name}` })
    if (node.children?.length) {
      rows.push(...flattenFolders(node.children, depth + 1))
    }
  })
  return rows
}

type ImportSourceRowProps = {
  urlValue: string
  onUrlChange: (value: string) => void
  urlPlaceholder: string
  onImportUrl: () => void
  importUrlTitle: string
  onImportFile: (file: File) => void
  fileAccept: string
  fileTitle: string
  disabled?: boolean
  pending?: boolean
  pendingLabel?: string
  onReimport?: () => void
  reimportDisabled?: boolean
  reimportTitle?: string
  children?: ReactNode
}

/** One consistent "import from URL or from file" row, shared by the netlist and iBOM sections. */
function ImportSourceRow({
  urlValue,
  onUrlChange,
  urlPlaceholder,
  onImportUrl,
  importUrlTitle,
  onImportFile,
  fileAccept,
  fileTitle,
  disabled = false,
  pending = false,
  pendingLabel,
  onReimport,
  reimportDisabled = false,
  reimportTitle,
  children,
}: ImportSourceRowProps) {
  const locked = disabled || pending
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex min-w-0 flex-1 basis-72 items-stretch">
          <Input
            className="h-8 min-w-0 flex-1 rounded-r-none"
            placeholder={urlPlaceholder}
            value={urlValue}
            onChange={(e) => onUrlChange(e.target.value)}
            disabled={locked}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 rounded-l-none border-l-0 px-2.5"
            title={importUrlTitle}
            aria-label={importUrlTitle}
            disabled={locked || !urlValue.trim()}
            onClick={onImportUrl}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          </Button>
        </div>
        {onReimport ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 px-2.5"
            title={reimportTitle}
            aria-label={reimportTitle}
            disabled={locked || reimportDisabled}
            onClick={onReimport}
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
        ) : null}
        <label
          className={cn(
            "inline-flex h-8 items-center gap-1.5 rounded-md border border-input px-2.5 text-sm",
            locked ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-accent",
          )}
          title={fileTitle}
        >
          <input
            type="file"
            accept={fileAccept}
            className="hidden"
            disabled={locked}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0]
              e.currentTarget.value = ""
              if (file) onImportFile(file)
            }}
          />
          <Upload className="h-4 w-4" />
          Import file
        </label>
        {children}
      </div>
      {pending ? (
        <div className="space-y-1">
          <div className="h-0.5 w-full overflow-hidden rounded-full bg-muted ni-indeterminate" />
          <p className="text-xs text-muted-foreground">{pendingLabel || "Working…"}</p>
        </div>
      ) : null}
    </div>
  )
}

/** One icon button inside a BOM row's action group. */
/** Small value with an explanatory tooltip, used in the BOM stock cell. */
function StockTip({ tip, children }: { tip: ReactNode; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-help">{children}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-xs">{tip}</TooltipContent>
    </Tooltip>
  )
}

function BomLineAction({
  title,
  onClick,
  disabled,
  active = false,
  destructive = false,
  children,
}: {
  title: string
  onClick: () => void
  disabled?: boolean
  active?: boolean
  destructive?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex h-7 w-7 items-center justify-center border-r border-input last:border-r-0",
        "first:rounded-l-[5px] last:rounded-r-[5px] hover:bg-accent",
        "disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent",
        active && "bg-amber-100 text-amber-700",
        destructive && "text-rose-700",
      )}
    >
      {children}
    </button>
  )
}

/** How BOM rows are grouped: one row per reference, per identical line, or per linked component. */
type GroupingMode = "line" | "grouped" | "component"

type ProductionPageProps = {
  mode?: "overview" | "bom"
}

export function ProductionPage({ mode = "overview" }: ProductionPageProps) {
  const { productId: routeProductId, bomId, tab } = useParams<{ productId: string; bomId: string; tab: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const isBomView = mode === "bom"

  const activeTab: TabKey = TAB_KEYS.includes(tab as TabKey) ? (tab as TabKey) : "overview"
  const goToTab = useCallback(
    (next: TabKey, options?: { replace?: boolean }) => {
      if (!bomId) return
      navigate(`/production/bom/${bomId}/${next}`, { replace: options?.replace })
    },
    [bomId, navigate],
  )
  // DNP and BOM-excluded rows are always read together, so one toggle drives both.
  const [showHiddenRows, setShowHiddenRows] = useState(false)
  const hideDnp = !showHiddenRows
  const hideExcluded = !showHiddenRows
  const [groupingMode, setGroupingMode] = useState<GroupingMode>("grouped")
  const groupedView = groupingMode !== "line"
  const groupByComponent = groupingMode === "component"
  const [autoSyncIbomCompletion, setAutoSyncIbomCompletion] = useState(true)
  const [followIbomHover, setFollowIbomHover] = useState(true)
  const [importMode, setImportMode] = useState<"replace" | "merge">("replace")
  const [sourceUrlInput, setSourceUrlInput] = useState("")
  const [ibomUrlInput, setIbomUrlInput] = useState("")
  const [scannerMode, setScannerMode] = useState<ScanMode>("FIND")
  /** Source mode only: whole bags to a work bin ("packets") or exact pieces ("count"). */
  const [sourceKind, setSourceKind] = useState<SourceKind>("count")
  const [soundMuted, setSoundMuted] = useState(isScanSoundMuted)
  /** Last scan outcome, shown as a banner by the scan input and cleared after a few seconds. */
  const [scanNotice, setScanNotice] = useState<{ kind: "good" | "bad"; message: string; id: number } | null>(null)
  const [scanInput, setScanInput] = useState("")
  const [highlightedLineId, setHighlightedLineId] = useState<string | null>(null)
  const [newBomName, setNewBomName] = useState("")
  const [newBomQty, setNewBomQty] = useState("1")
  const [newBomDate, setNewBomDate] = useState("")
  const [seriesProductId, setSeriesProductId] = useState("")
  const [newProductName, setNewProductName] = useState("")
  const [newProductDescription, setNewProductDescription] = useState("")
  const [newProductFolder, setNewProductFolder] = useState("")
  const [newFolderName, setNewFolderName] = useState("")
  const [newFolderParent, setNewFolderParent] = useState("")
  const [newLineValue, setNewLineValue] = useState("")
  const [newLineFootprint, setNewLineFootprint] = useState("")
  const [newLineQty, setNewLineQty] = useState("1")
  const [requestTarget, setRequestTarget] = useState<{
    lineId: string
    componentId: string
    componentName: string
    quantity: number
    targetLocation: string | null
  } | null>(null)
  const [linkSheetOpen, setLinkSheetOpen] = useState(false)
  const [linkSheetTarget, setLinkSheetTarget] = useState<LinkSheetTarget | null>(null)
  const [refAssignTarget, setRefAssignTarget] = useState<RefAssignTarget | null>(null)
  const [packetSheetOpen, setPacketSheetOpen] = useState(false)
  const [packetSheetTarget, setPacketSheetTarget] = useState<PacketSheetTarget | null>(null)
  const [showBomDetails, setShowBomDetails] = useState(false)
  const [showCreateFolder, setShowCreateFolder] = useState(false)
  const [showCreateProduction, setShowCreateProduction] = useState(false)
  const [showCreateSeries, setShowCreateSeries] = useState(false)
  const [ibomPanelOpen, setIbomPanelOpen] = useState(false)
  const [ibomSectionOpen, setIbomSectionOpen] = useState(false)
  const [quickPlaceQtyByScan, setQuickPlaceQtyByScan] = useState<Record<string, string>>({})
  const [scanActionTarget, setScanActionTarget] = useState<ScanActionTarget | null>(null)
  const [pendingNotInBomConfirmation, setPendingNotInBomConfirmation] = useState<PendingNotInBomConfirmation | null>(null)
  const scanInputRef = useRef<HTMLInputElement>(null)
  const lastScannerEventRef = useRef<{ text: string; ts: number } | null>(null)
  const lastScannerSourceRef = useRef<ScanSourceContext | null>(null)
  const scannerRowRefs = useRef<Record<string, HTMLTableRowElement | null>>({})
  const lastHoveredIbomLineRef = useRef<string | null>(null)
  const lastIbomCompletionSyncRef = useRef<string>("")

  const { data: folders = [], isLoading: foldersLoading } = useQuery<FolderNode[]>({
    queryKey: ["production-folders-tree"],
    queryFn: () => apiFetch<FolderNode[]>("/api/v1/production/folders/tree/"),
  })

  const { data: productsRaw, isLoading: productsLoading } = useQuery<ProductListItem[] | Paginated<ProductListItem>>({
    queryKey: ["production-products"],
    queryFn: () => apiFetch<ProductListItem[] | Paginated<ProductListItem>>("/api/v1/production/productions/?page_size=1000"),
  })

  const products = unwrap(productsRaw)

  // The BOM URL no longer carries the production id; it comes from the BOM itself.
  const { data: bomDetail, isLoading: bomDetailLoading } = useQuery<BomItem>({
    queryKey: ["production-bom", bomId],
    queryFn: () => apiFetch<BomItem>(`/api/v1/production/templates/${bomId}/`),
    enabled: isBomView && !!bomId,
  })

  const productId = isBomView ? bomDetail?.production : routeProductId

  useEffect(() => {
    if (!isBomView && !routeProductId && products.length > 0) {
      const lastProductId = readLastProductId()
      const target = products.find((product) => product.id === lastProductId) ?? products[0]
      navigate(`/production/${target.id}`, { replace: true })
    }
  }, [isBomView, routeProductId, products, navigate])

  useEffect(() => {
    if (productId) rememberLastProductId(productId)
  }, [productId])

  // Coming back from a BOM remounts the page; bring the selected product row into view.
  useEffect(() => {
    if (isBomView || !productId || products.length === 0) return
    const frame = requestAnimationFrame(() => {
      document
        .querySelector(`[data-production-id="${productId}"]`)
        ?.scrollIntoView({ block: "nearest" })
    })
    return () => cancelAnimationFrame(frame)
  }, [isBomView, productId, products.length])

  useEffect(() => {
    if (productId) {
      setSeriesProductId(productId)
      return
    }
    if (!seriesProductId && products.length > 0) {
      setSeriesProductId(products[0].id)
    }
  }, [productId, products, seriesProductId])

  const { data: productDetail, isLoading: productDetailLoading } = useQuery<ProductDetail>({
    queryKey: ["production-product", productId],
    queryFn: () => apiFetch<ProductDetail>(`/api/v1/production/productions/${productId}/`),
    enabled: !!productId,
  })

  const seriesTree = useMemo(() => buildSeriesTree(productDetail?.templates || []), [productDetail?.templates])

  const selectedBomFromProduct = useMemo(() => {
    if (!bomId || !productDetail) return null
    return productDetail.templates.find((item) => item.id === bomId) || null
  }, [bomId, productDetail])

  const selectedBom = bomDetail || selectedBomFromProduct
  const isTemplateSeries = selectedBom?.series_kind === "template"
  const { data: me } = useMe()
  const isProductionAdmin = hasAreaLevel(me, "production", "admin")
  const bomClosed = isBomClosed(selectedBom?.status)
  const canEditBomHeader = !bomClosed || isProductionAdmin
  const selectedBomComponents = useMemo(() => {
    return Array.isArray(selectedBom?.components) ? selectedBom.components : []
  }, [selectedBom?.components])
  const canImportNetlist = isTemplateSeries || selectedBomComponents.length === 0
  const resolvedSourceUrl = useMemo(() => {
    return (sourceUrlInput.trim() || selectedBom?.source_url?.trim() || "")
  }, [selectedBom?.source_url, sourceUrlInput])
  /**
   * Stored iBOMs are opened through the API, which injects the current NI bridge on the fly —
   * so every board runs the deployed bridge without rewriting stored files. A BOM with only an
   * external URL (no stored copy) is shown as is.
   */
  const ibomViewUrl = useMemo(() => {
    if (selectedBom?.ibom_file_url && selectedBom.id) return `/api/v1/production/templates/${selectedBom.id}/ibom-view/`
    return toSameOriginS3Url(selectedBom?.ibom_url || null)
  }, [selectedBom?.ibom_file_url, selectedBom?.ibom_url, selectedBom?.id])

  const {
    highlightInIbom,
    sendBarcodeScan,
    syncIbomState,
    ibomConnected,
    highlightedRefs,
    sideByRef,
    unpinIbom,
    pinnedRef: ibomPinnedRef,
    validation: ibomValidation,
  } = useIbomBridge(isBomView && bomId ? bomId : null)
  /**
   * Lock iBOM on the scanned part: until the next scan (or an unlock) mouse hover here or in
   * iBOM, data refreshes and other highlights no longer move it to another component.
   */
  const [lockIbomToScan, setLockIbomToScan] = useState(true)
  /** Deliberate "show this in iBOM" (click on a ref, crosshair) — re-pins when the lock is on. */
  const pointIbomTo = useCallback(
    (ref: string) => highlightInIbom(ref, { pin: lockIbomToScan }),
    [highlightInIbom, lockIbomToScan],
  )

  /** Built when used, so it carries the current access token (it also authenticates the page). */
  const buildIbomUrl = useCallback(() => {
    if (!ibomViewUrl) return null
    const url = new URL(ibomViewUrl, window.location.origin)
    const client = getRealtimeClient()
    const sid = client.getStationId()
    const tok = tokenStorage.getToken()
    if (sid) url.searchParams.set("station_id", sid)
    if (tok) url.searchParams.set("token", tok)
    url.searchParams.set("api_host", window.location.host)
    if (bomId) url.searchParams.set("template_id", bomId)
    return url.toString()
  }, [ibomViewUrl, bomId])
  // Recomputed whenever the side panel opens, so a reopened iframe gets a fresh token.
  const ibomIframeSrc = useMemo(() => buildIbomUrl(), [buildIbomUrl, ibomPanelOpen])
  const openIbomInNewTab = useCallback(() => {
    const href = buildIbomUrl()
    if (!href) return
    // One synthetic link click opens exactly one tab. (window.open with "noopener" always
    // returns null, so the previous "about:blank first, fall back on null" path opened a blank
    // tab *and* the real one.)
    const link = document.createElement("a")
    link.href = href
    link.target = "_blank"
    link.rel = "noopener noreferrer"
    link.style.display = "none"
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }, [buildIbomUrl])
  const headerSeriesDate = useMemo(() => {
    if (!selectedBom?.created_at) return null
    const date = new Date(selectedBom.created_at)
    if (Number.isNaN(date.getTime())) return null
    return date.toLocaleDateString()
  }, [selectedBom?.created_at])

  const { data: availabilityData } = useQuery<AvailabilityResponse>({
    queryKey: ["production-availability", bomId],
    queryFn: () => apiFetch<AvailabilityResponse>(`/api/v1/production/templates/${bomId}/availability/`),
    enabled: isBomView && !!bomId,
  })

  const { data: locationsTree } = useQuery<LocationNode[]>({
    queryKey: ["locations-tree"],
    queryFn: () => apiFetch<LocationNode[]>("/api/v1/store/location/tree/"),
    enabled: isBomView,
    staleTime: 5 * 60 * 1000,
  })



  useEffect(() => {
    if (!selectedBom) {
      setSourceUrlInput("")
      setIbomUrlInput("")
      setQuickPlaceQtyByScan({})
      return
    }
    setSourceUrlInput(selectedBom.source_url || "")
    setIbomUrlInput(selectedBom.ibom_url || "")
    setQuickPlaceQtyByScan({})
  }, [selectedBom?.id, selectedBomComponents])

  useEffect(() => {
    if (activeTab === "production") {
      const handle = window.setTimeout(() => {
        scanInputRef.current?.focus()
      }, 80)
      return () => window.clearTimeout(handle)
    }
    return undefined
  }, [activeTab, scannerMode, selectedBom?.id])

  useEffect(() => {
    if (isBomView) {
      setShowBomDetails(false)
    }
  }, [isBomView, bomId])

  // Give every section a canonical URL: a bare /bom/<id> and an unknown segment land on "overview".
  useEffect(() => {
    if (!isBomView) return
    if (!TAB_KEYS.includes(tab as TabKey)) {
      goToTab("overview", { replace: true })
    }
  }, [goToTab, isBomView, tab])

  useEffect(() => {
    if (isTemplateSeries && (activeTab === "production" || activeTab === "finalize")) {
      goToTab("bom", { replace: true })
    }
  }, [activeTab, goToTab, isTemplateSeries])

  const updateProductMutation = useMutation({
    mutationFn: (payload: Partial<ProductDetail>) =>
      apiFetch(`/api/v1/production/productions/${productId}/`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-products"] })
      queryClient.invalidateQueries({ queryKey: ["production-product", productId] })
      toast.success("Product updated.")
    },
    onError: () => toast.error("Failed to update product."),
  })

  const createProductMutation = useMutation({
    mutationFn: () =>
      apiFetch<ProductDetail>("/api/v1/production/productions/", {
        method: "POST",
        body: JSON.stringify({
          name: newProductName.trim(),
          description: newProductDescription.trim() || null,
          folder: newProductFolder,
        } satisfies ProductCreatePayload),
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ["production-products"] })
      queryClient.invalidateQueries({ queryKey: ["production-folders-tree"] })
      setNewProductName("")
      setNewProductDescription("")
      toast.success("Production created.")
      navigate(`/production/${created.id}`)
    },
    onError: () => toast.error("Failed to create production."),
  })

  const createFolderMutation = useMutation({
    mutationFn: () =>
      apiFetch<FolderNode>("/api/v1/production/folders/", {
        method: "POST",
        body: JSON.stringify({
          name: newFolderName.trim(),
          parent: newFolderParent || null,
        } satisfies FolderCreatePayload),
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ["production-folders-tree"] })
      setNewFolderName("")
      setNewFolderParent("")
      setNewProductFolder(created.id)
      toast.success("Folder created.")
    },
    onError: () => toast.error("Failed to create folder."),
  })

  const createBomMutation = useMutation({
    mutationFn: ({ productionId }: { productionId: string }) =>
      apiFetch<BomItem>("/api/v1/production/templates/", {
        method: "POST",
        body: JSON.stringify({
          production: productionId,
          name: newBomName.trim() || "New BOM",
          description: "",
          status: "draft",
          qty_planned: Math.max(1, Number(newBomQty) || 1),
          planned_date: newBomDate || null,
        }),
      }),
    onSuccess: (created, variables) => {
      queryClient.invalidateQueries({ queryKey: ["production-product", variables.productionId] })
      setNewBomName("")
      setNewBomQty("1")
      setNewBomDate("")
      toast.success("BOM created.")
      navigate(`/production/bom/${created.id}`)
    },
    onError: () => toast.error("Failed to create BOM."),
  })

  const duplicateBomMutation = useMutation({
    mutationFn: (targetBomId: string) =>
      apiFetch<BomItem>(`/api/v1/production/templates/${targetBomId}/duplicate/`, {
        method: "POST",
      }),
    onSuccess: (created, targetBomId) => {
      queryClient.invalidateQueries({ queryKey: ["production-product", productId] })
      const sourceBom = productDetail?.templates.find((item) => item.id === targetBomId)
      toast.success(
        sourceBom?.series_kind === "template" ? "Working series created from template." : "BOM duplicated.",
      )
      if (productId) {
        navigate(`/production/bom/${created.id}`)
      }
    },
    onError: () => toast.error("Failed to duplicate BOM."),
  })

  const lockBomMutation = useMutation({
    mutationFn: (targetBomId: string) =>
      apiFetch(`/api/v1/production/templates/${targetBomId}/lock/`, {
        method: "POST",
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-product", productId] })
      queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
      toast.success("BOM locked.")
    },
    onError: () => toast.error("Failed to lock BOM."),
  })

  const updateBomMutation = useMutation({
    mutationFn: (payload: Partial<BomItem>) =>
      apiFetch(`/api/v1/production/templates/${bomId}/`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
      queryClient.invalidateQueries({ queryKey: ["production-product", productId] })
      queryClient.invalidateQueries({ queryKey: bomSummaryQueryKey(bomId ?? "") })
      queryClient.invalidateQueries({ queryKey: ["notes"] })
      toast.success("BOM updated.")
    },
    onError: (error) =>
      toast.error((error as { data?: { error?: string } })?.data?.error || "Failed to update BOM."),
  })

  const updateLineMutation = useMutation({
    mutationFn: ({ lineId, payload }: { lineId: string; payload: Record<string, unknown> }) =>
      apiFetch(`/api/v1/production/template-components/${lineId}/`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
      queryClient.invalidateQueries({ queryKey: ["production-availability", bomId] })
    },
    onError: () => toast.error("Failed to update BOM line."),
  })

  const setComponentMutation = useMutation({
    mutationFn: ({ lineId, component, refs }: { lineId: string; component: string; refs?: string[] }) =>
      apiFetch<{ merged?: boolean }>(`/api/v1/production/template-components/${lineId}/set-component/`, {
        method: "POST",
        body: JSON.stringify({ component, ...(refs ? { refs } : {}) }),
      }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
      queryClient.invalidateQueries({ queryKey: ["production-availability", bomId] })
      toast.success(data?.merged ? "Component set and merged with existing line." : "Component updated.")
    },
    onError: () => toast.error("Failed to set component."),
  })

  const deleteLineMutation = useMutation({
    mutationFn: (lineId: string) =>
      apiFetch(`/api/v1/production/template-components/${lineId}/`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
      queryClient.invalidateQueries({ queryKey: ["production-availability", bomId] })
      toast.success("BOM line removed.")
    },
    onError: () => toast.error("Failed to remove BOM line."),
  })

  const invalidateReservation = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
    queryClient.invalidateQueries({ queryKey: ["production-availability", bomId] })
    queryClient.invalidateQueries({ queryKey: ["production-product", productId] })
  }, [queryClient, bomId, productId])

  const setStockWarehouseMutation = useMutation({
    mutationFn: (stockWarehouse: string) =>
      apiFetch<BomItem>(`/api/v1/production/templates/${bomId}/`, {
        method: "PATCH",
        body: JSON.stringify({ stock_warehouse: stockWarehouse }),
      }),
    onSuccess: (bom) => {
      invalidateReservation()
      toast.success(`BOM draws parts from ${bom.stock_warehouse_name || "the selected warehouse"}.`)
    },
    onError: () => toast.error("Failed to change the BOM warehouse."),
  })

  const reservationErrorMessage = (err: unknown, fallback: string) =>
    (err as { data?: { error?: string } } | null)?.data?.error || fallback

  const reserveBomMutation = useMutation({
    mutationFn: () =>
      apiFetch<BomItem>(`/api/v1/production/templates/${bomId}/reserve/`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
    onSuccess: (bom) => {
      invalidateReservation()
      toast.success(`BOM reserved in ${bom.stock_warehouse_name || "its warehouse"}.`)
    },
    onError: (err) => toast.error(reservationErrorMessage(err, "Failed to reserve BOM.")),
  })

  const unreserveBomMutation = useMutation({
    mutationFn: () =>
      apiFetch<BomItem>(`/api/v1/production/templates/${bomId}/unreserve/`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
    onSuccess: () => {
      invalidateReservation()
      toast.success("BOM unreserved.")
    },
    onError: (err) => toast.error(reservationErrorMessage(err, "Failed to unreserve BOM.")),
  })

  const addLineMutation = useMutation({
    mutationFn: () =>
      apiFetch("/api/v1/production/template-components/", {
        method: "POST",
        body: JSON.stringify({
          template: bomId,
          source_type: "manual",
          value: newLineValue.trim(),
          footprint: newLineFootprint.trim(),
          qty_per_board: Math.max(1, Number(newLineQty) || 1),
          dnp: false,
          refs: [],
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
      toast.success("Manual line added.")
      setNewLineValue("")
      setNewLineFootprint("")
      setNewLineQty("1")
    },
    onError: () => toast.error("Failed to add manual line."),
  })

  const handleImportSuccess = useCallback(
    (response?: { working_copy_id?: string }) => {
      queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
      queryClient.invalidateQueries({ queryKey: ["production-product", productId] })
      if (response?.working_copy_id) {
        toast.success("Template series created. Opening working series.")
        navigate(`/production/bom/${response.working_copy_id}`)
        return
      }
      toast.success("Netlist imported into template series.")
    },
    [bomId, navigate, productId, queryClient],
  )

  const importFileMutation = useMutation({
    mutationFn: async ({ file }: { file: File }) => {
      const data = new FormData()
      data.append("file", file)
      data.append("mode", importMode)
      if (sourceUrlInput.trim()) {
        data.append("source_url", sourceUrlInput.trim())
      }
      return apiFetch<{ working_copy_id?: string }>(`/api/v1/production/templates/${bomId}/import-bom/`, {
        method: "POST",
        body: data,
      })
    },
    onSuccess: handleImportSuccess,
    onError: () => toast.error("Netlist import failed."),
  })

  const importUrlMutation = useMutation({
    mutationFn: (sourceUrl?: string) =>
      apiFetch<{ changed?: boolean; message?: string; working_copy_id?: string }>(
        `/api/v1/production/templates/${bomId}/import-url/`,
        {
          method: "POST",
          body: JSON.stringify({ source_url: (sourceUrl || sourceUrlInput).trim(), mode: importMode }),
        },
      ),
    onSuccess: (response) => {
      if (response?.changed === false) {
        toast.success(response.message || "No changes detected")
        return
      }
      handleImportSuccess(response)
    },
    onError: () => toast.error("Import from URL failed."),
  })

  const reImportMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ changed?: boolean; message?: string }>(`/api/v1/production/templates/${bomId}/re-import/`, {
        method: "POST",
        body: JSON.stringify({ mode: importMode }),
      }),
    onSuccess: (response: { changed?: boolean; message?: string }) => {
      if (response?.changed === false) {
        toast.success(response.message || "No changes detected")
      } else {
        toast.success("BOM re-import completed.")
      }
      queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
      queryClient.invalidateQueries({ queryKey: ["production-product", productId] })
    },
    onError: () => toast.error("Re-import failed."),
  })

  const setIbomMutation = useMutation({
    // A URL is downloaded and hosted server-side, so never send both — the file wins when given.
    mutationFn: async ({ file }: { file: File | null }) => {
      const data = new FormData()
      if (file) {
        data.append("ibom_file", file)
      } else if (ibomUrlInput.trim()) {
        data.append("ibom_url", ibomUrlInput.trim())
      }
      return apiFetch(`/api/v1/production/templates/${bomId}/ibom/`, {
        method: "POST",
        body: data,
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
      toast.success("iBOM updated.")
    },
    onError: () => toast.error("Failed to update iBOM."),
  })

  const scanLookupMutation = useMutation({
    mutationFn: (payload: ScanRequestPayload) =>
      apiFetch<ScanResponse>(`/api/v1/production/templates/${bomId}/scan/`, {
        method: "POST",
        body: JSON.stringify({ ...payload, ...lastScannerSourceRef.current }),
      }),
  })

  const scanCommitMutation = useMutation({
    mutationFn: (payload: ScanRequestPayload) =>
      apiFetch<ScanResponse>(`/api/v1/production/templates/${bomId}/scan/`, {
        method: "POST",
        body: JSON.stringify({ ...payload, ...lastScannerSourceRef.current }),
      }),
  })

  const manualPacketMutation = useMutation({
    mutationFn: (payload: { mode: "SOURCED" | "PLACED"; barcode: string; line_id: string; qty: number }) =>
      apiFetch<ScanResponse>(`/api/v1/production/templates/${bomId}/scan/`, {
        method: "POST",
        body: JSON.stringify({ ...payload, ...lastScannerSourceRef.current }),
      }),
    onSuccess: (response: ScanResponse) => {
      if (response.line_id) {
        setHighlightedLineId(response.line_id)
      }
      reportScanStock(response.stock, "Progress saved.")
      queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
      queryClient.invalidateQueries({ queryKey: ["production-availability", bomId] })
    },
    onError: (error) => {
      const data = (error as { data?: unknown }).data as { error?: string } | undefined
      toast.error(data?.error || "Failed to save progress.")
    },
  })

  const removeScanMutation = useMutation({
    mutationFn: (scanId: string) =>
      apiFetch<{ success?: boolean; returned_qty?: number }>(`/api/v1/production/templates/${bomId}/remove-scan/`, {
        method: "POST",
        body: JSON.stringify({ scan_id: scanId }),
      }),
    onSuccess: (response) => {
      const returned = toNumber(response.returned_qty)
      toast.success(returned > 0 ? `Scan removed, ${formatQty(returned)} pcs returned to stock.` : "Scan removed.")
      queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
      queryClient.invalidateQueries({ queryKey: ["production-availability", bomId] })
    },
    onError: (error) => {
      const data = (error as { data?: unknown }).data as { error?: string } | undefined
      toast.error(data?.error || "Failed to remove scan.")
    },
  })

  const undoMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ success?: boolean; returned_qty?: number }>(`/api/v1/production/templates/${bomId}/undo-last-scan/`, {
        method: "POST",
      }),
    onSuccess: (response) => {
      const returned = toNumber(response.returned_qty)
      queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
      queryClient.invalidateQueries({ queryKey: ["production-availability", bomId] })
      toast.success(
        returned > 0 ? `Last scan undone, ${formatQty(returned)} pcs returned to stock.` : "Last scan undone.",
      )
    },
    onError: (error) => {
      const data = (error as { data?: unknown }).data as { error?: string } | undefined
      toast.error(data?.error || "Unable to undo scan.")
    },
  })

  const finalizeMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/production/templates/${bomId}/finalize/`, {
        method: "POST",
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
      queryClient.invalidateQueries({ queryKey: ["production-product", productId] })
      queryClient.invalidateQueries({ queryKey: ["production-availability", bomId] })
      toast.success("BOM finalized and locked.")
    },
    onError: (error) => {
      const data = (error as { data?: unknown }).data as { error?: string; details?: string[] } | undefined
      const details = Array.isArray(data?.details) ? data.details.join("; ") : data?.error
      toast.error(details ? `Finalize failed: ${details}` : "Finalize failed.")
    },
  })

  const printMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ print_queue_name?: string }>(`/api/v1/production/templates/${bomId}/print-a4/`, {
        method: "POST",
        body: JSON.stringify({ include_dnp: false }),
      }),
    onSuccess: (response) => {
      toast.success(`A4 document added to print queue${response?.print_queue_name ? `: ${response.print_queue_name}` : ""}.`)
    },
    onError: () => toast.error("Failed to enqueue A4 print document."),
  })

  const productsByFolder = useMemo(() => {
    const grouped = new Map<string, ProductionTreeItem[]>()
    products.forEach((product) => {
      if (!product.folder) return
      const list = grouped.get(product.folder) || []
      list.push({
        id: product.id,
        name: product.name,
        folder: product.folder,
        templates_count: product.templates_count,
        realizations_count: product.realizations_count,
      })
      grouped.set(product.folder, list)
    })
    grouped.forEach((list) => list.sort((a, b) => a.name.localeCompare(b.name)))
    return grouped
  }, [products])

  const flatFolderOptions = useMemo(() => flattenFolders(folders), [folders])

  const activeProductFolderId = useMemo(
    () => products.find((product) => product.id === productId)?.folder ?? null,
    [products, productId],
  )
  const { expandedIds: expandedFolderIds, toggle: toggleFolderExpand } = useProductionTreeState(
    folders,
    activeProductFolderId,
  )

  const productionTreeRows = useMemo(
    () => buildProductionTreeRows(folders, productsByFolder, expandedFolderIds),
    [folders, productsByFolder, expandedFolderIds],
  )

  const moveFolderMutation = useMutation({
    mutationFn: ({ folderId, parent }: { folderId: string; parent: string | null }) =>
      apiFetch(`/api/v1/production/folders/${folderId}/`, {
        method: "PATCH",
        body: JSON.stringify({ parent }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-folders-tree"] })
      toast.success("Folder moved.")
    },
    onError: () => toast.error("Failed to move folder."),
  })

  const renameFolderMutation = useMutation({
    mutationFn: ({ folderId, name }: { folderId: string; name: string }) =>
      apiFetch(`/api/v1/production/folders/${folderId}/`, {
        method: "PATCH",
        body: JSON.stringify({ name }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-folders-tree"] })
      toast.success("Folder renamed.")
    },
    onError: () => toast.error("Failed to rename folder."),
  })

  const deleteFolderMutation = useMutation({
    mutationFn: (folderId: string) => apiFetch(`/api/v1/production/folders/${folderId}/`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-folders-tree"] })
      toast.success("Folder deleted.")
    },
    onError: (error) => {
      const data = (error as { data?: unknown }).data as { error?: string } | undefined
      toast.error(data?.error || "Failed to delete folder.")
    },
  })

  const moveProductionMutation = useMutation({
    mutationFn: ({ productionId, folder }: { productionId: string; folder: string }) =>
      apiFetch(`/api/v1/production/productions/${productionId}/`, {
        method: "PATCH",
        body: JSON.stringify({ folder }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-products"] })
      toast.success("Production moved.")
    },
    onError: () => toast.error("Failed to move production."),
  })

  const renameProductionMutation = useMutation({
    mutationFn: ({ productionId, name }: { productionId: string; name: string }) =>
      apiFetch(`/api/v1/production/productions/${productionId}/`, {
        method: "PATCH",
        body: JSON.stringify({ name }),
      }),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["production-products"] })
      queryClient.invalidateQueries({ queryKey: ["production-product", variables.productionId] })
      toast.success("Production renamed.")
    },
    onError: () => toast.error("Failed to rename production."),
  })

  const deleteProductionMutation = useMutation({
    mutationFn: (productionIdToDelete: string) =>
      apiFetch(`/api/v1/production/productions/${productionIdToDelete}/`, { method: "DELETE" }),
    onSuccess: (_data, deletedId) => {
      queryClient.invalidateQueries({ queryKey: ["production-products"] })
      toast.success("Production deleted.")
      if (productId === deletedId) {
        navigate("/production")
      }
    },
    onError: (error) => {
      const data = (error as { data?: unknown }).data as { error?: string } | undefined
      toast.error(data?.error || "Failed to delete production.")
    },
  })

  const deleteBomMutation = useMutation({
    mutationFn: (targetBomId: string) => apiFetch(`/api/v1/production/templates/${targetBomId}/`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-product", productId] })
      toast.success("BOM series deleted.")
    },
    onError: (error) => {
      const data = (error as { data?: unknown }).data as { error?: string } | undefined
      toast.error(data?.error || "Failed to delete BOM series.")
    },
  })

  const handleRenameFolder = (folderId: string, name: string) => {
    renameFolderMutation.mutate({ folderId, name })
  }

  const handleDeleteFolder = (folderId: string) => {
    if (!window.confirm("Delete this empty folder?")) return
    deleteFolderMutation.mutate(folderId)
  }

  const handleRenameProduction = (renamedProductionId: string, name: string) => {
    renameProductionMutation.mutate({ productionId: renamedProductionId, name })
  }

  const handleDeleteProduction = (productionIdToDelete: string) => {
    if (!window.confirm("Delete this production? It has no BOM series.")) return
    deleteProductionMutation.mutate(productionIdToDelete)
  }

  const handleDeleteBom = (targetBomId: string) => {
    if (!window.confirm("Delete this BOM series? This cannot be undone.")) return
    deleteBomMutation.mutate(targetBomId)
  }

  const [blockedDropFolderIds, setBlockedDropFolderIds] = useState<Set<string>>(new Set())
  const [activeTreeDragId, setActiveTreeDragId] = useState<string | null>(null)
  const treeSensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }))

  const handleTreeDragStart = (event: DragStartEvent) => {
    const activeId = String(event.active.id)
    setActiveTreeDragId(activeId)
    if (!activeId.startsWith(FOLDER_DRAG_PREFIX)) return
    const draggedFolderId = activeId.slice(FOLDER_DRAG_PREFIX.length)
    const draggedNode = findFolderNode(folders, draggedFolderId)
    setBlockedDropFolderIds(draggedNode ? collectFolderAndDescendantIds(draggedNode) : new Set([draggedFolderId]))
  }

  const handleTreeDragEnd = (event: DragEndEvent) => {
    setBlockedDropFolderIds(new Set())
    setActiveTreeDragId(null)
    const { active, over } = event
    if (!over) return
    const activeId = String(active.id)
    const overId = String(over.id)

    if (activeId.startsWith(PRODUCTION_DRAG_PREFIX)) {
      if (!overId.startsWith(FOLDER_DRAG_PREFIX)) return
      const draggedProductionId = activeId.slice(PRODUCTION_DRAG_PREFIX.length)
      const targetFolderId = overId.slice(FOLDER_DRAG_PREFIX.length)
      const currentProduct = products.find((product) => product.id === draggedProductionId)
      if (!currentProduct || currentProduct.folder === targetFolderId) return
      moveProductionMutation.mutate({ productionId: draggedProductionId, folder: targetFolderId })
      return
    }

    if (activeId.startsWith(FOLDER_DRAG_PREFIX)) {
      const folderId = activeId.slice(FOLDER_DRAG_PREFIX.length)
      const targetParentId =
        overId === ROOT_DROP_ID ? null : overId.startsWith(FOLDER_DRAG_PREFIX) ? overId.slice(FOLDER_DRAG_PREFIX.length) : undefined
      if (targetParentId === undefined || targetParentId === folderId) return
      const currentParentId = findFolderParentId(folders, folderId)
      if (currentParentId === targetParentId) return
      moveFolderMutation.mutate({ folderId, parent: targetParentId })
    }
  }

  const handleTreeDragCancel = () => {
    setBlockedDropFolderIds(new Set())
    setActiveTreeDragId(null)
  }

  const activeTreeDragLabel = useMemo(() => {
    if (!activeTreeDragId) return null
    if (activeTreeDragId.startsWith(PRODUCTION_DRAG_PREFIX)) {
      const draggedProductionId = activeTreeDragId.slice(PRODUCTION_DRAG_PREFIX.length)
      const product = products.find((item) => item.id === draggedProductionId)
      return product ? { type: "production" as const, label: product.name } : null
    }
    if (activeTreeDragId.startsWith(FOLDER_DRAG_PREFIX)) {
      const draggedFolderId = activeTreeDragId.slice(FOLDER_DRAG_PREFIX.length)
      const folder = findFolderNode(folders, draggedFolderId)
      return folder ? { type: "folder" as const, label: folder.name } : null
    }
    return null
  }, [activeTreeDragId, products, folders])

  const groupedRows = useMemo(() => {
    if (!selectedBom) return []
    let rows = [...selectedBomComponents]
    if (hideDnp) {
      rows = rows.filter((line) => !line.dnp)
    }
    if (hideExcluded) {
      rows = rows.filter((line) => !line.exclude_from_bom)
    }

    if (groupByComponent) {
      const byComponent = new Map<string | null, BomRow[]>()
      for (const line of rows) {
        const key = line.component || null
        const group = byComponent.get(key) || []
        group.push(line)
        byComponent.set(key, group)
      }

      const aggregated: BomRow[] = []
      for (const [componentId, group] of byComponent.entries()) {
        if (!componentId || group.length === 1) {
          aggregated.push(...group)
          continue
        }

        const allRefs = group.flatMap((line) => line.refs || [])
        const refGroups = group.map((line) => line.ref_group).filter(Boolean) as string[]
        const allValues = new Set(group.map((line) => line.value).filter(Boolean))
        const allFootprints = new Set(group.map((line) => line.footprint).filter(Boolean))
        const allDescriptions = new Set(group.map((line) => line.bom_description).filter(Boolean))
        const allSources = new Set(group.map((line) => line.source_type))

        const qtyPerBoard = group.reduce((sum, line) => sum + toNumber(line.qty_per_board), 0)
        const neededTotal = group.reduce(
          (sum, line) =>
            sum +
            (line.qty_override_total != null
              ? toNumber(line.qty_override_total)
              : toNumber(line.qty_per_board) * toNumber(selectedBom.qty_planned)),
          0,
        )

        const first = group[0]
        aggregated.push({
          ...first,
          id: first.id,
          refs: [...new Set(allRefs)].sort(),
          ref_group: refGroups.join(", ") || null,
          qty_per_board: qtyPerBoard,
          qty_override_total: neededTotal,
          value: allValues.size === 1 ? first.value : [...allValues].join(", "),
          footprint: allFootprints.size === 1 ? first.footprint : [...allFootprints].join(", "),
          bom_description: allDescriptions.size === 1 ? first.bom_description : null,
          dnp: group.some((line) => line.dnp),
          exclude_from_bom: group.some((line) => line.exclude_from_bom),
          needs_review: group.some((line) => line.needs_review),
          source_type: allSources.size === 1 ? first.source_type : "manual",
          import_snapshot: first.import_snapshot,
          component_detail: first.component_detail,
          component_name: first.component_name,
          component_kicad_footprint: first.component_kicad_footprint,
          _grouped: true,
          _valueMismatch: allValues.size > 1,
          _footprintMismatch: allFootprints.size > 1,
          _bomDescriptionMismatch: allDescriptions.size > 1,
          _groupedLineIds: group.map((line) => line.id),
        } as BomRow)
      }

      aggregated.sort((a, b) => {
        const nameA = a.component_name || a.value || ""
        const nameB = b.component_name || b.value || ""
        return nameA.localeCompare(nameB)
      })
      return aggregated
    }

    rows.sort((a, b) => {
      const pa = `${a.footprint || ""}|${a.value || ""}|${a.ref_group || ""}`
      const pb = `${b.footprint || ""}|${b.value || ""}|${b.ref_group || ""}`
      return pa.localeCompare(pb)
    })
    return rows
  }, [selectedBom, selectedBomComponents, hideDnp, hideExcluded, groupByComponent])

  const ungroupedRows = useMemo(() => {
    return groupedRows.flatMap((line) => {
      if (!line.refs || line.refs.length === 0) {
        return [{ ...line, ref_single: line.ref_group || "-" }]
      }
      return [...line.refs].sort().map((ref) => ({ ...line, ref_single: ref }))
    }) as Array<BomRow & { ref_single: string }>
  }, [groupedRows])

  const availabilityByLineId = useMemo(() => {
    const map = new Map<string, AvailabilityRow>()
    ;(availabilityData?.rows || []).forEach((row) => {
      map.set(row.id, row)
    })
    return map
  }, [availabilityData?.rows])

  /** Pieces a line still has to request: short in the BOM's warehouse and not yet ordered. */
  const quantityToRequest = (row: AvailabilityRow | undefined) => {
    if (!row || row.dnp || !row.linked_component || !row.shortage) return 0
    const remaining = toNumber(row.remaining ?? row.needed_total)
    const ordered = toNumber(row.requested?.ordered_quantity ?? 0)
    const transferring = toNumber(row.requested?.transfer_quantity ?? 0)
    return Math.max(0, Math.ceil(remaining - toNumber(row.in_stock) - ordered - transferring - 1e-9))
  }

  /** Pieces worth moving here from the warehouse with the most free stock. */
  const quantityToTransfer = (row: AvailabilityRow | undefined) => {
    if (!row || row.dnp || !row.linked_component || !row.shortage || !(row.elsewhere?.length)) return 0
    const best = Math.max(...row.elsewhere.map((other) => toNumber(other.free)))
    return Math.max(0, Math.min(quantityToRequest(row), best))
  }

  const transferMutation = useMutation({
    mutationFn: (lineId: string) =>
      apiFetch<{ quantity: number; source_warehouse_name: string }>(
        `/api/v1/production/template-components/${lineId}/transfer/`,
        { method: "POST", body: JSON.stringify({}) },
      ),
    onSuccess: (transfer) => {
      queryClient.invalidateQueries({ queryKey: ["production-availability", bomId] })
      queryClient.invalidateQueries({ queryKey: ["transfers"] })
      toast.success(`Transfer of ${transfer.quantity} from ${transfer.source_warehouse_name} requested.`)
    },
    onError: (err) =>
      toast.error((err as { data?: { error?: string } } | null)?.data?.error || "Failed to request the transfer."),
  })

  const linesToRequest = useMemo(
    () =>
      (availabilityData?.rows || []).filter(
        (row) => quantityToRequest(row) > toNumber(row.requested?.open_quantity ?? 0),
      ).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [availabilityData?.rows],
  )

  const requestMissingMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ requested: number }>(`/api/v1/production/templates/${bomId}/request-missing/`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["production-availability", bomId] })
      queryClient.invalidateQueries({ queryKey: ["purchase-requests"] })
      toast.success(
        result.requested
          ? `Requested ${result.requested} component${result.requested === 1 ? "" : "s"}.`
          : "Nothing left to request.",
      )
    },
    onError: (err) =>
      toast.error((err as { data?: { error?: string } } | null)?.data?.error || "Failed to request components."),
  })

  const warehouseNameById = useMemo(() => {
    const map = new Map<string, string>()
    ;(availabilityData?.warehouses || []).forEach((warehouse) => map.set(warehouse.id, warehouse.full_path))
    return map
  }, [availabilityData?.warehouses])

  /** Warehouse the BOM draws from; the production rows list stock locations only from there. */
  const stockWarehouseId = selectedBom?.stock_warehouse || availabilityData?.warehouse_id || null
  const stockWarehousePath = stockWarehouseId ? warehouseNameById.get(stockWarehouseId) || null : null

  /** Bags of a production row's component in the BOM's warehouse, biggest first. */
  const stockLocationsOf = useCallback(
    (row: ScannerRow): StockLocation[] | null => {
      const lineIds = [row.id, ...(row._groupedLineIds || [])]
      const availabilityRow = lineIds.map((id) => availabilityByLineId.get(id)).find(Boolean)
      if (!availabilityRow || !availabilityRow.linked_component) return null
      return (availabilityRow.locations || [])
        .filter((location) => !stockWarehouseId || location.warehouse_id === stockWarehouseId)
        .slice()
        .sort((a, b) => toNumber(b.quantity) - toNumber(a.quantity) || a.location.localeCompare(b.location))
    },
    [availabilityByLineId, stockWarehouseId],
  )


  /**
   * Production rows are grouped per linked component: the backend resolves a scanned bag to a
   * single line (`order_by("dnp", "position", "id").first()`), so sibling lines of the same
   * component would otherwise never fill up. Unlinked lines stay one row each.
   */
  const scannerRows = useMemo<ScannerRow[]>(() => {
    if (!selectedBom) return []

    const neededOf = (line: BomRow) =>
      line.qty_override_total != null
        ? toNumber(line.qty_override_total)
        : toNumber(line.qty_per_board) * toNumber(selectedBom.qty_planned)
    const sortScans = (scans: BomRowScan[]) =>
      [...scans].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())

    const groups = new Map<string, BomRow[]>()
    selectedBomComponents.forEach((line, index) => {
      // Unlinked lines get a unique key so they are never merged with each other.
      const key = line.component ? `component:${line.component}` : `line:${line.id}:${index}`
      const group = groups.get(key) || []
      group.push(line)
      groups.set(key, group)
    })

    const rows: ScannerRow[] = []
    for (const group of groups.values()) {
      if (group.length === 1) {
        const line = group[0]
        rows.push({
          ...line,
          needed: neededOf(line),
          sourced: toNumber(line.sourced_total),
          placed: toNumber(line.placed_total),
          deducted: deductedOf(line.scans),
          scans: sortScans(line.scans || []),
        })
        continue
      }

      // Same tie-break as the backend, so manual line_id writes hit the line scans land on.
      const representative = group.find((line) => !line.dnp) || group[0]
      const values = new Set(group.map((line) => line.value).filter(Boolean))
      const footprints = new Set(group.map((line) => line.footprint).filter(Boolean))
      const sides = new Set(group.map((line) => line.side || "both"))

      rows.push({
        ...representative,
        refs: [...new Set(group.flatMap((line) => line.refs || []))].sort(),
        ref_group: group.map((line) => line.ref_group).filter(Boolean).join(", ") || null,
        qty_per_board: group.reduce((sum, line) => sum + toNumber(line.qty_per_board), 0),
        value: values.size === 1 ? representative.value : [...values].join(", "),
        footprint: footprints.size === 1 ? representative.footprint : [...footprints].join(", "),
        // Mixed-side groups fall back to "both" so the filter never hides them entirely.
        side: sides.size === 1 ? representative.side : "both",
        // A component only counts as not assembled when none of its lines are assembled.
        dnp: group.every((line) => line.dnp),
        exclude_from_bom: group.every((line) => line.exclude_from_bom),
        needs_review: group.some((line) => line.needs_review),
        needed: group.reduce((sum, line) => sum + neededOf(line), 0),
        sourced: group.reduce((sum, line) => sum + toNumber(line.sourced_total), 0),
        placed: group.reduce((sum, line) => sum + toNumber(line.placed_total), 0),
        deducted: group.reduce((sum, line) => sum + deductedOf(line.scans), 0),
        scans: sortScans(group.flatMap((line) => line.scans || [])),
        _grouped: true,
        _valueMismatch: values.size > 1,
        _footprintMismatch: footprints.size > 1,
        _groupedLineIds: group.map((line) => line.id),
      })
    }

    return rows.sort((a, b) =>
      `${a.footprint || ""}|${a.value || ""}`.localeCompare(`${b.footprint || ""}|${b.value || ""}`),
    )
  }, [selectedBom, selectedBomComponents])

  /** Rows actually being assembled, and the DNP / BOM-excluded ones shown greyed at the end. */
  const assemblyRows = useMemo(
    () => scannerRows.filter((row) => !row.dnp && !row.exclude_from_bom),
    [scannerRows],
  )
  const notAssembledRows = useMemo(
    () => scannerRows.filter((row) => row.dnp || row.exclude_from_bom),
    [scannerRows],
  )

  /** One row per original BOM line — the "By line" production view, unmerged. */
  const scannerRowsByLine = useMemo<ScannerRow[]>(() => {
    if (!selectedBom) return []
    const neededOf = (line: BomRow) =>
      line.qty_override_total != null
        ? toNumber(line.qty_override_total)
        : toNumber(line.qty_per_board) * toNumber(selectedBom.qty_planned)
    const sortScans = (scans: BomRowScan[]) =>
      [...scans].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())

    return selectedBomComponents
      .map((line) => ({
        ...line,
        needed: neededOf(line),
        sourced: toNumber(line.sourced_total),
        placed: toNumber(line.placed_total),
        deducted: deductedOf(line.scans),
        scans: sortScans(line.scans || []),
      }))
      .sort((a, b) => `${a.footprint || ""}|${a.value || ""}`.localeCompare(`${b.footprint || ""}|${b.value || ""}`))
  }, [selectedBom, selectedBomComponents])
  const assemblyRowsByLine = useMemo(
    () => scannerRowsByLine.filter((row) => !row.dnp && !row.exclude_from_bom),
    [scannerRowsByLine],
  )
  const notAssembledRowsByLine = useMemo(
    () => scannerRowsByLine.filter((row) => row.dnp || row.exclude_from_bom),
    [scannerRowsByLine],
  )

  /** How the production table is currently displayed: merged by component, one row per BOM
   * line, or a warehouse-location tree of usable packets. Display-only — it never affects
   * assemblyRows/ibomCompletionRefs, which stay on the merged-by-component data the backend's
   * scan resolution actually uses. */
  const [productionViewMode, setProductionViewMode] = useState<"component" | "line" | "tree">("component")
  /** Where finished lines go (sourced in Source mode, placed otherwise): left in BOM order, moved to the end, or hidden. */
  const [placedRowsMode, setPlacedRowsMode] = useState<PlacedRowsMode>("end")
  const baseAssemblyRows = productionViewMode === "line" ? assemblyRowsByLine : assemblyRows
  const displayAssemblyRows = useMemo(() => {
    if (placedRowsMode === "inline") return baseAssemblyRows
    const open = baseAssemblyRows.filter((row) => !isLineDone(row, scannerMode))
    if (placedRowsMode === "hidden") return open
    return [...open, ...baseAssemblyRows.filter((row) => isLineDone(row, scannerMode))]
  }, [baseAssemblyRows, placedRowsMode, scannerMode])
  const hiddenPlacedRowsCount = baseAssemblyRows.length - displayAssemblyRows.length
  const displayNotAssembledRows = productionViewMode === "line" ? notAssembledRowsByLine : notAssembledRows

  // Which PCB side is being worked on right now. This only affects styling (dimming the
  // other side) — it must never hide rows or affect ibomCompletionRefs below, otherwise
  // already-placed components on the other side would lose their iBOM checkmark.
  const [sideFilter, setSideFilter] = useState<"all" | "top" | "bottom">("all")
  // A manual side tag on the line wins; otherwise fall back to the PCB's own layer
  // data (from the loaded iBOM) so the filter works without tagging every line by hand.
  const resolvedSideOf = useCallback(
    (row: ScannerRow): "both" | "top" | "bottom" => {
      if (row.side && row.side !== "both") return row.side
      if (!sideByRef) return "both"
      const refs = Array.isArray(row.refs) ? row.refs : []
      const sides = new Set(refs.map((ref) => sideByRef[ref]).filter(Boolean))
      return sides.size === 1 ? ([...sides][0] as "top" | "bottom") : "both"
    },
    [sideByRef],
  )
  const isDimmedBySide = useCallback(
    (row: ScannerRow) => sideFilter !== "all" && resolvedSideOf(row) !== "both" && resolvedSideOf(row) !== sideFilter,
    [resolvedSideOf, sideFilter],
  )

  /**
   * Finalize stays per line so the review table matches the BOM one to one — stock is already
   * booked out per placed scan, so nothing is posted per line any more.
   */
  const finalizeRows = useMemo<ScannerRow[]>(() => {
    if (!selectedBom) return []
    return selectedBomComponents
      .filter((line) => !line.dnp)
      .map((line) => ({
        ...line,
        needed:
          line.qty_override_total != null
            ? toNumber(line.qty_override_total)
            : toNumber(line.qty_per_board) * toNumber(selectedBom.qty_planned),
        sourced: toNumber(line.sourced_total),
        placed: toNumber(line.placed_total),
        deducted: deductedOf(line.scans),
        scans: line.scans || [],
      }))
      .sort((a, b) => `${a.footprint || ""}|${a.value || ""}`.localeCompare(`${b.footprint || ""}|${b.value || ""}`))
  }, [selectedBom, selectedBomComponents])

  const unresolvedScannerLines = useMemo(
    () => scannerRows.filter((row) => !row.component && !row.exclude_from_bom).length,
    [scannerRows],
  )

  // KNOWN LIMITATION: unlinking a line (see unlink_component in services/bom.py)
  // doesn't clear sourced_total/placed_total or scans, so an unlinked row can still
  // count toward assemblyProgress below while showing "Unlinked" in the Component
  // cell. Revisit alongside that backend limitation.
  const findScannerRow = useCallback(
    (lineId: string) =>
      scannerRows.find((row) => row.id === lineId || row._groupedLineIds?.includes(lineId)),
    [scannerRows],
  )

  /** Lines ticked off by hand — per BOM, only in this browser's localStorage, never synced. */
  const [checkedLineIds, setCheckedLineIds] = useState<Set<string>>(() => readCheckedLines(bomId))
  useEffect(() => {
    setCheckedLineIds(readCheckedLines(bomId))
  }, [bomId])
  const isRowChecked = useCallback(
    (row: Pick<ScannerRow, "id" | "_groupedLineIds">) => lineIdsOf(row).every((id) => checkedLineIds.has(id)),
    [checkedLineIds],
  )
  const toggleRowChecked = useCallback(
    (row: Pick<ScannerRow, "id" | "_groupedLineIds">, checked: boolean) => {
      if (!bomId) return
      setCheckedLineIds((prev) => {
        const next = new Set(prev)
        lineIdsOf(row).forEach((id) => (checked ? next.add(id) : next.delete(id)))
        writeCheckedLines(bomId, next)
        return next
      })
    },
    [bomId],
  )
  const clearCheckedRows = useCallback(() => {
    if (!bomId) return
    writeCheckedLines(bomId, new Set())
    setCheckedLineIds(new Set())
  }, [bomId])
  const assemblyProgress = useMemo(() => {
    let neededTotal = 0
    let sourcedTotal = 0
    let placedTotal = 0
    let emptyTotal = 0
    let sourcedOverflowTotal = 0
    let placedOverflowTotal = 0
    // Portion of each segment that belongs to the side NOT currently selected — rendered as a
    // hatched overlay so the operator can see how much of the bar isn't today's work.
    let otherSideSourced = 0
    let otherSidePlaced = 0
    let otherSideEmpty = 0

    displayAssemblyRows.forEach((row) => {
      const segments = buildProgressSegments(toNumber(row.needed), toNumber(row.sourced), toNumber(row.placed))
      neededTotal += segments.needed
      sourcedTotal += segments.sourcedSegment
      placedTotal += segments.placedSegment
      emptyTotal += segments.emptySegment
      sourcedOverflowTotal += segments.sourcedOverflow
      placedOverflowTotal += segments.placedOverflow
      if (isDimmedBySide(row)) {
        otherSideSourced += segments.sourcedSegment
        otherSidePlaced += segments.placedSegment
        otherSideEmpty += segments.emptySegment
      }
    })

    if (neededTotal <= 0) {
      return {
        needed: 0,
        sourced: 0,
        placed: 0,
        sourcedOverflow: sourcedOverflowTotal,
        placedOverflow: placedOverflowTotal,
        sourcedPct: 0,
        placedPct: 0,
        emptyPct: 0,
        sourcedOtherPct: 0,
        placedOtherPct: 0,
        emptyOtherPct: 0,
      }
    }

    return {
      needed: neededTotal,
      sourced: sourcedTotal,
      placed: placedTotal,
      sourcedOverflow: sourcedOverflowTotal,
      placedOverflow: placedOverflowTotal,
      sourcedPct: (sourcedTotal / neededTotal) * 100,
      placedPct: (placedTotal / neededTotal) * 100,
      emptyPct: (emptyTotal / neededTotal) * 100,
      sourcedOtherPct: (otherSideSourced / neededTotal) * 100,
      placedOtherPct: (otherSidePlaced / neededTotal) * 100,
      emptyOtherPct: (otherSideEmpty / neededTotal) * 100,
    }
  }, [displayAssemblyRows, isDimmedBySide])

  const ibomCompletionRefs = useMemo(() => {
    const sourced: Record<string, boolean> = {}
    const placed: Record<string, boolean> = {}

    // Only rows that are actually assembled drive the iBOM checkmarks.
    assemblyRows.forEach((row) => {
      const refs = Array.isArray(row.refs) ? row.refs : []
      if (refs.length === 0) return

      const needed = Math.max(0, toNumber(row.needed))
      const sourcedDone = needed > 0 && toNumber(row.sourced) >= needed
      const placedDone = needed > 0 && toNumber(row.placed) >= needed

      refs.forEach((ref) => {
        if (!ref) return
        sourced[ref] = sourcedDone
        placed[ref] = placedDone
      })
    })

    // DNP / BOM-excluded parts are never assembled, so iBOM shows them as done. Taken per BOM
    // line, not per merged row: a component with one DNP line and one assembled line merges into
    // a single assembled row, but the DNP line's refs still have nothing left to do.
    selectedBomComponents.forEach((line) => {
      if (!line.dnp && !line.exclude_from_bom) return
      ;(Array.isArray(line.refs) ? line.refs : []).forEach((ref) => {
        if (!ref) return
        sourced[ref] = true
        placed[ref] = true
      })
    })

    return { sourced, placed }
  }, [assemblyRows, selectedBomComponents])

  useEffect(() => {
    scannerRowRefs.current = {}
    lastHoveredIbomLineRef.current = null
    lastIbomCompletionSyncRef.current = ""
  }, [bomId])

  useEffect(() => {
    if (!ibomConnected) {
      lastIbomCompletionSyncRef.current = ""
    }
  }, [ibomConnected])

  useEffect(() => {
    if (!followIbomHover) {
      lastHoveredIbomLineRef.current = null
      return
    }
    if (!highlightedRefs || highlightedRefs.length === 0) return
    // Locked on a scanned part: stay on its row.
    if (ibomPinnedRef) return

    const refsSet = new Set(highlightedRefs)
    const matchedRow = scannerRows.find((row) => (row.refs || []).some((ref) => refsSet.has(ref)))
    if (!matchedRow) return

    setHighlightedLineId(matchedRow.id)
    if (lastHoveredIbomLineRef.current === matchedRow.id) return
    lastHoveredIbomLineRef.current = matchedRow.id

    const element = scannerRowRefs.current[matchedRow.id]
    if (element) {
      element.scrollIntoView({ behavior: "smooth", block: "center" })
      element.focus({ preventScroll: true })
    }
  }, [followIbomHover, highlightedRefs, ibomPinnedRef, scannerRows])

  useEffect(() => {
    if (!autoSyncIbomCompletion || !ibomConnected || !bomId) return

    const sourcedSignature = serializeBooleanMap(ibomCompletionRefs.sourced)
    const placedSignature = serializeBooleanMap(ibomCompletionRefs.placed)
    const signature = `${bomId}|${sourcedSignature}|${placedSignature}`
    if (signature === lastIbomCompletionSyncRef.current) return

    const timer = window.setTimeout(() => {
      void syncIbomState(ibomCompletionRefs)
      lastIbomCompletionSyncRef.current = signature
    }, 400)
    return () => window.clearTimeout(timer)
  }, [autoSyncIbomCompletion, ibomConnected, bomId, ibomCompletionRefs, syncIbomState])

  const sendIbomHover = useCallback((refs: [string, number][] | null, rowid: string) => {
    // While iBOM is locked on a scanned part, moving the mouse over this table must not move it.
    if (ibomPinnedRef) return
    getRealtimeClient().emit({
      type: IBOM_EVENT_TYPES.HOVER,
      payload: bomId ? { refs, rowid, net: null, templateId: bomId } : { refs, rowid, net: null },
    })
  }, [bomId, ibomPinnedRef])

  const refreshScannerData = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
    queryClient.invalidateQueries({ queryKey: ["production-availability", bomId] })
  }, [bomId, queryClient])

  const refocusScanInput = useCallback(() => {
    window.setTimeout(() => scanInputRef.current?.focus(), 10)
  }, [])

  /**
   * Report a scan outcome everywhere at once: a tone in the browser, a reply to the serial scanner
   * that produced the scan (so it can beep/flash itself, when configured on the Hardware page) and
   * a banner that disappears on its own, so the next bag can be scanned right away.
   */
  const signalScan = useCallback(
    (kind: "good" | "bad", message: string, source?: ScanSourceContext | null) => {
      playScanSound(kind)
      void nextIO.scannerFeedback(source, kind)
      setScanNotice({ kind, message, id: Date.now() })
    },
    [],
  )
  useEffect(() => {
    if (!scanNotice) return
    const timer = window.setTimeout(
      () => setScanNotice((current) => (current?.id === scanNotice.id ? null : current)),
      scanNotice.kind === "bad" ? 4000 : 2500,
    )
    return () => window.clearTimeout(timer)
  }, [scanNotice])

  /** Pieces in one bag of this row's component, from the availability data (null when unknown). */
  const bagQuantityOf = useCallback(
    (row: ScannerRow, packetId: string): number | null => {
      for (const lineId of lineIdsOf(row)) {
        const location = availabilityByLineId.get(lineId)?.locations?.find((item) => item.packet_id === packetId)
        if (location) return toNumber(location.quantity)
      }
      return null
    },
    [availabilityByLineId],
  )

  const focusScannedLine = useCallback(
    (lineId: string) => {
      // The backend may report any member of a grouped row; highlight the row that holds it.
      const matchedRow = findScannerRow(lineId)
      const rowId = matchedRow?.id || lineId
      setHighlightedLineId(rowId)
      const firstRef = matchedRow?.refs?.[0]
      // Sent even when the ibom.ready handshake was missed (ibomConnected can be stale-false);
      // harmless if no iBOM listens.
      if (firstRef) {
        highlightInIbom(firstRef, { pin: lockIbomToScan })
        sendBarcodeScan(firstRef, false, { pin: lockIbomToScan })
      }

      const element = scannerRowRefs.current[rowId]
      if (element) {
        element.scrollIntoView({ behavior: "smooth", block: "center" })
        element.focus({ preventScroll: true })
      }
    },
    [findScannerRow, highlightInIbom, lockIbomToScan, sendBarcodeScan],
  )


  const openScanAction = useCallback(
    (lineId: string, barcode: string, scannedPacketId: string | null = null, operation?: "SOURCED" | "PLACED") => {
      const matchedRow = findScannerRow(lineId)
      focusScannedLine(lineId)
      setScanActionTarget({
        barcode,
        scannedPacketId,
        lineId,
        componentId: matchedRow?.component || null,
        componentName: matchedRow?.component_name || matchedRow?.value || "Component",
        lineRefLabel: matchedRow?.ref_group || (matchedRow?.refs?.length ? matchedRow.refs.join(", ") : "-"),
        lineValue: matchedRow?.value || matchedRow?.component_name || "-",
        needed: matchedRow ? Math.max(0, toNumber(matchedRow.needed)) : 0,
        sourced: matchedRow ? toNumber(matchedRow.sourced) : 0,
        placed: matchedRow ? toNumber(matchedRow.placed) : 0,
        perBoard: matchedRow ? toNumber(matchedRow.qty_per_board) : null,
        boards: selectedBom ? toNumber(selectedBom.qty_planned) : null,
        operation,
      })
      setScanInput("")
    },
    [findScannerRow, focusScannedLine, selectedBom],
  )

  const handleConfirmNotInBom = useCallback(async () => {
    if (!pendingNotInBomConfirmation) return
    const target = pendingNotInBomConfirmation

    try {
      const addResponse = await scanLookupMutation.mutateAsync({
        mode: "FIND",
        barcode: target.barcode,
        decision: "add_to_bom",
      })

      setPendingNotInBomConfirmation(null)

      if (addResponse.result !== "found" || !addResponse.line_id) {
        toast.error("Failed to add component to BOM.")
        return
      }

      refreshScannerData()
      openScanAction(addResponse.line_id, target.barcode)
    } catch {
      toast.error("Scan failed.")
    }
  }, [openScanAction, pendingNotInBomConfirmation, refreshScannerData, scanLookupMutation])

  const executeScan = useCallback(
    async (
      mode: ScanMode,
      rawBarcode: string,
      options?: { silentBlockedNotice?: boolean; source?: ScanSourceContext | null },
    ) => {
      const barcode = rawBarcode.trim()
      if (!barcode) return
      const source = options?.source ?? null
      const sourcing = mode === "SOURCED"
      if (scanActionTarget || pendingNotInBomConfirmation) {
        // While sourcing, a new bag simply replaces the open popup — no need to cancel it first.
        if (sourcing && scanActionTarget && !pendingNotInBomConfirmation && !scanCommitMutation.isPending) {
          setScanActionTarget(null)
        } else {
          if (!options?.silentBlockedNotice) {
            toast.error("Confirm or cancel the current scan popup first.")
          }
          signalScan("bad", "Confirm or cancel the current scan popup first.", source)
          return
        }
      }

      try {
        const lookup = await scanLookupMutation.mutateAsync({ mode: "FIND", barcode })
        if (lookup.result === "unknown_barcode") {
          signalScan("bad", `Unknown barcode: ${barcode}`, source)
          refocusScanInput()
          return
        }
        if (lookup.result === "not_in_bom") {
          const name = lookup.resolved_component?.name || "Scanned component"
          if (sourcing) {
            // Wrong part while sourcing: just say so and let the next bag be scanned.
            signalScan("bad", `Wrong part — ${name} is not in this BOM.`, source)
            setScanInput("")
            refocusScanInput()
            return
          }
          signalScan("bad", `${name} is not in this BOM.`, source)
          setPendingNotInBomConfirmation({
            mode,
            barcode,
            componentName: lookup.resolved_component?.name || null,
            componentId: lookup.resolved_component?.id || null,
          })
          return
        }
        if (lookup.result === "found" && lookup.line_id) {
          const row = findScannerRow(lookup.line_id)
          const packetId = lookup.resolved_packet_id || null
          if (sourcing && row && !row.dnp && !row.exclude_from_bom) {
            const label = row.ref_group || row.refs?.join(", ") || row.component_name || row.value || "Line"
            const needed = toNumber(row.needed)
            const sourced = toNumber(row.sourced)
            if (isLineDone(row, "SOURCED")) {
              focusScannedLine(lookup.line_id)
              signalScan("bad", `${label} is already fully sourced (${formatQty(sourced)}/${formatQty(needed)}).`, source)
              setScanInput("")
              refocusScanInput()
              return
            }
            if (sourceKind === "packets" && packetId) {
              if (row.scans.some((scan) => scan.mode === "sourced" && scan.resolved_packet_id === packetId)) {
                focusScannedLine(lookup.line_id)
                signalScan("bad", `This bag is already sourced for ${label}.`, source)
                setScanInput("")
                refocusScanInput()
                return
              }
              // A whole bag goes to the work bin: it covers what is missing, up to its content.
              const remaining = Math.max(0, needed - sourced)
              const bagQty = bagQuantityOf(row, packetId)
              const qty = bagQty != null && bagQty > 0 ? Math.min(remaining, bagQty) : remaining
              const response = await scanCommitMutation.mutateAsync({
                mode: "SOURCED",
                barcode,
                line_id: lookup.line_id,
                qty,
              })
              setScanInput("")
              focusScannedLine(response.line_id || lookup.line_id)
              refreshScannerData()
              signalScan(
                "good",
                qty >= remaining
                  ? `Bag sourced for ${label} — line complete.`
                  : `Bag sourced for ${label}: ${formatQty(qty)} pcs, ${formatQty(remaining - qty)} still missing.`,
                source,
              )
              refocusScanInput()
              return
            }
          }
          openScanAction(lookup.line_id, barcode, packetId)
          signalScan("good", `Found: ${row?.ref_group || row?.component_name || row?.value || "BOM line"}`, source)
          return
        }

        signalScan("bad", "Scan failed.", source)
      } catch (error) {
        const data = (error as { data?: unknown }).data as { error?: string } | undefined
        signalScan("bad", data?.error || "Scan failed.", source)
      }
    },
    [
      bagQuantityOf,
      findScannerRow,
      focusScannedLine,
      openScanAction,
      pendingNotInBomConfirmation,
      refocusScanInput,
      refreshScannerData,
      scanActionTarget,
      scanCommitMutation,
      scanLookupMutation,
      signalScan,
      sourceKind,
    ],
  )

  const handleScanActionCommit = useCallback(
    async (operation: "SOURCED" | "PLACED", qty: number, barcode: string, bagCountAfter?: number | null) => {
      if (!scanActionTarget) return
      try {
        const response = await scanCommitMutation.mutateAsync({
          mode: operation,
          barcode,
          line_id: scanActionTarget.lineId,
          qty,
          ...(operation === "PLACED" && bagCountAfter != null ? { bag_count_after: bagCountAfter } : {}),
        })
        setScanActionTarget(null)
        if (response.result === "unknown_barcode") {
          signalScan("bad", "Unknown barcode.")
          return
        }
        if (response.result === "not_in_bom") {
          signalScan("bad", "Scanned component is not in BOM.")
          return
        }
        if (response.line_id) {
          focusScannedLine(response.line_id)
        }
        playScanSound("good")
        reportScanStock(response.stock)
        refreshScannerData()
        refocusScanInput()
      } catch (error) {
        const data = (error as { data?: unknown }).data as { error?: string } | undefined
        signalScan("bad", data?.error || "Scan failed.")
      }
    },
    [focusScannedLine, refreshScannerData, refocusScanInput, scanActionTarget, scanCommitMutation, signalScan],
  )

  useEffect(() => {
    const unsubscribe = nextIO.on("scanner.data", (event) => {
      if (!isBomView || activeTab !== "production" || !bomId) {
        return
      }
      const payload = event.payload as { text?: string } | undefined
      const text = payload?.text?.trim()
      if (!text) {
        return
      }

      const now = Date.now()
      const last = lastScannerEventRef.current
      if (last && last.text === text && now - last.ts < 800) {
        return
      }
      lastScannerEventRef.current = { text, ts: now }
      // This page answers the scanner itself (good/bad) once the scan is resolved.
      event.feedbackClaimed = true
      const source: ScanSourceContext = {
        stationId: event.stationId ?? null,
        agentId: event.agentId ?? null,
        deviceId: event.deviceId ?? null,
      }
      lastScannerSourceRef.current = source

      void executeScan(scannerMode, text, { silentBlockedNotice: true, source })
    })

    return unsubscribe
  }, [activeTab, bomId, executeScan, isBomView, scannerMode])

  const netlistImportPending =
    importFileMutation.isPending || importUrlMutation.isPending || reImportMutation.isPending

  const handleImportNetlistFromUrl = () => {
    if (!resolvedSourceUrl) {
      toast.error("Enter a source URL above or configure one on this BOM.")
      return
    }
    if (!canImportNetlist) {
      toast.error("Netlist import is only available on template series or empty series.")
      return
    }
    importUrlMutation.mutate(resolvedSourceUrl)
  }

  const handleScanSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (!scanInput.trim()) return
    void executeScan(scannerMode, scanInput.trim())
  }

  const handleAddManualLine = () => {
    if (!newLineValue.trim()) {
      toast.error("Value is required for manual line.")
      return
    }
    addLineMutation.mutate()
  }

  const openLinkSheet = (line: BomRow) => {
    setLinkSheetTarget({
      lineId: line.id,
      value: line.value || "",
      footprint: line.footprint || "",
      refs: line.refs || [],
    })
    setLinkSheetOpen(true)
  }

  const handleLinkSelect = (component: SearchComponentItem) => {
    if (!linkSheetTarget) return
    const target = linkSheetTarget
    setLinkSheetOpen(false)
    setLinkSheetTarget(null)
    // Single (or no) ref → assign whole line directly (auto-merges on duplicate component).
    if (target.refs.length <= 1) {
      setComponentMutation.mutate({ lineId: target.lineId, component: component.id })
      return
    }
    // Multiple refs → let the user pick which references get the new component.
    setRefAssignTarget({
      title: `Assign ${component.name} to references`,
      componentId: component.id,
      componentName: component.name,
      lineId: target.lineId,
      refs: target.refs,
      selected: [...target.refs],
    })
  }

  const handleRefAssignConfirm = () => {
    if (!refAssignTarget) return
    const { lineId, componentId, refs, selected } = refAssignTarget
    if (selected.length === 0) {
      toast.error("Select at least one reference.")
      return
    }
    const allSelected = selected.length >= refs.length
    setComponentMutation.mutate({
      lineId,
      component: componentId,
      refs: allSelected ? undefined : selected,
    })
    setRefAssignTarget(null)
  }

  const openReplaceForReference = () => {
    const target = pendingNotInBomConfirmation
    if (!target?.componentId) {
      toast.error("Could not resolve scanned component.")
      return
    }
    const options = assemblyRows
      .filter((row) => (row.refs?.length || 0) > 0)
      .map((row) => ({
        id: row.id,
        label: `${row.ref_group || (row.refs || []).join(", ")}${row.value ? ` · ${row.value}` : ""}`,
        refs: row.refs || [],
      }))
    if (options.length === 0) {
      toast.error("No BOM references available to replace.")
      return
    }
    const first = options[0]
    setPendingNotInBomConfirmation(null)
    setRefAssignTarget({
      title: `Assign ${target.componentName || "component"} to references`,
      componentId: target.componentId,
      componentName: target.componentName || "component",
      lineId: first.id,
      refs: first.refs,
      selected: [...first.refs],
      lineOptions: options,
    })
  }

  const openPacketSheet = (row: (typeof scannerRows)[number], mode: "SOURCED" | "PLACED") => {
    if (!row.component) {
      toast.error("Link component first.")
      return
    }
    setPacketSheetTarget({
      lineId: row.id,
      mode,
      componentId: row.component,
      componentName: row.component_name || row.value || row.component,
      lineProgress: {
        refLabel: row.ref_group || (row.refs && row.refs.length > 0 ? row.refs.join(", ") : "-"),
        needed: toNumber(row.needed),
        sourced: toNumber(row.sourced),
        placed: toNumber(row.placed),
      },
    })
    setPacketSheetOpen(true)
  }

  const openFindPacketSheet = () => {
    setPacketSheetTarget({
      browseMode: true,
      mode: scannerMode === "PLACED" ? "PLACED" : "SOURCED",
      initialSearch: scanInput.trim(),
    })
    setPacketSheetOpen(true)
  }

  const handlePacketSelect = (packet: PacketSelectItem, qty: number) => {
    if (!packetSheetTarget) return
    if (packetSheetTarget.browseMode || !packetSheetTarget.lineId) {
      void executeScan(scannerMode, packet.id)
      setPacketSheetOpen(false)
      setPacketSheetTarget(null)
      return
    }
    manualPacketMutation.mutate({
      mode: packetSheetTarget.mode,
      barcode: packet.id,
      line_id: packetSheetTarget.lineId,
      qty,
    })
  }

  const getQuickPlaceQty = (scan: BomRowScan) => {
    const raw = quickPlaceQtyByScan[scan.id]
    if (raw == null || raw === "") {
      const scannedQty = toNumber(scan.qty)
      return scannedQty > 0 ? scannedQty : 1
    }
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return 0
    }
    return parsed
  }

  const handleQuickPlaceFromScan = (row: (typeof scannerRows)[number], scan: BomRowScan) => {
    const barcode = scan.resolved_packet_id || scan.barcode
    if (!barcode) {
      toast.error("Packet barcode is missing.")
      return
    }
    const qty = getQuickPlaceQty(scan)
    if (qty <= 0) {
      toast.error("Place quantity must be greater than 0.")
      return
    }

    manualPacketMutation.mutate({
      mode: "PLACED",
      barcode,
      line_id: row.id,
      qty,
    })
  }

  const renderSeriesTableRows = (node: SeriesTreeNode, depth = 0): React.ReactNode[] => {
    const { bom } = node
    const rows: React.ReactNode[] = [
      <TableRow key={bom.id} className={depth > 0 ? "bg-muted/15" : undefined}>
        <TableCell className="min-w-[220px] align-top">
          <div className="flex items-start gap-2" style={{ paddingLeft: `${depth * 1.25}rem` }}>
            {depth > 0 ? <CornerDownRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" /> : null}
            <div className="min-w-0">
              <div className="font-medium text-foreground">{bom.name}</div>
              {bom.description ? <p className="mt-0.5 text-xs text-muted-foreground">{bom.description}</p> : null}
            </div>
          </div>
        </TableCell>
        <TableCell className="align-top">
          <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", seriesKindBadgeClass(bom.series_kind))}>
            {bom.series_kind === "template" ? "Template" : "Working"}
          </span>
        </TableCell>
        <TableCell className="align-top">
          <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", statusBadgeClass(bom.status))}>
            {bom.status}
          </span>
          {bom.reserved ? (
            <span
              className="ml-1 rounded-full bg-sky-100 px-2 py-0.5 text-xs font-semibold text-sky-800"
              title="This BOM holds the parts it still needs"
            >
              Reserved
            </span>
          ) : null}
        </TableCell>
        <TableCell className="align-top">
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground">{bom.qty_planned}x</span>
        </TableCell>
        <TableCell className="align-top text-sm text-muted-foreground">
          {bom.planned_date ? new Date(bom.planned_date).toLocaleDateString() : "No date"}
        </TableCell>
        <TableCell className="align-top">
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => navigate(`/production/bom/${bom.id}`)}>
              Open
            </Button>
            <Button variant="outline" size="sm" onClick={() => duplicateBomMutation.mutate(bom.id)}>
              {bom.series_kind === "template" ? "Create working series" : "Duplicate"}
            </Button>
            {bom.series_kind !== "template" && !isBomClosed(bom.status) ? (
              <Button variant="outline" size="sm" onClick={() => lockBomMutation.mutate(bom.id)}>
                Lock
              </Button>
            ) : null}
            {bom.status !== "finished" ? (
              <Button
                variant="outline"
                size="sm"
                className="text-rose-700 hover:bg-rose-50 hover:text-rose-700"
                onClick={() => handleDeleteBom(bom.id)}
                disabled={deleteBomMutation.isPending}
              >
                Delete
              </Button>
            ) : null}
          </div>
        </TableCell>
      </TableRow>,
    ]

    for (const child of node.children) {
      rows.push(...renderSeriesTableRows(child, depth + 1))
    }

    return rows
  }

  return (
    <div
      className="w-full px-4 py-6 lg:px-6"
    >
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          {isBomView && productId ? (
            <Link
              to={`/production/${productId}`}
              className="mb-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {productDetail?.name || "Back to product"}
            </Link>
          ) : null}
          <h1 className="text-2xl font-semibold text-foreground">
            Productions
            {productDetail?.name ? (
              <span className="text-xl font-medium text-muted-foreground">
                {" · "}
                {productDetail.name}
              </span>
            ) : null}
            {isBomView && selectedBom?.name ? (
              <span className="text-xl font-medium text-muted-foreground">
                {" · "}
                {selectedBom.name}
                {headerSeriesDate ? ` (${headerSeriesDate})` : ""}
              </span>
            ) : null}
            {isBomView && selectedBom ? (
              <span
                className={cn(
                  "ml-2 rounded-full px-2 py-0.5 align-middle text-xs font-semibold",
                  statusBadgeClass(selectedBom.status),
                )}
              >
                {selectedBom.status.replace("_", " ")}
              </span>
            ) : null}
          </h1>
          <p className="text-sm text-muted-foreground">Manage products, BOM series, availability and production flow.</p>
        </div>
        {isBomView && bomId ? (
          <div className="flex flex-wrap items-center gap-2">
            {isTemplateSeries ? (
              <Button
                type="button"
                size="sm"
                onClick={() => duplicateBomMutation.mutate(bomId)}
                disabled={duplicateBomMutation.isPending}
              >
                Create working series
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => setShowBomDetails((value) => !value)}
            >
              {showBomDetails ? "Hide BOM detail" : "Show BOM detail"}
              {showBomDetails ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </Button>
          </div>
        ) : null}
      </div>

      <div className={cn("grid grid-cols-1 gap-4", isBomView ? undefined : "lg:grid-cols-[320px_minmax(0,1fr)]")}>
        {!isBomView ? (
          <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-base">Products</CardTitle>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant={showCreateFolder ? "default" : "outline"}
                size="sm"
                className="h-8 w-8 p-0"
                onClick={() => setShowCreateFolder((value) => !value)}
                aria-label="Toggle new folder"
              >
                <FolderPlus className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                variant={showCreateProduction ? "default" : "outline"}
                size="sm"
                className="h-8 w-8 p-0"
                onClick={() => setShowCreateProduction((value) => !value)}
                aria-label="Toggle new production"
              >
                <FilePlus2 className="h-4 w-4" />
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {showCreateFolder ? (
              <div className="space-y-2 rounded-md border border-border/60 p-3">
                <p className="text-xs font-semibold uppercase text-muted-foreground">New folder</p>
                <Input
                  placeholder="Folder name"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                />
                <select
                  value={newFolderParent}
                  onChange={(e) => setNewFolderParent(e.target.value)}
                  className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                >
                  <option value="">Root folder</option>
                  {flatFolderOptions.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.label}
                    </option>
                  ))}
                </select>
                <Button
                  className="w-full"
                  disabled={!newFolderName.trim() || createFolderMutation.isPending}
                  onClick={() => createFolderMutation.mutate()}
                >
                  Create folder
                </Button>
              </div>
            ) : null}
            {showCreateProduction ? (
              <div className="space-y-2 rounded-md border border-border/60 p-3">
                <p className="text-xs font-semibold uppercase text-muted-foreground">New production</p>
                <Input
                  placeholder="Production name"
                  value={newProductName}
                  onChange={(e) => setNewProductName(e.target.value)}
                />
                <select
                  value={newProductFolder}
                  onChange={(e) => setNewProductFolder(e.target.value)}
                  className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                >
                  <option value="">Select folder</option>
                  {flatFolderOptions.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.label}
                    </option>
                  ))}
                </select>
                <textarea
                  className="min-h-[72px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  placeholder="Short description"
                  value={newProductDescription}
                  onChange={(e) => setNewProductDescription(e.target.value)}
                />
                <Button
                  className="w-full"
                  disabled={!newProductName.trim() || !newProductFolder || createProductMutation.isPending}
                  onClick={() => createProductMutation.mutate()}
                >
                  Create production
                </Button>
              </div>
            ) : null}
            {foldersLoading || productsLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-6 w-full" />
                <Skeleton className="h-6 w-5/6" />
                <Skeleton className="h-6 w-4/6" />
              </div>
            ) : (
              <DndContext
                sensors={treeSensors}
                onDragStart={handleTreeDragStart}
                onDragEnd={handleTreeDragEnd}
                onDragCancel={handleTreeDragCancel}
              >
                <ProductionTree
                  rows={productionTreeRows}
                  activeProductionId={productId}
                  canEdit
                  expandedIds={expandedFolderIds}
                  onToggleExpand={toggleFolderExpand}
                  productionsByFolder={productsByFolder}
                  blockedDropFolderIds={blockedDropFolderIds}
                  onNavigateProduction={(id) => navigate(`/production/${id}`)}
                  onRenameFolder={handleRenameFolder}
                  onDeleteFolder={handleDeleteFolder}
                  onRenameProduction={handleRenameProduction}
                  onDeleteProduction={handleDeleteProduction}
                />
                <DragOverlay>
                  {activeTreeDragLabel ? (
                    <div className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-sm font-medium text-foreground shadow-lg">
                      {activeTreeDragLabel.type === "folder" ? (
                        <Folder className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <Package className="h-4 w-4 text-muted-foreground" />
                      )}
                      <span className="max-w-xs truncate">{activeTreeDragLabel.label}</span>
                    </div>
                  ) : null}
                </DragOverlay>
              </DndContext>
            )}
          </CardContent>
          </Card>
        ) : null}

        <div className="min-w-0 w-full space-y-4">
          {!productId || productDetailLoading ? (
            <Card>
              <CardContent className="p-6">
                {products.length === 0 && !productsLoading ? (
                  <p className="text-sm text-muted-foreground">Create a production first, then you can create BOM series.</p>
                ) : (
                  <Skeleton className="h-8 w-1/2" />
                )}
              </CardContent>
            </Card>
          ) : productDetail ? (
            <>
              {!isBomView ? (
                <>
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-lg">Product</CardTitle>
                    </CardHeader>
                    <CardContent className="grid gap-3 sm:grid-cols-[1fr_auto]">
                      <div className="space-y-2">
                        <label className="text-sm font-medium text-foreground">Name</label>
                        <Input
                          value={productDetail.name}
                          onChange={(event) =>
                            queryClient.setQueryData<ProductDetail>(["production-product", productId], {
                              ...productDetail,
                              name: event.target.value,
                            })
                          }
                        />
                        <label className="text-sm font-medium text-foreground">Description</label>
                        <textarea
                          className="min-h-[90px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                          value={productDetail.description || ""}
                          onChange={(event) =>
                            queryClient.setQueryData<ProductDetail>(["production-product", productId], {
                              ...productDetail,
                              description: event.target.value,
                            })
                          }
                        />
                        <label className="text-sm font-medium text-foreground">Warehouse item (finished product)</label>
                        <ComponentAsyncSelect
                          value={productDetail.component_reference || null}
                          onChange={(id) =>
                            updateProductMutation.mutate({ component_reference: id || null })
                          }
                          placeholder="Item that finished products are booked as"
                        />
                        <p className="text-xs text-muted-foreground">
                          Finished boards and assembled products go into the warehouse as this item.
                        </p>
                        <label className="text-sm font-medium text-foreground">Labour cost per unit</label>
                        <Input
                          type="number"
                          min={0}
                          step="any"
                          className="max-w-[200px]"
                          placeholder="Not set"
                          value={productDetail.labour_cost ?? ""}
                          onChange={(event) =>
                            queryClient.setQueryData<ProductDetail>(["production-product", productId], {
                              ...productDetail,
                              labour_cost: event.target.value === "" ? null : Number(event.target.value),
                            })
                          }
                        />
                        <p className="text-xs text-muted-foreground">
                          Added to the material cost of each finished unit booked into the warehouse. Leave empty for material only.
                        </p>
                      </div>
                      <div className="flex items-start">
                        <Button
                          onClick={() =>
                            updateProductMutation.mutate({
                              name: productDetail.name,
                              description: productDetail.description || "",
                              labour_cost: productDetail.labour_cost ?? null,
                            })
                          }
                          disabled={updateProductMutation.isPending}
                        >
                          Save product
                        </Button>
                      </div>
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader className="flex flex-row items-center justify-between">
                      <CardTitle className="text-lg">Series BOMs</CardTitle>
                      <Button
                        type="button"
                        variant={showCreateSeries ? "default" : "outline"}
                        size="sm"
                        className="h-8 w-8 p-0"
                        onClick={() => setShowCreateSeries((value) => !value)}
                        aria-label="Toggle create series"
                      >
                        <FilePlus2 className="h-4 w-4" />
                      </Button>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      {showCreateSeries ? (
                        <div className="grid gap-2 rounded-md border border-border/60 p-3 sm:grid-cols-[1fr_1fr_120px_160px_auto]">
                          <select
                            value={seriesProductId}
                            onChange={(e) => setSeriesProductId(e.target.value)}
                            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                          >
                            <option value="">Select product</option>
                            {products.map((product) => (
                              <option key={product.id} value={product.id}>
                                {product.name}
                              </option>
                            ))}
                          </select>
                          <Input placeholder="Series name" value={newBomName} onChange={(e) => setNewBomName(e.target.value)} />
                          <Input placeholder="Qty" value={newBomQty} onChange={(e) => setNewBomQty(e.target.value)} />
                          <Input type="date" value={newBomDate} onChange={(e) => setNewBomDate(e.target.value)} />
                          <Button
                            onClick={() => {
                              if (!seriesProductId) {
                                toast.error("Select a product for the new series.")
                                return
                              }
                              createBomMutation.mutate({ productionId: seriesProductId })
                            }}
                            disabled={createBomMutation.isPending}
                          >
                            Create series
                          </Button>
                        </div>
                      ) : null}
                      {productDetail.templates.length === 0 ? (
                        <p className="text-sm text-muted-foreground">No BOM created yet.</p>
                      ) : (
                        <div className="overflow-hidden rounded-lg border border-border/70">
                          <Table>
                            <TableHeader className="bg-muted/60">
                              <TableRow>
                                <TableHead>Name</TableHead>
                                <TableHead>Kind</TableHead>
                                <TableHead>Status</TableHead>
                                <TableHead>Qty</TableHead>
                                <TableHead>Date</TableHead>
                                <TableHead className="text-right">Actions</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {seriesTree.flatMap((node) => renderSeriesTableRows(node))}
                            </TableBody>
                          </Table>
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  <AssemblyGuidesCard productId={productDetail.id} />
                </>
              ) : null}

              {isBomView && bomId ? (
                bomDetailLoading || !selectedBom ? (
                  <Card className="w-full min-w-0">
                    <CardContent className="p-4">
                      <Skeleton className="h-40 w-full" />
                    </CardContent>
                  </Card>
                ) : (
                  <>
                    {showBomDetails ? (
                      <Card className="w-full min-w-0">
                        <CardHeader className="pb-2">
                          <CardTitle className="text-lg">BOM detail</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4">
                          {bomClosed ? (
                            <div
                              className={cn(
                                "flex items-start gap-2 rounded-md border px-3 py-2 text-sm",
                                isProductionAdmin
                                  ? "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200"
                                  : "border-border bg-muted/40 text-muted-foreground",
                              )}
                            >
                              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                              {isProductionAdmin
                                ? `This series is ${selectedBom.status}. As a production administrator you can still change its name, description and planned date; each change is recorded as a note.`
                                : `This series is ${selectedBom.status}. Only production administrators can edit it.`}
                            </div>
                          ) : null}
                          <div className="grid gap-3 sm:grid-cols-[1fr_130px_170px_auto]">
                            <Input
                              value={selectedBom.name}
                              disabled={(isTemplateSeries && !bomClosed) || !canEditBomHeader}
                              onChange={(e) =>
                                queryClient.setQueryData<BomItem>(["production-bom", bomId], {
                                  ...selectedBom,
                                  name: e.target.value,
                                })
                              }
                            />
                            <Input
                              value={String(selectedBom.qty_planned)}
                              disabled={isTemplateSeries || bomClosed}
                              onChange={(e) =>
                                queryClient.setQueryData<BomItem>(["production-bom", bomId], {
                                  ...selectedBom,
                                  qty_planned: Math.max(1, Number(e.target.value) || 1),
                                })
                              }
                            />
                            <Input
                              type="date"
                              value={selectedBom.planned_date || ""}
                              disabled={(isTemplateSeries && !bomClosed) || !canEditBomHeader}
                              onChange={(e) =>
                                queryClient.setQueryData<BomItem>(["production-bom", bomId], {
                                  ...selectedBom,
                                  planned_date: e.target.value || null,
                                })
                              }
                            />
                            <Button
                              onClick={() => {
                                if (bomClosed) {
                                  if (!window.confirm(`This series is ${selectedBom.status}. Save the changes anyway?`)) return
                                  updateBomMutation.mutate({
                                    name: selectedBom.name,
                                    planned_date: selectedBom.planned_date || null,
                                    description: selectedBom.description || "",
                                  })
                                  return
                                }
                                updateBomMutation.mutate({
                                  name: selectedBom.name,
                                  qty_planned: selectedBom.qty_planned,
                                  planned_date: selectedBom.planned_date || null,
                                  description: selectedBom.description || "",
                                })
                              }}
                              disabled={updateBomMutation.isPending || !canEditBomHeader}
                            >
                              Save BOM
                            </Button>
                          </div>

                          <textarea
                            className="min-h-[90px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm disabled:opacity-60"
                            value={selectedBom.description || ""}
                            disabled={!canEditBomHeader}
                            onChange={(e) =>
                              queryClient.setQueryData<BomItem>(["production-bom", bomId], {
                                ...selectedBom,
                                description: e.target.value,
                              })
                            }
                            placeholder="Description (Markdown allowed)"
                          />
                        </CardContent>
                      </Card>
                    ) : null}

                    <div className="space-y-4">
                      <div className="border-b border-border/70">
                          <div className="-mb-px flex flex-wrap items-center gap-4" role="tablist" aria-label="BOM sections">
                          {([
                            { key: "overview", label: "Overview", icon: LayoutDashboard },
                            { key: "bom", label: "BOM", icon: FileText },
                            ...(!isTemplateSeries
                              ? [
                                  { key: "production" as TabKey, label: "Production", icon: ScanLine },
                                  { key: "finalize" as TabKey, label: "Finalize & Lock", icon: Lock },
                                ]
                              : []),
                          ] as Array<{ key: TabKey; label: string; icon: typeof FileText }>).map((tab) => {
                            const Icon = tab.icon
                            const active = activeTab === tab.key
                            return (
                            <button
                              key={tab.key}
                              type="button"
                              role="tab"
                              aria-selected={active}
                              onClick={() => goToTab(tab.key)}
                              className={cn(
                                "inline-flex h-9 items-center gap-1.5 border-b-2 px-1 text-sm transition-colors",
                                active
                                  ? "border-primary font-medium text-foreground"
                                  : "border-transparent text-muted-foreground hover:text-foreground",
                              )}
                            >
                              <Icon className="h-4 w-4" />
                              {tab.label}
                            </button>
                            )
                          })}
                          </div>
                        </div>

                        {activeTab === "overview" ? (
                          <ProductionOverviewTab series={selectedBom} isTemplateSeries={isTemplateSeries} />
                        ) : null}

                        {activeTab === "bom" ? (
                          <div className="space-y-4">
                            <div className="flex flex-wrap justify-end gap-2">
                              <ExportPdfButton bomId={selectedBom.id} kind="bom" label="BOM PDF" />
                              {!isTemplateSeries ? (
                                <ExportPdfButton bomId={selectedBom.id} kind="sourcing" label="Sourcing list PDF" />
                              ) : null}
                            </div>
                            <div className="rounded-md border border-border/60">
                              <button
                                type="button"
                                onClick={() => setIbomSectionOpen((v) => !v)}
                                className="flex w-full items-center justify-between px-3 py-2 text-sm font-medium"
                              >
                                <span className="flex items-center gap-2">
                                  <Link2 className="h-4 w-4" />
                                  iBOM
                                  <span
                                    className={cn(
                                      "inline-block h-2 w-2 rounded-full",
                                      ibomConnected ? "bg-green-500" : "bg-muted-foreground/30",
                                    )}
                                    title={ibomConnected ? "Bridge connected" : "Bridge disconnected"}
                                  />
                                  {ibomViewUrl ? (
                                    <span className="text-xs font-normal text-muted-foreground">set</span>
                                  ) : (
                                    <span className="text-xs font-normal text-muted-foreground">not set</span>
                                  )}
                                </span>
                                {ibomSectionOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                              </button>
                              {ibomSectionOpen ? (
                                <div className="space-y-2 border-t border-border/60 p-3">
                                  <ImportSourceRow
                                    urlValue={ibomUrlInput}
                                    onUrlChange={setIbomUrlInput}
                                    urlPlaceholder="iBOM URL (HTTPS)"
                                    onImportUrl={() => setIbomMutation.mutate({ file: null })}
                                    importUrlTitle="Download from URL and host it here"
                                    onImportFile={(file) => setIbomMutation.mutate({ file })}
                                    fileAccept=".html,.htm"
                                    fileTitle="Upload an iBOM HTML file"
                                    disabled={isBomClosed(selectedBom.status)}
                                    pending={setIbomMutation.isPending}
                                    pendingLabel="Fetching iBOM…"
                                  >
                                    <span className="mx-1 h-6 w-px bg-border" />
                                    <Button size="sm" variant="outline" className="h-8" disabled={!ibomViewUrl} onClick={() => setIbomPanelOpen(true)}>
                                      Open panel
                                    </Button>
                                    <Button size="sm" variant="outline" className="h-8" disabled={!ibomIframeSrc} onClick={openIbomInNewTab}>
                                      New tab
                                    </Button>
                                  </ImportSourceRow>
                                  <p className="text-xs text-muted-foreground">
                                    Last updated:{" "}
                                    {selectedBom.ibom_updated_at ? new Date(selectedBom.ibom_updated_at).toLocaleString() : "not set"}
                                    {" · "}Source: {ibomViewUrl || "not set"}
                                  </p>
                                </div>
                              ) : null}
                            </div>
                            {isTemplateSeries ? (
                              <p className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
                                Template series is locked after netlist import. Use &quot;Create working series&quot; to run production.
                              </p>
                            ) : !canImportNetlist ? (
                              <p className="rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
                                Netlist import is only available on template series or empty series. Duplicate from the template instead.
                              </p>
                            ) : null}
                            <div className="rounded-md border border-border/60 p-3">
                              <ImportSourceRow
                                urlValue={sourceUrlInput}
                                onUrlChange={setSourceUrlInput}
                                urlPlaceholder="Netlist URL (HTTPS)"
                                onImportUrl={handleImportNetlistFromUrl}
                                importUrlTitle="Import netlist from URL"
                                onImportFile={(file) => importFileMutation.mutate({ file })}
                                fileAccept=".xml,text/xml,application/xml"
                                fileTitle="Import a netlist XML file"
                                disabled={!canImportNetlist}
                                pending={netlistImportPending}
                                pendingLabel="Parsing netlist…"
                                onReimport={() => reImportMutation.mutate()}
                                reimportDisabled={!isTemplateSeries || !selectedBom.source_url}
                                reimportTitle="Re-import from the saved URL"
                              >
                                <select
                                  value={importMode}
                                  onChange={(e) => setImportMode(e.target.value as "replace" | "merge")}
                                  className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                                  disabled={!canImportNetlist || netlistImportPending}
                                >
                                  <option value="replace">Replace</option>
                                  <option value="merge">Merge</option>
                                </select>
                              </ImportSourceRow>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                variant={showHiddenRows ? "secondary" : "outline"}
                                size="sm"
                                className="gap-1.5"
                                title="Show rows marked DNP or excluded from the BOM"
                                onClick={() => setShowHiddenRows((value) => !value)}
                              >
                                {showHiddenRows ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                                {showHiddenRows ? "Hidden rows shown" : "Show hidden rows"}
                              </Button>
                              <select
                                value={groupingMode}
                                onChange={(e) => setGroupingMode(e.target.value as GroupingMode)}
                                className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                                title="How BOM rows are grouped"
                              >
                                <option value="line">By line</option>
                                <option value="grouped">Grouped</option>
                                <option value="component">By component</option>
                              </select>
                              <span className="mx-1 h-6 w-px bg-border" />
                              {(availabilityData?.warehouses?.length ?? 0) > 0 ? (
                                <label className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                                  <Warehouse className="h-4 w-4" />
                                  <select
                                    value={selectedBom.stock_warehouse || availabilityData?.warehouse_id || ""}
                                    onChange={(e) => {
                                      if (e.target.value) setStockWarehouseMutation.mutate(e.target.value)
                                    }}
                                    disabled={isBomClosed(selectedBom.status) || setStockWarehouseMutation.isPending}
                                    className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
                                    title="Warehouse this BOM draws its parts from"
                                  >
                                    {!selectedBom.stock_warehouse && !availabilityData?.warehouse_id ? (
                                      <option value="">Choose warehouse…</option>
                                    ) : null}
                                    {(availabilityData?.warehouses || []).map((warehouse) => (
                                      <option key={warehouse.id} value={warehouse.id}>
                                        {warehouse.full_path}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              ) : null}
                              {selectedBom.reserved ? (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => unreserveBomMutation.mutate()}
                                  disabled={unreserveBomMutation.isPending}
                                  title="Release the parts this BOM holds"
                                >
                                  Unreserve BOM
                                  {selectedBom.stock_warehouse_name ? ` (${selectedBom.stock_warehouse_name})` : ""}
                                </Button>
                              ) : (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => reserveBomMutation.mutate()}
                                  disabled={
                                    reserveBomMutation.isPending ||
                                    isBomClosed(selectedBom.status) ||
                                    selectedBom.series_kind === "template"
                                  }
                                  title="Hold the parts this BOM still needs in its warehouse"
                                >
                                  Reserve BOM
                                </Button>
                              )}
                              {linesToRequest > 0 && !isBomClosed(selectedBom.status) && selectedBom.series_kind !== "template" ? (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => requestMissingMutation.mutate()}
                                  disabled={requestMissingMutation.isPending}
                                  title="File purchase requests for every line short in the BOM's warehouse"
                                >
                                  <ShoppingCart className="mr-1.5 h-3.5 w-3.5" />
                                  Request missing ({linesToRequest})
                                </Button>
                              ) : null}
                            </div>

                            <div className="grid gap-2 rounded-md border border-border/60 p-3 sm:grid-cols-[1fr_1fr_120px_auto]">
                              <Input placeholder="Manual value" value={newLineValue} onChange={(e) => setNewLineValue(e.target.value)} disabled={isBomClosed(selectedBom.status)} />
                              <Input placeholder="Footprint" value={newLineFootprint} onChange={(e) => setNewLineFootprint(e.target.value)} disabled={isBomClosed(selectedBom.status)} />
                              <Input placeholder="Qty/board" value={newLineQty} onChange={(e) => setNewLineQty(e.target.value)} disabled={isBomClosed(selectedBom.status)} />
                              <Button onClick={handleAddManualLine} disabled={isBomClosed(selectedBom.status) || addLineMutation.isPending}>
                                Add manual line
                              </Button>
                            </div>

                            <div className="overflow-hidden rounded-lg border border-border/70">
                              <TooltipProvider>
                              <Table className="text-[13px]">
                                <TableHeader className="bg-muted/60">
                                  <TableRow>
                                    <TableHead className="h-10 w-[70px] px-3 py-2 align-top">#</TableHead>
                                    <TableHead className="h-10 w-[220px] px-3 py-2 align-top">Ref</TableHead>
                                    <TableHead className="h-10 min-w-[320px] px-3 py-2 align-top">BOM</TableHead>
                                    <TableHead className="h-10 w-[320px] px-3 py-2 align-top">Component</TableHead>
                                    <TableHead className="h-10 w-[230px] min-w-[230px] px-3 py-2 align-top">Warehouse</TableHead>
                                    <TableHead className="h-10 w-[110px] px-3 py-2 align-top">Actions</TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {(groupedView ? groupedRows : ungroupedRows).map((line, index) => {
                                    const lineId = line.id
                                    const refsLabel = groupedView
                                      ? line.ref_group || (line.refs.length ? line.refs.join(",") : "-")
                                      : (line as BomRow & { ref_single: string }).ref_single
                                    const lineRefs = (groupedView ? line.refs || [] : [(line as BomRow & { ref_single: string }).ref_single]).map(
                                      (r) => [r, toNumber(line.qty_per_board) || 1] as [string, number]
                                    )
                                    const neededTotal =
                                      line.qty_override_total != null
                                        ? toNumber(line.qty_override_total)
                                        : toNumber(line.qty_per_board) * toNumber(selectedBom.qty_planned)
                                    const availabilityRow = availabilityByLineId.get(lineId)
                                    const inStock = availabilityRow ? toNumber(availabilityRow.in_stock) : 0
                                    const remaining = availabilityRow?.remaining != null ? toNumber(availabilityRow.remaining) : neededTotal
                                    const placedTotal = toNumber(availabilityRow?.placed_total ?? 0)
                                    const here = availabilityRow?.here ?? null
                                    const elsewhere = availabilityRow?.elsewhere ?? []
                                    const shortageFromApi = availabilityRow ? availabilityRow.shortage : inStock < remaining
                                    const shortage = line.dnp ? false : shortageFromApi
                                    const coveredElsewhere = shortage && availabilityRow?.status === "elsewhere"
                                    const coveredIncoming = shortage && availabilityRow?.status === "incoming"
                                    const isExact = !line.dnp && remaining > 0 && Math.abs(inStock - remaining) < 0.000001
                                    const hereName = here?.warehouse_id
                                      ? warehouseNameById.get(here.warehouse_id) || "This warehouse"
                                      : "All warehouses"
                                    const locations = availabilityRow?.locations || []
                                    return (
                                      <TableRow
                                        key={`${lineId}-${refsLabel}`}
                                        className={cn(
                                          "align-top",
                                          index % 2 === 0 ? "bg-muted/20" : "bg-background",
                                          highlightedLineId === lineId ? "bg-amber-100/40" : undefined,
                                        )}
                                        onMouseEnter={() => sendIbomHover(lineRefs, lineId)}
                                        onMouseLeave={() => sendIbomHover(null, lineId)}
                                      >
                                        <TableCell className="px-3 py-2 align-top">
                                          <p className="font-semibold text-foreground">#{index + 1}</p>
                                          <p className="text-[11px] font-semibold text-muted-foreground">{line.qty_per_board}x</p>
                                          <p className="text-[11px] font-semibold text-foreground">{neededTotal}</p>
                                        </TableCell>
                                        <TableCell className="px-3 py-2 align-top">
                                          {groupedView && line.refs && line.refs.length > 0 ? (
                                            <p className="font-medium text-emerald-700">
                                              {line.refs.map((ref, refIndex) => (
                                                <span key={ref}>
                                                  {refIndex > 0 ? ", " : null}
                                                  <span
                                                    className="cursor-pointer hover:underline"
                                                    onMouseEnter={(e) => {
                                                      e.stopPropagation()
                                                      sendIbomHover([[ref, toNumber(line.qty_per_board) || 1]], lineId)
                                                    }}
                                                    onMouseLeave={(e) => {
                                                      e.stopPropagation()
                                                      sendIbomHover(lineRefs, lineId)
                                                    }}
                                                  >
                                                    {ref}
                                                  </span>
                                                </span>
                                              ))}
                                            </p>
                                          ) : (
                                            <p className="font-medium text-emerald-700">{refsLabel || "-"}</p>
                                          )}
                                          <p className="text-[11px] text-muted-foreground">
                                            {(groupedView ? line.refs.length : 1) || 1} ref{(groupedView ? line.refs.length : 1) === 1 ? "" : "s"}
                                          </p>
                                          <div className="mt-1">
                                            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">
                                              {lineBadge(line)}
                                            </span>
                                          </div>
                                        </TableCell>
                                        <TableCell className="px-3 py-2 align-top">
                                          <div className="space-y-0.5 text-[12px] leading-tight">
                                            <div className="grid grid-cols-[86px_1fr] gap-x-2">
                                              <span className="font-semibold text-foreground">Value:</span>
                                              <span className={line.needs_review ? "font-medium text-amber-700" : ""}>{line.value || "-"}</span>
                                            </div>
                                            <div className="grid grid-cols-[86px_1fr] gap-x-2">
                                              <span className="font-semibold text-foreground">Footprint:</span>
                                              <Tooltip>
                                                <TooltipTrigger asChild>
                                                  <span className="truncate">{line.footprint || "-"}</span>
                                                </TooltipTrigger>
                                                <TooltipContent>
                                                  <span className="block max-w-[420px] whitespace-normal">
                                                    {line.footprint || "-"}
                                                  </span>
                                                </TooltipContent>
                                              </Tooltip>
                                            </div>
                                            <div className="grid grid-cols-[86px_1fr] gap-x-2">
                                              <span className="font-semibold text-foreground">Description:</span>
                                              <Tooltip>
                                                <TooltipTrigger asChild>
                                                  <span className="truncate">{line.bom_description || "-"}</span>
                                                </TooltipTrigger>
                                                <TooltipContent>
                                                  <span className="block max-w-[420px] whitespace-normal">
                                                    {line.bom_description || "-"}
                                                  </span>
                                                </TooltipContent>
                                              </Tooltip>
                                            </div>
                                            <div className="grid grid-cols-[86px_1fr] gap-x-2">
                                              <span className="font-semibold text-foreground">Datasheet:</span>
                                              <span>
                                                {line.datasheet ? (
                                                  line.datasheet.startsWith("http://") || line.datasheet.startsWith("https://") ? (
                                                    <a
                                                      href={line.datasheet}
                                                      target="_blank"
                                                      rel="noreferrer"
                                                      className="text-primary hover:underline"
                                                    >
                                                      Open
                                                    </a>
                                                  ) : (
                                                    line.datasheet
                                                  )
                                                ) : (
                                                  "-"
                                                )}
                                              </span>
                                            </div>
                                            {line.qty_override_total != null ? (
                                              <div className="grid grid-cols-[86px_1fr] gap-x-2">
                                                <span className="font-semibold text-foreground">Override:</span>
                                                <span>{toNumber(line.qty_override_total)}</span>
                                              </div>
                                            ) : null}
                                            <div className="mt-1 flex flex-wrap gap-1">
                                              {line.dnp ? (
                                                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                                                  DNP
                                                </span>
                                              ) : null}
                                              {line.exclude_from_bom ? (
                                                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                                                  Excl. BOM
                                                </span>
                                              ) : null}
                                              {line.needs_review ? (
                                                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                                                  Needs review
                                                </span>
                                              ) : null}
                                              {line._valueMismatch ? (
                                                <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700" title="Multiple values across grouped lines">
                                                  ! Value
                                                </span>
                                              ) : null}
                                              {line._footprintMismatch ? (
                                                <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700" title="Multiple footprints across grouped lines">
                                                  ! Footprint
                                                </span>
                                              ) : null}
                                              {line._bomDescriptionMismatch ? (
                                                <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700" title="Multiple descriptions across grouped lines">
                                                  ! Desc
                                                </span>
                                              ) : null}
                                            </div>
                                          </div>
                                        </TableCell>
                                        <TableCell className="px-3 py-2 align-top">
                                          {line.component ? (
                                            <div className="space-y-0.5 text-[12px] leading-tight">
                                              <div className="grid grid-cols-[96px_1fr] gap-x-2">
                                                <span className="font-semibold text-foreground">Component:</span>
                                                <ComponentInfoPopover
                                                  component={{
                                                    id: line.component_detail?.id || line.component,
                                                    name: line.component_detail?.name || line.component_name || line.component,
                                                    description: line.component_detail?.description || null,
                                                    primary_image_url: line.component_detail?.primary_image_url || null,
                                                    category: line.component_detail?.category || null,
                                                  }}
                                                  openOnHover
                                                >
                                                  <Link
                                                    to={`/store/component/${line.component}`}
                                                    className="truncate text-primary hover:underline"
                                                  >
                                                    {line.component_name || line.component}
                                                  </Link>
                                                </ComponentInfoPopover>
                                              </div>
                                              <div className="grid grid-cols-[96px_1fr] gap-x-2">
                                                <span className="font-semibold text-foreground">ID:</span>
                                                <span className="truncate font-mono text-xs text-muted-foreground">{line.component}</span>
                                              </div>
                                              <div className="grid grid-cols-[96px_1fr] gap-x-2">
                                                <span className="font-semibold text-foreground" title="Internal price per piece">Price:</span>
                                                {line.component_detail?.internal_price != null ? (
                                                  <span className="tabular-nums">
                                                    <span className="whitespace-nowrap">{formatPrice(line.component_detail.internal_price)}</span>
                                                    {neededTotal > 0 ? (
                                                      <span className="whitespace-nowrap text-muted-foreground">
                                                        {" "}· Σ {formatPrice(line.component_detail.internal_price * neededTotal)}
                                                      </span>
                                                    ) : null}
                                                  </span>
                                                ) : (
                                                  <span className="text-muted-foreground">not set</span>
                                                )}
                                              </div>
                                              {line.component_kicad_footprint ? (
                                                <div className="grid grid-cols-[96px_1fr] gap-x-2">
                                                  <span className="font-semibold text-foreground">KiCAD:Footprint:</span>
                                                  <Tooltip>
                                                    <TooltipTrigger asChild>
                                                      <span className="truncate">{line.component_kicad_footprint}</span>
                                                    </TooltipTrigger>
                                                    <TooltipContent>
                                                      <span className="block max-w-[420px] whitespace-normal">
                                                        {line.component_kicad_footprint}
                                                      </span>
                                                    </TooltipContent>
                                                  </Tooltip>
                                                </div>
                                              ) : null}
                                              <div className="grid grid-cols-[96px_1fr] gap-x-2">
                                                <span className="font-semibold text-foreground">Description:</span>
                                                <Tooltip>
                                                  <TooltipTrigger asChild>
                                                    <span className="truncate">
                                                      {line.component_detail?.description || line.bom_description || "-"}
                                                    </span>
                                                  </TooltipTrigger>
                                                  <TooltipContent>
                                                    <span className="block max-w-[420px] whitespace-normal">
                                                      {line.component_detail?.description || line.bom_description || "-"}
                                                    </span>
                                                  </TooltipContent>
                                                </Tooltip>
                                              </div>
                                            </div>
                                          ) : (
                                            <span className="text-[13px] text-muted-foreground">Unlinked</span>
                                          )}
                                        </TableCell>
                                        <TableCell
                                          className={cn(
                                            "px-3 py-2 align-top",
                                            line.dnp
                                              ? "bg-muted/40"
                                              : coveredElsewhere || coveredIncoming
                                                ? "bg-orange-100/70"
                                                : shortage
                                                  ? "bg-rose-100/70"
                                                  : isExact
                                                    ? "bg-amber-100/70"
                                                    : "bg-emerald-100/70",
                                          )}
                                        >
                                          <div className="space-y-1.5 text-[12px]">
                                            <div className="flex items-center gap-3">
                                              <StockTip tip={`Available for this line in ${hereName}: on hand minus what others reserve`}>
                                                <span
                                                  className={cn(
                                                    "inline-flex items-center gap-1 text-lg font-bold leading-none",
                                                    line.dnp
                                                      ? "text-muted-foreground"
                                                      : coveredElsewhere || coveredIncoming
                                                        ? "text-orange-800"
                                                        : shortage
                                                          ? "text-rose-700"
                                                          : isExact
                                                            ? "text-amber-800"
                                                            : "text-emerald-800",
                                                  )}
                                                >
                                                  <PackageCheck className="h-4 w-4" />
                                                  {inStock}
                                                </span>
                                              </StockTip>
                                              <StockTip
                                                tip={
                                                  placedTotal > 0
                                                    ? `Still needed (${placedTotal} of ${neededTotal} already placed)`
                                                    : "Needed for this line"
                                                }
                                              >
                                                <span className="inline-flex items-center gap-1 text-sm font-semibold text-foreground">
                                                  <Crosshair className="h-3.5 w-3.5 text-muted-foreground" />
                                                  {remaining}
                                                </span>
                                              </StockTip>
                                              <span className="ml-auto text-[11px] text-muted-foreground">
                                                {line.dnp
                                                  ? "DNP"
                                                  : coveredIncoming
                                                    ? "Incoming"
                                                    : coveredElsewhere
                                                      ? "Other warehouse"
                                                      : shortage
                                                        ? "Missing"
                                                        : isExact
                                                          ? "Exact"
                                                          : "OK"}
                                              </span>
                                            </div>
                                            {here ? (
                                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
                                                <StockTip tip="Warehouse this BOM draws from">
                                                  <span className="inline-flex items-center gap-0.5 font-medium text-foreground">
                                                    <Warehouse className="h-3 w-3" />
                                                    {hereName}
                                                  </span>
                                                </StockTip>
                                                <StockTip tip={`On hand in ${hereName}`}>
                                                  <span className="inline-flex items-center gap-0.5">
                                                    <Package className="h-3 w-3" />
                                                    {here.on_hand}
                                                  </span>
                                                </StockTip>
                                                {here.reserved_by_others + here.reserved_by_this_line > 0 ? (
                                                  <StockTip
                                                    tip={`Reserved in ${hereName} in total: ${here.reserved_by_others} by others (BOMs, manual reservations, transfers)${
                                                      here.reserved_by_this_line > 0 ? `, ${here.reserved_by_this_line} by this BOM` : ""
                                                    }`}
                                                  >
                                                    <span className="inline-flex items-center gap-0.5">
                                                      <Lock className="h-3 w-3" />
                                                      {here.reserved_by_others + here.reserved_by_this_line}
                                                    </span>
                                                  </StockTip>
                                                ) : null}
                                                {(here.incoming ?? 0) > 0 ? (
                                                  <StockTip tip={`On its way to ${hereName}: ordered purchases and open transfers`}>
                                                    <span className="inline-flex items-center gap-0.5 text-sky-800">
                                                      <Truck className="h-3 w-3" />
                                                      {here.incoming}
                                                    </span>
                                                  </StockTip>
                                                ) : null}
                                                {locations.length > 0 ? (
                                                  <StockTip
                                                    tip={
                                                      <span className="block space-y-0.5">
                                                        {locations.map((loc) => (
                                                          <span key={loc.packet_id} className="block">
                                                            {loc.location}: {loc.quantity}
                                                          </span>
                                                        ))}
                                                      </span>
                                                    }
                                                  >
                                                    <span className="inline-flex items-center gap-0.5">
                                                      <MapPin className="h-3 w-3" />
                                                      {locations.length}
                                                    </span>
                                                  </StockTip>
                                                ) : null}
                                              </div>
                                            ) : line.component ? (
                                              <p className="text-muted-foreground">No stock</p>
                                            ) : null}
                                            {elsewhere.length > 0 ? (
                                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
                                                {elsewhere.map((other) => (
                                                  <StockTip
                                                    key={other.warehouse_id}
                                                    tip="Free in another warehouse. Not counted here, needs a transfer."
                                                  >
                                                    <span className="inline-flex items-center gap-0.5">
                                                      <ArrowRightLeft className="h-3 w-3" />
                                                      {warehouseNameById.get(other.warehouse_id) || "Other"} {other.free}
                                                    </span>
                                                  </StockTip>
                                                ))}
                                              </div>
                                            ) : null}
                                            {availabilityRow?.requested &&
                                            (availabilityRow.requested.open_quantity > 0 ||
                                              availabilityRow.requested.ordered_quantity > 0 ||
                                              (availabilityRow.requested.transfer_quantity ?? 0) > 0) ? (
                                              <div className="flex flex-wrap items-center gap-x-2 text-sky-800">
                                                {(availabilityRow.requested.transfers || []).map((transfer) => (
                                                  <StockTip
                                                    key={transfer.id}
                                                    tip={`Open transfer from ${transfer.source_warehouse_name}. Mark it done on the Transfers page once the packets are moved.`}
                                                  >
                                                    <Link to="/store/transfer" className="inline-flex items-center gap-0.5 hover:underline">
                                                      <ArrowRightLeft className="h-3 w-3" />
                                                      {transfer.quantity}
                                                    </Link>
                                                  </StockTip>
                                                ))}
                                                {availabilityRow.requested.open_quantity > 0 ? (
                                                  <StockTip
                                                    tip={`Requested for purchase${
                                                      availabilityRow.requested.target_location_name
                                                        ? `, to ${availabilityRow.requested.target_location_name}`
                                                        : ""
                                                    }`}
                                                  >
                                                    <span className="inline-flex items-center gap-0.5">
                                                      <ShoppingCart className="h-3 w-3" />
                                                      {availabilityRow.requested.open_quantity}
                                                    </span>
                                                  </StockTip>
                                                ) : null}
                                                {availabilityRow.requested.ordered_quantity > 0 ? (
                                                  <StockTip tip="Already on a purchase order">
                                                    <span className="inline-flex items-center gap-0.5">
                                                      <Truck className="h-3 w-3" />
                                                      {availabilityRow.requested.ordered_quantity}
                                                    </span>
                                                  </StockTip>
                                                ) : null}
                                              </div>
                                            ) : null}
                                            {availabilityData?.home_location_full_path != null &&
                                            availabilityRow?.total_in_home != null ? (
                                              <StockTip tip={`In your home location ${availabilityData.home_location_full_path}`}>
                                                <span className="inline-flex items-center gap-0.5 text-muted-foreground">
                                                  <Home className="h-3 w-3" />
                                                  {availabilityRow.total_in_home}
                                                </span>
                                              </StockTip>
                                            ) : null}
                                            {quantityToTransfer(availabilityRow) > 0 &&
                                            !isBomClosed(selectedBom.status) &&
                                            selectedBom.series_kind !== "template" &&
                                            selectedBom.stock_warehouse ? (
                                              <Button
                                                variant="outline"
                                                size="sm"
                                                className="mr-1 h-7 bg-background px-2 text-xs"
                                                disabled={transferMutation.isPending}
                                                onClick={() => transferMutation.mutate(lineId)}
                                                title="Hold the parts in the other warehouse and list them on the Transfers page"
                                              >
                                                <ArrowRightLeft className="mr-1 h-3 w-3" />
                                                Transfer {quantityToTransfer(availabilityRow)}
                                              </Button>
                                            ) : null}
                                            {quantityToRequest(availabilityRow) >
                                              toNumber(availabilityRow?.requested?.open_quantity ?? 0) &&
                                            line.component &&
                                            !isBomClosed(selectedBom.status) &&
                                            selectedBom.series_kind !== "template" ? (
                                              <Button
                                                variant="outline"
                                                size="sm"
                                                className="h-7 bg-background px-2 text-xs"
                                                onClick={() =>
                                                  setRequestTarget({
                                                    lineId,
                                                    componentId: line.component!,
                                                    componentName:
                                                      line.component_detail?.name || line.component_name || "Component",
                                                    quantity: quantityToRequest(availabilityRow),
                                                    targetLocation:
                                                      availabilityRow?.requested?.target_location_id ||
                                                      selectedBom.stock_warehouse ||
                                                      availabilityData?.warehouse_id ||
                                                      null,
                                                  })
                                                }
                                              >
                                                <ShoppingCart className="mr-1 h-3 w-3" />
                                                {availabilityRow?.requested?.open_id
                                                  ? "Update request"
                                                  : `Request ${quantityToRequest(availabilityRow)}`}
                                              </Button>
                                            ) : null}
                                          </div>
                                        </TableCell>
                                        <TableCell className="px-3 py-2 align-top">
                                          <div className="inline-flex items-center rounded-md border border-input">
                                            <BomLineAction
                                              title="Edit value, footprint and description"
                                              disabled={isBomClosed(selectedBom.status)}
                                              onClick={() => {
                                                const nextValue = window.prompt("Value", line.value || "")
                                                if (nextValue == null) return
                                                const nextFootprint = window.prompt("Footprint", line.footprint || "")
                                                if (nextFootprint == null) return
                                                const nextDescription = window.prompt("Description", line.bom_description || "")
                                                if (nextDescription == null) return
                                                updateLineMutation.mutate({
                                                  lineId,
                                                  payload: {
                                                    value: nextValue,
                                                    footprint: nextFootprint,
                                                    bom_description: nextDescription,
                                                  },
                                                })
                                              }}
                                            >
                                              <Pencil className="h-3.5 w-3.5" />
                                            </BomLineAction>
                                            <BomLineAction
                                              title={line.component ? "Relink to another component" : "Link a component"}
                                              disabled={isBomClosed(selectedBom.status)}
                                              onClick={() => openLinkSheet(line)}
                                            >
                                              <Link2 className="h-3.5 w-3.5" />
                                            </BomLineAction>
                                            <DropdownMenu>
                                              <DropdownMenuTrigger asChild>
                                                <button
                                                  type="button"
                                                  title="More actions"
                                                  aria-label="More actions"
                                                  disabled={isBomClosed(selectedBom.status)}
                                                  className="inline-flex h-7 w-7 items-center justify-center rounded-r-[5px] hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
                                                >
                                                  <MoreHorizontal className="h-3.5 w-3.5" />
                                                </button>
                                              </DropdownMenuTrigger>
                                              <DropdownMenuContent align="end" className="w-52">
                                                {line.component ? (
                                                  <DropdownMenuItem
                                                    onSelect={() =>
                                                      updateLineMutation.mutate({ lineId, payload: { component: null } })
                                                    }
                                                  >
                                                    <Link2Off className="mr-2 h-3.5 w-3.5" />
                                                    Unlink component
                                                  </DropdownMenuItem>
                                                ) : null}
                                                <DropdownMenuCheckboxItem
                                                  checked={line.dnp}
                                                  onCheckedChange={(checked) =>
                                                    updateLineMutation.mutate({ lineId, payload: { dnp: checked === true } })
                                                  }
                                                >
                                                  Do not populate (DNP)
                                                </DropdownMenuCheckboxItem>
                                                <DropdownMenuCheckboxItem
                                                  checked={line.exclude_from_bom}
                                                  onCheckedChange={(checked) =>
                                                    updateLineMutation.mutate({
                                                      lineId,
                                                      payload: { exclude_from_bom: checked === true },
                                                    })
                                                  }
                                                >
                                                  Exclude from BOM
                                                </DropdownMenuCheckboxItem>
                                                <DropdownMenuSeparator />
                                                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                                                  PCB side
                                                </DropdownMenuLabel>
                                                <DropdownMenuRadioGroup
                                                  value={line.side || "both"}
                                                  onValueChange={(side) =>
                                                    updateLineMutation.mutate({ lineId, payload: { side } })
                                                  }
                                                >
                                                  <DropdownMenuRadioItem value="both">Both</DropdownMenuRadioItem>
                                                  <DropdownMenuRadioItem value="top">Top</DropdownMenuRadioItem>
                                                  <DropdownMenuRadioItem value="bottom">Bottom</DropdownMenuRadioItem>
                                                </DropdownMenuRadioGroup>
                                                <DropdownMenuSeparator />
                                                <DropdownMenuItem
                                                  className="text-rose-700 focus:text-rose-700"
                                                  onSelect={() => {
                                                    if (!window.confirm("Delete this BOM line?")) return
                                                    deleteLineMutation.mutate(lineId)
                                                  }}
                                                >
                                                  <Trash2 className="mr-2 h-3.5 w-3.5" />
                                                  Delete line
                                                </DropdownMenuItem>
                                              </DropdownMenuContent>
                                            </DropdownMenu>
                                          </div>
                                          {line.dnp || line.exclude_from_bom || (line.side && line.side !== "both") ? (
                                            <div className="mt-1.5 flex flex-wrap gap-1">
                                              {line.dnp ? (
                                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">DNP</span>
                                              ) : null}
                                              {line.exclude_from_bom ? (
                                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">Excluded</span>
                                              ) : null}
                                              {line.side && line.side !== "both" ? (
                                                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                                                  {line.side === "top" ? "Top" : "Bottom"}
                                                </span>
                                              ) : null}
                                            </div>
                                          ) : null}
                                        </TableCell>
                                      </TableRow>
                                    )
                                  })}
                                  {(groupedView ? groupedRows.length === 0 : ungroupedRows.length === 0) ? (
                                    <TableRow>
                                      <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                                        No BOM rows.
                                      </TableCell>
                                    </TableRow>
                                  ) : null}
                                </TableBody>
                              </Table>
                              </TooltipProvider>
                            </div>
                          </div>
                        ) : null}

                        {activeTab === "production" ? (
                          <div className="space-y-3">
                            <div className="flex flex-wrap justify-end gap-2">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={!ibomIframeSrc}
                                title={ibomIframeSrc ? "Open the interactive BOM in a new tab" : "No iBOM uploaded for this series"}
                                onClick={openIbomInNewTab}
                              >
                                <ExternalLink className="mr-1.5 h-4 w-4" />
                                Open iBOM
                              </Button>
                              <ExportPdfButton bomId={selectedBom.id} kind="sourcing" label="Sourcing list PDF" />
                              <ExportPdfButton bomId={selectedBom.id} kind="production" label="Progress PDF" />
                            </div>
                            <form onSubmit={handleScanSubmit} className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
                              <Input
                                ref={scanInputRef}
                                value={scanInput}
                                onChange={(e) => setScanInput(e.target.value)}
                                placeholder="Scan barcode or search..."
                              />
                              <Button
                                type="button"
                                variant="outline"
                                disabled={
                                  scanLookupMutation.isPending
                                  || scanCommitMutation.isPending
                                  || Boolean(scanActionTarget)
                                  || Boolean(pendingNotInBomConfirmation)
                                }
                                onClick={openFindPacketSheet}
                              >
                                Find packet
                              </Button>
                              <Button
                                type="submit"
                                disabled={
                                  scanLookupMutation.isPending
                                  || scanCommitMutation.isPending
                                  || Boolean(scanActionTarget)
                                  || Boolean(pendingNotInBomConfirmation)
                                  || !scanInput.trim()
                                }
                              >
                                Scan
                              </Button>
                            </form>

                            <div className="flex flex-wrap items-center gap-2">
                              {(["FIND", "SOURCED", "PLACED"] as const).map((mode) => (
                                <Button
                                  key={mode}
                                  size="sm"
                                  variant={scannerMode === mode ? "default" : "outline"}
                                  disabled={
                                    scanLookupMutation.isPending
                                    || scanCommitMutation.isPending
                                    || Boolean(scanActionTarget)
                                    || Boolean(pendingNotInBomConfirmation)
                                  }
                                  onClick={() => setScannerMode(mode)}
                                >
                                  {mode}
                                </Button>
                              ))}
                              {scannerMode === "SOURCED" ? (
                                <div
                                  className="inline-flex items-stretch overflow-hidden rounded-md border border-input"
                                  title="Packets: each scanned bag goes whole to the work bin and counts as sourced at once. Count: enter the exact number of pieces taken out."
                                >
                                  {(
                                    [
                                      { key: "packets", label: "Packets" },
                                      { key: "count", label: "Count" },
                                    ] as const
                                  ).map(({ key, label }) => (
                                    <button
                                      key={key}
                                      type="button"
                                      onClick={() => setSourceKind(key)}
                                      className={cn(
                                        "h-8 px-2.5 text-sm border-r border-input last:border-r-0",
                                        sourceKind === key ? "bg-secondary font-medium" : "bg-background hover:bg-accent",
                                      )}
                                    >
                                      {label}
                                    </button>
                                  ))}
                                </div>
                              ) : null}
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => undoMutation.mutate()}
                                disabled={isBomClosed(selectedBom.status) || undoMutation.isPending}
                                title="Undo the last scan; a placed one returns its parts to stock"
                              >
                                Undo last scan
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8"
                                title={soundMuted ? "Scan sounds off — click to turn on" : "Scan sounds on — click to mute"}
                                onClick={() => {
                                  const next = !soundMuted
                                  setScanSoundMuted(next)
                                  setSoundMuted(next)
                                  if (!next) playScanSound("good")
                                }}
                              >
                                {soundMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                              </Button>
                            </div>
                            {scannerMode === "SOURCED" ? (
                              <p className="text-xs text-muted-foreground">
                                {sourceKind === "packets"
                                  ? "Scan bags to move them whole to the work bin — each bag is booked as sourced right away, up to what the line still needs."
                                  : "Scan a bag and enter how many pieces you take out of it."}
                                {" "}A wrong part only beeps — just scan the next bag.
                              </p>
                            ) : null}

                            <div className="flex flex-wrap items-center gap-2">
                              <div
                                className="inline-flex overflow-hidden rounded-md border border-input"
                                title="Which PCB side is being populated — the other side is greyed out, not hidden"
                              >
                                {(
                                  [
                                    { key: "all", label: "Both sides" },
                                    { key: "top", label: "Top" },
                                    { key: "bottom", label: "Bottom" },
                                  ] as const
                                ).map(({ key, label }) => (
                                  <button
                                    key={key}
                                    type="button"
                                    onClick={() => setSideFilter(key)}
                                    className={cn(
                                      "h-8 px-2.5 text-sm border-r border-input last:border-r-0",
                                      sideFilter === key ? "bg-secondary font-medium" : "bg-background hover:bg-accent",
                                    )}
                                  >
                                    {label}
                                  </button>
                                ))}
                              </div>
                              <div
                                className="inline-flex overflow-hidden rounded-md border border-input"
                                title="How the components below are displayed"
                              >
                                {(
                                  [
                                    { key: "component", label: "Group by component" },
                                    { key: "line", label: "By line" },
                                    { key: "tree", label: "Locations tree" },
                                  ] as const
                                ).map(({ key, label }) => (
                                  <button
                                    key={key}
                                    type="button"
                                    onClick={() => setProductionViewMode(key)}
                                    className={cn(
                                      "h-8 px-2.5 text-sm border-r border-input last:border-r-0",
                                      productionViewMode === key ? "bg-secondary font-medium" : "bg-background hover:bg-accent",
                                    )}
                                  >
                                    {label}
                                  </button>
                                ))}
                              </div>
                              <div
                                className="inline-flex items-stretch overflow-hidden rounded-md border border-input"
                                title={
                                  scannerMode === "SOURCED"
                                    ? "Where fully sourced lines go (Source mode), in the table and in the locations tree"
                                    : "Where fully placed lines go, in the table and in the locations tree"
                                }
                              >
                                <span className="flex h-8 items-center gap-1 border-r border-input bg-muted/40 px-2 text-xs text-muted-foreground">
                                  <PackageCheck className="h-3.5 w-3.5" />
                                  {scannerMode === "SOURCED" ? "Sourced" : "Placed"}
                                </span>
                                {(
                                  [
                                    { key: "inline", label: "In place" },
                                    { key: "end", label: "At end" },
                                    { key: "hidden", label: "Hidden" },
                                  ] as const
                                ).map(({ key, label }) => (
                                  <button
                                    key={key}
                                    type="button"
                                    onClick={() => setPlacedRowsMode(key)}
                                    className={cn(
                                      "h-8 px-2.5 text-sm border-r border-input last:border-r-0",
                                      placedRowsMode === key ? "bg-secondary font-medium" : "bg-background hover:bg-accent",
                                    )}
                                  >
                                    {label}
                                  </button>
                                ))}
                              </div>
                            </div>

                            <div className="grid gap-2 rounded-md border border-border/70 bg-muted/15 p-2 text-xs sm:grid-cols-2">
                              <label className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-background px-2 py-1.5">
                                <span className="leading-tight">
                                  <span className="block font-medium text-foreground">Follow iBOM hover</span>
                                  <span className="block text-muted-foreground">Auto-focus table row while moving in iBOM.</span>
                                </span>
                                <Switch checked={followIbomHover} onCheckedChange={setFollowIbomHover} />
                              </label>
                              <label className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-background px-2 py-1.5">
                                <span className="leading-tight">
                                  <span className="block font-medium text-foreground">Lock iBOM to scanned part</span>
                                  <span className="block text-muted-foreground">
                                    {ibomPinnedRef ? (
                                      <>
                                        Locked on <span className="font-mono font-medium text-foreground">{ibomPinnedRef}</span> ·{" "}
                                        <button
                                          type="button"
                                          className="text-primary hover:underline"
                                          onClick={(event) => {
                                            event.preventDefault()
                                            unpinIbom()
                                          }}
                                        >
                                          Unlock
                                        </button>
                                      </>
                                    ) : (
                                      "A scan keeps iBOM on its part until the next scan."
                                    )}
                                  </span>
                                </span>
                                <Switch
                                  checked={lockIbomToScan}
                                  onCheckedChange={(checked) => {
                                    setLockIbomToScan(checked)
                                    if (!checked && ibomPinnedRef) unpinIbom()
                                  }}
                                />
                              </label>
                              <label className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-background px-2 py-1.5">
                                <span className="leading-tight">
                                  <span className="block font-medium text-foreground">Sync 100% to iBOM</span>
                                  <span className="block text-muted-foreground">Auto-check refs only when row reaches full sourced/placed.</span>
                                </span>
                                <Switch checked={autoSyncIbomCompletion} onCheckedChange={setAutoSyncIbomCompletion} />
                              </label>
                            </div>

                            {unresolvedScannerLines > 0 ? (
                              <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-800">
                                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                <span>
                                  {unresolvedScannerLines} BOM {unresolvedScannerLines === 1 ? "line has" : "lines have"} no linked
                                  component. Resolve the assignment in the BOM view before placing.
                                </span>
                              </div>
                            ) : null}

                            {ibomValidation && ibomValidation.count > 0 ? (
                              <IbomValidationNotice validation={ibomValidation} onRefClick={pointIbomTo} />
                            ) : null}

                            {productionViewMode === "tree" ? (
                              <LocationsTreeView
                                locations={locationsTree || []}
                                availabilityByLineId={availabilityByLineId}
                                findScannerRow={findScannerRow}
                                highlightInIbom={pointIbomTo}
                                openScanAction={openScanAction}
                                onChangeComponent={openLinkSheet}
                                disabled={isBomClosed(selectedBom.status)}
                                placedRowsMode={placedRowsMode}
                                doneMode={scannerMode}
                              />
                            ) : (
                            <>
                            <div className="rounded-md border border-border/70 bg-muted/10 p-2">
                              <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] leading-tight">
                                <span className="font-medium text-foreground">Assembly progress</span>
                                <span className="text-muted-foreground">Need: {formatQty(assemblyProgress.needed)}</span>
                                <span className="text-amber-700">Sourced: {formatQty(assemblyProgress.sourced)}</span>
                                <span className="text-emerald-700">Placed: {formatQty(assemblyProgress.placed)}</span>
                                <span className="text-muted-foreground">{Math.round(assemblyProgress.placedPct)}%</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <div className="flex h-2 w-full flex-1 overflow-hidden rounded-full bg-muted">
                                  <BarSegment colorClass="bg-amber-400" totalPct={assemblyProgress.sourcedPct} otherPct={assemblyProgress.sourcedOtherPct} />
                                  <BarSegment colorClass="bg-emerald-500" totalPct={assemblyProgress.placedPct} otherPct={assemblyProgress.placedOtherPct} />
                                  <BarSegment colorClass="bg-muted" totalPct={assemblyProgress.emptyPct} otherPct={assemblyProgress.emptyOtherPct} />
                                </div>
                                {assemblyProgress.sourcedOverflow > 0 ? (
                                  <span className="inline-flex rounded border border-amber-300 bg-amber-100 px-1 py-0.5 text-[10px] font-medium text-amber-800">
                                    (+{formatQty(assemblyProgress.sourcedOverflow)})
                                  </span>
                                ) : null}
                                {assemblyProgress.placedOverflow > 0 ? (
                                  <span className="inline-flex rounded border border-emerald-300 bg-emerald-100 px-1 py-0.5 text-[10px] font-medium text-emerald-800">
                                    (+{formatQty(assemblyProgress.placedOverflow)})
                                  </span>
                                ) : null}
                              </div>
                            </div>

                            <div className="overflow-hidden rounded-lg border border-border/70">
                              <Table>
                                <TableHeader className="bg-muted/40">
                                  <TableRow>
                                    <TableHead className="w-8 pr-0">
                                      {checkedLineIds.size > 0 ? (
                                        <button
                                          type="button"
                                          className="text-[10px] font-normal text-primary hover:underline"
                                          title="Untick all lines (ticks are stored only in this browser)"
                                          onClick={clearCheckedRows}
                                        >
                                          Clear
                                        </button>
                                      ) : null}
                                    </TableHead>
                                    <TableHead>Refs</TableHead>
                                    <TableHead>Value</TableHead>
                                    <TableHead>Component</TableHead>
                                    <TableHead>Progress</TableHead>
                                    <TableHead>Actions</TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {scannerRows.length > 0 ? (
                                    [...displayAssemblyRows, ...displayNotAssembledRows].map((row, rowIndex) => {
                                      const ibomHighlighted = highlightedRefs && (row.refs || []).some((r: string) => highlightedRefs.includes(r))
                                      const rowRefs = (row.refs || []).map((r) => [r, toNumber(row.qty_per_board) || 1] as [string, number])
                                      // DNP / BOM-excluded rows are kept visible but greyed out at the end.
                                      const notAssembled = row.dnp || row.exclude_from_bom
                                      const dimmedBySide = isDimmedBySide(row)
                                      const lineDone = !notAssembled && isLineDone(row, scannerMode)
                                      const rowChecked = isRowChecked(row)
                                      return (
                                      <Fragment key={row.id}>
                                        {notAssembled && rowIndex === displayAssemblyRows.length ? (
                                          <TableRow className="bg-muted/40 hover:bg-muted/40">
                                            <TableCell colSpan={6} className="py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                                              Not assembled — DNP or excluded from BOM
                                            </TableCell>
                                          </TableRow>
                                        ) : null}
                                        <TableRow
                                          ref={(element) => {
                                            scannerRowRefs.current[row.id] = element
                                          }}
                                          tabIndex={-1}
                                          className={cn("text-xs", highlightedLineId === row.id ? "bg-amber-100/50" : undefined, ibomHighlighted ? "ring-2 ring-inset ring-blue-400/60" : undefined, notAssembled ? "text-muted-foreground opacity-60" : lineDone ? "bg-emerald-50/40 text-muted-foreground opacity-60 hover:opacity-100" : dimmedBySide ? "text-muted-foreground/70" : undefined, rowChecked && !notAssembled ? "bg-sky-50/60 dark:bg-sky-950/20" : undefined)}
                                          onMouseEnter={() => {
                                            if (rowRefs.length > 0) {
                                              sendIbomHover(rowRefs, row.id)
                                              // Emit unconditionally: ibom.ready handshake may have been
                                              // missed (iBOM in another tab / connected before NI), so
                                              // ibomConnected can be stale-false. Harmless if no iBOM listens.
                                              if (row.refs[0] && !ibomPinnedRef) highlightInIbom(row.refs[0])
                                            }
                                          }}
                                          onMouseLeave={() => sendIbomHover(null, row.id)}
                                        >
                                          <TableCell className="w-8 pr-0" onClick={(event) => event.stopPropagation()}>
                                            <Checkbox
                                              checked={rowChecked}
                                              onCheckedChange={(value) => toggleRowChecked(row, value === true)}
                                              aria-label="Tick off this line (stored only in this browser)"
                                              title="Tick off this line — stored only in this browser"
                                            />
                                          </TableCell>
                                          <TableCell
                                            className={ibomConnected ? "cursor-pointer hover:text-primary" : undefined}
                                            onClick={() => {
                                              const firstRef = row.refs?.[0]
                                              if (firstRef) pointIbomTo(firstRef)
                                            }}
                                          >
                                            {row.refs && row.refs.length > 0 ? (
                                              row.refs.map((ref, refIndex) => (
                                                <span key={ref}>
                                                  {refIndex > 0 ? ", " : null}
                                                  <span
                                                    className="cursor-pointer hover:underline"
                                                    onMouseEnter={(e) => {
                                                      e.stopPropagation()
                                                      sendIbomHover([[ref, toNumber(row.qty_per_board) || 1]], row.id)
                                                    }}
                                                    onMouseLeave={(e) => {
                                                      e.stopPropagation()
                                                      sendIbomHover(rowRefs, row.id)
                                                    }}
                                                  >
                                                    {ref}
                                                  </span>
                                                </span>
                                              ))
                                            ) : (
                                              row.ref_group || "-"
                                            )}
                                          </TableCell>
                                          <TableCell>
                                            {row.value || "-"}
                                            {row.dnp ? (
                                              <span className="ml-1.5 rounded border border-border px-1 py-0.5 text-[10px] uppercase">DNP</span>
                                            ) : null}
                                            {row.exclude_from_bom ? (
                                              <span className="ml-1.5 rounded border border-border px-1 py-0.5 text-[10px] uppercase">Excl.</span>
                                            ) : null}
                                          </TableCell>
                                          <TableCell>
                                            {row.component ? (
                                              <ComponentInfoPopover
                                                component={{
                                                  id: row.component_detail?.id || row.component,
                                                  name: row.component_detail?.name || row.component_name || row.component,
                                                  description: row.component_detail?.description || null,
                                                  primary_image_url: row.component_detail?.primary_image_url || null,
                                                  category: row.component_detail?.category || null,
                                                }}
                                                openOnHover
                                              >
                                                <Link
                                                  to={`/store/component/${row.component}`}
                                                  className="text-primary hover:underline"
                                                >
                                                  {row.component_name || row.component}
                                                </Link>
                                              </ComponentInfoPopover>
                                            ) : (
                                              <span className="text-muted-foreground">Unlinked</span>
                                            )}
                                          </TableCell>
                                          <TableCell>
                                            <LineProgress row={row} />
                                          </TableCell>
                                          <TableCell>
                                            <LineActionButtons
                                              disabled={isBomClosed(selectedBom.status)}
                                              onSource={() => openPacketSheet(row, "SOURCED")}
                                              onPlace={() => openPacketSheet(row, "PLACED")}
                                              onChange={() => openLinkSheet(row)}
                                            />
                                          </TableCell>
                                        </TableRow>
                                        {notAssembled ? null : (
                                        <TableRow className={cn("bg-muted/20", highlightedLineId === row.id ? "bg-amber-100/30" : undefined)}>
                                          <TableCell colSpan={6} className="space-y-1 py-1.5">
                                            {(() => {
                                              if (lineDone) return null
                                              const stockLocations = stockLocationsOf(row)
                                              if (!stockLocations) return null
                                              return (
                                                <StockLocationChips
                                                  locations={stockLocations}
                                                  warehousePath={stockWarehousePath}
                                                  disabled={isBomClosed(selectedBom.status)}
                                                  onPick={(location) =>
                                                    openScanAction(
                                                      row.id,
                                                      location.packet_id,
                                                      location.packet_id,
                                                      scannerMode === "SOURCED" ? "SOURCED" : "PLACED",
                                                    )
                                                  }
                                                />
                                              )
                                            })()}
                                            {row.scans && row.scans.length > 0 ? (
                                              <div className="space-y-0.5">
                                                {row.scans.map((scan) => (
                                                  <div
                                                    key={scan.id}
                                                    className="grid grid-cols-1 gap-x-2 gap-y-0.5 px-2 text-[11px] sm:grid-cols-[60px_1fr_70px_150px_auto]"
                                                  >
                                                    <span
                                                      className={cn(
                                                        "font-medium uppercase leading-tight",
                                                        scan.mode === "placed" ? "text-emerald-700" : "text-primary",
                                                      )}
                                                    >
                                                      {scan.mode}
                                                    </span>
                                                    <span className="min-w-0 leading-tight">
                                                      {scan.resolved_packet_id ? (
                                                        <PacketRef packetId={scan.resolved_packet_id} className="text-[11px]" />
                                                      ) : (
                                                        <span className="font-mono text-muted-foreground">{scan.barcode}</span>
                                                      )}
                                                    </span>
                                                    <span className="leading-tight">
                                                      {toNumber(row.placed) >= toNumber(row.needed) && scan.mode === "sourced" ? null : `Qty: ${toNumber(scan.qty)}`}
                                                    </span>
                                                    <span className="flex items-center gap-1.5 text-muted-foreground leading-tight">
                                                      {new Date(scan.created_at).toLocaleString()}
                                                      {toNumber(scan.stock_deducted) > 0 ? (
                                                        <span
                                                          className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700"
                                                          title="Deducted from warehouse stock; removing this scan returns it."
                                                        >
                                                          −{formatQty(toNumber(scan.stock_deducted))} stock
                                                        </span>
                                                      ) : null}
                                                    </span>
                                                    {scan.mode === "sourced" ? (
                                                      <div className="flex items-center gap-1 sm:justify-end">
                                                        {toNumber(row.placed) >= toNumber(row.needed) ? null : (
                                                          <>
                                                            <Input
                                                              type="number"
                                                              min="0"
                                                              step="any"
                                                              className="h-6 w-20 text-[11px]"
                                                              value={quickPlaceQtyByScan[scan.id] ?? ""}
                                                              placeholder={String(Math.max(toNumber(scan.qty), 1))}
                                                              onChange={(event) =>
                                                                setQuickPlaceQtyByScan((prev) => ({
                                                                  ...prev,
                                                                  [scan.id]: event.target.value,
                                                                }))
                                                              }
                                                              disabled={isBomClosed(selectedBom.status)}
                                                            />
                                                            <Button
                                                              type="button"
                                                              size="sm"
                                                              className="h-6 px-2 text-[11px]"
                                                              disabled={isBomClosed(selectedBom.status) || manualPacketMutation.isPending}
                                                              onClick={() => handleQuickPlaceFromScan(row, scan)}
                                                            >
                                                              Place
                                                            </Button>
                                                          </>
                                                        )}
                                                        <Button
                                                          type="button"
                                                          variant="outline"
                                                          size="sm"
                                                          className="h-6 px-2 text-[11px]"
                                                          disabled={isBomClosed(selectedBom.status) || removeScanMutation.isPending}
                                                          onClick={() => removeScanMutation.mutate(scan.id)}
                                                        >
                                                          Remove
                                                        </Button>
                                                      </div>
                                                    ) : (
                                                      <div className="flex items-center sm:justify-end">
                                                        <Button
                                                          type="button"
                                                          variant="outline"
                                                          size="sm"
                                                          className="h-6 px-2 text-[11px]"
                                                          disabled={isBomClosed(selectedBom.status) || removeScanMutation.isPending}
                                                          onClick={() => removeScanMutation.mutate(scan.id)}
                                                          title={
                                                            toNumber(scan.stock_deducted) > 0
                                                              ? "Remove this placement and return the parts to stock"
                                                              : "Remove this placement"
                                                          }
                                                        >
                                                          {toNumber(scan.stock_deducted) > 0 ? "Remove & return" : "Remove"}
                                                        </Button>
                                                      </div>
                                                    )}
                                                  </div>
                                                ))}
                                              </div>
                                            ) : (
                                              <p className="text-xs text-muted-foreground">No selected bags.</p>
                                            )}
                                          </TableCell>
                                        </TableRow>
                                        )}
                                      </Fragment>
                                    )}).concat(
                                      hiddenPlacedRowsCount > 0 ? (
                                        <TableRow key="hidden-placed" className="hover:bg-transparent">
                                          <TableCell colSpan={6} className="py-1.5 text-center text-[11px] text-muted-foreground">
                                            {hiddenPlacedRowsCount} {scannerMode === "SOURCED" ? "sourced" : "placed"} {hiddenPlacedRowsCount === 1 ? "line" : "lines"} hidden ·{" "}
                                            <button
                                              type="button"
                                              className="text-primary hover:underline"
                                              onClick={() => setPlacedRowsMode("end")}
                                            >
                                              Show at end
                                            </button>
                                          </TableCell>
                                        </TableRow>
                                      ) : [],
                                    )
                                  ) : (
                                    <TableRow>
                                      <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                                        No production rows.
                                      </TableCell>
                                    </TableRow>
                                  )}
                                </TableBody>
                              </Table>
                            </div>
                            </>
                            )}
                          </div>
                        ) : null}

                        {activeTab === "finalize" ? (
                          <div className="space-y-4">
                            <p className="text-sm text-muted-foreground">
                              Stock is deducted from the scanned bag the moment a component is
                              placed, and returned if that scan is removed. Finalize only closes
                              the BOM — it books nothing extra, so lines that were never placed
                              stay in stock. Locking also blocks returning placed stock.
                            </p>
                            <div className="overflow-hidden rounded-lg border border-border/70">
                              <Table>
                                <TableHeader className="bg-muted/40">
                                  <TableRow>
                                    <TableHead>Refs</TableHead>
                                    <TableHead>Linked component</TableHead>
                                    <TableHead>Needed total</TableHead>
                                    <TableHead>Sourced</TableHead>
                                    <TableHead>Placed</TableHead>
                                    <TableHead>Deducted from stock</TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {finalizeRows.map((row) => {
                                    const incomplete = row.placed < row.needed
                                    return (
                                      <TableRow key={row.id} className={incomplete ? "bg-amber-50/60" : undefined}>
                                        <TableCell>{row.ref_group || "-"}</TableCell>
                                        <TableCell>
                                          <span className="flex flex-wrap items-center gap-2">
                                            {row.component_name || "Unlinked"}
                                            {row.source_type === "manual" ? (
                                              <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase text-muted-foreground">
                                                material
                                              </span>
                                            ) : null}
                                          </span>
                                        </TableCell>
                                        <TableCell>{row.needed}</TableCell>
                                        <TableCell>{row.sourced}</TableCell>
                                        <TableCell className={incomplete ? "font-medium text-amber-700" : undefined}>
                                          {row.placed}
                                        </TableCell>
                                        <TableCell
                                          className={row.deducted > 0 ? "font-medium text-emerald-700" : "text-muted-foreground"}
                                        >
                                          {formatQty(row.deducted)}
                                        </TableCell>
                                      </TableRow>
                                    )
                                  })}
                                </TableBody>
                              </Table>
                            </div>
                            {finalizeRows.some((row) => row.placed < row.needed) ? (
                              <p className="text-sm text-amber-700">
                                Highlighted lines are not fully placed — the missing quantity was
                                never deducted from the warehouse.
                              </p>
                            ) : null}

                            <SeriesOutputPanel
                              bomId={selectedBom.id}
                              productComponent={productDetail.component_reference ?? null}
                              qtyPlanned={selectedBom.qty_planned}
                              isTemplateSeries={isTemplateSeries}
                            />
                            <div className="flex flex-wrap items-center gap-2">
                              <Button onClick={() => printMutation.mutate()} disabled={printMutation.isPending}>
                                Print A4 (queue)
                              </Button>
                              <ExportPdfButton bomId={selectedBom.id} kind="finalize" label="Finalization PDF" />
                              <Button
                                variant="outline"
                                onClick={() => finalizeMutation.mutate()}
                                disabled={isBomClosed(selectedBom.status) || finalizeMutation.isPending}
                              >
                                Finalize & Lock
                              </Button>
                              {!isBomClosed(selectedBom.status) ? (
                                <Button variant="outline" onClick={() => lockBomMutation.mutate(selectedBom.id)}>
                                  Lock without finalize
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        ) : null}
                    </div>
                  </>
                )
              ) : null}
            </>
          ) : (
            <Card>
              <CardContent className="p-6 text-sm text-muted-foreground">Select a product to continue.</CardContent>
            </Card>
          )}
        </div>
      </div>

      <RequestComponentSheet
        open={requestTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRequestTarget(null)
        }}
        bomLineId={requestTarget?.lineId}
        componentId={requestTarget?.componentId}
        componentName={requestTarget?.componentName}
        defaultQuantity={requestTarget?.quantity}
        defaultTargetLocation={requestTarget?.targetLocation}
        context={selectedBom ? `Missing parts for ${selectedBom.name}. Requesting again updates the open request.` : null}
      />

      <ComponentSearchSheet
        open={linkSheetOpen}
        onOpenChange={(open) => {
          setLinkSheetOpen(open)
          if (!open) {
            setLinkSheetTarget(null)
          }
        }}
        initialSearch={(linkSheetTarget?.value || "").trim()}
        onSelect={handleLinkSelect}
      />
      <PacketSelectSheet
        open={packetSheetOpen}
        onOpenChange={(open) => {
          setPacketSheetOpen(open)
          if (!open) {
            setPacketSheetTarget(null)
          }
        }}
        componentId={packetSheetTarget?.componentId}
        componentName={packetSheetTarget?.componentName}
        modeLabel={packetSheetTarget?.mode || "SOURCED"}
        lineProgress={packetSheetTarget?.lineProgress || null}
        initialSearch={packetSheetTarget?.initialSearch || ""}
        browseMode={packetSheetTarget?.browseMode}
        homePath={availabilityData?.home_location_full_path || null}
        onSelect={handlePacketSelect}
      />
      <Dialog
        open={Boolean(pendingNotInBomConfirmation)}
        onOpenChange={(open) => {
          if (!open) {
            setPendingNotInBomConfirmation(null)
            refocusScanInput()
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Component is not in BOM</DialogTitle>
            <DialogDescription>
              {pendingNotInBomConfirmation?.componentName
                ? `${pendingNotInBomConfirmation.componentName} is not linked in this BOM.`
                : "Scanned component is not linked in this BOM."}
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Add it as a new BOM line, or replace the component on selected references of an existing line.
          </p>
          <DialogFooter className="gap-2 sm:justify-between">
            <Button
              type="button"
              variant="outline"
              disabled={scanLookupMutation.isPending}
              onClick={() => {
                setPendingNotInBomConfirmation(null)
                refocusScanInput()
              }}
            >
              Cancel
            </Button>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={openReplaceForReference}>
                Replace for reference
              </Button>
              <Button type="button" disabled={scanLookupMutation.isPending} onClick={() => void handleConfirmNotInBom()}>
                Add to BOM
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {scanNotice ? (
        <div
          key={scanNotice.id}
          role="status"
          aria-live="assertive"
          className="pointer-events-none fixed inset-0 z-[100] flex items-start justify-center p-4"
        >
          {scanNotice.kind === "bad" ? (
            <div className="absolute inset-0 animate-[ni-scan-flash_0.9s_ease-out_forwards] ring-[12px] ring-inset ring-red-500/70" />
          ) : null}
          <div
            className={cn(
              "relative mt-2 flex max-w-xl items-center gap-2 rounded-lg px-4 py-3 text-base font-semibold shadow-lg",
              scanNotice.kind === "bad" ? "bg-red-600 text-white" : "bg-emerald-600 text-white",
            )}
          >
            {scanNotice.kind === "bad" ? <AlertTriangle className="h-5 w-5 shrink-0" /> : <PackageCheck className="h-5 w-5 shrink-0" />}
            {scanNotice.message}
          </div>
          <style>{"@keyframes ni-scan-flash{0%,40%{opacity:1}100%{opacity:0}}"}</style>
        </div>
      ) : null}
      <ScanActionDialog
        target={scanActionTarget}
        defaultOperation={scannerMode}
        homePath={availabilityData?.home_location_full_path || null}
        isPending={scanCommitMutation.isPending}
        onCommit={(operation, qty, barcode, bagCountAfter) =>
          void handleScanActionCommit(operation, qty, barcode, bagCountAfter)
        }
        onFind={() => {
          setScanActionTarget(null)
          toast.success("Found in BOM.")
          refocusScanInput()
        }}
        onClose={() => {
          setScanActionTarget(null)
          refocusScanInput()
        }}
      />
      <Dialog open={Boolean(refAssignTarget)} onOpenChange={(open) => (open ? undefined : setRefAssignTarget(null))}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{refAssignTarget?.title || "Assign component to references"}</DialogTitle>
            <DialogDescription>
              {refAssignTarget?.componentName
                ? `Select which references get "${refAssignTarget.componentName}". Unselected references keep their current component.`
                : "Select references."}
            </DialogDescription>
          </DialogHeader>
          {refAssignTarget ? (
            <div className="space-y-3">
              {refAssignTarget.lineOptions && refAssignTarget.lineOptions.length > 0 ? (
                <label className="grid gap-1 text-sm">
                  <span className="font-medium text-foreground">BOM line</span>
                  <select
                    className="rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                    value={refAssignTarget.lineId}
                    onChange={(e) => {
                      const opt = refAssignTarget.lineOptions?.find((o) => o.id === e.target.value)
                      if (!opt) return
                      setRefAssignTarget((prev) =>
                        prev ? { ...prev, lineId: opt.id, refs: opt.refs, selected: [...opt.refs] } : prev,
                      )
                    }}
                  >
                    {refAssignTarget.lineOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <div className="max-h-[40vh] space-y-1 overflow-auto rounded-md border border-border/60 p-2">
                {refAssignTarget.refs.map((ref) => {
                  const checked = refAssignTarget.selected.includes(ref)
                  return (
                    <label key={ref} className="flex items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-muted/40">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setRefAssignTarget((prev) => {
                            if (!prev) return prev
                            const selected = e.target.checked
                              ? [...prev.selected, ref]
                              : prev.selected.filter((r) => r !== ref)
                            return { ...prev, selected }
                          })
                        }
                      />
                      <span className="font-mono">{ref}</span>
                    </label>
                  )
                })}
              </div>
              <div className="flex gap-2 text-xs">
                <button
                  type="button"
                  className="text-primary hover:underline"
                  onClick={() =>
                    setRefAssignTarget((prev) => (prev ? { ...prev, selected: [...prev.refs] } : prev))
                  }
                >
                  Select all
                </button>
                <button
                  type="button"
                  className="text-primary hover:underline"
                  onClick={() => setRefAssignTarget((prev) => (prev ? { ...prev, selected: [] } : prev))}
                >
                  Clear
                </button>
              </div>
            </div>
          ) : null}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setRefAssignTarget(null)}>
              Cancel
            </Button>
            <Button type="button" disabled={setComponentMutation.isPending} onClick={handleRefAssignConfirm}>
              Apply
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Sheet open={ibomPanelOpen} onOpenChange={setIbomPanelOpen}>
        <SheetContent side="right" className="h-full w-screen max-w-none p-0">
          <SheetHeader className="border-b border-border/70 px-4 py-3">
            <SheetTitle className="flex items-center gap-2">
              iBOM viewer
              <span
                className={cn(
                  "inline-block h-2.5 w-2.5 rounded-full",
                  ibomConnected ? "bg-green-500" : "bg-muted-foreground/30",
                )}
                title={ibomConnected ? "Bridge connected" : "Bridge disconnected"}
              />
            </SheetTitle>
            <SheetDescription className="sr-only">Interactive BOM viewer panel</SheetDescription>
          </SheetHeader>
          {ibomIframeSrc ? (
            <iframe
              src={ibomIframeSrc}
              title="iBOM full panel"
              className="h-[calc(100vh-61px)] w-full"
            />
          ) : (
            <div className="p-4 text-sm text-muted-foreground">iBOM source is not set.</div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}

const IBOM_VALIDATION_GROUPS = [
  { key: "valueMismatch", label: "Different value on the board" },
  { key: "missingInNi", label: "On the board, missing in this BOM" },
  { key: "missingOnBoard", label: "In this BOM, not on the board" },
  { key: "excludedInNi", label: "Fitted on the board, DNP here" },
  { key: "notFittedOnBoard", label: "DNP on the board, fitted here" },
] as const

/** The open iBOM reported parts that don't match this BOM: a stale iBOM or a stale import. */
function IbomValidationNotice({
  validation,
  onRefClick,
}: {
  validation: IbomValidationPayload
  onRefClick: (ref: string) => void
}) {
  return (
    <details className="rounded-md border border-rose-300 bg-rose-50 p-2 text-xs text-rose-800">
      <summary className="flex cursor-pointer list-none items-start gap-2">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          The iBOM board differs from this BOM in {validation.count} {validation.count === 1 ? "part" : "parts"}. One
          of them is probably out of date. <span className="underline">Show</span>
        </span>
      </summary>
      <div className="mt-2 space-y-2 pl-5">
        {IBOM_VALIDATION_GROUPS.map(({ key, label }) => {
          const items =
            key === "valueMismatch"
              ? validation.valueMismatch.map((m) => ({ ref: m.ref, text: `${m.ref}: ${m.board} → ${m.ni}` }))
              : (validation[key] || []).map((ref) => ({ ref, text: ref }))
          if (!items.length) return null
          return (
            <div key={key}>
              <div className="font-medium">
                {label} ({items.length})
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                {items.map((item) => (
                  <button
                    key={item.ref}
                    type="button"
                    className="rounded bg-rose-100 px-1.5 py-0.5 font-mono hover:bg-rose-200"
                    title="Show in iBOM"
                    onClick={() => onRefClick(item.ref)}
                  >
                    {item.text}
                  </button>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </details>
  )
}
