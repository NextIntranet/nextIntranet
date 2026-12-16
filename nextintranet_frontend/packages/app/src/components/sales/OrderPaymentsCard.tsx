import { useEffect, useState, type ReactNode } from "react"
import { Link2, Lock, Pencil, Plus } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { confirmAction } from "@/components/ConfirmDialog"
import { cn } from "@/lib/utils"

import { useOrderAction } from "./CommitField"
import {
  Field,
  SectionCard,
  docTypeLabel,
  fieldClass,
  formatDate,
  formatMoney,
  parseDecimal,
  todayIso,
  trimDecimal,
  type OrderDetail,
  type OrderDocument,
  type OrderPaymentRow,
} from "./shared"
import { ApproxInBase } from "./useCurrencies"

/** Proforma invoices and invoices a payment can go to: not cancelled. */
export function paymentDocuments(order: OrderDetail): OrderDocument[] {
  return order.documents.filter((document) => document.doc_type !== "quote" && document.status !== "cancelled")
}

/**
 * The document a new payment goes to by default. Once the order is invoiced the invoice asks
 * for whatever is left; before that, the proforma invoices do.
 */
function defaultDocument(order: OrderDetail): OrderDocument | undefined {
  const payable = paymentDocuments(order)
  const invoices = payable.filter((document) => document.doc_type === "invoice")
  return (invoices.length ? invoices : payable).find((document) => document.status === "issued")
}

export interface PaymentBody {
  paid_at: string
  amount: string
  note: string
  /** Empty for a payment without a document. */
  document_id: string
}

/** Recording, changing and taking back payments of the order; every answer is the whole order. */
export function useOrderPayments(order: OrderDetail) {
  const action = useOrderAction(order.id)
  const record = (body: PaymentBody, onDone?: () => void) =>
    action.mutate(
      { path: "payments/", method: "POST", body: { ...body, document_id: body.document_id || null } },
      {
        onSuccess: () => {
          toast.success(Number(body.amount) < 0 ? "Refund recorded." : "Payment recorded.")
          onDone?.()
        },
      },
    )
  const update = (payment: OrderPaymentRow, body: Record<string, unknown>, onDone?: () => void) =>
    action.mutate(
      { path: `payments/${payment.id}/`, method: "PATCH", body },
      {
        onSuccess: () => {
          toast.success("Payment saved.")
          onDone?.()
        },
      },
    )
  const remove = (payment: OrderPaymentRow, onDone?: () => void) =>
    action.mutate(
      { path: `payments/${payment.id}/`, method: "DELETE" },
      {
        onSuccess: () => {
          toast.success("Payment removed.")
          onDone?.()
        },
      },
    )
  return { record, update, remove, busy: action.isPending }
}

