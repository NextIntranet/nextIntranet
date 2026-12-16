import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"

import { SALES_API, type Carrier, type PaymentMethod, type SalesUser } from "./shared"

export const paymentMethodsKey = ["sales-payment-methods"]

/** The forms of payment set up in Settings → Sales, in their order there. */
export function usePaymentMethods(enabled = true) {
  return useQuery<PaymentMethod[]>({
    queryKey: paymentMethodsKey,
    queryFn: () => apiFetch<PaymentMethod[]>(`${SALES_API}/payment-methods/`),
    enabled,
    staleTime: 60_000,
  })
}

/** The users who can be responsible for an order: those who can edit orders. */
export function useResponsibleUsers(enabled = true) {
  return useQuery<SalesUser[]>({
    queryKey: ["sales-responsible-users"],
    queryFn: () => apiFetch<SalesUser[]>(`${SALES_API}/orders/responsible-users/`),
    enabled,
    staleTime: 60_000,
  })
}

export const carriersKey = ["sales-carriers"]

/** The carriers set up in Settings → Sales, in their order there. */
export function useCarriers(enabled = true) {
  return useQuery<Carrier[]>({
    queryKey: carriersKey,
    queryFn: () => apiFetch<Carrier[]>(`${SALES_API}/carriers/`),
    enabled,
    staleTime: 60_000,
  })
}
