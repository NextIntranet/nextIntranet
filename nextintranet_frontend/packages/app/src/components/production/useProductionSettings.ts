import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"

export interface ProductionSettings {
  /** Markdown assembly guides and their builds are switched on for this installation. */
  assembly_guides_enabled: boolean
  /** The current user may change these settings. */
  can_manage: boolean
}

export const PRODUCTION_SETTINGS_API = "/api/v1/production/settings/"
export const productionSettingsKey = ["production-settings"]

/** Module-wide production settings; readable by every signed-in user because the menu depends on them. */
export function useProductionSettings() {
  return useQuery<ProductionSettings>({
    queryKey: productionSettingsKey,
    queryFn: () => apiFetch<ProductionSettings>(PRODUCTION_SETTINGS_API),
    staleTime: 60_000,
  })
}
