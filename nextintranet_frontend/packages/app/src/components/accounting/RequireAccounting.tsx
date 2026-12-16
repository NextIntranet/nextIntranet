import type { ReactNode } from "react"
import { Link } from "react-router-dom"

import { RequirePermission } from "@/components/RequirePermission"
import { Skeleton } from "@/components/ui/skeleton"

import { useAccountingSettings } from "./shared"

/** Guards an accounting page: the user needs the `accounting` area and the module has to be switched on. */
export function RequireAccounting({ children }: { children: ReactNode }) {
  const { data: settings, isLoading } = useAccountingSettings()

  return (
    <RequirePermission area="accounting" minLevel="read">
      {isLoading ? (
        <div className="mx-auto max-w-4xl space-y-4 px-4 py-6 lg:px-6">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : settings?.enabled === false ? (
        <div className="mx-auto max-w-xl px-4 py-16 text-center">
          <h1 className="text-xl font-semibold text-foreground">The accounting module is turned off</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Books, entries and reports are hidden for everyone until it is turned on again.
            {settings.can_manage ? " " : " Ask an administrator to turn it on."}
            {settings.can_manage && (
              <Link to="/settings#accounting" className="font-medium text-primary hover:underline">
                Open Settings → Accounting
              </Link>
            )}
          </p>
        </div>
      ) : (
        children
      )}
    </RequirePermission>
  )
}
