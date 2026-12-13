from django.db import transaction
from django.utils import timezone
from mcp_server import MCPToolset
from rest_framework.exceptions import PermissionDenied

from nextintranet_warehouse.models.component import Component
from nextintranet_warehouse.mcp_tools import _mcp_service_token, _require_read, _require_write
from nextintranet_production.models import Production, Template, TemplateComponent
from nextintranet_production.models.production import CLOSED_TEMPLATE_STATUSES
from nextintranet_production.mcp_serializers import (
    MCPProductionListSerializer,
    MCPProductionSerializer,
    MCPBomListSerializer,
    MCPBomDetailSerializer,
    MCPBomLineSerializer,
)
from nextintranet_warehouse.services.availability import (
    default_warehouse_for_user,
    warehouses as availability_warehouses,
)
from nextintranet_production.services.requests import request_line, request_missing, transfer_line
from nextintranet_production.services.reservations import reserve_bom, unreserve_bom
from nextintranet_production.services.bom import (
    bom_availability_rows,
    assign_component_to_refs,
    unlink_component,
    line_needed_total,
    line_deducted_total,
    safe_float,
)

MCP_LIST_DEFAULT_LIMIT = 200
MCP_LIST_MAX_LIMIT = 500


def _clamp_list_limit(limit: int, default: int = MCP_LIST_DEFAULT_LIMIT, maximum: int = MCP_LIST_MAX_LIMIT) -> int:
    if limit <= 0:
        return default
    return min(max(limit, 1), maximum)


def _mcp_actor_user(request):
    """Resolve the Django user behind the service token, if any (e.g. for locked_by/author FKs)."""
    token = _mcp_service_token(request)
    if token and token.created_by and token.created_by.is_active:
        return token.created_by
    return None


def _ensure_bom_editable(template: Template):
    if template.status in CLOSED_TEMPLATE_STATUSES:
        raise ValueError("BOM is locked or finished and cannot be edited.")


class ProductionReadToolset(MCPToolset):
    """Read-only tools for production BOM data access."""

    def list_productions(self, query: str = "", folder_id: str = "", limit: int = 50, kind: str = "") -> list[dict]:
        """List production projects (products/types of manufacturing).

        Args:
            query: Optional text search across name.
            folder_id: Optional UUID to filter by production folder.
            kind: Optional "pcb" (PCB assembly with BOM series) or "assembly" (built from assembly guides).
            limit: Maximum number of results (default 50, max 200).
        """
        _require_read(self.request)

        qs = Production.objects.select_related("folder", "component_reference").all()
        if query:
            qs = qs.filter(name__icontains=query)
        if folder_id:
            qs = qs.filter(folder_id=folder_id)
        if kind:
            qs = qs.filter(kind=kind)

        row_limit = _clamp_list_limit(limit, default=50, maximum=200)
        return MCPProductionListSerializer(qs.order_by("name")[:row_limit], many=True).data

    def get_production(self, production_id: str) -> dict:
        """Get a single production project by ID.

        Args:
            production_id: UUID of the production.
        """
        _require_read(self.request)
        production = Production.objects.select_related("folder", "component_reference").get(id=production_id)
        return MCPProductionSerializer(production).data

    def list_boms(
        self,
        production_id: str = "",
        series_kind: str = "",
        status: str = "",
        limit: int = MCP_LIST_DEFAULT_LIMIT,
    ) -> list[dict]:
        """List production BOMs (Template records). A BOM is the versioned parts list for a production.

        Args:
            production_id: Optional UUID to filter by production project.
            series_kind: Optional filter — 'template' (imported netlist reference) or 'working'
                (editable, used for actual production runs).
            status: Optional filter — draft, in_progress, or locked.
            limit: Maximum number of results (default 200, max 500).
        """
        _require_read(self.request)

        qs = Template.objects.select_related("production").all()
        if production_id:
            qs = qs.filter(production_id=production_id)
        if series_kind:
            qs = qs.filter(series_kind=series_kind)
        if status:
            qs = qs.filter(status=status)

        row_limit = _clamp_list_limit(limit)
        return MCPBomListSerializer(qs.order_by("-created_at")[:row_limit], many=True).data

    def get_bom(self, bom_id: str) -> dict:
        """Get full detail of a production BOM, including its component lines.

        Args:
            bom_id: UUID of the BOM (Template).
        """
        _require_read(self.request)

        template = Template.objects.select_related("production", "locked_by").prefetch_related(
            "components__component",
        ).get(id=bom_id)
        return MCPBomDetailSerializer(template).data

    def get_bom_availability(self, bom_id: str) -> dict:
        """Get stock availability per BOM line in the BOM's warehouse.

        Per line: needed_total, placed_total, remaining (still to place), in_stock (what this
        line can use in the BOM's warehouse), `here` (on_hand / reserved_by_others / free),
        `elsewhere` (other warehouses with free stock, informational only) and status
        ok / elsewhere / missing / unlinked. Reservations held by anything else — other BOMs,
        other lines, manual reservations — count against the line; its own hold does not.

        Args:
            bom_id: UUID of the BOM (Template).
        """
        _require_read(self.request)

        template = Template.objects.get(id=bom_id)
        warehouse_id = template.stock_warehouse_id or default_warehouse_for_user(_mcp_actor_user(self.request))
        rows = bom_availability_rows(template, warehouse_id=warehouse_id)
        return {
            "bom_id": str(template.id),
            "qty_planned": template.qty_planned,
            "warehouse_id": str(warehouse_id) if warehouse_id else None,
            "warehouses": list(availability_warehouses().values()),
            "reserved": template.holds_stock,
            "rows": rows,
        }


