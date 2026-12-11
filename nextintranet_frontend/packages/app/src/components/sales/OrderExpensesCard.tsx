import { useState } from "react"
import { Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

import { CommitInput, useOrderAction } from "./CommitField"
import { OrderMaterialsSection, StockStateBadge } from "./OrderMaterialsSection"
import { SectionCard, formatMoney, parseDecimal, todayIso, trimDecimal, type OrderDetail, type OrderExpense } from "./shared"

const headClass = "px-2 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"

export function OrderExpensesCard({ order, canEdit }: { order: OrderDetail; canEdit: boolean }) {
  const action = useOrderAction(order.id)
  const [draft, setDraft] = useState({ date: todayIso(), description: "", supplier: "", amount: "" })

  const patch = (expense: OrderExpense, body: Record<string, unknown>) =>
    action.mutateAsync({ path: `expenses/${expense.id}/`, method: "PATCH", body })

  const add = () => {
    const amount = parseDecimal(draft.amount)
    if (!draft.description.trim() || amount === null) {
      toast.error("Enter a description and an amount.")
      return
    }
    action.mutate(
      { path: "expenses/", method: "POST", body: { ...draft, description: draft.description.trim(), amount } },
      { onSuccess: () => setDraft({ date: draft.date, description: "", supplier: "", amount: "" }) },
    )
  }

  const costs = Number(order.totals.stock_cost) + Number(order.totals.expenses)
  const summary = [
    order.materials.length ? `Stock ${formatMoney(order.totals.stock_cost, order.currency)}` : "",
    order.expenses.length ? `Other ${formatMoney(order.totals.expenses, order.currency)}` : "",
  ].filter(Boolean)

  return (
    <SectionCard
      title="Costs"
      summary={
        summary.length ? (
          <span className="inline-flex items-center gap-2">
            {summary.join(" · ")}
            {order.materials.length > 0 && <StockStateBadge state={order.stock.state} />}
          </span>
        ) : (
          "None recorded"
        )
      }
      actions={
        costs > 0 ? (
          <span className="text-sm tabular-nums text-muted-foreground">{formatMoney(costs, order.currency)}</span>
        ) : undefined
      }
    >
      <OrderMaterialsSection order={order} canEdit={canEdit} />

      <div className="flex items-center gap-2 border-b border-t border-border/60 bg-muted/30 px-4 py-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Other expenses</span>
        {order.expenses.length > 0 && (
          <span className="ml-auto text-xs tabular-nums text-muted-foreground">
            {formatMoney(order.totals.expenses, order.currency)}
          </span>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[36rem] border-collapse text-sm">
          <thead>
            <tr className="border-b border-border/60">
              <th className={`${headClass} w-36 pl-4`}>Date</th>
              <th className={headClass}>Description</th>
              <th className={`${headClass} w-44`}>Supplier</th>
              <th className={`${headClass} w-28 text-right`}>Amount excl. VAT</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {order.expenses.map((expense) => (
              <tr key={expense.id} className="border-b border-border/40">
                <td className="py-1 pl-2.5 pr-1">
                  <input
                    key={expense.date}
                    type="date"
                    aria-label="Expense date"
                    defaultValue={expense.date}
                    disabled={!canEdit}
                    onBlur={(event) => {
                      const input = event.currentTarget
                      if (input.value && input.value !== expense.date) {
                        patch(expense, { date: input.value }).catch(() => {
                          input.value = expense.date
                        })
                      }
                    }}
                    className="w-full rounded border border-transparent bg-transparent px-1.5 py-1 text-sm hover:border-input focus:border-input focus:outline-none"
                  />
                </td>
                <td className="px-1 py-1">
                  <CommitInput
                    aria-label="Expense description"
                    value={expense.description}
                    disabled={!canEdit}
                    onCommit={(description) => (description ? patch(expense, { description }) : Promise.reject())}
                  />
                </td>
                <td className="px-1 py-1">
                  <CommitInput
                    aria-label="Expense supplier"
                    value={expense.supplier}
                    disabled={!canEdit}
                    placeholder="–"
                    onCommit={(supplier) => patch(expense, { supplier })}
                  />
                </td>
                <td className="px-1 py-1">
                  <CommitInput
                    aria-label="Expense amount"
                    numeric
                    value={trimDecimal(expense.amount)}
                    disabled={!canEdit}
                    onCommit={(amount) => patch(expense, { amount })}
                  />
                </td>
                <td className="py-1 pr-2 text-right">
                  {canEdit && (
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8"
                      aria-label={`Remove expense ${expense.description}`}
                      onClick={() => action.mutate({ path: `expenses/${expense.id}/`, method: "DELETE" })}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
            {order.expenses.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-sm text-muted-foreground">
                  Costs that are not stock: shipping, subcontracts, material bought on the side.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {canEdit && (
        <form
          className="grid gap-2 border-t border-border/60 px-4 py-3 sm:grid-cols-[9rem_1fr_11rem_8rem_auto]"
          onSubmit={(event) => {
            event.preventDefault()
            add()
          }}
        >
          <Input
            type="date"
            aria-label="New expense date"
            value={draft.date}
            onChange={(event) => setDraft((previous) => ({ ...previous, date: event.target.value }))}
          />
          <Input
            aria-label="New expense description"
            placeholder="What was it for"
            value={draft.description}
            onChange={(event) => setDraft((previous) => ({ ...previous, description: event.target.value }))}
          />
          <Input
            aria-label="New expense supplier"
            placeholder="Supplier"
            value={draft.supplier}
            onChange={(event) => setDraft((previous) => ({ ...previous, supplier: event.target.value }))}
          />
          <Input
            aria-label="New expense amount"
            placeholder="Amount"
            inputMode="decimal"
            className="text-right"
            value={draft.amount}
            onChange={(event) => setDraft((previous) => ({ ...previous, amount: event.target.value }))}
          />
          <Button type="submit" variant="outline" size="sm" disabled={action.isPending}>
            <Plus />
            Add
          </Button>
        </form>
      )}
    </SectionCard>
  )
}
