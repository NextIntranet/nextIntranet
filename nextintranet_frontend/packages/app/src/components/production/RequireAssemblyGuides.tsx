import type { ReactNode } from "react"
import { Link } from "react-router-dom"

import { Skeleton } from "@/components/ui/skeleton"

import { useProductionSettings } from "./useProductionSettings"

/** Guards the assembly guide pages: the feature has to be switched on in Settings → Production. */
export function RequireAssemblyGuides({ children }: { children: ReactNode }) {
  const { data: settings, isLoading } = useProductionSettings()

  if (isLoading) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 px-4 py-6 lg:px-6">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  }
  if (settings?.assembly_guides_enabled === false) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <h1 className="text-xl font-semibold text-foreground">Assembly guides are turned off</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Guides and their builds are hidden for everyone until they are turned on again.
          {settings.can_manage ? " " : " Ask an administrator to turn them on."}
          {settings.can_manage && (
            <Link to="/settings#production" className="font-medium text-primary hover:underline">
              Open Settings → Production
            </Link>
          )}
        </p>
      </div>
    )
  }
  return <>{children}</>
}
