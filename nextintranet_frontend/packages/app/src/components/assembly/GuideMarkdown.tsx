import { useMemo } from "react"
import { defaultUrlTransform } from "react-markdown"
import { AlertTriangle, Package } from "lucide-react"

import { Link } from "react-router-dom"
import { MarkdownView } from "@/components/MarkdownView"
import { ModelViewer, isModelFile } from "./ModelViewer"
import type { GuideFile } from "./types"

/** Same grammar as the backend (`services/assembly.py`): {{part:<ref> qty=<n>}}. */
export const PART_TOKEN_RE = /\{\{\s*part\s*:\s*([^}]+?)(?:\s+qty\s*=\s*([0-9]+(?:[.,][0-9]+)?))?\s*\}\}/gi

export type GuidePartRef = {
  componentId: string | null
  name: string | null
}

type GuideMarkdownProps = {
  content: string
  files: GuideFile[]
  /** Resolved parts in the order their tokens appear in `content`. */
  parts?: GuidePartRef[]
  /** Units being built: chips then also show the total quantity. */
  multiplier?: number
  className?: string
}

const keepGuideLinks = (url: string) =>
  url.startsWith("part:") || url.startsWith("file:") ? url : defaultUrlTransform(url)

function formatQty(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toLocaleString(undefined, { maximumFractionDigits: 3 })
}

/**
 * Markdown of an assembly guide: part tokens become warehouse item chips, and
 * `![Caption](file:name)` shows an uploaded photo or an interactive 3D preview.
 */
export function GuideMarkdown({ content, files, parts = [], multiplier = 1, className }: GuideMarkdownProps) {
  const prepared = useMemo(() => {
    let index = 0
    return (content || "").replace(PART_TOKEN_RE, (_match, ref: string, qtyRaw?: string) => {
      const qty = qtyRaw ? Number(qtyRaw.replace(",", ".")) || 1 : 1
      const part = parts[index]
      const label = `${formatQty(qty)}× ${(part?.name || ref).replace(/[[\]]/g, "")}${
        multiplier > 1 ? ` (${formatQty(qty * multiplier)} total)` : ""
      }`
      const href = `part:${index}`
      index += 1
      return `[${label}](${href})`
    })
  }, [content, parts, multiplier])

  const filesByName = useMemo(() => new Map(files.map((file) => [file.name, file])), [files])

  return (
    <MarkdownView
      content={prepared}
      className={className}
      urlTransform={keepGuideLinks}
      renderLink={(href, children) => {
        if (!href?.startsWith("part:")) return undefined
        const part = parts[Number(href.slice(5))]
        if (part?.componentId) {
          return (
            <Link
              to={`/store/component/${part.componentId}`}
              className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/5 px-1.5 py-0.5 align-baseline font-medium text-foreground no-underline hover:bg-primary/10"
              title="Open the warehouse item"
            >
              <Package className="h-3.5 w-3.5 shrink-0 text-primary" />
              {children}
            </Link>
          )
        }
        return (
          <span
            className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
            title="Not found in the warehouse"
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            {children}
          </span>
        )
      }}
      renderImage={(src, alt) => {
        if (!src?.startsWith("file:")) return undefined
        const name = decodeURIComponent(src.slice(5))
        const file = filesByName.get(name)
        if (!file?.url) {
          return (
            <span className="my-2 inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-900">
              <AlertTriangle className="h-3.5 w-3.5" />
              File “{name}” is not uploaded
            </span>
          )
        }
        if (file.kind === "model" || isModelFile(file.name)) {
          return <ModelViewer url={file.url} name={file.name} caption={alt || undefined} />
        }
        if (file.kind === "image") {
          return (
            <span className="my-3 block">
              <a href={file.url} target="_blank" rel="noopener noreferrer" className="block no-underline">
                <img
                  src={file.url}
                  alt={alt || file.name}
                  className="max-h-[480px] max-w-full rounded-lg border border-border object-contain"
                />
              </a>
              {alt ? <span className="mt-1 block text-xs text-muted-foreground">{alt}</span> : null}
            </span>
          )
        }
        return (
          <a href={file.url} target="_blank" rel="noopener noreferrer">
            {alt || file.name}
          </a>
        )
      }}
    />
  )
}
