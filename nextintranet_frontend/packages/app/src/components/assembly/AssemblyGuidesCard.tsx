import { useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { toast } from "sonner"
import { BookOpenText, FilePlus2, Play } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { cn } from "@/lib/utils"
import {
  GUIDE_STATUS_LABEL,
  RUN_STATUS_LABEL,
  apiErrorMessage,
  type AssemblyGuide,
  type AssemblyGuideListItem,
  type AssemblyRun,
  type AssemblyRunListItem,
} from "./types"
import { buildPath, guideListPath, guidePath } from "@/lib/productionPaths"

export const GUIDE_TEMPLATE = `Short description of what is being built and what you need at the bench.

## Check the printed parts
Remove supports and brim. Check that holes are clean.

![Printed part](file:part.stl)

## Insert the heat-set inserts
Press {{part:<component id> qty=4}} into the holes with the soldering iron at 220 °C.

## Close the enclosure
Screw the halves together with {{part:<component id> qty=4}}.
`

export function StatusPill({ status, label }: { status: string; label: string }) {
  return (
    <span
      className={cn(
        "inline-flex rounded-full px-2 py-0.5 text-xs font-medium",
        status === "finished" || status === "active" || status === "done"
          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
          : status === "in_progress"
            ? "bg-sky-100 text-sky-800 dark:bg-sky-950/50 dark:text-sky-300"
            : status === "cancelled" || status === "archived" || status === "skipped"
              ? "bg-muted text-muted-foreground"
              : "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
      )}
    >
      {label}
    </span>
  )
}

export type ProductOption = { id: string; name: string }

/** Markdown assembly guides and the builds run from them, for one product or for all of them. */
export function AssemblyGuidesCard({
  productId,
  products = [],
}: {
  productId?: string | null
  products?: ProductOption[]
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [showCreate, setShowCreate] = useState(false)
  const [newName, setNewName] = useState("")
  const [newProduct, setNewProduct] = useState("")
  const filter = productId ? `?production=${productId}` : ""
  const showProduct = !productId
  const createProduct = productId || newProduct
  const [runGuide, setRunGuide] = useState<string | null>(null)
  const [runQty, setRunQty] = useState("1")
  const [runName, setRunName] = useState("")

  const { data: guides = [] } = useQuery<AssemblyGuideListItem[]>({
    queryKey: ["assembly-guides", productId ?? "all"],
    queryFn: () => apiFetch(`/api/v1/production/assembly-guides/${filter}`),
  })
  const { data: runs = [] } = useQuery<AssemblyRunListItem[]>({
    queryKey: ["assembly-runs", productId ?? "all"],
    queryFn: () => apiFetch(`/api/v1/production/assembly-runs/${filter}`),
  })

  const createGuide = useMutation({
    mutationFn: () =>
      apiFetch<AssemblyGuide>("/api/v1/production/assembly-guides/", {
        method: "POST",
        body: JSON.stringify({ production: createProduct, name: newName.trim() || "Assembly guide", content: GUIDE_TEMPLATE }),
      }),
    onSuccess: (guide) => {
      queryClient.invalidateQueries({ queryKey: ["assembly-guides"] })
      navigate(guidePath(guide.id))
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Unable to create the guide.")),
  })

  const startRun = useMutation({
    mutationFn: (guideId: string) =>
      apiFetch<AssemblyRun>(`/api/v1/production/assembly-guides/${guideId}/start-run/`, {
        method: "POST",
        body: JSON.stringify({ qty: Number(runQty) || 1, name: runName }),
      }),
    onSuccess: (run) => {
      queryClient.invalidateQueries({ queryKey: ["assembly-runs"] })
      navigate(buildPath(run.id))
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Unable to start the build.")),
  })

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="flex items-center gap-2 text-lg">
          <BookOpenText className="h-5 w-5" />
          Assembly guides
        </CardTitle>
        <Button
          type="button"
          variant={showCreate ? "default" : "outline"}
          size="sm"
          className="h-8 w-8 p-0"
          onClick={() => setShowCreate((value) => !value)}
          aria-label="New assembly guide"
          title="New assembly guide"
        >
          <FilePlus2 className="h-4 w-4" />
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Step-by-step build instructions written in Markdown, with warehouse parts, photos and 3D models. Each
          build is tracked step by step, takes its parts from stock and books the finished product into the
          warehouse.
        </p>
        {showCreate ? (
          <div className="flex flex-wrap gap-2 rounded-md border border-border/60 p-3">
            {!productId ? (
              <select
                value={newProduct}
                onChange={(event) => setNewProduct(event.target.value)}
                className="h-9 min-w-[220px] rounded-md border border-input bg-background px-2 text-sm"
                aria-label="Product"
              >
                <option value="">Select product</option>
                {products.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name}
                  </option>
                ))}
              </select>
            ) : null}
            <Input
              className="max-w-sm"
              placeholder="Guide name"
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => event.key === "Enter" && createProduct && createGuide.mutate()}
            />
            <Button onClick={() => createGuide.mutate()} disabled={createGuide.isPending || !createProduct}>
              Create guide
            </Button>
          </div>
        ) : null}

        {guides.length === 0 ? (
          <p className="text-sm text-muted-foreground">No assembly guide yet.</p>
        ) : (
          <div className="overflow-hidden rounded-lg border border-border/70">
            <Table>
              <TableHeader className="bg-muted/60">
                <TableRow>
                  <TableHead>Guide</TableHead>
                  {showProduct ? <TableHead>Product</TableHead> : null}
                  <TableHead>Version</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Builds</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {guides.map((guide) => (
                  <TableRow key={guide.id}>
                    <TableCell>
                      <Link to={guidePath(guide.id)} className="font-medium text-primary hover:underline">
                        {guide.name}
                      </Link>
                    </TableCell>
                    {showProduct ? (
                      <TableCell>
                        <Link to={guideListPath(guide.production)} className="hover:underline">
                          {guide.production_name}
                        </Link>
                      </TableCell>
                    ) : null}
                    <TableCell>{guide.version || "-"}</TableCell>
                    <TableCell>
                      <StatusPill status={guide.status} label={GUIDE_STATUS_LABEL[guide.status]} />
                    </TableCell>
                    <TableCell>{guide.runs_count}</TableCell>
                    <TableCell className="text-right">
                      {runGuide === guide.id ? (
                        <span className="inline-flex flex-wrap items-center justify-end gap-2">
                          <Input
                            className="h-8 w-40"
                            placeholder="Build name (optional)"
                            value={runName}
                            onChange={(event) => setRunName(event.target.value)}
                          />
                          <Input
                            className="h-8 w-20"
                            type="number"
                            min={1}
                            title="Units to build"
                            value={runQty}
                            onChange={(event) => setRunQty(event.target.value)}
                          />
                          <Button size="sm" className="h-8" onClick={() => startRun.mutate(guide.id)} disabled={startRun.isPending}>
                            Start
                          </Button>
                          <Button size="sm" variant="ghost" className="h-8" onClick={() => setRunGuide(null)}>
                            Cancel
                          </Button>
                        </span>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8"
                          disabled={guide.status === "archived"}
                          onClick={() => {
                            setRunGuide(guide.id)
                            setRunQty("1")
                            setRunName("")
                          }}
                        >
                          <Play className="mr-1 h-3.5 w-3.5" />
                          New build
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        {runs.length > 0 ? (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Builds</h3>
            <div className="overflow-hidden rounded-lg border border-border/70">
              <Table>
                <TableHeader className="bg-muted/60">
                  <TableRow>
                    <TableHead>Build</TableHead>
                    {showProduct ? <TableHead>Product</TableHead> : null}
                    <TableHead>Guide</TableHead>
                    <TableHead>Qty</TableHead>
                    <TableHead>Progress</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Created</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.map((run) => {
                    const pct = run.steps_total ? Math.round((run.steps_completed / run.steps_total) * 100) : 0
                    return (
                      <TableRow key={run.id}>
                        <TableCell>
                          <Link to={buildPath(run.id)} className="font-medium text-primary hover:underline">
                            {run.name}
                          </Link>
                        </TableCell>
                        {showProduct ? <TableCell>{run.production_name}</TableCell> : null}
                        <TableCell>{run.guide_name}</TableCell>
                        <TableCell>{run.qty}</TableCell>
                        <TableCell>
                          <span className="flex items-center gap-2">
                            <span className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
                              <span className="block h-full bg-emerald-500" style={{ width: `${pct}%` }} />
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {run.steps_completed}/{run.steps_total}
                            </span>
                          </span>
                        </TableCell>
                        <TableCell>
                          <StatusPill status={run.status} label={RUN_STATUS_LABEL[run.status]} />
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {new Date(run.created_at).toLocaleDateString()}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}
