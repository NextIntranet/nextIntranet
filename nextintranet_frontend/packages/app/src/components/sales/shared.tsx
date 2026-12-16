import { createContext, useContext, useMemo, type ReactNode } from "react"
import { ChevronRight } from "lucide-react"

import { cn } from "@/lib/utils"

export const SALES_API = "/api/v1/invoicing"

export type OrderStatus = "draft" | "quoted" | "in_progress" | "awaiting_payment" | "paid" | "cancelled"
export type DocType = "quote" | "proforma" | "invoice"
/** "replaced": a quote that a newer version of itself took the place of. */
export type DocStatus = "issued" | "paid" | "cancelled" | "replaced"
/** "partial": something was received and the rest is not due yet; a late rest is "overdue". */
export type PaymentState = "none" | "awaiting" | "partial" | "overdue" | "paid"
export type DocLanguage = "cs" | "en"

/** Languages an order, and with it all its documents, can be in. */
export const docLanguageLabel: Record<DocLanguage, string> = { cs: "Czech", en: "English" }

/** One of the accounts a seller is paid to. */
export interface SellerBankAccount {
  /** Missing on an account that was added in the form and is not saved yet. */
  id?: string
  label: string
  /** Documents in this currency use the account; empty means no currency of its own. */
  currency: string
  account_number: string
  bank_name: string
  iban: string
  swift: string
  is_default: boolean
}

/** How an account is named in lists and selects. */
export function bankAccountLabel(account: SellerBankAccount): string {
  const number = account.account_number || account.iban
  return [account.label, number, account.currency].filter(Boolean).join(" · ")
}

export interface Seller {
  id: string
  name: string
  street: string
  city: string
  zip_code: string
  country: string
  company_id: string
  vat_id: string
  is_vat_payer: boolean
  register_note: string
  email: string
  phone: string
  website: string
  bank_accounts: SellerBankAccount[]
  default_currency: string
  default_due_days: number
  default_vat_rate: string
  document_footer: string
  is_default: boolean
  is_active: boolean
}

/** A form of payment orders choose from; the list is kept in Settings → Sales. */
export interface PaymentMethod {
  id: number
  /** Printed on Czech documents. */
  name: string
  /** Printed on English documents; the name above when empty. */
  name_en: string
  /** Paid to a bank account: documents print the account and the payment QR code. */
  is_transfer: boolean
  is_default: boolean
  is_active: boolean
  position: number
}

/** A user who can be responsible for an order. */
export interface SalesUser {
  id: number
  username: string
  display_name: string
}

/** How orders and their documents are numbered ("číselník"). */
export interface NumberSeries {
  id: string
  name: string
  order_format: string
  quote_format: string
  proforma_format: string
  invoice_format: string
  delivery_format: string
  is_default: boolean
  is_active: boolean
  next_order_number: string
  orders_count: number
}

/** A price list price resolved for one currency. */
export interface ResolvedPrice {
  currency: string
  unit_price: string
  /** Computed by the exchange rate because no price was entered for the currency. */
  converted: boolean
}

/** An optional extra of a price list item, ticked or not when the item goes into an order. */
export interface CatalogItemOption {
  id: number
  name: string
  /** Extra unit price per currency code. */
  prices: Record<string, string>
  price: ResolvedPrice | null
  position: number
}

/** A predefined sales item from the price list. */
export interface CatalogItem {
  id: string
  name: string
  description: string
  unit: string
  /** Unit price entered per currency code, e.g. { CZK: "1500.0000", EUR: "60.0000" }. */
  prices: Record<string, string>
  /** Set when the list was asked for one currency: what an order in it would use. */
  price: ResolvedPrice | null
  vat_rate: string | null
  /** In the base currency. */
  unit_cost: string | null
  options: CatalogItemOption[]
  /** A service is never delivered. */
  is_service: boolean
  is_active: boolean
}

export interface Customer {
  id: string
  name: string
  contact_person: string
  street: string
  city: string
  zip_code: string
  country: string
  company_id: string
  vat_id: string
  email: string
  phone: string
  note: string
  is_active: boolean
  orders_count?: number
}

