import { useEffect, useState } from "react"

import { fieldClass } from "@/components/sales/shared"
import { cn } from "@/lib/utils"

import { fiscalYearOf, rememberBook, rememberedBook, useBooks, type Book } from "./shared"

/** The book and fiscal year a page shows; remembers the book in this browser. */
export function useBookAndYear() {
  const { data: books, isLoading } = useBooks()
  const [bookId, setBookId] = useState<string | null>(null)
  const book = books?.find((item) => item.id === bookId) ?? rememberedBook(books)
  const [year, setYear] = useState<number | null>(null)
  useEffect(() => {
    if (book && year === null) setYear(fiscalYearOf(book))
  }, [book, year])
  const selectBook = (id: string) => {
    rememberBook(id)
    setBookId(id)
  }
  return { books, isLoading, book, year: year ?? fiscalYearOf(book), setYear, selectBook }
}

/** First and last day of the fiscal year starting in `year`, as ISO dates. */
export function fiscalYearRange(book: Book, year: number): [string, string] {
  const start = new Date(Date.UTC(year, book.fiscal_year_start - 1, 1))
  const end = new Date(Date.UTC(year + 1, book.fiscal_year_start - 1, 0))
  return [start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)]
}

export function BookBar({
  books,
  book,
  year,
  onBook,
  onYear,
}: {
  books: Book[]
  book: Book
  year: number
  onBook: (id: string) => void
  onYear: (year: number) => void
}) {
  const current = fiscalYearOf(book)
  const years = Array.from({ length: 6 }, (_item, index) => current - index)
  const label = (value: number) => (book.fiscal_year_start === 1 ? String(value) : `${value}/${String(value + 1).slice(2)}`)
  return (
    <div className="flex flex-wrap items-center gap-2">
      {books.length > 1 && (
        <select aria-label="Book" value={book.id} onChange={(event) => onBook(event.target.value)} className={cn(fieldClass, "h-9 w-56")}>
          {books.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      )}
      <select aria-label="Fiscal year" value={year} onChange={(event) => onYear(Number(event.target.value))} className={cn(fieldClass, "h-9 w-28")}>
        {years.map((value) => (
          <option key={value} value={value}>
            {label(value)}
          </option>
        ))}
      </select>
    </div>
  )
}
