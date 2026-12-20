import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { ExternalLink, Link2, Plus, X } from "lucide-react"
import { toast } from "sonner"

import { AttachmentGallery } from "@/components/attachments/AttachmentGallery"
import { confirmAction } from "@/components/ConfirmDialog"
import { NotesPanel } from "@/components/notes/NotesPanel"
import { Field, apiErrorMessage, fieldClass, parseDecimal, todayIso, trimDecimal } from "@/components/sales/shared"
import { CurrencySelect } from "@/components/sales/useCurrencies"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

import {
  ACCOUNTING_API,
  directionLabel,
  paymentMethodLabel,
  sourceLabel,
  useCategories,
  useLinkTargets,
  type Book,
  type Direction,
  type Entry,
  type LinkCandidate,
  type PaymentMethod,
} from "./shared"

/** A link not saved yet: an intranet object or an outside URL. */
export interface PendingLink {
  target: string
  /** What kind of object it is, for the chip. */
  title: string
  object_id?: string
  url?: string
  label: string
}

/** What a new entry starts with, e.g. from the purchase it pays. */
export interface EntryPrefill {
  direction?: Direction
  date?: string
  amount?: string
  currency?: string
  counterparty?: string
  description?: string
  document_number?: string
  links?: PendingLink[]
}

/**
 * Adds or edits an entry: amount, date, category, who and what, and the intranet objects it is
 * about. `entry` null with `open` true starts a new one, from `prefill` when given.
 */
