import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { ArrowDown, ArrowUp, BookmarkPlus, Lock, MoreHorizontal, Package, Plus, Tag, Trash2, X } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

import { AddItemDialog, needsDecision, type AddItemChoice, type PendingItem } from "./AddItemDialog"
import { CommitInput, useOrderAction } from "./CommitField"
import { PriceListPicker, WarehousePicker, type WarehouseComponent } from "./OrderItemPicker"
import { APPROX_HINT, approxInBase, useCurrencies } from "./useCurrencies"
import {
  SALES_API,
  SectionCard,
  apiErrorMessage,
  formatMoney,
  orderStatusLabel,
  trimDecimal,
  type CatalogItem,
  type OrderDetail,
  type OrderItem,
} from "./shared"

/** After a line is added: say which of its stock material the warehouse does not have. */
function warnShortage(order: OrderDetail) {
  const item = order.items.reduce<OrderItem | null>((last, item) => (!last || item.id > last.id ? item : last), null)
  if (!item || order.stock.state === "issued") return
  const components = new Set(order.materials.filter((m) => m.order_item_id === item.id).map((m) => m.component_id))
  const short = order.stock.shortages.filter((row) => components.has(row.component_id) && row.missing > 0)
  if (short.length === 0) return
  const where = order.stock.warehouse_name ? ` in ${order.stock.warehouse_name}` : ""
  toast.warning(`Not enough stock${where}`, {
    description: `${short
      .map((row) => `${row.component_name}: ${Math.max(row.free, 0)} of ${row.needed} free`)
      .join(", ")}. Request the missing parts under Costs.`,
  })
}

const headClass = "px-2 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"

