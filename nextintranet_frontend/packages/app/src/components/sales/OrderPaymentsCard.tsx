import { useEffect, useState, type ReactNode } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { Plus, X } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

import {
  Field,
  SALES_API,
  SectionCard,
  apiErrorMessage,
  docTypeLabel,
  fieldClass,
  formatDate,
  formatMoney,
  parseDecimal,
  todayIso,
  trimDecimal,
  type DocumentPayment,
  type OrderDetail,
  type OrderDocument,
} from "./shared"
import { ApproxInBase } from "./useCurrencies"

/** Proforma invoices and invoices that still count: not cancelled. */
function payableDocuments(order: OrderDetail): OrderDocument[] {
  return order.documents.filter((document) => document.doc_type !== "quote" && document.status !== "cancelled")
}

/**
 * The documents a payment can be recorded for. Once the order is invoiced the invoice asks
 * for whatever is left, so payments go to it; before that, to the proforma invoices.
 */
export function paymentTargets(order: OrderDetail): OrderDocument[] {
  const payable = payableDocuments(order)
  const invoices = payable.filter((document) => document.doc_type === "invoice")
  return (invoices.length ? invoices : payable).filter((document) => document.status === "issued")
}

export interface PaymentBody {
  paid_at: string
  amount: string
  note: string
}

