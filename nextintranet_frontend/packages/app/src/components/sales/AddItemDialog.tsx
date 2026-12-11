import { useEffect, useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { TriangleAlert } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"

import type { WarehouseComponent } from "./OrderItemPicker"
import { cn } from "@/lib/utils"

import {
  Field,
  SALES_API,
  formatMoney,
  parseDecimal,
  type CatalogItem,
  type CatalogItemOption,
  type StockCheck,
} from "./shared"
import { convertAmount, useCurrencies } from "./useCurrencies"

/** Something picked for an order that needs a decision before it becomes a line. */
export type PendingItem =
  | { kind: "catalog"; item: CatalogItem }
  /** `basePrice` is the warehouse selling price in the base currency, if the component has one. */
  | { kind: "component"; component: WarehouseComponent; basePrice: number | null }

/** Whether picking this needs the dialog: it has options to tick or its price was converted. */
export function needsDecision(item: CatalogItem): boolean {
  return item.options.length > 0 || Boolean(item.price?.converted)
}

export interface AddItemChoice {
  body: Record<string, unknown>
  /** Prices the user confirmed and wants stored in the price list for the order's currency. */
  rememberPrices: { path: string; price: string }[]
}

/** An option nobody priced: nothing entered for the currency and nothing to convert from. */
function isUnpriced(option: CatalogItemOption, currency: string): boolean {
  return option.prices[currency] === undefined && !option.price?.converted
}

/** What the option's price field starts with: its price for the order, or nothing when it has none. */
function listedOptionPrice(option: CatalogItemOption, currency: string): string {
  if (isUnpriced(option, currency)) return ""
  return String(Math.round(Number(option.price?.unit_price ?? 0) * 100) / 100)
}

/**
 * Asked before a picked item becomes an order line when there is something to decide:
 * which options apply, and what the price is when none was entered for the order's currency.
 */
export function AddItemDialog({
  orderId,
  currency,
  pending,
  busy,
  onClose,
  onAdd,
}: {
  orderId: string
  currency: string
  pending: PendingItem | null
  busy?: boolean
  onClose: () => void
  onAdd: (choice: AddItemChoice) => void
}) {
  const { currencies, baseCode } = useCurrencies()
  const [selected, setSelected] = useState<Set<number>>(new Set())
  // Option prices typed over the listed ones, by option id.
  const [typedOptionPrices, setTypedOptionPrices] = useState<Record<number, string>>({})
  const [price, setPrice] = useState("")
  // Once the user types a price, ticking options no longer overwrites it.
  const [priceTouched, setPriceTouched] = useState(false)
  const [quantity, setQuantity] = useState("1")
  const [remember, setRemember] = useState(true)

  // `source` and `sourceCode` say what a converted price was converted from.
  const base = useMemo(() => {
    if (!pending) return { amount: 0, converted: false, source: null as number | null, sourceCode: baseCode }
    if (pending.kind === "catalog") {
      // Like the backend: the base-currency price is converted, without one the first other.
      const prices = pending.item.prices
      const sourceCode = prices[baseCode] !== undefined ? baseCode : Object.keys(prices).sort()[0]
      return {
        amount: Number(pending.item.price?.unit_price ?? 0),
        converted: Boolean(pending.item.price?.converted),
        source: sourceCode === undefined ? null : Number(prices[sourceCode]),
        sourceCode: sourceCode ?? baseCode,
      }
    }
    const converted = currency !== baseCode
    const amount = pending.basePrice ?? 0
    return {
      amount: converted ? (convertAmount(amount, baseCode, currency, currencies) ?? amount) : amount,
      converted,
      source: pending.basePrice,
      sourceCode: baseCode,
    }
  }, [pending, baseCode, currency, currencies])

  const options = pending?.kind === "catalog" ? pending.item.options : []
  const chosen = options.filter((option) => selected.has(option.id))
  const optionPrice = (option: CatalogItemOption) => typedOptionPrices[option.id] ?? listedOptionPrice(option, currency)
  const computed = base.amount + chosen.reduce((sum, option) => sum + Number(parseDecimal(optionPrice(option)) ?? 0), 0)
  const anyConverted = base.converted || chosen.some((option) => option.price?.converted)
  // A ticked option must not go into the order for free just because nobody priced it.
  const withoutPrice = chosen.filter((option) => parseDecimal(optionPrice(option)) === null)

  // What the line would take from stock and whether the warehouse has it, as the user decides.
  const checkQuantity = parseDecimal(quantity) ?? "1"
  const chosenIds = chosen.map((option) => option.id)
  const hasParts =
    pending?.kind === "component" ||
    (pending?.kind === "catalog" &&
      (pending.item.components.length > 0 || chosen.some((option) => (option.components ?? []).length > 0)))
  const stockCheck = useQuery({
    queryKey: ["sales-stock-check", orderId, pending?.kind === "catalog" ? pending.item.id : pending?.component.id, chosenIds, checkQuantity],
    enabled: Boolean(pending) && hasParts,
    staleTime: 15_000,
    placeholderData: (previous) => previous,
    queryFn: () =>
      apiFetch<StockCheck>(`${SALES_API}/orders/${orderId}/stock/check/`, {
        method: "POST",
        body: JSON.stringify(
          pending?.kind === "catalog"
            ? { catalog_item_id: pending.item.id, option_ids: chosenIds, quantity: checkQuantity }
            : { component_id: pending?.kind === "component" ? pending.component.id : null, quantity: checkQuantity },
        ),
      }),
  })

  useEffect(() => {
    setSelected(new Set())
    setTypedOptionPrices({})
    setPriceTouched(false)
    setQuantity("1")
    setRemember(true)
  }, [pending])

  useEffect(() => {
    if (!priceTouched) setPrice(String(Math.round(computed * 100) / 100))
  }, [computed, priceTouched])

  if (!pending) return null

  const name = pending.kind === "catalog" ? pending.item.name : pending.component.name
  const parsedPrice = parseDecimal(price)
  const parsedQuantity = parseDecimal(quantity)
  // The rates behind a conversion, e.g. "1 EUR = 25 CZK"; the base currency itself has none to show.
  const rates = [...new Set([base.sourceCode, currency])]
    .filter((code) => code !== baseCode)
    .map((code) => {
      const rate = currencies.find((item) => item.code === code)?.rate_to_base
      return rate ? `1 ${code} = ${Number(rate)} ${baseCode}` : ""
    })
    .filter(Boolean)
    .join(", ")
  // What "remember" would store: the plain item's price (not one that includes options) and
  // the price of every ticked option that has none entered for this currency.
  const rememberItem = pending.kind === "catalog" && base.converted && chosen.length === 0
  const rememberOptions = chosen.filter((option) => option.prices[currency] === undefined)
  const canRemember = rememberItem || rememberOptions.length > 0

  const toggle = (optionId: number) =>
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(optionId)) next.delete(optionId)
      else next.add(optionId)
      return next
    })

  const setOptionPrice = (option: CatalogItemOption, typed: string) => {
    setTypedOptionPrices((previous) => ({ ...previous, [option.id]: typed }))
    // Pricing an option means wanting it.
    if (typed.trim()) setSelected((previous) => new Set(previous).add(option.id))
  }

  const ready = parsedPrice !== null && parsedQuantity !== null && withoutPrice.length === 0

  const confirm = () => {
    if (parsedPrice === null || parsedQuantity === null || withoutPrice.length > 0) return
    const rememberPrices: AddItemChoice["rememberPrices"] = []
    if (pending.kind === "catalog" && remember) {
      const itemPath = `catalog-items/${pending.item.id}/`
      if (rememberItem) rememberPrices.push({ path: itemPath, price: parsedPrice })
      for (const option of rememberOptions) {
        const optionPriceValue = parseDecimal(optionPrice(option))
        if (optionPriceValue !== null) rememberPrices.push({ path: `${itemPath}options/${option.id}/`, price: optionPriceValue })
      }
    }
    const source =
      pending.kind === "catalog"
        ? {
            catalog_item_id: pending.item.id,
            option_ids: chosen.map((option) => option.id),
            // What each option adds, as confirmed here: the line's description lists it.
            option_prices: Object.fromEntries(chosen.map((option) => [option.id, parseDecimal(optionPrice(option)) ?? "0"])),
          }
        : { component_id: pending.component.id }
    onAdd({ body: { ...source, unit_price: parsedPrice, quantity: parsedQuantity }, rememberPrices })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">Add {name}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {options.length > 0
              ? "Tick what this order includes and check the price."
              : `Check the price in ${currency} before it goes into the order.`}
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            confirm()
          }}
        >
          {options.length > 0 && (
            <fieldset className="space-y-1.5">
              <legend className="mb-1 text-sm font-medium text-foreground">Options</legend>
              {options.map((option) => {
                const unpriced = isUnpriced(option, currency)
                const untouched = typedOptionPrices[option.id] === undefined
                return (
                  <div
                    key={option.id}
                    className="flex items-center gap-2 rounded-md border border-border/70 py-1.5 pl-3 pr-2 text-sm hover:bg-muted/40"
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-0.5">
                      <input type="checkbox" checked={selected.has(option.id)} onChange={() => toggle(option.id)} />
                      <span className="truncate">{option.name}</span>
                    </label>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      +{option.price?.converted && untouched ? " ≈" : ""}
                    </span>
                    <Input
                      aria-label={`Price of ${option.name} in ${currency}`}
                      value={optionPrice(option)}
                      inputMode="decimal"
                      placeholder={unpriced ? "No price" : ""}
                      className={`h-8 w-28 text-right tabular-nums ${
                        unpriced && untouched ? "border-amber-400 placeholder:text-amber-700" : ""
                      }`}
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) => setOptionPrice(option, event.target.value)}
                    />
                    <span className="w-8 shrink-0 text-xs text-muted-foreground">{currency}</span>
                  </div>
                )
              })}
            </fieldset>
          )}

          {hasParts && <StockCheckBox check={stockCheck.data} loading={stockCheck.isLoading} />}

          {withoutPrice.length > 0 && (
            <div className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                {withoutPrice.map((option) => option.name).join(", ")} {withoutPrice.length > 1 ? "have" : "has"} no
                price in the price list. Enter what {withoutPrice.length > 1 ? "they add" : "it adds"} to the unit
                price, or 0 if {withoutPrice.length > 1 ? "they are" : "it is"} free.
              </div>
            </div>
          )}

          {anyConverted && (
            <div className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                {pending.kind === "catalog"
                  ? `This item has no price in ${currency}.`
                  : `Warehouse prices are in ${baseCode}; this order is in ${currency}.`}{" "}
                {base.converted && base.source !== null
                  ? `${formatMoney(base.source, base.sourceCode)} was converted`
                  : "The price was converted"}
                {rates ? ` by the rate from Settings (${rates})` : " by the exchange rate"}. Set the price you want
                to charge.
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Field label={`Unit price in ${currency}`}>
              <Input
                value={price}
                inputMode="decimal"
                autoFocus
                className="text-right"
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => {
                  setPriceTouched(true)
                  setPrice(event.target.value)
                }}
              />
            </Field>
            <Field label="Quantity">
              <Input
                value={quantity}
                inputMode="decimal"
                className="text-right"
                onChange={(event) => setQuantity(event.target.value)}
              />
            </Field>
          </div>

          {canRemember && (
            <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
              <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
              {rememberItem
                ? `Remember this as the ${currency} price in the price list`
                : `Remember the ${currency} price of ${rememberOptions.map((option) => option.name).join(", ")} in the price list`}
            </label>
          )}

          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !ready}>
              Add to order
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const fmt = (value: number) => String(Math.round(value * 1000) / 1000)

