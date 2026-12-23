import { useEffect, useState } from "react"
import { ExternalLink, Eye, Plus, Trash2, Truck } from "lucide-react"
import { toast } from "sonner"

import { usePdfViewer } from "@/components/pdf/PdfViewer"
import { confirmAction } from "@/components/ConfirmDialog"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { ScanInput } from "@/components/ScanInput"
import { cn } from "@/lib/utils"

import { useOrderAction } from "./CommitField"
import {
  Field,
  SALES_API,
  SectionCard,
  deliveryStatusClass,
  deliveryStatusLabel,
  fieldClass,
  formatDate,
  parseDecimal,
  todayIso,
  trimDecimal,
  type Delivery,
  type DeliveryParcel,
  type OrderDetail,
} from "./shared"
import { useCarriers } from "./useOrderOptions"

const ADDRESS_FIELDS = [
  ["recipient", "Recipient"],
  ["contact_person", "Contact person"],
  ["phone", "Phone"],
  ["street", "Street"],
  ["city", "City"],
  ["zip_code", "ZIP code"],
  ["country", "Country"],
] as const

type AddressKey = (typeof ADDRESS_FIELDS)[number][0]

const stateLabel = { none: "Not delivered", partial: "Partly delivered", delivered: "Delivered" } as const

/** What left the house for the order: deliveries with their delivery notes, parcels and tracking. */
export function OrderDeliveriesCard({ order, canEdit }: { order: OrderDetail; canEdit: boolean }) {
  const action = useOrderAction(order.id)
  const [openId, setOpenId] = useState<string | null>(null)
  // Read from the order every time, so the dialog shows what was just saved.
  const open = order.deliveries.find((delivery) => delivery.id === openId) ?? null
  const summary = order.delivery
  const leftToDeliver = Object.values(summary.lines).some((line) => Number(line.left) > 0)
  const units = `${trimDecimal(summary.delivered_units)} of ${trimDecimal(summary.ordered_units)} units`

  const create = () =>
    action.mutate(
      { path: "deliveries/", method: "POST", body: {} },
      {
        onSuccess: (updated) => {
          const drafts = updated.deliveries.filter((delivery) => delivery.status === "draft")
          setOpenId(drafts[drafts.length - 1]?.id ?? null)
        },
      },
    )

  return (
    <SectionCard
      title="Deliveries"
      summary={
        Object.keys(summary.lines).length === 0 ? "Nothing to deliver" : `${stateLabel[summary.state]} · ${units}`
      }
      actions={
        canEdit && order.status !== "cancelled" && leftToDeliver ? (
          <Button variant="outline" size="sm" className="h-8" disabled={action.isPending} onClick={create}>
            <Plus />
            New delivery
          </Button>
        ) : undefined
      }
    >
      {order.deliveries.length === 0 ? (
        <p className="px-4 py-5 text-center text-sm text-muted-foreground">
          {Object.keys(summary.lines).length === 0
            ? "The order has only services; there is nothing to deliver."
            : "Nothing sent yet. A new delivery takes everything left; lower the quantities to deliver in parts."}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-border/60 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-1.5 font-semibold">Delivery note</th>
                <th className="px-2 py-1.5 font-semibold">Dispatched</th>
                <th className="px-2 py-1.5 font-semibold">Carrier · parcels</th>
                <th className="px-2 py-1.5 text-right font-semibold">Units</th>
                <th className="px-4 py-1.5 text-right font-semibold">Status</th>
              </tr>
            </thead>
            <tbody>
              {order.deliveries.map((delivery) => {
                const units = delivery.items.reduce((sum, line) => sum + Number(line.quantity), 0)
                return (
                  <tr
                    key={delivery.id}
                    className="cursor-pointer border-b border-border/40 last:border-b-0 hover:bg-muted/40"
                    onClick={() => setOpenId(delivery.id)}
                  >
                    <td
                      className={cn(
                        "whitespace-nowrap px-4 py-1 font-medium",
                        delivery.status === "cancelled" && "text-muted-foreground line-through",
                      )}
                    >
                      {delivery.number || <span className="font-normal italic text-muted-foreground">Draft</span>}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1 tabular-nums">{formatDate(delivery.dispatch_date)}</td>
                    <td className="px-2 py-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="text-muted-foreground">{delivery.carrier_name ?? "–"}</span>
                        {delivery.parcels.map((parcel) => (
                          <ParcelLink key={parcel.id} parcel={parcel} />
                        ))}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums">{trimDecimal(String(units))}</td>
                    <td className="px-4 py-1 text-right">
                      <span
                        className={cn(
                          "inline-flex rounded-full px-2 py-0.5 text-xs font-medium",
                          deliveryStatusClass[delivery.status],
                        )}
                      >
                        {deliveryStatusLabel[delivery.status]}
                        {delivery.status === "delivered" && delivery.delivered_at ? ` ${formatDate(delivery.delivered_at)}` : ""}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <DeliveryDialog delivery={open} order={order} canEdit={canEdit} onClose={() => setOpenId(null)} />
    </SectionCard>
  )
}

/** A parcel's tracking number, a link to the carrier's tracking when there is one. */
function ParcelLink({ parcel }: { parcel: DeliveryParcel }) {
  const text = parcel.tracking_number || "parcel"
  if (!parcel.link) return <span className="font-mono text-xs">{text}</span>
  return (
    <a
      href={parcel.link}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-0.5 font-mono text-xs text-primary hover:underline"
      onClick={(event) => event.stopPropagation()}
    >
      {text}
      <ExternalLink className="h-3 w-3" />
    </a>
  )
}

interface ParcelRow {
  id?: number
  tracking_number: string
  tracking_url: string
  weight_kg: string
  /** The carrier's link, shown as the placeholder of the link field. */
  link: string
}

const parcelRow = (parcel: DeliveryParcel): ParcelRow => ({
  id: parcel.id,
  tracking_number: parcel.tracking_number,
  tracking_url: parcel.tracking_url,
  weight_kg: parcel.weight_kg === null ? "" : trimDecimal(parcel.weight_kg),
  link: parcel.link,
})

/** One delivery: its lines and address while a draft, its parcels always; dispatching and the delivery note. */
function DeliveryDialog({
  delivery,
  order,
  canEdit,
  onClose,
}: {
  delivery: Delivery | null
  order: OrderDetail
  canEdit: boolean
  onClose: () => void
}) {
  const action = useOrderAction(order.id)
  const { viewPdf } = usePdfViewer()
  const { data: carriers } = useCarriers(Boolean(delivery))
  const [quantities, setQuantities] = useState<Record<number, string>>({})
  const [notes, setNotes] = useState<Record<number, string>>({})
  const [address, setAddress] = useState<Record<AddressKey, string>>({} as Record<AddressKey, string>)
  const [carrierId, setCarrierId] = useState("")
  const [note, setNote] = useState("")
  const [internalNote, setInternalNote] = useState("")
  const [parcels, setParcels] = useState<ParcelRow[]>([])
  const [dispatchDate, setDispatchDate] = useState(todayIso())

  // Reset to what is saved whenever another delivery opens or this one was saved.
  useEffect(() => {
    if (!delivery) return
    setQuantities(Object.fromEntries(delivery.items.map((line) => [line.order_item_id, trimDecimal(line.quantity)])))
    setNotes(Object.fromEntries(delivery.items.map((line) => [line.order_item_id, line.note])))
    setAddress(Object.fromEntries(ADDRESS_FIELDS.map(([key]) => [key, delivery[key]])) as Record<AddressKey, string>)
    setCarrierId(delivery.carrier_id === null ? "" : String(delivery.carrier_id))
    setNote(delivery.note)
    setInternalNote(delivery.internal_note)
    setParcels(delivery.parcels.map(parcelRow))
    setDispatchDate(todayIso())
  }, [delivery?.id, delivery?.updated_at, delivery?.parcels.length])

  if (!delivery) return null

  const draft = delivery.status === "draft"
  const cancelled = delivery.status === "cancelled"
  const editable = canEdit && !cancelled
  const lines = order.items.filter((item) => !item.is_service)
  const state = (itemId: number) => order.delivery.lines[String(itemId)]
  const pdfPath = `${SALES_API}/orders/${order.id}/deliveries/${delivery.id}/pdf/`
  const title = delivery.number ? `Delivery note ${delivery.number}` : "Draft delivery"

  const badQuantity = draft
    ? lines.find((item) => {
        const typed = quantities[item.id] ?? ""
        return typed.trim() !== "" && (parseDecimal(typed) === null || Number(parseDecimal(typed)) < 0)
      })
    : undefined
  const tooMany = draft
    ? lines.find((item) => Number(parseDecimal(quantities[item.id] ?? "") ?? 0) > Number(state(item.id)?.left ?? 0))
    : undefined
  const nothing = draft && lines.every((item) => Number(parseDecimal(quantities[item.id] ?? "") ?? 0) === 0)
  const problem = badQuantity
    ? `Enter a number of units for ${badQuantity.name}.`
    : nothing
      ? "Put at least one unit on the delivery, or delete the draft."
      : null
  const warning = tooMany ? `${tooMany.name}: more than is left to deliver; it cannot be dispatched like this.` : null

  const parcelChanges = () => {
    const saved = new Map(delivery.parcels.map((parcel) => [parcel.id, parcelRow(parcel)]))
    const changed = parcels
      .filter((row) => row.tracking_number.trim() || row.tracking_url.trim() || row.id)
      .filter((row) => {
        const before = row.id ? saved.get(row.id) : undefined
        return (
          !before ||
          before.tracking_number !== row.tracking_number.trim() ||
          before.tracking_url !== row.tracking_url.trim() ||
          before.weight_kg !== row.weight_kg.trim()
        )
      })
      .map((row) => ({
        ...(row.id ? { parcel_id: row.id } : {}),
        tracking_number: row.tracking_number.trim(),
        tracking_url: row.tracking_url.trim(),
        weight_kg: row.weight_kg.trim() ? parseDecimal(row.weight_kg) : null,
      }))
    const kept = new Set(parcels.map((row) => row.id).filter(Boolean))
    const removed = delivery.parcels.filter((parcel) => !kept.has(parcel.id)).map((parcel) => parcel.id)
    return { changed, removed }
  }

  /** Saves the form; resolves when everything went through. */
  const save = async () => {
    const body: Record<string, unknown> = { carrier_id: carrierId ? Number(carrierId) : null, internal_note: internalNote }
    if (draft) {
      Object.assign(body, address, {
        note,
        items: lines.map((item) => ({
          order_item_id: item.id,
          quantity: parseDecimal(quantities[item.id] ?? "") ?? "0",
          note: notes[item.id] ?? "",
        })),
      })
    }
    await action.mutateAsync({ path: `deliveries/${delivery.id}/`, method: "PATCH", body })
    const { changed, removed } = parcelChanges()
    if (changed.length || removed.length) {
      await action.mutateAsync({
        path: `deliveries/${delivery.id}/parcels/`,
        method: "POST",
        body: { parcels: changed, remove_ids: removed },
      })
    }
  }

  const run = (work: () => Promise<unknown>, done: string, close = false) =>
    void work()
      .then(() => {
        toast.success(done)
        if (close) onClose()
      })
      .catch(() => undefined)

  const post = (path: string, body: Record<string, unknown> = {}) =>
    action.mutateAsync({ path: `deliveries/${delivery.id}/${path}/`, method: "POST", body })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <Truck className="h-5 w-5 text-muted-foreground" />
            {title}
            <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", deliveryStatusClass[delivery.status])}>
              {deliveryStatusLabel[delivery.status]}
            </span>
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {draft
              ? "Set how many units go now; the rest can follow in another delivery. Dispatching numbers the delivery note and freezes it."
              : `Order ${order.number}${delivery.dispatch_date ? ` · dispatched ${formatDate(delivery.dispatch_date)}` : ""}. Parcels and tracking numbers can be added any time.`}
          </DialogDescription>
        </DialogHeader>

        <section className="space-y-1.5">
          <h3 className="text-sm font-medium">Items</h3>
          <div className="overflow-x-auto rounded-md border border-border/70">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-border/60 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-1.5 font-semibold">Item</th>
                  {draft && <th className="px-2 py-1.5 text-right font-semibold">Ordered</th>}
                  {draft && <th className="px-2 py-1.5 text-right font-semibold">Left</th>}
                  <th className="w-24 px-2 py-1.5 text-right font-semibold">{draft ? "Now" : "Quantity"}</th>
                </tr>
              </thead>
              <tbody>
                {(draft ? lines : delivery.items).map((row) => {
                  const itemId = "order_item_id" in row ? row.order_item_id : row.id
                  const saved = delivery.items.find((line) => line.order_item_id === itemId)
                  const name = row.name
                  const extras = "extras" in row && Array.isArray(row.extras) ? row.extras : []
                  return (
                    <tr key={itemId} className="border-b border-border/40 align-top last:border-b-0">
                      <td className="px-3 py-1">
                        <div className="font-medium">{name}</div>
                        {extras.length > 0 && (
                          <div className="text-xs text-muted-foreground">
                            {extras.map((extra) => (typeof extra === "string" ? extra : extra.name)).join(" · ")}
                          </div>
                        )}
                        {draft && editable ? (
                          <ScanInput
                            scanMode="append"
                            aria-label={`Note to ${name}`}
                            value={notes[itemId] ?? ""}
                            placeholder="Note, e.g. serial numbers"
                            wrapperClassName="mt-0.5"
                            className="h-6 rounded border-transparent bg-transparent px-0 py-0.5 text-xs text-muted-foreground hover:border-input focus:border-input focus:pl-1 focus-visible:ring-0 focus-visible:ring-offset-0"
                            onChange={(event) => setNotes((previous) => ({ ...previous, [itemId]: event.target.value }))}
                          />
                        ) : (
                          saved?.note && <div className="text-xs text-muted-foreground">{saved.note}</div>
                        )}
                      </td>
                      {draft && (
                        <td className="px-2 py-1 text-right tabular-nums text-muted-foreground">
                          {trimDecimal(state(itemId)?.ordered ?? "0")}
                        </td>
                      )}
                      {draft && (
                        <td className="px-2 py-1 text-right tabular-nums text-muted-foreground">
                          {trimDecimal(state(itemId)?.left ?? "0")}
                        </td>
                      )}
                      <td className="px-2 py-1 text-right">
                        {draft && editable ? (
                          <Input
                            aria-label={`Units of ${name} in this delivery`}
                            value={quantities[itemId] ?? "0"}
                            inputMode="decimal"
                            className="h-7 text-right tabular-nums"
                            onFocus={(event) => event.currentTarget.select()}
                            onChange={(event) => setQuantities((previous) => ({ ...previous, [itemId]: event.target.value }))}
                          />
                        ) : (
                          <span className="font-medium tabular-nums">
                            {trimDecimal(saved?.quantity ?? "0")} {saved?.unit ?? ""}
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="space-y-1.5">
          <h3 className="text-sm font-medium">Deliver to</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {ADDRESS_FIELDS.map(([key, label]) => (
              <Input
                key={key}
                aria-label={label}
                placeholder={label}
                value={address[key] ?? ""}
                disabled={!draft || !editable}
                className="h-8"
                onChange={(event) => setAddress((previous) => ({ ...previous, [key]: event.target.value }))}
              />
            ))}
          </div>
        </section>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Carrier">
            <select
              value={carrierId}
              disabled={!editable}
              onChange={(event) => setCarrierId(event.target.value)}
              className={cn(fieldClass, "h-9")}
            >
              <option value="">No carrier</option>
              {(carriers ?? [])
                .filter((carrier) => carrier.is_active || String(carrier.id) === carrierId)
                .map((carrier) => (
                  <option key={carrier.id} value={carrier.id}>
                    {carrier.name}
                  </option>
                ))}
            </select>
          </Field>
          {draft && (
            <Field label="Dispatch date">
              <Input type="date" value={dispatchDate} onChange={(event) => setDispatchDate(event.target.value)} />
            </Field>
          )}
        </div>

        <section className="space-y-1.5">
          <h3 className="text-sm font-medium">Parcels</h3>
          {parcels.length === 0 && <p className="text-xs text-muted-foreground">No parcels yet.</p>}
          {parcels.map((row, index) => (
            <div key={row.id ?? `new-${index}`} className="flex items-center gap-2">
              <ScanInput
                aria-label={`Tracking number of parcel ${index + 1}`}
                placeholder="Tracking number"
                value={row.tracking_number}
                disabled={!editable}
                wrapperClassName="flex-1"
                className="h-8 font-mono text-xs"
                onChange={(event) =>
                  setParcels((previous) =>
                    previous.map((item, at) => (at === index ? { ...item, tracking_number: event.target.value } : item)),
                  )
                }
              />
              <Input
                aria-label={`Tracking link of parcel ${index + 1}`}
                placeholder={row.link && !row.tracking_url ? "Carrier's link" : "Tracking link (optional)"}
                value={row.tracking_url}
                disabled={!editable}
                className="h-8 flex-[1.4] text-xs"
                onChange={(event) =>
                  setParcels((previous) =>
                    previous.map((item, at) => (at === index ? { ...item, tracking_url: event.target.value } : item)),
                  )
                }
              />
              <Input
                aria-label={`Weight of parcel ${index + 1} in kg`}
                placeholder="kg"
                value={row.weight_kg}
                inputMode="decimal"
                disabled={!editable}
                className="h-8 w-16 text-right text-xs"
                onChange={(event) =>
                  setParcels((previous) =>
                    previous.map((item, at) => (at === index ? { ...item, weight_kg: event.target.value } : item)),
                  )
                }
              />
              {row.link ? (
                <a href={row.link} target="_blank" rel="noreferrer" title="Track the parcel" className="text-primary">
                  <ExternalLink className="h-4 w-4" />
                </a>
              ) : (
                <span className="w-4" />
              )}
              {editable && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8"
                  aria-label={`Remove parcel ${index + 1}`}
                  onClick={() => setParcels((previous) => previous.filter((_item, at) => at !== index))}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          ))}
          {editable && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() =>
                setParcels((previous) => [...previous, { tracking_number: "", tracking_url: "", weight_kg: "", link: "" }])
              }
            >
              <Plus />
              Add parcel
            </Button>
          )}
        </section>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Note on the delivery note">
            <textarea
              value={note}
              rows={2}
              disabled={!draft || !editable}
              className={cn(fieldClass, "py-1.5")}
              onChange={(event) => setNote(event.target.value)}
            />
          </Field>
          <Field label="Internal note">
            <textarea
              value={internalNote}
              rows={2}
              disabled={!editable}
              className={cn(fieldClass, "py-1.5")}
              onChange={(event) => setInternalNote(event.target.value)}
            />
          </Field>
        </div>

        {(problem || warning) && (
          <p className={cn("text-xs font-medium", problem ? "text-rose-600" : "text-amber-700")}>{problem ?? warning}</p>
        )}

        <DialogFooter className="gap-2 sm:justify-between sm:space-x-0">
          <div className="flex gap-2">
            {canEdit && draft && (
              <Button
                type="button"
                variant="ghost"
                className="text-rose-600 hover:text-rose-700"
                disabled={action.isPending}
                onClick={async () => {
                  if (await confirmAction("Delete this draft delivery?")) {
                    run(() => action.mutateAsync({ path: `deliveries/${delivery.id}/`, method: "DELETE" }), "Draft deleted.", true)
                  }
                }}
              >
                Delete draft
              </Button>
            )}
            {canEdit && !draft && !cancelled && (
              <Button
                type="button"
                variant="ghost"
                className="text-rose-600 hover:text-rose-700"
                disabled={action.isPending}
                onClick={async () => {
                  if (
                    await confirmAction(
                      `Cancel delivery ${delivery.number}? It keeps its number; its units count as not delivered again.`,
                    )
                  ) {
                    run(() => post("cancel"), "Delivery cancelled.")
                  }
                }}
              >
                Cancel delivery
              </Button>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                viewPdf({
                  title: draft ? "Delivery note preview" : title,
                  subtitle: [order.customer.name, order.number].join(" · "),
                  path: pdfPath,
                  filename: `delivery-note-${delivery.number || "preview"}.pdf`,
                })
              }
            >
              <Eye />
              {draft ? "Preview" : "Delivery note"}
            </Button>
            {editable && (
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(problem) || action.isPending}
                onClick={() => run(save, "Delivery saved.")}
              >
                Save
              </Button>
            )}
            {canEdit && delivery.status === "dispatched" && (
              <Button type="button" variant="outline" disabled={action.isPending} onClick={() => run(() => post("delivered"), "Marked as delivered.")}>
                Mark delivered
              </Button>
            )}
            {canEdit && draft && (
              <Button
                type="button"
                disabled={Boolean(problem) || Boolean(warning) || action.isPending}
                onClick={() =>
                  run(async () => {
                    await save()
                    await post("dispatch", { dispatch_date: dispatchDate || null })
                  }, "Delivery dispatched.")
                }
              >
                <Truck />
                Dispatch
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
