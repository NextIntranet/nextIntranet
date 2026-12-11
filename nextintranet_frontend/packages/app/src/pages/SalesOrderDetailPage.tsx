import { useCallback, useLayoutEffect, useState, type ReactNode } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { ArrowLeft, Ban, Check, MoreHorizontal, Pencil, RotateCcw, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { AttachmentGallery } from "@/components/attachments/AttachmentGallery"
import { NotesPanel } from "@/components/notes/NotesPanel"
import { CommitInput, CommitTextarea, useOrder, useOrderAction } from "@/components/sales/CommitField"
import { CustomerFormDialog } from "@/components/sales/CustomerFormDialog"
import { CustomerSelect } from "@/components/sales/CustomerSelect"
import { ApproxInBase, CurrencySelect } from "@/components/sales/useCurrencies"
import { OrderDocumentsCard } from "@/components/sales/OrderDocumentsCard"
import { OrderExpensesCard } from "@/components/sales/OrderExpensesCard"
import { OrderItemsCard } from "@/components/sales/OrderItemsCard"
import { OrderPaymentsCard } from "@/components/sales/OrderPaymentsCard"
import { usePaymentMethods, useResponsibleUsers } from "@/components/sales/useOrderOptions"
import {
  CardSlot,
  Field,
  ORDER_FLOW,
  OrderStatusBadge,
  PaymentBadge,
  SALES_API,
  SectionCard,
  apiErrorMessage,
  fieldClass,
  formatDate,
  formatMoney,
  orderStatusHint,
  orderStatusLabel,
  type NumberSeries,
  type OrderDetail,
  type OrderStatus,
  type Seller,
} from "@/components/sales/shared"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { hasAreaLevel, useMe } from "@/hooks/useMe"
import { NotFoundPage } from "@/pages/NotFoundPage"
import { cn } from "@/lib/utils"

/** Key of orders in the backend notes registry (notes and files hang off it). */
const ORDER_NOTES_TARGET = "invoicing.order"

type CardId = "items" | "payments" | "expenses" | "notes" | "documents" | "files" | "customer" | "profit" | "details"

/**
 * What each step of the order puts first. Cards listed in `open` start unfolded; the rest
 * are folded to one line with their summary and can be opened at any time.
 */
const STEP_LAYOUT: Record<OrderStatus, { left: CardId[]; right: CardId[]; open: CardId[] }> = {
  draft: {
    left: ["items", "notes", "expenses", "payments"],
    right: ["customer", "documents", "details", "files", "profit"],
    open: ["items", "notes", "customer", "documents", "details", "files"],
  },
  quoted: {
    left: ["items", "notes", "expenses", "payments"],
    right: ["documents", "customer", "files", "profit", "details"],
    open: ["items", "notes", "documents", "customer", "files"],
  },
  in_progress: {
    left: ["items", "payments", "expenses", "notes"],
    right: ["documents", "files", "customer", "profit", "details"],
    open: ["items", "payments", "expenses", "notes", "documents", "files", "customer"],
  },
  awaiting_payment: {
    left: ["payments", "notes", "items", "expenses"],
    right: ["documents", "customer", "profit", "files", "details"],
    open: ["payments", "notes", "documents", "customer"],
  },
  paid: {
    left: ["payments", "notes", "items", "expenses"],
    right: ["profit", "documents", "customer", "files", "details"],
    open: ["payments", "notes", "profit", "documents"],
  },
  cancelled: {
    left: ["notes", "items", "expenses", "payments"],
    right: ["documents", "customer", "files", "details", "profit"],
    open: ["notes", "documents"],
  },
}

/** Width of the page content from which the cards sit in two columns. */
const TWO_COLUMNS_FROM = 1120
const WIDE_SIDE_FROM = 1600

/** Which cards the user opened or folded, per step; kept in this browser only. */
const CARD_STATE_KEY = "sales-order-cards"

type CardState = Partial<Record<OrderStatus, Partial<Record<CardId, boolean>>>>

function readCardState(): CardState {
  try {
    return JSON.parse(window.localStorage.getItem(CARD_STATE_KEY) ?? "{}") as CardState
  } catch {
    return {}
  }
}

/**
 * The width of an element, followed as the window or the sidebar changes. A callback ref,
 * because the element only appears once the order has loaded.
 */
function useWidth(): [(element: HTMLDivElement | null) => void, number] {
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (!element) return
    const update = () => setWidth(element.clientWidth)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [setElement, width]
}

/** Left and right cards taken in turns, so the stacked order follows what matters most. */
function interleave<T>(left: T[], right: T[]): T[] {
  const result: T[] = []
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    if (index < left.length) result.push(left[index])
    if (index < right.length) result.push(right[index])
  }
  return result
}

