/** Badge colours of a BOM series status. */
export const bomStatusBadgeClass = (status: string) => {
  if (status === "locked") return "bg-rose-100 text-rose-800"
  if (status === "in_progress") return "bg-amber-100 text-amber-800"
  if (status === "finished") return "bg-emerald-100 text-emerald-800"
  return "bg-zinc-100 text-zinc-800"
}