class ProductionWriteToolset(MCPToolset):
    """Write tools for controlling a production BOM."""

    def reserve_bom(self, bom_id: str, warehouse_id: str = "") -> dict:
        """Reserve a BOM: it then holds its remaining parts (needed − placed per line) in its
        warehouse until it is finished or unreserved. Nothing is copied — the hold follows the BOM.

        Args:
            bom_id: UUID of the BOM (Template).
            warehouse_id: Warehouse to draw parts from (location UUID with is_warehouse). Optional
                when the BOM already has one or there is a single warehouse.
        """
        _require_write(self.request)

        template = Template.objects.get(id=bom_id)
        reserve_bom(template, _mcp_actor_user(self.request), warehouse_id or None)
        return {
            "bom_id": str(template.id),
            "reserved": template.holds_stock,
            "reserved_at": template.reserved_at.isoformat() if template.reserved_at else None,
            "stock_warehouse_id": str(template.stock_warehouse_id) if template.stock_warehouse_id else None,
        }

    def request_bom_line(
        self,
        line_id: str,
        quantity: int | None = None,
        target_location_id: str = "",
    ) -> dict:
        """Create or update the open purchase request for parts a BOM line is missing.

        Args:
            line_id: UUID of the BOM line (TemplateComponent).
            quantity: Quantity to request. Defaults to the shortage in the BOM's warehouse minus
                what is already ordered for the line.
            target_location_id: Warehouse or storage position (location UUID) the parts should end
                up in. Defaults to the BOM's warehouse.
        """
        _require_write(self.request)

        line = TemplateComponent.objects.select_related("template__production").get(id=line_id)
        request = request_line(line, _mcp_actor_user(self.request), quantity, target_location_id or None)
        return {
            "request_id": str(request.id),
            "quantity": request.quantity,
            "target_location_id": str(request.target_location_id) if request.target_location_id else None,
        }

    def transfer_bom_line(
        self,
        line_id: str,
        source_warehouse_id: str = "",
        quantity: float | None = None,
    ) -> dict:
        """Create or update the open transfer of a BOM line's component into the BOM's warehouse.

        Args:
            line_id: UUID of the BOM line (TemplateComponent).
            source_warehouse_id: Warehouse to take the parts from. Defaults to the warehouse with
                the most free stock.
            quantity: Quantity to move. Defaults to what is missing, capped by what is free there.
        """
        _require_write(self.request)

        line = TemplateComponent.objects.select_related("template__production").get(id=line_id)
        transfer = transfer_line(line, _mcp_actor_user(self.request), source_warehouse_id or None, quantity)
        return {
            "transfer_id": str(transfer.id),
            "quantity": transfer.quantity,
            "source_warehouse_id": str(transfer.source_warehouse_id),
            "target_location_id": str(transfer.target_location_id),
        }

    def request_missing_bom_parts(self, bom_id: str) -> dict:
        """Create or update purchase requests for every BOM line short in the BOM's warehouse.

        Args:
            bom_id: UUID of the BOM (Template).
        """
        _require_write(self.request)

        template = Template.objects.select_related("production").get(id=bom_id)
        created = request_missing(template, _mcp_actor_user(self.request))
        return {"bom_id": str(template.id), "requested": len(created), "request_ids": [str(r.id) for r in created]}

    def unreserve_bom(self, bom_id: str) -> dict:
        """Release a BOM's hold on stock.

        Args:
            bom_id: UUID of the BOM (Template).
        """
        _require_write(self.request)

        template = Template.objects.get(id=bom_id)
        unreserve_bom(template, _mcp_actor_user(self.request))
        return {"bom_id": str(template.id), "reserved": False}

    def update_bom(
        self,
        bom_id: str,
        name: str = "",
        description: str = "",
        qty_planned: int | None = None,
        planned_date: str | None = None,
    ) -> dict:
        """Update editable fields of a BOM. Only provided fields are changed. Fails if the BOM is locked.

        Args:
            bom_id: UUID of the BOM (Template).
            name: New name (leave empty to keep current).
            description: New description (leave empty to keep current).
            qty_planned: New planned board quantity (leave None to keep current).
            planned_date: New planned date as YYYY-MM-DD (leave None to keep current).
        """
        _require_write(self.request)

        template = Template.objects.select_related("production").get(id=bom_id)
        _ensure_bom_editable(template)

        update_fields = []
        if name:
            template.name = name
            update_fields.append("name")
        if description:
            template.description = description
            update_fields.append("description")
        if qty_planned is not None:
            if qty_planned < 1:
                raise ValueError("qty_planned must be at least 1.")
            template.qty_planned = qty_planned
            update_fields.append("qty_planned")
        if planned_date is not None:
            template.planned_date = planned_date or None
            update_fields.append("planned_date")

        if update_fields:
            template.save(update_fields=update_fields)

        return MCPBomListSerializer(template).data

    def set_bom_line_component(
        self,
        line_id: str,
        component_id: str = "",
        refs: list[str] | None = None,
    ) -> dict:
        """Link (or relink) a warehouse component to a BOM line, optionally for only a subset
        of designators. Assigning a subset of refs splits those designators off into a new line;
        assigning a component that already has a line in the same BOM merges the refs into that
        line. To clear a wrongly-linked component instead of relinking, use
        unlink_bom_line_component — leaving component_id empty here does not unlink.

        Args:
            line_id: UUID of the BOM line (TemplateComponent).
            component_id: UUID of the warehouse component to link. Required to actually relink;
                if omitted, the whole line is left unchanged, and a subset of refs is split off
                into a new line keeping the current component.
            refs: Optional subset of designators (e.g. ['R1', 'R2']) this applies to.
                Omit to apply to the whole line.
        """
        _require_write(self.request)

        line = TemplateComponent.objects.select_related("template", "component").get(id=line_id)
        _ensure_bom_editable(line.template)

        component = Component.objects.get(id=component_id) if component_id else None
        with transaction.atomic():
            result_line, merged = assign_component_to_refs(line, component, refs)

        return {"line": MCPBomLineSerializer(result_line).data, "merged": merged}

    def unlink_bom_line_component(self, line_id: str) -> dict:
        """Clear the linked component from a BOM line, leaving it unlinked (empty).

        Use this when the currently linked component was wrongly chosen and there is
        no correct replacement to link yet — an empty line is preferable to one
        pointing at the wrong component, since availability, scanning, and finalize
        all key off the linked component.

        Args:
            line_id: UUID of the BOM line (TemplateComponent).
        """
        _require_write(self.request)

        line = TemplateComponent.objects.select_related("template", "component").get(id=line_id)
        _ensure_bom_editable(line.template)

        with transaction.atomic():
            result_line = unlink_component(line)

        return {"line": MCPBomLineSerializer(result_line).data}

    def lock_bom(self, bom_id: str) -> dict:
        """Lock a BOM, freezing it against further edits and against returning placed stock.

        Does not consume stock: warehouse stock is deducted when a component is scanned as placed
        during assembly, not on lock or finalize.

        Args:
            bom_id: UUID of the BOM (Template).
        """
        _require_write(self.request)

        template = Template.objects.get(id=bom_id)
        if template.status in CLOSED_TEMPLATE_STATUSES:
            raise ValueError("BOM is already locked or finished.")

        template.status = "locked"
        template.locked_at = timezone.now()
        template.locked_by = _mcp_actor_user(self.request)
        template.save(update_fields=["status", "locked_at", "locked_by"])
        return {"success": True, "bom_id": str(template.id), "status": template.status}

    def finalize_bom(self, bom_id: str) -> dict:
        """Finalize a BOM: mark it finished and close it for any further edits or stock returns.

        Consumes no stock. Warehouse stock is deducted per bag at the moment a component is
        scanned as placed during assembly, and can be returned by removing that scan while the
        BOM is still open. Returns a per-line summary of needed / placed / already deducted
        quantities plus the lines that were never fully placed — those were never booked out of
        the warehouse at all.

        Args:
            bom_id: UUID of the BOM (Template).
        """
        _require_write(self.request)

        template = Template.objects.get(id=bom_id)
        if template.status in CLOSED_TEMPLATE_STATUSES:
            raise ValueError("BOM is already finalized.")

        actor = _mcp_actor_user(self.request)

        with transaction.atomic():
            summary = []
            not_fully_placed = []
            lines = (
                template.components.select_related("component")
                .prefetch_related("scans__stock_operation")
                .order_by("position", "id")
            )
            for line in lines:
                if line.dnp:
                    continue

                needed_total = float(line_needed_total(line, template.qty_planned))
                placed_total = safe_float(line.placed_total)
                summary.append(
                    {
                        "line_id": str(line.id),
                        "ref_group": line.ref_group,
                        "needed_total": needed_total,
                        "placed_total": placed_total,
                        "deducted_total": line_deducted_total(line),
                    }
                )
                if placed_total < needed_total:
                    not_fully_placed.append(str(line.id))

            template.status = "finished"
            template.locked_at = timezone.now()
            template.locked_by = actor
            template.save(update_fields=["status", "locked_at", "locked_by"])

        return {
            "success": True,
            "bom_id": str(template.id),
            "status": template.status,
            "lines": summary,
            "lines_not_fully_placed": not_fully_placed,
        }

    def import_bom_netlist_from_url(
        self,
        bom_id: str,
        source_url: str,
        mode: str = "",
        create_working_copy: bool = True,
    ) -> dict:
        """Import a KiCad netlist / BOM (XML) into a BOM series, downloaded by the server from an HTTPS URL.

        The file never passes through this conversation: give a direct link to the raw file
        (e.g. a raw GitHub URL or a KiBot output). Same rules as the import in the app: the
        target must be a template series or an empty series; it becomes the template (locked)
        and, unless one exists already, a working copy is created for production. When the
        downloaded file is identical to the last import, nothing changes (`changed: false`).

        Args:
            bom_id: UUID of the BOM series (Template) to import into.
            source_url: HTTPS URL of the netlist XML file. Remembered for later re-imports.
            mode: 'replace' or 'merge'; required when the series already has lines.
            create_working_copy: Create a working copy when the template has none yet.
        """
        _require_write(self.request)
        from nextintranet_production.views.production import (
            _fetch_https_bytes,
            _import_xml_bytes_into_template,
            _sha256_digest,
        )
        from urllib.parse import urlparse
        import xml.etree.ElementTree as ET

        source_url = (source_url or "").strip()
        if not source_url.lower().startswith("https://"):
            raise ValueError("source_url must be an HTTPS URL.")
        mode = (mode or "").strip().lower()
        template = Template.objects.get(id=bom_id)
        if template.components.exists() and mode not in {"replace", "merge"}:
            raise ValueError("The series already has lines: mode must be 'replace' or 'merge'.")
        mode = mode or "replace"

        try:
            xml_bytes, _ = _fetch_https_bytes(source_url)
        except ValueError:
            raise
        except Exception as exc:
            raise ValueError(f"Failed to download the netlist: {exc}")
        incoming_hash = _sha256_digest(xml_bytes)
        if template.source_hash and template.source_hash == incoming_hash:
            return {"bom_id": str(template.id), "changed": False, "message": "No changes detected", "hash": incoming_hash}

        filename = (urlparse(source_url).path.rsplit("/", 1)[-1] or "netlist.xml").strip() or "netlist.xml"
        try:
            with transaction.atomic():
                created, working_copy = _import_xml_bytes_into_template(
                    template=template,
                    xml_bytes=xml_bytes,
                    mode=mode,
                    source_url=source_url,
                    source_filename=filename,
                    user=_mcp_actor_user(self.request),
                    create_working_copy=create_working_copy,
                )
        except ET.ParseError as exc:
            raise ValueError(f"The URL did not return a valid netlist XML: {exc}")
        return {
            "bom_id": str(template.id),
            "changed": True,
            "mode": mode,
            "rows_created": created,
            "hash": incoming_hash,
            "series_kind": template.series_kind,
            "working_copy_id": str(working_copy.id) if working_copy else None,
        }

    def set_bom_ibom_from_url(self, bom_id: str, ibom_url: str) -> dict:
        """Attach an InteractiveHtmlBom page to a BOM series, downloaded by the server from an HTTPS URL.

        The page (up to 25 MB) is stored in NextIntranet and served from there, with the live
        overlay added when it is opened; it replaces any iBOM attached before. Give a direct
        link to the generated .html file. Works on locked series too — the iBOM is a view of
        the board, not part of the BOM data.

        Args:
            bom_id: UUID of the BOM series (Template).
            ibom_url: HTTPS URL of the iBOM HTML file.
        """
        _require_write(self.request)
        from nextintranet_production.views.production import _store_ibom_from_url

        template = Template.objects.get(id=bom_id)
        _store_ibom_from_url(template, (ibom_url or "").strip())
        template.save(update_fields=["ibom_url", "ibom_file", "ibom_updated_at"])
        return {
            "bom_id": str(template.id),
            "ibom_url": template.ibom_url,
            "ibom_updated_at": template.ibom_updated_at.isoformat() if template.ibom_updated_at else None,
            "size_bytes": template.ibom_file.size if template.ibom_file else None,
        }


