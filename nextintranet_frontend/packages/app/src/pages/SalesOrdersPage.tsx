import { useEffect, useMemo, useState, type ReactNode } from "react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { Plus, UserPlus, X } from "lucide-react"
import { toast } from "sonner"

import { DocHelpButton } from "@/components/DocHelpButton"
import { CustomerFormDialog } from "@/components/sales/CustomerFormDialog"
import { CustomerSelect } from "@/components/sales/CustomerSelect"
import { ApproxInBase, CurrencySelect } from "@/components/sales/useCurrencies"
import { usePaymentMethods, useResponsibleUsers } from "@/components/sales/useOrderOptions"
import {
  Field,
  ORDER_FLOW,
  OrderStatusBadge,
  DeliveryBadge,
  PaymentBadge,
  SALES_API,
  apiErrorMessage,
  docLanguageLabel,
  fieldClass,
  formatDate,
  formatMoney,
  orderStatusLabel,
  sumByCurrency,
  type DocLanguage,
  type NumberSeries,
  type OrderDetail,
  type OrderStatus,
  type OrderSummary,
  type Seller,
} from "@/components/sales/shared"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { hasAreaLevel, useMe } from "@/hooks/useMe"
import { cn } from "@/lib/utils"

type StatusFilter = "open" | "all" | OrderStatus

const OPEN_STATUSES: OrderStatus[] = ["draft", "quoted", "in_progress", "awaiting_payment"]

