import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import type { SingleValue, StylesConfig } from "react-select"
import Select from "@/components/ui/react-select"

import { SALES_API, type Customer } from "./shared"

type Option = { value: string; label: string; hint: string }

const styles: StylesConfig<Option, false> = {
  control: (base) => ({
    ...base,
    minHeight: 36,
    backgroundColor: "var(--background)",
    borderColor: "var(--border)",
    "&:hover": { borderColor: "var(--border)" },
  }),
  menu: (base) => ({
    ...base,
    backgroundColor: "var(--background)",
    border: "1px solid var(--border)",
    boxShadow: "0 4px 12px rgb(0 0 0 / 0.15)",
    zIndex: 50,
  }),
  menuList: (base) => ({ ...base, padding: 0, maxHeight: 240 }),
  option: (base, state) => ({
    ...base,
    backgroundColor: state.isFocused ? "var(--muted)" : "var(--background)",
    color: "var(--foreground)",
  }),
  singleValue: (base) => ({ ...base, color: "var(--foreground)" }),
  input: (base) => ({ ...base, color: "var(--foreground)" }),
}

/** Searchable picker over the customer address book. */
export function CustomerSelect({
  value,
  onChange,
  autoFocus,
}: {
  value: string
  onChange: (customerId: string) => void
  autoFocus?: boolean
}) {
  const { data: customers, isLoading } = useQuery<Customer[]>({
    queryKey: ["sales-customers"],
    queryFn: () => apiFetch<Customer[]>(`${SALES_API}/customers/`),
  })

  const options = useMemo<Option[]>(
    () =>
      (customers ?? [])
        .filter((customer) => customer.is_active || customer.id === value)
        .map((customer) => ({
          value: customer.id,
          label: customer.name,
          hint: [customer.company_id, customer.city].filter(Boolean).join(" · "),
        })),
    [customers, value],
  )

  return (
    <Select<Option>
      options={options}
      value={options.find((option) => option.value === value) ?? null}
      onChange={(option: SingleValue<Option>) => onChange(option?.value ?? "")}
      isLoading={isLoading}
      autoFocus={autoFocus}
      placeholder="Search customers…"
      noOptionsMessage={() => "No customer found."}
      getOptionLabel={(option) => (option.hint ? `${option.label} (${option.hint})` : option.label)}
      classNamePrefix="rs"
      styles={styles}
    />
  )
}