def _require_assembly_guides():
    from nextintranet_production.permissions import ASSEMBLY_GUIDES_DISABLED_MESSAGE, assembly_guides_enabled

    if not assembly_guides_enabled():
        raise PermissionDenied(ASSEMBLY_GUIDES_DISABLED_MESSAGE)


class AssemblyReadToolset(MCPToolset):
    """Read tools for Markdown assembly guides (general, non-PCB production)."""

    def list_assembly_guides(self, production_id: str = "") -> list[dict]:
        """List Markdown assembly guides (general, non-PCB production), optionally for one product.

        Args:
            production_id: Optional UUID of the production (product).
        """
        _require_read(self.request)
        _require_assembly_guides()
        from nextintranet_production.models import AssemblyGuide

        qs = AssemblyGuide.objects.select_related("production")
        if production_id:
            qs = qs.filter(production_id=production_id)
        return [
            {
                "id": str(g.id),
                "production_id": str(g.production_id),
                "production_name": g.production.name,
                "name": g.name,
                "version": g.version,
                "status": g.status,
            }
            for g in qs.order_by("production__name", "name")[:500]
        ]

    def get_assembly_guide(self, guide_id: str, qty: int = 1) -> dict:
        """Get an assembly guide: its Markdown, parsed steps, material list for `qty` units and warnings.

        Guide format: every "## " heading is a step. Warehouse items are written as
        {{part:<component id> qty=<per unit>}}. Photos and 3D models (STL, 3MF, OBJ, GLB)
        uploaded to the guide are embedded as ![Caption](file:<file name>).

        Args:
            guide_id: UUID of the guide.
            qty: Number of units for the material totals (default 1).
        """
        _require_read(self.request)
        _require_assembly_guides()
        from nextintranet_production.models import AssemblyGuide
        from nextintranet_production.services.assembly import guide_preview

        guide = AssemblyGuide.objects.select_related("production").get(id=guide_id)
        files = list(guide.files.values_list("name", flat=True))
        return {
            "id": str(guide.id),
            "production_id": str(guide.production_id),
            "name": guide.name,
            "version": guide.version,
            "status": guide.status,
            "content": guide.content,
            "files": files,
            **guide_preview(guide.content, max(1, qty), set(files)),
        }


