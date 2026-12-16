import { useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { Link2, MessageSquare, Paperclip, Plus } from "lucide-react"
import { toast } from "sonner"

import { BookBar, fiscalYearRange, useBookAndYear } from "@/components/accounting/BookBar"
import { EntryDialog } from "@/components/accounting/EntryDialog"
import { ACCOUNTING_API, directionLabel, useCategories, type Direction, type Entry } from "@/components/accounting/shared"
import { apiErrorMessage, fieldClass, formatDate, formatMoney } from "@/components/sales/shared"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { hasAreaLevel, useMe } from "@/hooks/useMe"
import { cn } from "@/lib/utils"

/** All income and expense entries of a book and year, with filters; a click opens one. */
export function AccountingEntriesPage() {
  const queryClient = useQueryClient()
  const { data: me } = useMe()
  const canEdit = hasAreaLevel(me, "accounting", "write")
  const { books, isLoading, book, year, setYear, selectBook } = useBookAndYear()
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState("")
  const [dialog, setDialog] = useState<{ entry: Entry | null; direction: Direction } | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const direction = params.get("direction") ?? ""
  const status = params.get("status") ?? ""
  const category = params.get("category") ?? ""
  const { data: categories } = useCategories(book?.id)

  const [dateFrom, dateTo] = book ? fiscalYearRange(book, year) : ["", ""]
  const search = new URLSearchParams({ book: book?.id ?? "", date_from: dateFrom, date_to: dateTo })
  if (direction) search.set("direction", direction)
  if (status) search.set("status", status)
  if (category) search.set("category", category)
  if (query.trim()) search.set("q", query.trim())
  const listKey = ["accounting-entries", search.toString()]
  const { data: entries } = useQuery<Entry[]>({
    queryKey: listKey,
    queryFn: () => apiFetch<Entry[]>(`${ACCOUNTING_API}/entries/?${search.toString()}`),
    enabled: Boolean(book),
  })

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["accounting-entries"] })
    queryClient.invalidateQueries({ queryKey: ["accounting-report"] })
  }
  const setFilter = (key: string, value: string) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous)
      if (value) next.set(key, value)
      else next.delete(key)
      if (key === "direction") next.delete("category")
      return next
    })

  const postSelected = async () => {
    try {
      const result = await apiFetch<{ posted: number }>(`${ACCOUNTING_API}/entries/post/`, {
        method: "POST",
        body: JSON.stringify({ ids: [...selected] }),
      })
      toast.success(`${result.posted} ${result.posted === 1 ? "entry" : "entries"} posted.`)
      setSelected(new Set())
      refresh()
    } catch (error) {
      toast.error(apiErrorMessage(error, "Failed to post the entries."))
    }
  }

  if (isLoading) return <Skeleton className="m-6 h-40" />
  if (!book || !books) {
    return (
      <p className="px-6 py-16 text-center text-sm text-muted-foreground">
        No book yet. Create one in{" "}
        <Link to="/settings#accounting" className="text-primary hover:underline">
          Settings → Accounting
        </Link>
        .
      </p>
    )
  }
  const income = (entries ?? []).filter((entry) => entry.direction === "income" && entry.status === "posted")
  const expense = (entries ?? []).filter((entry) => entry.direction === "expense" && entry.status === "posted")
  const sum = (rows: Entry[]) => rows.reduce((total, entry) => total + Number(entry.amount_base), 0)
  const drafts = (entries ?? []).filter((entry) => entry.status === "draft")

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 px-4 py-4 lg:px-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Entries</h1>
          <p className="text-sm text-muted-foreground">
            {book.name} · income {formatMoney(sum(income), book.currency)} · expenses {formatMoney(sum(expense), book.currency)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BookBar books={books} book={book} year={year} onBook={selectBook} onYear={setYear} />
          {canEdit && (
            <>
              <Button variant="outline" onClick={() => setDialog({ entry: null, direction: "income" })}>
                <Plus />
                Income
              </Button>
              <Button onClick={() => setDialog({ entry: null, direction: "expense" })}>
                <Plus />
                Expense
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input className="h-9 w-64" placeholder="Search number, description, counterparty, link…" value={query} onChange={(event) => setQuery(event.target.value)} />
        <select aria-label="Direction" value={direction} onChange={(event) => setFilter("direction", event.target.value)} className={cn(fieldClass, "h-9 w-36")}>
          <option value="">Income and expenses</option>
          <option value="income">Income</option>
          <option value="expense">Expenses</option>
        </select>
        {direction && (
          <select aria-label="Category" value={category} onChange={(event) => setFilter("category", event.target.value)} className={cn(fieldClass, "h-9 w-56")}>
            <option value="">All categories</option>
            {(categories ?? [])
              .filter((item) => item.direction === direction)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
          </select>
        )}
        <select aria-label="Status" value={status} onChange={(event) => setFilter("status", event.target.value)} className={cn(fieldClass, "h-9 w-32")}>
          <option value="">Any status</option>
          <option value="posted">Posted</option>
          <option value="draft">Drafts</option>
        </select>
        {canEdit && selected.size > 0 && (
          <Button size="sm" onClick={() => void postSelected()}>
            Post {selected.size} selected
          </Button>
        )}
      </div>

      <div className="overflow-x-auto rounded-lg border border-border/70">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-border/60 bg-muted/40 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {canEdit && drafts.length > 0 && <th className="w-8 px-3" />}
              <th className="px-3 py-1.5">Number</th>
              <th className="px-2 py-1.5">Date</th>
              <th className="px-2 py-1.5">Category</th>
              <th className="px-2 py-1.5">Description · counterparty</th>
              <th className="px-2 py-1.5">Linked to</th>
              <th className="px-3 py-1.5 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {!entries ? (
              <tr>
                <td colSpan={7} className="p-4">
                  <Skeleton className="h-5 w-1/2" />
                </td>
              </tr>
            ) : entries.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-sm text-muted-foreground">
                  No entries in this year{direction || status || category || query ? " for these filters" : ""}.
                </td>
              </tr>
            ) : (
              entries.map((entry) => {
                const income = entry.direction === "income"
                return (
                  <tr
                    key={entry.id}
                    className={cn("cursor-pointer border-b border-border/40 last:border-b-0 hover:bg-muted/40", entry.status === "draft" && "bg-amber-50/50")}
                    onClick={() => canEdit && setDialog({ entry, direction: entry.direction })}
                  >
                    {canEdit && drafts.length > 0 && (
                      <td className="px-3" onClick={(event) => event.stopPropagation()}>
                        {entry.status === "draft" && (
                          <input
                            type="checkbox"
                            aria-label="Select the draft"
                            checked={selected.has(entry.id)}
                            onChange={(event) =>
                              setSelected((previous) => {
                                const next = new Set(previous)
                                if (event.target.checked) next.add(entry.id)
                                else next.delete(entry.id)
                                return next
                              })
                            }
                          />
                        )}
                      </td>
                    )}
                    <td className="whitespace-nowrap px-3 py-1 font-medium">
                      {entry.number || <span className="font-normal italic text-amber-700">draft</span>}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1 tabular-nums">{formatDate(entry.date)}</td>
                    <td className="px-2 py-1">
                      <span className="text-xs text-muted-foreground">{directionLabel[entry.direction]} · </span>
                      {entry.category_name ?? "–"}
                      {!entry.tax_relevant && <span className="ml-1 text-[11px] text-muted-foreground">(not in tax base)</span>}
                    </td>
                    <td className="max-w-72 px-2 py-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate">{entry.description || "–"}</span>
                        {Boolean(entry.attachments_count) && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-muted-foreground" title={`${entry.attachments_count} attached`}>
                            <Paperclip className="h-3 w-3" />
                            {entry.attachments_count}
                          </span>
                        )}
                        {Boolean(entry.comments_count) && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-muted-foreground" title={`${entry.comments_count} comments`}>
                            <MessageSquare className="h-3 w-3" />
                            {entry.comments_count}
                          </span>
                        )}
                      </div>
                      {entry.counterparty && <div className="truncate text-xs text-muted-foreground">{entry.counterparty}</div>}
                    </td>
                    <td className="max-w-64 px-2 py-1">
                      <div className="flex flex-wrap gap-1">
                        {entry.links.map((link) => (
                          <span key={link.id} className="inline-flex max-w-full items-center gap-1 truncate rounded bg-muted px-1.5 py-0.5 text-[11px]" title={`${link.target_title}: ${link.label}`}>
                            <Link2 className="h-3 w-3 shrink-0 text-muted-foreground" />
                            {link.path ? (
                              <Link to={link.path} className="truncate hover:underline" onClick={(event) => event.stopPropagation()}>
                                {link.label}
                              </Link>
                            ) : link.url ? (
                              <a href={link.url} target="_blank" rel="noreferrer" className="truncate hover:underline" onClick={(event) => event.stopPropagation()}>
                                {link.label}
                              </a>
                            ) : (
                              <span className="truncate">{link.label}</span>
                            )}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className={cn("whitespace-nowrap px-3 py-1 text-right font-medium tabular-nums", income ? "text-green-700" : "text-foreground")}>
                      {income ? "+" : "−"}
                      {formatMoney(Math.abs(Number(entry.amount)), entry.currency).replace("-", "")}
                      {Number(entry.amount) < 0 && <span className="ml-1 text-[11px] font-normal text-muted-foreground">refund</span>}
                      {entry.currency !== book.currency && (
                        <div className="text-[11px] font-normal text-muted-foreground">{formatMoney(entry.amount_base, book.currency)}</div>
                      )}
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      <EntryDialog
        open={dialog !== null}
        book={book}
        entry={dialog?.entry ?? null}
        initialDirection={dialog?.direction ?? "expense"}
        onClose={() => setDialog(null)}
        onSaved={refresh}
        onCreated={(entry) => setDialog({ entry, direction: entry.direction })}
      />
    </div>
  )
}
