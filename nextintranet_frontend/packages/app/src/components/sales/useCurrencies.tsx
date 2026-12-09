import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"

import { cn } from "@/lib/utils"

import { fieldClass, formatMoney } from "./shared"

/** A currency from the installation-wide list in Settings → Currencies (shared with purchases). */
export interface Currency {
  id: number
  code: string
  name: string
  /** Value of one unit in the base currency. */
  rate_to_base: string
  is_base: boolean
}

export function useCurrencies() {
  const query = useQuery<Currency[]>({
    queryKey: ["currencies"],
    queryFn: () => apiFetch<Currency[]>("/api/v1/store/currency/"),
    staleTime: 60_000,
  })
  const currencies = query.data ?? []
  return {
    ...query,
    currencies,
    baseCode: currencies.find((currency) => currency.is_base)?.code ?? "CZK",
  }
}

/** `amount` of `source` in `target` by the listed rates; null when a rate is missing. */
export function convertAmount(amount: number, source: string, target: string, currencies: Currency[]): number | null {
  if (source === target) return amount
  const rate = (code: string) => Number(currencies.find((currency) => currency.code === code)?.rate_to_base)
  const from = rate(source)
  const to = rate(target)
  if (!from || !to) return null
  return Math.round(((amount * from) / to) * 100) / 100
}

/** Picks one of the currencies defined in Settings; a value outside the list stays selectable. */
export function CurrencySelect({
  value,
  onChange,
  disabled,
  className,
  "aria-label": ariaLabel,
}: {
  value: string
  onChange: (code: string) => void
  disabled?: boolean
  className?: string
  "aria-label"?: string
}) {
  const { currencies } = useCurrencies()
  const codes = currencies.map((currency) => currency.code)
  return (
    <select
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={(event) => onChange(event.target.value)}
      className={cn(fieldClass, "h-9", className)}
    >
      {value && !codes.includes(value) && <option value={value}>{value}</option>}
      {currencies.map((currency) => (
        <option key={currency.code} value={currency.code}>
          {currency.code}
        </option>
      ))}
    </select>
  )
}

type Amounts = Array<{ currency: string; amount: string | number }>

/**
 * Amounts in any currencies as one rough figure in the base currency, by the current
 * rates from Settings. Null when nothing needs converting (it is all in the base
 * currency, or the foreign amounts are zero) and when a rate is missing.
 */
export function approxInBase(rows: Amounts, currencies: Currency[], baseCode: string): number | null {
  if (!rows.some((row) => row.currency !== baseCode && Number(row.amount) !== 0)) return null
  let total = 0
  for (const row of rows) {
    const converted = convertAmount(Number(row.amount), row.currency, baseCode, currencies)
    if (converted === null) return null
    total += converted
  }
  return Math.round(total * 100) / 100
}

export const APPROX_HINT = "Converted by the current rates in Settings → Currencies; for orientation only."

/**
 * The second, rough value beside amounts in another currency: what they come to in the
 * base currency today. Renders nothing when there is nothing to convert.
 */
export function ApproxInBase({ rows, className }: { rows: Amounts; className?: string }) {
  const { currencies, baseCode } = useCurrencies()
  const value = approxInBase(rows, currencies, baseCode)
  if (value === null) return null
  return (
    <span className={cn("tabular-nums text-muted-foreground", className)} title={APPROX_HINT}>
      ≈ {formatMoney(value, baseCode)}
    </span>
  )
}
