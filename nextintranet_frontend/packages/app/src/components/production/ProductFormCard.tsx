import { useEffect, useState, type ReactNode } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { toast } from "sonner"

import { ComponentAsyncSelect } from "@/components/ComponentAsyncSelect"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"

export type ProductionKind = "pcb" | "assembly"

export type ProductFormValue = {
  id: string
  kind?: ProductionKind
  name: string
  description?: string | null
  component_reference?: string | null
  labour_cost?: number | null
}

/** Name, description, the warehouse item finished units are booked as and the labour cost.
 *  Shared by the PCB assembly and the assembly guide product pages. */
export function ProductFormCard({
  product,
  actions,
  title = "Product",
}: {
  product: ProductFormValue
  actions?: ReactNode
  title?: string
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState(product.name)
  const [description, setDescription] = useState(product.description || "")
  const [labourCost, setLabourCost] = useState(product.labour_cost == null ? "" : String(product.labour_cost))

  useEffect(() => {
    setName(product.name)
    setDescription(product.description || "")
    setLabourCost(product.labour_cost == null ? "" : String(product.labour_cost))
  }, [product.id, product.name, product.description, product.labour_cost])

  const update = useMutation({
    mutationFn: (payload: Partial<ProductFormValue>) =>
      apiFetch(`/api/v1/production/productions/${product.id}/`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-products"] })
      queryClient.invalidateQueries({ queryKey: ["production-product", product.id] })
      toast.success("Product updated.")
    },
    onError: () => toast.error("Failed to update product."),
  })

  const save = () =>
    update.mutate({
      name: name.trim() || product.name,
      description,
      labour_cost: labourCost === "" ? null : Number(labourCost),
    })

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle className="text-lg">{title}</CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          <Button size="sm" onClick={save} disabled={update.isPending}>
            Save product
          </Button>
        </div>
      </CardHeader>
      <CardContent className="grid gap-x-6 gap-y-3 xl:grid-cols-2">
        <div className="min-w-0 space-y-3">
          <div className="space-y-1.5">
            <label className="text-sm font-medium text-foreground">Name</label>
            <Input value={name} onChange={(event) => setName(event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium text-foreground">Description</label>
            <textarea
              className="min-h-[72px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              rows={3}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
        </div>
        <div className="min-w-0 space-y-3">
          <div className="space-y-1.5">
            <label
              className="text-sm font-medium text-foreground"
              title="Finished units go into the warehouse as this item."
            >
              Warehouse item (finished product)
            </label>
            <ComponentAsyncSelect
              value={product.component_reference || null}
              onChange={(id) => update.mutate({ component_reference: id || null })}
              placeholder="Item that finished units are booked as"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium text-foreground">Labour cost per unit</label>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Input
                type="number"
                min={0}
                step="any"
                className="w-40"
                placeholder="Not set"
                value={labourCost}
                onChange={(event) => setLabourCost(event.target.value)}
              />
              <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                Added to the material cost of each finished unit. Empty = material only.
              </span>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