/** Money received for the order or given back, which document it went to, and what is left or paid over. */
export function OrderPaymentsCard({ order, canEdit }: { order: OrderDetail; canEdit: boolean }) {
  const { record, update, remove, busy } = useOrderPayments(order)
  const [dialogOpen, setDialogOpen] = useState(false)
  // The payment open in the edit dialog.
  const [editing, setEditing] = useState<OrderPaymentRow | null>(null)
  const { currency, payment: summary } = order
  const documents = paymentDocuments(order)
  const rows = [...order.payments].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)
  const over = Number(summary.overpaid_amount)
  const requested = Number(summary.paid_amount) + Number(summary.unpaid_amount) - over
  const overdue = summary.state === "overdue"

  return (
    <SectionCard
      title="Payments"
      summary={
        rows.length === 0 && documents.length === 0
          ? "Nothing requested yet"
          : over > 0
            ? `Paid over by ${formatMoney(over, currency)}`
            : Number(summary.unpaid_amount) > 0
              ? `Received ${formatMoney(summary.paid_amount, currency)} · ${formatMoney(summary.unpaid_amount, currency)} left${
                  overdue ? " · overdue" : ""
                }`
              : `Received ${formatMoney(summary.paid_amount, currency)}`
      }
      actions={
        // Always available: money may come before any document, and refunds go here too.
        canEdit ? (
          <Button variant="outline" size="sm" className="h-8" onClick={() => setDialogOpen(true)}>
            <Plus />
            Record payment
          </Button>
        ) : undefined
      }
    >
      <dl className="grid grid-cols-3 divide-x divide-border/60 border-b border-border/60">
        <SummaryValue label="Requested" value={formatMoney(requested, currency)} />
        <SummaryValue
          label="Received"
          value={formatMoney(summary.paid_amount, currency)}
          approx={<ApproxInBase rows={[{ currency, amount: summary.paid_amount }]} />}
          tone={Number(summary.paid_amount) > 0 ? "good" : undefined}
        />
        {over > 0 ? (
          <SummaryValue
            label="Paid over"
            value={formatMoney(over, currency)}
            detail="Give it back with a negative payment, or ask for it on a document."
            tone="bad"
          />
        ) : (
          <SummaryValue
            label="Left to pay"
            value={formatMoney(summary.unpaid_amount, currency)}
            approx={<ApproxInBase rows={[{ currency, amount: summary.unpaid_amount }]} />}
            detail={
              summary.next_due_date && Number(summary.unpaid_amount) > 0
                ? `${overdue ? "overdue since" : "due"} ${formatDate(summary.next_due_date)}`
                : undefined
            }
            tone={overdue ? "bad" : undefined}
          />
        )}
      </dl>

      {rows.length === 0 ? (
        <p className="px-4 py-5 text-center text-sm text-muted-foreground">
          Nothing received yet. A payment can go to a proforma invoice or an invoice, or to the order alone.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-border/60 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-1.5 font-semibold">Received on</th>
                <th className="px-2 py-1.5 font-semibold">Document</th>
                <th className="px-2 py-1.5 font-semibold">Note</th>
                <th className="px-2 py-1.5 text-right font-semibold">Amount</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {rows.map((payment) => {
                const refund = Number(payment.amount) < 0
                return (
                  <tr
                    key={payment.id}
                    className={cn(
                      "group border-b border-border/40 last:border-b-0",
                      canEdit && "cursor-pointer hover:bg-muted/40",
                    )}
                    onClick={canEdit ? () => setEditing(payment) : undefined}
                  >
                    <td className="whitespace-nowrap px-4 py-1 tabular-nums">{formatDate(payment.date)}</td>
                    <td className="whitespace-nowrap px-2 py-1">
                      {payment.document_number ? (
                        <>
                          <span className="font-medium">{payment.document_number}</span>
                          <span className="ml-1.5 text-xs text-muted-foreground">
                            {payment.document_type ? docTypeLabel[payment.document_type] : ""}
                            {payment.document_status === "cancelled" ? " (cancelled)" : ""}
                          </span>
                        </>
                      ) : (
                        <span className="text-muted-foreground">No document</span>
                      )}
                    </td>
                    <td className="max-w-64 px-2 py-1 text-muted-foreground">
                      <div className="flex items-center gap-1">
                        <span className="min-w-0 flex-1 truncate" title={payment.note}>
                          {payment.note}
                        </span>
                        <PaymentMetadata metadata={payment.metadata} />
                        {payment.locked_by && (
                          <span title={`Deducted on invoice ${payment.locked_by}`} className="shrink-0">
                            <Lock className="h-3 w-3" />
                          </span>
                        )}
                      </div>
                    </td>
                    <td
                      className={cn("whitespace-nowrap px-2 py-1 text-right font-medium tabular-nums", refund && "text-rose-600")}
                      title={refund ? "Money given back" : undefined}
                    >
                      {refund && <span className="mr-1.5 text-[11px] font-normal">refund</span>}
                      {formatMoney(payment.amount, currency)}
                    </td>
                    <td className="py-1 pr-2 text-right">
                      {canEdit && (
                        <Pencil
                          className="ml-auto h-3.5 w-3.5 text-muted-foreground opacity-0 group-hover:opacity-100"
                          aria-hidden
                        />
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <EditPaymentDialog
        payment={editing}
        order={order}
        busy={busy}
        onClose={() => setEditing(null)}
        onSave={(payment, body) => update(payment, body, () => setEditing(null))}
        onRemove={(payment) => remove(payment, () => setEditing(null))}
      />
      <RecordPaymentDialog
        open={dialogOpen}
        order={order}
        busy={busy}
        onClose={() => setDialogOpen(false)}
        onRecord={(body) => record(body, () => setDialogOpen(false))}
      />
    </SectionCard>
  )
}

function SummaryValue({
  label,
  value,
  approx,
  detail,
  tone,
}: {
  label: string
  value: string
  approx?: ReactNode
  detail?: string
  tone?: "good" | "bad"
}) {
  return (
    <div className="min-w-0 px-4 py-2">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "mt-0.5 truncate text-base font-semibold tabular-nums",
          tone === "good" && "text-green-700",
          tone === "bad" && "text-rose-600",
        )}
      >
        {value}
      </dd>
      {approx && <dd className="text-xs">{approx}</dd>}
      {detail && <dd className={cn("text-xs", tone === "bad" ? "text-rose-600" : "text-muted-foreground")}>{detail}</dd>}
    </div>
  )
}

/**
 * Records a payment: to a proforma invoice or an invoice of the order, or to the order alone.
 * A negative amount is money given back; more than is left is an overpayment.
 */
export function RecordPaymentDialog({
  open,
  order,
  documentId: presetDocumentId,
  busy,
  onClose,
  onRecord,
}: {
  open: boolean
  order: OrderDetail
  /** The document to start with; the order's open one when not given. */
  documentId?: string
  busy?: boolean
  onClose: () => void
  onRecord: (body: PaymentBody) => void
}) {
  const documents = paymentDocuments(order)
  const [documentId, setDocumentId] = useState("")
  const [paidAt, setPaidAt] = useState(todayIso())
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  const document = documents.find((candidate) => candidate.id === documentId)

  useEffect(() => {
    if (!open) return
    setDocumentId(presetDocumentId ?? defaultDocument(order)?.id ?? "")
    setPaidAt(todayIso())
    setNote("")
    // The dialog only resets when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    // Everything that is left on the chosen document; type less for a payment in part.
    if (!open) return
    setAmount(document && Number(document.remaining_amount) > 0 ? trimDecimal(document.remaining_amount) : "")
  }, [open, document?.id, document?.remaining_amount])

  if (!open) return null

  const currency = order.currency
  const remaining = document ? Number(document.remaining_amount) : 0
  const parsed = parseDecimal(amount)
  const paying = parsed === null ? null : Number(parsed)
  const problem = paying === null || paying === 0 ? "Enter the amount; money given back is negative." : null
  const outcome = (() => {
    if (paying === null || paying === 0) return ""
    if (paying < 0) return `A refund: ${formatMoney(-paying, currency)} given back to the customer.`
    if (!document) return "Not paired with a document; it counts toward the order and can be paired later."
    const left = Math.round((remaining - paying) * 100) / 100
    if (left > 0) return `A payment in part: ${formatMoney(left, currency)} stays to be paid.`
    if (left < 0) return `Pays the document and ${formatMoney(-left, currency)} over.`
    return "This pays the document in full."
  })()

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">Record payment</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {document
              ? `${docTypeLabel[document.doc_type]} ${document.number} · ${formatMoney(remaining, currency)} to pay`
              : `Order ${order.number} · ${formatMoney(order.payment.unpaid_amount, currency)} left to pay`}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (!problem && parsed !== null && paidAt) {
              onRecord({ paid_at: paidAt, amount: parsed, note: note.trim(), document_id: document?.id ?? "" })
            }
          }}
        >
          <Field label="For document">
            <select
              value={documentId}
              onChange={(event) => setDocumentId(event.target.value)}
              className={cn(fieldClass, "h-9")}
            >
              <option value="">No document (the order only)</option>
              {documents.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {docTypeLabel[candidate.doc_type]} {candidate.number} ·{" "}
                  {formatMoney(candidate.remaining_amount, candidate.currency)} left
                </option>
              ))}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={`Amount in ${currency}`}>
              <Input
                value={amount}
                inputMode="decimal"
                autoFocus
                placeholder="-500 for a refund"
                className="text-right tabular-nums"
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => setAmount(event.target.value)}
              />
            </Field>
            <Field label="Received on">
              <Input type="date" value={paidAt} onChange={(event) => setPaidAt(event.target.value)} />
            </Field>
          </div>
          <Field label="Note" hint="Optional, e.g. first instalment or refund of the overpayment.">
            <Input value={note} maxLength={255} onChange={(event) => setNote(event.target.value)} />
          </Field>
          <p className={cn("text-xs", problem ? "font-medium text-rose-600" : "text-muted-foreground")}>
            {problem ?? outcome}
          </p>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={Boolean(problem) || !paidAt || busy}>
              Record payment
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** The metadata of a payment as editable text: one "key: value" per line. */
function metadataToText(metadata: Record<string, unknown>): string {
  return Object.entries(metadata ?? {})
    .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join("\n")
}