export function SalesOrderDetailPage() {
  const { id } = useParams<{ id: string }>()
  const { data: me } = useMe()
  const canEdit = hasAreaLevel(me, "sales", "write")
  const { data: order, isLoading, error } = useOrder(id)
  const [pageRef, width] = useWidth()
  const [cardState, setCardState] = useState<CardState>(readCardState)

  const status = order?.status ?? "draft"
  const layout = STEP_LAYOUT[status]
  const isOpen = (card: CardId) => cardState[status]?.[card] ?? layout.open.includes(card)
  const toggle = useCallback(
    (card: CardId) =>
      setCardState((previous) => {
        const opened = previous[status]?.[card] ?? STEP_LAYOUT[status].open.includes(card)
        const next = { ...previous, [status]: { ...previous[status], [card]: !opened } }
        try {
          window.localStorage.setItem(CARD_STATE_KEY, JSON.stringify(next))
        } catch {
          // Without storage the choice lasts until the page is left.
        }
        return next
      }),
    [status],
  )

  if (isLoading) {
    return (
      <div className="w-full space-y-4 px-4 py-6 lg:px-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }
  if (error || !order) {
    return <NotFoundPage />
  }

  // Payments come in once a proforma invoice or an invoice asks for money.
  const asksForMoney = order.documents.some((document) => document.doc_type !== "quote" && document.status !== "cancelled")
  const shown = (card: CardId) => card !== "payments" || asksForMoney

  const cards: Record<CardId, ReactNode> = {
    items: <OrderItemsCard order={order} canEdit={canEdit} />,
    payments: <OrderPaymentsCard order={order} canEdit={canEdit} />,
    expenses: <OrderExpensesCard order={order} canEdit={canEdit} />,
    notes: (
      <SectionCard title="Notes">
        <div className="px-4 py-3">
          <NotesPanel
            target={ORDER_NOTES_TARGET}
            targetId={order.id}
            readOnly={!canEdit}
            emptyText="No notes yet. Write down what was agreed, who called, what to watch."
          />
        </div>
      </SectionCard>
    ),
    documents: <OrderDocumentsCard order={order} canEdit={canEdit} />,
    files: (
      <SectionCard title="Files">
        <div className="px-4 py-3">
          <p className="mb-3 text-xs text-muted-foreground">
            Keep what came with the order here, e.g. the customer's purchase order. A caption says what it is.
          </p>
          <AttachmentGallery target={ORDER_NOTES_TARGET} targetId={order.id} readOnly={!canEdit} />
        </div>
      </SectionCard>
    ),
    customer: <CustomerCard order={order} canEdit={canEdit} />,
    profit: <ProfitCard order={order} />,
    details: <DetailsCard order={order} canEdit={canEdit} />,
  }

  const slot = (card: CardId) => (
    <CardSlot key={card} open={isOpen(card)} onToggle={() => toggle(card)}>
      {cards[card]}
    </CardSlot>
  )
  const left = layout.left.filter(shown)
  const right = layout.right.filter(shown)
  // Stacked, the cards this step opens come first and the folded ones after them. The
  // order follows the step, not what was clicked, so nothing jumps while you work.
  const opensFirst = (list: CardId[], open: boolean) => list.filter((card) => layout.open.includes(card) === open)
  const stacked = [
    ...interleave(opensFirst(left, true), opensFirst(right, true)),
    ...interleave(opensFirst(left, false), opensFirst(right, false)),
  ]
  const twoColumns = width >= TWO_COLUMNS_FROM

  return (
    <div ref={pageRef} className="w-full px-4 py-6 lg:px-6">
      <OrderHeader order={order} canEdit={canEdit} />
      {twoColumns ? (
        <div
          className={cn(
            "mt-5 grid items-start gap-5",
            width >= WIDE_SIDE_FROM ? "grid-cols-[minmax(0,1fr)_28rem]" : "grid-cols-[minmax(0,1fr)_24rem]",
          )}
        >
          <div className="min-w-0 space-y-5">{left.map(slot)}</div>
          <div className="min-w-0 space-y-5">{right.map(slot)}</div>
        </div>
      ) : (
        <div className="mt-5 space-y-5">{stacked.map(slot)}</div>
      )}
    </div>
  )
}

function OrderHeader({ order, canEdit }: { order: OrderDetail; canEdit: boolean }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const action = useOrderAction(order.id)
  const cancelled = order.status === "cancelled"
  const currentStep = ORDER_FLOW.indexOf(order.status)

  const setStatus = (status: OrderStatus) => {
    if (status !== order.status) {
      action.mutate({ method: "PATCH", body: { status } })
    }
  }

  const remove = useMutation({
    mutationFn: () => apiFetch(`${SALES_API}/orders/${order.id}/`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sales-orders"] })
      toast.success("Order deleted.")
      navigate("/sales/order")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to delete the order.")),
  })

  return (
    <div>
      <Link to="/sales/order" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" />
        Orders
      </Link>

      <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="whitespace-nowrap text-2xl font-semibold text-foreground">{order.number}</h1>
            <OrderStatusBadge status={order.status} />
            {/* What is still to be paid, once something was asked for. */}
            {!cancelled && order.payment.state !== "none" && order.payment.state !== "paid" && (
              <PaymentBadge payment={order.payment} currency={order.currency} />
            )}
          </div>
          <CommitInput
            aria-label="Order title"
            value={order.title}
            disabled={!canEdit}
            placeholder="Add a title…"
            className="-ml-1.5 mt-1 max-w-2xl text-lg text-foreground"
            onCommit={(title) => action.mutateAsync({ method: "PATCH", body: { title } })}
          />
          <p className="text-sm text-muted-foreground">
            {order.customer.name} · created {formatDate(order.created_at)}
            {order.created_by_name ? ` by ${order.created_by_name}` : ""}
            {order.responsible_name ? ` · responsible: ${order.responsible_name}` : ""}
          </p>
        </div>

        {canEdit && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" aria-label="Order actions">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {cancelled ? (
                <DropdownMenuItem onClick={() => setStatus("draft")}>
                  <RotateCcw className="mr-2 h-4 w-4" />
                  Reopen order
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem
                  onClick={() => {
                    if (window.confirm(`Cancel order ${order.number}?`)) setStatus("cancelled")
                  }}
                >
                  <Ban className="mr-2 h-4 w-4" />
                  Cancel order
                </DropdownMenuItem>
              )}
              {order.documents.length === 0 && (
                <DropdownMenuItem
                  className="text-rose-600 focus:text-rose-600"
                  onClick={() => {
                    if (window.confirm(`Delete order ${order.number}? This cannot be undone.`)) remove.mutate()
                  }}
                >
                  <Trash2 className="mr-2 h-4 w-4" />
                  Delete order
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      {cancelled ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800">
          This order is cancelled.
          {canEdit && (
            <Button variant="outline" size="sm" onClick={() => setStatus("draft")}>
              <RotateCcw />
              Reopen
            </Button>
          )}
        </div>
      ) : (
        <ol className="mt-4 flex overflow-x-auto rounded-lg border border-border/70 bg-card">
          {ORDER_FLOW.map((status, index) => {
            const done = index < currentStep
            const current = index === currentStep
            return (
              <li key={status} className="min-w-36 flex-1 border-r border-border/60 last:border-r-0">
                <button
                  type="button"
                  disabled={!canEdit || action.isPending}
                  title={orderStatusHint[status]}
                  onClick={() => setStatus(status)}
                  className={cn(
                    "flex h-full w-full items-center gap-2 px-3 py-2.5 text-left text-sm transition-colors",
                    current ? "bg-primary/10 font-semibold text-foreground" : "text-muted-foreground",
                    canEdit && !current && "hover:bg-muted/60 hover:text-foreground",
                  )}
                >
                  <span
                    className={cn(
                      "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px]",
                      done && "border-green-600 bg-green-600 text-white",
                      current && "border-primary bg-primary text-primary-foreground",
                    )}
                  >
                    {done ? <Check className="h-3 w-3" /> : index + 1}
                  </span>
                  {orderStatusLabel[status]}
                </button>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}

function CustomerCard({ order, canEdit }: { order: OrderDetail; canEdit: boolean }) {
  const action = useOrderAction(order.id)
  const queryClient = useQueryClient()
  const [changeOpen, setChangeOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [customerId, setCustomerId] = useState(order.customer.id)
  const customer = order.customer

  return (
    <SectionCard
      title="Customer"
      summary={customer.name}
      actions={
        canEdit ? (
          <>
            <Button variant="ghost" size="sm" className="h-8 px-2" onClick={() => setEditOpen(true)}>
              <Pencil />
              Edit
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2"
              onClick={() => {
                setCustomerId(customer.id)
                setChangeOpen(true)
              }}
            >
              Change
            </Button>
          </>
        ) : undefined
      }
    >
      <div className="space-y-0.5 px-4 py-3 text-sm">
        <div className="font-semibold text-foreground">{customer.name}</div>
        {customer.contact_person && <div>{customer.contact_person}</div>}
        {customer.street && <div className="text-muted-foreground">{customer.street}</div>}
        <div className="text-muted-foreground">
          {[customer.zip_code, customer.city].filter(Boolean).join(" ")}
          {customer.country ? `, ${customer.country}` : ""}
        </div>
        <div className="pt-1.5 text-muted-foreground">
          {[customer.company_id && `ID ${customer.company_id}`, customer.vat_id && `VAT ${customer.vat_id}`]
            .filter(Boolean)
            .join(" · ")}
        </div>
        {(customer.email || customer.phone) && (
          <div className="text-muted-foreground">{[customer.email, customer.phone].filter(Boolean).join(" · ")}</div>
        )}
      </div>

      <CustomerFormDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        customer={customer}
        onSaved={() => queryClient.invalidateQueries({ queryKey: ["sales-order", order.id] })}
      />

      <Dialog open={changeOpen} onOpenChange={setChangeOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold">Change customer</DialogTitle>
          </DialogHeader>
          <CustomerSelect value={customerId} onChange={setCustomerId} autoFocus />
          <p className="text-xs text-muted-foreground">Documents that are already issued keep the customer they went to.</p>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setChangeOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!customerId || customerId === customer.id}
              onClick={() =>
                action.mutate(
                  { method: "PATCH", body: { customer_id: customerId } },
                  { onSuccess: () => setChangeOpen(false) },
                )
              }
            >
              Change customer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SectionCard>
  )
}

/** Negated amount; a zero stays a plain zero instead of "-0". */
const negative = (value: string) => -Number(value) || 0

function ProfitCard({ order }: { order: OrderDetail }) {
  const { totals, currency } = order
  const revenue = Number(totals.total_net)
  const margin = Number(totals.margin)
  const share = revenue > 0 ? Math.round((margin / revenue) * 100) : null
  const rows: Array<[string, string]> = [
    [order.seller.is_vat_payer ? "Revenue excl. VAT" : "Revenue", formatMoney(totals.total_net, currency)],
    ["Stock material", formatMoney(negative(totals.stock_cost), currency)],
    ["Other item costs", formatMoney(negative(totals.item_cost), currency)],
    ["Expenses", formatMoney(negative(totals.expenses), currency)],
  ]
  // How the price splits into costs and margin; with a loss the costs alone fill the bar.
  const parts = [
    { key: "stock", label: "Stock material", value: Number(totals.stock_cost), color: "var(--chart-2)" },
    { key: "items", label: "Other item costs", value: Number(totals.item_cost), color: "var(--chart-3)" },
    { key: "expenses", label: "Expenses", value: Number(totals.expenses), color: "var(--chart-4)" },
    { key: "margin", label: "Margin", value: Math.max(margin, 0), color: "var(--chart-1)" },
  ].filter((part) => part.value > 0)
  const whole = parts.reduce((sum, part) => sum + part.value, 0)

  return (
    <SectionCard
      title="Profit"
      summary={`Margin ${formatMoney(margin, currency)}${share !== null ? ` · ${share} %` : ""}`}
    >
      {whole > 0 && (
        <figure className="px-4 pt-3" aria-label="Split of the price into costs and margin">
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted">
            {parts.map((part) => (
              <div
                key={part.key}
                className="h-full border-r-2 border-card last:border-r-0"
                style={{ width: `${(part.value / whole) * 100}%`, backgroundColor: part.color }}
                title={`${part.label}: ${formatMoney(part.value, currency)} (${Math.round((part.value / whole) * 100)} %)`}
              />
            ))}
          </div>
          <figcaption className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            {parts.map((part) => (
              <span key={part.key} className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-[2px]" style={{ backgroundColor: part.color }} />
                {part.label} {Math.round((part.value / whole) * 100)} %
              </span>
            ))}
            {margin < 0 && <span className="text-rose-600">Loss: costs exceed the revenue</span>}
          </figcaption>
        </figure>
      )}
      <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 px-4 py-3 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-right tabular-nums">{value}</dd>
          </div>
        ))}
        <dt className="border-t border-border/60 pt-1.5 font-semibold">Margin</dt>
        <dd
          className={cn(
            "border-t border-border/60 pt-1.5 text-right font-semibold tabular-nums",
            margin < 0 ? "text-rose-600" : "text-foreground",
          )}
        >
          {formatMoney(margin, currency)}
          {share !== null && <span className="ml-1.5 text-xs font-normal text-muted-foreground">{share} %</span>}
          <ApproxInBase rows={[{ currency, amount: margin }]} className="block text-xs font-normal" />
        </dd>
      </dl>
      <p className="px-4 pb-3 text-xs text-muted-foreground">
        Stock material is priced from the warehouse (the real stock price once issued); other items use their unit
        cost. Both and the expenses are under Costs.
      </p>
    </SectionCard>
  )
}

function DetailsCard({ order, canEdit }: { order: OrderDetail; canEdit: boolean }) {
  const action = useOrderAction(order.id)
  const patch = (body: Record<string, unknown>) => action.mutateAsync({ method: "PATCH", body })
  const { data: sellers } = useQuery<Seller[]>({
    queryKey: ["sales-sellers"],
    queryFn: () => apiFetch<Seller[]>(`${SALES_API}/sellers/`),
  })
  const sellerOptions = (sellers ?? []).filter((seller) => seller.is_active || seller.id === order.seller.id)
  const { data: allSeries } = useQuery<NumberSeries[]>({
    queryKey: ["sales-number-series"],
    queryFn: () => apiFetch<NumberSeries[]>(`${SALES_API}/number-series/`),
  })
  const seriesOptions = (allSeries ?? []).filter((series) => series.is_active || series.id === order.series_id)
  const { data: me } = useMe()
  // Handing the order to someone else is for sales administrators.
  const canAssign = canEdit && hasAreaLevel(me, "sales", "admin")
  const { data: users } = useResponsibleUsers(canAssign)
  const { data: paymentMethods } = usePaymentMethods()
  const methodOptions = (paymentMethods ?? []).filter(
    (method) => method.is_active || method.id === order.payment_method_id,
  )

  return (
    <SectionCard
      title="Details"
      summary={[
        order.number,
        order.series_name ?? "built-in numbering",
        order.currency,
        order.language === "en" ? "English" : "Czech",
        order.payment_method_name,
      ]
        .filter(Boolean)
        .join(" · ")}
    >
      <div className="space-y-3 px-4 py-3">
        <Field
          label="Responsible"
          hint={canAssign ? "Who looks after the order." : "Only a sales administrator can change it."}
        >
          <select
            aria-label="Responsible"
            value={order.responsible_id ?? ""}
            disabled={!canAssign}
            onChange={(event) =>
              void patch({ responsible_id: Number(event.target.value) }).catch(() => undefined)
            }
            className={cn(fieldClass, "h-9")}
          >
            {order.responsible_id === null && <option value="">Nobody</option>}
            {/* The current one stays listed even without the list, or after losing access. */}
            {order.responsible_id !== null && !users?.some((user) => user.id === order.responsible_id) && (
              <option value={order.responsible_id}>{order.responsible_name}</option>
            )}
            {(users ?? []).map((user) => (
              <option key={user.id} value={user.id}>
                {user.display_name}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Order number">
            <CommitInput
              aria-label="Order number"
              value={order.number}
              disabled={!canEdit}
              className="h-9 border-input bg-background px-3"
              onCommit={(number) => (number ? patch({ number }) : Promise.reject())}
            />
          </Field>
          <Field label="Number series">
            <select
              value={order.series_id ?? ""}
              disabled={!canEdit}
              onChange={(event) => void patch({ series_id: event.target.value || null }).catch(() => undefined)}
              className={cn(fieldClass, "h-9")}
            >
              <option value="">Built-in</option>
              {seriesOptions.map((series) => (
                <option key={series.id} value={series.id}>
                  {series.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <p className="-mt-1.5 text-xs text-muted-foreground">
          The series numbers the documents issued from now on; the order keeps its number unless you change it.
        </p>
        <Field
          label="Seller"
          hint={order.seller.is_vat_payer ? "VAT payer: prices are entered without VAT." : "Not a VAT payer: no VAT on documents."}
        >
          <select
            value={order.seller.id}
            disabled={!canEdit}
            onChange={(event) => void patch({ seller_id: event.target.value }).catch(() => undefined)}
            className={cn(fieldClass, "h-9")}
          >
            {sellerOptions.length === 0 && <option value={order.seller.id}>{order.seller.name}</option>}
            {sellerOptions.map((seller) => (
              <option key={seller.id} value={seller.id}>
                {seller.name}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Currency">
            <CurrencySelect
              aria-label="Currency"
              value={order.currency}
              disabled={!canEdit}
              onChange={(currency) => {
                const priced = order.items.length > 0
                if (priced && !window.confirm(`Switch the order to ${currency}? Prices already entered are kept as numbers, not converted.`)) {
                  return
                }
                void patch({ currency }).catch(() => undefined)
              }}
            />
          </Field>
          <Field label="Language">
            <select
              value={order.language}
              disabled={!canEdit}
              onChange={(event) => void patch({ language: event.target.value }).catch(() => undefined)}
              className={cn(fieldClass, "h-9")}
            >
              <option value="cs">Czech</option>
              <option value="en">English</option>
            </select>
          </Field>
        </div>
        <Field label="Payment method" hint="Used by the documents issued from now on.">
          <select
            aria-label="Payment method"
            value={order.payment_method_id ?? ""}
            disabled={!canEdit}
            onChange={(event) =>
              void patch({ payment_method_id: event.target.value ? Number(event.target.value) : null }).catch(
                () => undefined,
              )
            }
            className={cn(fieldClass, "h-9")}
          >
            {order.payment_method_id === null && <option value="">Default</option>}
            {methodOptions.map((method) => (
              <option key={method.id} value={method.id}>
                {method.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Customer reference" hint="E.g. the customer's purchase order number; printed on documents.">
          <CommitInput
            aria-label="Customer reference"
            value={order.customer_reference}
            disabled={!canEdit}
            className="h-9 border-input bg-background px-3"
            onCommit={(customer_reference) => patch({ customer_reference })}
          />
        </Field>
        <Field label="Note on documents" hint="Printed below the items on every new document.">
          <CommitTextarea
            aria-label="Note on documents"
            value={order.note}
            disabled={!canEdit}
            onCommit={(note) => patch({ note })}
          />
        </Field>
        <Field label="Internal note" hint="Never printed.">
          <CommitTextarea
            aria-label="Internal note"
            value={order.internal_note}
            disabled={!canEdit}
            onCommit={(internal_note) => patch({ internal_note })}
          />
        </Field>
      </div>
    </SectionCard>
  )
}
