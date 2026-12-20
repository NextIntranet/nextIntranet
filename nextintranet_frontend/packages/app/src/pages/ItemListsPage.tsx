import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import {
  Archive,
  ArchiveRestore,
  ArrowRightLeft,
  Copy,
  History,
  ListPlus,
  Lock,
  MoreHorizontal,
  MoveRight,
  Plus,
  ScanLine,
  Settings2,
  ShoppingCart,
  Star,
  Trash2,
  Users,
} from "lucide-react"
import { toast } from "sonner"

import { ComponentAsyncSelect } from "@/components/ComponentAsyncSelect"
import { ComponentInfoPopover } from "@/components/ComponentInfoPopover"
import { StockLocationsPopover } from "@/components/StockLocationsPopover"
import { MoveItemsDialog, ToPurchaseDialog, ToTransferDialog } from "@/components/item-lists/BulkActionDialogs"
import { ItemDetailSheet } from "@/components/item-lists/ItemDetailSheet"
import { ListSettingsDialog, type ListSettingsValues } from "@/components/item-lists/ListSettingsDialog"
import { ListTree } from "@/components/item-lists/ListTree"
import {
  ITEM_LISTS_KEY,
  buildListTree,
  fetchItemLists,
  stateColorClass,
  stateOf,
  type ItemList,
  type ListItem,
} from "@/components/item-lists/types"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { hasAreaLevel, useMe } from "@/hooks/useMe"
import { playAlertTone, playSuccessTone } from "@/lib/celebration"
import { setScannerCapture } from "@/lib/scannerCapture"
import type { ScanSourceContext } from "@/lib/resolveScannedIdentifier"
import { cn } from "@/lib/utils"

type ScanMode = "off" | "add" | "check"

interface IdentifierResponse {
  result?: Array<{ type?: string; id?: string; name?: string }>
}

const listItemsKey = (listId: string | null) => ["item-list-items", listId] as const