/** Recording and taking back payments of the order's documents; both refresh the order. */
export function useDocumentPayments(order: OrderDetail) {
  const queryClient = useQueryClient()
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["sales-order", order.id] })
    queryClient.invalidateQueries({ queryKey: ["sales-orders"] })
  }

  const record = useMutation({
    mutationFn: ({ document, body }: { document: OrderDocument; body: PaymentBody }) =>
      apiFetch<OrderDocument>(`${SALES_API}/documents/${document.id}/pay/`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: (document) => {
      refresh()
      toast.success(
        document.status === "paid"
          ? `${document.number} is paid.`
          : `Payment recorded; ${formatMoney(document.remaining_amount, document.currency)} is left on ${document.number}.`,
      )
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to record the payment.")),
  })

  const remove = useMutation({
    mutationFn: ({ document, payment }: { document: OrderDocument; payment: DocumentPayment }) =>
      apiFetch<OrderDocument>(`${SALES_API}/documents/${document.id}/payments/${payment.id}/`, { method: "DELETE" }),
    onSuccess: () => {
      refresh()
      toast.success("Payment removed.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to remove the payment.")),
  })

  return { record, remove }
}

/** Incoming payments of the order: what was received, for which document, and what is left. */
export function OrderPaymentsCard({ order, canEdit }: { order: OrderDetail; canEdit: boolean }) {
  const { record, remove } = useDocumentPayments(order)
  const [dialogOpen, setDialogOpen] = useState(false)
  const { currency, payment: summary } = order
  const payable = payableDocuments(order)
  const targets = paymentTargets(order)
  const invoiced = payable.some((document) => document.doc_type === "invoice")
  const rows = payable
    .flatMap((document) => document.payments.map((payment) => ({ document, payment })))
    .sort((a, b) => a.payment.date.localeCompare(b.payment.date) || a.payment.id - b.payment.id)
  const requested = Number(summary.paid_amount) + Number(summary.unpaid_amount)
  const overdue = summary.state === "overdue"

  return (
    <SectionCard
      title="Payments"
      summary={
        payable.length === 0
          ? "Nothing requested yet"
          : Number(summary.unpaid_amount) > 0
            ? `Received ${formatMoney(summary.paid_amount, currency)} · ${formatMoney(summary.unpaid_amount, currency)} left${
                overdue ? " · overdue" : ""
              }`
            : `Paid in full · ${formatMoney(summary.paid_amount, currency)}`
      }
      actions={
        canEdit && targets.length > 0 ? (
          <Button variant="outline" size="sm" className="h-8" onClick={() => setDialogOpen(true)}>
            <Plus />
            Record payment
          </Button>
        ) : undefined
      }
    >
      {payable.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">
          Payments are recorded against a proforma invoice or an invoice. Issue one first.
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-3 divide-x divide-border/60 border-b border-border/60">
            <SummaryValue label="Requested" value={formatMoney(requested, currency)} />
            <SummaryValue
              label="Received"
              value={formatMoney(summary.paid_amount, currency)}
              approx={<ApproxInBase rows={[{ currency, amount: summary.paid_amount }]} />}
              tone={Number(summary.paid_amount) > 0 ? "good" : undefined}
            />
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
          </dl>

          {rows.length === 0 ? (
            <p className="px-4 py-5 text-center text-sm text-muted-foreground">Nothing received yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border/60 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <th className="px-4 py-2 font-semibold">Received on</th>
                    <th className="px-2 py-2 font-semibold">Document</th>
                    <th className="px-2 py-2 font-semibold">Note</th>
                    <th className="px-2 py-2 text-right font-semibold">Amount</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ document, payment }) => {
                    // A proforma's payments are part of the invoice once the order is invoiced.
                    const settled = invoiced && document.doc_type === "proforma"
                    return (
                      <tr key={payment.id} className="border-b border-border/40 last:border-b-0">
                        <td className="whitespace-nowrap px-4 py-2 tabular-nums">{formatDate(payment.date)}</td>
                        <td className="whitespace-nowrap px-2 py-2">
                          <span className="font-medium">{document.number}</span>
                          <span className="ml-1.5 text-xs text-muted-foreground">{docTypeLabel[document.doc_type]}</span>
                        </td>
                        <td className="max-w-56 truncate px-2 py-2 text-muted-foreground" title={payment.note}>
                          {payment.note}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-right font-medium tabular-nums">
                          {formatMoney(payment.amount, document.currency)}
                        </td>
                        <td className="py-2 pr-2 text-right">
                          {canEdit && !settled && (
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7"
                              aria-label={`Remove the payment of ${formatDate(payment.date)}`}
                              title="Remove this payment"
                              disabled={remove.isPending}
                              onClick={() => {
                                const amount = formatMoney(payment.amount, document.currency)
                                if (window.confirm(`Remove the payment of ${amount} from ${document.number}?`)) {
                                  remove.mutate({ document, payment })
                                }
                              }}
                            >
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      <RecordPaymentDialog
        open={dialogOpen}
        targets={targets}
        busy={record.isPending}
        onClose={() => setDialogOpen(false)}
        onRecord={(document, body) => {
          record.mutate({ document, body })
          setDialogOpen(false)
        }}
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
    <div className="min-w-0 px-4 py-2.5">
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
 * Records money received. Given `targets`, it asks which document the money is for;
 * the amount starts as everything that is left on it, and less makes a payment in part.
 */
export function RecordPaymentDialog({
  open,
  targets,
  busy,
  onClose,
  onRecord,
}: {
  open: boolean
  /** The documents to choose from; with one, there is nothing to choose. */
  targets: OrderDocument[]
  busy?: boolean
  onClose: () => void
  onRecord: (document: OrderDocument, body: PaymentBody) => void
}) {
  const [documentId, setDocumentId] = useState("")
  const [paidAt, setPaidAt] = useState(todayIso())
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  const document = targets.find((target) => target.id === documentId) ?? targets[0]

  useEffect(() => {
    if (!open) return
    setDocumentId(targets[0]?.id ?? "")
    setPaidAt(todayIso())
    setNote("")
    // The targets are re-created on every render; the dialog only resets when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    // Everything that is left on the chosen document; type less for a payment in part.
    if (open && document) setAmount(trimDecimal(document.remaining_amount))
  }, [open, document?.id, document?.remaining_amount])

  if (!open || !document) return null

  const remaining = Number(document.remaining_amount)
  const parsed = parseDecimal(amount)
  const paying = parsed === null ? null : Number(parsed)
  const problem =
    paying === null || paying <= 0
      ? "Enter the amount that was paid."
      : paying > remaining
        ? `Only ${formatMoney(remaining, document.currency)} is left to pay.`
        : null
  const left = paying === null ? remaining : Math.round((remaining - paying) * 100) / 100

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">Record payment</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {docTypeLabel[document.doc_type]} {document.number} · {formatMoney(remaining, document.currency)} to pay
            {Number(document.paid_amount) > 0
              ? `, ${formatMoney(document.paid_amount, document.currency)} already paid`
              : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (!problem && parsed !== null && paidAt) onRecord(document, { paid_at: paidAt, amount: parsed, note: note.trim() })
          }}
        >
          {targets.length > 1 && (
            <Field label="For document">
              <select
                value={document.id}
                onChange={(event) => setDocumentId(event.target.value)}
                className={cn(fieldClass, "h-9")}
              >
                {targets.map((target) => (
                  <option key={target.id} value={target.id}>
                    {docTypeLabel[target.doc_type]} {target.number} · {formatMoney(target.remaining_amount, target.currency)} left
                  </option>
                ))}
              </select>
            </Field>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label={`Amount in ${document.currency}`}>
              <Input
                value={amount}
                inputMode="decimal"
                autoFocus
                className="text-right tabular-nums"
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => setAmount(event.target.value)}
              />
            </Field>
            <Field label="Received on">
              <Input type="date" value={paidAt} onChange={(event) => setPaidAt(event.target.value)} />
            </Field>
          </div>
          <Field label="Note" hint="Optional, e.g. first instalment.">
            <Input value={note} maxLength={255} onChange={(event) => setNote(event.target.value)} />
          </Field>
          <p className={cn("text-xs", problem ? "font-medium text-rose-600" : "text-muted-foreground")}>
            {problem ??
              (left > 0
                ? `A payment in part: ${formatMoney(left, document.currency)} stays to be paid.`
                : "This pays the document in full.")}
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
