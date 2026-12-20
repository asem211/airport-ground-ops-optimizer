from __future__ import annotations

import argparse
import json
import logging
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

try:
    from fastapi import FastAPI, Request
    from fastapi.exceptions import RequestValidationError
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.responses import JSONResponse
    _HAS_FASTAPI = True
except ImportError:
    FastAPI = None  # type: ignore[assignment,misc]
    Request = Any  # type: ignore[assignment,misc]
    RequestValidationError = Exception  # type: ignore[assignment,misc]
    CORSMiddleware = None  # type: ignore[assignment,misc]
    JSONResponse = None  # type: ignore[assignment,misc]
    _HAS_FASTAPI = False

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
from .skylink import (
    build_comparison_report,
    fetch_skylink_irl_schedule,
    is_skylink_configured,
)
from .validator import validate_plan

MAX_BODY_BYTES = 14 * 1024 * 1024
ALLOWED_MODES = {"B0_NAIVE", "B1_HEURISTIC", "OPTIMIZER", "OPTIMIZER_ML"}
LOGGER = logging.getLogger("aeroturn.backend")


def _resolve_airport(body: Dict[str, Any]) -> Dict[str, Any]:
    raw_apt = body.get("airport")
    if isinstance(raw_apt, dict) and raw_apt.get("nodes") and raw_apt.get("runways"):
        return enrich_airport_geo(raw_apt)
    aid = str(body.get("airportId") or EDDM_AIRPORT["id"])
    customs = body.get("customAirports")
    custom_list: Optional[List[Dict[str, Any]]] = customs if isinstance(customs, list) else None
    return get_airport_by_id(aid, custom_list)


def _dispatch_get(path: str) -> Tuple[int, Dict[str, Any]]:
    if path == "/api/health":
        return 200, {
            "ok": True,
            "backend": "python",
            "aiConfigured": is_ai_configured(),
            "skylinkConfigured": is_skylink_configured(),
            "aircraftCount": len(AIRCRAFT_SPECS),
            "airportCount": len(AIRPORT_PRESETS),
        }
    if path == "/api/airports":
        return 200, {
            "airports": AIRPORT_PRESETS,
            "aircraftSpecs": AIRCRAFT_SPECS,
            "wakeSeparationSec": WAKE_SEPARATION_SEC,
        }
    if path == "/api/scenarios/presets":
        return 200, {"presets": SCENARIO_PRESETS}
    if path == "/api/scenarios/library":
        return 200, {"items": PRELOADED_SAVED_SCENARIOS}
    if path == "/api/golden":
        return 200, {"results": run_golden_suite()}
    return 404, {"error": f"Unknown GET endpoint: {path}"}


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
        meta = {"source": "sample_irl", "airportCode": apt.get("icao") or apt.get("iata"), "simulatedCount": len(sample["flights"])}
        report = build_comparison_report(comparison, apt, meta=meta, source_flights=sample["flights"])
        return {
            "csvSample": sample["csvSample"],
            "flights": sample["flights"],
            "comparison": comparison,
            "report": report,
            "meta": meta,
        }

    if path == "/api/irl/skylink":
        apt = _resolve_airport(body)
        closed = str(body.get("closedRunwayId") or "")
        date_str = str(body.get("date") or "") or None
        raw_max = body.get("maxFlights")
        try:
            max_flights = int(raw_max) if raw_max is not None else 36
        except (TypeError, ValueError) as exc:
            raise ValueError("maxFlights must be an integer between 5 and 80.") from exc
        fetched = fetch_skylink_irl_schedule(apt, date_str=date_str, max_flights=max_flights)
        comparison = run_irl_comparison(fetched["flights"], apt, closed)
        report = build_comparison_report(
            comparison,
            apt,
            meta=fetched["meta"],
            source_flights=fetched["flights"],
        )
        return {
            "meta": fetched["meta"],
            "flights": fetched["flights"],
            "comparison": comparison,
            "report": report,
        }

    if path == "/api/irl/report":
        apt = _resolve_airport(body)
        comparison = body.get("comparison")
        if not isinstance(comparison, dict) or not comparison.get("irlSim") or not comparison.get("optSim"):
            raise ValueError("Missing valid comparison object to build report.")
        meta = body.get("meta") if isinstance(body.get("meta"), dict) else None
        src_flights = body.get("sourceFlights") if isinstance(body.get("sourceFlights"), list) else None
        return {"report": build_comparison_report(comparison, apt, meta=meta, source_flights=src_flights)}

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
        comparison = run_irl_comparison(flights, apt, closed)
        meta = {"source": "custom_upload", "airportCode": apt.get("icao") or apt.get("iata"), "simulatedCount": len(flights)}
        report = build_comparison_report(comparison, apt, meta=meta, source_flights=flights)
        return {"comparison": comparison, "report": report, "meta": meta}

    if path in ("/api/ai/builder", "/api/ai/chat"):
        return handle_ai_builder_request(body)

    raise KeyError(path)


class AeroTurnRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def _send_json(self, status: int, payload: Dict[str, Any]) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        try:
            status, payload = _dispatch_get(path)
            self._send_json(status, payload)
        except Exception:
            LOGGER.exception("Unhandled GET backend error")
            self._send_json(500, {"error": "Internal simulation backend error."})

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        try:
            length_raw = self.headers.get("Content-Length", "0")
            content_len = int(length_raw)
        except ValueError:
            self._send_json(400, {"error": "Invalid Content-Length header."})
            return

        if content_len < 0 or content_len > MAX_BODY_BYTES:
            self._send_json(400, {"error": "Request payload exceeds maximum limit."})
            return

        raw = self.rfile.read(content_len) if content_len > 0 else b""
        body: Dict[str, Any] = {}
        if raw:
            try:
                parsed = json.loads(raw.decode("utf-8"))
            except Exception:
                self._send_json(400, {"error": "Invalid JSON body."})
                return
            if not isinstance(parsed, dict):
                self._send_json(400, {"error": "JSON body must be an object."})
                return
            body = parsed

        try:
            result = _dispatch_post(path, body)
            self._send_json(200, result)
        except ValueError as exc:
            self._send_json(400, {"error": str(exc)})
        except RuntimeError as exc:
            msg = str(exc)
            low = msg.lower()
            if "is not configured" in low:
                status = 503
            elif "quota" in low or "rate limit" in low:
                status = 429
            elif "rejected" in low:
                status = 403
            else:
                status = 502
            self._send_json(status, {"error": msg})
        except KeyError as exc:
            self._send_json(404, {"error": f"Unknown POST endpoint: {str(exc.args[0])}"})
        except Exception:
            LOGGER.exception("Unhandled POST backend error")
            self._send_json(500, {"error": "Internal simulation backend error."})


app = None
if _HAS_FASTAPI:
    app = FastAPI(title="AeroTurn Ground Ops Optimizer", version="2.0.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.exception_handler(RequestValidationError)
    async def validation_exception_handler(_: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse(status_code=400, content={"error": "Invalid request payload.", "detail": exc.errors()})

    @app.exception_handler(ValueError)
    async def value_error_handler(_: Request, exc: ValueError) -> JSONResponse:
        return JSONResponse(status_code=400, content={"error": str(exc)})

    @app.exception_handler(RuntimeError)
    async def runtime_error_handler(_: Request, exc: RuntimeError) -> JSONResponse:
        msg = str(exc)
        low = msg.lower()
        if "is not configured" in low:
            status = 503
        elif "quota" in low or "rate limit" in low:
            status = 429
        elif "rejected" in low:
            status = 403
        else:
            status = 502
        return JSONResponse(status_code=status, content={"error": msg})

    @app.exception_handler(KeyError)
    async def unknown_post_handler(_: Request, exc: KeyError) -> JSONResponse:
        return JSONResponse(status_code=404, content={"error": f"Unknown POST endpoint: {str(exc.args[0])}"})

    @app.exception_handler(Exception)
    async def internal_error_handler(_: Request, exc: Exception) -> JSONResponse:
        LOGGER.exception("Unhandled backend error")
        return JSONResponse(status_code=500, content={"error": "Internal simulation backend error."})

    @app.get("/api/health")
    async def health() -> Dict[str, Any]:
        return _dispatch_get("/api/health")[1]

    @app.get("/api/airports")
    async def airports() -> Dict[str, Any]:
        return _dispatch_get("/api/airports")[1]

    @app.get("/api/scenarios/presets")
    async def scenario_presets() -> Dict[str, Any]:
        return _dispatch_get("/api/scenarios/presets")[1]

    @app.get("/api/scenarios/library")
    async def scenario_library() -> Dict[str, Any]:
        return _dispatch_get("/api/scenarios/library")[1]

    @app.get("/api/golden")
    async def golden() -> Dict[str, Any]:
        return _dispatch_get("/api/golden")[1]

    @app.post("/api/{path:path}")
    async def post_dispatch(path: str, request: Request) -> Dict[str, Any]:
        raw = await request.body()
        if len(raw) > MAX_BODY_BYTES:
            raise ValueError("Request payload exceeds maximum limit.")
        body: Dict[str, Any] = {}
        if raw:
            try:
                parsed = json.loads(raw)
            except Exception as exc:
                raise ValueError("Invalid JSON body.") from exc
            if not isinstance(parsed, dict):
                raise ValueError("JSON body must be an object.")
            body = parsed
        return _dispatch_post(f"/api/{path}", body)

    @app.get("/{path:path}")
    async def unknown_get(path: str) -> JSONResponse:
        return JSONResponse(status_code=404, content={"error": f"Unknown GET endpoint: /{path}"})


def main() -> None:
    parser = argparse.ArgumentParser(description="AeroTurn Python Simulation & Optimization Backend")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PYTHON_BACKEND_PORT", "8001")))
    args = parser.parse_args()

    if _HAS_FASTAPI:
        try:
            import uvicorn

            uvicorn.run(app, host=args.host, port=args.port, log_level="info")
            return
        except ImportError:
            pass

    server = ThreadingHTTPServer((args.host, args.port), AeroTurnRequestHandler)
    print(f"AeroTurn Python backend listening on http://{args.host}:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
