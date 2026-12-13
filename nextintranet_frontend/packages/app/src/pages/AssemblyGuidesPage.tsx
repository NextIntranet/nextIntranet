import { useMemo, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate, useSearchParams } from "react-router-dom"
import { apiFetch } from "@nextintranet/core"
import { toast } from "sonner"
import { Package, Plus, Trash2 } from "lucide-react"

import { AssemblyGuidesCard } from "@/components/assembly/AssemblyGuidesCard"
import { apiErrorMessage } from "@/components/assembly/types"
import { ProductFormCard, type ProductFormValue } from "@/components/production/ProductFormCard"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { ASSEMBLY_GUIDE_ROOT, guideListPath } from "@/lib/productionPaths"
import { cn } from "@/lib/utils"

type ProductItem = { id: string; name: string; description?: string | null }
type Paginated<T> = { results: T[] }

/** Production → Assembly guides: products built by hand from Markdown guides, kept apart from
 *  PCB assembly. A board is booked into the warehouse there and used here as a part. */
export function AssemblyGuidesPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [searchParams] = useSearchParams()
  const productId = searchParams.get("product") || ""
  const [search, setSearch] = useState("")
  const [newName, setNewName] = useState("")

  const { data: productsRaw, isLoading } = useQuery<ProductItem[] | Paginated<ProductItem>>({
    queryKey: ["production-products", "assembly"],
    queryFn: () => apiFetch("/api/v1/production/productions/?page_size=1000&kind=assembly"),
  })
  const products = useMemo(() => {
    const list = Array.isArray(productsRaw) ? productsRaw : productsRaw?.results ?? []
    return [...list].sort((a, b) => a.name.localeCompare(b.name))
  }, [productsRaw])
  const visible = products.filter((product) => product.name.toLowerCase().includes(search.trim().toLowerCase()))

  const { data: product } = useQuery<ProductFormValue>({
    queryKey: ["production-product", productId],
    queryFn: () => apiFetch(`/api/v1/production/productions/${productId}/`),
    enabled: !!productId,
  })

  const createProduct = useMutation({
    mutationFn: () =>
      apiFetch<ProductItem>("/api/v1/production/productions/", {
        method: "POST",
        body: JSON.stringify({ kind: "assembly", name: newName.trim() }),
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ["production-products"] })
      setNewName("")
      toast.success("Product created.")
      navigate(guideListPath(created.id))
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to create the product.")),
  })

  const deleteProduct = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/production/productions/${id}/`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["production-products"] })
      toast.success("Product deleted.")
      navigate(ASSEMBLY_GUIDE_ROOT)
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Failed to delete the product.")),
  })

  return (
    <div className="w-full space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Assembly guides</h1>
        <p className="text-sm text-muted-foreground">
          Products assembled by hand from step-by-step guides. Boards from PCB assembly are used here as warehouse
          parts.
        </p>
      </div>

      <div className="grid gap-4 xl:grid-cols-[300px_minmax(0,1fr)]">
        <Card className="h-fit">
          <CardHeader className="pb-3">
            <CardTitle className="text-lg">Products</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                if (newName.trim()) createProduct.mutate()
              }}
            >
              <Input placeholder="New product name" value={newName} onChange={(event) => setNewName(event.target.value)} />
              <Button type="submit" size="icon" disabled={!newName.trim() || createProduct.isPending} title="Create product">
                <Plus className="h-4 w-4" />
              </Button>
            </form>
            {products.length > 8 ? (
              <Input placeholder="Search" value={search} onChange={(event) => setSearch(event.target.value)} />
            ) : null}
            {isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : products.length === 0 ? (
              <p className="text-sm text-muted-foreground">No product yet. Create one to write its first guide.</p>
            ) : (
              <nav className="-mx-2 flex flex-col">
                <button
                  type="button"
                  onClick={() => navigate(ASSEMBLY_GUIDE_ROOT)}
                  className={cn(
                    "rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted",
                    !productId && "bg-muted font-medium",
                  )}
                >
                  All products
                </button>
                {visible.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigate(guideListPath(item.id))}
                    className={cn(
                      "flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted",
                      productId === item.id && "bg-muted font-medium",
                    )}
                  >
                    <Package className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{item.name}</span>
                  </button>
                ))}
              </nav>
            )}
          </CardContent>
        </Card>

        <div className="min-w-0 space-y-4">
          {productId && product ? (
            <ProductFormCard
              product={product}
              actions={
                <Button
                  size="sm"
                  variant="outline"
                  className="text-destructive"
                  disabled={deleteProduct.isPending}
                  onClick={() => {
                    if (window.confirm(`Delete product "${product.name}"?`)) deleteProduct.mutate(product.id)
                  }}
                >
                  <Trash2 className="mr-1 h-4 w-4" />
                  Delete
                </Button>
              }
            />
          ) : null}
          <AssemblyGuidesCard productId={productId || null} products={products} />
        </div>
      </div>
    </div>
  )
}
