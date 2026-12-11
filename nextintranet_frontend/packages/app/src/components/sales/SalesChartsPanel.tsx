import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Line,
  LineChart,
  ReferenceLine,
  Scatter,
  ScatterChart,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts"

import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

import { SALES_API, SectionCard, formatMoney, orderStatusLabel, type OrderStatus } from "./shared"

interface MonthRow {
  month: string
  orders: number
  revenue: string
  stock_cost: string
  item_cost: string
  expenses: string
  margin: string
  margin_percent: number | null
}

interface ProductRow {
  name: string
  orders: number
  quantity: number
  revenue: string
  cost: string
  margin: string
  margin_percent: number | null
}

interface OrderPoint {
  id: string
  number: string
  title: string
  customer: string
  revenue: string
  margin: string
  margin_percent: number | null
}

export interface SalesOverview {
  currency: string
  since: string
  until: string
  months: number
  totals: {
    orders: number
    revenue: string
    stock_cost: string
    item_cost: string
    expenses: string
    margin: string
    margin_percent: number | null
  }
  monthly: MonthRow[]
  margin_buckets: Array<{ label: string; orders: number; revenue: string }>
  top_customers: Array<{ customer_id: string; name: string; orders: number; revenue: string; margin: string }>
  products: ProductRow[]
  products_count: number
  pipeline: Array<{ status: OrderStatus; orders: number; revenue: string }>
  orders: OrderPoint[]
  unconverted_currencies: string[]
}

/** The parts revenue splits into; stacked they add up to the revenue without VAT. */
const splitConfig = {
  margin: { label: "Margin", color: "var(--chart-1)" },
  stock_cost: { label: "Stock material", color: "var(--chart-2)" },
  item_cost: { label: "Other item costs", color: "var(--chart-3)" },
  expenses: { label: "Expenses", color: "var(--chart-4)" },
} satisfies ChartConfig

const bucketConfig = { orders: { label: "Orders", color: "var(--chart-2)" } } satisfies ChartConfig
const customerConfig = {
  margin: { label: "Margin", color: "var(--chart-1)" },
  cost: { label: "Costs", color: "var(--chart-2)" },
} satisfies ChartConfig
const shareConfig = { margin_percent: { label: "Margin share", color: "var(--chart-1)" } } satisfies ChartConfig
const scatterConfig = { orders: { label: "Orders", color: "var(--chart-2)" } } satisfies ChartConfig

const MONTH_CHOICES = [3, 6, 12, 24]
const OPEN_KEY = "sales-charts-open"

function monthLabel(month: string): string {
  const [year, number] = month.split("-").map(Number)
  return new Date(year, number - 1, 1).toLocaleDateString(undefined, { month: "short", year: "2-digit" })
}

/** "12 300" for axis ticks: whole units, no currency (the panel names it once). */
const compact = (value: number) =>
  new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value)

/**
 * Charts over invoiced orders: how revenue splits into costs and margin month by month,
 * how the margin share spreads across orders, who brings the most, and each order's
 * margin share against its size. Everything is in the base currency.
 */
