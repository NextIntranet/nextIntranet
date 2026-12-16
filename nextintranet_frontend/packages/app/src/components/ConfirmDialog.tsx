import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"

interface ConfirmRequest {
  title: string
  description: string
  resolve: (confirmed: boolean) => void
}

let openConfirm: ((request: ConfirmRequest) => void) | null = null

/**
 * Asks the user to confirm an action in an in-app dialog and resolves with the answer.
 *
 * Use it instead of `window.confirm`, which some embedded browsers do not show at all
 * (it then returns false at once and the action silently never happens). The question
 * up to its first "?" is the title, the rest of the message the description.
 */
export function confirmAction(message: string): Promise<boolean> {
  const split = message.indexOf("? ")
  const title = split === -1 ? message : message.slice(0, split + 1)
  const description = split === -1 ? "" : message.slice(split + 2)
  if (!openConfirm) return Promise.resolve(window.confirm(message))
  return new Promise((resolve) => openConfirm?.({ title, description, resolve }))
}

/** Mounted once in the layout; shows the dialogs `confirmAction` asks for. */
export function ConfirmDialogHost() {
  const [request, setRequest] = useState<ConfirmRequest | null>(null)

  useEffect(() => {
    openConfirm = (next) =>
      setRequest((previous) => {
        // A question still open is answered "no" when another one takes its place.
        previous?.resolve(false)
        return next
      })
    return () => {
      openConfirm = null
    }
  }, [])

  const answer = (confirmed: boolean) => {
    request?.resolve(confirmed)
    setRequest(null)
  }

  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && answer(false)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">{request?.title}</DialogTitle>
          {request?.description ? (
            <DialogDescription className="text-sm text-muted-foreground">{request.description}</DialogDescription>
          ) : (
            <DialogDescription className="sr-only">Confirm the action.</DialogDescription>
          )}
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={() => answer(false)}>
            Back
          </Button>
          <Button type="button" autoFocus onClick={() => answer(true)}>
            Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
