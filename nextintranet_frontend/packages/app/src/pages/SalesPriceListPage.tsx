import { Fragment, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { ListPlus, Package, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { CommitInput } from "@/components/sales/CommitField"
import { WarehousePicker } from "@/components/sales/OrderItemPicker"
import {
  SALES_API,
  apiErrorMessage,
  parseDecimal,
  trimDecimal,
  type CatalogItem,
  type CatalogItemComponent,
  type CatalogItemOption,
} from "@/components/sales/shared"
import { CurrencySelect, convertAmount, useCurrencies, type Currency } from "@/components/sales/useCurrencies"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { hasAreaLevel, useMe } from "@/hooks/useMe"

const headClass = "px-2 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"

/**
 * What an order in `code` would get for an item without a price in that currency: the
 * base-currency price (or any other) converted by the rate. Shown as the field's placeholder.
 */
function convertedPrice(prices: Record<string, string>, code: string, baseCode: string, currencies: Currency[]): string {
  const sources = [baseCode, ...Object.keys(prices).filter((source) => source !== baseCode)]
  for (const source of sources) {
    if (prices[source] === undefined) continue
    const converted = convertAmount(Number(prices[source]), source, code, currencies)
    if (converted !== null) return `≈ ${converted}`
  }
  return "–"
}

export function SalesPriceListPage() {
  const queryClient = useQueryClient()
  const { data: me } = useMe()
  const canEdit = hasAreaLevel(me, "sales", "write")
  const { currencies, baseCode } = useCurrencies()
  const [search, setSearch] = useState("")
  const [draft, setDraft] = useState({ name: "", unit: "ks", price: "", currency: "" })
  const draftCurrency = draft.currency || baseCode
  // Items whose "add an option" row was opened by hand; items with options always show it.
  const [optionsOpen, setOptionsOpen] = useState<Set<string>>(new Set())
  // Items whose stock component row was opened by hand; items with components always show it.
  const [stockOpen, setStockOpen] = useState<Set<string>>(new Set())

  const { data: items, isLoading } = useQuery<CatalogItem[]>({
    queryKey: ["sales-catalog-items"],
    queryFn: () => apiFetch<CatalogItem[]>(`${SALES_API}/catalog-items/`),
  })

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["sales-catalog-items"] })

  const patch = (item: CatalogItem, body: Record<string, unknown>) =>
    apiFetch(`${SALES_API}/catalog-items/${item.id}/`, { method: "PATCH", body: JSON.stringify(body) })
      .then(refresh)
      .catch((error) => {
        toast.error(apiErrorMessage(error, "Failed to save the change."))
        throw error
      })

  /** A change of an item's options: add one, edit one, remove one. */
  const optionRequest = (item: CatalogItem, path: string, method: "POST" | "PATCH" | "DELETE", body?: unknown) =>
    apiFetch(`${SALES_API}/catalog-items/${item.id}/options/${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
      .then(refresh)
      .catch((error) => {
        toast.error(apiErrorMessage(error, "Failed to save the option."))
        throw error
      })

  /** A change of the warehouse components an item (or one of its options) is made of. */
  const componentRequest = (item: CatalogItem, path: string, method: "POST" | "PATCH" | "DELETE", body?: unknown) =>
    apiFetch(`${SALES_API}/catalog-items/${item.id}/components/${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
      .then(refresh)
      .catch((error) => {
        toast.error(apiErrorMessage(error, "Failed to save the stock component."))
        throw error
      })

  const create = useMutation({
    mutationFn: () =>
      apiFetch<CatalogItem>(`${SALES_API}/catalog-items/`, {
        method: "POST",
        body: JSON.stringify({
          name: draft.name.trim(),
          unit: draft.unit.trim(),
          prices: { [draftCurrency]: parseDecimal(draft.price) ?? "0" },
        }),
      }),
    onSuccess: () => {
      setDraft((previous) => ({ ...previous, name: "", price: "" }))
      refresh()
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to add the item.")),
  })

  const remove = useMutation({
    mutationFn: (item: CatalogItem) => apiFetch(`${SALES_API}/catalog-items/${item.id}/`, { method: "DELETE" }),
    onSuccess: () => {
      refresh()
      toast.success("Item deleted.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to delete the item.")),
  })

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (!needle) return items ?? []
    return (items ?? []).filter((item) => `${item.name} ${item.description}`.toLowerCase().includes(needle))
  }, [items, search])

  const columnCount = 5 + currencies.length

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 lg:px-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">Price list</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Predefined items you sell: services, fees, standard products and kits. An item
          can have its own price in every currency from{" "}
          <Link to="/settings#currencies" className="text-primary hover:underline">
            Settings → Currencies
          </Link>
          ; where it has none, an order gets the price converted by the exchange rate (shown as ≈). An item can also
          have options, extras with their own price that are ticked when it goes into an order, and stock
          components: the warehouse parts it is made of (a kit of a camera and a flash disk), which an order lists
          in its costs, reserves and issues from stock. Every field saves when you leave it.
        </p>
      </div>

      <Input
        className="mt-4 max-w-sm"
        placeholder="Search the price list…"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />

      <div className="mt-3 overflow-x-auto rounded-lg border border-border/70 bg-card">
        <table className="w-full min-w-[52rem] border-collapse text-sm">
          <thead className="bg-muted/40">
            <tr className="border-b border-border/60">
              <th className={`${headClass} pl-4`}>Item</th>
              <th className={`${headClass} w-20`}>Unit</th>
              {currencies.map((currency) => (
                <th key={currency.code} className={`${headClass} w-28 text-right`}>
                  Price {currency.code}
                </th>
              ))}
              <th className={`${headClass} w-20 text-right`} title="Empty uses the seller's default rate">
                VAT %
              </th>
              <th className={`${headClass} w-28 text-right`} title="What one unit costs you; never printed">
                Unit cost {baseCode}
              </th>
              <th className="w-12" />
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={columnCount} className="px-4 py-6">
                  <Skeleton className="h-5 w-1/2" />
                </td>
              </tr>
            ) : visible.length ? (
              visible.map((item) => (
                <Fragment key={item.id}>
                <tr className="border-b border-border/40 align-top">
                  <td className="py-1.5 pl-2.5 pr-2">
                    <CommitInput
                      aria-label="Item name"
                      value={item.name}
                      disabled={!canEdit}
                      className="font-medium"
                      onCommit={(name) => (name ? patch(item, { name }) : Promise.reject())}
                    />
                    {(canEdit || item.description) && (
                      <CommitInput
                        aria-label="Item description"
                        multiline
                        value={item.description}
                        disabled={!canEdit}
                        placeholder="Description (optional)"
                        className="py-0.5 text-xs text-muted-foreground"
                        onCommit={(description) => patch(item, { description })}
                      />
                    )}
                    <div className="flex flex-wrap gap-x-3">
                      {canEdit && item.options.length === 0 && !optionsOpen.has(item.id) && (
                        <button
                          type="button"
                          className="ml-1.5 mt-0.5 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary"
                          onClick={() => setOptionsOpen((previous) => new Set(previous).add(item.id))}
                        >
                          <ListPlus className="h-3.5 w-3.5" />
                          Add options
                        </button>
                      )}
                      {canEdit && !hasStock(item) && !stockOpen.has(item.id) && (
                        <button
                          type="button"
                          className="ml-1.5 mt-0.5 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary"
                          onClick={() => setStockOpen((previous) => new Set(previous).add(item.id))}
                        >
                          <Package className="h-3.5 w-3.5" />
                          Add stock components
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="px-1 py-1.5">
                    <CommitInput
                      aria-label="Unit"
                      value={item.unit}
                      disabled={!canEdit}
                      onCommit={(unit) => patch(item, { unit })}
                    />
                  </td>
                  {currencies.map((currency) => (
                    <td key={currency.code} className="px-1 py-1.5">
                      <CommitInput
                        aria-label={`Price in ${currency.code}`}
                        numeric
                        allowEmpty
                        value={trimDecimal(item.prices[currency.code])}
                        disabled={!canEdit}
                        placeholder={convertedPrice(item.prices, currency.code, baseCode, currencies)}
                        onCommit={(price) => patch(item, { prices: { [currency.code]: price === "" ? null : price } })}
                      />
                    </td>
                  ))}
                  <td className="px-1 py-1.5">
                    <CommitInput
                      aria-label="VAT rate"
                      numeric
                      allowEmpty
                      value={trimDecimal(item.vat_rate)}
                      disabled={!canEdit}
                      placeholder="default"
                      onCommit={(vat_rate) => patch(item, { vat_rate: vat_rate === "" ? null : vat_rate })}
                    />
                  </td>
                  <td className="px-1 py-1.5">
                    <CommitInput
                      aria-label="Unit cost"
                      numeric
                      allowEmpty
                      value={trimDecimal(item.unit_cost)}
                      disabled={!canEdit}
                      placeholder="–"
                      className="text-muted-foreground"
                      onCommit={(unit_cost) => patch(item, { unit_cost: unit_cost === "" ? null : unit_cost })}
                    />
                  </td>
                  <td className="py-1.5 pr-2 text-right">
                    {canEdit && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8"
                        aria-label={`Delete ${item.name}`}
                        onClick={() => {
                          if (window.confirm(`Delete ${item.name} from the price list? Orders keep their copy.`)) {
                            remove.mutate(item)
                          }
                        }}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </td>
                </tr>
                {item.options.map((option) => (
                  <OptionRow
                    key={option.id}
                    option={option}
                    canEdit={canEdit}
                    currencies={currencies}
                    baseCode={baseCode}
                    onPatch={(body) => optionRequest(item, `${option.id}/`, "PATCH", body)}
                    onDelete={() => void optionRequest(item, `${option.id}/`, "DELETE").catch(() => undefined)}
                  />
                ))}
                {canEdit && (item.options.length > 0 || optionsOpen.has(item.id)) && (
                  <NewOptionRow
                    itemName={item.name}
                    currencies={currencies}
                    onAdd={(body) => optionRequest(item, "", "POST", body)}
                  />
                )}
                {(hasStock(item) || stockOpen.has(item.id)) && (
                  <StockComponentsRow
                    item={item}
                    canEdit={canEdit}
                    columnCount={columnCount}
                    onRequest={(path, method, body) => componentRequest(item, path, method, body)}
                  />
                )}
                </Fragment>
              ))
            ) : (
              <tr>
                <td colSpan={columnCount} className="px-4 py-8 text-center text-sm text-muted-foreground">
                  {items?.length ? "Nothing matches the search." : "The price list is empty. Add the first item below."}
                </td>
              </tr>
            )}
          </tbody>
        </table>

        {canEdit && (
          <form
            className="grid gap-2 border-t border-border/60 px-4 py-3 sm:grid-cols-[1fr_6rem_9rem_6rem_auto]"
            onSubmit={(event) => {
              event.preventDefault()
              if (draft.name.trim()) create.mutate()
            }}
          >
            <Input
              aria-label="New item name"
              placeholder="New item, e.g. Firmware development"
              value={draft.name}
              onChange={(event) => setDraft((previous) => ({ ...previous, name: event.target.value }))}
            />
            <Input
              aria-label="New item unit"
              placeholder="Unit"
              value={draft.unit}
              onChange={(event) => setDraft((previous) => ({ ...previous, unit: event.target.value }))}
            />
            <Input
              aria-label="New item unit price"
              placeholder="Unit price"
              inputMode="decimal"
              className="text-right"
              value={draft.price}
              onChange={(event) => setDraft((previous) => ({ ...previous, price: event.target.value }))}
            />
            <CurrencySelect
              aria-label="New item price currency"
              value={draftCurrency}
              onChange={(currency) => setDraft((previous) => ({ ...previous, currency }))}
            />
            <Button type="submit" variant="outline" size="sm" disabled={!draft.name.trim() || create.isPending}>
              <Plus />
              Add
            </Button>
          </form>
        )}
      </div>
    </div>
  )
}

/** One optional extra of an item: its name and its extra price per currency. */
function OptionRow({
  option,
  canEdit,
  currencies,
  baseCode,
  onPatch,
  onDelete,
}: {
  option: CatalogItemOption
  canEdit: boolean
  currencies: Currency[]
  baseCode: string
  onPatch: (body: Record<string, unknown>) => Promise<unknown>
  onDelete: () => void
}) {
  // Options made before a price became mandatory may still have none.
  const unpriced = Object.keys(option.prices).length === 0
  return (
    <tr className="border-b border-border/40 bg-muted/20">
      <td className="py-1 pl-8 pr-2">
        <div className="flex items-center gap-1">
          <span className="text-xs text-muted-foreground">+</span>
          <CommitInput
            aria-label="Option name"
            value={option.name}
            disabled={!canEdit}
            className="text-xs"
            onCommit={(name) => (name ? onPatch({ name }) : Promise.reject())}
          />
          {unpriced && (
            <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium uppercase text-amber-800">
              No price
            </span>
          )}
        </div>
      </td>
      <td />
      {currencies.map((currency) => (
        <td key={currency.code} className="px-1 py-1">
          <CommitInput
            aria-label={`Option price in ${currency.code}`}
            numeric
            allowEmpty
            value={trimDecimal(option.prices[currency.code])}
            disabled={!canEdit}
            placeholder={unpriced ? "Price" : convertedPrice(option.prices, currency.code, baseCode, currencies)}
            className={unpriced ? "border-amber-400 text-xs hover:border-amber-500" : "text-xs"}
            onCommit={(price) => onPatch({ prices: { [currency.code]: price === "" ? null : price } })}
          />
        </td>
      ))}
      <td />
      <td />
      <td className="py-1 pr-2 text-right">
        {canEdit && (
          <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Delete option ${option.name}`} onClick={onDelete}>
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        )}
      </td>
    </tr>
  )
}

/** The row under an item's options that adds another one: its name and its price, in line with the columns. */
function NewOptionRow({
  itemName,
  currencies,
  onAdd,
}: {
  itemName: string
  currencies: Currency[]
  onAdd: (body: Record<string, unknown>) => Promise<unknown>
}) {
  const [name, setName] = useState("")
  const [prices, setPrices] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const inputClass =
    "w-full rounded border border-dashed border-border bg-transparent px-1.5 py-1 text-xs focus:border-input focus:outline-none"

  const add = () => {
    if (busy || !name.trim()) return
    const entered: Record<string, string> = {}
    for (const [code, typed] of Object.entries(prices)) {
      if (!typed.trim()) continue
      const parsed = parseDecimal(typed)
      if (parsed === null) {
        toast.error(`The ${code} price is not a number.`)
        return
      }
      entered[code] = parsed
    }
    if (Object.keys(entered).length === 0) {
      toast.error("Enter the price of the option in at least one currency (0 if it is free).")
      return
    }
    setBusy(true)
    onAdd({ name: name.trim(), prices: entered })
      .then(() => {
        setName("")
        setPrices({})
      })
      .catch(() => undefined)
      .finally(() => setBusy(false))
  }

  const onEnter = (event: { key: string; preventDefault: () => void }) => {
    if (event.key !== "Enter") return
    event.preventDefault()
    add()
  }

  return (
    <tr className="border-b border-border/40 bg-muted/20">
      <td className="py-1.5 pl-8 pr-2">
        <input
          aria-label={`New option of ${itemName}`}
          placeholder="Add an option, e.g. Second sensor"
          className={inputClass}
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={onEnter}
        />
      </td>
      <td />
      {currencies.map((currency) => (
        <td key={currency.code} className="px-1 py-1.5">
          <input
            aria-label={`New option price in ${currency.code}`}
            placeholder="Price"
            inputMode="decimal"
            className={`${inputClass} text-right tabular-nums`}
            value={prices[currency.code] ?? ""}
            onChange={(event) => setPrices((previous) => ({ ...previous, [currency.code]: event.target.value }))}
            onKeyDown={onEnter}
          />
        </td>
      ))}
      <td colSpan={3} className="py-1.5 pl-1 pr-2 text-right">
        <Button type="button" size="sm" variant="outline" className="h-7 text-xs" disabled={!name.trim() || busy} onClick={add}>
          <Plus />
          Add option
        </Button>
      </td>
    </tr>
  )
}

function hasStock(item: CatalogItem): boolean {
  return item.components.length > 0 || item.options.some((option) => (option.components ?? []).length > 0)
}

/**
 * The warehouse components an item is made of, per unit of the item: what an order that
 * sells it lists as its stock material. A component can belong to an option, and then it
 * comes only when the option is ticked.
 */
function StockComponentsRow({
  item,
  canEdit,
  columnCount,
  onRequest,
}: {
  item: CatalogItem
  canEdit: boolean
  columnCount: number
  onRequest: (path: string, method: "POST" | "PATCH" | "DELETE", body?: unknown) => Promise<unknown>
}) {
  const [optionId, setOptionId] = useState("")
  const [quantity, setQuantity] = useState("1")
  const links: Array<{ link: CatalogItemComponent; option: CatalogItemOption | null }> = [
    ...item.components.map((link) => ({ link, option: null })),
    ...item.options.flatMap((option) => (option.components ?? []).map((link) => ({ link, option }))),
  ]

  return (
    <tr className="border-b border-border/40 bg-sky-50/40 dark:bg-sky-950/10">
      <td colSpan={columnCount} className="py-2 pl-8 pr-2">
        <div className="mb-1 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
          <Package className="h-3.5 w-3.5" />
          From stock, per unit
        </div>
        <div className="flex flex-wrap gap-2">
          {links.map(({ link, option }) => (
            <span
              key={link.id}
              className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background py-0.5 pl-2 pr-0.5 text-xs"
            >
              <Link to={`/store/component/${link.component_id}`} className="font-medium hover:text-primary hover:underline">
                {link.component_name}
              </Link>
              {option && <span className="text-muted-foreground">with {option.name}</span>}
              <span className="w-14">
                <CommitInput
                  aria-label={`Quantity of ${link.component_name}`}
                  numeric
                  value={trimDecimal(link.quantity)}
                  disabled={!canEdit}
                  className="py-0 text-xs"
                  onCommit={(value) => onRequest(`${link.id}/`, "PATCH", { quantity: value })}
                />
              </span>
              <span className="text-muted-foreground">×</span>
              {canEdit && (
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-6 w-6"
                  aria-label={`Remove ${link.component_name}`}
                  onClick={() => void onRequest(`${link.id}/`, "DELETE").catch(() => undefined)}
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              )}
            </span>
          ))}
          {links.length === 0 && (
            <span className="text-xs text-muted-foreground">
              Pick the warehouse components this item is made of. An order that sells it lists them in its costs.
            </span>
          )}
        </div>
        {canEdit && (
          <div className="mt-2 grid max-w-3xl gap-2 sm:grid-cols-[1fr_10rem_5rem]">
            <WarehousePicker
              onPick={(component) =>
                void onRequest("", "POST", {
                  component_id: component.id,
                  quantity: parseDecimal(quantity) ?? "1",
                  option_id: optionId ? Number(optionId) : null,
                })
                  .then(() => setQuantity("1"))
                  .catch(() => undefined)
              }
            />
            <select
              aria-label="Comes with"
              value={optionId}
              onChange={(event) => setOptionId(event.target.value)}
              className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            >
              <option value="">Always</option>
              {item.options.map((option) => (
                <option key={option.id} value={option.id}>
                  With {option.name}
                </option>
              ))}
            </select>
            <Input
              aria-label="Quantity per unit"
              inputMode="decimal"
              className="text-right"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
            />
          </div>
        )}
      </td>
    </tr>
  )
}
