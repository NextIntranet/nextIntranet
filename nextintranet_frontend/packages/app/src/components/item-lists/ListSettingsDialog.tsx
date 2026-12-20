import { useEffect, useState } from "react"
import { Plus, Trash2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"

import { STATE_COLORS, stateColorClass, type ItemList, type ListState } from "./types"

export interface ListSettingsValues {
  name: string
  description: string
  visibility: "private" | "shared"
  states: ListState[]
  default_state: string
  counts_as_demand: boolean
}

const PRESETS: Record<string, { label: string; states: ListState[] }> = {
  none: { label: "No states", states: [] },
  purchase: {
    label: "Purchase",
    states: [
      { key: "requested", label: "Requested", color: "amber" },
      { key: "approved", label: "Approved", color: "green" },
      { key: "rejected", label: "Rejected", color: "red", done: true },
    ],
  },
  transfer: {
    label: "Transfer",
    states: [
      { key: "prepared", label: "Prepared", color: "gray" },
      { key: "picked", label: "Picked", color: "amber" },
      { key: "stocked", label: "Stocked", color: "green", done: true },
    ],
  },
}

const slug = (label: string) =>
  label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "") || "state"

interface ListSettingsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  list?: ItemList | null
  /** Prefill for a new list, e.g. the folder path the user is in. */
  initialName?: string
  pending?: boolean
  onSubmit: (values: ListSettingsValues) => void
}

export function ListSettingsDialog({ open, onOpenChange, list, initialName, pending, onSubmit }: ListSettingsDialogProps) {
  const [values, setValues] = useState<ListSettingsValues>({
    name: "",
    description: "",
    visibility: "private",
    states: [],
    default_state: "",
    counts_as_demand: false,
  })

  useEffect(() => {
    if (!open) return
    setValues({
      name: list?.name ?? initialName ?? "",
      description: list?.description ?? "",
      visibility: list?.visibility ?? "private",
      states: list?.states ?? [],
      default_state: list?.default_state ?? "",
      counts_as_demand: list?.counts_as_demand ?? false,
    })
  }, [open, list, initialName])

  const setState = (index: number, patch: Partial<ListState>) =>
    setValues((current) => ({
      ...current,
      states: current.states.map((state, i) => (i === index ? { ...state, ...patch } : state)),
    }))

  const addState = () =>
    setValues((current) => {
      const label = `State ${current.states.length + 1}`
      let key = slug(label)
      while (current.states.some((state) => state.key === key)) key = `${key}_`
      return { ...current, states: [...current.states, { key, label, color: "gray", done: false }] }
    })

  const removeState = (index: number) =>
    setValues((current) => {
      const removed = current.states[index]
      return {
        ...current,
        states: current.states.filter((_, i) => i !== index),
        default_state: current.default_state === removed?.key ? "" : current.default_state,
      }
    })

  const isNew = !list
  const isSystem = Boolean(list?.is_system)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{isNew ? "New list" : "List settings"}</DialogTitle>
          <DialogDescription>
            Use slashes in the name to place the list in folders, e.g. <code>SpaceDOS/Purchase</code>.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            onSubmit(values)
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="list-name">Name</Label>
            <Input
              id="list-name"
              autoFocus
              value={values.name}
              onChange={(event) => setValues({ ...values, name: event.target.value })}
              placeholder="Project/List"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="list-description">Description</Label>
            <Input
              id="list-description"
              value={values.description}
              onChange={(event) => setValues({ ...values, description: event.target.value })}
            />
          </div>
          <div className="flex items-center justify-between gap-4">
            <div>
              <Label>Shared with everyone</Label>
              <p className="text-xs text-muted-foreground">Private lists are visible only to you.</p>
            </div>
            <Switch
              checked={values.visibility === "shared"}
              disabled={isSystem}
              onCheckedChange={(checked) => setValues({ ...values, visibility: checked ? "shared" : "private" })}
            />
          </div>
          <div className="flex items-center justify-between gap-4">
            <div>
              <Label>Counts as purchase demand</Label>
              <p className="text-xs text-muted-foreground">
                Open items add to the component&apos;s requested quantity and show in purchases.
              </p>
            </div>
            <Switch
              checked={values.counts_as_demand}
              onCheckedChange={(checked) => setValues({ ...values, counts_as_demand: checked })}
            />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>States</Label>
              <div className="flex items-center gap-1">
                <span className="text-xs text-muted-foreground">Presets:</span>
                {Object.entries(PRESETS).map(([key, preset]) => (
                  <Button
                    key={key}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-6 px-2 text-xs"
                    onClick={() =>
                      setValues({
                        ...values,
                        states: preset.states,
                        default_state: preset.states[0]?.key ?? "",
                      })
                    }
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>
            </div>
            {values.states.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No states: items only have the checkbox.
              </p>
            )}
            {values.states.map((state, index) => (
              <div key={index} className="flex items-center gap-2">
                <Input
                  value={state.label}
                  className="h-8"
                  onChange={(event) => {
                    const label = event.target.value
                    // A new state follows its label; an existing key is kept so items keep their state.
                    const isSaved = list?.states.some((saved) => saved.key === state.key)
                    setState(index, isSaved ? { label } : { label, key: slug(label) })
                  }}
                />
                <select
                  className="h-8 rounded-md border bg-background px-1 text-xs"
                  value={state.color || "gray"}
                  onChange={(event) => setState(index, { color: event.target.value })}
                >
                  {STATE_COLORS.map((color) => (
                    <option key={color} value={color}>
                      {color}
                    </option>
                  ))}
                </select>
                <span className={cn("rounded px-1.5 py-0.5 text-[10px]", stateColorClass[state.color || "gray"])}>
                  {state.label || "…"}
                </span>
                <label className="flex items-center gap-1 text-xs" title="Items in this state count as done">
                  <input
                    type="checkbox"
                    checked={Boolean(state.done)}
                    onChange={(event) => setState(index, { done: event.target.checked })}
                  />
                  done
                </label>
                <label className="flex items-center gap-1 text-xs" title="New items start in this state">
                  <input
                    type="radio"
                    name="default-state"
                    checked={values.default_state === state.key}
                    onChange={() => setValues({ ...values, default_state: state.key })}
                  />
                  default
                </label>
                <Button type="button" variant="ghost" size="icon" className="h-7 w-7" onClick={() => removeState(index)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" className="h-7" onClick={addState}>
              <Plus className="mr-1 h-3.5 w-3.5" />
              Add state
            </Button>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !values.name.trim()}>
              {isNew ? "Create" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
