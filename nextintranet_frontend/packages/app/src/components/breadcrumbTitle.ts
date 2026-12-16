import { useEffect, useSyncExternalStore } from "react"
import { useLocation } from "react-router-dom"

/**
 * Readable names for URL segments that are ids, e.g. an order's number instead of
 * "#731ae97c". A detail page names itself with `useBreadcrumbTitle`; the header reads it.
 */
const titles = new Map<string, string>()
const listeners = new Set<() => void>()
let version = 0

function notify() {
  version += 1
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The registered names by path; re-renders the caller when one changes. */
export function useBreadcrumbTitles(): ReadonlyMap<string, string> {
  useSyncExternalStore(subscribe, () => version)
  return titles
}

/** Names the current page in the breadcrumb while it is shown, e.g. `useBreadcrumbTitle(order?.number)`. */
export function useBreadcrumbTitle(title: string | null | undefined) {
  const { pathname } = useLocation()
  const path = pathname.replace(/\/+$/, "") || "/"
  useEffect(() => {
    if (!title) return
    titles.set(path, title)
    notify()
    return () => {
      if (titles.get(path) === title) {
        titles.delete(path)
        notify()
      }
    }
  }, [path, title])
}
