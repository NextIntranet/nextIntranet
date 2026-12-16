import { Fragment, useEffect, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { ArrowDown, ArrowUp, BookmarkPlus, ListPlus, Lock, MoreHorizontal, Package, Plus, RotateCcw, Tag, Trash2, TrendingDown, TrendingUp, Truck, Wrench, X } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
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
  currencySymbol,
  formatMoney,
  orderStatusLabel,
  trimDecimal,
  type CatalogItem,
  type OrderDetail,
  type OrderItem,
  type OrderItemExtra,
} from "./shared"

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
  // Every amount in the table carries the order's currency, small, inside its field.
  const symbol = currencySymbol(order.currency)
  const [showCosts, setShowCosts] = useState(false)
  const [focusItemId, setFocusItemId] = useState<number | null>(null)
  // A picked item that needs a decision first: options to tick, or a price in another currency.
  const [pending, setPending] = useState<PendingItem | null>(null)
  // Which search is open under the "add item" buttons; closed until one of them is clicked.
  const [addingFrom, setAddingFrom] = useState<"price-list" | "warehouse" | null>(null)

  const [focusExtraId, setFocusExtraId] = useState<number | null>(null)

  // A new custom item or sub-item starts empty, so put the cursor straight into its name.
  useEffect(() => {
    if (focusItemId === null) return
    document.querySelector<HTMLInputElement>(`[data-item-name="${focusItemId}"]`)?.focus()
    setFocusItemId(null)
  }, [focusItemId])
  useEffect(() => {
    if (focusExtraId === null) return
    document.querySelector<HTMLInputElement>(`[data-extra-name="${focusExtraId}"]`)?.focus()
    setFocusExtraId(null)
  }, [focusExtraId])

  const patchItem = (item: OrderItem, body: Record<string, unknown>) =>
    action.mutateAsync({ path: `items/${item.id}/`, method: "PATCH", body })

  const extraPath = (item: OrderItem, extra?: OrderItemExtra) =>
    `items/${item.id}/extras/${extra ? `${extra.id}/` : ""}`
  const patchExtra = (item: OrderItem, extra: OrderItemExtra, body: Record<string, unknown>) =>
    action.mutateAsync({ path: extraPath(item, extra), method: "PATCH", body })
  const addExtra = (item: OrderItem, body: Record<string, unknown>) =>
    action.mutate(
      { path: extraPath(item), method: "POST", body },
      {
        onSuccess: (updated) => {
          // A typed-in sub-item starts without a name: put the cursor into it.
          if (body.option_id) return
          const extras = updated.items.find((line) => line.id === item.id)?.extras ?? []
          setFocusExtraId(extras[extras.length - 1]?.id ?? null)
        },
      },
    )

  const addItem = (body: Record<string, unknown>, focus: boolean) =>
    action.mutate(
      { path: "items/", method: "POST", body },
      {
        onSuccess: (updated) => {
          if (focus) setFocusItemId(updated.items[updated.items.length - 1]?.id ?? null)
        },
      },
    )

  const queryClient = useQueryClient()
  const { baseCode, currencies } = useCurrencies()
  // How far the prices of the order are from the price list, before discounts; UI only.
  const listDeviation = order.items.reduce(
    (sum, item) => (item.list_difference === null ? sum : sum + Number(item.quantity) * Number(item.list_difference)),
    0,
  )
  const deviationRow = Math.abs(listDeviation) >= 0.005 && (
    <>
      <dt className="text-xs text-muted-foreground" title={LIST_HINT}>
        Difference from price list
      </dt>
      <dd
        className={`text-right text-xs tabular-nums ${listDeviation < 0 ? "text-amber-700" : "text-sky-700"}`}
        title={LIST_HINT}
      >
        {listDeviation > 0 ? "+" : ""}
        {formatMoney(listDeviation, order.currency)}
      </dd>
    </>
  )
  // Cells after the unit price: discount, VAT, unit cost, total and the actions.
  const trailingColumns = 3 + (vatPayer ? 1 : 0) + (showCosts ? 1 : 0)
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
    mutationFn: async (item: OrderItem) => {
      const created = await apiFetch<CatalogItem>(`${SALES_API}/catalog-items/`, {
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
      })
      // The sub-items become the options of the new price list item.
      for (const extra of item.extras) {
        await apiFetch(`${SALES_API}/catalog-items/${created.id}/options/`, {
          method: "POST",
          body: JSON.stringify({ name: extra.name, prices: { [order.currency]: extra.unit_price } }),
        })
      }
      return created
    },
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
        onSuccess: () => {
          setPending(null)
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
            {order.items.map((item, index) => {
              const hasExtras = item.extras.length > 0
              return (
              <Fragment key={item.id}>
              <tr className={`${hasExtras ? "" : "border-b border-border/40"} align-top`}>
                <td className="py-1 pl-2.5 pr-2">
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
                    <DeliveryMark item={item} order={order} />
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
                <td className="px-1 py-1">
                  <CommitInput
                    aria-label="Quantity"
                    numeric
                    value={trimDecimal(item.quantity)}
                    disabled={!editable}
                    onCommit={(quantity) => patchItem(item, { quantity })}
                  />
                </td>
                <td className="px-1 py-1">
                  <CommitInput
                    aria-label="Unit"
                    value={item.unit}
                    disabled={!editable}
                    onCommit={(unit) => patchItem(item, { unit })}
                  />
                </td>
                <td className="px-1 py-1">
<div className="flex items-center gap-0.5">
<ListPriceHint
                    price={item.full_unit_price}
                    listPrice={item.full_list_price}
                    difference={item.list_difference}
                    currency={order.currency}
                    onReset={editable && !hasExtras && item.list_price !== null
                      ? () => void patchItem(item, { unit_price: item.list_price }).catch(() => undefined)
                      : undefined}
                  />
<div className="min-w-0 flex-1">
                  {hasExtras ? (
                    // The sum of the parts below; each part is priced on its own row.
                    <div
                      className="px-1.5 py-1 text-right font-medium tabular-nums"
                      title="Base price plus sub-items; the document prints this one price"
                    >
                      {trimDecimal(item.full_unit_price)}
                      <span className="ml-1 text-[11px] font-normal text-muted-foreground">{symbol}</span>
                    </div>
                  ) : (
                    <CommitInput
                      aria-label="Unit price"
                    suffix={symbol}
                      numeric
                      value={trimDecimal(item.unit_price)}
                      disabled={!editable}
                      onCommit={(unit_price) => patchItem(item, { unit_price })}
                    />
                  )}
</div>
</div>
                </td>
                <td className="px-1 py-1">
                  <CommitInput
                    aria-label="Discount percent"
                    suffix="%"
                    numeric
                    value={trimDecimal(item.discount_percent)}
                    disabled={!editable}
                    onCommit={(discount_percent) => patchItem(item, { discount_percent })}
                  />
                </td>
                {vatPayer && (
                  <td className="px-1 py-1">
                    <CommitInput
                      aria-label="VAT rate"
                    suffix="%"
                      numeric
                      value={trimDecimal(item.vat_rate)}
                      disabled={!editable}
                      onCommit={(vat_rate) => patchItem(item, { vat_rate })}
                    />
                  </td>
                )}
                {showCosts && (
                  <td className="px-1 py-1">
                    <CommitInput
                      aria-label="Unit cost"
                    suffix={symbol}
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
                <td className="whitespace-nowrap px-2 py-1.5 text-right font-medium tabular-nums">
                  {formatMoney(item.total_net, order.currency)}
                </td>
                <td className="py-1 pr-2 text-right">
                  {editable && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Item actions">
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => addExtra(item, { name: "" })}>
                          <ListPlus className="mr-2 h-4 w-4" />
                          Add sub-item
                        </DropdownMenuItem>
                        {item.catalog_item_id && (
                          <PriceListOptionItems
                            item={item}
                            currency={order.currency}
                            onPick={(optionId) => addExtra(item, { option_id: optionId })}
                          />
                        )}
                        <DropdownMenuItem onClick={() => void patchItem(item, { is_service: !item.is_service }).catch(() => undefined)}>
                          <Wrench className="mr-2 h-4 w-4" />
                          {item.is_service ? "Deliver it (not a service)" : "Mark as service (not delivered)"}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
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
              {hasExtras && (
                <>
                  <tr className="align-top">
                    <td className="py-0.5 pl-4 pr-2">
                      <div className="px-1.5 py-1 text-xs text-muted-foreground">Base price</div>
                    </td>
                    <td colSpan={2} />
                    <td className="px-1 py-0.5">
<div className="flex items-center gap-0.5">
<ListPriceHint
                        price={item.unit_price}
                        listPrice={item.list_price}
                        currency={order.currency}
                        onReset={editable && item.list_price !== null
                          ? () => void patchItem(item, { unit_price: item.list_price }).catch(() => undefined)
                          : undefined}
                      />
<div className="min-w-0 flex-1">
                      <CommitInput
                        aria-label="Base price"
                    suffix={symbol}
                        numeric
                        value={trimDecimal(item.unit_price)}
                        disabled={!editable}
                        className="py-0.5 text-xs"
                        onCommit={(unit_price) => patchItem(item, { unit_price })}
                      />
</div>
</div>
                    </td>
                    <td colSpan={trailingColumns} />
                  </tr>
                  {item.extras.map((extra, extraIndex) => (
                    <tr
                      key={extra.id}
                      className={`align-top ${extraIndex === item.extras.length - 1 ? "border-b border-border/40" : ""}`}
                    >
                      <td className="py-0.5 pl-4 pr-2">
                        <div className="flex items-start gap-1">
                          <span className="mt-1 text-xs text-muted-foreground">•</span>
                          <CommitInput
                            aria-label="Sub-item name"
                            value={extra.name}
                            disabled={!editable}
                            placeholder="Sub-item name, e.g. Glass dome"
                            data-extra-name={extra.id}
                            className="py-0.5 text-xs"
                            onCommit={(name) => patchExtra(item, extra, { name })}
                          />
                        </div>
                      </td>
                      <td colSpan={2} />
                      <td className="px-1 py-0.5">
<div className="flex items-center gap-0.5">
<ListPriceHint
                          price={extra.unit_price}
                          listPrice={extra.list_price}
                          currency={order.currency}
                          onReset={editable && extra.list_price !== null
                            ? () => void patchExtra(item, extra, { unit_price: extra.list_price }).catch(() => undefined)
                            : undefined}
                        />
<div className="min-w-0 flex-1">
                        <CommitInput
                          aria-label={`Price of ${extra.name || "the sub-item"}`}
                    suffix={symbol}
                          numeric
                          value={trimDecimal(extra.unit_price)}
                          disabled={!editable}
                          className="py-0.5 text-xs"
                          onCommit={(unit_price) => patchExtra(item, extra, { unit_price })}
                        />
</div>
</div>
                      </td>
                      <td colSpan={trailingColumns - 1} />
                      <td className="py-0.5 pr-2 text-right">
                        {editable && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7"
                            aria-label={`Remove ${extra.name || "the sub-item"}`}
                            onClick={() => action.mutate({ path: extraPath(item, extra), method: "DELETE" })}
                          >
                            <X className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </>
              )}
              </Fragment>
              )
            })}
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
              {deviationRow}
            </>
          ) : (
            <>
              <dt className="font-semibold">Total</dt>
              <dd className="text-right text-base font-semibold tabular-nums">
                {formatMoney(order.totals.total, order.currency)}
              </dd>
              {approxRow}
              {deviationRow}
              <dt className="col-span-2 text-xs text-muted-foreground">The seller is not a VAT payer; no VAT is charged.</dt>
            </>
          )}
        </dl>
      </div>
    </SectionCard>
  )
}

const LIST_HINT = "The price list price when the item was added to the order. Shown here only, never on documents."

/**
 * A small icon before a price that differs from the price list; hovering it (or clicking,
 * on a touch screen) shows what the list says, by how much the price differs and a way back.
 */
function ListPriceHint({
  price,
  listPrice,
  difference: knownDifference,
  currency,
  onReset,
}: {
  price: string
  listPrice: string | null
  /** For a whole line, whose parts may not all be in the price list: the difference of those that are. */
  difference?: string | null
  currency: string
  onReset?: () => void
}) {
  const [open, setOpen] = useState(false)
  const closeTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(closeTimer.current), [])

  if (knownDifference === undefined && listPrice === null) return null
  if (knownDifference === null) return null
  const difference = knownDifference !== undefined ? Number(knownDifference) : Number(price) - Number(listPrice)
  if (Math.abs(difference) < 0.00005) return null
  const percent = listPrice !== null && Number(listPrice) ? (difference / Number(listPrice)) * 100 : null
  const tone = difference < 0 ? "text-amber-600" : "text-sky-600"
  const Icon = difference < 0 ? TrendingDown : TrendingUp

  // The card stays open while the pointer moves from the icon onto it, so its button can be clicked.
  const show = () => {
    window.clearTimeout(closeTimer.current)
    setOpen(true)
  }
  const hide = () => {
    window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => setOpen(false), 150)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`shrink-0 rounded p-0.5 hover:bg-muted ${tone}`}
          aria-label="Differs from the price list"
          onMouseEnter={show}
          onMouseLeave={hide}
        >
          <Icon className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        className="w-auto max-w-xs p-3 text-xs"
        onMouseEnter={show}
        onMouseLeave={hide}
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 tabular-nums">
          {listPrice !== null && (
            <>
              <dt className="text-muted-foreground">Price list</dt>
              <dd className="text-right">{formatMoney(listPrice, currency)}</dd>
            </>
          )}
          <dt className="text-muted-foreground">Difference</dt>
          <dd className={`text-right font-medium ${tone}`}>
            {difference > 0 ? "+" : ""}
            {formatMoney(difference, currency)}
            {percent !== null && ` (${percent > 0 ? "+" : ""}${percent.toFixed(1)} %)`}
          </dd>
        </dl>
        <p className="mt-2 text-muted-foreground">{LIST_HINT}</p>
        {onReset && (
          <Button
            size="sm"
            variant="outline"
            className="mt-2 h-7 w-full text-xs"
            onClick={() => {
              setOpen(false)
              onReset()
            }}
          >
            <RotateCcw className="h-3 w-3" />
            Use the price list price
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}

/** The options of the line's price list item that it does not have yet, to add as sub-items. */
function PriceListOptionItems({
  item,
  currency,
  onPick,
}: {
  item: OrderItem
  currency: string
  onPick: (optionId: number) => void
}) {
  // Rendered only while the menu is open, so the price list item is read when needed.
  const { data } = useQuery<CatalogItem>({
    queryKey: ["sales-catalog-item", item.catalog_item_id, currency],
    queryFn: () => apiFetch<CatalogItem>(`${SALES_API}/catalog-items/${item.catalog_item_id}/?currency=${currency}`),
  })
  const used = new Set(item.extras.map((extra) => extra.option_id))
  const available = (data?.options ?? []).filter((option) => !used.has(option.id))
  return (
    <>
      {available.map((option) => (
        <DropdownMenuItem key={option.id} onClick={() => onPick(option.id)}>
          <Plus className="mr-2 h-4 w-4" />
          <span className="flex-1">{option.name}</span>
          {option.price && (
            <span className="ml-4 text-xs tabular-nums text-muted-foreground">
              +{formatMoney(option.price.unit_price, currency)}
            </span>
          )}
        </DropdownMenuItem>
      ))}
    </>
  )
}

/** Next to a line: "service", or how much of it was delivered ("2/3", green when all). */
function DeliveryMark({ item, order }: { item: OrderItem; order: OrderDetail }) {
  if (item.is_service) {
    return (
      <span
        className="mt-1.5 shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground"
        title="A service is not delivered"
      >
        service
      </span>
    )
  }
  const line = order.delivery?.lines?.[String(item.id)]
  if (!line || (Number(line.delivered) === 0 && Number(line.planned) === 0)) return null
  const done = Number(line.delivered) >= Number(line.ordered)
  const planned = Number(line.planned) > 0 ? `, ${trimDecimal(line.planned)} in a draft` : ""
  return (
    <span
      className={`mt-1.5 inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums ${
        done ? "text-green-700" : "text-muted-foreground"
      }`}
      title={`Delivered ${trimDecimal(line.delivered)} of ${trimDecimal(line.ordered)}${planned}`}
    >
      <Truck className="h-3.5 w-3.5" />
      {trimDecimal(line.delivered)}/{trimDecimal(line.ordered)}
    </span>
  )
}
