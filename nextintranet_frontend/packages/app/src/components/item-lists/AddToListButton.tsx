import { useMemo, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { ChevronDown, ClipboardPlus, ListChecks } from "lucide-react"
import { Link, useNavigate } from "react-router-dom"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

import { ITEM_LISTS_KEY, fetchItemLists, type ItemList, type ListItem } from "./types"

interface AddToListButtonProps {
  componentId: string
  quantity?: number
  className?: string
  compact?: boolean
}

interface AddResponse {
  list: { id: string; name: string }
  item: ListItem
}

/**
 * Split button like PrintActions: the main part adds the component to my default list,
 * the arrow picks any list I can edit.
 */
export function AddToListButton({ componentId, quantity = 1, className, compact }: AddToListButtonProps) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = useState(false)
  const [filter, setFilter] = useState("")

  const { data: lists = [] } = useQuery<ItemList[]>({
    queryKey: ITEM_LISTS_KEY,
    queryFn: () => fetchItemLists(),
    staleTime: 30_000,
    enabled: menuOpen,
  })

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    return lists.filter((list) => !needle || list.name.toLowerCase().includes(needle)).slice(0, 30)
  }, [lists, filter])

  const addMutation = useMutation({
    mutationFn: (listId: string) =>
      apiFetch<AddResponse>(`/api/v1/store/list/${listId}/add/`, {
        method: "POST",
        body: JSON.stringify({ component_id: componentId, quantity }),
      }),
    onSuccess: (data) => {
      toast.success(`Added to ${data.list.name} (${data.item.quantity} pcs)`, {
        action: { label: "Open", onClick: () => navigate(`/store/list/${data.list.id}`) },
      })
      queryClient.invalidateQueries({ queryKey: ITEM_LISTS_KEY })
      queryClient.invalidateQueries({ queryKey: ["item-list-items", data.list.id] })
      queryClient.invalidateQueries({ queryKey: ["purchase-requests"] })
    },
    onError: (error: Error) => toast.error(error.message || "Could not add to the list."),
  })

  const size = compact ? "h-7 w-7" : "h-8 w-8"

  return (
    <div className={cn("inline-flex items-center", className)}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="secondary"
            size="icon"
            className={cn("rounded-r-none", size)}
            onClick={() => addMutation.mutate("default")}
            disabled={addMutation.isPending}
            aria-label="Add to my default list"
          >
            <ClipboardPlus className="h-3.5 w-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Add to my default list</TooltipContent>
      </Tooltip>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="secondary"
            size="sm"
            className={cn("rounded-l-none border-l border-border px-0", size)}
            title="Add to a list"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-[260px]">
          <DropdownMenuLabel className="text-xs text-muted-foreground">Add to list</DropdownMenuLabel>
          <div className="px-2 pb-1">
            <Input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              onKeyDown={(event) => event.stopPropagation()}
              placeholder="Filter lists…"
              className="h-7 text-xs"
            />
          </div>
          <DropdownMenuSeparator />
          <div className="max-h-72 overflow-y-auto">
            {visible.map((list) => (
              <DropdownMenuItem
                key={list.id}
                onClick={() => addMutation.mutate(list.id)}
                className="flex items-center justify-between gap-2"
              >
                <span className="truncate" title={list.name}>{list.name}</span>
                <span className="shrink-0 text-[10px] text-muted-foreground">
                  {list.is_default ? "default" : list.visibility === "private" ? "private" : ""}
                </span>
              </DropdownMenuItem>
            ))}
            {!visible.length && (
              <DropdownMenuItem disabled className="text-xs">No lists</DropdownMenuItem>
            )}
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link to="/store/list">
              <ListChecks className="mr-1.5 h-3.5 w-3.5" />
              Manage lists
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