export function ItemListsPage() {
  const { id: routeId } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: me } = useMe()
  const canOperate = hasAreaLevel(me, "warehouse-operations", "write")

  const [search, setSearch] = useState("")
  const [showArchived, setShowArchived] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState<"new" | "edit" | null>(null)
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [bulk, setBulk] = useState<"move" | "purchase" | "transfer" | null>(null)
  const [detailItemId, setDetailItemId] = useState<string | null>(null)
  const [searchParams, setSearchParams] = useSearchParams()
  const [scanMode, setScanMode] = useState<ScanMode>("off")
  const [newComponent, setNewComponent] = useState<string | null>(null)
  const [newText, setNewText] = useState("")
  const [newQuantity, setNewQuantity] = useState("1")

  const { data: lists = [], isLoading: listsLoading } = useQuery<ItemList[]>({
    queryKey: [...ITEM_LISTS_KEY, { archived: showArchived }],
    queryFn: () => fetchItemLists(showArchived ? "?archived=1" : ""),
  })

  // /store/list opens my default list.
  const { data: defaultList } = useQuery<ItemList>({
    queryKey: [...ITEM_LISTS_KEY, "default"],
    queryFn: () => apiFetch<ItemList>("/api/v1/store/list/default/"),
    enabled: !routeId,
  })
  useEffect(() => {
    if (!routeId && defaultList) navigate(`/store/list/${defaultList.id}`, { replace: true })
  }, [routeId, defaultList, navigate])

  const { data: fetchedList } = useQuery<ItemList>({
    queryKey: [...ITEM_LISTS_KEY, "detail", routeId],
    queryFn: () => apiFetch<ItemList>(`/api/v1/store/list/${routeId}/`),
    enabled: Boolean(routeId),
  })
  // `/store/list/requests` (and other aliases) settle on the list's own URL.
  useEffect(() => {
    if (routeId && fetchedList && fetchedList.id !== routeId) {
      navigate(`/store/list/${fetchedList.id}${window.location.search}`, { replace: true })
    }
  }, [routeId, fetchedList, navigate])
  const list = lists.find((entry) => entry.id === routeId) ?? fetchedList ?? null
  const listId = list?.id ?? null
  const editable = Boolean(list && !list.archived_at)

  const { data: itemsData, isLoading: itemsLoading } = useQuery<
    { results: ListItem[]; home_location?: { id: string; name: string } | null } | ListItem[]
  >({
    queryKey: listItemsKey(listId),
    queryFn: () => apiFetch(`/api/v1/store/purchase-requests/?list=${listId}&page_size=1000`),
    enabled: Boolean(listId),
  })
  const items = useMemo(
    () => (Array.isArray(itemsData) ? itemsData : itemsData?.results ?? []),
    [itemsData],
  )
  const homeLocation = Array.isArray(itemsData) ? null : itemsData?.home_location ?? null

  useEffect(() => {
    setSelection(new Set())
  }, [listId])

  // `?item=<id>` (links from the component page and old request URLs) opens that item.
  const itemParam = searchParams.get("item")
  useEffect(() => {
    if (itemParam && items.some((item) => item.id === itemParam)) {
      setDetailItemId(itemParam)
      setSearchParams((params) => {
        params.delete("item")
        return params
      }, { replace: true })
    }
  }, [itemParam, items, setSearchParams])
  const detailItem = items.find((item) => item.id === detailItemId) ?? null

  const filteredLists = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return needle ? lists.filter((entry) => entry.name.toLowerCase().includes(needle)) : lists
  }, [lists, search])
  const tree = useMemo(() => buildListTree(filteredLists), [filteredLists])

  const refresh = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ITEM_LISTS_KEY })
    queryClient.invalidateQueries({ queryKey: ["item-list-items"] })
    queryClient.invalidateQueries({ queryKey: ["purchase-requests"] })
  }, [queryClient])

  const onError = (error: Error) => toast.error(error.message || "Something went wrong.")

  // --- list mutations ------------------------------------------------------ //

  const saveList = useMutation({
    mutationFn: (values: ListSettingsValues) =>
      settingsOpen === "edit" && list
        ? apiFetch<ItemList>(`/api/v1/store/list/${list.id}/`, { method: "PATCH", body: JSON.stringify(values) })
        : apiFetch<ItemList>("/api/v1/store/list/", { method: "POST", body: JSON.stringify(values) }),
    onSuccess: (saved) => {
      setSettingsOpen(null)
      refresh()
      navigate(`/store/list/${saved.id}`)
    },
    onError,
  })

  const listAction = useMutation({
    mutationFn: async (action: "duplicate" | "set-default" | "archive" | "unarchive" | "delete" | "share" | "unshare") => {
      if (!list) throw new Error("No list selected.")
      const url = `/api/v1/store/list/${list.id}/`
      switch (action) {
        case "duplicate":
          return apiFetch<ItemList>(`${url}duplicate/`, { method: "POST", body: JSON.stringify({}) })
        case "set-default":
          return apiFetch<ItemList>(`${url}set-default/`, { method: "POST" })
        case "archive":
        case "unarchive":
          return apiFetch<ItemList>(url, { method: "PATCH", body: JSON.stringify({ archived: action === "archive" }) })
        case "share":
        case "unshare":
          return apiFetch<ItemList>(url, {
            method: "PATCH",
            body: JSON.stringify({ visibility: action === "share" ? "shared" : "private" }),
          })
        case "delete":
          await apiFetch(url, { method: "DELETE" })
          return null
      }
    },
    onSuccess: (result, action) => {
      refresh()
      if (action === "duplicate" && result) {
        toast.success(`Copied as ${result.name}`)
        navigate(`/store/list/${result.id}`)
      } else if (action === "delete") {
        toast.success("List deleted")
        navigate("/store/list")
      }
    },
    onError,
  })

  const renameFolder = useMutation({
    mutationFn: (payload: { old: string; new: string }) =>
      apiFetch<{ renamed: number }>("/api/v1/store/list/rename-prefix/", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    onSuccess: (data) => {
      toast.success(`Renamed ${data.renamed} list${data.renamed === 1 ? "" : "s"}`)
      refresh()
    },
    onError,
  })

  const handleRenameFolder = (path: string) => {
    const next = window.prompt("Rename folder (lists you can manage are renamed)", path)
    if (next && next.trim() && next.trim() !== path) renameFolder.mutate({ old: path, new: next.trim() })
  }

  // --- item mutations ------------------------------------------------------ //

  const addItem = useMutation({
    mutationFn: (payload: { component_id?: string; item_name?: string; quantity: number }) =>
      apiFetch<{ item: ListItem }>(`/api/v1/store/list/${listId}/add/`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      setNewComponent(null)
      setNewText("")
      setNewQuantity("1")
      refresh()
    },
    onError,
  })

  const patchItem = useMutation({
    mutationFn: ({ id, ...payload }: { id: string } & Partial<ListItem>) =>
      apiFetch<ListItem>(`/api/v1/store/purchase-request/${id}/`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData<{ results: ListItem[] } | ListItem[]>(listItemsKey(listId), (current) => {
        if (!current) return current
        const replace = (rows: ListItem[]) => rows.map((row) => (row.id === updated.id ? updated : row))
        return Array.isArray(current) ? replace(current) : { ...current, results: replace(current.results) }
      })
      queryClient.invalidateQueries({ queryKey: ITEM_LISTS_KEY })
    },
    onError,
  })

  const deleteItems = useMutation({
    mutationFn: (ids: string[]) =>
      Promise.all(ids.map((id) => apiFetch(`/api/v1/store/purchase-request/${id}/`, { method: "DELETE" }))),
    onSuccess: () => {
      setSelection(new Set())
      refresh()
    },
    onError,
  })

  const moveItems = useMutation({
    mutationFn: (target: string) =>
      apiFetch<{ moved: number }>("/api/v1/store/list/move-items/", {
        method: "POST",
        body: JSON.stringify({ item_ids: [...selection], target_list: target }),
      }),
    onSuccess: (data) => {
      toast.success(`Moved ${data.moved} item${data.moved === 1 ? "" : "s"}`)
      setBulk(null)
      setSelection(new Set())
      refresh()
    },
    onError,
  })

  const toPurchase = useMutation({
    mutationFn: (payload: { supplier_id?: string; purchase_id?: string }) =>
      apiFetch<{ purchase_id: string; linked: number }>("/api/v1/store/list/to-purchase/", {
        method: "POST",
        body: JSON.stringify({ item_ids: [...selection], ...payload }),
      }),
    onSuccess: (data) => {
      setBulk(null)
      setSelection(new Set())
      refresh()
      queryClient.invalidateQueries({ queryKey: ["purchases"] })
      toast.success(`${data.linked} item${data.linked === 1 ? "" : "s"} put into the purchase`, {
        action: { label: "Open", onClick: () => navigate(`/store/purchase/${data.purchase_id}`) },
      })
    },
    onError,
  })

  const toTransfer = useMutation({
    mutationFn: (payload: { source_warehouse: string; target_location: string }) =>
      apiFetch<{ transfer_ids: string[] }>("/api/v1/store/list/to-transfer/", {
        method: "POST",
        body: JSON.stringify({ item_ids: [...selection], ...payload }),
      }),
    onSuccess: (data) => {
      setBulk(null)
      setSelection(new Set())
      refresh()
      toast.success(`${data.transfer_ids.length} transfer request${data.transfer_ids.length === 1 ? "" : "s"} created`, {
        action: { label: "Open", onClick: () => navigate("/store/transfer") },
      })
    },
    onError,
  })

  // --- barcode scanner (the app-wide scanner framework) --------------------- //

  const itemsRef = useRef(items)
  itemsRef.current = items

  const handleScan = useCallback(
    async (text: string, source?: ScanSourceContext) => {
      if (!listId) return
      try {
        const response = await apiFetch<IdentifierResponse>("/api/v1/core/identifier/", {
          method: "POST",
          body: JSON.stringify({
            codeReader: "barcode",
            scanDateTime: new Date().toISOString(),
            data: text.trim(),
            q: null,
            parsedData: {},
            stationId: source?.stationId ?? null,
            agentId: source?.agentId ?? null,
            deviceId: source?.deviceId ?? null,
          }),
        })
        const match = response?.result?.find((entry) => entry.type === "component" || entry.type === "packet")
        let componentId: string | null = null
        if (match?.type === "component") componentId = match.id ?? null
        if (match?.type === "packet" && match.id) {
          const packet = await apiFetch<{ component?: { id: string } | string | null }>(`/api/v1/store/packet/${match.id}/`)
          componentId = typeof packet.component === "string" ? packet.component : packet.component?.id ?? null
        }
        if (!componentId) {
          playAlertTone()
          toast.error("The code is not a component or a packet.")
          return
        }
        if (scanMode === "add") {
          await addItem.mutateAsync({ component_id: componentId, quantity: 1 })
          playSuccessTone()
          return
        }
        const row = itemsRef.current.find((entry) => entry.component_id === componentId && !entry.checked)
          ?? itemsRef.current.find((entry) => entry.component_id === componentId)
        if (!row) {
          playAlertTone()
          toast.error("This component is not on the list.")
          return
        }
        if (row.checked) {
          playAlertTone()
          toast.info(`${row.component_name} is already checked.`)
          return
        }
        await patchItem.mutateAsync({ id: row.id, checked: true })
        playSuccessTone()
        toast.success(`Checked ${row.component_name}`)
      } catch (error) {
        playAlertTone()
        toast.error((error as Error).message || "Scan failed.")
      }
    },
    [listId, scanMode, addItem, patchItem],
  )

  useEffect(() => {
    if (scanMode === "off" || !editable) return
    setScannerCapture((text, source) => {
      void handleScan(text, source)
    })
    return () => setScannerCapture(null)
  }, [scanMode, editable, handleScan])

  // --- render -------------------------------------------------------------- //

  const allSelected = items.length > 0 && items.every((item) => selection.has(item.id))
  const toggleAll = () => setSelection(allSelected ? new Set() : new Set(items.map((item) => item.id)))
  const toggleOne = (id: string) =>
    setSelection((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const submitNewItem = () => {
    const quantity = Math.max(1, Number(newQuantity) || 1)
    if (newComponent) addItem.mutate({ component_id: newComponent, quantity })
    else if (newText.trim()) addItem.mutate({ item_name: newText.trim(), quantity })
  }

  const doneCount = items.filter((item) => item.checked || stateOf(list ?? undefined, item.state)?.done).length
  const currentFolder = list?.name.includes("/") ? `${list.name.slice(0, list.name.lastIndexOf("/"))}/` : ""

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 lg:flex-row">
      <aside className="flex w-full shrink-0 flex-col gap-2 lg:w-72">
        <div className="flex items-center gap-2">
          <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search lists…" className="h-8" />
          <Button size="sm" className="h-8" onClick={() => setSettingsOpen("new")}>
            <Plus className="mr-1 h-3.5 w-3.5" />
            New
          </Button>
        </div>
        <label className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
          <Switch checked={showArchived} onCheckedChange={setShowArchived} />
          Show archived
        </label>
        <div className="min-h-0 flex-1 overflow-y-auto rounded-md border p-1">
          {listsLoading ? (
            <div className="space-y-1 p-1">
              <Skeleton className="h-6 w-full" />
              <Skeleton className="h-6 w-2/3" />
            </div>
          ) : tree.length ? (
            <ListTree
              nodes={tree}
              selectedId={listId}
              onSelect={(id) => navigate(`/store/list/${id}`)}
              onRenameFolder={handleRenameFolder}
            />
          ) : (
            <p className="p-2 text-xs text-muted-foreground">No lists.</p>
          )}
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col gap-3">
        {!list ? (
          <Skeleton className="h-10 w-1/2" />
        ) : (
          <>
            <header className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs text-muted-foreground">{currentFolder || "\u00a0"}</div>
                <h1 className="flex items-center gap-2 text-xl font-semibold">
                  <span className="truncate">{list.name.split("/").pop()}</span>
                  {list.is_default && <Star className="h-4 w-4 fill-amber-400 text-amber-400" aria-label="Default list" />}
                  {list.visibility === "private" ? (
                    <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
                      <Lock className="h-3 w-3" /> Private
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
                      <Users className="h-3 w-3" /> Shared
                    </span>
                  )}
                  {list.counts_as_demand && (
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-normal text-amber-900 dark:bg-amber-900/40 dark:text-amber-100">
                      Purchase demand
                    </span>
                  )}
                  {list.archived_at && (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-normal">Archived</span>
                  )}
                </h1>
                <p className="text-xs text-muted-foreground">
                  {list.description ? `${list.description} · ` : ""}
                  {items.length} item{items.length === 1 ? "" : "s"}, {doneCount} done
                  {list.owner_name ? ` · owner ${list.owner_name}` : ""}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {editable && (
                  <div className="inline-flex items-center rounded-md border p-0.5 text-xs" title="What a barcode scan does on this page">
                    <ScanLine className="mx-1 h-3.5 w-3.5 text-muted-foreground" />
                    {(["off", "add", "check"] as ScanMode[]).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setScanMode(mode)}
                        className={cn(
                          "rounded px-2 py-1",
                          scanMode === mode ? "bg-primary text-primary-foreground" : "hover:bg-muted",
                        )}
                      >
                        {mode === "off" ? "Scan off" : mode === "add" ? "Scan adds" : "Scan checks"}
                      </button>
                    ))}
                  </div>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="icon" className="h-8 w-8" aria-label="List actions">
                      <MoreHorizontal className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52">
                    <DropdownMenuItem disabled={!list.can_manage} onClick={() => setSettingsOpen("edit")}>
                      <Settings2 className="mr-2 h-4 w-4" /> Settings
                    </DropdownMenuItem>
                    {!list.is_system && (
                      <DropdownMenuItem
                        disabled={!list.can_manage}
                        onClick={() => listAction.mutate(list.visibility === "shared" ? "unshare" : "share")}
                      >
                        {list.visibility === "shared" ? <Lock className="mr-2 h-4 w-4" /> : <Users className="mr-2 h-4 w-4" />}
                        {list.visibility === "shared" ? "Make private" : "Share with everyone"}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem disabled={list.is_default || Boolean(list.archived_at)} onClick={() => listAction.mutate("set-default")}>
                      <Star className="mr-2 h-4 w-4" /> Set as my default
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => listAction.mutate("duplicate")}>
                      <Copy className="mr-2 h-4 w-4" /> Duplicate
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {!list.is_system && (
                      <DropdownMenuItem
                        disabled={!list.can_manage}
                        onClick={() => listAction.mutate(list.archived_at ? "unarchive" : "archive")}
                      >
                        {list.archived_at ? <ArchiveRestore className="mr-2 h-4 w-4" /> : <Archive className="mr-2 h-4 w-4" />}
                        {list.archived_at ? "Unarchive" : "Archive"}
                      </DropdownMenuItem>
                    )}
                    {!list.is_system && (
                      <DropdownMenuItem
                        disabled={!list.can_manage}
                        className="text-destructive"
                        onClick={() => {
                          if (window.confirm(`Delete list "${list.name}" and its items?`)) listAction.mutate("delete")
                        }}
                      >
                        <Trash2 className="mr-2 h-4 w-4" /> Delete
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </header>

            {editable && (
              <form
                className="flex flex-wrap items-center gap-2 rounded-md border p-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  submitNewItem()
                }}
              >
                <div className="min-w-[240px] flex-1">
                  <ComponentAsyncSelect
                    value={newComponent}
                    onChange={(value) => {
                      setNewComponent(value || null)
                      if (value) setNewText("")
                    }}
                    placeholder="Add a component…"
                  />
                </div>
                <Input
                  value={newText}
                  onChange={(event) => {
                    setNewText(event.target.value)
                    if (event.target.value) setNewComponent(null)
                  }}
                  placeholder="…or a free-text item"
                  className="h-9 w-56"
                />
                <Input
                  value={newQuantity}
                  onChange={(event) => setNewQuantity(event.target.value)}
                  type="number"
                  min={1}
                  className="h-9 w-20"
                  aria-label="Quantity"
                />
                <Button type="submit" size="sm" className="h-9" disabled={addItem.isPending || (!newComponent && !newText.trim())}>
                  <ListPlus className="mr-1 h-4 w-4" /> Add
                </Button>
              </form>
            )}

            {selection.size > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/60 px-3 py-2 text-sm">
                <span className="font-medium">{selection.size} selected</span>
                <Button size="sm" variant="outline" className="h-7" disabled={!editable} onClick={() => setBulk("move")}>
                  <MoveRight className="mr-1 h-3.5 w-3.5" /> Move to list
                </Button>
                {canOperate && (
                  <Button size="sm" variant="outline" className="h-7" disabled={!editable} onClick={() => setBulk("purchase")}>
                    <ShoppingCart className="mr-1 h-3.5 w-3.5" /> Create purchase
                  </Button>
                )}
                {canOperate && (
                  <Button size="sm" variant="outline" className="h-7" disabled={!editable} onClick={() => setBulk("transfer")}>
                    <ArrowRightLeft className="mr-1 h-3.5 w-3.5" /> Transfer
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-destructive"
                  disabled={!editable || deleteItems.isPending}
                  onClick={() => {
                    if (window.confirm(`Remove ${selection.size} item(s) from the list?`)) deleteItems.mutate([...selection])
                  }}
                >
                  <Trash2 className="mr-1 h-3.5 w-3.5" /> Remove
                </Button>
                <Button size="sm" variant="ghost" className="ml-auto h-7" onClick={() => setSelection(new Set())}>
                  Clear
                </Button>
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-auto rounded-md border">
              <Table className="table-fixed">
                <TableHeader>
                  <TableRow className="[&>th]:h-9 [&>th]:px-2">
                    <TableHead className="w-9">
                      <Checkbox checked={allSelected} onCheckedChange={toggleAll} aria-label="Select all" />
                    </TableHead>
                    <TableHead className="w-12" title="Done">Done</TableHead>
                    <TableHead className="w-[28%]">Item</TableHead>
                    <TableHead className="w-20 text-right">Qty</TableHead>
                    <TableHead>Note</TableHead>
                    {list.states.length > 0 && <TableHead className="w-32">State</TableHead>}
                    <TableHead className="w-10" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {itemsLoading ? (
                    <TableRow>
                      <TableCell colSpan={7}>
                        <Skeleton className="h-6 w-full" />
                      </TableCell>
                    </TableRow>
                  ) : items.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                        The list is empty.
                      </TableCell>
                    </TableRow>
                  ) : (
                    items.map((item) => (
                      <ItemRow
                        key={item.id}
                        item={item}
                        list={list}
                        editable={editable}
                        selected={selection.has(item.id)}
                        onSelect={() => toggleOne(item.id)}
                        onPatch={(payload) => patchItem.mutate({ id: item.id, ...payload })}
                        onHistory={() => setDetailItemId(item.id)}
                        homeLocationName={homeLocation?.name ?? null}
                      />
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </main>

      <ListSettingsDialog
        open={settingsOpen !== null}
        onOpenChange={(open) => !open && setSettingsOpen(null)}
        list={settingsOpen === "edit" ? list : null}
        initialName={settingsOpen === "new" ? currentFolder : undefined}
        pending={saveList.isPending}
        onSubmit={(values) => saveList.mutate(values)}
      />
      <MoveItemsDialog
        open={bulk === "move"}
        onOpenChange={(open) => !open && setBulk(null)}
        count={selection.size}
        pending={moveItems.isPending}
        lists={lists}
        currentListId={listId}
        onSubmit={(target) => moveItems.mutate(target)}
      />
      <ToPurchaseDialog
        open={bulk === "purchase"}
        onOpenChange={(open) => !open && setBulk(null)}
        count={selection.size}
        pending={toPurchase.isPending}
        onSubmit={(payload) => toPurchase.mutate(payload)}
      />
      <ToTransferDialog
        open={bulk === "transfer"}
        onOpenChange={(open) => !open && setBulk(null)}
        count={selection.size}
        pending={toTransfer.isPending}
        onSubmit={(payload) => toTransfer.mutate(payload)}
      />
      <ItemDetailSheet
        item={detailItem}
        editable={editable}
        onOpenChange={(open) => !open && setDetailItemId(null)}
        onPatch={(payload) => detailItem && patchItem.mutate({ id: detailItem.id, ...payload })}
      />
    </div>
  )
}

interface ItemRowProps {
  homeLocationName: string | null
  item: ListItem
  list: ItemList
  editable: boolean
  selected: boolean
  onSelect: () => void
  onPatch: (payload: Partial<ListItem>) => void
  onHistory: () => void
}

function ItemRow({ item, list, editable, selected, onSelect, onPatch, onHistory, homeLocationName }: ItemRowProps) {
  const [quantity, setQuantity] = useState(String(item.quantity))
  const [note, setNote] = useState(item.description)
  useEffect(() => setQuantity(String(item.quantity)), [item.quantity])
  useEffect(() => setNote(item.description), [item.description])

  const state = stateOf(list, item.state)
  const done = item.checked || Boolean(state?.done)

  return (
    <TableRow
      data-state={selected ? "selected" : undefined}
      className={cn("[&>td]:h-auto [&>td]:px-2 [&>td]:py-1 [&>td]:align-top", done && "text-muted-foreground")}
    >
      <TableCell className="pt-2">
        <Checkbox checked={selected} onCheckedChange={onSelect} aria-label="Select item" />
      </TableCell>
      <TableCell className="pt-2">
        <Checkbox
          checked={item.checked}
          disabled={!editable}
          onCheckedChange={(checked) => onPatch({ checked: checked === true })}
          aria-label="Done"
        />
      </TableCell>
      <TableCell>
        <div className="flex min-w-0 items-center gap-1">
          {item.component_id ? (
            <>
              <ComponentInfoPopover component={{ id: item.component_id, name: item.component_name || "" }}>
                <button
                  type="button"
                  className={cn("min-w-0 truncate text-left font-medium hover:underline", done && "line-through")}
                  title={item.component_name || undefined}
                >
                  {item.component_name}
                </button>
              </ComponentInfoPopover>
              <StockLocationsPopover
                componentId={item.component_id}
                quantity={homeLocationName ? item.home_stock_quantity : item.stock_quantity}
                quantityLabel={homeLocationName ? `in ${homeLocationName}` : "in stock"}
              />
            </>
          ) : (
            <span className={cn("truncate py-1 font-medium", done && "line-through")} title={item.item_name || undefined}>
              {item.item_name}
            </span>
          )}
        </div>
        {item.target_location_name && (
          <div className="truncate text-[11px] text-muted-foreground">→ {item.target_location_name}</div>
        )}
      </TableCell>
      <TableCell className="text-right">
        <input
          value={quantity}
          disabled={!editable}
          type="number"
          min={1}
          aria-label="Quantity"
          className={cn(INLINE_FIELD, "text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none")}
          onChange={(event) => setQuantity(event.target.value)}
          onBlur={() => {
            const value = Math.max(1, Number(quantity) || 1)
            if (value !== item.quantity) onPatch({ quantity: value })
            else setQuantity(String(item.quantity))
          }}
          onKeyDown={(event) => event.key === "Enter" && (event.target as HTMLInputElement).blur()}
        />
      </TableCell>
      <TableCell>
        <InlineNote
          value={note}
          disabled={!editable}
          onChange={setNote}
          onCommit={() => note !== item.description && onPatch({ description: note })}
        />
      </TableCell>
      {list.states.length > 0 && (
        <TableCell>
          <select
            value={item.state}
            disabled={!editable}
            onChange={(event) => onPatch({ state: event.target.value })}
            className={cn(
              "h-7 w-full cursor-pointer appearance-none rounded px-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring",
              stateColorClass[state?.color || "gray"] ?? stateColorClass.gray,
            )}
          >
            {!state && <option value="">—</option>}
            {list.states.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
        </TableCell>
      )}
      <TableCell>
        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onHistory} aria-label="Details and history">
          <History className="h-3.5 w-3.5" />
        </Button>
      </TableCell>
    </TableRow>
  )
}

/** Borderless cell field: looks like text, edits in place on click. */
const INLINE_FIELD =
  "h-7 w-full rounded bg-transparent px-1 outline-none placeholder:text-muted-foreground/50 hover:bg-muted/50 focus:bg-muted/60 disabled:cursor-default disabled:hover:bg-transparent"

/** Note that wraps and grows with its text, saved on blur; Enter saves, Shift+Enter adds a line. */
function InlineNote({
  value,
  disabled,
  onChange,
  onCommit,
}: {
  value: string
  disabled: boolean
  onChange: (value: string) => void
  onCommit: () => void
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    element.style.height = "auto"
    element.style.height = `${element.scrollHeight}px`
  }, [value])
  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      disabled={disabled}
      placeholder={disabled ? "" : "Add a note…"}
      aria-label="Note"
      className={cn(INLINE_FIELD, "block min-h-7 resize-none overflow-hidden py-1 leading-5")}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onCommit}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault()
          event.currentTarget.blur()
        }
      }}
    />
  )
}

/** Old Requests URLs: `/store/purchase-requests` → the Requests list, `/store/purchase-requests/<id>` → that item. */
export function LegacyRequestRedirect() {
  const { id } = useParams<{ id: string }>()
  const { data, isError } = useQuery<ListItem>({
    queryKey: ["purchase-request", id],
    queryFn: () => apiFetch<ListItem>(`/api/v1/store/purchase-request/${id}/`),
    enabled: Boolean(id),
    retry: false,
  })
  if (!id || isError) return <Navigate to="/store/list/requests" replace />
  if (!data) return <Skeleton className="m-4 h-10 w-1/2" />
  return <Navigate to={`/store/list/${data.list_id}?item=${data.id}`} replace />
}
