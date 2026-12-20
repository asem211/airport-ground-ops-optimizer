from __future__ import annotations

import json
import threading
import unittest
import urllib.request
from http.server import ThreadingHTTPServer

try:
    from fastapi.testclient import TestClient
except ImportError:
    TestClient = None  # type: ignore[assignment,misc]

from python_backend.ai_builder import handle_ai_builder_request
from python_backend.airports import (
    AIRPORT_PRESETS,
    EDDF_AIRPORT,
    EDDM_AIRPORT,
    KJFK_AIRPORT,
    LFPG_AIRPORT,
    validate_airport_graph,
)
from python_backend.app import AeroTurnRequestHandler, app
from python_backend.benchmark import run_multi_seed_benchmark
from python_backend.golden_scenarios import run_golden_suite
from python_backend.irl_compare import generate_sample_irl_sequence, run_irl_comparison
from python_backend.ml_predictor import get_ml_congestion_model
from python_backend.models import haversine_m
from python_backend.saved_scenarios import PRELOADED_SAVED_SCENARIOS
from python_backend.simulation import (
    SCENARIO_PRESETS,
    build_scenario_config,
    get_live_world_snapshot,
    run_simulation,
)


class AeroTurnPythonBackendTests(unittest.TestCase):
    def test_wgs84_airport_presets_connectivity_and_true_coordinates(self) -> None:
        self.assertEqual(len(AIRPORT_PRESETS), 4)
        for apt in AIRPORT_PRESETS:
            check = validate_airport_graph(apt)
            self.assertTrue(check["valid"], f"{apt['id']} graph errors: {check['errors']}")
            for n in apt["nodes"]:
                self.assertIn("lat", n)
                self.assertIn("lon", n)
            for t in apt["terminals"]:
                self.assertIn("polygonLatLon", t)
                self.assertGreaterEqual(len(t["polygonLatLon"]), 4)
                self.assertIn("polygonXy", t)

        # Verify real-world threshold anchors align within <5m of official AIP/FAA coords
        jfk_nodes = {n["id"]: n for n in KJFK_AIRPORT["nodes"]}
        self.assertLess(haversine_m(jfk_nodes["RWY_04L_THR"]["lat"], jfk_nodes["RWY_04L_THR"]["lon"], 40.622021, -73.785584), 5.0)
        self.assertLess(haversine_m(jfk_nodes["RWY_13R_THR"]["lat"], jfk_nodes["RWY_13R_THR"]["lon"], 40.648333, -73.816667), 5.0)

        # Verify EDDF terminals sit north of 25C (lat > 50.044)
        fra_terms = {t["id"]: t for t in EDDF_AIRPORT["terminals"]}
        self.assertGreater(fra_terms["T1_ABZ"]["centerLat"], 50.044)

        # Verify LFPG circular terminal 1 exact coordinates
        cdg_terms = {t["id"]: t for t in LFPG_AIRPORT["terminals"]}
        self.assertLess(haversine_m(cdg_terms["T1_CAMEMBERT"]["centerLat"], cdg_terms["T1_CAMEMBERT"]["centerLon"], 49.01442, 2.54185), 5.0)

        # Verify EDDM real parallel runways 26R / 26L & exact 52 contact + 27 remote = 79 stands
        muc_rwys = {r["id"] for r in EDDM_AIRPORT["runways"]}
        self.assertEqual(muc_rwys, {"26R", "26L"})
        muc_contact = sum(1 for s in EDDM_AIRPORT["stands"] if s["kind"] == "CONTACT")
        muc_remote = sum(1 for s in EDDM_AIRPORT["stands"] if s["kind"] == "REMOTE")
        self.assertEqual(muc_contact, 52)
        self.assertEqual(muc_remote, 27)
        self.assertEqual(len(EDDM_AIRPORT["stands"]), 79)

        # Verify dedicated service roads, curved edges, and architectural terminal parts exist on all presets
        for apt in AIRPORT_PRESETS:
            svc_edges = [e for e in apt["edges"] if e.get("isServiceRoad")]
            curved_edges = [e for e in apt["edges"] if e.get("curve")]
            self.assertGreater(len(svc_edges), 20, f"{apt['id']} missing dedicated service roads")
            self.assertGreater(len(curved_edges), 5, f"{apt['id']} missing curved taxiway edges")
            for t in apt["terminals"]:
                self.assertIn("architecturalParts", t)
                self.assertGreaterEqual(len(t["architecturalParts"]), 1)

    def test_terminal_metrics_service_vehicles_and_ai_validation(self) -> None:
        sc = build_scenario_config("peak_bank", airport=EDDM_AIRPORT)
        sim = run_simulation(sc, "OPTIMIZER", EDDM_AIRPORT)
        self.assertTrue(sim["validation"]["valid"])
        self.assertIn("terminalMetrics", sim)
        self.assertEqual(len(sim["terminalMetrics"]), len(EDDM_AIRPORT["terminals"]))
        for tm in sim["terminalMetrics"]:
            self.assertEqual(len(tm["timelinePct"]), 24)
            self.assertGreater(len(tm["standIds"]), 0)
        self.assertIn("vehicleYieldEvents", sim["kpis"])
        self.assertTrue(any(v.get("serviceRoadRouted") for v in sim["vehicles"]))

        with self.assertRaises(ValueError):
            handle_ai_builder_request({"prompt": "Hello", "mode": "chat", "model": "gemini-1.5-pro"})
        with self.assertRaises(ValueError):
            handle_ai_builder_request({"prompt": "x" * 4500, "mode": "chat", "model": "gemini-helium"})

    def test_determinism_and_all_presets_zero_violations(self) -> None:
        for preset in SCENARIO_PRESETS:
            sc = build_scenario_config(preset["id"], airport=EDDM_AIRPORT)
            sim_a = run_simulation(sc, "OPTIMIZER", EDDM_AIRPORT)
            sim_b = run_simulation(sc, "OPTIMIZER", EDDM_AIRPORT)
            self.assertTrue(sim_a["validation"]["valid"], f"{preset['id']} violations: {sim_a['validation']['violations']}")
            self.assertEqual(sim_a["kpis"]["totalDelayMin"], sim_b["kpis"]["totalDelayMin"])
            # Ensure backend-precision lat/lon on trajectory samples
            first_sample = sim_a["flights"][0]["samples"][0]
            self.assertIn("lat", first_sample)
            self.assertIn("lon", first_sample)

            snap = get_live_world_snapshot(sim_a, sim_a["startSec"] + 420)
            for ac in snap["aircraft"]:
                self.assertIn("lat", ac)
                self.assertIn("lon", ac)

            self.assertIn("weather", sim_a)
            self.assertGreaterEqual(len(sim_a["weather"]["cells"]), 3)
            self.assertGreaterEqual(len(sim_a["weather"]["windVectors"]), 20)

        normal_sim = run_simulation(build_scenario_config("normal_day", airport=EDDM_AIRPORT), "OPTIMIZER", EDDM_AIRPORT)
        storm_sim = run_simulation(build_scenario_config("storm_bank", airport=EDDM_AIRPORT), "OPTIMIZER", EDDM_AIRPORT)
        self.assertGreater(storm_sim["weather"]["windSpeedKt"], normal_sim["weather"]["windSpeedKt"])
        self.assertGreater(storm_sim["weather"]["maxDbz"], normal_sim["weather"]["maxDbz"])

    def test_ml_congestion_predictor_beats_analytic_mae(self) -> None:
        model = get_ml_congestion_model()
        self.assertGreater(model["trainingSamples"], 400)
        self.assertLess(model["mlMaeSec"], model["analyticMaeSec"])

    def test_golden_suite_all_pass(self) -> None:
        res = run_golden_suite()
        self.assertEqual(len(res), 5)
        for item in res:
            self.assertTrue(item["passed"], f"Golden {item['id']} failed: {item['detail']}")

    def test_saved_scenarios_and_irl_compare(self) -> None:
        by_id = {a["id"]: a for a in AIRPORT_PRESETS}
        for item in PRELOADED_SAVED_SCENARIOS:
            apt = by_id.get(item["airportId"], EDDM_AIRPORT)
            sim = run_simulation(item["scenario"], "OPTIMIZER", apt)
            self.assertTrue(sim["validation"]["valid"], f"Saved {item['id']} invalid: {sim['validation']['violations']}")

        for apt in (EDDM_AIRPORT, KJFK_AIRPORT):
            sample = generate_sample_irl_sequence(apt)
            cmp_res = run_irl_comparison(sample["flights"], apt)
            self.assertTrue(cmp_res["irlSim"]["validation"]["valid"])
            self.assertTrue(cmp_res["optSim"]["validation"]["valid"])
            self.assertGreater(len(cmp_res["diffs"]), 0)

    def test_benchmark_suite(self) -> None:
        suite = run_multi_seed_benchmark("normal_day", seed_count=3, base_seed=1000, airport=KJFK_AIRPORT)
        self.assertEqual(len(suite["modes"]), 4)
        for m in suite["modes"]:
            self.assertEqual(m["totalViolations"], 0)

    def test_http_server_endpoints(self) -> None:
        if TestClient is not None and app is not None:
            with TestClient(app) as client:
                health = client.get("/api/health")
                self.assertEqual(health.status_code, 200)
                health_data = health.json()
                self.assertTrue(health_data["ok"])
                self.assertEqual(health_data["backend"], "python")

                sim = client.post(
                    "/api/simulate",
                    json={"airportId": "kjfk", "presetId": "peak_bank", "mode": "OPTIMIZER"},
                )
                self.assertEqual(sim.status_code, 200)
                sim_resp = sim.json()
                self.assertTrue(sim_resp["simulation"]["validation"]["valid"])
                self.assertIn("aircraft", sim_resp["snapshot"])
            return

        srv = ThreadingHTTPServer(("127.0.0.1", 0), AeroTurnRequestHandler)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=5) as r:
                health_data = json.loads(r.read().decode("utf-8"))
                self.assertTrue(health_data["ok"])
                self.assertEqual(health_data["backend"], "python")

            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/simulate",
                data=json.dumps({"airportId": "kjfk", "presetId": "peak_bank", "mode": "OPTIMIZER"}).encode("utf-8"),
                method="POST",
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=10) as r:
                sim_resp = json.loads(r.read().decode("utf-8"))
                self.assertTrue(sim_resp["simulation"]["validation"]["valid"])
                self.assertIn("aircraft", sim_resp["snapshot"])
        finally:
            srv.shutdown()
            srv.server_close()
