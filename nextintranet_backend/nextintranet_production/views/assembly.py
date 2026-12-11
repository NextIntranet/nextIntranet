"""API for Markdown assembly guides, tracked assembly runs and production outputs."""
import os

from django.db import transaction
from django.db.models import Count, ProtectedError, Q, RestrictedError
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from nextintranet_production.models import (
    AssemblyGuide,
    AssemblyGuideFile,
    AssemblyRun,
    AssemblyRunStep,
    ProductionOutput,
)
from nextintranet_production.serializers.assembly import (
    AssemblyGuideFileSerializer,
    AssemblyGuideListSerializer,
    AssemblyGuideSerializer,
    AssemblyRunListSerializer,
    AssemblyRunSerializer,
    AssemblyRunStepSerializer,
    ProductionOutputSerializer,
)
from nextintranet_production.services import assembly as svc

MAX_GUIDE_FILE_BYTES = 100 * 1024 * 1024


def _error(exc: Exception, code=status.HTTP_409_CONFLICT) -> Response:
    return Response({"error": str(exc)}, status=code)


def _parse_qty(value, default: int = 1) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


class AssemblyGuideViewSet(viewsets.ModelViewSet):
    permission_classes = [IsAuthenticated]
    serializer_class = AssemblyGuideSerializer

    def get_queryset(self):
        queryset = (
            AssemblyGuide.objects.select_related("production", "production__component_reference", "output_component")
            .prefetch_related("files")
            .annotate(runs_count=Count("runs", distinct=True))
        )
        production_id = self.request.query_params.get("production")
        if production_id:
            queryset = queryset.filter(production_id=production_id)
        return queryset.order_by("name")

    def get_serializer_class(self):
        if self.action == "list":
            return AssemblyGuideListSerializer
        return AssemblyGuideSerializer

    def destroy(self, request, *args, **kwargs):
        guide = self.get_object()
        try:
            guide.delete()
        except (RestrictedError, ProtectedError):
            return Response(
                {"error": "This guide has assembly runs. Archive it instead, or delete its runs first."},
                status=status.HTTP_409_CONFLICT,
            )
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=["post"], url_path="preview")
    def preview_unsaved(self, request):
        """Parse Markdown that is not saved yet (the editor's live preview)."""
        guide_id = request.data.get("guide")
        file_names = None
        if guide_id:
            file_names = set(AssemblyGuideFile.objects.filter(guide_id=guide_id).values_list("name", flat=True))
        return Response(
            svc.guide_preview(
                request.data.get("content") or "",
                qty=max(1, _parse_qty(request.data.get("qty"))),
                file_names=file_names,
            )
        )

    @action(detail=True, methods=["get"], url_path="preview")
    def preview(self, request, pk=None):
        guide = self.get_object()
        file_names = {f.name for f in guide.files.all()}
        return Response(
            svc.guide_preview(guide.content, qty=max(1, _parse_qty(request.query_params.get("qty"))), file_names=file_names)
        )

    @action(detail=True, methods=["get"], url_path="markdown")
    def markdown(self, request, pk=None):
        guide = self.get_object()
        response = HttpResponse(guide.content, content_type="text/markdown; charset=utf-8")
        safe_name = "".join(ch if ch.isalnum() or ch in "-_ ." else "_" for ch in guide.name).strip() or "guide"
        response["Content-Disposition"] = f'attachment; filename="{safe_name}.md"'
        return response

    @action(detail=True, methods=["post"], url_path="duplicate")
    @transaction.atomic
    def duplicate(self, request, pk=None):
        guide = self.get_object()
        copy = AssemblyGuide.objects.create(
            production=guide.production,
            name=(request.data.get("name") or f"{guide.name} (copy)")[:255],
            version=guide.version,
            description=guide.description,
            content=guide.content,
            status="draft",
            output_component=guide.output_component,
        )
        for item in guide.files.all():
            # Share the stored object; deleting a file record never deletes the blob.
            AssemblyGuideFile.objects.create(
                guide=copy,
                name=item.name,
                file=item.file.name,
                content_type=item.content_type,
                size=item.size,
                uploaded_by=item.uploaded_by,
            )
        return Response(AssemblyGuideSerializer(copy).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="files", parser_classes=[MultiPartParser, FormParser])
    def upload_file(self, request, pk=None):
        guide = self.get_object()
        upload = request.FILES.get("file")
        if upload is None:
            return Response({"error": "file is required."}, status=status.HTTP_400_BAD_REQUEST)
        if upload.size > MAX_GUIDE_FILE_BYTES:
            return Response({"error": "The file is larger than 100 MB."}, status=status.HTTP_400_BAD_REQUEST)

        raw_name = os.path.basename(request.data.get("name") or upload.name or "file")
        name = "".join(ch if ch.isalnum() or ch in "-_." else "-" for ch in raw_name).strip("-.") or "file"
        replace = str(request.data.get("replace", "")).lower() in {"1", "true", "yes"}
        existing = guide.files.filter(name=name).first()
        if existing and replace:
            existing.file = upload
            existing.content_type = upload.content_type or ""
            existing.size = upload.size
            existing.uploaded_by = request.user
            existing.save()
            return Response(AssemblyGuideFileSerializer(existing).data)
        if existing:
            stem, ext = os.path.splitext(name)
            counter = 2
            while guide.files.filter(name=f"{stem}-{counter}{ext}").exists():
                counter += 1
            name = f"{stem}-{counter}{ext}"

        item = AssemblyGuideFile.objects.create(
            guide=guide,
            name=name,
            file=upload,
            content_type=upload.content_type or "",
            size=upload.size,
            uploaded_by=request.user,
        )
        return Response(AssemblyGuideFileSerializer(item).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["delete"], url_path=r"files/(?P<file_id>[^/.]+)")
    def delete_file(self, request, pk=None, file_id=None):
        guide = self.get_object()
        item = get_object_or_404(guide.files, pk=file_id)
        item.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"], url_path="start-run")
    def start_run(self, request, pk=None):
        guide = self.get_object()
        qty = _parse_qty(request.data.get("qty"), default=0)
        try:
            run = svc.create_run(
                guide,
                name=request.data.get("name") or "",
                qty=qty,
                planned_date=request.data.get("planned_date") or None,
            )
        except svc.AssemblyError as exc:
            return _error(exc, status.HTTP_400_BAD_REQUEST)
        return Response(AssemblyRunSerializer(run).data, status=status.HTTP_201_CREATED)


