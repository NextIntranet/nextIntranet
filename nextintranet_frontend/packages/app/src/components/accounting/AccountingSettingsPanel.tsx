import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { Plus } from "lucide-react"
import { toast } from "sonner"

import { CommitInput } from "@/components/sales/CommitField"
import { CurrencySelect } from "@/components/sales/useCurrencies"
import { SALES_API, apiErrorMessage, fieldClass, type Seller } from "@/components/sales/shared"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"

import {
  ACCOUNTING_API,
  accountingSettingsKey,
  booksKey,
  directionLabel,
  proposalModeLabel,
  useAccountingSettings,
  useBooks,
  useCategories,
  type AccountingSettings,
  type Book,
  type Category,
  type Direction,
  type ProposalMode,
} from "./shared"

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

/** The "Accounting" section of the Settings page: the module switch, books and their categories. */
export function AccountingSettingsPanel() {
  const queryClient = useQueryClient()
  const { data: settings } = useAccountingSettings()
  const enabled = settings?.enabled ?? false
  const { data: books } = useBooks(enabled)

  const toggle = useMutation({
    mutationFn: (value: boolean) =>
      apiFetch<AccountingSettings>(`${ACCOUNTING_API}/settings/`, { method: "PATCH", body: JSON.stringify({ enabled: value }) }),
    onSuccess: (saved) => {
      queryClient.setQueryData(accountingSettingsKey, saved)
      toast.success(saved.enabled ? "Accounting turned on." : "Accounting turned off.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to change the accounting settings.")),
  })

  return (
    <div className="space-y-6">
      <div className="flex flex-row items-center justify-between gap-4">
        <div className="space-y-0.5">
          <Label htmlFor="accounting-enabled">Accounting module</Label>
          <p className="text-xs text-muted-foreground">
            Tax records (daňová evidence): income and expenses linked to orders, invoices, payments and purchases, with
            reports for any period. When off, the Accounting menu, its data and its MCP tools are unavailable to
            everyone; nothing is deleted.
          </p>
        </div>
        <Switch
          id="accounting-enabled"
          checked={enabled}
          disabled={!settings?.can_manage || toggle.isPending}
          onCheckedChange={(value) => toggle.mutate(value)}
        />
      </div>
      {settings && !settings.can_manage && (
        <p className="text-xs text-muted-foreground">Only an accounting administrator can turn the module on or off.</p>
      )}
      {enabled && (
        <>
          <div className="space-y-3 border-t border-border pt-5">
            <div>
              <h3 className="text-sm font-semibold">Books</h3>
              <p className="text-xs text-muted-foreground">
                One per seller. Tax records count money when it moves; double-entry accounting comes later.
              </p>
            </div>
            {(books ?? []).map((book) => (
              <BookEditor key={book.id} book={book} canEdit={Boolean(settings?.can_manage)} />
            ))}
            {settings?.can_manage && <NewBookForm onCreated={() => queryClient.invalidateQueries({ queryKey: booksKey })} />}
          </div>
        </>
      )}
    </div>
  )
}

function NewBookForm({ onCreated }: { onCreated: () => void }) {
  const { data: sellers } = useQuery<Seller[]>({
    queryKey: ["sales-sellers"],
    queryFn: () => apiFetch<Seller[]>(`${SALES_API}/sellers/`),
  })
  const [sellerId, setSellerId] = useState("")
  const [name, setName] = useState("")
  const create = useMutation({
    mutationFn: () =>
      apiFetch(`${ACCOUNTING_API}/books/`, {
        method: "POST",
        body: JSON.stringify({ seller_id: sellerId || sellers?.[0]?.id, name: name.trim(), mode: "tax_records" }),
      }),
    onSuccess: () => {
      setName("")
      onCreated()
      toast.success("Book created with the usual categories.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to create the book.")),
  })
  if (!sellers?.length) {
    return <p className="text-xs text-muted-foreground">Add a seller profile in Settings → Sales first.</p>
  }
  return (
    <form
      className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border p-3"
      onSubmit={(event) => {
        event.preventDefault()
        create.mutate()
      }}
    >
      <select
        aria-label="Seller of the new book"
        value={sellerId || sellers[0].id}
        onChange={(event) => setSellerId(event.target.value)}
        className={cn(fieldClass, "h-8 w-56")}
      >
        {sellers.map((seller) => (
          <option key={seller.id} value={seller.id}>
            {seller.name}
          </option>
        ))}
      </select>
      <Input
        aria-label="Name of the new book"
        placeholder="Name (the seller's when empty)"
        className="h-8 w-56 flex-1"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Button type="submit" variant="outline" size="sm" disabled={create.isPending}>
        <Plus />
        New book (tax records)
      </Button>
    </form>
  )
}

