import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"

import { historyLabel, type ListItem } from "./types"

export function ItemHistorySheet({ item, onOpenChange }: { item: ListItem | null; onOpenChange: (open: boolean) => void }) {
  const history = [...(item?.metadata?.history ?? [])].reverse()
  const extra = Object.entries(item?.metadata ?? {}).filter(([key]) => key !== "history")
  const source = item?.source && Object.keys(item.source).length ? item.source : null
  return (
    <Sheet open={Boolean(item)} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{item?.component_name || item?.item_name || "Item"}</SheetTitle>
          <SheetDescription>
            {item?.list_name} · added by {item?.requested_by_name || "system"}
          </SheetDescription>
        </SheetHeader>
        <div className="mt-4 space-y-4 px-4 pb-6">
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
          {source && (
            <section>
              <h3 className="mb-1 text-sm font-semibold">Source</h3>
              <pre className="overflow-x-auto rounded bg-muted p-2 text-xs">{JSON.stringify(source, null, 2)}</pre>
            </section>
          )}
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