class AssemblyRunViewSet(
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    mixins.UpdateModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """Runs are created from a guide (`assembly-guides/<id>/start-run/`)."""

    permission_classes = [IsAuthenticated]
    serializer_class = AssemblyRunSerializer
    parser_classes = [JSONParser]

    def get_queryset(self):
        queryset = AssemblyRun.objects.select_related(
            "guide", "production", "output_component", "output_location", "finished_by"
        )
        if self.action == "list":
            queryset = queryset.annotate(
                steps_total=Count("steps", distinct=True),
                steps_completed=Count("steps", filter=~Q(steps__status="pending"), distinct=True),
            )
        else:
            queryset = queryset.prefetch_related(
                "steps__parts__component",
                "steps__parts__packet",
                "steps__parts__stock_operation",
                "steps__parts__run",
                "steps__completed_by",
                "guide__files",
                "outputs__component",
                "outputs__packet__location",
                "outputs__author",
            )
        for param in ("production", "guide"):
            value = self.request.query_params.get(param)
            if value:
                queryset = queryset.filter(**{f"{param}_id": value})
        return queryset

    def get_serializer_class(self):
        if self.action == "list":
            return AssemblyRunListSerializer
        return AssemblyRunSerializer

    def update(self, request, *args, **kwargs):
        run = self.get_object()
        if run.is_closed:
            return Response({"error": f"This run is {run.status}."}, status=status.HTTP_409_CONFLICT)
        return super().update(request, *args, **kwargs)

    def destroy(self, request, *args, **kwargs):
        run = self.get_object()
        if run.parts.filter(stock_operation__isnull=False).exclude(stock_operation__quantity=0).exists():
            return Response(
                {"error": "Parts were taken from stock for this run. Reopen those steps first, or cancel the run."},
                status=status.HTTP_409_CONFLICT,
            )
        if run.outputs.filter(reverted_at__isnull=True).exists():
            return Response({"error": "This run booked products into the warehouse."}, status=status.HTTP_409_CONFLICT)
        run.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    def _detail(self, run):
        return Response(AssemblyRunSerializer(self.get_queryset().get(pk=run.pk)).data)

    @action(detail=True, methods=["post"], url_path="finish")
    def finish(self, request, pk=None):
        run = self.get_object()
        stock = request.data.get("stock", True) not in (False, "false", "0", 0)
        try:
            run, _output = svc.finish_run(
                run,
                request.user,
                stock=stock,
                quantity=request.data.get("quantity"),
                location_id=request.data.get("location"),
                component_id=request.data.get("component"),
                note=request.data.get("note") or "",
            )
        except svc.AssemblyError as exc:
            return _error(exc, status.HTTP_400_BAD_REQUEST)
        return self._detail(run)

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel(self, request, pk=None):
        run = self.get_object()
        if run.is_closed:
            return Response({"error": f"This run is {run.status}."}, status=status.HTTP_409_CONFLICT)
        run.status = "cancelled"
        run.save(update_fields=["status"])
        return self._detail(run)

    @action(detail=True, methods=["post"], url_path="reopen")
    def reopen(self, request, pk=None):
        """Undo finish/cancel while nothing is booked as output."""
        run = self.get_object()
        if not run.is_closed:
            return Response({"error": "This run is open."}, status=status.HTTP_409_CONFLICT)
        if run.outputs.filter(reverted_at__isnull=True).exists():
            return Response(
                {"error": "Take back the booked products first."}, status=status.HTTP_409_CONFLICT
            )
        run.status = "in_progress" if run.started_at else "draft"
        run.finished_at = None
        run.finished_by = None
        run.save(update_fields=["status", "finished_at", "finished_by"])
        return self._detail(run)


class AssemblyRunStepViewSet(mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    serializer_class = AssemblyRunStepSerializer
    queryset = AssemblyRunStep.objects.select_related("run").prefetch_related(
        "parts__component", "parts__packet", "parts__stock_operation", "parts__run"
    )

    def _respond(self, step):
        return Response(AssemblyRunStepSerializer(self.get_queryset().get(pk=step.pk)).data)

    @action(detail=True, methods=["post"], url_path="complete")
    def complete(self, request, pk=None):
        step = self.get_object()
        try:
            svc.complete_step(step, request.user, overrides=request.data.get("parts") or {})
        except svc.AssemblyError as exc:
            return _error(exc)
        return self._respond(step)

    @action(detail=True, methods=["post"], url_path="skip")
    def skip(self, request, pk=None):
        step = self.get_object()
        try:
            svc.skip_step(step, request.user)
        except svc.AssemblyError as exc:
            return _error(exc)
        return self._respond(step)

    @action(detail=True, methods=["post"], url_path="reopen")
    def reopen(self, request, pk=None):
        step = self.get_object()
        try:
            svc.reopen_step(step, request.user)
        except svc.AssemblyError as exc:
            return _error(exc)
        return self._respond(step)


class ProductionOutputViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [IsAuthenticated]
    serializer_class = ProductionOutputSerializer

    def get_queryset(self):
        queryset = ProductionOutput.objects.select_related(
            "component", "packet__location", "author", "template", "assembly_run"
        )
        for param, field in (("production", "production_id"), ("template", "template_id"), ("run", "assembly_run_id")):
            value = self.request.query_params.get(param)
            if value:
                queryset = queryset.filter(**{field: value})
        return queryset

    @action(detail=True, methods=["post"], url_path="revert")
    def revert(self, request, pk=None):
        output = self.get_object()
        try:
            svc.revert_output(output, request.user)
        except svc.AssemblyError as exc:
            return _error(exc)
        return Response(ProductionOutputSerializer(self.get_queryset().get(pk=output.pk)).data)
