import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { Pencil, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import {
  Field,
  SALES_API,
  apiErrorMessage,
  bankAccountLabel,
  fieldClass,
  type Seller,
  type SellerBankAccount,
} from "@/components/sales/shared"
import { CurrencySelect, useCurrencies } from "@/components/sales/useCurrencies"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { hasAreaLevel, useMe } from "@/hooks/useMe"
import { confirmAction } from "@/components/ConfirmDialog"

type SellerForm = Omit<Seller, "id" | "default_due_days"> & { default_due_days: string }

const emptyForm: SellerForm = {
  name: "",
  street: "",
  city: "",
  zip_code: "",
  country: "Česká republika",
  company_id: "",
  vat_id: "",
  is_vat_payer: false,
  register_note: "",
  email: "",
  phone: "",
  website: "",
  bank_accounts: [],
  default_currency: "CZK",
  default_due_days: "14",
  default_vat_rate: "21",
  document_footer: "",
  is_default: false,
  is_active: true,
}

export function SalesSellersPage({ embedded = false }: { embedded?: boolean } = {}) {
  const queryClient = useQueryClient()
  const { data: me } = useMe()
  const canEdit = hasAreaLevel(me, "sales", "write")
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<Seller | null>(null)

  const { data: sellers, isLoading } = useQuery<Seller[]>({
    queryKey: ["sales-sellers"],
    queryFn: () => apiFetch<Seller[]>(`${SALES_API}/sellers/`),
  })

  const remove = useMutation({
    mutationFn: (seller: Seller) => apiFetch(`${SALES_API}/sellers/${seller.id}/`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sales-sellers"] })
      toast.success("Seller profile deleted.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to delete the seller profile.")),
  })

  const open = (seller: Seller | null) => {
    setEditing(seller)
    setDialogOpen(true)
  }

  return (
    <div className={embedded ? "w-full" : "mx-auto max-w-5xl px-4 py-6 lg:px-6"}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {!embedded && (
          <div>
            <h1 className="text-2xl font-semibold text-foreground">Seller profiles</h1>
            <p className="text-sm text-muted-foreground">
              Who issues the documents. A profile decides whether VAT is shown and where payments go.
            </p>
          </div>
        )}
        {canEdit && (
          <Button className="gap-2" size={embedded ? "sm" : "default"} variant={embedded ? "outline" : "default"} onClick={() => open(null)}>
            <Plus className="h-4 w-4" />
            New profile
          </Button>
        )}
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-2">
        {isLoading ? (
          <Skeleton className="h-36 w-full" />
        ) : sellers?.length ? (
          sellers.map((seller) => (
            <div key={seller.id} className="rounded-lg border border-border/70 bg-card p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="truncate font-semibold text-foreground">{seller.name}</div>
                    {seller.is_default && (
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium uppercase">Default</span>
                    )}
                    {!seller.is_active && (
                      <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-medium uppercase text-rose-700">
                        Inactive
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {[seller.street, [seller.zip_code, seller.city].filter(Boolean).join(" ")].filter(Boolean).join(", ")}
                  </p>
                </div>
                {canEdit && (
                  <div className="flex shrink-0 gap-1">
                    <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Edit ${seller.name}`} onClick={() => open(seller)}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8"
                      aria-label={`Delete ${seller.name}`}
                      onClick={async () => {
                        if (await confirmAction(`Delete seller profile ${seller.name}?`)) {
                          remove.mutate(seller)
                        }
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </div>
              <dl className="mt-3 grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1 text-sm">
                <dt className="text-muted-foreground">Company ID</dt>
                <dd>{seller.company_id || "–"}</dd>
                <dt className="text-muted-foreground">VAT</dt>
                <dd>{seller.is_vat_payer ? `VAT payer${seller.vat_id ? ` · ${seller.vat_id}` : ""}` : "Not a VAT payer"}</dd>
                <dt className="text-muted-foreground">Bank accounts</dt>
                <dd>
                  {seller.bank_accounts.length
                    ? seller.bank_accounts.map((account) => (
                        <div key={account.id} className="truncate">
                          {bankAccountLabel(account)}
                        </div>
                      ))
                    : "–"}
                </dd>
                <dt className="text-muted-foreground">Defaults</dt>
                <dd>
                  {seller.default_currency} · due in {seller.default_due_days} days
                  {seller.is_vat_payer ? ` · VAT ${Number(seller.default_vat_rate)} %` : ""}
                </dd>
              </dl>
            </div>
          ))
        ) : (
          <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground md:col-span-2">
            No seller profile yet. Create one to start issuing quotes and invoices.
          </div>
        )}
      </div>

      <SellerFormDialog open={dialogOpen} onOpenChange={setDialogOpen} seller={editing} />
    </div>
  )
}

function SellerFormDialog({
  open,
  onOpenChange,
  seller,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  seller: Seller | null
}) {
  const queryClient = useQueryClient()
  const [form, setForm] = useState<SellerForm>(emptyForm)

  useEffect(() => {
    if (!open) return
    if (!seller) {
      setForm(emptyForm)
      return
    }
    const { id: _id, ...rest } = seller
    setForm({
      ...rest,
      default_due_days: String(seller.default_due_days),
      default_vat_rate: String(Number(seller.default_vat_rate)),
    })
  }, [open, seller])

  const set = (field: keyof SellerForm) => (event: { target: { value: string } }) =>
    setForm((previous) => ({ ...previous, [field]: event.target.value }))
  const toggle = (field: "is_vat_payer" | "is_default" | "is_active") => (checked: boolean) =>
    setForm((previous) => ({ ...previous, [field]: checked }))

  const save = useMutation({
    mutationFn: () =>
      apiFetch<Seller>(seller ? `${SALES_API}/sellers/${seller.id}/` : `${SALES_API}/sellers/`, {
        method: seller ? "PATCH" : "POST",
        body: JSON.stringify({ ...form, default_due_days: Number(form.default_due_days) || 0 }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sales-sellers"] })
      toast.success("Seller profile saved.")
      onOpenChange(false)
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to save the seller profile.")),
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">{seller ? "Edit seller profile" : "New seller profile"}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            These details are printed on every quote and invoice issued by this profile.
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault()
            save.mutate()
          }}
        >
          <FormSection title="Company">
            <Field label="Name *" className="sm:col-span-2">
              <Input value={form.name} onChange={set("name")} required />
            </Field>
            <Field label="Company ID (IČO)">
              <Input value={form.company_id} onChange={set("company_id")} />
            </Field>
            <Field label="VAT ID (DIČ)">
              <Input value={form.vat_id} onChange={set("vat_id")} />
            </Field>
            <SwitchRow
              className="sm:col-span-2"
              label="VAT payer"
              hint="Documents show VAT rates and a VAT recap; the invoice becomes a tax document. Prices of items are then entered without VAT."
              checked={form.is_vat_payer}
              onCheckedChange={toggle("is_vat_payer")}
            />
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
            <Field label="Website">
              <Input value={form.website} onChange={set("website")} />
            </Field>
            <Field label="E-mail">
              <Input value={form.email} onChange={set("email")} />
            </Field>
            <Field label="Phone">
              <Input value={form.phone} onChange={set("phone")} />
            </Field>
            <Field
              label="Register note"
              hint="Printed under the seller, e.g. the commercial or trade register entry."
              className="sm:col-span-2"
            >
              <Input value={form.register_note} onChange={set("register_note")} />
            </Field>
          </FormSection>

          <fieldset className="space-y-3">
            <legend className="text-sm font-semibold text-foreground">Bank accounts</legend>
            <p className="text-xs text-muted-foreground">
              A document is paid to the account kept for its currency, otherwise to the default one. The amount is
              never converted: a EUR invoice paid to a CZK account still asks for euros, on the document and in the QR
              code.
            </p>
            <BankAccountsEditor
              accounts={form.bank_accounts}
              onChange={(bank_accounts) => setForm((previous) => ({ ...previous, bank_accounts }))}
            />
          </fieldset>

          <FormSection title="Payments">
            <Field label="Default currency">
              <CurrencySelect
                value={form.default_currency}
                onChange={(default_currency) => setForm((previous) => ({ ...previous, default_currency }))}
              />
            </Field>
            <Field label="Default due days">
              <Input type="number" min="0" value={form.default_due_days} onChange={set("default_due_days")} />
            </Field>
            {form.is_vat_payer && (
              <Field label="Default VAT rate (%)">
                <Input type="number" min="0" max="100" step="any" value={form.default_vat_rate} onChange={set("default_vat_rate")} />
              </Field>
            )}
          </FormSection>

          <FormSection title="Other">
            <Field label="Document footer" hint="Small text at the bottom of every page." className="sm:col-span-2">
              <textarea value={form.document_footer} onChange={set("document_footer")} rows={2} className={fieldClass} />
            </Field>
            <SwitchRow
              label="Default profile"
              hint="Preselected for new orders."
              checked={form.is_default}
              onCheckedChange={toggle("is_default")}
            />
            <SwitchRow
              label="Active"
              hint="Inactive profiles are not offered for new orders."
              checked={form.is_active}
              onCheckedChange={toggle("is_active")}
            />
          </FormSection>

          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!form.name.trim() || save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const emptyAccount: SellerBankAccount = {
  label: "",
  currency: "",
  account_number: "",
  bank_name: "",
  iban: "",
  swift: "",
  is_default: false,
}

/** The seller's accounts as an editable list; saved together with the profile. */
function BankAccountsEditor({
  accounts,
  onChange,
}: {
  accounts: SellerBankAccount[]
  onChange: (accounts: SellerBankAccount[]) => void
}) {
  const { currencies } = useCurrencies()
  const update = (index: number, changes: Partial<SellerBankAccount>) =>
    onChange(accounts.map((account, position) => (position === index ? { ...account, ...changes } : account)))
  const text = (index: number, field: keyof SellerBankAccount) => (event: { target: { value: string } }) =>
    update(index, { [field]: event.target.value })

  return (
    <div className="space-y-3">
      {accounts.map((account, index) => (
        <div key={account.id ?? `new-${index}`} className="space-y-2 rounded-md border border-border/70 p-3">
          <div className="grid gap-2 sm:grid-cols-[1fr_8rem_auto]">
            <Input
              aria-label="Account label"
              placeholder="Label, e.g. Fio EUR"
              value={account.label}
              onChange={text(index, "label")}
            />
            <select
              aria-label="Account currency"
              value={account.currency}
              onChange={text(index, "currency")}
              className={`${fieldClass} h-9`}
            >
              <option value="">Any currency</option>
              {currencies.map((currency) => (
                <option key={currency.code} value={currency.code}>
                  For {currency.code}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-1">
              <label className="flex cursor-pointer items-center gap-1.5 px-1 text-xs text-muted-foreground">
                <input
                  type="radio"
                  name="default-bank-account"
                  checked={account.is_default || accounts.length === 1}
                  onChange={() => onChange(accounts.map((item, position) => ({ ...item, is_default: position === index })))}
                />
                Default
              </label>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-8 w-8"
                aria-label="Remove account"
                onClick={() => onChange(accounts.filter((_item, position) => position !== index))}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              aria-label="Account number"
              placeholder="Account number, e.g. 19-2000145399/0800"
              value={account.account_number}
              onChange={text(index, "account_number")}
            />
            <Input aria-label="Bank" placeholder="Bank" value={account.bank_name} onChange={text(index, "bank_name")} />
            <Input
              aria-label="IBAN"
              placeholder="IBAN (derived from a Czech account number when empty)"
              value={account.iban}
              onChange={text(index, "iban")}
            />
            <Input aria-label="SWIFT / BIC" placeholder="SWIFT / BIC" value={account.swift} onChange={text(index, "swift")} />
          </div>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => onChange([...accounts, { ...emptyAccount, is_default: accounts.length === 0 }])}
      >
        <Plus />
        Add account
      </Button>
    </div>
  )
}

function FormSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-semibold text-foreground">{title}</legend>
      <div className="grid gap-3 sm:grid-cols-2">{children}</div>
    </fieldset>
  )
}

function SwitchRow({
  label,
  hint,
  checked,
  onCheckedChange,
  className,
}: {
  label: string
  hint: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  className?: string
}) {
  return (
    <div className={`flex items-start justify-between gap-4 rounded-md border border-border/70 px-3 py-2 ${className ?? ""}`}>
      <div>
        <div className="text-sm font-medium text-foreground">{label}</div>
        <div className="text-xs text-muted-foreground">{hint}</div>
      </div>
      <Switch checked={checked} onCheckedChange={onCheckedChange} aria-label={label} />
    </div>
  )
}
