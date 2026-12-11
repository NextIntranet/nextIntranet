import { useState } from "react"
import { Link } from "react-router-dom"
import { Lock, PackageCheck, PackageMinus, PackageOpen, Trash2, Undo2, Warehouse } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

import { CommitInput, useOrderAction } from "./CommitField"
import { WarehousePicker } from "./OrderItemPicker"
import {
  formatDate,
  formatMoney,
  parseDecimal,
  trimDecimal,
  type OrderDetail,
  type OrderMaterial,
  type StockState,
} from "./shared"

const headClass = "px-2 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"

const stockStateLabel: Record<StockState, string> = {
  none: "Not reserved",
  reserved: "Reserved",
  issued: "Issued from stock",
}

const stockStateClass: Record<StockState, string> = {
  none: "bg-slate-100 text-slate-700",
  reserved: "bg-indigo-100 text-indigo-700",
  issued: "bg-green-100 text-green-700",
}

export function StockStateBadge({ state, className }: { state: StockState; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium",
        stockStateClass[state],
        className,
      )}
    >
      {stockStateLabel[state]}
    </span>
  )
}

/** How much of a line the warehouse can give, without this order's own hold. */
function Availability({ material, state }: { material: OrderMaterial; state: StockState }) {
  if (state === "issued") {
    return <span className="text-xs text-green-700">Issued {trimDecimal(material.issued_quantity)}</span>
  }
  if (!material.available) return <span className="text-xs text-muted-foreground">–</span>
  const needed = Number(material.total_quantity)
  const { free, on_hand: onHand } = material.available
  const enough = free >= needed
  return (
    <span
      className={cn(
        "whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium",
        enough ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800",
      )}
      title={`${onHand} on hand, ${free} free besides this order`}
    >
      {enough ? `${free} free` : `only ${Math.max(free, 0)} free`}
    </span>
  )
}

/**
 * The warehouse components the order uses up. Items from the warehouse and price list kits
 * bring theirs when they are added; more can be added by hand. The order reserves them in
 * its warehouse and issues them from stock when it is completed.
 */