/** A sub-item of an order line, sold with every unit of it for a surcharge. */
export interface OrderItemExtra {
  id: number
  /** The price list option it was made from. */
  option_id: number | null
  name: string
  unit_price: string
  /** The option's price list price when it was added; null for a sub-item typed in. */
  list_price: string | null
  position: number
}

export interface OrderItem {
  id: number
  position: number
  component_id: string | null
  component_name: string | null
  /** The price list item the line was made from; the line is a copy and may differ from it. */
  catalog_item_id: string | null
  name: string
  description: string
  quantity: string
  unit: string
  /** The price of the base item, without its sub-items. */
  unit_price: string
  /** The base item's price list price when the line was made; never printed. */
  list_price: string | null
  extras: OrderItemExtra[]
  /** Base price plus sub-items: the unit price a document prints. */
  full_unit_price: string
  /** The same from the price list; null when any part has no price list price. */
  full_list_price: string | null
  /** Price minus price list price per unit, over the parts that have one; null without any. */
  list_difference: string | null
  discount_percent: string
  vat_rate: string
  unit_cost: string | null
  total_net: string
  /** A service is never delivered and does not count toward the delivery state. */
  is_service: boolean
}

export interface OrderExpense {
  id: number
  date: string
  description: string
  supplier: string
  amount: string
  note: string
}

/** Money received for a document; one paid in parts has several. */
export interface DocumentPayment {
  id: number
  date: string
  amount: string
  note: string
  /** Data of other systems, e.g. the bank transaction the payment was paired with. */
  metadata: Record<string, unknown>
}

export interface OrderDocument {
  id: string
  order_id: string
  order_number: string
  customer_name: string | null
  doc_type: DocType
  number: string
  status: DocStatus
  issue_date: string
  due_date: string | null
  taxable_date: string | null
  valid_until: string | null
  paid_at: string | null
  /** The name the document was issued with, in the document's language. */
  payment_method: string
  variable_symbol: string
  currency: string
  total_net: string
  total_vat: string
  total: string
  advance_deducted: string
  amount_due: string
  /** Received so far, and what is left of the amount due. */
  paid_amount: string
  remaining_amount: string
  payments: DocumentPayment[]
  is_overdue: boolean
  issued_by_name: string | null
}

export interface OrderTotals {
  vat_breakdown: Array<{ rate: string; base: string; vat: string; total: string }>
  total_net: string
  total_vat: string
  total: string
  total_cost: string
  expenses: string
  margin: string
}

export interface OrderPayment {
  state: PaymentState
  /** Everything received for the order, refunds taken off; also money without a document. */
  paid_amount: string
  unpaid_amount: string
  /** Received beyond what the documents ask for. */
  overpaid_amount: string
  next_due_date: string | null
}

/** A carrier deliveries go with (Settings → Sales). */
export interface Carrier {
  id: number
  name: string
  /** With {tracking} where the parcel number goes; empty for no link. */
  tracking_url_template: string
  is_default: boolean
  is_active: boolean
  position: number
}

export type DeliveryStatus = "draft" | "dispatched" | "delivered" | "cancelled"

export interface DeliveryLine {
  id: number
  order_item_id: number
  name: string
  unit: string
  ordered: string
  extras: string[]
  quantity: string
  note: string
}

export interface DeliveryParcel {
  id: number
  tracking_number: string
  /** Typed by hand; empty when the carrier's link is used. */
  tracking_url: string
  /** The link to follow: the typed one or the carrier's. */
  link: string
  weight_kg: string | null
  note: string
  position: number
}

/** One shipment of the order with its delivery note. */
export interface Delivery {
  id: string
  number: string
  status: DeliveryStatus
  dispatch_date: string | null
  delivered_at: string | null
  carrier_id: number | null
  carrier_name: string | null
  recipient: string
  contact_person: string
  phone: string
  street: string
  city: string
  zip_code: string
  country: string
  note: string
  internal_note: string
  items: DeliveryLine[]
  parcels: DeliveryParcel[]
  created_by_name: string
  created_at: string
  updated_at: string
}

export interface DeliveryLineState {
  ordered: string
  delivered: string
  /** In draft deliveries; not counted yet. */
  planned: string
  left: string
}

export interface DeliverySummary {
  state: "none" | "partial" | "delivered"
  ordered_units: string
  delivered_units: string
  /** By order line id; services are not listed. */
  lines: Record<string, DeliveryLineState>
}

