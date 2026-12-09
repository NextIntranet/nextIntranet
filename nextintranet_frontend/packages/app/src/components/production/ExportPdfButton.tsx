import { FileText } from "lucide-react"

import { usePdfViewer } from "@/components/pdf/PdfViewer"
import { Button } from "@/components/ui/button"

export type BomExportKind = "overview" | "bom" | "sourcing" | "production" | "finalize"

interface ExportPdfButtonProps {
  bomId: string
  kind: BomExportKind
  label?: string
  variant?: "outline" | "ghost" | "secondary" | "default"
}

/**
 * Shows one of the BOM series PDF reports (`templates/<id>/export/<kind>/`) in the in-app
 * PDF viewer, from where it can be printed or downloaded.
 */
export function ExportPdfButton({ bomId, kind, label = "Export PDF", variant = "outline" }: ExportPdfButtonProps) {
  const { viewPdf } = usePdfViewer()
  return (
    <Button
      type="button"
      variant={variant}
      size="sm"
      onClick={() =>
        viewPdf({ title: label, path: `/api/v1/production/templates/${bomId}/export/${kind}/`, filename: `${kind}.pdf` })
      }
    >
      <FileText className="mr-1.5 h-4 w-4" />
      {label}
    </Button>
  )
}
