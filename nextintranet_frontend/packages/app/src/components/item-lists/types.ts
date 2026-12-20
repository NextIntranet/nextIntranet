import { apiFetch } from "@nextintranet/core"

/** Item lists (docs/item-lists-plan.md). Items are served by the purchase-request endpoints. */

export interface ListState {
  key: string
  label: string
  color?: string
  done?: boolean
}

export interface ItemList {
  id: string
  name: string
  description: string
  owner: number | null
  owner_name: string | null
  visibility: "private" | "shared"
  states: ListState[]
  default_state: string
  counts_as_demand: boolean
  system_key: string | null
  is_system: boolean
  is_default: boolean
  can_manage: boolean
  archived_at: string | null
  item_count: number
  open_count: number
  metadata: Record<string, unknown>
  created_at: string
  updated_at: string
}

export interface HistoryEntry {
  at: string
  event: string
  by?: { id: number; name: string } | null
  [key: string]: unknown
}

export interface ListItem {
  id: string
  component_id: string | null
  component_name: string | null
  item_name: string | null
  quantity: number
  description: string
  requested_by_name: string | null
  purchase_id: string | null
  purchase_status: string | null
  list_id: string
  list_name: string
  state: string
  checked: boolean
  position: number
  metadata: { history?: HistoryEntry[]; [key: string]: unknown }
  target_location: string | null
  target_location_name: string | null
  source: Record<string, unknown>
  created_at: string
  updated_at: string | null
  /** Stocked quantity of the component in total, and in the user's home location (null without one). */
  stock_quantity: number | null
  home_stock_quantity: number | null
}

export const ITEM_LISTS_KEY = ["item-lists"] as const

export const fetchItemLists = (params = "") =>
  apiFetch<ItemList[] | { results: ItemList[] }>(`/api/v1/store/list/${params}`).then((data) =>
    Array.isArray(data) ? data : data.results,
  )

export const listLeafName = (name: string) => name.split("/").pop() || name

/** One node of the virtual tree built from list paths ("SpaceDOS/Purchase"). */
export interface ListTreeNode {
  path: string
  label: string
  list: ItemList | null
  children: ListTreeNode[]
}

export function buildListTree(lists: ItemList[]): ListTreeNode[] {
  const root: ListTreeNode = { path: "", label: "", list: null, children: [] }
  const byPath = new Map<string, ListTreeNode>([["", root]])
  const sorted = [...lists].sort((a, b) => a.name.localeCompare(b.name))
  for (const list of sorted) {
    const parts = list.name.split("/")
    let parent = root
    parts.forEach((part, index) => {
      const path = parts.slice(0, index + 1).join("/")
      let node = byPath.get(path)
      if (!node) {
        node = { path, label: part, list: null, children: [] }
        byPath.set(path, node)
        parent.children.push(node)
      }
      if (index === parts.length - 1) {
        // Two lists may share a path; the second one gets its own leaf.
        if (node.list && node.list.id !== list.id) {
          const twin: ListTreeNode = { path: `${path}#${list.id}`, label: part, list, children: [] }
          parent.children.push(twin)
        } else {
          node.list = list
        }
      }
      parent = node
    })
  }
  return root.children
}

export const stateOf = (list: ItemList | undefined, key: string) =>
  list?.states.find((state) => state.key === key)

export const stateColorClass: Record<string, string> = {
  amber: "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100",
  green: "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-100",
  red: "bg-red-100 text-red-900 dark:bg-red-900/40 dark:text-red-100",
  blue: "bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-100",
  violet: "bg-violet-100 text-violet-900 dark:bg-violet-900/40 dark:text-violet-100",
  gray: "bg-muted text-muted-foreground",
}

export const STATE_COLORS = Object.keys(stateColorClass)

export const purchaseStatusLabel = (status: string | null) => {
  if (!status) return null
  if (status === "completed") return "Purchased"
  if (["exported", "receiving", "stocking"].includes(status)) return "Ordered"
  return "In purchase"
}

export const historyLabel = (entry: HistoryEntry): string => {
  const ref = (value: unknown) =>
    value && typeof value === "object" && "name" in value ? String((value as { name: string }).name) : String(value ?? "–")
  switch (entry.event) {
    case "created":
      return `Added to ${ref(entry.list)}`
    case "moved":
      return `Moved from ${ref(entry.from)} to ${ref(entry.to)}`
    case "state":
      return `State ${entry.from ?? "–"} → ${entry.to ?? "–"}`
    case "checked":
      return entry.checked ? "Checked" : "Unchecked"
    case "quantity":
      return entry.added != null ? `Quantity +${entry.added} (now ${entry.quantity})` : `Quantity ${entry.from} → ${entry.to}`
    case "purchase":
      return `Put into purchase (${ref((entry.purchase as { supplier?: string })?.supplier ? { name: (entry.purchase as { supplier: string }).supplier } : entry.purchase)})`
    case "transfer": {
      const transfer = entry.transfer as { from?: string; to?: string } | undefined
      return `Transfer requested ${transfer?.from ?? ""} → ${transfer?.to ?? ""}`
    }
    case "migrated":
      return entry.folder ? `Moved from the request folder ${entry.folder}` : "Moved from the former request page"
    case "duplicated":
      return `Copied from ${ref(entry.from_list)}`
    case "edited":
      return `Edited ${Array.isArray(entry.fields) ? (entry.fields as string[]).join(", ").replace("item_name", "name").replace("description", "note") : ""}`.trim()
    default:
      return entry.event
  }
}
