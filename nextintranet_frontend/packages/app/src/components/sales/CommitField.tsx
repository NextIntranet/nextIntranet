import type { KeyboardEvent } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { toast } from "sonner"

import { cn } from "@/lib/utils"

import { SALES_API, apiErrorMessage, parseDecimal, type OrderDetail } from "./shared"

export function useOrder(orderId: string | undefined) {
  return useQuery<OrderDetail>({
    queryKey: ["sales-order", orderId],
    queryFn: () => apiFetch<OrderDetail>(`${SALES_API}/orders/${orderId}/`),
    enabled: Boolean(orderId),
  })
}

interface OrderRequest {
  /** Path under the order, e.g. "items/" or "items/12/"; empty for the order itself. */
  path?: string
  method: "POST" | "PATCH" | "DELETE"
  body?: unknown
}

/** A change of the order or one of its parts; every endpoint answers with the whole order. */
export function useOrderAction(orderId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: ["sales-order", orderId],
    mutationFn: ({ path = "", method, body }: OrderRequest) =>
      apiFetch<OrderDetail>(`${SALES_API}/orders/${orderId}/${path}`, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    onSuccess: (order) => {
      queryClient.setQueryData(["sales-order", orderId], order)
      queryClient.invalidateQueries({ queryKey: ["sales-orders"] })
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to save the change.")),
    // Field saves overlap and their answers can arrive out of order; re-read the order
    // once the last one is back so the page never keeps an older answer.
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: ["sales-order", orderId] }) <= 1) {
        queryClient.invalidateQueries({ queryKey: ["sales-order", orderId] })
      }
    },
  })
}

/** What a field hands its new value to; a rejected promise puts the saved value back. */
type Commit = (value: string) => void | Promise<unknown>

interface CommitInputProps {
  /** The saved value; the field shows it until the user types. */
  value: string
  onCommit: Commit
  /** Accept a decimal comma and reject anything that is not a number. */
  numeric?: boolean
  /** With `numeric`: let the user clear the field (committed as an empty string). */
  allowEmpty?: boolean
  /** Text that may span several lines (it grows with them); Enter adds a line, leaving the field saves. */
  multiline?: boolean
  disabled?: boolean
  placeholder?: string
  className?: string
  /** A short muted text inside the field on the right, e.g. the currency of an amount. */
  suffix?: string
  "aria-label"?: string
  /** Lets the items table find a row's name field to focus it. */
  "data-item-name"?: number
  /** Lets the items table find a sub-item's name field to focus it. */
  "data-extra-name"?: number
}

const commitClass = cn(
  "w-full rounded border border-transparent bg-transparent px-1.5 py-1 text-sm",
  "hover:border-input focus:border-input focus:bg-background focus:outline-none focus:ring-1 focus:ring-ring",
  "disabled:cursor-default disabled:hover:border-transparent",
)

/**
 * A field that saves on blur or Enter and restores on Escape. It is uncontrolled and
 * re-mounts when the saved value changes, so a server-side normalisation shows up without
 * fighting the user's typing in other fields.
 */
export function CommitInput({ value, onCommit, numeric, allowEmpty, multiline, className, suffix, ...rest }: CommitInputProps) {
  const save = (input: HTMLInputElement | HTMLTextAreaElement, next: string) => {
    // A refused save must not leave the typed text looking as if it was stored.
    Promise.resolve(onCommit(next)).catch(() => {
      input.value = value
    })
  }

  const commit = (input: HTMLInputElement) => {
    const typed = input.value.trim()
    if (typed === value) return
    if (!numeric || (allowEmpty && typed === "")) {
      save(input, typed)
      return
    }
    const parsed = parseDecimal(typed)
    if (parsed === null) {
      input.value = value
      toast.error("Enter a number.")
      return
    }
    if (Number(parsed) !== Number(value || "0") || value === "") {
      save(input, parsed)
    } else {
      input.value = value
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.currentTarget.blur()
    } else if (event.key === "Escape") {
      event.currentTarget.value = value
      event.currentTarget.blur()
    }
  }

  if (multiline) {
    // A single-line input would silently drop the line breaks of a value that has them.
    return (
      <textarea
        key={value}
        defaultValue={value}
        rows={Math.max(1, value.split("\n").length)}
        onBlur={(event) => {
          const typed = event.currentTarget.value.trim()
          if (typed !== value) save(event.currentTarget, typed)
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.currentTarget.value = value
            event.currentTarget.blur()
          }
        }}
        className={cn(commitClass, "block resize-none overflow-hidden leading-snug", className)}
        {...rest}
      />
    )
  }

  const input = (
    <input
      key={value}
      defaultValue={value}
      inputMode={numeric ? "decimal" : undefined}
      onBlur={(event) => commit(event.currentTarget)}
      onKeyDown={onKeyDown}
      className={cn(commitClass, numeric && "text-right tabular-nums", suffix && "pr-7", className)}
      {...rest}
    />
  )
  if (!suffix) return input
  return (
    <div className="relative">
      {input}
      <span className="pointer-events-none absolute inset-y-0 right-1.5 flex items-center text-[11px] text-muted-foreground">
        {suffix}
      </span>
    </div>
  )
}

interface CommitTextareaProps {
  value: string
  onCommit: Commit
  disabled?: boolean
  placeholder?: string
  rows?: number
  className?: string
  "aria-label"?: string
}

export function CommitTextarea({ value, onCommit, className, rows = 3, ...rest }: CommitTextareaProps) {
  return (
    <textarea
      key={value}
      defaultValue={value}
      rows={rows}
      onBlur={(event) => {
        const textarea = event.currentTarget
        if (textarea.value === value) return
        Promise.resolve(onCommit(textarea.value)).catch(() => {
          textarea.value = value
        })
      }}
      className={cn(
        "w-full rounded-md border border-input bg-background px-3 py-2 text-sm",
        "placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        "disabled:cursor-not-allowed disabled:opacity-60",
        className,
      )}
      {...rest}
    />
  )
}
