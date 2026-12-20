import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"

import { LocationParentSelect } from "@/components/LocationParentSelect"
import { type TargetLocationNode, targetLocationTree } from "@/components/RequestComponentSheet"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Select } from "@/components/ui/react-select"

import type { ItemList } from "./types"

type Option = { value: string; label: string }

type Paginated<T> = T[] | { results: T[] }
const asList = <T,>(data: Paginated<T> | undefined): T[] => (Array.isArray(data) ? data : data?.results ?? [])

interface BaseProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  count: number
  pending?: boolean
}

export function MoveItemsDialog({
  open,
  onOpenChange,
  count,
  pending,
  lists,
  currentListId,
  onSubmit,
}: BaseProps & { lists: ItemList[]; currentListId: string | null; onSubmit: (targetId: string) => void }) {
  const [target, setTarget] = useState<Option | null>(null)
  const options = lists
    .filter((list) => list.id !== currentListId && !list.archived_at)
    .map((list) => ({ value: list.id, label: list.name }))
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Move {count} item{count === 1 ? "" : "s"}</DialogTitle>
          <DialogDescription>Items get the first state of the target list.</DialogDescription>
        </DialogHeader>
        <Select options={options} value={target} onChange={(value) => setTarget(value as Option | null)} placeholder="Target list…" />
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!target || pending} onClick={() => target && onSubmit(target.value)}>Move</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

interface Supplier { id: string; name: string }
interface PurchaseSummary { id: string; status: string; supplier?: { id: string; name: string } | null; created_at: string; note?: string }

export function ToPurchaseDialog({
  open,
  onOpenChange,
  count,
  pending,
  onSubmit,
}: BaseProps & { onSubmit: (payload: { supplier_id?: string; purchase_id?: string }) => void }) {
  const [supplier, setSupplier] = useState<Option | null>(null)
  const [purchase, setPurchase] = useState<Option | null>(null)
  const { data: suppliers } = useQuery<Paginated<Supplier>>({
    queryKey: ["suppliers-all"],
    queryFn: () => apiFetch("/api/v1/store/supplier/?page_size=1000"),
    enabled: open,
  })
  const { data: drafts } = useQuery<Paginated<PurchaseSummary>>({
    queryKey: ["purchases", "draft"],
    queryFn: () => apiFetch("/api/v1/store/purchases/?status=draft&page_size=100"),
    enabled: open,
  })
  const supplierOptions = asList(suppliers).map((s) => ({ value: s.id, label: s.name }))
  const purchaseOptions = asList(drafts).map((p) => ({
    value: p.id,
    label: `${p.supplier?.name ?? "Purchase"} · ${new Date(p.created_at).toLocaleDateString()}${p.note ? ` · ${p.note}` : ""}`,
  }))
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Purchase {count} item{count === 1 ? "" : "s"}</DialogTitle>
          <DialogDescription>
            Items of one component become one purchase line. Items already in a purchase are skipped.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>New draft purchase from supplier</Label>
            <Select
              options={supplierOptions}
              value={supplier}
              onChange={(value) => {
                setSupplier(value as Option | null)
                setPurchase(null)
              }}
              placeholder="Supplier…"
              isClearable
            />
          </div>
          <div className="space-y-1.5">
            <Label>…or add to an open draft</Label>
            <Select
              options={purchaseOptions}
              value={purchase}
              onChange={(value) => {
                setPurchase(value as Option | null)
                setSupplier(null)
              }}
              placeholder="Draft purchase…"
              isClearable
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={(!supplier && !purchase) || pending}
            onClick={() => onSubmit(purchase ? { purchase_id: purchase.value } : { supplier_id: supplier!.value })}
          >
            Create purchase
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ToTransferDialog({
  open,
  onOpenChange,
  count,
  pending,
  onSubmit,
}: BaseProps & { onSubmit: (payload: { source_warehouse: string; target_location: string }) => void }) {
  const [source, setSource] = useState<string | null>(null)
  const [target, setTarget] = useState<string | null>(null)
  const { data: tree } = useQuery<TargetLocationNode[]>({
    queryKey: ["locations-tree"],
    queryFn: () => apiFetch<TargetLocationNode[]>("/api/v1/store/location/tree/"),
    enabled: open,
  })
  const targetTree = useMemo(() => targetLocationTree(tree || []), [tree])
  const warehouses = useMemo(() => {
    const result: Option[] = []
    const walk = (nodes: TargetLocationNode[]) =>
      nodes.forEach((node) => {
        if (node.is_warehouse) result.push({ value: node.id, label: node.full_path })
        walk(node.children || [])
      })
    walk(tree || [])
    return result
  }, [tree])
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Transfer {count} item{count === 1 ? "" : "s"}</DialogTitle>
          <DialogDescription>
            One open transfer request per component. Items without a component are skipped.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>From warehouse</Label>
            <Select
              options={warehouses}
              value={warehouses.find((option) => option.value === source) ?? null}
              onChange={(value) => setSource((value as Option | null)?.value ?? null)}
              placeholder="Warehouse…"
            />
          </div>
          <div className="space-y-1.5">
            <Label>To warehouse or position</Label>
            <LocationParentSelect locations={targetTree} value={target} onChange={setTarget} placeholder="Location…" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={!source || !target || pending}
            onClick={() => source && target && onSubmit({ source_warehouse: source, target_location: target })}
          >
            Create transfers
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
