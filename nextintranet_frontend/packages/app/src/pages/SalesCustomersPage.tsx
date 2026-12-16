import { useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch } from "@nextintranet/core"
import { Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { CustomerFormDialog } from "@/components/sales/CustomerFormDialog"
import { SALES_API, apiErrorMessage, type Customer } from "@/components/sales/shared"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { hasAreaLevel, useMe } from "@/hooks/useMe"
import { confirmAction } from "@/components/ConfirmDialog"

export function SalesCustomersPage() {
  const queryClient = useQueryClient()
  const { data: me } = useMe()
  const canEdit = hasAreaLevel(me, "sales", "write")
  const [search, setSearch] = useState("")
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<Customer | null>(null)

  const { data: customers, isLoading } = useQuery<Customer[]>({
    queryKey: ["sales-customers"],
    queryFn: () => apiFetch<Customer[]>(`${SALES_API}/customers/`),
  })

  const remove = useMutation({
    mutationFn: (customer: Customer) => apiFetch(`${SALES_API}/customers/${customer.id}/`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sales-customers"] })
      toast.success("Customer deleted.")
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to delete the customer.")),
  })

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (!needle) return customers ?? []
    return (customers ?? []).filter((customer) =>
      [customer.name, customer.company_id, customer.vat_id, customer.city, customer.contact_person, customer.email]
        .join(" ")
        .toLowerCase()
        .includes(needle),
    )
  }, [customers, search])

  const open = (customer: Customer | null) => {
    setEditing(customer)
    setDialogOpen(true)
  }

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 lg:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">Customers</h1>
          <p className="text-sm text-muted-foreground">Address book of the recipients of orders and documents.</p>
        </div>
        {canEdit && (
          <Button className="gap-2" onClick={() => open(null)}>
            <Plus className="h-4 w-4" />
            New customer
          </Button>
        )}
      </div>

      <Input
        className="mt-4 max-w-sm"
        placeholder="Search by name, company ID, city…"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />

      <div className="mt-3 overflow-x-auto rounded-lg border border-border/70">
        <Table>
          <TableHeader className="bg-muted/40">
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Company ID</TableHead>
              <TableHead>VAT ID</TableHead>
              <TableHead>City</TableHead>
              <TableHead>Contact</TableHead>
              <TableHead className="text-right">Orders</TableHead>
              <TableHead className="w-12" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow>
                <TableCell colSpan={7} className="py-6">
                  <Skeleton className="h-5 w-1/2" />
                </TableCell>
              </TableRow>
            ) : visible.length ? (
              visible.map((customer) => (
                <TableRow
                  key={customer.id}
                  className={canEdit ? "cursor-pointer" : undefined}
                  onClick={() => canEdit && open(customer)}
                >
                  <TableCell className="font-medium">{customer.name}</TableCell>
                  <TableCell className="text-muted-foreground">{customer.company_id}</TableCell>
                  <TableCell className="text-muted-foreground">{customer.vat_id}</TableCell>
                  <TableCell className="text-muted-foreground">{customer.city}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {[customer.contact_person, customer.email].filter(Boolean).join(" · ")}
                  </TableCell>
                  <TableCell className="text-right">
                    {customer.orders_count ? (
                      <Link
                        to={`/sales/order?customer=${customer.id}`}
                        className="text-primary hover:underline"
                        onClick={(event) => event.stopPropagation()}
                      >
                        {customer.orders_count}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">0</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {canEdit && !customer.orders_count && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8"
                        aria-label={`Delete ${customer.name}`}
                        onClick={async (event) => {
                          event.stopPropagation()
                          if (await confirmAction(`Delete customer ${customer.name}?`)) {
                            remove.mutate(customer)
                          }
                        }}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                  {customers?.length ? "No customer matches the search." : "No customers yet."}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <CustomerFormDialog open={dialogOpen} onOpenChange={setDialogOpen} customer={editing} />
    </div>
  )
}
