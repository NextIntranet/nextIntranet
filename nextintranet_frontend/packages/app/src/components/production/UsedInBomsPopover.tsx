import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { ClipboardList, Lock } from "lucide-react"
import { Link } from "react-router-dom"

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { useHoverPopover } from "@/hooks/useHoverPopover"
import { bomStatusBadgeClass } from "@/lib/bomStatus"
import { bomPath, productPath } from "@/lib/productionPaths"
import { cn } from "@/lib/utils"

interface UsedInBom {
  bom_id: string
  bom_name: string
  product_id: string
  product_name: string
  status: string
  planned_date?: string | null
  reserved?: boolean
  reserved_quantity?: number
}

interface UsedInBomsPopoverProps {
  componentId: string
  /** BOM the popover is shown in; marked in the list. */
  currentBomId?: string
  /** Open when the mouse rests on the icon; a click or tap still works. */
  openOnHover?: boolean
}

/** Icon that opens the production BOMs using a component, grouped by product. */
export function UsedInBomsPopover({ componentId, currentBomId, openOnHover = false }: UsedInBomsPopoverProps) {
  const { open, onOpenChange, triggerProps, contentProps } = useHoverPopover(openOnHover)
  // Same query key as "Used in manufacturing" on the component page.
  const { data, isLoading, isError } = useQuery<UsedInBom[]>({
    queryKey: ["component-used-in-manufacturing", componentId],
    queryFn: () => apiFetch<UsedInBom[]>(`/api/v1/production/productions/used-in/?component=${componentId}`),
    staleTime: 60_000,
    enabled: open && !!componentId,
  })
  // Keeps the backend order: most recently planned first.
  const products = useMemo(() => {
    const groups = new Map<string, { id: string; name: string; boms: UsedInBom[] }>()
    for (const bom of data || []) {
      const group = groups.get(bom.product_id) || { id: bom.product_id, name: bom.product_name, boms: [] }
      group.boms.push(bom)
      groups.set(bom.product_id, group)
    }
    return [...groups.values()]
  }, [data])

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild {...triggerProps}>
        <button
          type="button"
          className="inline-flex h-5 shrink-0 items-center rounded-full px-1.5 text-muted-foreground ring-1 ring-inset ring-border transition-colors hover:bg-muted"
        >
          <ClipboardList className="h-3 w-3" />
          <span className="sr-only">Used in BOMs</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96 p-2" {...contentProps}>
        <div className="mb-1 flex items-center justify-between px-1">
          <span className="text-xs font-semibold">Used in BOMs</span>
          {data && (
            <span className="text-xs text-muted-foreground">
              {data.length} BOM{data.length === 1 ? "" : "s"}
            </span>
          )}
        </div>
        {isLoading ? (
          <div className="space-y-1">
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-3/4" />
          </div>
        ) : isError ? (
          <p className="px-1 py-2 text-xs text-destructive">Could not load the BOMs.</p>
        ) : products.length ? (
          <div className="max-h-80 space-y-1 overflow-y-auto">
            {products.map((product) => (
              <div key={product.id}>
                <Link
                  to={productPath(product.id)}
                  className="block truncate px-1 py-0.5 text-xs font-medium hover:underline"
                  title={product.name}
                >
                  {product.name}
                </Link>
                {product.boms.map((bom) => (
                  <Link
                    key={bom.bom_id}
                    to={bomPath(bom.bom_id)}
                    className={cn(
                      "flex items-center gap-1.5 rounded py-0.5 pl-4 pr-1 text-xs text-foreground hover:bg-muted/60",
                      bom.bom_id === currentBomId && "bg-muted/60",
                    )}
                  >
                    <span className="min-w-0 truncate" title={bom.bom_name}>{bom.bom_name}</span>
                    {bom.bom_id === currentBomId && (
                      <span className="shrink-0 text-[10px] text-muted-foreground">this BOM</span>
                    )}
                    <span className="ml-auto flex shrink-0 items-center gap-1.5">
                      {bom.reserved && (bom.reserved_quantity ?? 0) > 0 && (
                        <span
                          className="inline-flex items-center gap-0.5 tabular-nums text-sky-700 dark:text-sky-300"
                          title="Pieces of this component the BOM still holds"
                        >
                          <Lock className="h-3 w-3" />
                          {bom.reserved_quantity}
                        </span>
                      )}
                      {bom.planned_date && (
                        <span className="text-muted-foreground">{new Date(bom.planned_date).toLocaleDateString()}</span>
                      )}
                      <span className={cn("rounded-full px-1.5 text-[10px] font-medium", bomStatusBadgeClass(bom.status))}>
                        {bom.status.replace("_", " ")}
                      </span>
                    </span>
                  </Link>
                ))}
              </div>
            ))}
          </div>
        ) : (
          <p className="px-1 py-2 text-xs text-muted-foreground">Not used in any BOM.</p>
        )}
      </PopoverContent>
    </Popover>
  )
}
