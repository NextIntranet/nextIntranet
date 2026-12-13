import { useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { toast } from "sonner"
import { PackageCheck, Undo2 } from "lucide-react"

import { AddToQueueAction } from "@/components/AddToQueueAction"
import { ComponentAsyncSelect } from "@/components/ComponentAsyncSelect"
import { LocationParentSelect } from "@/components/LocationParentSelect"
import { targetLocationTree, type TargetLocationNode } from "@/components/RequestComponentSheet"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { apiErrorMessage, type ProductionOutput } from "./types"

export type OutputFormValues = {
  component: string
  location: string
  quantity: string
  note: string
}

export function useStorageLocations() {
  const { data } = useQuery<TargetLocationNode[]>({
    queryKey: ["locations-tree"],
    queryFn: () => apiFetch<TargetLocationNode[]>("/api/v1/store/location/tree/"),
    staleTime: 5 * 60 * 1000,
  })
  return useMemo(() => targetLocationTree(data || []), [data])
}

type OutputFormProps = {
  defaultComponent: string | null
  defaultLocation?: string | null
  defaultQuantity: number
  submitLabel: string
  pending?: boolean
  disabled?: boolean
  onSubmit: (values: OutputFormValues) => void
  children?: React.ReactNode
}

/** Item, storage position and quantity for finished products going into the warehouse. */
export function OutputForm({
  defaultComponent,
  defaultLocation,
  defaultQuantity,
  submitLabel,
  pending,
  disabled,
  onSubmit,
  children,
}: OutputFormProps) {
  const locations = useStorageLocations()
  const [values, setValues] = useState<OutputFormValues>({
    component: defaultComponent || "",
    location: defaultLocation || "",
    quantity: String(defaultQuantity),
    note: "",
  })
  useEffect(() => {
    setValues((current) => ({
      ...current,
      component: current.component || defaultComponent || "",
      location: current.location || defaultLocation || "",
    }))
  }, [defaultComponent, defaultLocation])
  useEffect(() => {
    setValues((current) => ({ ...current, quantity: String(defaultQuantity) }))
  }, [defaultQuantity])

  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-[1fr_1fr_120px]">
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">Warehouse item (finished product)</label>
          <ComponentAsyncSelect
            value={values.component || null}
            onChange={(id) => setValues({ ...values, component: id })}
            placeholder="Search the product item"
            isDisabled={disabled}
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">Storage position</label>
          <LocationParentSelect
            locations={locations}
            value={values.location || null}
            onChange={(id) => setValues({ ...values, location: id ?? "" })}
            emptyLabel="Choose a position"
            placeholder="Choose a position"
            isDisabled={disabled}
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">Quantity</label>
          <Input
            type="number"
            min={0}
            step="any"
            value={values.quantity}
            disabled={disabled}
            onChange={(event) => setValues({ ...values, quantity: event.target.value })}
          />
        </div>
      </div>
      <Input
        placeholder="Note (optional)"
        value={values.note}
        disabled={disabled}
        onChange={(event) => setValues({ ...values, note: event.target.value })}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={() => {
            if (!values.component) return toast.error("Choose the warehouse item of the finished product.")
            if (!values.location) return toast.error("Choose the storage position.")
            onSubmit(values)
          }}
          disabled={pending || disabled}
        >
          <PackageCheck className="mr-1.5 h-4 w-4" />
          {submitLabel}
        </Button>
        {children}
      </div>
    </div>
  )
}

