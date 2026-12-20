import { useState } from "react"
import { ChevronRight, Folder, Lock, ListChecks, Star, Users } from "lucide-react"

import { cn } from "@/lib/utils"

import type { ListTreeNode } from "./types"

interface ListTreeProps {
  nodes: ListTreeNode[]
  selectedId: string | null
  onSelect: (id: string) => void
  /** Rename a virtual folder (all lists under its path). */
  onRenameFolder?: (path: string) => void
}

export function ListTree({ nodes, selectedId, onSelect, onRenameFolder }: ListTreeProps) {
  return (
    <div className="space-y-0.5">
      {nodes.map((node) => (
        <ListTreeRow
          key={node.path}
          node={node}
          depth={0}
          selectedId={selectedId}
          onSelect={onSelect}
          onRenameFolder={onRenameFolder}
        />
      ))}
    </div>
  )
}

function containsSelected(node: ListTreeNode, selectedId: string | null): boolean {
  if (!selectedId) return false
  if (node.list?.id === selectedId) return true
  return node.children.some((child) => containsSelected(child, selectedId))
}

function ListTreeRow({
  node,
  depth,
  selectedId,
  onSelect,
  onRenameFolder,
}: {
  node: ListTreeNode
  depth: number
  selectedId: string | null
  onSelect: (id: string) => void
  onRenameFolder?: (path: string) => void
}) {
  const [open, setOpen] = useState(() => depth === 0 || containsSelected(node, selectedId))
  const hasChildren = node.children.length > 0
  const list = node.list
  const selected = list && list.id === selectedId

  return (
    <div>
      <div
        className={cn(
          "group flex items-center gap-1 rounded-md px-1.5 py-1 text-sm",
          selected ? "bg-accent text-accent-foreground" : "hover:bg-muted/60",
          list?.archived_at && "opacity-60",
        )}
        style={{ paddingLeft: depth * 14 + 6 }}
      >
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className={cn("text-muted-foreground", !hasChildren && "invisible")}
          aria-label={open ? "Collapse" : "Expand"}
        >
          <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-90")} />
        </button>
        {list ? (
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            onClick={() => onSelect(list.id)}
            title={list.name}
          >
            <ListChecks className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{node.label}</span>
            {list.is_default && <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" />}
            {list.visibility === "private" ? (
              <Lock className="h-3 w-3 shrink-0 text-muted-foreground" />
            ) : list.is_system ? (
              <Users className="h-3 w-3 shrink-0 text-muted-foreground" />
            ) : null}
            <span className="ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {list.open_count || ""}
            </span>
          </button>
        ) : (
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            onClick={() => setOpen((value) => !value)}
            onDoubleClick={() => onRenameFolder?.(node.path)}
            title={onRenameFolder ? `${node.path} (double-click to rename)` : node.path}
          >
            <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{node.label}</span>
          </button>
        )}
      </div>
      {hasChildren && open && (
        <div>
          {node.children.map((child) => (
            <ListTreeRow
              key={child.path}
              node={child}
              depth={depth + 1}
              selectedId={selectedId}
              onSelect={onSelect}
              onRenameFolder={onRenameFolder}
            />
          ))}
        </div>
      )}
    </div>
  )
}
