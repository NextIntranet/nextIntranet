import { useEffect, useRef, useState, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { ExternalLink, ImageOff, Info } from "lucide-react"
import { Link } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { CopyActions } from "@/components/CopyActions"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

interface ComponentInfo {
  id: string
  name: string
  description?: string | null
  primary_image_url?: string | null
  primary_image?: string | null
  category?: {
    id: string
    name: string
  } | null
}

interface ComponentSupplierRelation {
  id: string
  supplier?: { id: string; name: string } | string | null
  symbol?: string | null
  url?: string | null
}

interface ComponentDetails extends ComponentInfo {
  unit_type?: string | null
  tags?: { id: string; name: string; color?: string | null }[]
  suppliers?: ComponentSupplierRelation[]
  inventory_summary?: {
    total_quantity?: number
    reserved_quantity?: number
    purchase_requested_quantity?: number
    purchase_ordered_quantity?: number
  } | null
}

/** Optional parts of the popover; each is shown unless set to false. */
export interface ComponentInfoSections {
  image?: boolean
  tags?: boolean
  description?: boolean
  stock?: boolean
  suppliers?: boolean
}

interface ComponentInfoPopoverProps {
  component: ComponentInfo
  packetId?: string
  children?: ReactNode
  openOnHover?: boolean
  /** Supplier to put first and highlight in the supplier list (e.g. the supplier of a purchase). */
  highlightSupplierId?: string | null
  /** Supplier relation to highlight (e.g. the one a purchase line orders through). */
  highlightRelationId?: string | null
  /** Hide parts of the popover that are irrelevant where it is used, e.g. `{ stock: false }`. */
  sections?: ComponentInfoSections
}

const formatQuantity = (value?: number | null) =>
  value == null ? "–" : Number(value).toLocaleString(undefined, { maximumFractionDigits: 3 })

/** Fetched lazily once the popover opens; shares its cache with ComponentRef. */
function useComponentDetails(componentId: string, enabled: boolean) {
  return useQuery<ComponentDetails>({
    queryKey: ["component-ref", componentId],
    queryFn: () => apiFetch<ComponentDetails>(`/api/v1/store/component/${componentId}/`),
    staleTime: 60_000,
    enabled: enabled && !!componentId,
  })
}

const relationSupplierId = (relation: ComponentSupplierRelation) =>
  typeof relation.supplier === "string" ? relation.supplier : relation.supplier?.id ?? null

const relationSupplierName = (relation: ComponentSupplierRelation) =>
  (typeof relation.supplier === "object" && relation.supplier?.name) || "Supplier"

export function ComponentInfoPopover({
  component,
  packetId,
  children,
  openOnHover = false,
  highlightSupplierId,
  highlightRelationId,
  sections,
}: ComponentInfoPopoverProps) {
  const show = {
    image: sections?.image !== false,
    tags: sections?.tags !== false,
    description: sections?.description !== false,
    stock: sections?.stock !== false,
    suppliers: sections?.suppliers !== false,
  }
  const [open, setOpen] = useState(false)
  const closeTimeoutRef = useRef<number | null>(null)

  const { data: details, isLoading: detailsLoading } = useComponentDetails(component.id, open)
  const merged: ComponentDetails = { ...component, ...(details || {}) }

  const imageCandidates = [merged.primary_image_url, merged.primary_image, component.primary_image_url]
    .filter((src): src is string => Boolean(src))
  const [failedImages, setFailedImages] = useState<string[]>([])
  const imageSrc = imageCandidates.find((src) => !failedImages.includes(src)) || null

  useEffect(() => {
    setFailedImages([])
  }, [component.id])

  useEffect(() => {
    return () => {
      if (closeTimeoutRef.current != null) {
        window.clearTimeout(closeTimeoutRef.current)
      }
    }
  }, [])

  const clearCloseTimeout = () => {
    if (closeTimeoutRef.current != null) {
      window.clearTimeout(closeTimeoutRef.current)
      closeTimeoutRef.current = null
    }
  }

  const openPopover = () => {
    clearCloseTimeout()
    setOpen(true)
  }

  const closePopover = () => {
    clearCloseTimeout()
    closeTimeoutRef.current = window.setTimeout(() => {
      setOpen(false)
    }, 150)
  }

  const componentLink = `/store/component/${component.id}${
    packetId ? `?packet=${packetId}` : ""
  }`
  const trigger = children ?? (
    <Button variant="ghost" size="icon" type="button" className="h-8 w-8">
      <Info className="h-4 w-4" />
      <span className="sr-only">Component details</span>
    </Button>
  )

  const triggerNode = openOnHover ? (
    <span
      className="inline-flex min-w-0 max-w-full"
      onMouseEnter={openPopover}
      onMouseLeave={closePopover}
    >
      {trigger}
    </span>
  ) : (
    trigger
  )

  const suppliers = [...(merged.suppliers || [])].sort((a, b) => {
    const rank = (relation: ComponentSupplierRelation) =>
      relation.id === highlightRelationId ? 0 : highlightSupplierId && relationSupplierId(relation) === highlightSupplierId ? 1 : 2
    return rank(a) - rank(b)
  })
  const inventory = merged.inventory_summary
  const available =
    inventory?.total_quantity != null
      ? inventory.total_quantity - (inventory.reserved_quantity || 0)
      : null

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{triggerNode}</PopoverTrigger>
      <PopoverContent
        className="w-96 p-0"
        onOpenAutoFocus={openOnHover ? (event) => event.preventDefault() : undefined}
        onMouseEnter={openOnHover ? openPopover : undefined}
        onMouseLeave={openOnHover ? closePopover : undefined}
      >
        <div className="flex items-start gap-3 p-3">
          {!show.image ? null : imageSrc ? (
            <a
              href={imageSrc}
              target="_blank"
              rel="noreferrer"
              className="shrink-0 rounded-md border border-border bg-white"
              title="Open image"
            >
              <img
                src={imageSrc}
                alt={merged.name}
                className="h-24 w-24 rounded-md object-contain"
                loading="lazy"
                onError={() => setFailedImages((prev) => [...prev, imageSrc])}
              />
            </a>
          ) : detailsLoading ? (
            <Skeleton className="h-24 w-24 shrink-0 rounded-md" />
          ) : (
            <div className="flex h-24 w-24 shrink-0 flex-col items-center justify-center gap-1 rounded-md border border-border bg-muted text-[10px] text-muted-foreground">
              <ImageOff className="h-5 w-5" />
              No image
            </div>
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <Link
              to={componentLink}
              className="block break-words text-sm font-semibold leading-snug text-foreground hover:underline"
            >
              {merged.name}
            </Link>
            {merged.category?.name && (
              <p className="text-xs text-muted-foreground">{merged.category.name}</p>
            )}
            {show.tags && !!merged.tags?.length && (
              <div className="flex flex-wrap gap-1">
                {merged.tags.slice(0, 6).map((tag) => (
                  <span
                    key={tag.id}
                    className="rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground"
                  >
                    {tag.name}
                  </span>
                ))}
              </div>
            )}
            <p className="truncate font-mono text-[10px] text-muted-foreground/70">{component.id}</p>
          </div>
        </div>

        {show.description && merged.description && (
          <p className="line-clamp-3 whitespace-pre-line px-3 pb-3 text-xs text-muted-foreground">
            {merged.description}
          </p>
        )}

        {show.stock && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-border px-3 py-1.5 text-xs">
            {inventory ? (
              [
                { label: "On hand", value: inventory.total_quantity },
                { label: "Available", value: available },
                { label: "Requested", value: inventory.purchase_requested_quantity },
                { label: "Ordered", value: inventory.purchase_ordered_quantity },
              ].map((stat) => (
                <span key={stat.label} className="text-muted-foreground">
                  {stat.label}{" "}
                  <span className="font-semibold tabular-nums text-foreground">
                    {formatQuantity(stat.value)}
                  </span>
                </span>
              ))
            ) : (
              <Skeleton className="h-4 w-full" />
            )}
          </div>
        )}

        {show.suppliers && suppliers.length > 0 && (
          <div className="space-y-1 border-t border-border px-3 pt-2">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              Suppliers
            </p>
            <ul className="space-y-0.5">
              {suppliers.slice(0, 5).map((relation) => {
                const highlighted =
                  relation.id === highlightRelationId ||
                  (!highlightRelationId && !!highlightSupplierId && relationSupplierId(relation) === highlightSupplierId)
                const supplierName = relationSupplierName(relation)
                return (
                  <li
                    key={relation.id}
                    className={cn(
                      "flex items-center gap-2 rounded px-1.5 py-1 text-xs",
                      highlighted && "bg-primary/10",
                    )}
                  >
                    <span className={cn("min-w-0 shrink truncate", highlighted ? "font-semibold" : "text-foreground")}>
                      {supplierName}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">
                      {relation.symbol || "no symbol"}
                    </span>
                    {relation.url ? (
                      <a
                        href={relation.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex shrink-0 items-center gap-1 text-primary hover:underline"
                      >
                        Shop
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            {suppliers.length > 5 && (
              <p className="px-1.5 text-[11px] text-muted-foreground">+{suppliers.length - 5} more</p>
            )}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 p-3">
          <Link to={componentLink} className="text-sm text-primary hover:underline">
            Open component details
          </Link>
          <CopyActions
            id={component.id}
            linkPath={`/store/component/${component.id}`}
            subject="component"
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}