export const deliveryStatusLabel: Record<DeliveryStatus, string> = {
  draft: "Draft",
  dispatched: "Dispatched",
  delivered: "Delivered",
  cancelled: "Cancelled",
}

export const deliveryStatusClass: Record<DeliveryStatus, string> = {
  draft: "bg-muted text-muted-foreground",
  dispatched: "bg-sky-100 text-sky-800",
  delivered: "bg-green-100 text-green-700",
  cancelled: "bg-rose-100 text-rose-700",
}

/** One payment of the order; negative is money given back. */
export interface OrderPaymentRow extends DocumentPayment {
  /** The proforma or invoice it pays; null for money not paired with a document. */
  document_id: string | null
  document_number: string | null
  document_type: DocType | null
  document_status: DocStatus | null
  /** The invoice that deducted the payment as an advance: then only its note and metadata can change. */
  locked_by: string | null
}

export interface OrderSummary {
  id: string
  number: string
  title: string
  status: OrderStatus
  seller_id: string
  seller_name: string
  customer_id: string
  customer_name: string
  series_id: string | null
  series_name: string | null
  payment_method_id: number | null
  payment_method_name: string | null
  /** Who looks after the order; only a sales administrator can change it. */
  responsible_id: number | null
  responsible_name: string | null
  currency: string
  language: DocLanguage
  customer_reference: string
  note: string
  internal_note: string
  is_editable: boolean
  totals: OrderTotals
  payment: OrderPayment
  delivery: DeliverySummary
  created_by_name: string | null
  created_at: string
  updated_at: string
}

export interface OrderDetail extends OrderSummary {
  seller: Seller
  customer: Customer
  items: OrderItem[]
  expenses: OrderExpense[]
  documents: OrderDocument[]
  /** Every payment of the order, also those without a document and refunds. */
  payments: OrderPaymentRow[]
  deliveries: Delivery[]
}

/** The normal path of an order; "cancelled" stands outside of it. */
export const ORDER_FLOW: OrderStatus[] = ["draft", "quoted", "in_progress", "awaiting_payment", "paid"]

export const orderStatusLabel: Record<OrderStatus, string> = {
  draft: "Draft",
  quoted: "Quote sent",
  in_progress: "In progress",
  awaiting_payment: "Awaiting payment",
  paid: "Paid",
  cancelled: "Cancelled",
}

export const orderStatusHint: Record<OrderStatus, string> = {
  draft: "Being prepared, nothing sent yet.",
  quoted: "A quote was sent, waiting for the customer.",
  in_progress: "Accepted and being delivered.",
  awaiting_payment: "Invoiced, waiting for the payment.",
  paid: "Invoiced and paid.",
  cancelled: "Cancelled or lost.",
}

const orderStatusClass: Record<OrderStatus, string> = {
  draft: "bg-slate-100 text-slate-700",
  quoted: "bg-sky-100 text-sky-700",
  in_progress: "bg-indigo-100 text-indigo-700",
  awaiting_payment: "bg-amber-100 text-amber-800",
  paid: "bg-green-100 text-green-700",
  cancelled: "bg-rose-100 text-rose-700",
}

export const docTypeLabel: Record<DocType, string> = {
  quote: "Quote",
  proforma: "Proforma invoice",
  invoice: "Invoice",
}

const badgeClass = "inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium"

export function OrderStatusBadge({ status, className }: { status: OrderStatus; className?: string }) {
  return <span className={cn(badgeClass, orderStatusClass[status], className)}>{orderStatusLabel[status]}</span>
}

