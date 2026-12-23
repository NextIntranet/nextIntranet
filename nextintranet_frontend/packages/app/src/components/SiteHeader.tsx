import { Fragment } from "react"
import { Link, useLocation } from "react-router-dom"
import { RotateCw } from "lucide-react"
import { useQueryClient } from "@tanstack/react-query"

import { HardwareStatus } from "@/components/HardwareStatus"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { ExtensionPoint } from "@/plugins/ExtensionPoint"
import { useBreadcrumbTitles } from "@/components/breadcrumbTitle"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"

const segmentTitleMap: Record<string, string> = {
  store: "Warehouse",
  locations: "Locations",
  supplier: "Suppliers",
  purchase: "Purchases",
  reservations: "Reservations",
  transfer: "Transfers",
  "purchase-requests": "Requests",
  list: "Lists",
  categories: "Categories",
  component: "Component",
  production: "Production",
  "pcb-assembly": "PCB assembly",
  "assembly-guide": "Assembly guides",
  build: "Build",
  docs: "Documentation",
  guides: "Guides",
  changelog: "Changelog",
  settings: "Settings",
  setting: "Settings",
  hardware: "Hardware",
  software: "Software",
  "service-token": "Service tokens",
  teams: "Teams",
  billing: "Billing",
  print: "Print",
  queue: "Queue",
  "parameter-type": "Parameter types",
  "inventory-campaign": "Inventory campaigns",
  inventory: "Inventory",
  packets: "Packet list",
  user: "Users",
  profile: "Profile",
  projects: "Projects",
  design: "Design Engineering",
  sales: "Sales",
  accounting: "Accounting",
  entry: "Entries",
  order: "Orders",
  customer: "Customers",
  seller: "Seller profiles",
  "price-list": "Price list",
  "number-series": "Number series",
  travel: "Travel",
  support: "Support",
}

const formatSegment = (segment: string) => {
  if (/^\d+$/.test(segment)) {
    return `#${segment}`
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment)) {
    return `#${segment.slice(0, 8)}`
  }

  return segment
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")
}

export function SiteHeader() {
  const location = useLocation()
  const queryClient = useQueryClient()
  // Names detail pages gave themselves, e.g. an order's number for its id in the URL.
  const titles = useBreadcrumbTitles()

  // Not memoised: a page can rename its crumb at any time and the header re-renders for it.
  const segments = location.pathname.split("/").filter(Boolean)
  const breadcrumbs = segments.map((segment, index) => {
    const href = `/${segments.slice(0, index + 1).join("/")}`
    const label = titles.get(href) ?? segmentTitleMap[segment] ?? formatSegment(segment)
    return { href, label }
  })

  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-2">
      <div className="flex items-center gap-2 px-4">
        <SidebarTrigger className="-ml-1" />
        <Separator
          orientation="vertical"
          className="mr-2 data-[orientation=vertical]:h-4"
        />
        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem className="hidden md:block">
              <BreadcrumbLink asChild>
                <Link to="/">Dashboard</Link>
              </BreadcrumbLink>
            </BreadcrumbItem>
            {breadcrumbs.length > 0 && (
              <BreadcrumbSeparator className="hidden md:block" />
            )}
            {breadcrumbs.map((crumb, index) => {
              const isLast = index === breadcrumbs.length - 1

              return (
                <Fragment key={crumb.href}>
                  {index > 0 && <BreadcrumbSeparator />}
                  <BreadcrumbItem>
                    {isLast ? (
                      <BreadcrumbPage className="font-medium">{crumb.label}</BreadcrumbPage>
                    ) : (
                      <BreadcrumbLink asChild>
                        <Link to={crumb.href}>{crumb.label}</Link>
                      </BreadcrumbLink>
                    )}
                  </BreadcrumbItem>
                </Fragment>
              )
            })}
          </BreadcrumbList>
        </Breadcrumb>
      </div>
      <div className="flex items-center gap-2 px-4">
        <HardwareStatus />
        <Button
          variant="ghost"
          size="sm"
          className="gap-2"
          onClick={() => {
            queryClient.invalidateQueries()
            queryClient.refetchQueries({ type: "active" })
          }}
        >
          <RotateCw className="h-4 w-4" />
        </Button>
        <ExtensionPoint name="page.status" />
      </div>
    </header>
  )
}