export function SalesChartsPanel({ mineOnly }: { mineOnly: boolean }) {
  const navigate = useNavigate()
  const [months, setMonths] = useState(12)
  const [open, setOpen] = useState(() => window.localStorage.getItem(OPEN_KEY) !== "0")

  const { data, isLoading } = useQuery<SalesOverview>({
    queryKey: ["sales-overview", months, mineOnly],
    queryFn: () =>
      apiFetch<SalesOverview>(
        `${SALES_API}/orders/analytics/?months=${months}${mineOnly ? "&responsible=me" : ""}`,
      ),
    enabled: open,
  })

  const toggle = () => {
    setOpen((previous) => {
      try {
        window.localStorage.setItem(OPEN_KEY, previous ? "0" : "1")
      } catch {
        // Without storage the choice lasts until the page is left.
      }
      return !previous
    })
  }

  const currency = data?.currency ?? ""
  const money = (value: number | string) => formatMoney(value, currency)
  const monthly = (data?.monthly ?? []).map((row) => ({
    month: monthLabel(row.month),
    orders: row.orders,
    revenue: Number(row.revenue),
    // A loss has no positive margin to stack; the costs then reach above the revenue.
    margin: Math.max(Number(row.margin), 0),
    loss: Math.min(Number(row.margin), 0),
    stock_cost: Number(row.stock_cost),
    item_cost: Number(row.item_cost),
    expenses: Number(row.expenses),
  }))
  const customers = (data?.top_customers ?? []).map((row) => ({
    name: row.name,
    orders: row.orders,
    revenue: Number(row.revenue),
    margin: Math.max(Number(row.margin), 0),
    cost: Number(row.revenue) - Math.max(Number(row.margin), 0),
  }))
  const shares = (data?.monthly ?? []).map((row) => ({
    month: monthLabel(row.month),
    orders: row.orders,
    margin: Number(row.margin),
    margin_percent: row.margin_percent,
  }))
  const products = (data?.products ?? []).map((row) => ({
    name: row.name,
    orders: row.orders,
    quantity: row.quantity,
    revenue: Number(row.revenue),
    margin: Math.max(Number(row.margin), 0),
    cost: Number(row.revenue) - Math.max(Number(row.margin), 0),
    margin_percent: row.margin_percent,
  }))
  const points = (data?.orders ?? [])
    .filter((point) => point.margin_percent !== null)
    .map((point) => ({ ...point, x: Number(point.revenue), y: point.margin_percent as number }))
  const totals = data?.totals

  return (
    <SectionCard
      className="mt-4"
      title={`Sales overview${currency ? ` · ${currency}` : ""}`}
      actions={
        <div className="flex items-center gap-1">
          {open && (
          <div className="flex items-center gap-1" role="group" aria-label="Period">
            {MONTH_CHOICES.map((choice) => (
              <button
                key={choice}
                type="button"
                aria-pressed={months === choice}
                onClick={() => setMonths(choice)}
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-xs",
                  months === choice
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                {choice} months
              </button>
            ))}
          </div>
          )}
          <button type="button" className="ml-2 text-xs text-muted-foreground hover:text-foreground" onClick={toggle}>
            {open ? "Hide charts" : "Show charts"}
          </button>
        </div>
      }
    >
      {open && (
        <div className="space-y-5 px-4 py-4">
          {isLoading || !data || !totals ? (
            <Skeleton className="h-64 w-full" />
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-4">
                <Kpi label="Invoiced revenue" value={money(totals.revenue)} detail={`${totals.orders} orders, excl. VAT`} />
                <Kpi
                  label="Margin"
                  value={money(totals.margin)}
                  detail={totals.margin_percent === null ? "–" : `${totals.margin_percent} % of revenue`}
                  alert={Number(totals.margin) < 0}
                />
                <Kpi
                  label="Costs"
                  value={money(Number(totals.stock_cost) + Number(totals.item_cost) + Number(totals.expenses))}
                  detail={`stock ${money(totals.stock_cost)} · other ${money(Number(totals.item_cost) + Number(totals.expenses))}`}
                />
                <Kpi
                  label="Pipeline"
                  value={money(data.pipeline.reduce((sum, row) => sum + Number(row.revenue), 0))}
                  detail={data.pipeline
                    .filter((row) => row.orders > 0)
                    .map((row) => `${row.orders} ${orderStatusLabel[row.status].toLowerCase()}`)
                    .join(" · ") || "no open orders"}
                />
              </div>

              {totals.orders === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  No order was invoiced in this period. Charts count an order in the month of its first invoice.
                </p>
              ) : (
                <div className="grid gap-5 xl:grid-cols-2">
                  <ChartBlock
                    title="Revenue split per month"
                    hint="Each bar is the invoiced revenue excl. VAT: costs below, margin on top."
                  >
                    <ChartContainer config={splitConfig} className="aspect-auto h-[260px] w-full">
                      <BarChart data={monthly} margin={{ left: 4, right: 8, top: 8 }}>
                        <CartesianGrid vertical={false} />
                        <XAxis dataKey="month" tickLine={false} axisLine={false} tickMargin={6} interval="preserveStartEnd" minTickGap={4} />
                        <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={compact} />
                        <ChartTooltip
                          content={
                            <ChartTooltipContent
                              formatter={(value, name, item) => (
                                <TooltipRow
                                  color={item.color}
                                  label={splitConfig[name as keyof typeof splitConfig]?.label ?? String(name)}
                                  value={money(Number(value))}
                                />
                              )}
                            />
                          }
                        />
                        <ChartLegend content={<ChartLegendContent />} />
                        <Bar dataKey="stock_cost" stackId="split" fill="var(--color-stock_cost)" stroke="var(--card)" strokeWidth={1} />
                        <Bar dataKey="item_cost" stackId="split" fill="var(--color-item_cost)" stroke="var(--card)" strokeWidth={1} />
                        <Bar dataKey="expenses" stackId="split" fill="var(--color-expenses)" stroke="var(--card)" strokeWidth={1} />
                        <Bar dataKey="margin" stackId="split" fill="var(--color-margin)" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ChartContainer>
                  </ChartBlock>

                  <ChartBlock
                    title="Margin share per month"
                    hint={`Margin ÷ revenue of the month's invoiced orders; the dashed line is the period's ${
                      totals.margin_percent ?? "–"
                    } %.`}
                  >
                    <ChartContainer config={shareConfig} className="aspect-auto h-[260px] w-full">
                      <LineChart data={shares} margin={{ left: 4, right: 12, top: 12 }}>
                        <CartesianGrid vertical={false} />
                        <XAxis dataKey="month" tickLine={false} axisLine={false} tickMargin={6} interval="preserveStartEnd" minTickGap={4} />
                        <YAxis tickLine={false} axisLine={false} width={52} unit=" %" />
                        {totals.margin_percent !== null && (
                          <ReferenceLine y={totals.margin_percent} stroke="var(--muted-foreground)" strokeDasharray="4 4" />
                        )}
                        <ReferenceLine y={0} stroke="var(--border)" />
                        <ChartTooltip
                          content={
                            <ChartTooltipContent
                              formatter={(value, _name, item) => (
                                <TooltipRow
                                  color={item.color}
                                  label={`${item.payload.orders} orders`}
                                  value={`${value} % · ${money(item.payload.margin)}`}
                                />
                              )}
                            />
                          }
                        />
                        <Line
                          dataKey="margin_percent"
                          type="linear"
                          stroke="var(--color-margin_percent)"
                          strokeWidth={2}
                          connectNulls
                          dot={{ r: 4, fill: "var(--color-margin_percent)", stroke: "var(--card)", strokeWidth: 2 }}
                          activeDot={{ r: 5 }}
                        />
                      </LineChart>
                    </ChartContainer>
                  </ChartBlock>

                  <ChartBlock
                    title="Margin share of the orders"
                    hint="How many orders kept which part of their price as margin (margin ÷ revenue)."
                  >
                    <ChartContainer config={bucketConfig} className="aspect-auto h-[260px] w-full">
                      <BarChart data={data.margin_buckets} margin={{ left: 4, right: 8, top: 8 }}>
                        <CartesianGrid vertical={false} />
                        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={6} />
                        <YAxis tickLine={false} axisLine={false} width={32} allowDecimals={false} />
                        <ChartTooltip
                          content={
                            <ChartTooltipContent
                              formatter={(value, _name, item) => (
                                <TooltipRow
                                  color={item.color}
                                  label="Orders"
                                  value={`${value} · ${money(item.payload.revenue)}`}
                                />
                              )}
                            />
                          }
                        />
                        <Bar dataKey="orders" radius={[4, 4, 0, 0]}>
                          {data.margin_buckets.map((bucket, index) => (
                            <Cell key={bucket.label} fill={index === 0 ? "var(--destructive)" : "var(--color-orders)"} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ChartContainer>
                  </ChartBlock>

                  <ChartBlock
                    title="Margin share against order size"
                    hint="One dot per invoiced order; click one to open it."
                  >
                    <ChartContainer config={scatterConfig} className="aspect-auto h-[260px] w-full">
                      <ScatterChart margin={{ left: 4, right: 12, top: 8 }}>
                        <CartesianGrid />
                        <XAxis type="number" dataKey="x" name="Revenue" tickLine={false} axisLine={false} tickFormatter={compact} />
                        <YAxis
                          type="number"
                          dataKey="y"
                          name="Margin share"
                          unit=" %"
                          tickLine={false}
                          axisLine={false}
                          width={48}
                        />
                        <ZAxis range={[60, 60]} />
                        <ChartTooltip
                          cursor={false}
                          content={({ active, payload }) => {
                            const point = active ? (payload?.[0]?.payload as (typeof points)[number] | undefined) : undefined
                            if (!point) return null
                            return (
                              <div className="rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl">
                                <div className="font-medium">
                                  {point.number}
                                  {point.title ? ` · ${point.title}` : ""}
                                </div>
                                <div className="text-muted-foreground">{point.customer}</div>
                                <div className="mt-1 tabular-nums">
                                  {money(point.revenue)} · margin {money(point.margin)} ({point.y} %)
                                </div>
                              </div>
                            )
                          }}
                        />
                        <Scatter
                          data={points}
                          fill="var(--color-orders)"
                          stroke="var(--card)"
                          strokeWidth={2}
                          className="cursor-pointer"
                          onClick={(point: { id?: string }) => point?.id && navigate(`/sales/order/${point.id}`)}
                        >
                          {points.map((point) => (
                            <Cell key={point.id} fill={point.y < 0 ? "var(--destructive)" : "var(--color-orders)"} />
                          ))}
                        </Scatter>
                      </ScatterChart>
                    </ChartContainer>
                  </ChartBlock>

                  <ChartBlock title="Top customers" hint="Invoiced revenue excl. VAT: costs and margin.">
                    <ChartContainer config={customerConfig} className="aspect-auto h-[260px] w-full">
                      <BarChart data={customers} layout="vertical" maxBarSize={28} margin={{ left: 4, right: 12, top: 4 }}>
                        <CartesianGrid horizontal={false} />
                        <XAxis type="number" tickLine={false} axisLine={false} tickFormatter={compact} />
                        <YAxis
                          type="category"
                          dataKey="name"
                          tickLine={false}
                          axisLine={false}
                          width={120}
                          tickFormatter={(name: string) => (name.length > 18 ? `${name.slice(0, 17)}…` : name)}
                        />
                        <ChartTooltip
                          content={
                            <ChartTooltipContent
                              formatter={(value, name, item) => (
                                <TooltipRow
                                  color={item.color}
                                  label={customerConfig[name as keyof typeof customerConfig]?.label ?? String(name)}
                                  value={money(Number(value))}
                                />
                              )}
                            />
                          }
                        />
                        <ChartLegend content={<ChartLegendContent />} />
                        <Bar dataKey="cost" stackId="customer" fill="var(--color-cost)" stroke="var(--card)" strokeWidth={1} />
                        <Bar dataKey="margin" stackId="customer" fill="var(--color-margin)" radius={[0, 4, 4, 0]} />
                      </BarChart>
                    </ChartContainer>
                  </ChartBlock>

                  <ChartBlock
                    title="Best selling items"
                    hint={`Items by name, ${
                      data.products_count > products.length ? `top ${products.length} of ${data.products_count}` : "all"
                    }: what they sold, their costs and margin share, before order expenses.`}
                  >
                    <ChartContainer config={customerConfig} className="aspect-auto h-[260px] w-full">
                      <BarChart data={products} layout="vertical" maxBarSize={28} margin={{ left: 4, right: 44, top: 4 }}>
                        <CartesianGrid horizontal={false} />
                        <XAxis type="number" tickLine={false} axisLine={false} tickFormatter={compact} />
                        <YAxis
                          type="category"
                          dataKey="name"
                          tickLine={false}
                          axisLine={false}
                          width={120}
                          tickFormatter={(name: string) => (name.length > 18 ? `${name.slice(0, 17)}…` : name)}
                        />
                        <ChartTooltip
                          content={
                            <ChartTooltipContent
                              labelFormatter={(_label, payload) => {
                                const row = payload?.[0]?.payload as (typeof products)[number] | undefined
                                return row ? `${row.name} · ${row.quantity} sold in ${row.orders} orders` : ""
                              }}
                              formatter={(value, name, item) => (
                                <TooltipRow
                                  color={item.color}
                                  label={customerConfig[name as keyof typeof customerConfig]?.label ?? String(name)}
                                  value={money(Number(value))}
                                />
                              )}
                            />
                          }
                        />
                        <ChartLegend content={<ChartLegendContent />} />
                        <Bar dataKey="cost" stackId="product" fill="var(--color-cost)" stroke="var(--card)" strokeWidth={1} />
                        <Bar dataKey="margin" stackId="product" fill="var(--color-margin)" radius={[0, 4, 4, 0]}>
                          <LabelList
                            dataKey="margin_percent"
                            position="right"
                            className="fill-muted-foreground text-[11px] tabular-nums"
                            formatter={(value: number | null) => (value === null ? "" : `${value} %`)}
                          />
                        </Bar>
                      </BarChart>
                    </ChartContainer>
                  </ChartBlock>
                </div>
              )}
              {data.unconverted_currencies.length > 0 && (
                <p className="text-xs text-amber-700">
                  No exchange rate for {data.unconverted_currencies.join(", ")}: those amounts are added unconverted. Set
                  the rate in Settings → Currencies.
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                Invoiced orders count in the month of their first invoice; amounts in other currencies use today's rates.
                Open orders without an invoice are the pipeline.
              </p>
            </>
          )}
        </div>
      )}
    </SectionCard>
  )
}

function TooltipRow({ color, label, value }: { color?: string; label: string; value: string }) {
  return (
    <div className="flex w-full items-center gap-2">
      <span className="h-2.5 w-2.5 shrink-0 rounded-[2px]" style={{ backgroundColor: color }} />
      <span className="text-muted-foreground">{label}</span>
      <span className="ml-auto pl-3 font-medium tabular-nums text-foreground">{value}</span>
    </div>
  )
}

function ChartBlock({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <figure className="min-w-0">
      <figcaption className="mb-2">
        <div className="text-sm font-medium text-foreground">{title}</div>
        <div className="text-xs text-muted-foreground">{hint}</div>
      </figcaption>
      {children}
    </figure>
  )
}

function Kpi({ label, value, detail, alert }: { label: string; value: string; detail: string; alert?: boolean }) {
  return (
    <div className="rounded-lg border border-border/70 px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn("text-lg font-semibold tabular-nums", alert ? "text-rose-600" : "text-foreground")}>{value}</div>
      <div className="truncate text-xs text-muted-foreground">{detail}</div>
    </div>
  )
}