export function PaymentBadge({ payment, currency }: { payment: OrderPayment; currency: string }) {
  if (payment.state === "none") {
    return <span className="text-sm text-muted-foreground">–</span>
  }
  if (payment.state === "paid") {
    const over = Number(payment.overpaid_amount)
    return (
      <span className={cn(badgeClass, over > 0 ? "bg-sky-100 text-sky-800" : "bg-green-100 text-green-700")}>
        {over > 0 ? `Paid · ${formatMoney(over, currency)} over` : "Paid"}
      </span>
    )
  }
  const overdue = payment.state === "overdue"
  const partly = Number(payment.paid_amount) > 0
  return (
    <span
      className={cn(badgeClass, overdue ? "bg-rose-100 text-rose-700" : "bg-amber-100 text-amber-800")}
      title={partly ? `${formatMoney(payment.paid_amount, currency)} already paid` : undefined}
    >
      {partly ? "Partly paid · " : ""}
      {formatMoney(payment.unpaid_amount, currency)}
      {partly ? " left" : ""}
      {payment.next_due_date ? ` · ${overdue ? "overdue since" : "due"} ${formatDate(payment.next_due_date)}` : ""}
    </span>
  )
}

/** The delivery state of an order: a dash with nothing to deliver or nothing sent yet. */
export function DeliveryBadge({ delivery }: { delivery: DeliverySummary | undefined }) {
  if (!delivery || delivery.state === "none") {
    return <span className="text-sm text-muted-foreground">–</span>
  }
  const units = `${trimDecimal(delivery.delivered_units)}/${trimDecimal(delivery.ordered_units)}`
  return delivery.state === "delivered" ? (
    <span className={cn(badgeClass, "bg-green-100 text-green-700")}>Delivered</span>
  ) : (
    <span className={cn(badgeClass, "bg-sky-100 text-sky-800")} title={`${units} units delivered`}>
      Partly · {units}
    </span>
  )
}

export function DocumentStatusBadge({ document }: { document: OrderDocument }) {
  if (document.status === "cancelled") {
    return <span className={cn(badgeClass, "bg-rose-100 text-rose-700")}>Cancelled</span>
  }
  if (document.status === "replaced") {
    return <span className={cn(badgeClass, "bg-slate-100 text-slate-600")}>Replaced</span>
  }
  if (document.doc_type === "quote") {
    return <span className={cn(badgeClass, "bg-sky-100 text-sky-700")}>Issued</span>
  }
  if (document.status === "paid") {
    return (
      <span className={cn(badgeClass, "bg-green-100 text-green-700")}>
        Paid{document.paid_at ? ` ${formatDate(document.paid_at)}` : ""}
      </span>
    )
  }
  const partly = Number(document.paid_amount) > 0
  if (document.is_overdue) {
    return <span className={cn(badgeClass, "bg-rose-100 text-rose-700")}>{partly ? "Partly paid · overdue" : "Overdue"}</span>
  }
  return <span className={cn(badgeClass, "bg-amber-100 text-amber-800")}>{partly ? "Partly paid" : "Unpaid"}</span>
}

/** A short sign of the currency for a field label or suffix, e.g. "Kč", "€", "$"; the code itself when there is none. */
export function currencySymbol(currency: string): string {
  try {
    const part = new Intl.NumberFormat(undefined, { style: "currency", currency, currencyDisplay: "narrowSymbol" })
      .formatToParts(0)
      .find((piece) => piece.type === "currency")
    return part?.value ?? currency
  } catch {
    // Not an ISO currency code.
    return currency
  }
}

export function formatMoney(value: string | number | null | undefined, currency: string): string {
  const amount = Number(value ?? 0)
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount)
  } catch {
    // Not an ISO currency code.
    return `${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`
  }
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return ""
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString()
}