/** Lines of "key: value" back to metadata; a value that reads as JSON (number, true, object) keeps its type. */
function textToMetadata(text: string): Record<string, unknown> | null {
  const result: Record<string, unknown> = {}
  for (const line of text.split("\n")) {
    if (!line.trim()) continue
    const split = line.indexOf(":")
    if (split <= 0) return null
    const key = line.slice(0, split).trim()
    const raw = line.slice(split + 1).trim()
    let value: unknown = raw
    try {
      if (/^(-?\d|true$|false$|null$|[[{"])/.test(raw)) value = JSON.parse(raw)
    } catch {
      value = raw
    }
    result[key] = value
  }
  return result
}

/** Everything about one payment in one place: its document, amount, date, note and metadata, and removing it. */
function EditPaymentDialog({
  payment,
  order,
  busy,
  onClose,
  onSave,
  onRemove,
}: {
  payment: OrderPaymentRow | null
  order: OrderDetail
  busy?: boolean
  onClose: () => void
  onSave: (payment: OrderPaymentRow, body: Record<string, unknown>) => void
  onRemove: (payment: OrderPaymentRow) => void
}) {
  const [documentId, setDocumentId] = useState("")
  const [paidAt, setPaidAt] = useState("")
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  const [metadata, setMetadata] = useState("")

  useEffect(() => {
    if (!payment) return
    setDocumentId(payment.document_id ?? "")
    setPaidAt(payment.date)
    setAmount(trimDecimal(payment.amount))
    setNote(payment.note)
    setMetadata(metadataToText(payment.metadata))
  }, [payment])

  if (!payment) return null

  const locked = payment.locked_by
  const currency = order.currency
  const documents = paymentDocuments(order)
  const parsed = parseDecimal(amount)
  const parsedMetadata = textToMetadata(metadata)
  const problem =
    parsed === null || Number(parsed) === 0
      ? "Enter the amount; money given back is negative."
      : parsedMetadata === null
        ? "Write the metadata as one \"key: value\" per line."
        : !paidAt
          ? "Pick the date."
          : null

  const save = () => {
    if (problem || parsed === null || parsedMetadata === null) return
    const body: Record<string, unknown> = {}
    if (note.trim() !== payment.note) body.note = note.trim()
    // Metadata is merged on the server: keys that were deleted here are sent as null.
    const removed = Object.keys(payment.metadata ?? {}).filter((key) => !(key in parsedMetadata))
    if (metadataToText(parsedMetadata) !== metadataToText(payment.metadata) || removed.length) {
      body.metadata = { ...parsedMetadata, ...Object.fromEntries(removed.map((key) => [key, null])) }
    }
    if (!locked) {
      if (Number(parsed) !== Number(payment.amount)) body.amount = parsed
      if (paidAt !== payment.date) body.paid_at = paidAt
      if (documentId !== (payment.document_id ?? "")) body.document_id = documentId || null
    }
    if (Object.keys(body).length === 0) onClose()
    else onSave(payment, body)
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">Payment of {formatDate(payment.date)}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {formatMoney(payment.amount, currency)}
            {payment.document_number ? ` · ${payment.document_number}` : " · no document"}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          {locked && (
            <p className="flex gap-2 rounded-md border border-border bg-muted/50 p-2.5 text-xs text-muted-foreground">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              Invoice {locked} deducted this payment as an advance, so its document, amount and date stay as they
              are and it cannot be removed. Cancel the invoice first to change them. The note and metadata can be
              changed.
            </p>
          )}
          <Field label="For document">
            <select
              value={documentId}
              disabled={Boolean(locked)}
              onChange={(event) => setDocumentId(event.target.value)}
              className={cn(fieldClass, "h-9")}
            >
              <option value="">No document (the order only)</option>
              {payment.document_id && payment.document_status === "cancelled" && (
                <option value={payment.document_id} disabled>
                  {payment.document_number} (cancelled)
                </option>
              )}
              {documents.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {docTypeLabel[candidate.doc_type]} {candidate.number}
                </option>
              ))}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={`Amount in ${currency}`}>
              <Input
                value={amount}
                inputMode="decimal"
                disabled={Boolean(locked)}
                className="text-right tabular-nums"
                onChange={(event) => setAmount(event.target.value)}
              />
            </Field>
            <Field label="Received on">
              <Input type="date" value={paidAt} disabled={Boolean(locked)} onChange={(event) => setPaidAt(event.target.value)} />
            </Field>
          </div>
          <Field label="Note">
            <Input value={note} maxLength={255} autoFocus onChange={(event) => setNote(event.target.value)} />
          </Field>
          <Field label="Metadata" hint='One "key: value" per line, e.g. bank_transaction_id: 2026-0042.'>
            <textarea
              value={metadata}
              rows={3}
              spellCheck={false}
              className={cn(fieldClass, "font-mono text-xs")}
              onChange={(event) => setMetadata(event.target.value)}
            />
          </Field>
          {problem && <p className="text-xs font-medium text-rose-600">{problem}</p>}
          <DialogFooter className="gap-2 sm:justify-between sm:space-x-0">
            <Button
              type="button"
              variant="ghost"
              className="text-rose-600 hover:text-rose-700"
              disabled={Boolean(locked) || busy}
              onClick={async () => {
                const label = `${formatMoney(payment.amount, currency)} of ${formatDate(payment.date)}`
                if (await confirmAction(`Remove the payment of ${label}? It is taken off the order and its document.`)) {
                  onRemove(payment)
                }
              }}
            >
              Remove
            </Button>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={Boolean(problem) || busy}>
                Save
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** A small mark on a payment that carries metadata, e.g. the bank transaction it was paired with; hover shows it. */
function PaymentMetadata({ metadata }: { metadata: Record<string, unknown> | undefined }) {
  const entries = Object.entries(metadata ?? {})
  if (entries.length === 0) return null
  const text = entries
    .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join("\n")
  return (
    <span className="shrink-0 cursor-help text-sky-600" title={text} aria-label={`Metadata: ${text}`}>
      <Link2 className="h-3.5 w-3.5" />
    </span>
  )
}