export function EntryDialog({
  open,
  book,
  entry,
  initialDirection = "expense",
  prefill,
  onClose,
  onSaved,
  onCreated,
}: {
  open: boolean
  book: Book
  entry: Entry | null
  initialDirection?: Direction
  prefill?: EntryPrefill
  onClose: () => void
  onSaved: () => void
  /** A new entry was saved with "Add and attach files": open it to attach files and comment. */
  onCreated?: (entry: Entry) => void
}) {
  const { data: categories } = useCategories(book.id)
  const [direction, setDirection] = useState<Direction>(initialDirection)
  const [date, setDate] = useState(todayIso())
  const [amount, setAmount] = useState("")
  const [currency, setCurrency] = useState(book.currency)
  const [rate, setRate] = useState("")
  const [categoryId, setCategoryId] = useState("")
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("bank")
  const [counterparty, setCounterparty] = useState("")
  const [description, setDescription] = useState("")
  const [documentNumber, setDocumentNumber] = useState("")
  const [taxRelevant, setTaxRelevant] = useState<boolean | null>(null)
  const [newLinks, setNewLinks] = useState<PendingLink[]>([])
  const [removedLinks, setRemovedLinks] = useState<number[]>([])
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    const start = entry ? undefined : prefill
    setDirection(entry?.direction ?? start?.direction ?? initialDirection)
    setDate(entry?.date ?? start?.date ?? todayIso())
    setAmount(entry ? trimDecimal(entry.amount) : (start?.amount ?? ""))
    setCurrency(entry?.currency ?? start?.currency ?? book.currency)
    setRate(entry && entry.currency !== book.currency ? trimDecimal(entry.rate) : "")
    setCategoryId(entry?.category_id ? String(entry.category_id) : "")
    setPaymentMethod(entry?.payment_method ?? "bank")
    setCounterparty(entry?.counterparty ?? start?.counterparty ?? "")
    setDescription(entry?.description ?? start?.description ?? "")
    setDocumentNumber(entry?.document_number ?? start?.document_number ?? "")
    setTaxRelevant(entry ? entry.tax_relevant : null)
    setNewLinks(start?.links ?? [])
    setRemovedLinks([])
  }, [open, entry?.id])

  if (!open) return null

  const options = (categories ?? []).filter(
    (category) => category.direction === direction && (category.is_active || String(category.id) === categoryId),
  )
  const category = options.find((option) => String(option.id) === categoryId)
  const parsed = parseDecimal(amount)
  const foreign = currency.trim().toUpperCase() !== book.currency
  const problem =
    parsed === null || Number(parsed) === 0
      ? "Enter the amount; a refund is negative."
      : !date
        ? "Pick the date."
        : !categoryId
          ? "Pick a category."
          : foreign && rate.trim() !== "" && parseDecimal(rate) === null
            ? "The rate is a number."
            : null
  const savedLinks = (entry?.links ?? []).filter((link) => !removedLinks.includes(link.id))

  const save = async (post: boolean, keepOpen = false) => {
    if (problem) return
    setBusy(true)
    const body: Record<string, unknown> = {
      direction,
      date,
      amount: parsed,
      currency: currency.trim().toUpperCase() || book.currency,
      category_id: Number(categoryId),
      payment_method: paymentMethod,
      counterparty: counterparty.trim(),
      description: description.trim(),
      document_number: documentNumber.trim(),
      links: newLinks.map((link) =>
        link.url ? { url: link.url, label: link.label } : { target: link.target, object_id: link.object_id },
      ),
    }
    if (foreign && rate.trim()) body.rate = parseDecimal(rate)
    if (taxRelevant !== null && category && taxRelevant !== category.tax_relevant) body.tax_relevant = taxRelevant
    try {
      if (entry) {
        await apiFetch(`${ACCOUNTING_API}/entries/${entry.id}/`, {
          method: "PATCH",
          body: JSON.stringify({ ...body, remove_link_ids: removedLinks }),
        })
        if (post && entry.status === "draft") {
          await apiFetch(`${ACCOUNTING_API}/entries/post/`, { method: "POST", body: JSON.stringify({ ids: [entry.id] }) })
        }
      } else {
        const created = await apiFetch<Entry>(`${ACCOUNTING_API}/entries/`, {
          method: "POST",
          body: JSON.stringify({ ...body, book_id: book.id, post }),
        })
        if (keepOpen && onCreated) {
          toast.success("Entry added; attach its files below.")
          onSaved()
          onCreated(created)
          return
        }
      }
      toast.success(entry ? "Entry saved." : post ? "Entry added." : "Draft saved.")
      onSaved()
      onClose()
    } catch (error) {
      toast.error(apiErrorMessage(error, "Failed to save the entry."))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!entry) return
    if (!(await confirmAction(`Delete entry ${entry.number || "draft"}? It cannot be undone.`))) return
    try {
      await apiFetch(`${ACCOUNTING_API}/entries/${entry.id}/`, { method: "DELETE" })
      toast.success("Entry deleted.")
      onSaved()
      onClose()
    } catch (error) {
      toast.error(apiErrorMessage(error, "Failed to delete the entry."))
    }
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">
            {entry ? `${directionLabel[entry.direction]} ${entry.number || "(draft)"}` : "New entry"}
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {entry
              ? `${sourceLabel[entry.source]}${entry.created_by_name ? ` · ${entry.created_by_name}` : ""}`
              : `${book.name} · the day the money moved counts (tax records are cash-basis).`}
          </DialogDescription>
        </DialogHeader>

        <div className="inline-flex rounded-md border border-input p-0.5" role="group" aria-label="Income or expense">
          {(["income", "expense"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={direction === value}
              onClick={() => {
                if (value !== direction) setCategoryId("")
                setDirection(value)
              }}
              className={cn(
                "rounded px-3 py-1 text-sm transition-colors",
                direction === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {directionLabel[value]}
            </button>
          ))}
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Amount">
            <Input value={amount} inputMode="decimal" autoFocus className="text-right tabular-nums" onChange={(event) => setAmount(event.target.value)} />
          </Field>
          <Field label="Currency">
            <CurrencySelect aria-label="Currency" value={currency} onChange={setCurrency} />
          </Field>
          <Field label="Date">
            <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          </Field>
        </div>
        {foreign && (
          <Field label={`Rate (${book.currency} per 1 ${currency.trim().toUpperCase()})`} hint="Empty: today's rate from Settings → Currencies.">
            <Input value={rate} inputMode="decimal" className="w-40 text-right" onChange={(event) => setRate(event.target.value)} />
          </Field>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Category">
            <select
              value={categoryId}
              onChange={(event) => {
                setCategoryId(event.target.value)
                setTaxRelevant(null)
              }}
              className={cn(fieldClass, "h-9")}
            >
              <option value="">Pick a category…</option>
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                  {option.tax_relevant ? "" : " (not in the tax base)"}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Payment">
            <select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as PaymentMethod)} className={cn(fieldClass, "h-9")}>
              {Object.entries(paymentMethodLabel).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {category && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={taxRelevant ?? category.tax_relevant}
              onChange={(event) => setTaxRelevant(event.target.checked)}
            />
            Counts toward the tax base{taxRelevant !== null && taxRelevant !== category.tax_relevant ? " (differs from the category)" : ""}
          </label>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={direction === "income" ? "From whom" : "To whom"}>
            <Input value={counterparty} onChange={(event) => setCounterparty(event.target.value)} />
          </Field>
          <Field label="Document number" hint="Invoice, receipt or statement number.">
            <Input value={documentNumber} onChange={(event) => setDocumentNumber(event.target.value)} />
          </Field>
        </div>
        <Field label="Description">
          <Input value={description} maxLength={500} onChange={(event) => setDescription(event.target.value)} />
        </Field>

        <section className="space-y-1.5">
          <div className="text-sm font-medium">Linked to</div>
          {savedLinks.length === 0 && newLinks.length === 0 && (
            <p className="text-xs text-muted-foreground">Nothing yet. Link the order, invoice, payment or purchase it is about.</p>
          )}
          <div className="flex flex-wrap gap-1.5">
            {savedLinks.map((link) => (
              <LinkChip
                key={link.id}
                title={link.target_title}
                label={link.label}
                path={link.path}
                url={link.url}
                onRemove={() => setRemovedLinks((previous) => [...previous, link.id])}
              />
            ))}
            {newLinks.map((link, index) => (
              <LinkChip
                key={`new-${index}`}
                title={link.title}
                label={link.label}
                url={link.url}
                onRemove={() => setNewLinks((previous) => previous.filter((_item, at) => at !== index))}
              />
            ))}
          </div>
          <LinkPicker onPick={(link) => setNewLinks((previous) => [...previous, link])} />
        </section>

        {entry ? (
          <div className="grid gap-4 border-t border-border/60 pt-3 md:grid-cols-2">
            <section className="space-y-1.5">
              <div className="text-sm font-medium">Attachments</div>
              <p className="text-xs text-muted-foreground">The receipt, the supplier's invoice, a statement — PDFs open in the viewer.</p>
              <AttachmentGallery target="accounting.entry" targetId={entry.id} />
            </section>
            <section className="space-y-1.5">
              <div className="text-sm font-medium">Comments</div>
              <NotesPanel target="accounting.entry" targetId={entry.id} emptyText="No comments yet." />
            </section>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Attachments (e.g. a PDF receipt) and comments can be added once the entry is saved.</p>
        )}

        {problem && <p className="text-xs font-medium text-rose-600">{problem}</p>}

        <DialogFooter className="gap-2 sm:justify-between sm:space-x-0">
          <div>
            {entry && (
              <Button type="button" variant="ghost" className="text-rose-600 hover:text-rose-700" onClick={() => void remove()}>
                Delete
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            {(!entry || entry.status === "draft") && (
              <Button type="button" variant="outline" disabled={Boolean(problem) || busy} onClick={() => void save(false)}>
                {entry ? "Save draft" : "Save as draft"}
              </Button>
            )}
            {!entry && onCreated && (
              <Button type="button" variant="outline" disabled={Boolean(problem) || busy} onClick={() => void save(true, true)}>
                Add and attach files
              </Button>
            )}
            <Button type="button" disabled={Boolean(problem) || busy} onClick={() => void save(true)}>
              {entry ? (entry.status === "draft" ? "Save and post" : "Save") : "Add entry"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function LinkChip({
  title,
  label,
  path,
  url,
  onRemove,
}: {
  title: string
  label: string
  path?: string
  url?: string
  onRemove: () => void
}) {
  const text = (
    <>
      <span className="text-muted-foreground">{title}:</span> <span className="font-medium">{label}</span>
    </>
  )
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-muted/40 py-0.5 pl-2.5 pr-1 text-xs">
      {path ? (
        <Link to={path} className="truncate hover:underline">
          {text}
        </Link>
      ) : url ? (
        <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 truncate hover:underline">
          {text}
          <ExternalLink className="h-3 w-3 shrink-0" />
        </a>
      ) : (
        <span className="truncate">{text}</span>
      )}
      <button type="button" aria-label={`Remove the link to ${label}`} className="rounded-full p-0.5 hover:bg-muted" onClick={onRemove}>
        <X className="h-3 w-3" />
      </button>
    </span>
  )
}

/** Search an intranet object of one kind, or type an outside URL, and add it as a link. */
function LinkPicker({ onPick }: { onPick: (link: PendingLink) => void }) {
  const { data: targets } = useLinkTargets()
  const [target, setTarget] = useState("invoicing.order")
  const [query, setQuery] = useState("")
  const [urlLabel, setUrlLabel] = useState("")
  const isUrl = target === "url"
  const { data: found, isFetching } = useQuery<LinkCandidate[]>({
    queryKey: ["accounting-link-search", target, query],
    queryFn: () =>
      apiFetch<LinkCandidate[]>(`${ACCOUNTING_API}/link-targets/?target=${encodeURIComponent(target)}&q=${encodeURIComponent(query)}`),
    enabled: !isUrl && query.trim().length > 0,
    staleTime: 30_000,
  })

  return (
    <div className="space-y-1.5 rounded-md border border-dashed border-border p-2">
      <div className="flex flex-wrap gap-2">
        <select
          aria-label="Kind of object to link"
          value={target}
          onChange={(event) => {
            setTarget(event.target.value)
            setQuery("")
          }}
          className={cn(fieldClass, "h-8 w-52")}
        >
          {(targets ?? []).map((item) => (
            <option key={item.key} value={item.key}>
              {item.title}
            </option>
          ))}
          <option value="url">Outside link (URL)</option>
        </select>
        <Input
          aria-label={isUrl ? "Outside link URL" : "Search to link"}
          placeholder={isUrl ? "https://…" : "Search by number, name…"}
          className="h-8 min-w-40 flex-1"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {isUrl && (
          <>
            <Input
              aria-label="Outside link label"
              placeholder="Label, e.g. Contract"
              className="h-8 w-40"
              value={urlLabel}
              onChange={(event) => setUrlLabel(event.target.value)}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8"
              disabled={!/^https?:\/\//.test(query.trim())}
              onClick={() => {
                onPick({ target: "url", title: "Link", url: query.trim(), label: urlLabel.trim() || query.trim() })
                setQuery("")
                setUrlLabel("")
              }}
            >
              <Plus />
              Add link
            </Button>
          </>
        )}
      </div>
      {!isUrl && query.trim() && (
        <div className="max-h-40 overflow-y-auto">
          {isFetching && !found ? (
            <p className="px-1 text-xs text-muted-foreground">Searching…</p>
          ) : found?.length ? (
            found.map((candidate) => (
              <button
                key={candidate.object_id}
                type="button"
                className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-xs hover:bg-muted"
                onClick={() => {
                  onPick({
                    target: candidate.target,
                    title: targets?.find((item) => item.key === candidate.target)?.title ?? candidate.target,
                    object_id: candidate.object_id,
                    label: candidate.label,
                  })
                  setQuery("")
                }}
              >
                <Link2 className="h-3 w-3 shrink-0 text-muted-foreground" />
                <span className="truncate">{candidate.label}</span>
              </button>
            ))
          ) : (
            <p className="px-1 text-xs text-muted-foreground">Nothing found.</p>
          )}
        </div>
      )}
    </div>
  )
}