/** Today in the browser's time zone as YYYY-MM-DD. */
export function todayIso(): string {
  const now = new Date()
  const pad = (part: number) => String(part).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

const DAY_MS = 24 * 60 * 60 * 1000

/** "2026-12-01" + 14 -> "2026-12-15"; counted in UTC so a daylight saving change cannot shift it. */
export function addDaysIso(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return ""
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** Whole days from one ISO date to another; null when either is not a date. */
export function daysBetweenIso(from: string, to: string): number | null {
  const start = Date.parse(`${from}T00:00:00Z`)
  const end = Date.parse(`${to}T00:00:00Z`)
  if (Number.isNaN(start) || Number.isNaN(end)) return null
  return Math.round((end - start) / DAY_MS)
}

/** "48500.0000" -> "48500", "12.500" -> "12.5": how a stored decimal is shown in an input. */
export function trimDecimal(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return ""
  const text = String(value)
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text
}

/** Accepts a decimal comma and spaces; returns null when it is not a number. */
export function parseDecimal(input: string): string | null {
  const text = input.replace(/\s/g, "").replace(",", ".")
  if (text === "" || Number.isNaN(Number(text))) return null
  return text
}

/**
 * What a number format gives for today and a first sequence number, e.g.
 * "AM-{yy}{mm}{seq:02d}" -> "AM-261201". Mirrors the backend tokens for the live preview.
 */
export function previewNumber(format: string, orderNumber = ""): string {
  const now = new Date()
  const year = String(now.getFullYear())
  const values: Record<string, string> = {
    year,
    yy: year.slice(2),
    mm: String(now.getMonth() + 1).padStart(2, "0"),
    order: orderNumber,
  }
  return format.replace(/\{(year|yy|mm|order|seq(?::0?(\d+)d)?)\}/g, (_match, token: string, width?: string) =>
    token.startsWith("seq") ? "1".padStart(Number(width ?? 1), "0") : values[token],
  )
}

/** The most useful message from a failed API call. */
export function apiErrorMessage(error: unknown, fallback: string): string {
  const data = (error as { data?: unknown } | null)?.data
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>
    if (typeof record.detail === "string") return record.detail
    const [field, value] = Object.entries(record)[0] ?? []
    if (field) {
      const text = Array.isArray(value) ? value.join(" ") : String(value)
      return `${field.replace(/_/g, " ")}: ${text}`
    }
  }
  return fallback
}

/** Sums amounts per currency, e.g. "12 300 Kč + 1 200 €". */
export function sumByCurrency(rows: Array<{ currency: string; amount: string | number }>): string {
  const sums = new Map<string, number>()
  for (const row of rows) {
    sums.set(row.currency, (sums.get(row.currency) ?? 0) + Number(row.amount))
  }
  if (sums.size === 0) return "–"
  return [...sums.entries()].map(([currency, amount]) => formatMoney(amount, currency)).join(" + ")
}

export const fieldClass = cn(
  "flex w-full rounded-md border border-input bg-background px-3 py-1 text-sm",
  "ring-offset-background placeholder:text-muted-foreground",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
  "disabled:cursor-not-allowed disabled:opacity-50",
)

export function Field({
  label,
  hint,
  className,
  children,
}: {
  label: string
  hint?: string
  className?: string
  children: ReactNode
}) {
  return (
    <label className={cn("block space-y-1.5", className)}>
      <span className="text-sm font-medium text-foreground">{label}</span>
      {children}
      {hint ? <span className="block text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  )
}

/** Set by a page that lets its cards fold up; a card outside of one is always open. */
const CardCollapseContext = createContext<{ open: boolean; toggle: () => void } | null>(null)

/** Makes the SectionCard inside it foldable, open or closed as the page decides. */
export function CardSlot({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: ReactNode }) {
  const value = useMemo(() => ({ open, toggle: onToggle }), [open, onToggle])
  return <CardCollapseContext.Provider value={value}>{children}</CardCollapseContext.Provider>
}

export function SectionCard({
  title,
  actions,
  summary,
  className,
  children,
}: {
  title: string
  actions?: ReactNode
  /** One line shown beside the title while the card is folded up, e.g. "3 items · 1 200 €". */
  summary?: ReactNode
  className?: string
  children: ReactNode
}) {
  const collapse = useContext(CardCollapseContext)
  const open = collapse?.open ?? true
  // Not an <h2>: the global heading styles would override the size.
  const heading = (
    <div role="heading" aria-level={2} className="shrink-0 text-sm font-semibold text-foreground">
      {title}
    </div>
  )

  return (
    <section className={cn("rounded-lg border border-border/70 bg-card", className)}>
      <header
        className={cn(
          "flex min-h-12 items-center justify-between gap-3 px-4 py-2",
          open && "border-b border-border/60",
        )}
      >
        {collapse ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={collapse.toggle}
            className="-ml-1 flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-1 text-left hover:bg-muted/50"
          >
            <ChevronRight
              className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
            />
            {heading}
            {!open && summary ? (
              <span className="min-w-0 truncate text-sm text-muted-foreground">{summary}</span>
            ) : null}
          </button>
        ) : (
          heading
        )}
        {open && actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </header>
      {open ? children : null}
    </section>
  )
}
