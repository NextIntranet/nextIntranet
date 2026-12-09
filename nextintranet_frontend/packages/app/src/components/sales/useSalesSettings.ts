import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"

import { SALES_API } from "./shared"

export interface SalesSettings {
  /** The whole sales module is switched on for this installation. */
  enabled: boolean
  /** The current user may change these settings. */
  can_manage: boolean
}

export const salesSettingsKey = ["sales-settings"]

/** Module-wide sales settings; readable by every signed-in user because the menu depends on them. */
export function useSalesSettings() {
  return useQuery<SalesSettings>({
    queryKey: salesSettingsKey,
    queryFn: () => apiFetch<SalesSettings>(`${SALES_API}/settings/`),
    staleTime: 60_000,
  })
}
