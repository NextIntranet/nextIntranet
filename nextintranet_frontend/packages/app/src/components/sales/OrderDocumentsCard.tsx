import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { Ban, CheckCircle2, Download, Eye, FileText, MoreHorizontal, Plus, RefreshCw, Undo2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { usePdfViewer } from "@/components/pdf/PdfViewer"
import { downloadAuthed } from "@/lib/download"
import { cn } from "@/lib/utils"

import { useOrderAction } from "./CommitField"
import { RecordPaymentDialog, useOrderPayments } from "./OrderPaymentsCard"
import {
  DocumentStatusBadge,
  Field,
  SALES_API,
  SectionCard,
  addDaysIso,
  apiErrorMessage,
  bankAccountLabel,
  daysBetweenIso,
  docLanguageLabel,
  docTypeLabel,
  fieldClass,
  formatDate,
  formatMoney,
  type DocType,
  type OrderDetail,
  type OrderDocument,
} from "./shared"
import { usePaymentMethods } from "./useOrderOptions"
import { confirmAction } from "@/components/ConfirmDialog"

const DOC_TYPES: DocType[] = ["quote", "proforma", "invoice"]

const docTypeHint: Record<DocType, string> = {
  quote: "An offer for the customer. An order keeps one quote number; a further quote is its next version.",
  proforma: "A request for an advance payment. It is not a tax document.",
  invoice: "The final invoice. Paid proforma invoices of this order are deducted.",
}

function pdfErrorToast(error: unknown) {
  toast.error(apiErrorMessage(error, "Failed to generate the PDF."))
}

interface DocumentRequest {
  document: OrderDocument
  action: string
  body?: unknown
  method?: "POST" | "DELETE"
}

export function OrderDocumentsCard({ order, canEdit }: { order: OrderDetail; canEdit: boolean }) {
  const queryClient = useQueryClient()
  const [issueType, setIssueType] = useState<DocType | null>(null)
  const [paying, setPaying] = useState<OrderDocument | null>(null)
  const canIssue = canEdit && order.status !== "cancelled"
  const payments = useOrderPayments(order)

  const refreshOrder = () => {
    queryClient.invalidateQueries({ queryKey: ["sales-order", order.id] })
    queryClient.invalidateQueries({ queryKey: ["sales-orders"] })
  }

  const documentAction = useMutation({
    // `action` is the endpoint under the document: unpay, cancel or refresh.
    mutationFn: ({ document, action, body, method = "POST" }: DocumentRequest) =>
      apiFetch<OrderDocument>(`${SALES_API}/documents/${document.id}/${action}/`, {
        method,
        body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
      }),
    onSuccess: (_document, { action }) => {
      refreshOrder()
      toast.success(
        { unpay: "Marked as unpaid.", cancel: "Document cancelled.", refresh: "Updated from the order." }[action] ??
          "Saved.",
      )
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to update the document.")),
  })

  const { viewPdf } = usePdfViewer()
  const pdfPath = (document: OrderDocument) => `${SALES_API}/documents/${document.id}/pdf/`
  const pdfName = (document: OrderDocument) => `${document.doc_type}-${document.number}.pdf`
  const view = (document: OrderDocument) =>
    viewPdf({
      title: `${docTypeLabel[document.doc_type]} ${document.number}`,
      subtitle: [order.customer.name, formatDate(document.issue_date)].join(" · "),
      path: pdfPath(document),
      filename: pdfName(document),
    })

  return (
    <SectionCard
      title="Documents"
      summary={(() => {
        const active = order.documents.filter((document) => !["cancelled", "replaced"].includes(document.status))
        if (active.length === 0) return "Nothing issued yet"
        // The newest one says where the order stands.
        const latest = active[0]
        return `${active.length} · latest ${docTypeLabel[latest.doc_type].toLowerCase()} ${latest.number}`
      })()}
    >
      {canIssue && (
        <div className="flex flex-wrap gap-2 border-b border-border/60 px-4 py-2">
          {DOC_TYPES.map((docType) => (
            <Button key={docType} variant="outline" size="sm" onClick={() => setIssueType(docType)}>
              <Plus />
              {docTypeLabel[docType]}
            </Button>
          ))}
        </div>
      )}

      {order.documents.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">
          Nothing issued yet. Start with a quote, or go straight to an invoice.
        </p>
      ) : (
        <ul className="divide-y divide-border/50">
          {order.documents.map((document) => {
            const cancelled = document.status === "cancelled"
            // No longer in force: cancelled, or a quote that a newer version replaced.
            const inactive = cancelled || document.status === "replaced"
            const payable = document.doc_type !== "quote"
            return (
              <li key={document.id} className="px-4 py-1.5">
               <div className="flex items-start gap-3">
                <FileText
                  className={cn("mt-0.5 h-5 w-5 shrink-0", inactive ? "text-muted-foreground/50" : "text-muted-foreground")}
                />
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  title="View PDF"
                  onClick={() => view(document)}
                >
                  <div
                    className={cn(
                      "truncate text-sm font-medium",
                      inactive && "text-muted-foreground",
                      cancelled && "line-through",
                    )}
                  >
                    {document.number}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {docTypeLabel[document.doc_type]} · {formatDate(document.issue_date)}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {document.due_date && document.status === "issued" ? `due ${formatDate(document.due_date)}` : ""}
                    {document.valid_until && !inactive ? `valid until ${formatDate(document.valid_until)}` : ""}
                  </div>
                </button>
                <div className="shrink-0 space-y-0.5 text-right">
                  <div className="text-sm font-medium tabular-nums">{formatMoney(document.total, document.currency)}</div>
                  {payable &&
                    document.status === "issued" &&
                    (Number(document.advance_deducted) > 0 || Number(document.paid_amount) > 0) && (
                      <div className="text-xs tabular-nums text-muted-foreground">
                        to pay {formatMoney(document.remaining_amount, document.currency)}
                      </div>
                    )}
                  <DocumentStatusBadge document={document} />
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0" aria-label="Document actions">
                      <MoreHorizontal className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => view(document)}>
                      <Eye className="mr-2 h-4 w-4" />
                      View PDF
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => downloadAuthed(pdfPath(document), pdfName(document)).catch(pdfErrorToast)}>
                      <Download className="mr-2 h-4 w-4" />
                      Download PDF
                    </DropdownMenuItem>
                    {canEdit && !inactive && (
                      <>
                        <DropdownMenuSeparator />
                        {payable && (document.status === "issued" || document.status === "paid") && (
                          <DropdownMenuItem onClick={() => setPaying(document)}>
                            <CheckCircle2 className="mr-2 h-4 w-4" />
                            Record payment…
                          </DropdownMenuItem>
                        )}
                        {payable && document.status === "paid" && (
                          <DropdownMenuItem onClick={() => documentAction.mutate({ document, action: "unpay" })}>
                            <Undo2 className="mr-2 h-4 w-4" />
                            Mark as unpaid
                          </DropdownMenuItem>
                        )}
                        {document.doc_type !== "invoice" && document.status === "issued" && (
                          <DropdownMenuItem onClick={() => documentAction.mutate({ document, action: "refresh" })}>
                            <RefreshCw className="mr-2 h-4 w-4" />
                            Update from order
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem
                          className="text-rose-600 focus:text-rose-600"
                          onClick={async () => {
                            const label = `${docTypeLabel[document.doc_type]} ${document.number}`
                            // Money already received stays on the cancelled document and stops counting for the order.
                            const received = Number(document.paid_amount) > 0
                              ? ` Warning: ${formatMoney(document.paid_amount, document.currency)} was already received on it. ` +
                                "The payment stays on the order and counts toward its balance; " +
                                "in Payments you can move it to another document."
                              : ""
                            if (await confirmAction(`Cancel ${label}? It keeps its number and stays in the records as cancelled.${received}`)) {
                              documentAction.mutate({ document, action: "cancel" })
                            }
                          }}
                        >
                          <Ban className="mr-2 h-4 w-4" />
                          Cancel document
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
               </div>
              </li>
            )
          })}
        </ul>
      )}

      <IssueDocumentDialog order={order} docType={issueType} onClose={() => setIssueType(null)} />
      <RecordPaymentDialog
        open={paying !== null}
        order={order}
        documentId={paying?.id}
        busy={payments.busy}
        onClose={() => setPaying(null)}
        onRecord={(body) => payments.record(body, () => setPaying(null))}
      />
    </SectionCard>
  )
}

interface DocumentDefaults {
  number: string
  issue_date: string
  due_date: string | null
  taxable_date: string | null
  valid_until: string | null
  /** The seller's account for the order's currency, else the default one. */
  bank_account_id: string | null
  /** The order's payment method, else the default one. */
  payment_method_id: number | null
}

function IssueDocumentDialog({
  order,
  docType,
  onClose,
}: {
  order: OrderDetail
  docType: DocType | null
  onClose: () => void
}) {
  const action = useOrderAction(order.id)
  const { viewPdf } = usePdfViewer()
  const [form, setForm] = useState({
    number: "",
    issue_date: "",
    due_date: "",
    taxable_date: "",
    valid_until: "",
    payment_method_id: "",
    bank_account_id: "",
  })
  // The due date is entered as days after the issue date, or switched to an exact date.
  const [dueMode, setDueMode] = useState<DateMode>("days")
  const [dueDays, setDueDays] = useState("")
  // The validity of a quote, the same way: days from the issue date, or an exact date.
  const [validMode, setValidMode] = useState<DateMode>("days")
  const [validDays, setValidDays] = useState("")
  const { data: paymentMethods } = usePaymentMethods(Boolean(docType))

  const { data: defaults } = useQuery<DocumentDefaults>({
    queryKey: ["sales-document-defaults", order.id, docType],
    queryFn: () => apiFetch<DocumentDefaults>(`${SALES_API}/orders/${order.id}/document-defaults/?doc_type=${docType}`),
    enabled: Boolean(docType),
    gcTime: 0,
  })

  useEffect(() => {
    if (!defaults) return
    setForm({
      number: defaults.number,
      issue_date: defaults.issue_date,
      due_date: defaults.due_date ?? "",
      taxable_date: defaults.taxable_date ?? "",
      valid_until: defaults.valid_until ?? "",
      payment_method_id: defaults.payment_method_id === null ? "" : String(defaults.payment_method_id),
      bank_account_id: defaults.bank_account_id ?? "",
    })
    setDueMode("days")
    // The seller's due days, which the suggested due date was counted with.
    const days = defaults.due_date ? daysBetweenIso(defaults.issue_date, defaults.due_date) : null
    setDueDays(String(days ?? order.seller.default_due_days))
    setValidMode("days")
    const validFor = defaults.valid_until ? daysBetweenIso(defaults.issue_date, defaults.valid_until) : null
    setValidDays(validFor === null ? "" : String(validFor))
  }, [defaults, order.seller.default_due_days])

  if (!docType) return null

  const set = (field: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm((previous) => ({ ...previous, [field]: event.target.value }))
  const payable = docType !== "quote"
  const accounts = order.seller.bank_accounts
  const methods = (paymentMethods ?? []).filter(
    (method) => method.is_active || String(method.id) === form.payment_method_id,
  )
  // Without any method set up, documents are paid by bank transfer.
  const byTransfer = methods.find((method) => String(method.id) === form.payment_method_id)?.is_transfer ?? true
  const paidAdvances = order.documents.filter(
    (document) => document.doc_type === "proforma" && document.status !== "cancelled" && Number(document.paid_amount) > 0,
  )
  // Quotes still in force: a new quote is their next version and takes their place.
  const replacedQuotes = order.documents.filter(
    (document) => document.doc_type === "quote" && document.status === "issued",
  )
  // Unpaid proformas a new proforma cancels, so the customer is not asked to pay twice.
  const cancelledProformas = order.documents.filter(
    (document) => document.doc_type === "proforma" && document.status === "issued" && Number(document.paid_amount) === 0,
  )
  // In days mode the date follows the issue date.
  const dueDate = resolveDate(dueMode, dueDays, form.due_date, form.issue_date)
  const validUntil = resolveDate(validMode, validDays, form.valid_until, form.issue_date)

  const problem =
    payable && dueMode === "days" && parseDays(dueDays) === null
      ? "Enter the due date as a whole number of days."
      : docType === "quote" && validMode === "days" && validDays.trim() !== "" && parseDays(validDays) === null
      ? "Enter the validity as a whole number of days."
      : order.items.length === 0
      ? "Add at least one item first."
      : order.items.some((item) => !item.name.trim())
        ? "Every item needs a name."
        : null

  const issue = () =>
    action.mutate(
      {
        path: "documents/",
        method: "POST",
        body: {
          doc_type: docType,
          number: form.number.trim(),
          issue_date: form.issue_date || null,
          due_date: payable ? dueDate || null : null,
          taxable_date: form.taxable_date || null,
          valid_until: docType === "quote" ? validUntil || null : null,
          ...(form.payment_method_id ? { payment_method_id: Number(form.payment_method_id) } : {}),
          ...(payable && form.bank_account_id ? { bank_account_id: form.bank_account_id } : {}),
        },
      },
      {
        onSuccess: () => {
          toast.success(`${docTypeLabel[docType]} issued.`)
          onClose()
        },
      },
    )

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">Issue {docTypeLabel[docType].toLowerCase()}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">{docTypeHint[docType]}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Number" hint="Next in the series; change it to continue your own.">
            <Input value={form.number} onChange={set("number")} />
          </Field>
          <Field label="Issue date">
            <Input type="date" value={form.issue_date} onChange={set("issue_date")} />
          </Field>
          {payable && (
            <DateOrDaysField
              label="Due"
              modes={["In days", "Exact date"]}
              issueDate={form.issue_date}
              mode={dueMode}
              onModeChange={setDueMode}
              days={dueDays}
              onDaysChange={setDueDays}
              date={form.due_date}
              onDateChange={(due_date) => setForm((previous) => ({ ...previous, due_date }))}
              resolved={dueDate}
              resultText={(date) => `Due on ${formatDate(date)}.`}
            />
          )}
          {docType === "invoice" && order.seller.is_vat_payer && (
            <Field label="Date of taxable supply">
              <Input type="date" value={form.taxable_date} onChange={set("taxable_date")} />
            </Field>
          )}
          {docType === "quote" && (
            <DateOrDaysField
              label="Valid"
              modes={["For days", "Until date"]}
              issueDate={form.issue_date}
              mode={validMode}
              onModeChange={setValidMode}
              days={validDays}
              onDaysChange={setValidDays}
              date={form.valid_until}
              onDateChange={(valid_until) => setForm((previous) => ({ ...previous, valid_until }))}
              resolved={validUntil}
              resultText={(date) => `Valid until ${formatDate(date)}.`}
              optional
            />
          )}
          {payable && (
            <Field label="Payment method">
              <select
                value={form.payment_method_id}
                onChange={set("payment_method_id")}
                disabled={methods.length === 0}
                className={cn(fieldClass, "h-9")}
              >
                {methods.length === 0 && <option value="">Bank transfer</option>}
                {methods.map((method) => (
                  <option key={method.id} value={method.id}>
                    {method.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {payable && byTransfer && accounts.length > 0 && (
            <Field
              label="Paid to"
              className="sm:col-span-2"
              hint={`The document asks for ${order.currency}, whatever the currency of the account.`}
            >
              <select
                value={form.bank_account_id}
                onChange={set("bank_account_id")}
                disabled={accounts.length < 2}
                className={cn(fieldClass, "h-9")}
              >
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {bankAccountLabel(account)}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        {payable && byTransfer && accounts.length === 0 && (
          <p className="text-xs text-amber-700">
            The seller has no bank account yet, so the document will show none. Add one in Settings → Sales.
          </p>
        )}

        <div className="rounded-md bg-muted/50 px-3 py-2 text-sm">
          <div className="flex justify-between">
            <span className="text-muted-foreground">
              {order.items.length} items · {docLanguageLabel[order.language]} ·{" "}
              {order.seller.is_vat_payer ? "total incl. VAT" : "total"}
            </span>
            <span className="font-semibold tabular-nums">{formatMoney(order.totals.total, order.currency)}</span>
          </div>
          {docType === "invoice" && paidAdvances.length > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">
              What was paid on proforma {paidAdvances.map((document) => document.number).join(", ")} will be deducted
              if an earlier invoice did not do so.
            </p>
          )}
          {docType === "quote" && replacedQuotes.length > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">
              This is a new version of the order's quote: it keeps the quote number with a version added, and{" "}
              {replacedQuotes.map((document) => document.number).join(", ")} will be marked as replaced. To change the
              current quote without a new version, use Update from order.
            </p>
          )}
          {docType === "proforma" && cancelledProformas.length > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">
              The new proforma takes the place of the unpaid{" "}
              {cancelledProformas.map((document) => document.number).join(", ")}, which will be cancelled. A proforma
              that was paid in part stays.
            </p>
          )}
          {problem && <p className="mt-1 text-xs font-medium text-rose-600">{problem}</p>}
        </div>

        <DialogFooter className="gap-2 sm:justify-between sm:space-x-0">
          <Button
            type="button"
            variant="ghost"
            disabled={Boolean(problem)}
            onClick={() =>
              viewPdf({
                title: `${docTypeLabel[docType]} preview`,
                subtitle: "Not issued yet: it has no number and is marked as a preview.",
                path: `${SALES_API}/orders/${order.id}/preview/${docType}/`,
                filename: `${docType}-preview.pdf`,
              })
            }
          >
            <Eye />
            Preview PDF
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" disabled={Boolean(problem) || !defaults || action.isPending} onClick={issue}>
              Issue {docTypeLabel[docType].toLowerCase()}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type DateMode = "days" | "date"

function parseDays(text: string): number | null {
  return /^\d{1,4}$/.test(text.trim()) ? Number(text.trim()) : null
}

/** The date a days-or-date field stands for: the issue date plus the days, or the date itself. */
function resolveDate(mode: DateMode, days: string, date: string, issueDate: string): string {
  if (mode === "date") return date
  const parsed = parseDays(days)
  return parsed !== null && issueDate ? addDaysIso(issueDate, parsed) : ""
}

/** A date entered as a number of days after the issue date, or switched to an exact date. */
function DateOrDaysField({
  label,
  modes,
  issueDate,
  mode,
  onModeChange,
  days,
  onDaysChange,
  date,
  onDateChange,
  resolved,
  resultText,
  optional,
}: {
  label: string
  /** Labels of the two switch positions: days, then date. */
  modes: [string, string]
  issueDate: string
  mode: DateMode
  onModeChange: (mode: DateMode) => void
  days: string
  onDaysChange: (days: string) => void
  date: string
  onDateChange: (date: string) => void
  /** The date the field comes to now. */
  resolved: string
  resultText: (date: string) => string
  /** May be left empty. */
  optional?: boolean
}) {
  const offset = issueDate && resolved ? daysBetweenIso(issueDate, resolved) : null

  // Switching keeps the date: the days become the date and the other way round.
  const switchMode = (next: DateMode) => {
    if (next === mode) return
    if (next === "date") onDateChange(resolved || date)
    else if (offset !== null && offset >= 0) onDaysChange(String(offset))
    else if (!resolved) onDaysChange("")
    onModeChange(next)
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-foreground">{label}</span>
        <div className="inline-flex rounded-md border border-input p-0.5" role="group" aria-label={`Enter ${label.toLowerCase()} as`}>
          {(
            [
              ["days", modes[0]],
              ["date", modes[1]],
            ] as const
          ).map(([value, text]) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              onClick={() => switchMode(value)}
              className={cn(
                "rounded px-2 py-0.5 text-xs transition-colors",
                mode === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {text}
            </button>
          ))}
        </div>
      </div>
      {mode === "days" ? (
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">+</span>
          <Input
            aria-label={`${label} in days after the issue date`}
            value={days}
            inputMode="numeric"
            placeholder={optional ? "–" : undefined}
            className="w-20 text-right tabular-nums"
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => onDaysChange(event.target.value)}
          />
          <span className="text-sm text-muted-foreground">days</span>
        </div>
      ) : (
        <Input type="date" aria-label={`${label} date`} value={date} onChange={(event) => onDateChange(event.target.value)} />
      )}
      <span className={cn("block text-xs", offset !== null && offset < 0 ? "text-rose-600" : "text-muted-foreground")}>
        {resolved
          ? offset !== null && offset < 0
            ? "Before the issue date."
            : mode === "days"
              ? resultText(resolved)
              : `${offset} days after the issue date.`
          : optional
            ? "Leave empty for no limit."
            : mode === "days"
              ? "A whole number of days after the issue date."
              : "Pick the date."}
      </span>
    </div>
  )
}
