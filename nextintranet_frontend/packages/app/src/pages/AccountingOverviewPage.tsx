import { Link } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { Sparkles } from "lucide-react"
import { toast } from "sonner"

import { BookBar, useBookAndYear } from "@/components/accounting/BookBar"
import { ACCOUNTING_API, type Report, type ReportCategory } from "@/components/accounting/shared"
import { apiErrorMessage, formatDate, formatMoney } from "@/components/sales/shared"
import { Button } from "@/components/ui/button"
import { hasAreaLevel, useMe } from "@/hooks/useMe"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

/** The year at a glance: income, expenses, tax base, categories, months and what is waiting. */
export function AccountingOverviewPage() {
  const { books, isLoading, book, year, setYear, selectBook } = useBookAndYear()
  const queryClient = useQueryClient()
  const { data: me } = useMe()
  const canEdit = hasAreaLevel(me, "accounting", "write")
  const propose = useMutation({
    mutationFn: () =>
      apiFetch<{ sales_payments: number; order_expenses: number }>(`${ACCOUNTING_API}/books/${book?.id}/propose/`, {
        method: "POST",
        body: JSON.stringify({ year }),
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ["accounting-report"] })
      queryClient.invalidateQueries({ queryKey: ["accounting-entries"] })
      const total = created.sales_payments + created.order_expenses
      toast.success(
        total
          ? `${total} draft ${total === 1 ? "entry" : "entries"}: ${created.sales_payments} from payments, ${created.order_expenses} from order expenses.`
          : "Every payment and order expense of the year is in the books already.",
      )
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to propose the entries.")),
  })
  const { data: report } = useQuery<Report>({
    queryKey: ["accounting-report", book?.id, year],
    queryFn: () => apiFetch<Report>(`${ACCOUNTING_API}/books/${book?.id}/report/?year=${year}`),
    enabled: Boolean(book),
  })

  if (isLoading) return <Skeleton className="m-6 h-40" />
  if (!book || !books) return <NoBook />
  const currency = book.currency
  const money = (value: string | undefined) => formatMoney(value ?? 0, currency)

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-4 py-4 lg:px-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Accounting</h1>
          <p className="text-sm text-muted-foreground">
            {book.name} · tax records
            {report ? ` · ${formatDate(report.date_from)} – ${formatDate(report.date_to)}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit && (
            <Button
              variant="outline"
              disabled={propose.isPending}
              title="Draft entries for the year's sales payments and order expenses that are not in the books yet"
              onClick={() => propose.mutate()}
            >
              <Sparkles />
              Propose from sales
            </Button>
          )}
          <BookBar books={books} book={book} year={year} onBook={selectBook} onYear={setYear} />
        </div>
      </div>

      {!report ? (
        <Skeleton className="h-40" />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Tile label="Income" value={money(report.income)} tone="good" />
            <Tile label="Expenses" value={money(report.expense)} />
            <Tile label="Result" value={money(report.result)} tone={Number(report.result) < 0 ? "bad" : undefined} />
            <Tile
              label="Tax base (actual expenses)"
              value={money(report.tax_base)}
              detail={`${money(report.tax_income)} taxable income − ${money(report.tax_expense)} tax expenses`}
            />
          </div>

          {(report.drafts > 0 || report.without_links > 0) && (
            <div className="flex flex-wrap gap-2 text-sm">
              {report.drafts > 0 && (
                <Link to="/accounting/entry?status=draft" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-amber-900 hover:bg-amber-100">
                  {report.drafts} draft {report.drafts === 1 ? "entry waits" : "entries wait"} for confirmation
                </Link>
              )}
              {report.without_links > 0 && (
                <span className="rounded-md border border-border bg-muted/40 px-3 py-1.5 text-muted-foreground">
                  {report.without_links} {report.without_links === 1 ? "entry is" : "entries are"} not linked to anything
                </span>
              )}
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <CategoryTable title="Income by category" rows={report.categories.filter((row) => row.direction === "income")} currency={currency} />
            <CategoryTable title="Expenses by category" rows={report.categories.filter((row) => row.direction === "expense")} currency={currency} />
          </div>

          <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
            <Months report={report} currency={currency} />
            <section className="rounded-lg border border-border/70">
              <h2 className="border-b border-border/60 px-4 py-2 text-sm font-semibold">Flat-rate expenses</h2>
              <p className="px-4 pt-2 text-xs text-muted-foreground">
                The tax base if a flat rate of taxable income were claimed instead of actual expenses.
              </p>
              <table className="w-full text-sm">
                <tbody>
                  <tr className="border-b border-border/40">
                    <td className="px-4 py-1.5">Actual expenses</td>
                    <td className="px-4 py-1.5 text-right tabular-nums">{money(report.tax_base)}</td>
                  </tr>
                  {report.flat_rate.map((row) => (
                    <tr key={row.percent} className="border-b border-border/40 last:border-b-0">
                      <td className="px-4 py-1.5">{row.percent} % flat rate</td>
                      <td
                        className={cn(
                          "px-4 py-1.5 text-right tabular-nums",
                          Number(row.tax_base) < Number(report.tax_base) && "font-semibold text-green-700",
                        )}
                      >
                        {money(row.tax_base)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </div>
          <p className="text-xs text-muted-foreground">
            Only posted entries count. Whether an entry is tax-relevant and the tax return itself stay your and your
            accountant's call.
          </p>
        </>
      )}
    </div>
  )
}

function NoBook() {
  return (
    <div className="mx-auto max-w-xl px-4 py-16 text-center">
      <h1 className="text-xl font-semibold">No book yet</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Create a book for a seller in{" "}
        <Link to="/settings#accounting" className="font-medium text-primary hover:underline">
          Settings → Accounting
        </Link>
        ; it starts with the usual income and expense categories.
      </p>
    </div>
  )
}

function Tile({ label, value, detail, tone }: { label: string; value: string; detail?: string; tone?: "good" | "bad" }) {
  return (
    <div className="rounded-lg border border-border/70 px-4 py-3">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={cn("mt-1 text-xl font-semibold tabular-nums", tone === "good" && "text-green-700", tone === "bad" && "text-rose-600")}>
        {value}
      </div>
      {detail && <div className="mt-0.5 text-xs text-muted-foreground">{detail}</div>}
    </div>
  )
}

function CategoryTable({ title, rows, currency }: { title: string; rows: ReportCategory[]; currency: string }) {
  const total = rows.reduce((sum, row) => sum + Number(row.total), 0)
  return (
    <section className="rounded-lg border border-border/70">
      <h2 className="border-b border-border/60 px-4 py-2 text-sm font-semibold">{title}</h2>
      <table className="w-full text-sm">
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.id}-${row.name}`} className={cn("border-b border-border/40", Number(row.total) === 0 && "text-muted-foreground")}>
              <td className="px-4 py-1">
                {row.name}
                {!row.tax_relevant && <span className="ml-1.5 text-[11px] text-muted-foreground">(not in tax base)</span>}
              </td>
              <td className="px-2 py-1 text-right text-xs text-muted-foreground">{row.count || ""}</td>
              <td className="px-4 py-1 text-right tabular-nums">{formatMoney(row.total, currency)}</td>
            </tr>
          ))}
          <tr className="font-semibold">
            <td className="px-4 py-1.5">Total</td>
            <td />
            <td className="px-4 py-1.5 text-right tabular-nums">{formatMoney(total, currency)}</td>
          </tr>
        </tbody>
      </table>
    </section>
  )
}

