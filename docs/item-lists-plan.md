# Item lists plan (rework of Component Requests)

Component Requests (`PurchaseRequest` + `PurchaseRequestFolder`) become a general framework of
**item lists**: a shopping list for a project ("SpaceDOS/Purchase"), a working parts list, a
personal scratch list, and the shared request inbox the production module already writes to.

## Decisions

| Topic | Decision |
|---|---|
| One model or two | One. A request is an item in a list; the old request inbox is the shared system list **Requests** (`system_key = "requests"`). |
| Item table | `PurchaseRequest` stays the item table (production, MCP, purchases and the component counters already use it). It is renamed to `ListItem` in a later phase, once the UI no longer says "request". |
| States | Defined per list (`ItemList.states`, ordered `[{key, label, color, done}]`), or none. An item's `state` must be one of its list's keys. Moving an item to another list gives it the target's `default_state`. |
| Checkbox | Stored (`checked`). On a list without states it is the "done / have it" flag; selection for bulk actions is UI-only and never stored. |
| Tree of lists | Virtual: the list name is a path (`SpaceDOS/Purchase/Rev B`), the UI builds a tree from the `/` segments, as S3 prefixes. No folder objects. Everyone a list is shared with sees the same path. Renaming a "folder" renames all lists under that prefix (`rename-prefix` action). |
| Sharing | `visibility`: `private` (owner only) or `shared` (everyone with warehouse access). Per-user sharing later. |
| Default list | Each user has one default list (`UserDefaultList`), created on first use as a private "My list". It may be any list the user can see. |
| Demand | Only lists with `counts_as_demand` add to a component's "requested for purchase" quantity, the dashboard and the default request view. Requests and migrated folders have it on; new lists off. |
| Purchase link | Stays a real FK (`PurchaseRequest.purchase`): it is queried from both sides. The item shows the purchase's status, so a completed purchase makes the item "purchased" without copying anything. |
| Metadata / history | `PurchaseRequest.metadata` (JSON): free machine data and `history` — a log of `{at, by, event, …}` (created, moved, state, checked, purchase, duplicated). Shown, never queried. The existing `source` JSON stays. |
| Production BOM | Not merged now. A BOM keeps its own model; items can point at BOM lines through `source`, a generic link table can come later. |
| Archive | `archived_at`; archived lists are hidden by default and read-only for items. |

## Data model

### `ItemList` (`nextintranet_warehouse/models/lists.py`)
- `id` uuid, `name` (path), `description`, `owner` → user, `visibility` (`private` / `shared`)
- `states` JSON, `default_state` (blank = none)
- `counts_as_demand` bool, `system_key` (unique when set; `requests` = the inbox, cannot be deleted)
- `archived_at`, `created_at`, `updated_at`, `metadata` JSON

### `UserDefaultList`
- `user` (one-to-one), `item_list`

### `PurchaseRequest` (item) — new fields
- `item_list` → `ItemList` (CASCADE). A row saved without a list goes to the Requests list, so
  every existing creator (production, MCP, old API) keeps working unchanged.
- `state`, `checked`, `position`, `metadata`, `updated_at`

### Migration
- Create the shared **Requests** list (states: requested / approved / rejected, `counts_as_demand`).
- Each `PurchaseRequestFolder` becomes a shared list named by its `full_path`, with the same states;
  its requests move there. Requests without a folder go to Requests.
- Every migrated request gets a `migrated` history entry (with the folder path).
- `0075_reconcile_purchase_requests` places requests filed into a folder or without a list after 0074 (an
  older app version still running), then `0076` drops `PurchaseRequestFolder` and `PurchaseRequest.folder`
  (two migrations: Postgres refuses data and schema changes on one table in one transaction).

## API (`/api/v1/store/…`)
- `list/` — lists the user can see (`?archived=1`, `?search=`, `?demand=1`); create
- `list/<id>/` — detail, PATCH (owner or warehouse admin; the system list only by admins), DELETE (not system)
- `list/<id>/duplicate/` POST `{name?, visibility?}` — copy with items, states reset, no purchase links
- `list/<id>/set-default/` POST — make it my default list
- `list/default/` GET — my default list (creates "My list")
- `list/default/add/` and `list/<id>/add/` POST `{component_id | item_name, quantity, description}` —
  the "add to list" button; adds to an open item of the same component if one exists
- `list/move-items/` POST `{item_ids, target_list}` — move between lists (state reset, history logged)
- `list/rename-prefix/` POST `{old, new}` — rename a virtual folder (own and admin-editable lists)
- `purchase-requests/` and `purchase-request/<id>/` — the items; gain `list_id`, `list_name`, `state`,
  `checked`, `position`, `metadata` (history read-only), `purchase_status`. `?list=<id>` filters by list;
  without it the old behaviour holds (demand lists only). Only items in visible lists are returned.
- `list/to-purchase/` POST `{item_ids, supplier_id | purchase_id}` — selected items into a new draft purchase
  or an open draft: one purchase line per component (quantities added, supplier symbol and target position
  taken over), free-text items as non-stock lines; items already in a purchase are skipped
- `list/to-transfer/` POST `{item_ids, source_warehouse, target_location}` — one open `TransferRequest` per
  component (`source = {"type": "item_list", "list_id", "item_ids"}`)
- Both need write access to `warehouse-operations`, like purchases and transfers themselves.
- `purchase_request_ids` on purchase create/update still works; every assignment is logged in the item's history.

## Use case: moving parts between warehouses
A list (e.g. "Move Prague → Brno", preset states prepared / picked / stocked) is the pick list and then the
put-away list. **Transfer** on the selected items creates the transfer requests. Scanning uses the app's scanner
framework (`setScannerCapture`, `/api/v1/core/identifier/`), no own input field: on the list page the scan mode is
*off*, *adds* (a scanned component or packet adds 1 pc, merged into an open item) or *checks* (ticks the first
unticked item of the scanned component).

## UI (phase 2)
- `/store/list` replaces `/store/purchase-request`: left the virtual tree of lists (paths), right the list
  as a table — checkbox, component (with `ComponentInfoPopover`), packet popover where relevant, a new
  **stock-locations popover** (warehouse tree with counts per position), quantity, note, state, purchase badge.
- Actions: new list, rename / move (path), share toggle, archive, duplicate, set default, move selected to
  another list, **Create purchase** from selected (opens the purchase form with the items preselected).
- Component page and component rows: an **Add to list** split button like `PrintActions` — the main part adds
  to my default list, the arrow picks any list.
- Item drawer: metadata and history timeline.

## Phases
1. Backend: models, migration, list API, item fields, history, demand flag, tests. *(done)*
2. Frontend: lists page `/store/list` (`pages/ItemListsPage.tsx`, `components/item-lists/`), `AddToListButton` on the
   component page, `StockLocationsPopover`, list → purchase / transfer, scanner modes. *(done)* The old Requests
   page is gone: `/store/purchase-requests` redirects to the Requests list (`/store/list/requests`, alias also in the
   API), `/store/purchase-requests/<id>` to its item (`?item=` opens the detail); folders are dropped. Still to do:
   add-to-list in component rows (catalog, BOM), drag-and-drop between lists.
   MCP: a token sees shared lists plus the private lists of its owner (`ServiceToken.created_by`);
   `list_item_lists`, `list_id` on `list_purchase_requests` / `create_purchase_request`. *(done)*
3. Rename `PurchaseRequest` → `ListItem`, more MCP tools for lists (create, move, states), per-user sharing, generic links (BOM lines, productions).
