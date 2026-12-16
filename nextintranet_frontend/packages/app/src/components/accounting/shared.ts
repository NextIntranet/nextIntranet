import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"

export const ACCOUNTING_API = "/api/v1/accounting"

export interface AccountingSettings {
  /** The accounting module is switched on for this installation. */
  enabled: boolean
  /** The current user may change these settings. */
  can_manage: boolean
}

export type BookMode = "tax_records" | "double_entry"
export type Direction = "income" | "expense"
export type EntryStatus = "draft" | "posted"
export type EntrySource = "manual" | "sales_payment" | "order_expense" | "purchase" | "bank"
export type PaymentMethod = "bank" | "cash" | "card" | "offset" | "other"

export interface Book {
  id: string
  seller_id: string
  seller_name: string
  name: string
  mode: BookMode
  currency: string
  /** The month the fiscal year starts with; 1 = calendar year. */
  fiscal_year_start: number
  is_vat_payer: boolean
  income_number_format: string
  expense_number_format: string
  /** Gets purchases and other entries without a seller. */
  is_default: boolean
  /** What a recorded sales payment does: nothing, a draft entry, or a posted entry. */
  sales_payments: ProposalMode
  order_expenses: ProposalMode
  is_active: boolean
}

export type ProposalMode = "off" | "propose" | "post"

export const proposalModeLabel: Record<ProposalMode, string> = {
  off: "Nothing",
  propose: "Draft entry to confirm",
  post: "Posted entry",
}

export interface Category {
  id: number
  book_id: string
  direction: Direction
  name: string
  code: string
  /** Counts toward the tax base. */
  tax_relevant: boolean
  position: number
  is_active: boolean
}

export interface EntryLink {
  id: number
  /** A link registry key, or "url" for an outside link. */
  target: string
  target_title: string
  object_id: string
  url: string
  label: string
  /** Where the object opens in the intranet; empty for outside links and deleted objects. */
  path: string
}

export interface Entry {
  id: string
  book_id: string
  number: string
  date: string
  direction: Direction
  category_id: number | null
  category_name: string | null
  amount: string
  currency: string
  rate: string
  amount_base: string
  tax_relevant: boolean
  payment_method: PaymentMethod
  counterparty: string
  description: string
  document_number: string
  status: EntryStatus
  source: EntrySource
  links: EntryLink[]
  /** Only in lists. */
  attachments_count?: number | null
  comments_count?: number | null
  created_by_name: string
  created_at: string
}

export interface LinkTarget {
  key: string
  title: string
}

/** One object found by the link search. */
export interface LinkCandidate {
  target: string
  object_id: string
  label: string
  path: string
}

export interface ReportCategory {
  id: number | null
  direction: Direction
  name: string
  code: string
  tax_relevant: boolean
  total: string
  count: number
}

export interface Report {
  currency: string
  date_from: string
  date_to: string
  income: string
  expense: string
  result: string
  tax_income: string
  tax_expense: string
  tax_base: string
  flat_rate: { percent: number; expense: string; tax_base: string }[]
  categories: ReportCategory[]
  months: { month: string; income: string; expense: string }[]
  entries: number
  drafts: number
  without_links: number
}

export const directionLabel: Record<Direction, string> = { income: "Income", expense: "Expense" }

export const paymentMethodLabel: Record<PaymentMethod, string> = {
  bank: "Bank transfer",
  cash: "Cash",
  card: "Card",
  offset: "Offset",
  other: "Other",
}

export const sourceLabel: Record<EntrySource, string> = {
  manual: "Entered by hand",
  sales_payment: "Sales payment",
  order_expense: "Order expense",
  purchase: "Purchase",
  bank: "Bank",
}

export const accountingSettingsKey = ["accounting-settings"]

/** The module switch; readable by every signed-in user because the menu depends on it. */
export function useAccountingSettings() {
  return useQuery<AccountingSettings>({
    queryKey: accountingSettingsKey,
    queryFn: () => apiFetch<AccountingSettings>(`${ACCOUNTING_API}/settings/`),
    staleTime: 60_000,
  })
}

export const booksKey = ["accounting-books"]

export function useBooks(enabled = true) {
  return useQuery<Book[]>({
    queryKey: booksKey,
    queryFn: () => apiFetch<Book[]>(`${ACCOUNTING_API}/books/`),
    enabled,
  })
}

export function useCategories(bookId: string | undefined) {
  return useQuery<Category[]>({
    queryKey: ["accounting-categories", bookId],
    queryFn: () => apiFetch<Category[]>(`${ACCOUNTING_API}/categories/?book=${bookId}`),
    enabled: Boolean(bookId),
  })
}

export function useLinkTargets(enabled = true) {
  return useQuery<LinkTarget[]>({
    queryKey: ["accounting-link-targets"],
    queryFn: () => apiFetch<LinkTarget[]>(`${ACCOUNTING_API}/link-targets/`),
    enabled,
    staleTime: 5 * 60_000,
  })
}

const BOOK_KEY = "accounting-book"

/** The book the user worked with last, remembered in this browser. */
export function rememberedBook(books: Book[] | undefined): Book | undefined {
  if (!books?.length) return undefined
  let saved: string | null = null
  try {
    saved = window.localStorage.getItem(BOOK_KEY)
  } catch {
    saved = null
  }
  return books.find((book) => book.id === saved) ?? books.find((book) => book.is_active) ?? books[0]
}

export function rememberBook(id: string) {
  try {
    window.localStorage.setItem(BOOK_KEY, id)
  } catch {
    // Private mode: the first book is used next time.
  }
}

/** The fiscal year of `day` for a book: the year it starts in. */
export function fiscalYearOf(book: Book | undefined, day = new Date()): number {
  const start = book?.fiscal_year_start ?? 1
  return day.getMonth() + 1 >= start ? day.getFullYear() : day.getFullYear() - 1
}
