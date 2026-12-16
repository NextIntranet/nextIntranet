import { useState } from "react"
import { Link } from "react-router-dom"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { MessageSquare, Paperclip, Plus } from "lucide-react"

import { SectionCard, formatDate, formatMoney } from "@/components/sales/shared"
import { Button } from "@/components/ui/button"
import { hasAreaLevel, useMe } from "@/hooks/useMe"
import { cn } from "@/lib/utils"

import { EntryDialog, type EntryPrefill } from "./EntryDialog"
import { ACCOUNTING_API, directionLabel, rememberedBook, useAccountingSettings, useBooks, type Book, type Entry } from "./shared"

/**
 * The accounting entries that link to an intranet object (an order, a purchase, a supplier), with
 * "Add entry" prefilled from it. Renders nothing while the module is off or the user has no access.
 */
export function LinkedEntriesCard({
  target,
  objectId,
  sellerId,
  prefill,
  addLabel = "Add entry",
  hint,
  className,
}: {
  target: string
  objectId: string
  /** The seller whose book new entries go to; the default book otherwise. */
  sellerId?: string
  prefill: EntryPrefill
  addLabel?: string
  hint?: string
  className?: string
}) {
  const { data: me } = useMe()
  const { data: settings } = useAccountingSettings()
  const allowed = Boolean(settings?.enabled) && hasAreaLevel(me, "accounting", "read")
  const canEdit = allowed && hasAreaLevel(me, "accounting", "write")
  const queryClient = useQueryClient()
  const { data: books } = useBooks(allowed)
  const key = ["accounting-entries", "linked", target, objectId]
  const { data: entries } = useQuery<Entry[]>({
    queryKey: key,
    queryFn: () =>
      apiFetch<Entry[]>(`${ACCOUNTING_API}/entries/?target=${encodeURIComponent(target)}&object_id=${encodeURIComponent(objectId)}`),
    enabled: allowed,
  })
  const [dialog, setDialog] = useState<{ entry: Entry | null } | null>(null)

  if (!allowed) return null
  const active = (books ?? []).filter((book) => book.is_active)
  const newBook: Book | undefined =
    active.find((book) => sellerId && book.seller_id === sellerId) ?? active.find((book) => book.is_default) ?? rememberedBook(active)
  const book = dialog?.entry ? books?.find((item) => item.id === dialog.entry?.book_id) : newBook
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["accounting-entries"] })
    queryClient.invalidateQueries({ queryKey: ["accounting-report"] })
  }
  const posted = (entries ?? []).filter((entry) => entry.status === "posted")
  const sum = (direction: "income" | "expense") =>
    posted.filter((entry) => entry.direction === direction).reduce((total, entry) => total + Number(entry.amount_base), 0)
  const currency = newBook?.currency ?? "CZK"

  return (
    <SectionCard
      title="Accounting"
      className={className}
      summary={
        entries?.length
          ? `${entries.length} ${entries.length === 1 ? "entry" : "entries"} · in ${formatMoney(sum("income"), currency)} · out ${formatMoney(sum("expense"), currency)}`
          : "Not in the books yet"
      }
      actions={
        canEdit && newBook ? (
          <Button variant="outline" size="sm" className="h-8" onClick={() => setDialog({ entry: null })}>
            <Plus />
            {addLabel}
          </Button>
        ) : undefined
      }
    >
      {!newBook && (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          No book for this yet.{" "}
          <Link to="/settings#accounting" className="text-primary hover:underline">
            Settings → Accounting
          </Link>
        </p>
      )}
      {entries?.length ? (
        <table className="w-full border-collapse text-sm">
          <tbody>
            {entries.map((entry) => (
              <tr
                key={entry.id}
                className={cn("border-b border-border/40 last:border-b-0", canEdit && "cursor-pointer hover:bg-muted/40")}
                onClick={() => canEdit && setDialog({ entry })}
              >
                <td className="whitespace-nowrap px-4 py-1 font-medium">
                  {entry.number || <span className="font-normal italic text-amber-700">draft</span>}
                </td>
                <td className="whitespace-nowrap px-2 py-1 tabular-nums text-muted-foreground">{formatDate(entry.date)}</td>
                <td className="px-2 py-1">
                  <span className="text-xs text-muted-foreground">{directionLabel[entry.direction]} · </span>
                  {entry.category_name ?? "–"}
                  {Boolean(entry.attachments_count) && <Paperclip className="ml-1 inline h-3 w-3 text-muted-foreground" />}
                  {Boolean(entry.comments_count) && <MessageSquare className="ml-1 inline h-3 w-3 text-muted-foreground" />}
                </td>
                <td className={cn("whitespace-nowrap px-4 py-1 text-right tabular-nums", entry.direction === "income" ? "text-green-700" : "")}>
                  {entry.direction === "income" ? "+" : "−"}
                  {formatMoney(Math.abs(Number(entry.amount)), entry.currency)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        newBook && <p className="px-4 py-3 text-xs text-muted-foreground">{hint ?? "No entry links here yet."}</p>
      )}
      {book && (
        <EntryDialog
          open={dialog !== null}
          book={book}
          entry={dialog?.entry ?? null}
          initialDirection={prefill.direction ?? "expense"}
          prefill={prefill}
          onClose={() => setDialog(null)}
          onSaved={refresh}
          onCreated={(entry) => setDialog({ entry })}
        />
      )}
    </SectionCard>
  )
}
