"""Kit parts, assembling kits in advance and taking them apart (see services/kits.py)."""
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from ..models.component import Component, Packet
from ..models.kit import KitPart
from ..models.warehouse import Warehouse
from ..services import kits
from .components import ComponentDetailAPIView


def _domain(call, *args, **kwargs):
    try:
        return call(*args, **kwargs)
    except DjangoValidationError as exc:
        raise ValidationError({"detail": "; ".join(exc.messages)})


class _KitView(APIView):
    permission_classes = [IsAuthenticated]

    def _detail(self, request, component, code=200):
        view = ComponentDetailAPIView()
        view.request = request
        view.format_kwarg = None
        view.kwargs = {"pk": component.pk}
        instance = view.get_queryset().get(pk=component.pk)
        return Response(view.get_serializer(instance).data, status=code)


class KitPartListAPIView(_KitView):
    """POST: add a part to the kit {part_id, quantity, note}; makes the component a kit."""

    @transaction.atomic
    def post(self, request, pk):
        kit = get_object_or_404(Component, pk=pk)
        part = get_object_or_404(Component, pk=request.data.get("part_id"))
        _domain(kits.set_part, kit, part, request.data.get("quantity") or 1, request.data.get("note"))
        return self._detail(request, kit, 201)


class KitPartDetailAPIView(_KitView):
    """PATCH {quantity, note} or DELETE one part of a kit."""

    @transaction.atomic
    def patch(self, request, pk, part_pk):
        kit = get_object_or_404(Component, pk=pk)
        kit_part = get_object_or_404(KitPart, pk=part_pk, kit=kit)
        _domain(kits.set_part, kit, None, request.data.get("quantity"), request.data.get("note"), kit_part)
        return self._detail(request, kit)

    def delete(self, request, pk, part_pk):
        kit = get_object_or_404(Component, pk=pk)
        get_object_or_404(KitPart, pk=part_pk, kit=kit).delete()
        return self._detail(request, kit)


class KitAssembleAPIView(_KitView):
    """POST {count, location_id}: put kits together from parts in the location's warehouse."""

    def post(self, request, pk):
        kit = get_object_or_404(Component, pk=pk)
        location = get_object_or_404(Warehouse, pk=request.data.get("location_id"))
        _domain(kits.assemble, kit, request.data.get("count") or 1, location, request.user)
        return self._detail(request, kit)


class PacketDisassembleAPIView(_KitView):
    """POST {count}: take assembled kits of the packet apart into their parts."""

    def post(self, request, pk):
        packet = get_object_or_404(Packet, pk=pk)
        _domain(kits.disassemble, packet, request.data.get("count") or 1, request.user)
        return self._detail(request, packet.component)
