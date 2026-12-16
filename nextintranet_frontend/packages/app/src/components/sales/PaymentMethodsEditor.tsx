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
import { SALES_API, apiErrorMessage, type PaymentMethod } from "./shared"
import { paymentMethodsKey, usePaymentMethods } from "./useOrderOptions"
import { confirmAction } from "@/components/ConfirmDialog"

/** The forms of payment orders can choose from. Every field saves when you leave it. */
export function PaymentMethodsEditor() {
  const queryClient = useQueryClient()
  const { data: me } = useMe()
  const canEdit = hasAreaLevel(me, "sales", "write")
  const { data: methods, isLoading } = usePaymentMethods()
  const [draft, setDraft] = useState({ name: "", name_en: "", is_transfer: false })
  const [adding, setAdding] = useState(false)

  const request = (path: string, method: "POST" | "PATCH" | "DELETE", body?: unknown) =>
    apiFetch(`${SALES_API}/payment-methods/${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
      .then(() => queryClient.invalidateQueries({ queryKey: paymentMethodsKey }))
      .catch((error) => {
        toast.error(apiErrorMessage(error, "Failed to save the payment method."))
        throw error
      })

  const patch = (method: PaymentMethod, body: Partial<PaymentMethod>) => request(`${method.id}/`, "PATCH", body)
  const quietly = (promise: Promise<unknown>) => void promise.catch(() => undefined)

  const add = () => {
    if (!draft.name.trim() || adding) return
    setAdding(true)
    request("", "POST", { ...draft, name: draft.name.trim(), name_en: draft.name_en.trim() })
      .then(() => setDraft({ name: "", name_en: "", is_transfer: false }))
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
              <TableHead title="Printed on English documents; the name is used when empty">English name</TableHead>
              <TableHead title="Documents print the seller's bank account and the payment QR code">Bank transfer</TableHead>
              <TableHead title="What a new order starts with">Default</TableHead>
              <TableHead>Active</TableHead>
              <TableHead className="w-12" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow>
                <TableCell colSpan={6} className="py-6">
                  <Skeleton className="h-5 w-1/2" />
                </TableCell>
              </TableRow>
            ) : methods?.length ? (
              methods.map((method) => (
                <TableRow key={method.id}>
                  <TableCell className="py-1.5">
                    <CommitInput
                      aria-label="Payment method name"
                      value={method.name}
                      disabled={!canEdit}
                      className="font-medium"
                      onCommit={(name) => (name ? patch(method, { name }) : Promise.reject())}
                    />
                  </TableCell>
                  <TableCell className="py-1.5">
                    <CommitInput
                      aria-label={`English name of ${method.name}`}
                      value={method.name_en}
                      disabled={!canEdit}
                      placeholder={method.name}
                      onCommit={(name_en) => patch(method, { name_en })}
                    />
                  </TableCell>
                  <TableCell className="py-1.5">
                    <Switch
                      aria-label={`${method.name} is a bank transfer`}
                      checked={method.is_transfer}
                      disabled={!canEdit}
                      onCheckedChange={(is_transfer) => quietly(patch(method, { is_transfer }))}
                    />
                  </TableCell>
                  <TableCell className="py-1.5">
                    <input
                      type="radio"
                      name="default-payment-method"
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
                          const consequence = "Orders that use it go back to the default; issued documents keep it."
                          if (await confirmAction(`Delete the payment method ${method.name}? ${consequence}`)) {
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
                <TableCell colSpan={6} className="py-6 text-center text-sm text-muted-foreground">
                  No payment methods yet; documents are paid by bank transfer.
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
              aria-label="New payment method name"
              placeholder="New method, e.g. Dobírka"
              className="h-8 w-48 flex-1"
              value={draft.name}
              onChange={(event) => setDraft((previous) => ({ ...previous, name: event.target.value }))}
            />
            <Input
              aria-label="New payment method English name"
              placeholder="English name, e.g. Cash on delivery"
              className="h-8 w-48 flex-1"
              value={draft.name_en}
              onChange={(event) => setDraft((previous) => ({ ...previous, name_en: event.target.value }))}
            />
            <label className="flex cursor-pointer items-center gap-1.5 text-sm text-muted-foreground">
              <input
                type="checkbox"
                checked={draft.is_transfer}
                onChange={(event) => setDraft((previous) => ({ ...previous, is_transfer: event.target.checked }))}
              />
              Bank transfer
            </label>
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
