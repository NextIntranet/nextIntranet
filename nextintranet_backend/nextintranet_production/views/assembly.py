"""API for Markdown assembly guides, tracked assembly runs and production outputs."""
import os
import uuid

from django.db import transaction
from django.db.models import Count, Q, RestrictedError
from django.shortcuts import get_object_or_404
from django.utils.text import slugify
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from nextintranet_production.models import AssemblyGuide, AssemblyGuideFile, AssemblyRun, AssemblyRunStep, ProductionOutput
from nextintranet_production.serializers.assembly import (
    AssemblyGuideFileSerializer,
    AssemblyGuideListSerializer,
    AssemblyGuideSerializer,
    AssemblyRunListSerializer,
    AssemblyRunSerializer,
    AssemblyRunStepSerializer,
    ProductionOutputSerializer,
)
from nextintranet_backend.reports.pdf import pdf_response
from nextintranet_production.pdf_exports import build_traveler
from nextintranet_production.services import assembly as svc
from nextintranet_production.services.requests import RequestError, request_missing_run
from nextintranet_production.services.reservations import ReservationError, reserve_run, unreserve_run
from nextintranet_production.permissions import AssemblyGuidesEnabled, assembly_guides_enabled, is_production_admin
from nextintranet_production.models import ProductionSettings
from rest_framework.views import APIView


def _error(message, code=status.HTTP_409_CONFLICT):
    return Response({"error": str(message)}, status=code)


class AssemblyGuideViewSet(viewsets.ModelViewSet):
    permission_classes = [IsAuthenticated, AssemblyGuidesEnabled]

    def get_queryset(self):
        qs = AssemblyGuide.objects.select_related("production__component_reference", "output_component").prefetch_related("files")
        if self.request.query_params.get("production"):
            qs = qs.filter(production_id=self.request.query_params["production"])
        return qs.annotate(runs_count=Count("runs")).order_by("name")

    def get_serializer_class(self):
        return AssemblyGuideListSerializer if self.action == "list" else AssemblyGuideSerializer

    def destroy(self, request, *args, **kwargs):
        try:
            self.get_object().delete()
        except RestrictedError:
            return _error("This guide has assembly runs. Archive it instead, or delete its runs first.")
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=["post"])
    def preview(self, request):
        """Parse Markdown as typed in the editor; with `guide`, also check its files."""
        guide_id = request.data.get("guide")
        names = set(AssemblyGuideFile.objects.filter(guide_id=guide_id).values_list("name", flat=True)) if guide_id else None
        try:
            qty = max(1, int(request.data.get("qty") or 1))
        except (TypeError, ValueError):
            qty = 1
        return Response(svc.guide_preview(request.data.get("content") or "", qty, names))

    @action(detail=True, methods=["post"])
    @transaction.atomic
    def duplicate(self, request, pk=None):
        guide = self.get_object()
        files = list(guide.files.all())
        guide.id, guide._state.adding = uuid.uuid4(), True
        guide.name, guide.status = f"{guide.name} (copy)"[:255], "draft"
        guide.save()
        for f in files:  # the copy points at the same stored blobs
            f.id, f._state.adding, f.guide = uuid.uuid4(), True, guide
            f.save()
        return Response(AssemblyGuideSerializer(guide).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="files", parser_classes=[MultiPartParser, FormParser])
    def upload_file(self, request, pk=None):
        guide = self.get_object()
        upload = request.FILES.get("file")
        if upload is None:
            return _error("file is required.", status.HTTP_400_BAD_REQUEST)
        if upload.size > 100 * 1024 * 1024:
            return _error("The file is larger than 100 MB.", status.HTTP_400_BAD_REQUEST)
        name = "".join(c if c.isalnum() or c in "-_." else "-" for c in os.path.basename(upload.name)).strip("-.") or "file"
        stem, ext = os.path.splitext(name)
        n = 1
        while guide.files.filter(name=name).exists():
            n += 1
            name = f"{stem}-{n}{ext}"
        item = AssemblyGuideFile.objects.create(
            guide=guide, name=name, file=upload, content_type=upload.content_type or "", size=upload.size, uploaded_by=request.user
        )
        return Response(AssemblyGuideFileSerializer(item).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["delete"], url_path=r"files/(?P<file_id>[^/.]+)")
    def delete_file(self, request, pk=None, file_id=None):
        get_object_or_404(self.get_object().files, pk=file_id).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"], url_path="start-run")
    def start_run(self, request, pk=None):
        try:
            run = svc.create_run(
                self.get_object(),
                name=request.data.get("name") or "",
                qty=int(request.data.get("qty") or 0),
                planned_date=request.data.get("planned_date") or None,
            )
        except (svc.AssemblyError, ValueError) as exc:
            return _error(exc, status.HTTP_400_BAD_REQUEST)
        return Response(AssemblyRunSerializer(run).data, status=status.HTTP_201_CREATED)


class AssemblyRunViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.UpdateModelMixin, mixins.DestroyModelMixin, viewsets.GenericViewSet):
    """Runs are created from a guide (`assembly-guides/<id>/start-run/`)."""

    permission_classes = [IsAuthenticated, AssemblyGuidesEnabled]

    def get_queryset(self):
        qs = AssemblyRun.objects.select_related("guide", "production", "output_component", "output_location", "finished_by")
        for param in ("production", "guide"):
            if self.request.query_params.get(param):
                qs = qs.filter(**{f"{param}_id": self.request.query_params[param]})
        if self.action == "list":
            return qs.annotate(
                steps_total=Count("steps"), steps_completed=Count("steps", filter=~Q(steps__status="pending"))
            )
        return qs.prefetch_related(
            "steps__parts__component", "steps__parts__packet", "steps__parts__stock_operation", "steps__parts__run",
            "steps__completed_by", "guide__files", "outputs__component", "outputs__packet__location", "outputs__author",
        )

    def get_serializer_class(self):
        return AssemblyRunListSerializer if self.action == "list" else AssemblyRunSerializer

    def _detail(self, run):
        return Response(AssemblyRunSerializer(self.get_queryset().get(pk=run.pk)).data)

    def update(self, request, *args, **kwargs):
        if self.get_object().is_closed:
            return _error("This run is closed.")
        return super().update(request, *args, **kwargs)

    def destroy(self, request, *args, **kwargs):
        run = self.get_object()
        if run.parts.exclude(stock_operation=None).exclude(stock_operation__quantity=0).exists():
            return _error("Parts were taken from stock for this run. Reopen those steps first, or cancel the run.")
        if run.outputs.filter(reverted_at=None).exists():
            return _error("This run booked products into the warehouse.")
        run.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"])
    def finish(self, request, pk=None):
        data = request.data
        try:
            run = svc.finish_run(
                self.get_object(), request.user, stock=data.get("stock", True) not in (False, "false", "0", 0),
                quantity=data.get("quantity"), location_id=data.get("location"), component_id=data.get("component"),
                note=data.get("note") or "",
            )
        except (svc.AssemblyError, ValueError) as exc:
            return _error(exc, status.HTTP_400_BAD_REQUEST)
        return self._detail(run)

    @action(detail=True, methods=["get"])
    def traveler(self, request, pk=None):
        run = self.get_object()
        return pdf_response(build_traveler(run), f"{slugify(run.name) or run.id}-traveler.pdf")

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        run = self.get_object()
        if run.is_closed:
            return _error(f"This run is {run.status}.")
        run.status = "cancelled"
        run.save(update_fields=["status"])
        return self._detail(run)

    @action(detail=True, methods=["post"])
    def reserve(self, request, pk=None):
        """Hold the parts of the pending steps in `warehouse`."""
        run = self.get_object()
        try:
            reserve_run(run, request.data.get("warehouse"), request.user)
        except ReservationError as exc:
            return _error(exc)
        return self._detail(run)

    @action(detail=True, methods=["post"])
    def unreserve(self, request, pk=None):
        return self._detail(unreserve_run(self.get_object(), request.user))

    @action(detail=True, methods=["post"], url_path="request-missing")
    def request_missing(self, request, pk=None):
        run = self.get_object()
        try:
            created = request_missing_run(run, request.user)
        except RequestError as exc:
            return _error(exc)
        return Response({"requested": len(created), "run": AssemblyRunSerializer(self.get_queryset().get(pk=run.pk)).data})

    @action(detail=True, methods=["post"])
    def reopen(self, request, pk=None):
        """Undo finish/cancel once no booked output is left."""
        run = self.get_object()
        if not run.is_closed:
            return _error("This run is open.")
        if run.outputs.filter(reverted_at=None).exists():
            return _error("Take back the booked products first.")
        run.status = "in_progress" if run.started_at else "draft"
        run.finished_at = run.finished_by = None
        run.save(update_fields=["status", "finished_at", "finished_by"])
        return self._detail(run)


class AssemblyRunStepViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated, AssemblyGuidesEnabled]
    queryset = AssemblyRunStep.objects.prefetch_related("parts__component", "parts__packet", "parts__stock_operation", "parts__run")

    def _do(self, func, *args):
        step = self.get_object()
        try:
            func(step, self.request.user, *args)
        except svc.AssemblyError as exc:
            return _error(exc)
        return Response(AssemblyRunStepSerializer(self.get_queryset().get(pk=step.pk)).data)

    @action(detail=True, methods=["post"])
    def complete(self, request, pk=None):
        return self._do(svc.complete_step, request.data.get("parts") or {})

    @action(detail=True, methods=["post"])
    def skip(self, request, pk=None):
        return self._do(svc.skip_step)

    @action(detail=True, methods=["post"])
    def reopen(self, request, pk=None):
        return self._do(svc.reopen_step)


class ProductionOutputViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [IsAuthenticated]
    serializer_class = ProductionOutputSerializer

    def get_queryset(self):
        qs = ProductionOutput.objects.select_related("component", "packet__location", "author", "template", "assembly_run")
        for param, field in (("production", "production_id"), ("template", "template_id"), ("run", "assembly_run_id")):
            if self.request.query_params.get(param):
                qs = qs.filter(**{field: self.request.query_params[param]})
        return qs

    @action(detail=True, methods=["post"])
    def revert(self, request, pk=None):
        output = self.get_object()
        try:
            svc.revert_output(output, request.user)
        except svc.AssemblyError as exc:
            return _error(exc)
        return Response(ProductionOutputSerializer(self.get_queryset().get(pk=output.pk)).data)


class ProductionSettingsView(APIView):
    """Module-wide production settings. Everyone signed in may read them (the menu depends on
    them); changing them takes admin access to the production area."""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response({
            "assembly_guides_enabled": assembly_guides_enabled(),
            "can_manage": is_production_admin(request.user),
        })

    def patch(self, request):
        if not is_production_admin(request.user):
            return Response(
                {"detail": "Only a production administrator can change the production settings."},
                status=status.HTTP_403_FORBIDDEN,
            )
        settings = ProductionSettings.get_solo()
        if "assembly_guides_enabled" in request.data:
            settings.assembly_guides_enabled = bool(request.data["assembly_guides_enabled"])
            settings.save(update_fields=["assembly_guides_enabled"])
        return self.get(request)