export function OrderItemsCard({
  order,
  canEdit,
  className,
}: {
  order: OrderDetail
  canEdit: boolean
  className?: string
}) {
  const action = useOrderAction(order.id)
  const editable = canEdit && order.is_editable
  const vatPayer = order.seller.is_vat_payer
  const [showCosts, setShowCosts] = useState(false)
  const [focusItemId, setFocusItemId] = useState<number | null>(null)
  // A picked item that needs a decision first: options to tick, or a price in another currency.
  const [pending, setPending] = useState<PendingItem | null>(null)
  // Which search is open under the "add item" buttons; closed until one of them is clicked.
  const [addingFrom, setAddingFrom] = useState<"price-list" | "warehouse" | null>(null)

  // A new custom item starts empty, so put the cursor straight into its name.
  useEffect(() => {
    if (focusItemId === null) return
    document.querySelector<HTMLInputElement>(`[data-item-name="${focusItemId}"]`)?.focus()
    setFocusItemId(null)
  }, [focusItemId])

  const patchItem = (item: OrderItem, body: Record<string, unknown>) =>
    action.mutateAsync({ path: `items/${item.id}/`, method: "PATCH", body })

  const addItem = (body: Record<string, unknown>, focus: boolean) =>
    action.mutate(
      { path: "items/", method: "POST", body },
      {
        onSuccess: (updated) => {
          if (focus) setFocusItemId(updated.items[updated.items.length - 1]?.id ?? null)
          else warnShortage(updated)
        },
      },
    )

  const queryClient = useQueryClient()
  const { baseCode, currencies } = useCurrencies()
  // What a foreign-currency order comes to in the base currency today, for orientation.
  const approxTotal = approxInBase([{ currency: order.currency, amount: order.totals.total }], currencies, baseCode)
  const approxRow = approxTotal !== null && (
    <>
      <dt className="text-xs text-muted-foreground" title={APPROX_HINT}>
        Roughly in {baseCode}
      </dt>
      <dd className="text-right text-xs tabular-nums text-muted-foreground" title={APPROX_HINT}>
        ≈ {formatMoney(approxTotal, baseCode)}
      </dd>
    </>
  )
  const saveToPriceList = useMutation({
    mutationFn: (item: OrderItem) =>
      apiFetch(`${SALES_API}/catalog-items/`, {
        method: "POST",
        body: JSON.stringify({
          name: item.name,
          description: item.description,
          unit: item.unit,
          prices: { [order.currency]: item.unit_price },
          // The price list keeps costs in the base currency; another currency's cost is left out.
          unit_cost: order.currency === baseCode ? item.unit_cost : null,
          vat_rate: vatPayer ? item.vat_rate : null,
        }),
      }),
    onSuccess: (_created, item) => {
      queryClient.invalidateQueries({ queryKey: ["sales-catalog-items"] })
      toast.success(`${item.name} saved to the price list.`)
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to save the item to the price list.")),
  })

  const pickFromPriceList = (item: CatalogItem) => {
    if (needsDecision(item)) setPending({ kind: "catalog", item })
    else addItem({ catalog_item_id: item.id }, false)
  }

  const pickFromWarehouse = async (component: WarehouseComponent) => {
    if (order.currency === baseCode) {
      addItem({ component_id: component.id }, false)
      return
    }
    // Warehouse prices are in the base currency: show the converted price and ask.
    try {
      const detail = await apiFetch<{ selling_price: number | null }>(`/api/v1/store/component/${component.id}/`)
      setPending({ kind: "component", component, basePrice: detail.selling_price ?? null })
    } catch (error) {
      toast.error(apiErrorMessage(error, "Failed to read the warehouse price."))
    }
  }

  const confirmPending = ({ body, rememberPrices }: AddItemChoice) => {
    action.mutate(
      { path: "items/", method: "POST", body },
      {
        onSuccess: (updated) => {
          setPending(null)
          warnShortage(updated)
          if (rememberPrices.length === 0) return
          Promise.all(
            rememberPrices.map(({ path, price }) =>
              apiFetch(`${SALES_API}/${path}`, {
                method: "PATCH",
                body: JSON.stringify({ prices: { [order.currency]: price } }),
              }),
            ),
          )
            .then(() => queryClient.invalidateQueries({ queryKey: ["sales-catalog-items"] }))
            .catch((error) => toast.error(apiErrorMessage(error, "The price was not saved to the price list.")))
        },
      },
    )
  }

  const move = (index: number, offset: number) => {
    const ids = order.items.map((item) => item.id)
    const target = index + offset
    if (target < 0 || target >= ids.length) return
    ;[ids[index], ids[target]] = [ids[target], ids[index]]
    action.mutate({ path: "items/reorder/", method: "POST", body: { ids } })
  }

  return (
    <SectionCard
      title="Items"
      className={className}
      summary={`${order.items.length} ${order.items.length === 1 ? "item" : "items"} · ${formatMoney(
        order.totals.total,
        order.currency,
      )}`}
      actions={
        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={showCosts} onChange={(event) => setShowCosts(event.target.checked)} />
          Show unit costs
        </label>
      }
    >
      {canEdit && !order.is_editable && (
        <div className="flex items-center gap-2 border-b border-border/60 bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
          <Lock className="h-3.5 w-3.5" />
          Items are locked while the order is {orderStatusLabel[order.status].toLowerCase()}. Move it back to In progress
          to change them.
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[44rem] border-collapse text-sm">
          <thead>
            <tr className="border-b border-border/60">
              <th className={`${headClass} pl-4`}>Item</th>
              <th className={`${headClass} w-16 text-right`}>Qty</th>
              <th className={`${headClass} w-14`}>Unit</th>
              <th className={`${headClass} w-24 text-right`} title={vatPayer ? "Without VAT" : undefined}>
                Unit price
              </th>
              <th className={`${headClass} w-16 whitespace-nowrap text-right`}>Disc. %</th>
              {vatPayer && <th className={`${headClass} w-16 whitespace-nowrap text-right`}>VAT %</th>}
              {showCosts && <th className={`${headClass} w-20 text-right`}>Unit cost</th>}
              <th className={`${headClass} w-28 text-right`}>{vatPayer ? "Total excl. VAT" : "Total"}</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {order.items.map((item, index) => (
              <tr key={item.id} className="border-b border-border/40 align-top">
                <td className="py-1.5 pl-2.5 pr-2">
                  <div className="flex items-start gap-1">
                    <div className="min-w-0 flex-1">
                      <CommitInput
                        aria-label="Item name"
                        value={item.name}
                        disabled={!editable}
                        placeholder="Item name"
                        data-item-name={item.id}
                        className="font-medium"
                        onCommit={(name) => patchItem(item, { name })}
                      />
                      {(editable || item.description) && (
                        <CommitInput
                          aria-label="Item description"
                          multiline
                          value={item.description}
                          disabled={!editable}
                          placeholder="Description (optional)"
                          className="py-0.5 text-xs text-muted-foreground"
                          onCommit={(description) => patchItem(item, { description })}
                        />
                      )}
                    </div>
                    {item.component_id && (
                      <Link
                        to={`/store/component/${item.component_id}`}
                        title={`Stock item: ${item.component_name ?? ""}`}
                        className="mt-1.5 shrink-0 text-muted-foreground hover:text-primary"
                      >
                        <Package className="h-4 w-4" />
                      </Link>
                    )}
                  </div>
                </td>
                <td className="px-1 py-1.5">
                  <CommitInput
                    aria-label="Quantity"
                    numeric
                    value={trimDecimal(item.quantity)}
                    disabled={!editable}
                    onCommit={(quantity) => patchItem(item, { quantity })}
                  />
                </td>
                <td className="px-1 py-1.5">
                  <CommitInput
                    aria-label="Unit"
                    value={item.unit}
                    disabled={!editable}
                    onCommit={(unit) => patchItem(item, { unit })}
                  />
                </td>
                <td className="px-1 py-1.5">
                  <CommitInput
                    aria-label="Unit price"
                    numeric
                    value={trimDecimal(item.unit_price)}
                    disabled={!editable}
                    onCommit={(unit_price) => patchItem(item, { unit_price })}
                  />
                </td>
                <td className="px-1 py-1.5">
                  <CommitInput
                    aria-label="Discount percent"
                    numeric
                    value={trimDecimal(item.discount_percent)}
                    disabled={!editable}
                    onCommit={(discount_percent) => patchItem(item, { discount_percent })}
                  />
                </td>
                {vatPayer && (
                  <td className="px-1 py-1.5">
                    <CommitInput
                      aria-label="VAT rate"
                      numeric
                      value={trimDecimal(item.vat_rate)}
                      disabled={!editable}
                      onCommit={(vat_rate) => patchItem(item, { vat_rate })}
                    />
                  </td>
                )}
                {showCosts && item.stock_unit_cost !== null && (
                  <td
                    className="whitespace-nowrap px-2 py-2.5 text-right tabular-nums text-muted-foreground"
                    title="What the item's stock material costs per unit; change it under Costs"
                  >
                    <Package className="mr-1 inline h-3 w-3 align-[-1px]" />
                    {trimDecimal(Number(item.stock_unit_cost).toFixed(2))}
                  </td>
                )}
                {showCosts && item.stock_unit_cost === null && (
                  <td className="px-1 py-1.5">
                    <CommitInput
                      aria-label="Unit cost"
                      numeric
                      allowEmpty
                      value={trimDecimal(item.unit_cost)}
                      disabled={!editable}
                      placeholder="–"
                      className="text-muted-foreground"
                      onCommit={(unit_cost) => patchItem(item, { unit_cost: unit_cost === "" ? null : unit_cost })}
                    />
                  </td>
                )}
                <td className="whitespace-nowrap px-2 py-2.5 text-right font-medium tabular-nums">
                  {formatMoney(item.total_net, order.currency)}
                </td>
                <td className="py-1.5 pr-2 text-right">
                  {editable && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Item actions">
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem disabled={index === 0} onClick={() => move(index, -1)}>
                          <ArrowUp className="mr-2 h-4 w-4" />
                          Move up
                        </DropdownMenuItem>
                        <DropdownMenuItem disabled={index === order.items.length - 1} onClick={() => move(index, 1)}>
                          <ArrowDown className="mr-2 h-4 w-4" />
                          Move down
                        </DropdownMenuItem>
                        {!item.component_id && (
                          <DropdownMenuItem disabled={!item.name.trim()} onClick={() => saveToPriceList.mutate(item)}>
                            <BookmarkPlus className="mr-2 h-4 w-4" />
                            Save to price list
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-rose-600 focus:text-rose-600"
                          onClick={() => action.mutate({ path: `items/${item.id}/`, method: "DELETE" })}
                        >
                          <Trash2 className="mr-2 h-4 w-4" />
                          Remove
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </td>
              </tr>
            ))}
            {order.items.length === 0 && (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center text-sm text-muted-foreground">
                  No items yet. Add what you are selling: pick it from the price list or the warehouse, or type it in.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {editable && (
        <div className="border-b border-border/60 px-4 py-3">
          <div className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">Add item</div>
          <div className="flex flex-wrap gap-2">
            {(
              [
                { source: "price-list", label: "From price list", icon: Tag },
                { source: "warehouse", label: "From warehouse", icon: Package },
              ] as const
            ).map(({ source, label, icon: Icon }) => (
              <Button
                key={source}
                variant={addingFrom === source ? "secondary" : "outline"}
                size="sm"
                aria-pressed={addingFrom === source}
                onClick={() => setAddingFrom((current) => (current === source ? null : source))}
              >
                <Icon />
                {label}
              </Button>
            ))}
            <Button
              variant="outline"
              size="sm"
              disabled={action.isPending}
              onClick={() => {
                setAddingFrom(null)
                addItem({ name: "" }, true)
              }}
            >
              <Plus />
              Custom item
            </Button>
          </div>
          {/* The search takes the whole width and stays open, so several items can be added in a row. */}
          {addingFrom && (
            <div className="mt-2 flex items-center gap-1">
              <div className="min-w-0 flex-1">
                {addingFrom === "price-list" ? (
                  <PriceListPicker key="price-list" autoFocus currency={order.currency} onPick={pickFromPriceList} />
                ) : (
                  <WarehousePicker key="warehouse" autoFocus onPick={(component) => void pickFromWarehouse(component)} />
                )}
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9 shrink-0"
                aria-label="Close the search"
                onClick={() => setAddingFrom(null)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          )}
        </div>
      )}

      <AddItemDialog
        orderId={order.id}
        currency={order.currency}
        pending={pending}
        busy={action.isPending}
        onClose={() => setPending(null)}
        onAdd={confirmPending}
      />

      <div className="flex justify-end px-4 py-3">
        <dl className="grid w-full max-w-xs grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm">
          {vatPayer ? (
            <>
              <dt className="text-muted-foreground">Net total</dt>
              <dd className="text-right tabular-nums">{formatMoney(order.totals.total_net, order.currency)}</dd>
              {order.totals.vat_breakdown.map((row) => (
                <div key={row.rate} className="contents">
                  <dt className="text-muted-foreground">VAT {trimDecimal(row.rate)} %</dt>
                  <dd className="text-right tabular-nums">{formatMoney(row.vat, order.currency)}</dd>
                </div>
              ))}
              <dt className="border-t border-border/60 pt-1.5 font-semibold">Total incl. VAT</dt>
              <dd className="border-t border-border/60 pt-1.5 text-right text-base font-semibold tabular-nums">
                {formatMoney(order.totals.total, order.currency)}
              </dd>
              {approxRow}
            </>
          ) : (
            <>
              <dt className="font-semibold">Total</dt>
              <dd className="text-right text-base font-semibold tabular-nums">
                {formatMoney(order.totals.total, order.currency)}
              </dd>
              {approxRow}
              <dt className="col-span-2 text-xs text-muted-foreground">The seller is not a VAT payer; no VAT is charged.</dt>
            </>
          )}
        </dl>
      </div>
    </SectionCard>
  )
}
