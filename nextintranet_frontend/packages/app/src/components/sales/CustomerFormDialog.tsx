import { useEffect, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { Loader2, Search } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"

import { Field, SALES_API, apiErrorMessage, fieldClass, type Customer } from "./shared"

type CustomerForm = Omit<Customer, "id" | "is_active" | "orders_count">

const emptyForm: CustomerForm = {
  name: "",
  contact_person: "",
  street: "",
  city: "",
  zip_code: "",
  country: "",
  company_id: "",
  vat_id: "",
  email: "",
  phone: "",
  note: "",
}

interface CustomerFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The customer to edit; a new one is created when empty. */
  customer?: Customer | null
  onSaved?: (customer: Customer) => void
}

export function CustomerFormDialog({ open, onOpenChange, customer, onSaved }: CustomerFormDialogProps) {
  const queryClient = useQueryClient()
  const [form, setForm] = useState<CustomerForm>(emptyForm)

  useEffect(() => {
    if (!open) return
    setForm(customer ? { ...emptyForm, ...pick(customer) } : emptyForm)
  }, [open, customer])

  const set = (field: keyof CustomerForm) => (event: { target: { value: string } }) =>
    setForm((previous) => ({ ...previous, [field]: event.target.value }))

  const lookup = useMutation({
    mutationFn: () =>
      apiFetch<Partial<CustomerForm>>(
        `${SALES_API}/customers/ares/?company_id=${encodeURIComponent(form.company_id.trim())}`,
      ),
    onSuccess: (found) => {
      setForm((previous) => ({ ...previous, ...found }))
      toast.success("Filled in from ARES.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "ARES lookup failed.")),
  })

  const save = useMutation({
    mutationFn: () =>
      apiFetch<Customer>(customer ? `${SALES_API}/customers/${customer.id}/` : `${SALES_API}/customers/`, {
        method: customer ? "PATCH" : "POST",
        body: JSON.stringify(form),
      }),
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ["sales-customers"] })
      toast.success(customer ? "Customer saved." : "Customer added.")
      onSaved?.(saved)
      onOpenChange(false)
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to save the customer.")),
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">{customer ? "Edit customer" : "New customer"}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Enter the company ID and look the company up in the Czech ARES register, or fill it in by hand.
          </DialogDescription>
        </DialogHeader>

        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault()
            save.mutate()
          }}
        >
          <Field label="Company ID (IČO)">
            <div className="flex gap-2">
              <Input value={form.company_id} onChange={set("company_id")} inputMode="numeric" />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!form.company_id.trim() || lookup.isPending}
                onClick={() => lookup.mutate()}
              >
                {lookup.isPending ? <Loader2 className="animate-spin" /> : <Search />}
                ARES
              </Button>
            </div>
          </Field>
          <Field label="VAT ID (DIČ)">
            <Input value={form.vat_id} onChange={set("vat_id")} />
          </Field>
          <Field label="Name *" className="sm:col-span-2">
            <Input value={form.name} onChange={set("name")} required autoFocus={!customer} />
          </Field>
          <Field label="Street" className="sm:col-span-2">
            <Input value={form.street} onChange={set("street")} />
          </Field>
          <Field label="ZIP code">
            <Input value={form.zip_code} onChange={set("zip_code")} />
          </Field>
          <Field label="City">
            <Input value={form.city} onChange={set("city")} />
          </Field>
          <Field label="Country">
            <Input value={form.country} onChange={set("country")} />
          </Field>
          <Field label="Contact person">
            <Input value={form.contact_person} onChange={set("contact_person")} />
          </Field>
          <Field label="E-mail">
            <Input type="email" value={form.email} onChange={set("email")} />
          </Field>
          <Field label="Phone">
            <Input value={form.phone} onChange={set("phone")} />
          </Field>
          <Field label="Internal note" className="sm:col-span-2">
            <textarea value={form.note} onChange={set("note")} rows={2} className={fieldClass} />
          </Field>

          <DialogFooter className="gap-2 sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!form.name.trim() || save.isPending}>
              {customer ? "Save" : "Add customer"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function pick(customer: Customer): CustomerForm {
  const form = { ...emptyForm }
  for (const key of Object.keys(emptyForm) as Array<keyof CustomerForm>) {
    form[key] = customer[key] ?? ""
  }
  return form
}
