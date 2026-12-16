import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { Pencil, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { Field, SALES_API, apiErrorMessage, previewNumber, type NumberSeries } from "@/components/sales/shared"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { hasAreaLevel, useMe } from "@/hooks/useMe"
import { confirmAction } from "@/components/ConfirmDialog"

type SeriesForm = Pick<
  NumberSeries,
  "name" | "order_format" | "quote_format" | "proforma_format" | "invoice_format" | "delivery_format" | "is_default" | "is_active"
>

const ORDER_SUFFIX = "{yy}{mm}{seq:02d}"

/** A new series starts as "order number by month, documents named after the order". */
const emptyForm: SeriesForm = {
  name: "",
  order_format: ORDER_SUFFIX,
  quote_format: `N${ORDER_SUFFIX}`,
  proforma_format: "{order}P",
  invoice_format: "{order}",
  delivery_format: "{order}-D{seq}",
  is_default: false,
  is_active: true,
}

export function SalesNumberSeriesPage({ embedded = false }: { embedded?: boolean } = {}) {
  const queryClient = useQueryClient()
  const { data: me } = useMe()
  const canEdit = hasAreaLevel(me, "sales", "write")
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<NumberSeries | null>(null)

  const { data: series, isLoading } = useQuery<NumberSeries[]>({
    queryKey: ["sales-number-series"],
    queryFn: () => apiFetch<NumberSeries[]>(`${SALES_API}/number-series/`),
  })

  const remove = useMutation({
    mutationFn: (item: NumberSeries) => apiFetch(`${SALES_API}/number-series/${item.id}/`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sales-number-series"] })
      toast.success("Number series deleted.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to delete the number series.")),
  })

  const open = (item: NumberSeries | null) => {
    setEditing(item)
    setDialogOpen(true)
  }

  return (
    <div className={embedded ? "w-full" : "mx-auto max-w-6xl px-4 py-6 lg:px-6"}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {embedded ? (
          <p className="max-w-2xl text-xs text-muted-foreground">
            An order takes its number from its series; proforma invoices and invoices can be named after the order,
            quotes usually count on their own.
          </p>
        ) : (
          <div>
            <h1 className="text-2xl font-semibold text-foreground">Number series</h1>
            <p className="max-w-3xl text-sm text-muted-foreground">
              How orders and their documents are numbered. An order takes its number from its series; proforma
              invoices and invoices can be named after the order, quotes usually count on their own.
            </p>
          </div>
        )}
        {canEdit && (
          <Button className="gap-2" size={embedded ? "sm" : "default"} variant={embedded ? "outline" : "default"} onClick={() => open(null)}>
            <Plus className="h-4 w-4" />
            New series
          </Button>
        )}
      </div>

      <div className="mt-4 overflow-x-auto rounded-lg border border-border/70">
        <Table>
          <TableHeader className="bg-muted/40">
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Order</TableHead>
              <TableHead>Quote</TableHead>
              <TableHead>Invoice</TableHead>
              <TableHead>Delivery note</TableHead>
              <TableHead>Invoice</TableHead>
              <TableHead>Next order</TableHead>
              <TableHead className="text-right">Orders</TableHead>
              <TableHead className="w-20" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow>
                <TableCell colSpan={9} className="py-6">
                  <Skeleton className="h-5 w-1/2" />
                </TableCell>
              </TableRow>
            ) : series?.length ? (
              series.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="font-medium">
                    {item.name}
                    {item.is_default && (
                      <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium uppercase">Default</span>
                    )}
                    {!item.is_active && (
                      <span className="ml-2 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-medium uppercase text-rose-700">
                        Inactive
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{item.order_format}</TableCell>
                  <TableCell className="font-mono text-xs">{item.quote_format}</TableCell>
                  <TableCell className="font-mono text-xs">{item.proforma_format}</TableCell>
                  <TableCell className="font-mono text-xs">{item.invoice_format}</TableCell>
                  <TableCell className="font-mono text-xs">{item.delivery_format}</TableCell>
                  <TableCell className="whitespace-nowrap font-medium tabular-nums">{item.next_order_number}</TableCell>
                  <TableCell className="text-right text-muted-foreground">{item.orders_count}</TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {canEdit && (
                      <>
                        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Edit ${item.name}`} onClick={() => open(item)}>
                          <Pencil className="h-4 w-4" />
                        </Button>
                        {item.orders_count === 0 && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-8 w-8"
                            aria-label={`Delete ${item.name}`}
                            onClick={async () => {
                              if (await confirmAction(`Delete number series ${item.name}?`)) remove.mutate(item)
                            }}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </>
                    )}
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={9} className="py-8 text-center text-sm text-muted-foreground">
                  No series yet. Until you add one, orders are numbered {previewNumber("{year}-{seq:03d}")} and invoices{" "}
                  {previewNumber("{year}{seq:04d}")}.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <SeriesFormDialog open={dialogOpen} onOpenChange={setDialogOpen} series={editing} />
    </div>
  )
}

function SeriesFormDialog({
  open,
  onOpenChange,
  series,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  series: NumberSeries | null
}) {
  const queryClient = useQueryClient()
  const [form, setForm] = useState<SeriesForm>(emptyForm)
  // Until the order format is edited by hand, it follows the name as its prefix.
  const [formatFollowsName, setFormatFollowsName] = useState(true)

  useEffect(() => {
    if (!open) return
    setFormatFollowsName(!series)
    setForm(
      series
        ? {
            name: series.name,
            order_format: series.order_format,
            quote_format: series.quote_format,
            proforma_format: series.proforma_format,
            invoice_format: series.invoice_format,
            delivery_format: series.delivery_format,
            is_default: series.is_default,
            is_active: series.is_active,
          }
        : emptyForm,
    )
  }, [open, series])

  const set = (field: keyof SeriesForm) => (event: { target: { value: string } }) =>
    setForm((previous) => ({ ...previous, [field]: event.target.value }))

  const setName = (name: string) =>
    setForm((previous) => ({
      ...previous,
      name,
      order_format: formatFollowsName ? `${name.trim() ? `${name.trim()}-` : ""}${ORDER_SUFFIX}` : previous.order_format,
    }))

  const save = useMutation({
    mutationFn: () =>
      apiFetch<NumberSeries>(series ? `${SALES_API}/number-series/${series.id}/` : `${SALES_API}/number-series/`, {
        method: series ? "PATCH" : "POST",
        body: JSON.stringify(form),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sales-number-series"] })
      toast.success("Number series saved.")
      onOpenChange(false)
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to save the number series.")),
  })

  const exampleOrder = previewNumber(form.order_format)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">{series ? "Edit number series" : "New number series"}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Formats are text with <Token>{"{year}"}</Token> <Token>{"{yy}"}</Token> <Token>{"{mm}"}</Token> and a counter{" "}
            <Token>{"{seq:02d}"}</Token>. The counter restarts when the rest of the number changes, so with{" "}
            <Token>{"{mm}"}</Token> it counts within the month. Documents can use <Token>{"{order}"}</Token>, the number
            of their order.
          </DialogDescription>
        </DialogHeader>

        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault()
            save.mutate()
          }}
        >
          <Field label="Name *" hint="E.g. the prefix of the series.">
            <Input value={form.name} onChange={(event) => setName(event.target.value)} required autoFocus={!series} />
          </Field>
          <FormatField
            label="Order number"
            value={form.order_format}
            example={exampleOrder}
            onChange={(event) => {
              setFormatFollowsName(false)
              set("order_format")(event)
            }}
          />
          <FormatField
            label="Proforma invoice"
            value={form.proforma_format}
            example={previewNumber(form.proforma_format, exampleOrder)}
            onChange={set("proforma_format")}
          />
          <FormatField
            label="Invoice"
            value={form.invoice_format}
            example={previewNumber(form.invoice_format, exampleOrder)}
            onChange={set("invoice_format")}
          />
          <FormatField
            label="Delivery note"
            value={form.delivery_format}
            example={previewNumber(form.delivery_format, exampleOrder)}
            onChange={set("delivery_format")}
          />
          <FormatField
            label="Quote"
            value={form.quote_format}
            example={previewNumber(form.quote_format, exampleOrder)}
            onChange={set("quote_format")}
          />
          <div className="space-y-2 self-end">
            <SwitchRow
              label="Default series"
              checked={form.is_default}
              onCheckedChange={(is_default) => setForm((previous) => ({ ...previous, is_default }))}
            />
            <SwitchRow
              label="Active"
              checked={form.is_active}
              onCheckedChange={(is_active) => setForm((previous) => ({ ...previous, is_active }))}
            />
          </div>

          <DialogFooter className="gap-2 sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!form.name.trim() || save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function Token({ children }: { children: string }) {
  return <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">{children}</code>
}

function FormatField({
  label,
  value,
  example,
  onChange,
}: {
  label: string
  value: string
  example: string
  onChange: (event: { target: { value: string } }) => void
}) {
  return (
    <Field label={label} hint={`First this month: ${example || "–"}`}>
      <Input value={value} onChange={onChange} className="font-mono" required />
    </Field>
  )
}

function SwitchRow({
  label,
  checked,
  onCheckedChange,
}: {
  label: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-md border border-border/70 px-3 py-2">
      <span className="text-sm font-medium text-foreground">{label}</span>
      <Switch checked={checked} onCheckedChange={onCheckedChange} aria-label={label} />
    </div>
  )
}