/** What the new line takes from stock, with what the warehouse has free for it. */
function StockCheckBox({ check, loading }: { check: StockCheck | undefined; loading: boolean }) {
  if (!check) {
    return (
      <div className="rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
        {loading ? "Checking stock…" : "Stock could not be checked."}
      </div>
    )
  }
  return (
    <div
      className={cn(
        "rounded-md border px-3 py-2 text-sm",
        check.enough ? "border-border/70 bg-muted/30" : "border-amber-300 bg-amber-50",
      )}
    >
      <div className="mb-1 flex justify-between gap-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        <span>Takes from stock</span>
        <span className="normal-case">{check.warehouse_name ? `free in ${check.warehouse_name}` : "free"}</span>
      </div>
      {check.lines.map((line) => (
        <div key={line.component_id} className="flex items-center justify-between gap-3">
          <span className="min-w-0 truncate">
            <span className="tabular-nums text-muted-foreground">{fmt(line.needed)} ×</span> {line.component_name}
          </span>
          <span
            className={cn(
              "shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium tabular-nums",
              line.enough ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800",
            )}
            title={`${fmt(line.on_hand)} on hand${line.incoming > 0 ? `, ${fmt(line.incoming)} on its way` : ""}`}
          >
            {line.enough ? `${fmt(line.free)} free` : `only ${fmt(Math.max(line.free, 0))} free`}
            {!line.enough && line.incoming > 0 ? ` · ${fmt(line.incoming)} coming` : ""}
          </span>
        </div>
      ))}
      {!check.enough && (
        <div className="mt-1.5 text-xs text-amber-900">
          You can still add it; the missing parts can be requested for purchase under Costs.
        </div>
      )}
    </div>
  )
}