function BookEditor({ book, canEdit }: { book: Book; canEdit: boolean }) {
  const queryClient = useQueryClient()
  const patch = (body: Partial<Book>) =>
    apiFetch(`${ACCOUNTING_API}/books/${book.id}/`, { method: "PATCH", body: JSON.stringify(body) })
      .then(() => queryClient.invalidateQueries({ queryKey: booksKey }))
      .catch((error) => {
        toast.error(apiErrorMessage(error, "Failed to save the book."))
        throw error
      })

  return (
    <div className="space-y-3 rounded-lg border border-border/70 p-3">
      <div className="grid gap-2 sm:grid-cols-[1fr_8rem_10rem_9rem_9rem]">
        <label className="space-y-1 text-xs text-muted-foreground">
          Name · {book.seller_name}
          <CommitInput aria-label="Book name" value={book.name} disabled={!canEdit} className="font-medium" onCommit={(name) => (name ? patch({ name }) : Promise.reject())} />
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          Currency
          <CurrencySelect
            aria-label="Book currency"
            value={book.currency}
            disabled={!canEdit}
            className="h-8"
            onChange={(currency) => void patch({ currency }).catch(() => undefined)}
          />
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          Fiscal year starts
          <select
            value={book.fiscal_year_start}
            disabled={!canEdit}
            onChange={(event) => void patch({ fiscal_year_start: Number(event.target.value) }).catch(() => undefined)}
            className={cn(fieldClass, "h-8")}
          >
            {MONTHS.map((month, index) => (
              <option key={month} value={index + 1}>
                {month}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          Income numbers
          <CommitInput aria-label="Income entry number format" value={book.income_number_format} disabled={!canEdit} className="font-mono text-xs" onCommit={(income_number_format) => patch({ income_number_format })} />
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          Expense numbers
          <CommitInput aria-label="Expense entry number format" value={book.expense_number_format} disabled={!canEdit} className="font-mono text-xs" onCommit={(expense_number_format) => patch({ expense_number_format })} />
        </label>
      </div>
      <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
        <label className="flex items-center gap-1.5">
          <Switch checked={book.is_vat_payer} disabled={!canEdit} onCheckedChange={(is_vat_payer) => void patch({ is_vat_payer }).catch(() => undefined)} />
          VAT payer
        </label>
        <label className="flex items-center gap-1.5">
          <Switch checked={book.is_active} disabled={!canEdit} onCheckedChange={(is_active) => void patch({ is_active }).catch(() => undefined)} />
          Active
        </label>
        <label className="flex items-center gap-1.5" title="Purchases and entries without a seller go to the default book">
          <Switch checked={book.is_default} disabled={!canEdit} onCheckedChange={(is_default) => void patch({ is_default }).catch(() => undefined)} />
          Default book
        </label>
      </div>
      <div className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
        {(
          [
            ["sales_payments", "A recorded sales payment or refund makes"],
            ["order_expenses", "An order expense makes"],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="space-y-1">
            {label}
            <select
              value={book[key]}
              disabled={!canEdit}
              onChange={(event) => void patch({ [key]: event.target.value as ProposalMode }).catch(() => undefined)}
              className={cn(fieldClass, "h-8")}
            >
              {Object.entries(proposalModeLabel).map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <CategoriesEditor book={book} direction="income" canEdit={canEdit} />
        <CategoriesEditor book={book} direction="expense" canEdit={canEdit} />
      </div>
    </div>
  )
}

function CategoriesEditor({ book, direction, canEdit }: { book: Book; direction: Direction; canEdit: boolean }) {
  const queryClient = useQueryClient()
  const { data: categories } = useCategories(book.id)
  const [name, setName] = useState("")
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["accounting-categories", book.id] })
  const request = (path: string, method: "POST" | "PATCH", body: unknown) =>
    apiFetch(`${ACCOUNTING_API}/categories/${path}`, { method, body: JSON.stringify(body) })
      .then(refresh)
      .catch((error) => {
        toast.error(apiErrorMessage(error, "Failed to save the category."))
        throw error
      })
  const patch = (category: Category, body: Partial<Category>) => request(`${category.id}/`, "PATCH", body)
  const rows = (categories ?? []).filter((category) => category.direction === direction)

  return (
    <div className="rounded-md border border-border/60">
      <div className="border-b border-border/60 px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {directionLabel[direction]} categories
      </div>
      {rows.map((category) => (
        <div key={category.id} className={cn("flex items-center gap-2 px-1 py-0.5", !category.is_active && "opacity-50")}>
          <div className="min-w-0 flex-1">
            <CommitInput
              aria-label="Category name"
              value={category.name}
              disabled={!canEdit}
              className="py-0.5 text-xs"
              onCommit={(value) => (value ? patch(category, { name: value }) : Promise.reject())}
            />
          </div>
          <label className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground" title="Counts toward the tax base">
            <input
              type="checkbox"
              checked={category.tax_relevant}
              disabled={!canEdit}
              onChange={(event) => void patch(category, { tax_relevant: event.target.checked }).catch(() => undefined)}
            />
            tax
          </label>
          <label className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
            <input
              type="checkbox"
              checked={category.is_active}
              disabled={!canEdit}
              onChange={(event) => void patch(category, { is_active: event.target.checked }).catch(() => undefined)}
            />
            active
          </label>
        </div>
      ))}
      {canEdit && (
        <form
          className="flex gap-2 border-t border-border/60 p-1.5"
          onSubmit={(event) => {
            event.preventDefault()
            if (!name.trim()) return
            void request("", "POST", { book_id: book.id, direction, name: name.trim(), tax_relevant: true })
              .then(() => setName(""))
              .catch(() => undefined)
          }}
        >
          <Input
            aria-label={`New ${direction} category`}
            placeholder={`New ${direction} category`}
            className="h-7 flex-1 text-xs"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Button type="submit" variant="outline" size="sm" className="h-7 text-xs" disabled={!name.trim()}>
            <Plus />
            Add
          </Button>
        </form>
      )}
    </div>
  )
}
