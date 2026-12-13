import { useMutation, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { toast } from "sonner"

import { apiErrorMessage } from "@/components/assembly/types"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"

import {
  PRODUCTION_SETTINGS_API,
  productionSettingsKey,
  useProductionSettings,
  type ProductionSettings,
} from "./useProductionSettings"

/** The "Production" section of the Settings page. */
export function ProductionSettingsPanel() {
  const queryClient = useQueryClient()
  const { data: settings } = useProductionSettings()

  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      apiFetch<ProductionSettings>(PRODUCTION_SETTINGS_API, {
        method: "PATCH",
        body: JSON.stringify({ assembly_guides_enabled: enabled }),
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(productionSettingsKey, saved)
      toast.success(saved.assembly_guides_enabled ? "Assembly guides turned on." : "Assembly guides turned off.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to change the production settings.")),
  })

  return (
    <div className="space-y-3">
      <div className="flex flex-row items-center justify-between gap-4">
        <div className="space-y-0.5">
          <Label htmlFor="assembly-guides-enabled">Assembly guides</Label>
          <p className="text-xs text-muted-foreground">
            Step-by-step build instructions in Markdown with tracked builds, for products other than PCB assembly.
            When off, the Assembly guides page, its data and its MCP tools are unavailable to everyone; nothing is
            deleted. PCB assembly is not affected.
          </p>
        </div>
        <Switch
          id="assembly-guides-enabled"
          checked={settings?.assembly_guides_enabled ?? false}
          disabled={!settings?.can_manage || toggle.isPending}
          onCheckedChange={(enabled) => toggle.mutate(enabled)}
        />
      </div>
      {settings && !settings.can_manage && (
        <p className="text-xs text-muted-foreground">Only a production administrator can change this.</p>
      )}
    </div>
  )
}
