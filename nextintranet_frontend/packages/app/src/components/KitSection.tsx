import { useState } from "react"
import { Link } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { Boxes, Hammer, PackageOpen, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { LocationParentSelect } from "@/components/LocationParentSelect"
import { WarehousePicker } from "@/components/sales/OrderItemPicker"
import { CommitInput } from "@/components/sales/CommitField"
import { apiErrorMessage } from "@/components/sales/shared"
import { cn } from "@/lib/utils"

export interface KitPart {
  id: string
  part_id: string
  part_name: string
  part_is_kit: boolean
  quantity: string
  note: string
  free: number
}

export interface KitWarehouse {
  warehouse_id: string | null
  warehouse_name: string | null
  assembled: number
  can_make: number
  reserved: number
  free: number
  limited_by_id: string | null
  limited_by_name: string | null
}

export interface KitDetail {
  parts: KitPart[]
  leaves: { component_id: string; quantity: number }[]
  cost: number | null
  cost_is_computed: boolean
  warehouses: KitWarehouse[]
}

export interface KitPacket {
  id: string
  count: number
  state?: string | null
  serial_code?: string | null
  location?: { id: string; full_path: string } | null
}

interface LocationNode {
  id: string
  name: string
  full_path: string
  children?: LocationNode[]
}

const fmt = (value: number) => String(Math.round(value * 1000) / 1000)

/**
 * What a kit is made of, what it can make where, and putting kits together in advance or
 * taking them apart. A component becomes a kit by getting its first part.
 */
export function KitSection({
  componentId,
  componentName,
  isKit,
  kit,
  packets,
  canEdit,
}: {
  componentId: string
  componentName: string
  isKit: boolean
  kit: KitDetail | null | undefined
  packets: KitPacket[]
  canEdit: boolean
}) {
  const queryClient = useQueryClient()
  const [quantity, setQuantity] = useState("1")
  const [showForm, setShowForm] = useState(false)
  const [assembleCount, setAssembleCount] = useState("1")
  const [locationId, setLocationId] = useState<string | null>(null)
  const [apartCount, setApartCount] = useState<Record<string, string>>({})

  const { data: locations = [], isLoading: locationsLoading } = useQuery<LocationNode[]>({
    queryKey: ["locations-tree"],
    queryFn: () => apiFetch<LocationNode[]>("/api/v1/store/location/tree/"),
    enabled: isKit && canEdit,
  })

  const action = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: string; body?: unknown }) =>
      apiFetch(`/api/v1/store/${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
    onSuccess: (data) => {
      queryClient.setQueryData(["component", componentId], data)
      queryClient.invalidateQueries({ queryKey: ["component", componentId] })
      queryClient.invalidateQueries({ queryKey: ["component-history", componentId] })
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to save the kit.")),
  })

  const base = `component/${componentId}/`
  const assembled = packets.filter((packet) => packet.state !== "retired" && Number(packet.count) > 0)

  if (!isKit) {
    if (!canEdit) return null
    return (
      <section className="space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-foreground">Kit</h2>
            <p className="text-sm text-muted-foreground">
              Is {componentName} really several components, e.g. a screw with two nuts? Make it a kit: BOMs and
              orders then take its parts.
            </p>
          </div>
          {!showForm && (
            <Button size="sm" variant="secondary" className="gap-2" onClick={() => setShowForm(true)}>
              <Boxes className="h-4 w-4" />
              Make it a kit
            </Button>
          )}
        </div>
        {showForm && <AddPart quantity={quantity} setQuantity={setQuantity} busy={action.isPending} onPick={(part) =>
          action.mutate({ path: `${base}kit-parts/`, method: "POST", body: { part_id: part, quantity: quantity || "1" } }, {
            onSuccess: () => setQuantity("1"),
          })} />}
      </section>
    )
  }

  const warehouses = kit?.warehouses ?? []
  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-foreground">
          <Boxes className="h-5 w-5 text-muted-foreground" />
          Kit
        </h2>
        <p className="text-sm text-muted-foreground">
          One {componentName} is made of the parts below. Its stock is what was assembled in advance plus what the
          free parts can still make; using it takes assembled kits first, then the parts.
          {kit?.cost !== null && kit?.cost !== undefined && (
            <>
              {" "}
              Parts cost {fmt(kit.cost)} per kit{kit.cost_is_computed ? "" : " (the internal price is set by hand)"}.
            </>
          )}
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="rounded-lg border border-border/70 bg-card shadow-sm">
          <p className="border-b border-border/50 px-3 py-2 text-xs font-semibold uppercase text-muted-foreground">
            Parts per kit
          </p>
          <table className="w-full text-sm">
            <tbody>
              {(kit?.parts ?? []).map((part) => (
                <tr key={part.id} className="border-b border-border/40 align-top last:border-0">
                  <td className="w-24 px-2 py-1.5">
                    <CommitInput
                      aria-label={`Quantity of ${part.part_name} per kit`}
                      numeric
                      value={part.quantity}
                      disabled={!canEdit}
                      onCommit={(value) =>
                        action.mutateAsync({ path: `${base}kit-parts/${part.id}/`, method: "PATCH", body: { quantity: value } })
                      }
                    />
                  </td>
                  <td className="py-2 pr-2">
                    <Link to={`/store/component/${part.part_id}`} className="font-medium text-foreground hover:text-primary hover:underline">
                      {part.part_name}
                    </Link>
                    {part.part_is_kit && (
                      <span className="ml-1.5 rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-indigo-700">
                        kit
                      </span>
                    )}
                    {(canEdit || part.note) && (
                      <CommitInput
                        aria-label="Part note"
                        value={part.note}
                        disabled={!canEdit}
                        placeholder="Note"
                        className="-ml-1.5 py-0.5 text-xs text-muted-foreground"
                        onCommit={(note) =>
                          action.mutateAsync({ path: `${base}kit-parts/${part.id}/`, method: "PATCH", body: { note } })
                        }
                      />
                    )}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-right text-xs text-muted-foreground">{fmt(part.free)} free</td>
                  <td className="w-10 py-1 pr-1 text-right">
                    {canEdit && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8"
                        aria-label={`Remove ${part.part_name}`}
                        onClick={() => action.mutate({ path: `${base}kit-parts/${part.id}/`, method: "DELETE" })}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {(kit?.parts ?? []).length === 0 && (
                <tr>
                  <td className="px-3 py-4 text-center text-sm text-muted-foreground">No parts yet; add them below.</td>
                </tr>
              )}
            </tbody>
          </table>
          {canEdit && (
            <div className="border-t border-border/50 p-2">
              <AddPart quantity={quantity} setQuantity={setQuantity} busy={action.isPending} onPick={(part) =>
                action.mutate({ path: `${base}kit-parts/`, method: "POST", body: { part_id: part, quantity: quantity || "1" } }, {
                  onSuccess: () => setQuantity("1"),
                })} />
            </div>
          )}
        </div>

        <div className="space-y-4">
          <div className="rounded-lg border border-border/70 bg-card shadow-sm">
            <p className="border-b border-border/50 px-3 py-2 text-xs font-semibold uppercase text-muted-foreground">
              Kits by warehouse
            </p>
            <ul className="divide-y divide-border/40">
              {warehouses.map((row) => (
                <li key={row.warehouse_id ?? "none"} className="space-y-0.5 px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="min-w-0 flex-1 truncate font-medium">{row.warehouse_name ?? "Not in any warehouse"}</span>
                    <span className="text-muted-foreground">
                      {fmt(row.assembled)} assembled + {fmt(row.can_make)} from parts
                      {row.reserved > 0 ? `, ${fmt(row.reserved)} reserved` : ""}
                    </span>
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-xs font-semibold",
                        row.free > 0 ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-700",
                      )}
                    >
                      {fmt(row.free)} free
                    </span>
                  </div>
                  {row.limited_by_id && (
                    <div className="text-xs text-muted-foreground">
                      Limited by{" "}
                      <Link to={`/store/component/${row.limited_by_id}`} className="text-primary hover:underline">
                        {row.limited_by_name}
                      </Link>
                    </div>
                  )}
                </li>
              ))}
              {warehouses.length === 0 && (
                <li className="px-3 py-3 text-sm text-muted-foreground">No part is in stock anywhere.</li>
              )}
            </ul>
          </div>

          {canEdit && (kit?.parts ?? []).length > 0 && (
            <div className="space-y-2 rounded-lg border border-border/70 bg-card p-3 shadow-sm">
              <p className="text-xs font-semibold uppercase text-muted-foreground">Assemble in advance</p>
              <p className="text-xs text-muted-foreground">
                Takes the parts out of the location's warehouse and puts finished kits into a packet there.
              </p>
              <LocationParentSelect
                locations={locations}
                value={locationId}
                onChange={setLocationId}
                isLoading={locationsLoading}
                emptyLabel="Choose a location"
                placeholder="Where the kits go"
              />
              <div className="flex gap-2">
                <Input
                  aria-label="How many kits to assemble"
                  inputMode="decimal"
                  className="w-24 text-right"
                  value={assembleCount}
                  onChange={(event) => setAssembleCount(event.target.value)}
                />
                <Button
                  className="gap-2"
                  disabled={!locationId || action.isPending}
                  onClick={() =>
                    action.mutate(
                      { path: `${base}assemble/`, method: "POST", body: { count: assembleCount, location_id: locationId } },
                      { onSuccess: () => toast.success(`${assembleCount} × ${componentName} assembled.`) },
                    )
                  }
                >
                  <Hammer className="h-4 w-4" />
                  Assemble
                </Button>
              </div>
              {assembled.length > 0 && (
                <div className="space-y-1 border-t border-border/50 pt-2">
                  <p className="text-xs font-semibold uppercase text-muted-foreground">Take apart</p>
                  {assembled.map((packet) => (
                    <div key={packet.id} className="flex items-center gap-2 text-sm">
                      <span className="min-w-0 flex-1 truncate">
                        {packet.serial_code ? `${packet.serial_code} · ` : ""}
                        {packet.location?.full_path ?? "No location"} · {fmt(Number(packet.count))}
                      </span>
                      <Input
                        aria-label="How many kits to take apart"
                        inputMode="decimal"
                        className="h-8 w-16 text-right"
                        value={apartCount[packet.id] ?? "1"}
                        onChange={(event) => setApartCount((previous) => ({ ...previous, [packet.id]: event.target.value }))}
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                        disabled={action.isPending}
                        onClick={() =>
                          action.mutate({
                            path: `packet/${packet.id}/disassemble/`,
                            method: "POST",
                            body: { count: apartCount[packet.id] ?? "1" },
                          })
                        }
                      >
                        <PackageOpen className="h-4 w-4" />
                        Take apart
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}

function AddPart({
  quantity,
  setQuantity,
  busy,
  onPick,
}: {
  quantity: string
  setQuantity: (value: string) => void
  busy: boolean
  onPick: (partId: string) => void
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-[1fr_6rem]">
      <WarehousePicker disabled={busy} onPick={(component) => onPick(component.id)} />
      <Input
        aria-label="Quantity of the part per kit"
        inputMode="decimal"
        className="text-right"
        value={quantity}
        onChange={(event) => setQuantity(event.target.value)}
      />
    </div>
  )
}