/** Booked outputs with a "take back" action. */
export function OutputList({ outputs, invalidateKeys }: { outputs: ProductionOutput[]; invalidateKeys: unknown[][] }) {
  const queryClient = useQueryClient()
  const revert = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/production/outputs/${id}/revert/`, { method: "POST" }),
    onSuccess: () => {
      invalidateKeys.forEach((queryKey) => queryClient.invalidateQueries({ queryKey }))
      toast.success("Products taken back out of the warehouse.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Unable to take the products back.")),
  })

  if (outputs.length === 0) return null
  return (
    <ul className="divide-y divide-border rounded-md border border-border text-sm">
      {outputs.map((output) => (
        <li key={output.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
          <PackageCheck className={output.reverted_at ? "h-4 w-4 text-muted-foreground" : "h-4 w-4 text-emerald-600"} />
          <span className={output.reverted_at ? "text-muted-foreground line-through" : "font-medium"}>
            {Number(output.quantity).toLocaleString()} × {output.component_name}
          </span>
          <Link to={`/store/component/${output.component}?packet=${output.packet}`} className="text-primary hover:underline">
            {output.packet_serial || "packet"}
          </Link>
          <span className="text-muted-foreground">{output.location_name || "-"}</span>
          {output.unit_price ? (
            <span className="text-muted-foreground">cost {output.unit_price.toFixed(2)} / pc</span>
          ) : null}
          <span className="text-xs text-muted-foreground">
            {new Date(output.created_at).toLocaleString()}
            {output.author_name ? ` · ${output.author_name}` : ""}
          </span>
          {output.note ? <span className="w-full text-xs text-muted-foreground">{output.note}</span> : null}
          {!output.reverted_at ? (
            <AddToQueueAction targetType="packet" targetId={output.packet} buttonLabel="Label" className="ml-auto" />
          ) : null}
          {!output.reverted_at ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7"
              disabled={revert.isPending}
              onClick={() => {
                if (window.confirm("Take these products back out of the warehouse?")) revert.mutate(output.id)
              }}
            >
              <Undo2 className="mr-1 h-3.5 w-3.5" />
              Take back
            </Button>
          ) : (
            <span className="ml-auto text-xs text-muted-foreground">taken back</span>
          )}
        </li>
      ))}
    </ul>
  )
}

type SeriesOutputPanelProps = {
  bomId: string
  productComponent: string | null
  qtyPlanned: number
  isTemplateSeries: boolean
}

/** PCB series: book the finished boards into the warehouse. */
export function SeriesOutputPanel({ bomId, productComponent, qtyPlanned, isTemplateSeries }: SeriesOutputPanelProps) {
  const queryClient = useQueryClient()
  const queryKey = ["production-bom-outputs", bomId]
  const { data: outputs = [] } = useQuery<ProductionOutput[]>({
    queryKey,
    queryFn: () => apiFetch<ProductionOutput[]>(`/api/v1/production/templates/${bomId}/stock-output/`),
  })
  const booked = outputs.filter((o) => !o.reverted_at).reduce((sum, o) => sum + Number(o.quantity), 0)
  const remaining = Math.max(0, qtyPlanned - booked)

  const stock = useMutation({
    mutationFn: (values: OutputFormValues) =>
      apiFetch(`/api/v1/production/templates/${bomId}/stock-output/`, {
        method: "POST",
        body: JSON.stringify({
          component: values.component,
          location: values.location,
          quantity: Number(values.quantity),
          note: values.note,
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey })
      queryClient.invalidateQueries({ queryKey: ["production-bom", bomId] })
      toast.success("Finished boards booked into the warehouse.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Unable to book the boards.")),
  })

  if (isTemplateSeries) return null
  return (
    <div className="space-y-3 rounded-md border border-border/70 p-4">
      <div>
        <h3 className="text-sm font-semibold">Finished product into the warehouse</h3>
        <p className="text-xs text-muted-foreground">
          Book the assembled boards as stock of the product item: a new packet is created at the chosen
          position, priced at the material placed from this series per board plus the product's labour cost, if set. You can book in parts.
          {booked > 0 ? ` Booked so far: ${booked} of ${qtyPlanned}.` : ""}
        </p>
      </div>
      <OutputList outputs={outputs} invalidateKeys={[queryKey]} />
      <OutputForm
        defaultComponent={productComponent}
        defaultQuantity={remaining || qtyPlanned}
        submitLabel="Book into warehouse"
        pending={stock.isPending}
        onSubmit={(values) => stock.mutate(values)}
      />
    </div>
  )
}