function Months({ report, currency }: { report: Report; currency: string }) {
  const peak = Math.max(1, ...report.months.flatMap((row) => [Math.abs(Number(row.income)), Math.abs(Number(row.expense))]))
  return (
    <section className="rounded-lg border border-border/70">
      <h2 className="border-b border-border/60 px-4 py-2 text-sm font-semibold">Month by month</h2>
      {report.months.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">No posted entries in this year.</p>
      ) : (
        <div className="space-y-1.5 px-4 py-3">
          {report.months.map((row) => (
            <div key={row.month} className="grid grid-cols-[4.5rem_1fr] items-center gap-2 text-xs">
              <span className="tabular-nums text-muted-foreground">{row.month}</span>
              <div className="space-y-0.5">
                <Bar value={Number(row.income)} peak={peak} className="bg-green-500/70" label={formatMoney(row.income, currency)} />
                <Bar value={Number(row.expense)} peak={peak} className="bg-rose-400/70" label={formatMoney(row.expense, currency)} />
              </div>
            </div>
          ))}
          <div className="flex gap-4 pt-1 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1"><span className="h-2 w-3 rounded-sm bg-green-500/70" />Income</span>
            <span className="flex items-center gap-1"><span className="h-2 w-3 rounded-sm bg-rose-400/70" />Expenses</span>
          </div>
        </div>
      )}
    </section>
  )
}

function Bar({ value, peak, className, label }: { value: number; peak: number; className: string; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className={cn("h-2.5 rounded-sm", className)} style={{ width: `${Math.max(0.5, (Math.abs(value) / peak) * 100)}%` }} />
      <span className="shrink-0 tabular-nums text-muted-foreground">{label}</span>
    </div>
  )
}