export function SalesOrdersPage() {
  const navigate = useNavigate()
  const { data: me } = useMe()
  const canEdit = hasAreaLevel(me, "sales", "write")
  const [searchParams, setSearchParams] = useSearchParams()
  const customerFilter = searchParams.get("customer") ?? ""
  const [search, setSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("open")
  // Only the orders the signed-in user is responsible for.
  const [mineOnly, setMineOnly] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)

  const { data: orders, isLoading } = useQuery<OrderSummary[]>({
    queryKey: ["sales-orders"],
    queryFn: () => apiFetch<OrderSummary[]>(`${SALES_API}/orders/`),
  })

  const scoped = useMemo(
    () =>
      (orders ?? []).filter(
        (order) =>
          (!customerFilter || order.customer_id === customerFilter) && (!mineOnly || order.responsible_id === me?.id),
      ),
    [orders, customerFilter, mineOnly, me?.id],
  )

  const counts = useMemo(() => {
    const result: Record<string, number> = { all: scoped.length, open: 0 }
    for (const order of scoped) {
      result[order.status] = (result[order.status] ?? 0) + 1
      if (OPEN_STATUSES.includes(order.status)) result.open += 1
    }
    return result
  }, [scoped])

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return scoped.filter((order) => {
      if (statusFilter === "open" && !OPEN_STATUSES.includes(order.status)) return false
      if (statusFilter !== "open" && statusFilter !== "all" && order.status !== statusFilter) return false
      if (!needle) return true
      return [order.number, order.title, order.customer_name, order.customer_reference]
        .join(" ")
        .toLowerCase()
        .includes(needle)
    })
  }, [scoped, search, statusFilter])

  const stats = useMemo(() => {
    const open = scoped.filter((order) => OPEN_STATUSES.includes(order.status))
    const unpaid = scoped.filter((order) => ["awaiting", "partial", "overdue"].includes(order.payment.state))
    const overdue = unpaid.filter((order) => order.payment.state === "overdue")
    // Each figure per currency as it is, plus its rows for the rough total in the base currency.
    const amounts = (rows: OrderSummary[], pick: (order: OrderSummary) => string) => {
      const perOrder = rows.map((order) => ({ currency: order.currency, amount: pick(order) }))
      return { count: rows.length, value: sumByCurrency(perOrder), rows: perOrder }
    }
    return {
      open: amounts(open, (order) => order.totals.total_net),
      unpaid: amounts(unpaid, (order) => order.payment.unpaid_amount),
      overdue: amounts(overdue, (order) => order.payment.unpaid_amount),
    }
  }, [scoped])

  const filters: Array<{ key: StatusFilter; label: string }> = [
    { key: "open", label: "Open" },
    { key: "all", label: "All" },
    ...[...ORDER_FLOW, "cancelled" as const].map((status) => ({ key: status, label: orderStatusLabel[status] })),
  ]
  const filteredCustomerName = customerFilter ? scoped[0]?.customer_name : null

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 lg:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">Orders</h1>
          <p className="text-sm text-muted-foreground">
            Customer orders from the first quote to the paid invoice, with their costs and documents.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <DocHelpButton page="guide/sales/orders" label="How orders and documents work" />
          {canEdit && (
            <Button className="gap-2" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" />
              New order
            </Button>
          )}
        </div>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <StatTile
          label="Open orders"
          value={stats.open.value}
          approx={<ApproxInBase rows={stats.open.rows} />}
          detail={`${stats.open.count} orders · net value`}
        />
        <StatTile
          label="Awaiting payment"
          value={stats.unpaid.value}
          approx={<ApproxInBase rows={stats.unpaid.rows} />}
          detail={`${stats.unpaid.count} orders with unpaid documents`}
        />
        <StatTile
          label="Overdue"
          value={stats.overdue.value}
          approx={<ApproxInBase rows={stats.overdue.rows} />}
          detail={`${stats.overdue.count} orders past the due date`}
          alert={stats.overdue.count > 0}
        />
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        {filters.map((filter) => (
          <button
            key={filter.key}
            type="button"
            onClick={() => setStatusFilter(filter.key)}
            className={cn(
              "rounded-full border px-3 py-1 text-sm transition-colors",
              statusFilter === filter.key
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-background text-muted-foreground hover:text-foreground",
            )}
          >
            {filter.label}
            <span className="ml-1.5 text-xs opacity-70">{counts[filter.key] ?? 0}</span>
          </button>
        ))}
        <div className="ml-auto flex w-full items-center gap-3 sm:w-auto">
          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-sm text-muted-foreground">
            <input type="checkbox" checked={mineOnly} onChange={(event) => setMineOnly(event.target.checked)} />
            Mine only
          </label>
          <Input
            className="h-8 w-full sm:w-64"
            placeholder="Search number, title, customer…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      </div>

      {filteredCustomerName && (
        <div className="mt-3 inline-flex items-center gap-2 rounded-md bg-muted px-3 py-1 text-sm">
          Customer: <span className="font-medium">{filteredCustomerName}</span>
          <button type="button" aria-label="Clear customer filter" onClick={() => setSearchParams({})}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="mt-3 overflow-x-auto rounded-lg border border-border/70">
        <Table>
          <TableHeader className="bg-muted/40">
            <TableRow>
              <TableHead className="w-28">Order</TableHead>
              <TableHead>Title</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead>Payment</TableHead>
              <TableHead>Delivery</TableHead>
              <TableHead>Responsible</TableHead>
              <TableHead>Created</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow>
                <TableCell colSpan={9} className="py-6">
                  <div className="space-y-2">
                    <Skeleton className="h-5 w-1/2" />
                    <Skeleton className="h-5 w-2/3" />
                  </div>
                </TableCell>
              </TableRow>
            ) : visible.length ? (
              visible.map((order) => (
                <TableRow
                  key={order.id}
                  className="cursor-pointer"
                  onClick={() => navigate(`/sales/order/${order.id}`)}
                >
                  <TableCell>
                    <Link
                      to={`/sales/order/${order.id}`}
                      className="font-medium text-primary hover:underline"
                      onClick={(event) => event.stopPropagation()}
                    >
                      {order.number}
                    </Link>
                  </TableCell>
                  <TableCell className="max-w-64 truncate">
                    {order.title || <span className="text-muted-foreground">Untitled</span>}
                  </TableCell>
                  <TableCell className="max-w-56 truncate text-muted-foreground">{order.customer_name}</TableCell>
                  <TableCell>
                    <OrderStatusBadge status={order.status} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-right tabular-nums">
                    {formatMoney(order.totals.total, order.currency)}
                    <ApproxInBase
                      rows={[{ currency: order.currency, amount: order.totals.total }]}
                      className="block text-xs"
                    />
                  </TableCell>
                  <TableCell>
                    <PaymentBadge payment={order.payment} currency={order.currency} />
                  </TableCell>
                  <TableCell>
                    <DeliveryBadge delivery={order.delivery} />
                  </TableCell>
                  <TableCell className="max-w-40 truncate text-muted-foreground">{order.responsible_name ?? "–"}</TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">{formatDate(order.created_at)}</TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={9} className="py-10 text-center text-sm text-muted-foreground">
                  {scoped.length ? "No order matches the filter." : "No orders yet. Create the first one."}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <NewOrderDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        defaultCustomerId={customerFilter}
        orders={orders ?? []}
      />
    </div>
  )
}

function StatTile({
  label,
  value,
  approx,
  detail,
  alert,
}: {
  label: string
  value: string
  /** The rough total in the base currency; empty when the value is in it already. */
  approx?: ReactNode
  detail: string
  alert?: boolean
}) {
  return (
    <div className="rounded-lg border border-border/70 bg-card px-4 py-3">
      <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={cn("mt-1 text-xl font-semibold tabular-nums", alert ? "text-rose-600" : "text-foreground")}>
        {value}
      </div>
      {approx && <div className="text-sm">{approx}</div>}
      <div className="text-xs text-muted-foreground">{detail}</div>
    </div>
  )
}

function NewOrderDialog({
  open,
  onOpenChange,
  defaultCustomerId,
  orders,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  defaultCustomerId: string
  /** Existing orders, newest first: a seller's last series is the default for its next order. */
  orders: OrderSummary[]
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [customerId, setCustomerId] = useState("")
  const [title, setTitle] = useState("")
  const [sellerId, setSellerId] = useState("")
  const [seriesId, setSeriesId] = useState("")
  // Empty until the user picks one; then the suggestion below no longer applies.
  const [language, setLanguage] = useState<DocLanguage | "">("")
  const [currency, setCurrency] = useState("")
  // Empty until picked: the creator is responsible and the default method is used.
  const [responsibleId, setResponsibleId] = useState("")
  const [paymentMethodId, setPaymentMethodId] = useState("")
  const [customerDialogOpen, setCustomerDialogOpen] = useState(false)
  const { data: me } = useMe()
  // Handing an order to someone else is for sales administrators.
  const canAssign = hasAreaLevel(me, "sales", "admin")
  const { data: users } = useResponsibleUsers(open && canAssign)
  const { data: paymentMethods } = usePaymentMethods(open)
  const activeMethods = (paymentMethods ?? []).filter((method) => method.is_active)
  const chosenMethodId = paymentMethodId || String((activeMethods.find((method) => method.is_default) ?? activeMethods[0])?.id ?? "")
  const myName = [me?.first_name, me?.last_name].filter(Boolean).join(" ") || me?.username || ""

  const { data: sellers } = useQuery<Seller[]>({
    queryKey: ["sales-sellers"],
    queryFn: () => apiFetch<Seller[]>(`${SALES_API}/sellers/`),
    enabled: open,
  })
  const activeSellers = (sellers ?? []).filter((seller) => seller.is_active)

  const { data: allSeries } = useQuery<NumberSeries[]>({
    queryKey: ["sales-number-series"],
    queryFn: () => apiFetch<NumberSeries[]>(`${SALES_API}/number-series/`),
    enabled: open,
    // The next order number moves with every order created.
    staleTime: 0,
  })
  const activeSeries = (allSeries ?? []).filter((series) => series.is_active)
  const effectiveSellerId = sellerId || (activeSellers.find((seller) => seller.is_default) ?? activeSellers[0])?.id
  const lastSeriesId = orders.find((order) => order.seller_id === effectiveSellerId && order.series_id)?.series_id
  const suggestedSeries =
    activeSeries.find((series) => series.id === lastSeriesId) ??
    activeSeries.find((series) => series.is_default) ??
    activeSeries[0]
  const chosenSeries = activeSeries.find((series) => series.id === seriesId) ?? suggestedSeries
  // A customer usually stays in one language: suggest the one of their last order.
  const lastOrderOfCustomer = orders.find((order) => order.customer_id === customerId)
  const chosenLanguage: DocLanguage = language || lastOrderOfCustomer?.language || "cs"
  // Likewise the currency: the customer's last one, else the seller's default.
  const effectiveSeller = activeSellers.find((seller) => seller.id === effectiveSellerId)
  const chosenCurrency = currency || lastOrderOfCustomer?.currency || effectiveSeller?.default_currency || "CZK"

  useEffect(() => {
    if (open) {
      setCustomerId(defaultCustomerId)
      setTitle("")
      setSellerId("")
      setSeriesId("")
      setLanguage("")
      setCurrency("")
      setResponsibleId("")
      setPaymentMethodId("")
    }
  }, [open, defaultCustomerId])

  const create = useMutation({
    mutationFn: () =>
      apiFetch<OrderDetail>(`${SALES_API}/orders/`, {
        method: "POST",
        body: JSON.stringify({
          customer_id: customerId,
          title: title.trim(),
          language: chosenLanguage,
          currency: chosenCurrency,
          ...(sellerId ? { seller_id: sellerId } : {}),
          ...(chosenSeries ? { series_id: chosenSeries.id } : {}),
          ...(responsibleId ? { responsible_id: Number(responsibleId) } : {}),
          ...(chosenMethodId ? { payment_method_id: Number(chosenMethodId) } : {}),
        }),
      }),
    onSuccess: (order) => {
      queryClient.invalidateQueries({ queryKey: ["sales-orders"] })
      queryClient.invalidateQueries({ queryKey: ["sales-number-series"] })
      queryClient.setQueryData(["sales-order", order.id], order)
      onOpenChange(false)
      navigate(`/sales/order/${order.id}`)
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to create the order.")),
  })

  const noSeller = sellers !== undefined && activeSellers.length === 0

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">New order</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Pick the customer; items, prices and documents come next.
          </DialogDescription>
        </DialogHeader>

        {noSeller ? (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            There is no seller profile yet. <Link className="font-medium underline" to="/settings#sales">Create one</Link>{" "}
            first: it holds your company details, VAT status and bank account.
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault()
              create.mutate()
            }}
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-foreground">Customer *</span>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
                  onClick={() => setCustomerDialogOpen(true)}
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  New customer
                </button>
              </div>
              <CustomerSelect value={customerId} onChange={setCustomerId} autoFocus />
            </div>
            <Field label="Title" hint="What the order is about; shown in the list.">
              <Input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Detector delivery" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field
                label="Responsible"
                hint={canAssign ? "Who looks after the order." : "You. A sales administrator can hand it over."}
              >
                <select
                  value={responsibleId || String(me?.id ?? "")}
                  onChange={(event) => setResponsibleId(event.target.value)}
                  disabled={!canAssign}
                  className={cn(fieldClass, "h-9")}
                >
                  {/* The creator is always a choice, also before the list arrives. */}
                  {me && !users?.some((user) => user.id === me.id) && <option value={me.id}>{myName}</option>}
                  {(users ?? []).map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.display_name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Payment method" hint="Used by the documents of the order.">
                <select
                  value={chosenMethodId}
                  onChange={(event) => setPaymentMethodId(event.target.value)}
                  disabled={activeMethods.length === 0}
                  className={cn(fieldClass, "h-9")}
                >
                  {activeMethods.length === 0 && <option value="">Bank transfer</option>}
                  {activeMethods.map((method) => (
                    <option key={method.id} value={method.id}>
                      {method.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            {activeSellers.length > 1 && (
              <Field label="Seller">
                <select value={sellerId} onChange={(event) => setSellerId(event.target.value)} className={cn(fieldClass, "h-9")}>
                  <option value="">
                    Default ({activeSellers.find((seller) => seller.is_default)?.name ?? activeSellers[0].name})
                  </option>
                  {activeSellers.map((seller) => (
                    <option key={seller.id} value={seller.id}>
                      {seller.name}
                      {seller.is_vat_payer ? "" : " (not a VAT payer)"}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Language">
                <select
                  value={chosenLanguage}
                  onChange={(event) => setLanguage(event.target.value as DocLanguage)}
                  className={cn(fieldClass, "h-9")}
                >
                  {(Object.keys(docLanguageLabel) as DocLanguage[]).map((code) => (
                    <option key={code} value={code}>
                      {docLanguageLabel[code]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Currency">
                <CurrencySelect value={chosenCurrency} onChange={setCurrency} />
              </Field>
              <p className="col-span-2 -mt-1.5 text-xs text-muted-foreground">
                One language and one currency for the whole order: every quote and invoice issued from it uses them.
              </p>
            </div>
            {chosenSeries && (
              <Field label="Number series" hint={`The order gets number ${chosenSeries.next_order_number}.`}>
                <select
                  value={chosenSeries.id}
                  onChange={(event) => setSeriesId(event.target.value)}
                  disabled={activeSeries.length < 2}
                  className={cn(fieldClass, "h-9")}
                >
                  {activeSeries.map((series) => (
                    <option key={series.id} value={series.id}>
                      {series.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!customerId || create.isPending}>
                Create order
              </Button>
            </DialogFooter>
          </form>
        )}

        <CustomerFormDialog
          open={customerDialogOpen}
          onOpenChange={setCustomerDialogOpen}
          onSaved={(customer) => setCustomerId(customer.id)}
        />
      </DialogContent>
    </Dialog>
  )
}
