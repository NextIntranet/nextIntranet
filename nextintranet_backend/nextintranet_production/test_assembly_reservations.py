from nextintranet_warehouse.models.purchase import PurchaseRequest

from .test_assembly import AssemblyTestBase


class AssemblyReservationTests(AssemblyTestBase):
    def _start(self, qty):
        return self.client.post(
            f"/api/v1/production/assembly-guides/{self.guide.id}/start-run/", {"qty": qty}, format="json"
        ).json()

    def _api(self, run, action, data=None):
        response = self.client.post(f"/api/v1/production/assembly-runs/{run['id']}/{action}/", data or {}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def _material(self, run, name="M3 screw"):
        run = self.client.get(f"/api/v1/production/assembly-runs/{run['id']}/").json()
        return {row["component_name"]: row for row in run["materials"]}[name]

    def test_reserve_holds_stock_for_others_and_consumption_releases_it(self):
        first, second = self._start(3), self._start(30)  # needs 12 and 120 screws
        self.assertEqual(self._material(second)["available"], 100)
        self._api(first, "reserve", {"warehouse": str(self.store.id)})
        self.assertEqual(self._material(second)["available"], 88)
        self.assertEqual(self._material(first)["available"], 100)  # its own hold does not count against it

        assemble = first["steps"][1]
        self.client.post(f"/api/v1/production/assembly-steps/{assemble['id']}/complete/", {}, format="json")
        self.assertEqual(self._material(second)["available"], 88)  # 12 taken from stock, hold released
        self.assertEqual(self._material(first)["consumed"], 12)

    def test_finish_and_cancel_release_the_hold(self):
        run, other = self._start(3), self._start(30)
        self._api(run, "reserve", {"warehouse": str(self.store.id)})
        self.assertEqual(self._material(other)["available"], 88)
        self._api(run, "cancel")
        self.assertEqual(self._material(other)["available"], 100)
        self._api(run, "reopen")
        self.assertEqual(self._material(other)["available"], 88)  # still marked reserved
        self._api(run, "unreserve")
        self.assertEqual(self._material(other)["available"], 100)

    def test_reserve_needs_a_warehouse(self):
        run = self._start(1)
        url = f"/api/v1/production/assembly-runs/{run['id']}/reserve/"
        self.assertEqual(self.client.post(url, {"warehouse": str(self.shelf.id)}, format="json").status_code, 409)
        self.assertEqual(self.client.post(url, {}, format="json").status_code, 409)

    def test_request_missing(self):
        first, big = self._start(3), self._start(30)
        self._api(first, "reserve", {"warehouse": str(self.store.id)})
        self._api(big, "reserve", {"warehouse": str(self.store.id)})  # holds 120 screws, only 88 are free
        data = self._api(big, "request-missing")
        self.assertEqual(data["requested"], 2)
        requests = {r.component.name: r.quantity for r in PurchaseRequest.objects.all()}
        self.assertEqual(requests, {"M3 screw": 32, "Heat insert": 33})  # 120-88, 75-42.5 rounded up
        self.assertEqual(self._api(big, "request-missing")["requested"], 2)  # updates the open ones
        self.assertEqual(PurchaseRequest.objects.count(), 2)

    def test_reserve_and_unreserve_are_in_the_activity_log(self):
        from nextintranet_warehouse.models.component import WarehouseActivity

        run = self._start(1)
        self._api(run, "reserve", {"warehouse": str(self.store.id)})
        self._api(run, "reserve", {"warehouse": str(self.store.id)})  # already reserved: no second entry
        self._api(run, "unreserve")
        log = WarehouseActivity.objects.filter(component=self.screw, activity_type__in=["bom_reserved", "bom_unreserved"])
        self.assertEqual(sorted(log.values_list("activity_type", flat=True)), ["bom_reserved", "bom_unreserved"])
        self.assertIn("Build Box / ", log.get(activity_type="bom_reserved").description)
