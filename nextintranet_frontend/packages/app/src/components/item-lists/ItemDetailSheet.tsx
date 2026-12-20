import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { Link } from "react-router-dom"

import { LocationParentSelect } from "@/components/LocationParentSelect"
import { type TargetLocationNode, targetLocationTree } from "@/components/RequestComponentSheet"
import { Label } from "@/components/ui/label"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { bomPath } from "@/lib/productionPaths"

import { historyLabel, purchaseStatusLabel, type ListItem } from "./types"

interface ItemDetailSheetProps {
  item: ListItem | null
  editable: boolean
  onOpenChange: (open: boolean) => void
  onPatch: (payload: Partial<ListItem>) => void
}

/** Item detail: where the parts should go, where the item came from, its history and metadata. */
export function ItemDetailSheet({ item, editable, onOpenChange, onPatch }: ItemDetailSheetProps) {
  const { data: tree } = useQuery<TargetLocationNode[]>({
    queryKey: ["locations-tree"],
    queryFn: () => apiFetch<TargetLocationNode[]>("/api/v1/store/location/tree/"),
    enabled: Boolean(item),
  })
  const targetTree = useMemo(() => targetLocationTree(tree || []), [tree])

  const history = [...(item?.metadata?.history ?? [])].reverse()
  const extra = Object.entries(item?.metadata ?? {}).filter(([key]) => key !== "history")
  const source = item?.source && Object.keys(item.source).length ? item.source : null
  const bomId = source?.type === "production" && typeof source.bom_id === "string" ? source.bom_id : null

  return (
    <Sheet open={Boolean(item)} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{item?.component_name || item?.item_name || "Item"}</SheetTitle>
          <SheetDescription>
            {item?.list_name} · added by {item?.requested_by_name || "system"}
            {item?.created_at ? ` · ${new Date(item.created_at).toLocaleDateString()}` : ""}
          </SheetDescription>
        </SheetHeader>
        <div className="mt-4 space-y-5 px-4 pb-6">
          <section className="space-y-1.5">
            <Label>Target location</Label>
            <LocationParentSelect
              locations={targetTree}
              value={item?.target_location ?? null}
              isDisabled={!editable}
              emptyLabel="Not specified"
              onChange={(value) => onPatch({ target_location: value || null })}
              placeholder="Warehouse or position…"
            />
            <p className="text-xs text-muted-foreground">
              Where the parts should end up; a purchase line takes it as its stock location.
            </p>
          </section>
          {item?.purchase_id && (
            <section>
              <Label>Purchase</Label>
              <p className="text-sm">
                <Link to={`/store/purchase/${item.purchase_id}`} className="text-primary hover:underline">
                  Open purchase
                </Link>{" "}
                <span className="text-muted-foreground">({purchaseStatusLabel(item.purchase_status)})</span>
              </p>
            </section>
          )}
          {source && (
            <section>
              <Label>Source</Label>
              {bomId ? (
                <p className="text-sm">
                  Requested from{" "}
                  <Link to={bomPath(bomId)} className="text-primary hover:underline">
                    a production BOM
                  </Link>
                </p>
              ) : null}
              <pre className="mt-1 overflow-x-auto rounded bg-muted p-2 text-xs">{JSON.stringify(source, null, 2)}</pre>
            </section>
          )}
          <section>
            <h3 className="mb-2 text-sm font-semibold">History</h3>
            {history.length ? (
              <ol className="space-y-2 border-l pl-3">
                {history.map((entry, index) => (
                  <li key={index} className="text-sm">
                    <div>{historyLabel(entry)}</div>
                    <div className="text-xs text-muted-foreground">
                      {new Date(entry.at).toLocaleString()}
                      {entry.by?.name ? ` · ${entry.by.name}` : ""}
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-sm text-muted-foreground">No history recorded.</p>
            )}
          </section>
          {extra.length > 0 && (
            <section>
              <h3 className="mb-1 text-sm font-semibold">Metadata</h3>
              <pre className="overflow-x-auto rounded bg-muted p-2 text-xs">
                {JSON.stringify(Object.fromEntries(extra), null, 2)}
              </pre>
            </section>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
