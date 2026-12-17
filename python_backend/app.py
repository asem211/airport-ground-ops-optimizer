from __future__ import annotations

import argparse
import logging
import os
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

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
LOGGER = logging.getLogger("aeroturn.backend")

app = FastAPI(title="AeroTurn Ground Ops Optimizer", version="2.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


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


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(_: Request, exc: RequestValidationError) -> JSONResponse:
    return JSONResponse(status_code=400, content={"error": "Invalid request payload.", "detail": exc.errors()})


@app.exception_handler(ValueError)
async def value_error_handler(_: Request, exc: ValueError) -> JSONResponse:
    return JSONResponse(status_code=400, content={"error": str(exc)})


@app.exception_handler(RuntimeError)
async def runtime_error_handler(_: Request, exc: RuntimeError) -> JSONResponse:
    status = 503 if "GEMINI_API_KEY" in str(exc) else 502
    return JSONResponse(status_code=status, content={"error": str(exc)})


@app.exception_handler(KeyError)
async def unknown_post_handler(_: Request, exc: KeyError) -> JSONResponse:
    return JSONResponse(status_code=404, content={"error": f"Unknown POST endpoint: {str(exc.args[0])}"})


@app.exception_handler(Exception)
async def internal_error_handler(_: Request, exc: Exception) -> JSONResponse:
    LOGGER.exception("Unhandled backend error")
    return JSONResponse(status_code=500, content={"error": "Internal simulation backend error."})


@app.get("/api/health")
async def health() -> Dict[str, Any]:
    return {
        "ok": True,
        "backend": "python",
        "aiConfigured": is_ai_configured(),
        "aircraftCount": len(AIRCRAFT_SPECS),
        "airportCount": len(AIRPORT_PRESETS),
    }


@app.get("/api/airports")
async def airports() -> Dict[str, Any]:
    return {
        "airports": AIRPORT_PRESETS,
        "aircraftSpecs": AIRCRAFT_SPECS,
        "wakeSeparationSec": WAKE_SEPARATION_SEC,
    }


@app.get("/api/scenarios/presets")
async def scenario_presets() -> Dict[str, Any]:
    return {"presets": SCENARIO_PRESETS}


@app.get("/api/scenarios/library")
async def scenario_library() -> Dict[str, Any]:
    return {"items": PRELOADED_SAVED_SCENARIOS}


@app.get("/api/golden")
async def golden() -> Dict[str, Any]:
    return {"results": run_golden_suite()}


@app.post("/api/{path:path}")
async def post_dispatch(path: str, request: Request) -> Dict[str, Any]:
    raw = await request.body()
    if len(raw) > MAX_BODY_BYTES:
        raise ValueError("Request payload exceeds maximum limit.")
    body: Dict[str, Any] = {}
    if raw:
        try:
            import json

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
    parser = argparse.ArgumentParser(description="AeroTurn FastAPI Simulation & Optimization Backend")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PYTHON_BACKEND_PORT", "8001")))
    args = parser.parse_args()

    import uvicorn

    uvicorn.run(app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