class AssemblyWriteToolset(MCPToolset):
    """Write tools for Markdown assembly guides."""

    def save_assembly_guide(
        self,
        production_id: str,
        name: str,
        content: str,
        guide_id: str = "",
        version: str = "",
        status: str = "",
    ) -> dict:
        """Create or update a Markdown assembly guide for a product.

        Format: "## " headings are steps; reference warehouse items as
        {{part:<component id> qty=<per unit>}} (use search_components to find ids); embed
        files uploaded to the guide as ![Caption](file:<name>). Running builds keep the
        version they were started with.

        Args:
            production_id: UUID of the production (product).
            name: Guide name.
            content: Full Markdown of the guide.
            guide_id: UUID of an existing guide to update; empty creates a new one.
            version: Optional version label.
            status: Optional status: draft, active or archived.
        """
        _require_write(self.request)
        _require_assembly_guides()
        from nextintranet_production.models import AssemblyGuide
        from nextintranet_production.services.assembly import guide_preview

        if status and status not in {"draft", "active", "archived"}:
            raise ValueError("status must be draft, active or archived.")
        if guide_id:
            guide = AssemblyGuide.objects.get(id=guide_id, production_id=production_id)
        else:
            production = Production.objects.get(id=production_id)
            if production.kind != Production.KIND_ASSEMBLY:
                raise ValueError("Assembly guides belong to assembly guide products only; this one is a PCB assembly product.")
            guide = AssemblyGuide(production=production)
        guide.name = name.strip()[:255] or guide.name or "Assembly guide"
        guide.content = content or ""
        if version:
            guide.version = version[:50]
        if status:
            guide.status = status
        guide.save()
        preview = guide_preview(guide.content, 1, set(guide.files.values_list("name", flat=True)))
        return {"id": str(guide.id), "steps": len(preview["steps"]), "warnings": preview["warnings"]}
