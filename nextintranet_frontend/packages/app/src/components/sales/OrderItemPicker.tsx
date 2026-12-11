import { useCallback, useRef, useState } from "react"
import { apiFetch } from "@nextintranet/core"
import { AsyncSelect } from "@/components/ui/react-select"
import type { SingleValue, StylesConfig } from "react-select"

import { SALES_API, formatMoney, type CatalogItem } from "./shared"

export interface WarehouseComponent {
  id: string
  name: string
}

type Option<T> = { value: string; label: string; hint: string; data: T }

function pickerStyles<T>(): StylesConfig<Option<T>, false> {
  return {
    control: (base) => ({
      ...base,
      minHeight: 34,
      backgroundColor: "var(--background)",
      borderColor: "var(--border)",
      "&:hover": { borderColor: "var(--border)" },
    }),
    menuPortal: (base) => ({ ...base, zIndex: 10000 }),
    menu: (base) => ({
      ...base,
      backgroundColor: "var(--background)",
      border: "1px solid var(--border)",
      boxShadow: "0 4px 12px rgb(0 0 0 / 0.15)",
    }),
    menuList: (base) => ({ ...base, padding: 0, maxHeight: 320 }),
    option: (base, state) => ({
      ...base,
      backgroundColor: state.isFocused ? "var(--muted)" : "var(--background)",
      color: "var(--foreground)",
    }),
    input: (base) => ({ ...base, color: "var(--foreground)" }),
    placeholder: (base) => ({ ...base, color: "var(--muted-foreground)" }),
  }
}

/**
 * A search box that hands over what is picked and then clears itself. The unfiltered list
 * is re-read on every open, because the source may have changed meanwhile.
 */
function SearchPicker<T>({
  load,
  onPick,
  placeholder,
  emptyText,
  disabled,
  autoFocus,
}: {
  load: (search: string) => Promise<Option<T>[]>
  onPick: (data: T) => void
  placeholder: string
  emptyText: string
  disabled?: boolean
  /** Take the cursor and show the list straight away, for a picker that was just revealed. */
  autoFocus?: boolean
}) {
  const requestRef = useRef(0)
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [defaults, setDefaults] = useState<Option<T>[]>([])

  const loadOptions = useCallback(
    (input: string): Promise<Option<T>[]> =>
      new Promise((resolve) => {
        if (timeoutRef.current) clearTimeout(timeoutRef.current)
        const request = ++requestRef.current
        timeoutRef.current = setTimeout(() => {
          load(input.trim())
            .catch(() => [])
            .then((options) => {
              if (request === requestRef.current) resolve(options)
            })
        }, 250)
      }),
    [load],
  )

  return (
    <AsyncSelect<Option<T>>
      loadOptions={loadOptions}
      defaultOptions={defaults}
      onMenuOpen={() =>
        void load("")
          .catch(() => [])
          .then(setDefaults)
      }
      cacheOptions={false}
      value={null}
      onChange={(option: SingleValue<Option<T>>) => option && onPick(option.data)}
      formatOptionLabel={(option) => (
        <div className="flex items-baseline justify-between gap-3">
          <span className="truncate">{option.label}</span>
          {option.hint && <span className="shrink-0 text-xs text-muted-foreground">{option.hint}</span>}
        </div>
      )}
      placeholder={placeholder}
      noOptionsMessage={() => emptyText}
      isDisabled={disabled}
      autoFocus={autoFocus}
      openMenuOnFocus={autoFocus}
      styles={pickerStyles<T>()}
      menuPortalTarget={typeof document !== "undefined" ? document.body : undefined}
      menuPosition="fixed"
    />
  )
}

/** Picks a predefined item from the sales price list, priced for the order's currency. */
export function PriceListPicker({
  currency,
  disabled,
  autoFocus,
  onPick,
}: {
  currency: string
  disabled?: boolean
  autoFocus?: boolean
  onPick: (item: CatalogItem) => void
}) {
  const load = useCallback(
    async (search: string): Promise<Option<CatalogItem>[]> => {
      const params = new URLSearchParams({ active: "1", currency })
      if (search) params.set("search", search)
      const items = await apiFetch<CatalogItem[]>(`${SALES_API}/catalog-items/?${params}`)
      return items.slice(0, 40).map((item) => ({
        value: item.id,
        label: item.name,
        // "≈" marks a price converted by the exchange rate, not entered for this currency.
        hint: [
          `${item.price?.converted ? "≈ " : ""}${formatMoney(item.price?.unit_price, currency)}${
            item.unit ? ` / ${item.unit}` : ""
          }`,
          item.options.length ? `${item.options.length} options` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        data: item,
      }))
    },
    [currency],
  )

  return (
    <SearchPicker
      load={load}
      onPick={onPick}
      disabled={disabled}
      autoFocus={autoFocus}
      placeholder="Search the price list…"
      emptyText="Nothing in the price list matches."
    />
  )
}

/** Picks a component from the warehouse. */
export function WarehousePicker({
  disabled,
  autoFocus,
  onPick,
}: {
  disabled?: boolean
  autoFocus?: boolean
  onPick: (component: WarehouseComponent) => void
}) {
  const load = useCallback(async (search: string): Promise<Option<WarehouseComponent>[]> => {
    const params = new URLSearchParams({ page_size: search ? "25" : "15" })
    if (search) params.set("search", search)
    const data = await apiFetch<WarehouseComponent[] | { results: WarehouseComponent[] }>(
      `/api/v1/store/components/?${params}`,
    )
    const list = Array.isArray(data) ? data : (data?.results ?? [])
    return list.map((component) => ({ value: component.id, label: component.name, hint: "", data: component }))
  }, [])

  return (
    <SearchPicker
      load={load}
      onPick={onPick}
      disabled={disabled}
      autoFocus={autoFocus}
      placeholder="Search the warehouse…"
      emptyText="No component found."
    />
  )
}
