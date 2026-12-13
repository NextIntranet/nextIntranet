import { useEffect, useMemo, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { toast } from "sonner"
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  CircleSlash,
  FileText,
  MessageSquareText,
  RotateCcw,
  ShoppingCart,
  Trash2,
  XCircle,
} from "lucide-react"

import { GuideMarkdown } from "@/components/assembly/GuideMarkdown"
import { StatusPill } from "@/components/assembly/AssemblyGuidesCard"
import { usePdfViewer } from "@/components/pdf/PdfViewer"
import { OutputForm, OutputList } from "@/components/assembly/ProductOutputPanel"
import {
  RUN_STATUS_LABEL,
  apiErrorMessage,
  type AssemblyRun,
  type RunPart,
  type RunStep,
} from "@/components/assembly/types"
import { useWarehouseOptions } from "@/components/ReservationSheet"
import { NotesPanel } from "@/components/notes/NotesPanel"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { guideListPath, guidePath } from "@/lib/productionPaths"

type PacketOption = {
  id: string
  count?: string | number | null
  is_active?: boolean
  location?: { full_path?: string; name?: string } | null
}

type PartChoice = { packet: string; qty: string }

const STEP_STATUS_LABEL = { pending: "To do", done: "Done", skipped: "Skipped" } as const

function fmt(value: number | string | null | undefined) {
  const n = Number(value ?? 0)
  return Number.isInteger(n) ? String(n) : n.toLocaleString(undefined, { maximumFractionDigits: 3 })
}

function PacketPicker({ part, value, onChange }: { part: RunPart; value: string; onChange: (id: string) => void }) {
  const { data } = useQuery<PacketOption[] | { results: PacketOption[] }>({
    queryKey: ["assembly-part-packets", part.component],
    queryFn: () => apiFetch(`/api/v1/store/packet/?page_size=200&component=${part.component}`),
    enabled: !!part.component,
    staleTime: 30_000,
  })
  const packets = (Array.isArray(data) ? data : data?.results || []).filter((p) => p.is_active !== false)
  return (
    <select
      className="h-8 w-full min-w-[160px] rounded-md border border-input bg-background px-2 text-xs"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">Oldest packet with stock</option>
      {packets.map((packet) => (
        <option key={packet.id} value={packet.id}>
          {fmt(packet.count)} pcs · {packet.location?.full_path || packet.location?.name || "no location"}
        </option>
      ))}
    </select>
  )
}

