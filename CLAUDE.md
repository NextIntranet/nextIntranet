# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Architecture overview

NextIntranet is a warehouse / intranet management system with three main runtime components:

| Component | Tech | Location |
|-----------|------|----------|
| Backend | Django 5 + DRF + django-q + Daphne (ASGI) | `nextintranet_backend/` |
| Frontend | React + Vite + pnpm workspace + shadcn/ui | `nextintranet_frontend/` |
| NextIntranet Station (HW bridge, pip package `nextintranet-station`) | aiohttp (printers via CUPS, barcode scanners) | `nextintranet_station/` |

Everything runs behind **nginx on port 9000**. The dev URL is `http://localhost:9000`.

**Routing (nginx)**:
- `/api/*` → Django `web` container (port 8000, gunicorn)
- `/ws/*` → Django `web_asgi` container (port 8001, Daphne/Channels)
- `/mcp` → Django `web` (SSE, buffering disabled)
- `/s3/*` → RustFS (S3-compatible object store)
- `/*` → Vite dev server (frontend container)

**Django apps**:
- `nextintranet_backend` — core: User model, auth, middleware, WebSocket consumers
- `nextintranet_warehouse` — components, packets, stock operations, locations, suppliers, inventory (stocktaking), reservations, purchases, labels, KiCad HTTP library, MCP server; item lists (`ItemList`, `models/lists.py`, `services/lists.py`, plan in `docs/item-lists-plan.md`): user lists of components whose items are `PurchaseRequest` rows, a list name is a `/` path shown as a virtual tree, private or shared, per-list states, stored checkbox, `metadata.history` log per item, one default list per user, only `counts_as_demand` lists count as requested; a request saved without a list goes to the shared system list Requests (API alias `list/requests/`, UI `/store/list/requests`; the old `/store/purchase-requests` page redirects there, request folders were migrated into lists and dropped); UI `/store/list` (`ItemListsPage`, `components/item-lists/`), `AddToListButton` (default list / any list), `StockLocationsPopover` (badge with the quantity in the user's home location, popover shows the location tree with the stocked bags as rows under each position, with S-number), bulk list → purchase / transfer requests, scan modes through the scanner framework; over MCP a token sees shared lists plus its owner's private lists (`list_item_lists`, `list_id` on the purchase request tools)
- `nextintranet_invoicing` — sales orders ("zakázky"): sellers, customer address book, number series, price list, order items and expenses, issued quotes / proforma invoices / invoices (PDF via fpdf2), MCP tools; orders are a notes/attachments target (`invoicing.order`); permission area `sales`, UI under `/sales/*`; the module switch, seller profiles and number series are in Settings → Sales (`SalesSettings.enabled` closes the API, MCP tools and menu); currencies and rates come from the shared `nextintranet_warehouse.Currency` list (Settings → Currencies), price list items hold a price per currency (`CatalogItem.prices`) and optional extras (`CatalogItemOption`); the price list is a template: an order line is a copy that keeps `catalog_item` and `list_price` only to show deviations in the UI (never printed), and ticked options become sub-items of the line (`OrderItemExtra`), whose prices add up to one unit price on the document, listed as bullets with their prices in brackets; a seller has several bank accounts (`SellerBankAccount`) and a document is never converted to the account's currency; an order has a responsible user (`Order.responsible`, only a `sales` admin may assign someone else) and a payment method from the presets in Settings → Sales (`PaymentMethod`, copied into the document snapshot); money received is a list of `DocumentPayment` rows of the order (`DocumentPayment.order`), each optionally paying one proforma or invoice (`document`, changeable later, empty for money not paired yet); a negative amount is a refund and more than is asked is an overpayment (`payment_summary` reports `overpaid_amount`); a document can be paid in parts and its paid state follows its payments; payments carry free-form `metadata` (e.g. a bank transaction id); an order is delivered in one or more `Delivery` rows (delivery notes, `deliveries.py`, plan in `docs/deliveries-plan.md`): a draft has no number and does not count, dispatching numbers it from `NumberSeries.delivery_format` and freezes its snapshot, `DeliveryItem` says how many units of which line, `DeliveryParcel` holds tracking numbers (link from the `Carrier` template, editable after dispatch); service lines (`OrderItem.is_service`, from `CatalogItem.is_service`) are never delivered; a delivered line cannot be removed or lowered below what was delivered
- `nextintranet_accounting` — accounting and tax records (plan in `docs/accounting-plan.md`): module switch `AccountingSettings.enabled` (off by default, Settings → Accounting), permission area `accounting`, UI under `/accounting`; a `Book` per seller (mode `tax_records` now, `double_entry` later) with income/expense `Category` rows (Czech defaults seeded by `services.create_book`); an `Entry` is one income or expense (cash basis, numbered on posting per direction and year from the book's formats, drafts not counted, amount converted to the book currency); `EntryLink` points at intranet objects through a link registry (`links.py`: `register_link_target(key, …)`, defaults for orders, documents, payments, deliveries, customers, purchases, suppliers, components, assembly builds) or at an outside URL; receipts attach through the notes registry (`accounting.entry`); `services.report` gives totals, tax base, categories, months and flat-rate comparison; recorded sales payments and order expenses propose entries through signals (`proposals.py`, `signals.py`; per book `sales_payments` / `order_expenses`: off / propose / post; a draft follows its source, a posted entry is only flagged in `metadata`), `propose_missing` catches up past ones; purchases are paid by adding an expense entry from the purchase page; entries carry comments and files through the notes registry; `LinkedEntriesCard` shows the entries of an order, purchase or supplier; MCP tools in `mcp_tools.py`
- `nextintranet_production` — production, two separate product lists by `Production.kind`: PCB assembly (`pcb`, BOM series: netlist, scanning, iBOM; UI `/production/pcb-assembly`) and assembly guides (`assembly`, folder optional; UI `/production/assembly-guide`, can be turned off in Settings → Production via `ProductionSettings`). A board is booked into the warehouse and used in a guide as a part. General assembly from Markdown guides (`AssemblyGuide` → tracked `AssemblyRun`, steps take parts from stock; `## ` = step, `{{part:<id> qty=n}}` = warehouse item, `![…](file:name)` = photo or 3D model); both end in `ProductionOutput`, a packet of the product item booked into the warehouse (`services/assembly.py`, plan in `docs/assembly-guides-plan.md`)
- `nextintranet_plugins` — plugin registry and printer driver abstraction

**Frontend packages** (`nextintranet_frontend/packages/`):
- `app` — React SPA (all pages, components, hooks)
- `core` — shared: API client (`core/src/api/client.ts`), auth storage, WebSocket/realtime client, station (HW) bridge

**Background tasks**: Django-Q (`worker` service, `python manage.py qcluster`). Requires a separate restart when task code changes — it does not hot-reload.

**Realtime**: Django Channels over Redis, consumed by `web_asgi`. Frontend connects via WebSocket at `/ws/`.

## Development commands

All backend and frontend commands must run inside Docker:

```bash
# Start full stack
docker compose up --build

# Run Django management commands
docker compose run --rm --entrypoint "" web python manage.py <command>

# Common management commands
docker compose run --rm --entrypoint "" web python manage.py makemigrations
docker compose run --rm --entrypoint "" web python manage.py migrate
docker compose run --rm --entrypoint "" web python manage.py test

# Frontend type check
docker compose run --rm frontend pnpm --filter @nextintranet/app typecheck
# or from host if pnpm is installed:
cd nextintranet_frontend && pnpm --filter @nextintranet/app typecheck

# Frontend build
docker compose run --rm frontend pnpm --filter @nextintranet/app build
```

**After changing background task code**, restart the worker:
```bash
docker compose restart worker
```

## Adding frontend dependencies

Always run from the `nextintranet_frontend/` workspace root:

```bash
pnpm add <pkg> -C packages/app    # app-specific
pnpm add <pkg> -C packages/core   # shared core
pnpm install --no-frozen-lockfile  # regenerate lockfile
```

Commit `package.json` and `pnpm-lock.yaml` together, otherwise Docker build fails with `ERR_PNPM_OUTDATED_LOCKFILE`.

## Code conventions

**UI language**: All labels, buttons, descriptions, tooltips must be in **English**.

**Frontend**:
- Use shadcn/ui, Radix, and TanStack Query before writing custom CSS or state.
- Shared UI components live in `packages/ui`; shared logic/hooks in `packages/core`.
- Notifications via `sonner` (success and error).
- **PDFs open in the in-app viewer, not in a new tab.** Wherever the user asks to see a PDF (a generated document, a report, an uploaded file), call `usePdfViewer().viewPdf({ title, path | url })` from `packages/app/src/components/pdf/PdfViewer.tsx`. The modal shows the PDF inline and offers Print, Download and New tab itself, so a feature needs no separate buttons for those. `path` is an authenticated API endpoint, `url` a stored file; `isPdfFile()` tells whether an attachment qualifies.
- Text fields that hold a code (serial number, order code, tracking number) use `ScanInput` (`packages/app/src/components/ScanInput.tsx`) instead of `Input`: while focused it takes hardware scanner input, so no page reacts to that scan.
- Hardware scans have one consumer, `HardwareScannerListener`, which routes them by `lib/scannerRouting.ts` (focused field → page → global lookup, by the mode set in the header widget `HardwareStatus`). A page that uses the scanner calls `usePageScanner(label, handler, { enabled })`; never subscribe to `scanner.data` directly.
- Station settings (scanners, default printer, print options) belong to the TOML file on the station (`nextintranet_station/src/nextintranet_station/config.py`), which reports them in `/v1/status`; the web only reads them, `useStationConfig(agentId)`.
- Use `LocationParentSelect` (`packages/app/src/components/LocationParentSelect.tsx`) for hierarchical location picking.
- URL paths use singular nouns (`/store/category`, not `/store/categories`).

**Backend**:
- Follow the existing app module layout. New warehouse features go in `nextintranet_warehouse`.
- API endpoints are class-based views (DRF) or DRF routers; see `nextintranet_warehouse/urls_api.py` for patterns.
- Auth: JWT via `rest_framework_simplejwt`. The `/api/v1/me/` endpoint returns `access_permissions`; keep this field in `UserSerializer`.
- S3 object keys: `uploads/<module>/<yyyy>/<mm>/<uuid>.<ext>`. Bucket names: lowercase, hyphenated, with environment suffix.

**Commit style**: Short, sentence-style phrases, no prefixes. Example: `layout improvement, isMobile signal for responsibility`.

## Documentation

- Source: `documentation/content/**/*.md` (frontmatter: `title`, `description`, optional `draft: true`).
- After adding or renaming pages: update `documentation/mkdocs.yml` nav **and** run `pnpm docs:manifest` from `nextintranet_frontend/`.
- Screenshots: WebP in `documentation/content/img/`, linked relative to the page; made-up data only.
- Internal design docs/plans: `docs/` (not published).
- Use `DocLink` for deep links to docs pages; `DocHelpButton` for contextual help sheets.

## MCP server

- Exposed at `/mcp`, implemented in `nextintranet_warehouse/mcp_tools.py` (warehouse/inventory), `nextintranet_production/mcp_tools.py` (production BOMs) and `nextintranet_invoicing/mcp_tools.py` (sales orders). Each app registers its toolsets via `apps.py` `ready()` → `mcp.py`.
- Auth: `X-Service-Token` header (alias: `X-Application-Key`), scopes `mcp:read` / `mcp:write`.
- After deploying MCP changes, restart **all** `web` replicas together — mixed versions cause intermittent `Unknown tool` errors.

## Plugin system

- Plugins are isolated under dedicated modules; no cross-imports between core app and plugin internals.
- Registered by `definition_key`; expose only stable API contracts.
- Extension points: `page.status`, `packets.actions`, `locations.actions`, `component.actions`, `printqueue.actions`, `documents.actions`.
- Printing plugins must declare supported document/label types and enforce restrictions in both UI and backend.
- Plugin actions with runtime config: drive the config form from a schema to keep the UI generic.

## KiCad HTTP Library

Provides KiCad symbol library integration from the warehouse. Config file served at `/api/kicad/nextIntranet.kicad_httplib`. The `root_url` is derived from `SITE_URL` in settings/`.env`.

## iBOM bridge (production)

InteractiveHtmlBom files are stored without any bridge; a vanilla-JS bridge is injected before
`</body>` when the page is opened (`GET /api/v1/production/templates/<id>/ibom-view/?token=…`,
`ibom_bridge.py`), so every board always runs the deployed bridge. The script's single source of truth is
`nextintranet_production/ibom_bridge_js/ni_bridge.js`; `assets/kibot/ibom_user.js` is a
**symlink** to it (for KiBot-side generation) — edit the source, never the symlink.

- The bridge opens a WebSocket to the station channel (`ibom.*` events) and externally regroups
  BOM rows from `GET /api/v1/production/templates/<id>/ibom-state/?stock=1` plus `ibom.grouping`
  pushes. Upstream iBOM files are never patched.
- Contract, behaviour and console debugging: `docs/ibom-external-grouping.md`.
- Offline test page: `ibom_bridge_js/harness.html` — open directly in a browser, needs
  `?template_id=harness`; the failing REST call there is intentional (degradation case).
- `ibom-view` authenticates the JWT from `?token=` (`QueryParamJWTAuthentication`, enabled on
  that action only; `LoginRequiredMiddleware` exempts the path). Bridges baked into older stored
  files are stripped and replaced when served — nothing to rewrite after a deploy.