export function OrderMaterialsSection({ order, canEdit }: { order: OrderDetail; canEdit: boolean }) {
  const action = useOrderAction(order.id)
  const { stock, materials, currency } = order
  const editable = canEdit && stock.state !== "issued" && order.status !== "cancelled"
  const [quantity, setQuantity] = useState("1")

  const patch = (material: OrderMaterial, body: Record<string, unknown>) =>
    action.mutateAsync({ path: `materials/${material.id}/`, method: "PATCH", body })

  const step = (name: "reserve" | "release" | "issue" | "return", confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return
    action.mutate({ path: `stock/${name}/`, method: "POST", body: {} })
  }

  const short = materials.filter(
    (material) => material.available && material.available.free < Number(material.total_quantity),
  )
  const needsWarehouse = stock.warehouses.length > 1 && !stock.warehouse_id

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 bg-muted/30 px-4 py-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Stock material</span>
        <StockStateBadge state={stock.state} />
        {stock.state === "reserved" && stock.reserved_at && (
          <span className="text-xs text-muted-foreground">
            since {formatDate(stock.reserved_at)}
            {stock.reserved_by_name ? ` by ${stock.reserved_by_name}` : ""}
          </span>
        )}
        {stock.state === "issued" && stock.issued_at && (
          <span className="text-xs text-muted-foreground">
            {formatDate(stock.issued_at)}
            {stock.issued_by_name ? ` by ${stock.issued_by_name}` : ""}
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {stock.warehouses.length > 0 && (
            <label className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
              <Warehouse className="h-4 w-4" />
              <select
                aria-label="Stock warehouse"
                value={stock.warehouse_id ?? ""}
                disabled={!editable || action.isPending}
                title="Warehouse the order reserves its material in and issues it from"
                onChange={(event) =>
                  action.mutate({ method: "PATCH", body: { stock_warehouse_id: event.target.value || null } })
                }
                className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
              >
                {!stock.warehouse_id && <option value="">Choose warehouse…</option>}
                {stock.warehouses.map((warehouse) => (
                  <option key={warehouse.id} value={warehouse.id}>
                    {warehouse.full_path}
                  </option>
                ))}
              </select>
            </label>
          )}
          {canEdit && materials.length > 0 && order.status !== "cancelled" && (
            <>
              {stock.state === "none" && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={action.isPending || needsWarehouse}
                  title={needsWarehouse ? "Choose the warehouse first" : "Hold the material for this order"}
                  onClick={() => step("reserve")}
                >
                  <Lock />
                  Reserve
                </Button>
              )}
              {stock.state === "reserved" && (
                <Button size="sm" variant="ghost" disabled={action.isPending} onClick={() => step("release")}>
                  <PackageOpen />
                  Release
                </Button>
              )}
              {stock.state !== "issued" && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={action.isPending || needsWarehouse}
                  onClick={() =>
                    step(
                      "issue",
                      `Issue the material of order ${order.number} from ${stock.warehouse_name ?? "stock"}? It is booked out of the packets, oldest first.`,
                    )
                  }
                >
                  <PackageMinus />
                  Issue from stock
                </Button>
              )}
              {stock.state === "issued" && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={action.isPending}
                  onClick={() => step("return", "Put the issued material back into stock?")}
                >
                  <Undo2 />
                  Return to stock
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {short.length > 0 && stock.state !== "issued" && (
        <div className="border-b border-border/60 bg-amber-50 px-4 py-2 text-xs text-amber-900">
          Not enough free stock{stock.warehouse_name ? ` in ${stock.warehouse_name}` : ""} for{" "}
          {short.map((material) => material.component_name).join(", ")}. Issuing needs all of it on hand.
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[44rem] border-collapse text-sm">
          <thead>
            <tr className="border-b border-border/60">
              <th className={`${headClass} pl-4`}>Component</th>
              <th className={`${headClass} w-20 text-right`}>Qty</th>
              <th className={`${headClass} w-24 text-right`}>Unit cost</th>
              <th className={`${headClass} w-28 text-right`}>Total</th>
              <th className={`${headClass} w-28`}>Stock</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {materials.map((material) => (
              <tr key={material.id} className="border-b border-border/40 align-top">
                <td className="py-1.5 pl-4 pr-2">
                  <Link
                    to={`/store/component/${material.component_id}`}
                    className="font-medium text-foreground hover:text-primary hover:underline"
                  >
                    {material.component_name}
                  </Link>
                  {material.order_item_name !== null && (
                    <div className="text-xs text-muted-foreground">
                      for {material.order_item_name || "an item"} · {trimDecimal(material.quantity)} per unit
                    </div>
                  )}
                  {(editable || material.note) && (
                    <CommitInput
                      aria-label="Material note"
                      value={material.note}
                      disabled={!editable}
                      placeholder="Note"
                      className="-ml-1.5 py-0.5 text-xs text-muted-foreground"
                      onCommit={(note) => patch(material, { note })}
                    />
                  )}
                </td>
                <td className="px-1 py-1.5">
                  <CommitInput
                    aria-label={material.order_item_id ? "Quantity per item" : "Quantity"}
                    numeric
                    value={trimDecimal(material.quantity)}
                    disabled={!editable}
                    onCommit={(value) => patch(material, { quantity: value })}
                  />
                  {material.order_item_id !== null && material.total_quantity !== material.quantity && (
                    <div className="pr-1.5 text-right text-xs text-muted-foreground">= {trimDecimal(material.total_quantity)}</div>
                  )}
                </td>
                <td className="px-1 py-1.5">
                  <CommitInput
                    aria-label="Unit cost"
                    numeric
                    allowEmpty
                    value={trimDecimal(material.unit_cost)}
                    disabled={!editable}
                    placeholder="–"
                    onCommit={(unit_cost) => patch(material, { unit_cost: unit_cost === "" ? null : unit_cost })}
                  />
                </td>
                <td className="whitespace-nowrap px-2 py-2.5 text-right tabular-nums">
                  {material.total_cost === null ? "–" : formatMoney(material.total_cost, currency)}
                </td>
                <td className="px-2 py-2.5">
                  <Availability material={material} state={stock.state} />
                </td>
                <td className="py-1.5 pr-2 text-right">
                  {editable && (
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8"
                      aria-label={`Remove ${material.component_name}`}
                      onClick={() => action.mutate({ path: `materials/${material.id}/`, method: "DELETE" })}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
            {materials.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-sm text-muted-foreground">
                  <PackageCheck className="mx-auto mb-1 h-5 w-5 opacity-60" />
                  No stock material. Items from the warehouse and price list kits bring theirs; add more below.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {editable && (
        <div className="grid gap-2 border-t border-border/60 px-4 py-3 sm:grid-cols-[1fr_6rem]">
          <WarehousePicker
            onPick={(component) => {
              const parsed = parseDecimal(quantity) ?? "1"
              action.mutate(
                { path: "materials/", method: "POST", body: { component_id: component.id, quantity: parsed } },
                { onSuccess: () => setQuantity("1") },
              )
            }}
          />
          <Input
            aria-label="Quantity of the new material"
            inputMode="decimal"
            className="text-right"
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
          />
        </div>
      )}
    </div>
  )
}