function MaterialCard({ run, closed, onChange }: { run: AssemblyRun; closed: boolean; onChange: () => void }) {
  const queryClient = useQueryClient()
  const warehouses = useWarehouseOptions()
  const [warehouse, setWarehouse] = useState("")
  const warehouseId = warehouse || run.stock_warehouse || warehouses[0]?.id || ""
  const post = useMutation({
    mutationFn: ({ kind, body }: { kind: "reserve" | "unreserve" | "request-missing"; body?: object }) =>
      apiFetch<{ requested?: number }>(`/api/v1/production/assembly-runs/${run.id}/${kind}/`, {
        method: "POST",
        body: JSON.stringify(body || {}),
      }),
    onSuccess: (result, { kind }) => {
      onChange()
      if (kind === "request-missing") {
        queryClient.invalidateQueries({ queryKey: ["purchase-requests"] })
        toast.success(result.requested ? `Requested ${result.requested} parts.` : "Nothing left to request.")
      } else toast.success(kind === "reserve" ? "Parts reserved." : "Reservation released.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Unable to update the material.")),
  })
  if (!run.materials.length) return null

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Material</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="py-1 font-normal">Part</th>
              <th className="py-1 text-right font-normal">Required</th>
              <th className="py-1 text-right font-normal">Taken</th>
              <th className="py-1 text-right font-normal">Available</th>
            </tr>
          </thead>
          <tbody>
            {run.materials.map((row) => (
              <tr key={row.component} className={cn("border-t", row.missing > 0 && !closed && "text-destructive")}>
                <td className="py-1">{row.component_name}</td>
                <td className="py-1 text-right tabular-nums">{fmt(row.required)}</td>
                <td className="py-1 text-right tabular-nums">{fmt(row.consumed)}</td>
                <td className="py-1 text-right tabular-nums">
                  {fmt(row.available)}
                  {row.missing > 0 && !closed ? ` (missing ${fmt(row.missing)})` : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!closed ? (
          <div className="flex flex-wrap items-center gap-2">
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-sm"
              value={warehouseId}
              disabled={!!run.reserved_at}
              onChange={(event) => setWarehouse(event.target.value)}
            >
              {warehouses.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.full_path}
                </option>
              ))}
            </select>
            {run.reserved_at ? (
              <Button variant="outline" size="sm" onClick={() => post.mutate({ kind: "unreserve" })} disabled={post.isPending}>
                Unreserve
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => post.mutate({ kind: "reserve", body: { warehouse: warehouseId } })}
                disabled={post.isPending || !warehouseId}
                title="Hold the parts of the steps still to do in this warehouse"
              >
                Reserve
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => post.mutate({ kind: "request-missing" })} disabled={post.isPending}>
              <ShoppingCart className="mr-1.5 h-3.5 w-3.5" />
              Request missing parts
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}

function StepCard({
  run,
  step,
  open,
  current,
  onToggle,
}: {
  run: AssemblyRun
  step: RunStep
  open: boolean
  current: boolean
  onToggle: () => void
}) {
  const queryClient = useQueryClient()
  const closed = run.status === "finished" || run.status === "cancelled"
  const [choices, setChoices] = useState<Record<string, PartChoice>>({})
  const [showNotes, setShowNotes] = useState(false)

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["assembly-run", run.id] })
  const act = useMutation({
    mutationFn: (kind: "complete" | "skip" | "reopen") =>
      apiFetch(`/api/v1/production/assembly-steps/${step.id}/${kind}/`, {
        method: "POST",
        body: JSON.stringify(
          kind === "complete"
            ? {
                parts: Object.fromEntries(
                  Object.entries(choices).map(([id, choice]) => [
                    id,
                    { packet: choice.packet || undefined, qty: choice.qty === "" ? undefined : Number(choice.qty) },
                  ]),
                ),
              }
            : {},
        ),
      }),
    onSuccess: (_data, kind) => {
      refresh()
      setChoices({})
      if (kind === "complete") toast.success(`Step ${step.position} done.`)
      if (kind === "reopen") toast.success("Step reopened; its parts went back to stock.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Unable to update the step.")),
  })

  const partsForMarkdown = useMemo(
    () => step.parts.map((part) => ({ componentId: part.component, name: part.component_name })),
    [step.parts],
  )

  return (
    <li
      id={`step-${step.position}`}
      className={cn(
        "rounded-lg border bg-card",
        current ? "border-primary shadow-sm" : "border-border/70",
        step.status !== "pending" && "opacity-90",
      )}
    >
      <button type="button" onClick={onToggle} className="flex w-full items-center gap-3 px-4 py-3 text-left">
        <span
          className={cn(
            "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold",
            step.status === "done"
              ? "bg-emerald-500 text-white"
              : step.status === "skipped"
                ? "bg-muted text-muted-foreground"
                : current
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-foreground",
          )}
        >
          {step.status === "done" ? <Check className="h-4 w-4" /> : step.position}
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn("block font-semibold", step.status === "skipped" && "line-through")}>{step.title}</span>
          {step.completed_at ? (
            <span className="block text-xs text-muted-foreground">
              {STEP_STATUS_LABEL[step.status]} {new Date(step.completed_at).toLocaleString()}
              {step.completed_by_name ? ` · ${step.completed_by_name}` : ""}
            </span>
          ) : null}
        </span>
        {step.parts.length ? (
          <span className="hidden text-xs text-muted-foreground sm:inline">{step.parts.length} {step.parts.length === 1 ? "part" : "parts"}</span>
        ) : null}
        {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
      </button>

      {open ? (
        <div className="space-y-4 border-t border-border/60 px-4 py-4">
          <GuideMarkdown content={step.body} files={run.files} parts={partsForMarkdown} multiplier={run.qty} />

          {step.parts.length > 0 ? (
            <div className="overflow-x-auto rounded-md border border-border/70">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">Part</th>
                    <th className="px-3 py-2 text-right font-medium">Needed</th>
                    <th className="px-3 py-2 text-left font-medium">{step.status === "pending" ? "Take from" : "Taken from"}</th>
                    <th className="px-3 py-2 text-right font-medium">{step.status === "pending" ? "Qty" : "Taken"}</th>
                  </tr>
                </thead>
                <tbody>
                  {step.parts.map((part) => {
                    const choice = choices[part.id] || { packet: "", qty: "" }
                    return (
                      <tr key={part.id} className="border-t border-border/60">
                        <td className="px-3 py-2">
                          {part.component ? (
                            <Link to={`/store/component/${part.component}`} className="text-primary hover:underline">
                              {part.component_name}
                            </Link>
                          ) : (
                            <span className="text-amber-700" title="Not found in the warehouse; nothing is taken from stock">
                              {part.ref} (not in warehouse)
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {fmt(part.qty_required)}
                          <span className="ml-1 text-xs text-muted-foreground">({fmt(part.qty_per_unit)}/unit)</span>
                        </td>
                        <td className="px-3 py-2">
                          {step.status === "pending" && part.component && !closed ? (
                            <PacketPicker
                              part={part}
                              value={choice.packet}
                              onChange={(packet) => setChoices({ ...choices, [part.id]: { ...choice, packet } })}
                            />
                          ) : part.packet ? (
                            <Link
                              to={`/store/component/${part.component}?packet=${part.packet}`}
                              className="text-primary hover:underline"
                            >
                              {part.packet_serial || "packet"}
                            </Link>
                          ) : (
                            <span className="text-muted-foreground">-</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {step.status === "pending" && part.component && !closed ? (
                            <Input
                              className="ml-auto h-8 w-24 text-right"
                              type="number"
                              min={0}
                              step="any"
                              placeholder={fmt(part.qty_required)}
                              value={choice.qty}
                              onChange={(e) => setChoices({ ...choices, [part.id]: { ...choice, qty: e.target.value } })}
                            />
                          ) : (
                            <span className={part.qty_consumed ? "font-medium text-emerald-700" : "text-muted-foreground"}>
                              {fmt(part.qty_consumed)}
                            </span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            {step.status === "pending" ? (
              <>
                <Button onClick={() => act.mutate("complete")} disabled={closed || act.isPending}>
                  <Check className="mr-1.5 h-4 w-4" />
                  {step.parts.some((p) => p.component) ? "Done — take parts from stock" : "Mark done"}
                </Button>
                <Button variant="outline" onClick={() => act.mutate("skip")} disabled={closed || act.isPending}>
                  <CircleSlash className="mr-1.5 h-4 w-4" />
                  Skip
                </Button>
              </>
            ) : (
              <Button variant="outline" onClick={() => act.mutate("reopen")} disabled={closed || act.isPending}>
                <RotateCcw className="mr-1.5 h-4 w-4" />
                Reopen step
              </Button>
            )}
            <Button variant="ghost" onClick={() => setShowNotes((v) => !v)}>
              <MessageSquareText className="mr-1.5 h-4 w-4" />
              {showNotes ? "Hide notes" : "Notes & photos"}
            </Button>
          </div>
          {showNotes ? (
            <NotesPanel
              target="production.assembly_step"
              targetId={step.id}
              emptyText="No notes for this step yet. Record problems, measured values or photos of the result."
            />
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

export function AssemblyRunPage() {
  const { runId = "" } = useParams<{ runId: string }>()
  const navigate = useNavigate()
  const { viewPdf } = usePdfViewer()
  const queryClient = useQueryClient()
  const runKey = ["assembly-run", runId]
  const { data: run, isLoading } = useQuery<AssemblyRun>({
    queryKey: runKey,
    queryFn: () => apiFetch(`/api/v1/production/assembly-runs/${runId}/`),
    enabled: !!runId,
  })
  const [openSteps, setOpenSteps] = useState<Record<string, boolean>>({})
  const [header, setHeader] = useState({ name: "", qty: "1" })

  useEffect(() => {
    if (run) setHeader({ name: run.name, qty: String(run.qty) })
  }, [run?.name, run?.qty]) // eslint-disable-line react-hooks/exhaustive-deps

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: runKey })
    if (run) queryClient.invalidateQueries({ queryKey: ["assembly-runs"] })
  }

  const updateRun = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      apiFetch(`/api/v1/production/assembly-runs/${runId}/`, { method: "PATCH", body: JSON.stringify(payload) }),
    onSuccess: () => {
      invalidate()
      toast.success("Build updated.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Unable to update the build.")),
  })

  const runAction = useMutation({
    mutationFn: ({ kind, body }: { kind: "finish" | "cancel" | "reopen"; body?: Record<string, unknown> }) =>
      apiFetch(`/api/v1/production/assembly-runs/${runId}/${kind}/`, {
        method: "POST",
        body: JSON.stringify(body || {}),
      }),
    onSuccess: (_data, { kind }) => {
      invalidate()
      toast.success(
        kind === "finish" ? "Build finished." : kind === "cancel" ? "Build cancelled." : "Build reopened.",
      )
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Unable to update the build.")),
  })

  const removeRun = useMutation({
    mutationFn: () => apiFetch(`/api/v1/production/assembly-runs/${runId}/`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["assembly-runs"] })
      navigate(guideListPath(run?.production))
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Unable to delete the build.")),
  })

  if (isLoading || !run) {
    return (
      <div className="space-y-4 p-4">
        <Skeleton className="h-10 w-1/3" />
        <Skeleton className="h-96 w-full" />
      </div>
    )
  }

  const closed = run.status === "finished" || run.status === "cancelled"
  const currentStep = run.steps.find((step) => step.status === "pending")
  const completed = run.steps.filter((step) => step.status !== "pending").length
  const pct = run.steps.length ? Math.round((completed / run.steps.length) * 100) : 0
  const anyConsumed = run.steps.some((step) => step.parts.some((part) => part.qty_consumed > 0))
  const isOpen = (step: RunStep) => openSteps[step.id] ?? step.id === currentStep?.id

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to={guideListPath(run.production)}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          Assembly guides · {run.production_name}
        </Link>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => viewPdf({ title: `Traveler - ${run.name}`, path: `/api/v1/production/assembly-runs/${run.id}/traveler/` })}
          >
            <FileText className="mr-1 h-4 w-4" />
            Traveler PDF
          </Button>
          {closed ? (
            <Button variant="outline" size="sm" onClick={() => runAction.mutate({ kind: "reopen" })}>
              <RotateCcw className="mr-1 h-4 w-4" />
              Reopen build
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (window.confirm("Cancel this build? Parts already taken stay taken; reopen steps first to return them."))
                  runAction.mutate({ kind: "cancel" })
              }}
            >
              <XCircle className="mr-1 h-4 w-4" />
              Cancel build
            </Button>
          )}
          {!anyConsumed && run.outputs.every((o) => o.reverted_at) ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (window.confirm("Delete this build?")) removeRun.mutate()
              }}
            >
              <Trash2 className="mr-1 h-4 w-4" />
              Delete
            </Button>
          ) : null}
        </div>
      </div>

      <Card>
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-3">
            <Input
              className="h-9 max-w-md text-base font-semibold"
              value={header.name}
              disabled={closed}
              onChange={(e) => setHeader({ ...header, name: e.target.value })}
            />
            <span className="flex items-center gap-1 text-sm text-muted-foreground">
              Units
              <Input
                className="h-9 w-20"
                type="number"
                min={1}
                value={header.qty}
                disabled={closed || anyConsumed}
                title={anyConsumed ? "Reopen the steps that took parts to change the quantity" : undefined}
                onChange={(e) => setHeader({ ...header, qty: e.target.value })}
              />
            </span>
            {header.name !== run.name || Number(header.qty) !== run.qty ? (
              <Button
                size="sm"
                onClick={() => updateRun.mutate({ name: header.name, qty: Number(header.qty) || 1 })}
                disabled={updateRun.isPending}
              >
                Save
              </Button>
            ) : null}
            <StatusPill status={run.status} label={RUN_STATUS_LABEL[run.status]} />
          </div>
          <p className="text-sm text-muted-foreground">
            Guide{" "}
            <Link to={guidePath(run.guide)} className="text-primary hover:underline">
              {run.guide_name}
            </Link>
            {run.guide_version ? ` ${run.guide_version}` : ""} (as it was when the build started)
            {run.started_at ? ` · started ${new Date(run.started_at).toLocaleString()}` : ""}
            {run.finished_at ? ` · finished ${new Date(run.finished_at).toLocaleString()}` : ""}
            {run.finished_by_name ? ` by ${run.finished_by_name}` : ""}
          </p>
          <div className="flex items-center gap-3">
            <span className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
              <span className="block h-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
            </span>
            <span className="text-sm text-muted-foreground">
              {completed}/{run.steps.length} steps
            </span>
          </div>
          {run.intro ? <GuideMarkdown content={run.intro} files={run.files} /> : null}
        </CardContent>
      </Card>

      <MaterialCard run={run} closed={closed} onChange={invalidate} />

      <ol className="space-y-3">
        {run.steps.map((step) => (
          <StepCard
            key={step.id}
            run={run}
            step={step}
            current={step.id === currentStep?.id && !closed}
            open={isOpen(step)}
            onToggle={() => setOpenSteps({ ...openSteps, [step.id]: !isOpen(step) })}
          />
        ))}
      </ol>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Finished product</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <OutputList outputs={run.outputs} invalidateKeys={[runKey]} />
          {!closed ? (
            <>
              <p className="text-sm text-muted-foreground">
                Finishing books the built units into the warehouse as a new packet of the product item, priced at
                the material taken by this build plus the product's labour cost, if set.
                {currentStep ? " Some steps are still to do." : ""}
              </p>
              <OutputForm
                defaultComponent={run.output_component}
                defaultLocation={run.output_location}
                defaultQuantity={run.qty}
                submitLabel="Finish and book into warehouse"
                pending={runAction.isPending}
                onSubmit={(values) => {
                  if (currentStep && !window.confirm("Some steps are not done. Finish anyway?")) return
                  runAction.mutate({
                    kind: "finish",
                    body: {
                      component: values.component,
                      location: values.location,
                      quantity: Number(values.quantity),
                      note: values.note,
                    },
                  })
                }}
              >
                <Button
                  variant="ghost"
                  onClick={() => {
                    if (window.confirm("Finish without booking anything into the warehouse?"))
                      runAction.mutate({ kind: "finish", body: { stock: false } })
                  }}
                  disabled={runAction.isPending}
                >
                  Finish without stocking
                </Button>
              </OutputForm>
            </>
          ) : run.outputs.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing was booked into the warehouse.</p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Build notes</CardTitle>
        </CardHeader>
        <CardContent>
          <NotesPanel target="production.assembly_run" targetId={run.id} />
        </CardContent>
      </Card>
    </div>
  )
}
