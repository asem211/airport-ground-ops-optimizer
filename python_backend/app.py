from __future__ import annotations

import argparse
import json
import os
import traceback
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

from .ai_builder import handle_ai_builder_request, is_ai_configured
from .airports import (
    AIRPORT_PRESETS,
    EDDM_AIRPORT,
    enrich_airport_geo,
    get_airport_by_id,
    validate_airport_graph,
)
from .benchmark import run_multi_seed_benchmark
from .golden_scenarios import run_golden_suite
from .irl_compare import (
    DEFAULT_CSV_COLUMN_MAP,
    generate_sample_irl_sequence,
    parse_irl_csv,
    parse_irl_json,
    run_irl_comparison,
)
from .models import AIRCRAFT_SPECS, WAKE_SEPARATION_SEC
from .saved_scenarios import PRELOADED_SAVED_SCENARIOS
from .simulation import (
    SCENARIO_PRESETS,
    build_scenario_config,
    get_live_world_snapshot,
    run_simulation,
)
from .validator import validate_plan

MAX_BODY_BYTES = 14 * 1024 * 1024
ALLOWED_MODES = {"B0_NAIVE", "B1_HEURISTIC", "OPTIMIZER", "OPTIMIZER_ML"}


def _resolve_airport(body: Dict[str, Any]) -> Dict[str, Any]:
    raw_apt = body.get("airport")
    if isinstance(raw_apt, dict) and raw_apt.get("nodes") and raw_apt.get("runways"):
        return enrich_airport_geo(raw_apt)
    aid = str(body.get("airportId") or EDDM_AIRPORT["id"])
    customs = body.get("customAirports")
    custom_list: Optional[List[Dict[str, Any]]] = customs if isinstance(customs, list) else None
    return get_airport_by_id(aid, custom_list)


def _dispatch_post(path: str, body: Dict[str, Any]) -> Dict[str, Any]:
    if path == "/api/airports/enrich":
        raw_apt = body.get("airport")
        if not isinstance(raw_apt, dict):
            raise ValueError("Missing airport object.")
        return {"airport": enrich_airport_geo(raw_apt)}

    if path == "/api/airports/validate":
        apt = _resolve_airport(body)
        return validate_airport_graph(apt)

    if path == "/api/scenarios/build":
        preset_id = str(body.get("presetId") or "peak_bank")
        apt = _resolve_airport(body) if (body.get("airport") or body.get("airportId")) else None
        overrides = body.get("overrides") if isinstance(body.get("overrides"), dict) else {}
        return {"scenario": build_scenario_config(preset_id, overrides, airport=apt)}

    if path == "/api/simulate":
        apt = _resolve_airport(body)
        mode = str(body.get("mode") or "OPTIMIZER")
        if mode not in ALLOWED_MODES:
            raise ValueError(f"Unsupported planner mode '{mode}'.")
        scenario = body.get("scenario")
        if not isinstance(scenario, dict):
            preset_id = str(body.get("presetId") or "peak_bank")
            overrides = body.get("overrides") if isinstance(body.get("overrides"), dict) else {}
            scenario = build_scenario_config(preset_id, overrides, airport=apt)
        prev_res = body.get("previousResult") if isinstance(body.get("previousResult"), dict) else None
        replan_at = body.get("replanAtSec")
        replan_int = int(replan_at) if replan_at is not None else None
        sim = run_simulation(scenario, mode, apt, previous_result=prev_res, replan_at_sec=replan_int)
        time_sec = float(body.get("timeSec") if body.get("timeSec") is not None else sim["startSec"] + 420)
        return {
            "simulation": sim,
            "snapshot": get_live_world_snapshot(sim, time_sec),
        }

    if path == "/api/simulate/snapshot":
        sim = body.get("simulation")
        if not isinstance(sim, dict):
            raise ValueError("Missing simulation payload.")
        time_sec = float(body.get("timeSec") or 0.0)
        return {"snapshot": get_live_world_snapshot(sim, time_sec)}

    if path == "/api/benchmark":
        apt = _resolve_airport(body)
        preset_id = str(body.get("presetId") or "peak_bank")
        seed_count = max(1, min(60, int(body.get("seedCount") or 30)))
        base_seed = int(body.get("baseSeed") or 1000)
        return {"suite": run_multi_seed_benchmark(preset_id, seed_count, base_seed, apt)}

    if path == "/api/validate":
        apt = _resolve_airport(body)
        flights = body.get("flights")
        if not isinstance(flights, list):
            raise ValueError("Missing planned flights list.")
        prev_flights = body.get("previousFlights") if isinstance(body.get("previousFlights"), list) else None
        return validate_plan(apt, flights, prev_flights)

    if path == "/api/irl/sample":
        apt = _resolve_airport(body)
        sample = generate_sample_irl_sequence(apt)
        closed = str(body.get("closedRunwayId") or "")
        comparison = run_irl_comparison(sample["flights"], apt, closed)
        return {
            "csvSample": sample["csvSample"],
            "flights": sample["flights"],
            "comparison": comparison,
        }

    if path == "/api/irl/compare":
        apt = _resolve_airport(body)
        closed = str(body.get("closedRunwayId") or "")
        if isinstance(body.get("flights"), list) and len(body["flights"]) > 0:
            flights = body["flights"]
        elif isinstance(body.get("rawText"), str) and body["rawText"].strip():
            raw_text = body["rawText"].strip()
            fmt = str(body.get("inputFormat") or ("json" if raw_text.startswith(("[", "{")) else "csv"))
            if fmt == "json" or raw_text.startswith(("[", "{")):
                flights = parse_irl_json(raw_text, apt)
            else:
                col_map = body.get("columnMap") if isinstance(body.get("columnMap"), dict) else DEFAULT_CSV_COLUMN_MAP
                flights = parse_irl_csv(raw_text, col_map, apt)
        else:
            raise ValueError("Provide flights or rawText (CSV/JSON) for IRL comparison.")
        if not flights:
            raise ValueError("No valid flight rows detected. Verify column mappings or file format.")
        return {"comparison": run_irl_comparison(flights, apt, closed)}

    if path == "/api/ai/builder":
        return handle_ai_builder_request(body)

    raise KeyError(path)


class AeroTurnRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        # Keep container logs concise
        pass

    def _send_json(self, status: int, payload: Dict[str, Any]) -> None:
        raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _read_json_body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY_BYTES:
            raise ValueError("Request payload exceeds maximum limit.")
        if length == 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        if not raw.strip():
            return {}
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            raise ValueError("JSON body must be an object.")
        return parsed

    def do_GET(self) -> None:
        parsed_url = urlparse(self.path)
        path = parsed_url.path
        try:
            if path == "/api/health":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "backend": "python",
                        "aiConfigured": is_ai_configured(),
                        "aircraftCount": len(AIRCRAFT_SPECS),
                        "airportCount": len(AIRPORT_PRESETS),
                    },
                )
                return

            if path == "/api/airports":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "airports": AIRPORT_PRESETS,
                        "aircraftSpecs": AIRCRAFT_SPECS,
                        "wakeSeparationSec": WAKE_SEPARATION_SEC,
                    },
                )
                return

            if path == "/api/scenarios/presets":
                self._send_json(HTTPStatus.OK, {"presets": SCENARIO_PRESETS})
                return

            if path == "/api/scenarios/library":
                self._send_json(HTTPStatus.OK, {"items": PRELOADED_SAVED_SCENARIOS})
                return

            if path == "/api/golden":
                self._send_json(HTTPStatus.OK, {"results": run_golden_suite()})
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown GET endpoint: {path}"})
        except Exception:
            traceback.print_exc()
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Internal simulation backend error."})

    def do_POST(self) -> None:
        parsed_url = urlparse(self.path)
        path = parsed_url.path
        try:
            body = self._read_json_body()
            res = _dispatch_post(path, body)
            self._send_json(HTTPStatus.OK, res)
        except KeyError:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown POST endpoint: {path}"})
        except (ValueError, json.JSONDecodeError) as err:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(err)})
        except RuntimeError as err:
            msg = str(err)
            status = HTTPStatus.SERVICE_UNAVAILABLE if "GEMINI_API_KEY" in msg else HTTPStatus.BAD_GATEWAY
            self._send_json(status, {"error": msg})
        except Exception as exc:
            traceback.print_exc()
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Internal simulation backend error."})


def main() -> None:
    parser = argparse.ArgumentParser(description="AeroTurn Python Simulation & Optimization Backend")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PYTHON_BACKEND_PORT", "8001")))
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), AeroTurnRequestHandler)
    print(f"AeroTurn Python backend listening on http://{args.host}:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
