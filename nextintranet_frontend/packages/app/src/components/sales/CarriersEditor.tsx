import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { hasAreaLevel, useMe } from "@/hooks/useMe"

import { CommitInput } from "./CommitField"
import { SALES_API, apiErrorMessage, type Carrier } from "./shared"
import { carriersKey, useCarriers } from "./useOrderOptions"
import { confirmAction } from "@/components/ConfirmDialog"

/** The carriers deliveries can go with. Every field saves when you leave it. */
export function CarriersEditor() {
  const queryClient = useQueryClient()
  const { data: me } = useMe()
  const canEdit = hasAreaLevel(me, "sales", "write")
  const { data: methods, isLoading } = useCarriers()
  const [draft, setDraft] = useState({ name: "", tracking_url_template: "" })
  const [adding, setAdding] = useState(false)

  const request = (path: string, method: "POST" | "PATCH" | "DELETE", body?: unknown) =>
    apiFetch(`${SALES_API}/carriers/${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
      .then(() => queryClient.invalidateQueries({ queryKey: carriersKey }))
      .catch((error) => {
        toast.error(apiErrorMessage(error, "Failed to save the carrier."))
        throw error
      })

  const patch = (method: Carrier, body: Partial<Carrier>) => request(`${method.id}/`, "PATCH", body)
  const quietly = (promise: Promise<unknown>) => void promise.catch(() => undefined)

  const add = () => {
    if (!draft.name.trim() || adding) return
    setAdding(true)
    request("", "POST", { name: draft.name.trim(), tracking_url_template: draft.tracking_url_template.trim() })
      .then(() => setDraft({ name: "", tracking_url_template: "" }))
      .catch(() => undefined)
      .finally(() => setAdding(false))
  }

  return (
    <div className="w-full">
      <div className="overflow-x-auto rounded-lg border border-border/70">
        <Table>
          <TableHeader className="bg-muted/40">
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead title="{tracking} is replaced by the parcel number">Tracking link</TableHead>
              <TableHead title="What a new delivery starts with">Default</TableHead>
              <TableHead>Active</TableHead>
              <TableHead className="w-12" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow>
                <TableCell colSpan={5} className="py-6">
                  <Skeleton className="h-5 w-1/2" />
                </TableCell>
              </TableRow>
            ) : methods?.length ? (
              methods.map((method) => (
                <TableRow key={method.id}>
                  <TableCell className="py-1.5">
                    <CommitInput
                      aria-label="Carrier name"
                      value={method.name}
                      disabled={!canEdit}
                      className="font-medium"
                      onCommit={(name) => (name ? patch(method, { name }) : Promise.reject())}
                    />
                  </TableCell>
                  <TableCell className="py-1.5">
                    <CommitInput
                      aria-label={`Tracking link of ${method.name}`}
                      value={method.tracking_url_template}
                      disabled={!canEdit}
                      placeholder="https://…?id={tracking}"
                      className="font-mono text-xs"
                      onCommit={(tracking_url_template) => patch(method, { tracking_url_template })}
                    />
                  </TableCell>
                  <TableCell className="py-1.5">
                    <input
                      type="radio"
                      name="default-carrier"
                      aria-label={`${method.name} is the default`}
                      checked={method.is_default}
                      disabled={!canEdit || !method.is_active}
                      onChange={() => quietly(patch(method, { is_default: true }))}
                    />
                  </TableCell>
                  <TableCell className="py-1.5">
                    <Switch
                      aria-label={`${method.name} is active`}
                      checked={method.is_active}
                      disabled={!canEdit || method.is_default}
                      onCheckedChange={(is_active) => quietly(patch(method, { is_active }))}
                    />
                  </TableCell>
                  <TableCell className="py-1.5 text-right">
                    {canEdit && !method.is_default && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8"
                        aria-label={`Delete ${method.name}`}
                        onClick={async () => {
                          const consequence = "Deliveries that used it keep their delivery notes; their parcels lose the carrier's tracking link."
                          if (await confirmAction(`Delete the carrier ${method.name}? ${consequence}`)) {
                            quietly(request(`${method.id}/`, "DELETE"))
                          }
                        }}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={5} className="py-6 text-center text-sm text-muted-foreground">
                  No carriers yet. Add the ones you ship with.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>

        {canEdit && (
          <form
            className="flex flex-wrap items-center gap-2 border-t border-border/60 px-3 py-2.5"
            onSubmit={(event) => {
              event.preventDefault()
              add()
            }}
          >
            <Input
              aria-label="New carrier name"
              placeholder="New carrier, e.g. PPL"
              className="h-8 w-48 flex-1"
              value={draft.name}
              onChange={(event) => setDraft((previous) => ({ ...previous, name: event.target.value }))}
            />
            <Input
              aria-label="New carrier tracking link"
              placeholder="Tracking link, e.g. https://…?id={tracking}"
              className="h-8 w-64 flex-[2] font-mono text-xs"
              value={draft.tracking_url_template}
              onChange={(event) => setDraft((previous) => ({ ...previous, tracking_url_template: event.target.value }))}
            />
            <Button type="submit" variant="outline" size="sm" disabled={!draft.name.trim() || adding}>
              <Plus />
              Add
            </Button>
          </form>
        )}
      </div>
    </div>
  )
}
