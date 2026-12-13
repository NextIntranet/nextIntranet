import { useEffect, useMemo, useRef, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { toast } from "sonner"
import {
  AlertTriangle,
  ArrowLeft,
  Box,
  Copy,
  Download,
  FileUp,
  ImagePlus,
  Image as ImageIcon,
  Package,
  Save,
  Trash2,
} from "lucide-react"

import { ComponentAsyncSelect } from "@/components/ComponentAsyncSelect"
import { GuideMarkdown } from "@/components/assembly/GuideMarkdown"
import { StatusPill } from "@/components/assembly/AssemblyGuidesCard"
import {
  GUIDE_STATUS_LABEL,
  apiErrorMessage,
  type AssemblyGuide,
  type GuideFile,
  type GuidePreview,
  type GuideStatus,
} from "@/components/assembly/types"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { cn } from "@/lib/utils"
import { guideListPath, guidePath } from "@/lib/productionPaths"

type Draft = Pick<AssemblyGuide, "name" | "version" | "description" | "content" | "status" | "output_component">

function formatSize(bytes: number) {
  if (bytes > 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes > 1024) return `${Math.round(bytes / 1024)} kB`
  return `${bytes} B`
}

export function AssemblyGuidePage() {
  const { guideId = "" } = useParams<{ guideId: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const mdInputRef = useRef<HTMLInputElement>(null)

  const [draft, setDraft] = useState<Draft | null>(null)
  const [dirty, setDirty] = useState(false)
  const [partId, setPartId] = useState("")
  const [partQty, setPartQty] = useState("1")
  const [previewQty, setPreviewQty] = useState("1")
  const [preview, setPreview] = useState<GuidePreview | null>(null)
  const [uploading, setUploading] = useState(false)

  const guideKey = ["assembly-guide", guideId]
  const { data: guide, isLoading } = useQuery<AssemblyGuide>({
    queryKey: guideKey,
    queryFn: () => apiFetch(`/api/v1/production/assembly-guides/${guideId}/`),
    enabled: !!guideId,
  })

  useEffect(() => {
    if (guide && !dirty) {
      setDraft({
        name: guide.name,
        version: guide.version,
        description: guide.description,
        content: guide.content,
        status: guide.status,
        output_component: guide.output_component,
      })
    }
  }, [guide, dirty])

  const files = guide?.files ?? []
  const fileNames = useMemo(() => files.map((f) => f.name).join("|"), [files])

  // Live preview: parse on the server so the step split and part lookup match the builds exactly.
  useEffect(() => {
    if (!draft) return
    const handle = setTimeout(() => {
      apiFetch<GuidePreview>("/api/v1/production/assembly-guides/preview/", {
        method: "POST",
        body: JSON.stringify({ content: draft.content, qty: Number(previewQty) || 1, guide: guideId }),
      })
        .then(setPreview)
        .catch(() => undefined)
    }, 400)
    return () => clearTimeout(handle)
  }, [draft?.content, previewQty, guideId, fileNames]) // eslint-disable-line react-hooks/exhaustive-deps

  const update = (patch: Partial<Draft>) => {
    setDraft((current) => (current ? { ...current, ...patch } : current))
    setDirty(true)
  }

  const save = useMutation({
    mutationFn: () =>
      apiFetch<AssemblyGuide>(`/api/v1/production/assembly-guides/${guideId}/`, {
        method: "PATCH",
        body: JSON.stringify(draft),
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(guideKey, saved)
      queryClient.invalidateQueries({ queryKey: ["assembly-guides"] })
      setDirty(false)
      toast.success("Guide saved.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Unable to save the guide.")),
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault()
        if (dirty) save.mutate()
      }
    }
    const onUnload = (event: BeforeUnloadEvent) => {
      if (dirty) event.preventDefault()
    }
    window.addEventListener("keydown", onKey)
    window.addEventListener("beforeunload", onUnload)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("beforeunload", onUnload)
    }
  }, [dirty, save])

  const duplicate = useMutation({
    mutationFn: () => apiFetch<AssemblyGuide>(`/api/v1/production/assembly-guides/${guideId}/duplicate/`, { method: "POST" }),
    onSuccess: (copy) => {
      queryClient.invalidateQueries({ queryKey: ["assembly-guides"] })
      navigate(guidePath(copy.id))
      toast.success("Guide duplicated.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Unable to duplicate the guide.")),
  })

  const remove = useMutation({
    mutationFn: () => apiFetch(`/api/v1/production/assembly-guides/${guideId}/`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["assembly-guides"] })
      navigate(guideListPath(guide?.production))
      toast.success("Guide deleted.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Unable to delete the guide.")),
  })

  const deleteFile = useMutation({
    mutationFn: (fileId: string) =>
      apiFetch(`/api/v1/production/assembly-guides/${guideId}/files/${fileId}/`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: guideKey }),
    onError: (error) => toast.error(apiErrorMessage(error, "Unable to delete the file.")),
  })

  const insertAtCursor = (text: string) => {
    if (!draft) return
    const editor = editorRef.current
    const start = editor?.selectionStart ?? draft.content.length
    const end = editor?.selectionEnd ?? start
    const next = draft.content.slice(0, start) + text + draft.content.slice(end)
    update({ content: next })
    requestAnimationFrame(() => {
      editor?.focus()
      editor?.setSelectionRange(start + text.length, start + text.length)
    })
  }

  const fileMarkdown = (file: GuideFile) =>
    file.kind === "file" ? `[${file.name}](${file.url})` : `![${file.name.replace(/\.[^.]+$/, "")}](file:${file.name})`

  const uploadFiles = async (list: FileList | null) => {
    if (!list || list.length === 0) return
    setUploading(true)
    const inserted: string[] = []
    try {
      for (const file of Array.from(list)) {
        const body = new FormData()
        body.append("file", file)
        const uploaded = await apiFetch<GuideFile>(`/api/v1/production/assembly-guides/${guideId}/files/`, {
          method: "POST",
          body,
        })
        inserted.push(fileMarkdown(uploaded))
      }
      insertAtCursor(`\n${inserted.join("\n\n")}\n`)
      toast.success(inserted.length === 1 ? "File uploaded and inserted." : `${inserted.length} files uploaded and inserted.`)
    } catch (error) {
      toast.error(apiErrorMessage(error, "Upload failed."))
    } finally {
      setUploading(false)
      queryClient.invalidateQueries({ queryKey: guideKey })
      if (fileInputRef.current) fileInputRef.current.value = ""
    }
  }

  const importMarkdown = async (file: File | undefined) => {
    if (!file) return
    const text = await file.text()
    if (draft?.content.trim() && !window.confirm("Replace the current guide text with this file?")) return
    update({ content: text })
    if (mdInputRef.current) mdInputRef.current.value = ""
  }

  const downloadMarkdown = () => {
    if (!draft) return
    const blob = new Blob([draft.content], { type: "text/markdown;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = `${draft.name || "guide"}.md`
    link.click()
    URL.revokeObjectURL(url)
  }

  if (isLoading || !guide || !draft) {
    return (
      <div className="space-y-4 p-4">
        <Skeleton className="h-10 w-1/3" />
        <Skeleton className="h-96 w-full" />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to={guideListPath(guide.production)}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          Assembly guides · {guide.production_name}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill status={draft.status} label={GUIDE_STATUS_LABEL[draft.status]} />
          <Button variant="outline" size="sm" onClick={() => mdInputRef.current?.click()} title="Load a .md file">
            <FileUp className="mr-1 h-4 w-4" />
            Import .md
          </Button>
          <input
            ref={mdInputRef}
            type="file"
            accept=".md,.markdown,text/markdown,text/plain"
            className="hidden"
            onChange={(event) => importMarkdown(event.target.files?.[0])}
          />
          <Button variant="outline" size="sm" onClick={downloadMarkdown}>
            <Download className="mr-1 h-4 w-4" />
            Download .md
          </Button>
          <Button variant="outline" size="sm" onClick={() => duplicate.mutate()} disabled={duplicate.isPending}>
            <Copy className="mr-1 h-4 w-4" />
            Duplicate
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (window.confirm(`Delete the guide "${guide.name}"?`)) remove.mutate()
            }}
          >
            <Trash2 className="mr-1 h-4 w-4" />
            Delete
          </Button>
          <Button size="sm" onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
            <Save className="mr-1 h-4 w-4" />
            {dirty ? "Save" : "Saved"}
          </Button>
        </div>
      </div>

      <Card>
        <CardContent className="grid gap-3 p-4 md:grid-cols-[2fr_120px_150px_2fr]">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Name</label>
            <Input value={draft.name} onChange={(e) => update({ name: e.target.value })} />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Version</label>
            <Input value={draft.version} onChange={(e) => update({ version: e.target.value })} placeholder="v1" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Status</label>
            <select
              value={draft.status}
              onChange={(e) => update({ status: e.target.value as GuideStatus })}
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
            >
              {(Object.keys(GUIDE_STATUS_LABEL) as GuideStatus[]).map((key) => (
                <option key={key} value={key}>
                  {GUIDE_STATUS_LABEL[key]}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">
              Output item {guide.product_component_name && !draft.output_component ? `(product: ${guide.product_component_name})` : ""}
            </label>
            <ComponentAsyncSelect
              value={draft.output_component}
              onChange={(id) => update({ output_component: id || null })}
              placeholder={guide.product_component_name ? "Same as the product" : "Warehouse item a build produces"}
            />
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Markdown</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-end gap-2 rounded-md border border-border/60 bg-muted/30 p-2">
              <div className="min-w-[220px] flex-1">
                <ComponentAsyncSelect value={partId || null} onChange={setPartId} placeholder="Warehouse part to insert" />
              </div>
              <Input
                className="h-8 w-20"
                type="number"
                min={0}
                step="any"
                value={partQty}
                onChange={(e) => setPartQty(e.target.value)}
                title="Quantity per built unit"
              />
              <Button
                size="sm"
                variant="outline"
                className="h-8"
                disabled={!partId}
                onClick={() => {
                  insertAtCursor(`{{part:${partId} qty=${Number(partQty) || 1}}}`)
                  setPartId("")
                }}
              >
                <Package className="mr-1 h-3.5 w-3.5" />
                Insert part
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-8"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                title="Photos, drawings or 3D models (STL, 3MF, OBJ, GLB)"
              >
                <ImagePlus className="mr-1 h-3.5 w-3.5" />
                {uploading ? "Uploading…" : "Photo / 3D model"}
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*,.stl,.3mf,.obj,.glb,.gltf,.pdf"
                className="hidden"
                onChange={(event) => uploadFiles(event.target.files)}
              />
            </div>
            <textarea
              ref={editorRef}
              value={draft.content}
              onChange={(e) => update({ content: e.target.value })}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                if (event.dataTransfer.files.length) {
                  event.preventDefault()
                  uploadFiles(event.dataTransfer.files)
                }
              }}
              onPaste={(event) => {
                if (event.clipboardData.files.length) {
                  event.preventDefault()
                  uploadFiles(event.clipboardData.files)
                }
              }}
              spellCheck={false}
              className="min-h-[560px] w-full resize-y rounded-md border border-input bg-background p-3 font-mono text-sm leading-relaxed"
            />
            <p className="text-xs text-muted-foreground">
              Each <code>## heading</code> starts a step. Parts: <code>{"{{part:<id> qty=4}}"}</code> (per built unit).
              Photos and 3D models: <code>![caption](file:name.stl)</code> — drop or paste files into the editor to
              upload them. Ctrl+S saves.
            </p>

            {files.length > 0 ? (
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">Files</h3>
                <ul className="divide-y divide-border rounded-md border border-border text-sm">
                  {files.map((file) => (
                    <li key={file.id} className="flex items-center gap-2 px-3 py-1.5">
                      {file.kind === "model" ? (
                        <Box className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <ImageIcon className="h-4 w-4 text-muted-foreground" />
                      )}
                      <a href={file.url || "#"} target="_blank" rel="noopener noreferrer" className="truncate hover:underline">
                        {file.name}
                      </a>
                      <span className="text-xs text-muted-foreground">{formatSize(file.size)}</span>
                      <span className="ml-auto flex gap-1">
                        <Button size="sm" variant="ghost" className="h-7" onClick={() => insertAtCursor(fileMarkdown(file))}>
                          Insert
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7"
                          onClick={() => {
                            if (window.confirm(`Delete ${file.name}? Builds that show it will lose it too.`))
                              deleteFile.mutate(file.id)
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-base">Preview</CardTitle>
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              Material for
              <Input
                className="h-7 w-16"
                type="number"
                min={1}
                value={previewQty}
                onChange={(e) => setPreviewQty(e.target.value)}
              />
              units
            </span>
          </CardHeader>
          <CardContent className="space-y-4">
            {preview?.warnings.length ? (
              <ul className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                {preview.warnings.map((warning) => (
                  <li key={warning} className="flex gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    {warning}
                  </li>
                ))}
              </ul>
            ) : null}

            {preview && preview.materials.length > 0 ? (
              <div className="overflow-hidden rounded-lg border border-border/70">
                <Table>
                  <TableHeader className="bg-muted/60">
                    <TableRow>
                      <TableHead>Material</TableHead>
                      <TableHead className="text-right">Per unit</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                      <TableHead className="text-right">In stock</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {preview.materials.map((row) => (
                      <TableRow key={row.component_id}>
                        <TableCell>
                          <Link to={`/store/component/${row.component_id}`} className="text-primary hover:underline">
                            {row.component_name}
                          </Link>
                        </TableCell>
                        <TableCell className="text-right">{row.qty_per_unit}</TableCell>
                        <TableCell className="text-right">{row.qty_total}</TableCell>
                        <TableCell className={cn("text-right", row.missing > 0 && "font-medium text-red-600")}>
                          {row.in_stock}
                          {row.missing > 0 ? ` (−${row.missing})` : ""}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : null}

            {preview?.intro ? <GuideMarkdown content={preview.intro} files={files} /> : null}
            <ol className="space-y-4">
              {preview?.steps.map((step) => (
                <li key={step.position} className="rounded-lg border border-border/70 p-4">
                  <h3 className="mb-2 flex items-center gap-2 text-base font-semibold">
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs text-primary-foreground">
                      {step.position}
                    </span>
                    {step.title}
                  </h3>
                  <GuideMarkdown
                    content={step.body}
                    files={files}
                    parts={step.parts.map((part) => ({ componentId: part.component_id, name: part.component_name }))}
                  />
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
