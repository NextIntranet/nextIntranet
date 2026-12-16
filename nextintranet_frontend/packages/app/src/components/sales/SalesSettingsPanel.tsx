import type { ReactNode } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { toast } from "sonner"

import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { SalesNumberSeriesPage } from "@/pages/SalesNumberSeriesPage"
import { SalesSellersPage } from "@/pages/SalesSellersPage"

import { CarriersEditor } from "./CarriersEditor"
import { PaymentMethodsEditor } from "./PaymentMethodsEditor"
import { SALES_API, apiErrorMessage } from "./shared"
import { salesSettingsKey, useSalesSettings, type SalesSettings } from "./useSalesSettings"

/** The "Sales" section of the Settings page: the module switch and its rarely changed setup. */
export function SalesSettingsPanel() {
  const queryClient = useQueryClient()
  const { data: settings } = useSalesSettings()

  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      apiFetch<SalesSettings>(`${SALES_API}/settings/`, { method: "PATCH", body: JSON.stringify({ enabled }) }),
    onSuccess: (saved) => {
      queryClient.setQueryData(salesSettingsKey, saved)
      toast.success(saved.enabled ? "Sales module turned on." : "Sales module turned off.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to change the sales settings.")),
  })

  return (
    <div className="space-y-6">
      <div className="flex flex-row items-center justify-between gap-4">
        <div className="space-y-0.5">
          <Label htmlFor="sales-enabled">Sales module</Label>
          <p className="text-xs text-muted-foreground">
            Orders, customers, the price list and the quotes and invoices issued from them. When off, the Sales menu,
            its data and its MCP tools are unavailable to everyone; nothing is deleted.
          </p>
        </div>
        <Switch
          id="sales-enabled"
          checked={settings?.enabled ?? false}
          disabled={!settings?.can_manage || toggle.isPending}
          onCheckedChange={(enabled) => toggle.mutate(enabled)}
        />
      </div>
      {settings && !settings.can_manage && (
        <p className="text-xs text-muted-foreground">Only a sales administrator can turn the module on or off.</p>
      )}

      {settings?.enabled && (
        <>
          <SubSection
            title="Seller profiles"
            description="Who issues the documents: company details, VAT status and bank account."
          >
            <SalesSellersPage embedded />
          </SubSection>
          <SubSection
            title="Number series"
            description="How orders and their documents are numbered."
          >
            <SalesNumberSeriesPage embedded />
          </SubSection>
          <SubSection
            title="Payment methods"
            description="The forms of payment an order can have. A bank transfer prints the seller's account and the payment QR code on the documents; other methods print only their name."
          >
            <PaymentMethodsEditor />
          </SubSection>
          <SubSection
            title="Carriers"
            description="Who deliveries go with. A parcel's tracking number becomes a link when the carrier has one: {tracking} is replaced by the number."
          >
            <CarriersEditor />
          </SubSection>
        </>
      )}
    </div>
  )
}

function SubSection({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <div className="space-y-3 border-t border-border pt-5">
      <div>
        <div className="text-sm font-semibold text-foreground">{title}</div>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      {children}
    </div>
  )
}
