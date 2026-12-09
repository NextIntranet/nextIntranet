import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { apiFetchResponse } from "@nextintranet/core"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { Download, ExternalLink, Loader2, Printer, X } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogDescription, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog"
import { fetchFileBlob } from "@/lib/printing"

/**
 * What to show. Give `path` for an authenticated API endpoint that returns a PDF, or `url`
 * for a stored file (S3 or a file URL from the API).
 */
export interface PdfSource {
  title: string
  /** Shown under the title, e.g. the customer or the date. */
  subtitle?: string
  path?: string
  url?: string
  /** Name for the download; an API `Content-Disposition` header wins over it. */
  filename?: string
}

interface PdfViewerContextValue {
  viewPdf: (source: PdfSource) => void
}

const PdfViewerContext = createContext<PdfViewerContextValue | null>(null)

/**
 * The app-wide way to show a PDF: `usePdfViewer().viewPdf({ title, path })` opens it in a
 * modal over the current page, where it can be read, zoomed, printed, downloaded or sent to
 * a new tab. Use it wherever the user asks to see a PDF, instead of opening a new tab.
 */
export function usePdfViewer(): PdfViewerContextValue {
  const context = useContext(PdfViewerContext)
  if (!context) {
    throw new Error("usePdfViewer must be used inside PdfViewerProvider.")
  }
  return context
}

export function PdfViewerProvider({ children }: { children: ReactNode }) {
  const [source, setSource] = useState<PdfSource | null>(null)
  const viewPdf = useCallback((next: PdfSource) => setSource(next), [])
  const value = useMemo(() => ({ viewPdf }), [viewPdf])

  return (
    <PdfViewerContext.Provider value={value}>
      {children}
      <PdfViewerDialog source={source} onClose={() => setSource(null)} />
    </PdfViewerContext.Provider>
  )
}

/** True for attachments and files the viewer can show. */
export function isPdfFile(file: { mime_type?: string | null; original_name?: string | null }): boolean {
  return file.mime_type === "application/pdf" || /\.pdf$/i.test(file.original_name ?? "")
}

const filenameFromDisposition = (header: string | null) => {
  if (!header) return null
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header)
  if (utf8) return decodeURIComponent(utf8[1])
  const plain = /filename="?([^";]+)"?/i.exec(header)
  return plain ? plain[1] : null
}

async function loadPdf(source: PdfSource): Promise<{ blob: Blob; filename: string }> {
  let blob: Blob
  let filename = source.filename
  if (source.path) {
    // "*/*" keeps DRF's content negotiation happy; it has no PDF renderer to match.
    const response = await apiFetchResponse(source.path, { headers: { Accept: "application/pdf, */*" } })
    filename = filenameFromDisposition(response.headers.get("Content-Disposition")) ?? filename
    blob = await response.blob()
  } else if (source.url) {
    blob = await fetchFileBlob(source.url)
  } else {
    throw new Error("Nothing to show.")
  }
  // Stored files often come back as octet-stream; the browser only renders a typed PDF.
  if (blob.type !== "application/pdf") {
    blob = new Blob([blob], { type: "application/pdf" })
  }
  return { blob, filename: filename || `${source.title}.pdf` }
}

/** Phones mostly cannot render a PDF in a frame; they get the download and new-tab buttons. */
const canEmbedPdf = typeof navigator === "undefined" || navigator.pdfViewerEnabled !== false

function PdfViewerDialog({ source, onClose }: { source: PdfSource | null; onClose: () => void }) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null)
  const [filename, setFilename] = useState("document.pdf")
  const [error, setError] = useState<string | null>(null)
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!source) return
    let cancelled = false
    let created: string | null = null
    setObjectUrl(null)
    setError(null)
    loadPdf(source)
      .then(({ blob, filename: name }) => {
        if (cancelled) return
        created = URL.createObjectURL(blob)
        setObjectUrl(created)
        setFilename(name)
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        const detail = (reason as { data?: { detail?: unknown } } | null)?.data?.detail
        setError(typeof detail === "string" ? detail : "The PDF could not be loaded.")
      })
    return () => {
      cancelled = true
      if (created) URL.revokeObjectURL(created)
    }
  }, [source])

  const download = () => {
    if (!objectUrl) return
    const link = document.createElement("a")
    link.href = objectUrl
    link.download = filename
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  const openInTab = () => {
    if (!objectUrl) return
    if (!window.open(objectUrl, "_blank")) {
      toast.error("The browser blocked the new tab. Use Download instead.")
    }
  }

  const print = () => {
    const frame = frameRef.current
    try {
      if (!frame?.contentWindow) throw new Error("not ready")
      frame.contentWindow.focus()
      frame.contentWindow.print()
    } catch {
      // Embedded browsers (e.g. Electron) often cannot print a PDF frame; the native
      // viewer in a new tab can.
      openInTab()
    }
  }

  return (
    <Dialog open={source !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogPortal>
        <DialogOverlay className="fixed inset-0 z-[110] bg-black/80" />
        <DialogPrimitive.Content
          ref={contentRef}
          tabIndex={-1}
          className="fixed inset-2 z-[110] mx-auto flex max-w-6xl flex-col overflow-hidden rounded-lg border border-border bg-background shadow-lg outline-none sm:inset-x-6 sm:inset-y-4"
          // Focus the dialog, not its first button: Enter must not print by accident.
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            contentRef.current?.focus()
          }}
        >
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
            <div className="min-w-0 flex-1">
              {/* Rendered as a div: the global heading styles would blow an <h2> up. */}
              <DialogTitle asChild>
                <div className="truncate text-base font-semibold text-foreground">{source?.title ?? "PDF"}</div>
              </DialogTitle>
              <DialogDescription className="truncate text-xs text-muted-foreground">
                {source?.subtitle ?? (filename !== source?.title ? filename : "PDF document")}
              </DialogDescription>
            </div>
            <Button variant="outline" size="sm" onClick={print} disabled={!objectUrl}>
              <Printer />
              Print
            </Button>
            <Button variant="outline" size="sm" onClick={download} disabled={!objectUrl}>
              <Download />
              Download
            </Button>
            <Button variant="outline" size="sm" onClick={openInTab} disabled={!objectUrl}>
              <ExternalLink />
              New tab
            </Button>
            <DialogClose asChild>
              <Button variant="ghost" size="icon" className="h-9 w-9" aria-label="Close">
                <X className="h-4 w-4" />
              </Button>
            </DialogClose>
          </div>

          <div className="relative min-h-0 flex-1 bg-muted/40">
            {objectUrl && !canEmbedPdf ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
                This browser cannot show a PDF inside the page.
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={openInTab}>
                    <ExternalLink />
                    Open in a new tab
                  </Button>
                  <Button size="sm" onClick={download}>
                    <Download />
                    Download
                  </Button>
                </div>
              </div>
            ) : objectUrl ? (
              <iframe ref={frameRef} src={objectUrl} title={source?.title ?? "PDF"} className="h-full w-full" />
            ) : (
              <div className="flex h-full items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
                {error ? (
                  error
                ) : (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Loading the PDF…
                  </>
                )}
              </div>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  )
}
