export type GuideFile = {
  id: string
  guide: string
  name: string
  url: string | null
  kind: "image" | "model" | "file"
  content_type: string
  size: number
  created_at: string
}

export type GuideStatus = "draft" | "active" | "archived"

export type AssemblyGuide = {
  id: string
  production: string
  production_name?: string
  name: string
  version: string
  description: string
  content: string
  status: GuideStatus
  output_component: string | null
  output_component_name: string | null
  product_component: string | null
  product_component_name: string | null
  files: GuideFile[]
  created_at: string
}

export type AssemblyGuideListItem = {
  id: string
  production: string
  production_name: string
  name: string
  version: string
  description: string
  status: GuideStatus
  output_component: string | null
  output_component_name: string | null
  runs_count: number
  created_at: string
}

export type PreviewPart = {
  ref: string
  qty_per_unit: number
  component_id: string | null
  component_name: string | null
}

export type PreviewStep = {
  position: number
  title: string
  body: string
  parts: PreviewPart[]
}

export type PreviewMaterial = {
  component_id: string
  component_name: string
  unit_type: string
  qty_per_unit: number
  qty_total: number
  in_stock: number
  missing: number
}

export type GuidePreview = {
  intro: string
  steps: PreviewStep[]
  materials: PreviewMaterial[]
  warnings: string[]
}

export type RunStatus = "draft" | "in_progress" | "finished" | "cancelled"
export type StepStatus = "pending" | "done" | "skipped"

export type RunPart = {
  id: string
  step: string
  position: number
  ref: string
  component: string | null
  component_name: string | null
  unit_type: string | null
  qty_per_unit: string
  qty_required: number
  qty_consumed: number
  packet: string | null
  packet_serial: string | null
  stock_operation: string | null
}

export type RunStep = {
  id: string
  run: string
  position: number
  title: string
  body: string
  status: StepStatus
  completed_at: string | null
  completed_by: string | null
  completed_by_name: string | null
  parts: RunPart[]
}

export type ProductionOutput = {
  id: string
  production: string
  template: string | null
  template_name: string | null
  assembly_run: string | null
  assembly_run_name: string | null
  component: string
  component_name: string
  packet: string
  packet_serial: string
  location: string | null
  location_name: string | null
  quantity: string
  unit_price: number | null
  note: string
  author_name: string | null
  reverted_at: string | null
  created_at: string
}

export type RunMaterial = {
  component: string
  component_name: string
  required: number
  consumed: number
  remaining: number
  available: number
  missing: number
}

export type AssemblyRun = {
  id: string
  guide: string
  guide_name: string
  production: string
  production_name: string
  name: string
  qty: number
  status: RunStatus
  planned_date: string | null
  guide_version: string
  intro: string
  output_component: string | null
  output_component_name: string | null
  output_location: string | null
  output_location_name: string | null
  started_at: string | null
  finished_at: string | null
  finished_by_name: string | null
  stock_warehouse: string | null
  reserved_at: string | null
  materials: RunMaterial[]
  files: GuideFile[]
  steps: RunStep[]
  outputs: ProductionOutput[]
  created_at: string
}

export type AssemblyRunListItem = {
  id: string
  guide: string
  guide_name: string
  production: string
  production_name: string
  name: string
  qty: number
  status: RunStatus
  planned_date: string | null
  started_at: string | null
  finished_at: string | null
  steps_total: number
  steps_completed: number
  created_at: string
}

export const GUIDE_STATUS_LABEL: Record<GuideStatus, string> = {
  draft: "Draft",
  active: "Active",
  archived: "Archived",
}

export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  draft: "Not started",
  in_progress: "In progress",
  finished: "Finished",
  cancelled: "Cancelled",
}

export function apiErrorMessage(error: unknown, fallback: string): string {
  const data = (error as { data?: unknown })?.data as Record<string, unknown> | undefined
  if (data) {
    if (typeof data.error === "string") return data.error
    if (typeof data.detail === "string") return data.detail
    const first = Object.values(data)[0]
    if (Array.isArray(first) && typeof first[0] === "string") return first[0]
  }
  return fallback
}
