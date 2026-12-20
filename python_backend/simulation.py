from __future__ import annotations

import math
import time
from typing import Any, Dict, List, Optional, Tuple

from .airports import EDDM_AIRPORT, shortest_taxi_path
from .gate_solver import solve_gate_assignments
from .ml_predictor import get_ml_congestion_model
from .models import (
    AIRCRAFT_SPECS,
    WAKE_SEPARATION_SEC,
    canvas_bearing_deg,
    compass_to_canvas_heading,
    create_rng,
    get_aircraft_spec,
    haversine_m,
    offset_latlon,
    true_bearing_deg,
    xy_to_latlon,
)
from .runway_sequencer import sequence_departures
from .sipp_router import ReservationTable, plan_sipp_route
from .validator import validate_plan
from .weather import build_weather_field

FROZEN_HORIZON_SEC = 900
ROLLING_WORKLOAD_CAP_K = 3

SCENARIO_PRESETS: List[Dict[str, Any]] = [
    {
        "id": "normal_day",
        "name": "Normal Hub Operations",
        "description": "Balanced 24-flight arrival and departure stream with minor stochastic inbound variance.",
        "defaultSeed": 101,
        "windDirectionDeg": 270,
        "flightCount": 24,
        "delayRatePct": 12,
        "closedRunwayId": "",
    },
    {
        "id": "peak_bank",
        "name": "Peak Hub Bank",
        "description": "High-density 36-flight connecting waves creating stand neighbor caps and wake-vortex queues.",
        "defaultSeed": 204,
        "windDirectionDeg": 265,
        "flightCount": 36,
        "delayRatePct": 18,
        "closedRunwayId": "",
    },
    {
        "id": "storm_bank",
        "name": "Storm Bank Cascading Delays",
        "description": "36 flights with severe long-tailed inbound delays triggering rolling-horizon replanning.",
        "defaultSeed": 309,
        "windDirectionDeg": 280,
        "flightCount": 36,
        "delayRatePct": 42,
        "closedRunwayId": "",
    },
    {
        "id": "runway_closure",
        "name": "Single-Runway Closure",
        "description": "Primary runway closed mid-bank forcing single-runway arrival/departure interleaving.",
        "defaultSeed": 415,
        "windDirectionDeg": 275,
        "flightCount": 28,
        "delayRatePct": 20,
        "closedRunwayId": "26R",
    },
    {
        "id": "overnight_towing",
        "name": "Overnight Layover & Remote Tow",
        "description": "Multi-hour layovers where optimizer schedules remote-stand tow-outs to free contact gates.",
        "defaultSeed": 522,
        "windDirectionDeg": 260,
        "flightCount": 24,
        "delayRatePct": 10,
        "closedRunwayId": "",
    },
]


def generate_flights_for_preset(
    preset_id: str,
    seed: int,
    flight_count: int,
    delay_rate_pct: float,
) -> List[Dict[str, Any]]:
    rng = create_rng(seed)
    airlines_schengen = ["DLH", "EWG", "AFR", "KLM", "AUA", "SWR"]
    airlines_long_haul = ["DLH", "BAW", "UAL", "UAE", "SIA"]
    narrow_types = ["A320", "B737", "A321"]
    wide_types = ["A330", "B787", "A380"]

    flights: List[Dict[str, Any]] = []
    base_horizon_sec = 36000 if preset_id == "overnight_towing" else 10800

    for i in range(flight_count):
        is_long_haul = rng() < (0.34 if preset_id == "peak_bank" else 0.25)
        schengen = (not is_long_haul) and (rng() < 0.78)
        airline_pool = airlines_schengen if schengen else airlines_long_haul
        airline = airline_pool[int(rng() * len(airline_pool))]
        if is_long_haul:
            aircraft_type = wide_types[2 if rng() < 0.16 else int(rng() * 2)]
        else:
            aircraft_type = narrow_types[int(rng() * len(narrow_types))]
        if aircraft_type == "A380" and airline not in ("UAE", "DLH", "SIA"):
            aircraft_type = "B787"
        spec = AIRCRAFT_SPECS[aircraft_type]

        if preset_id in ("peak_bank", "storm_bank"):
            wave = i % 3
            wave_center = 900 + wave * 2800
            arr_time = max(120, int(round(wave_center + (rng() - 0.5) * 1400)))
        else:
            denom = max(1, flight_count - 1)
            arr_time = int(round(180 + (i / denom) * (base_horizon_sec * 0.65) + (rng() - 0.5) * 300))

        is_overnight = preset_id == "overnight_towing" and i % 4 == 0
        slack_sec = 14400 + int(round(rng() * 7200)) if is_overnight else int(round(420 + rng() * 900))
        dep_time = arr_time + int(spec["minTurnaroundSec"]) + slack_sec

        inbound_delay_sec = 0
        if rng() * 100 < delay_rate_pct:
            tail = rng() ** 2
            inbound_delay_sec = int(round(240 + tail * (2400 if preset_id == "storm_bank" else 1200)))

        flights.append(
            {
                "id": f"FLT_{str(i + 1).zfill(3)}",
                "callsign": f"{airline}{104 + i * 3}",
                "airline": airline,
                "aircraftType": aircraft_type,
                "schengen": schengen,
                "isOvernightLayover": is_overnight,
                "scheduledArrivalSec": arr_time,
                "scheduledDepartureSec": dep_time,
                "inboundDelaySec": inbound_delay_sec,
            }
        )

    flights.sort(key=lambda f: f["scheduledArrivalSec"])
    return flights


def build_scenario_config(
    preset_id: str,
    overrides: Optional[Dict[str, Any]] = None,
    airport: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    ov = overrides or {}
    preset = next((p for p in SCENARIO_PRESETS if p["id"] == preset_id), SCENARIO_PRESETS[0])
    seed = int(ov.get("seed") if ov.get("seed") is not None else preset["defaultSeed"])
    flight_count = int(ov.get("flightCount") if ov.get("flightCount") is not None else preset["flightCount"])
    delay_rate_pct = float(ov.get("delayRatePct") if ov.get("delayRatePct") is not None else preset["delayRatePct"])
    wind_dir = float(ov.get("windDirectionDeg") if ov.get("windDirectionDeg") is not None else preset["windDirectionDeg"])
    closed_rwy = str(ov.get("closedRunwayId") if ov.get("closedRunwayId") is not None else preset["closedRunwayId"])

    if airport and closed_rwy:
        rwy_ids = [r["id"] for r in airport.get("runways", [])]
        if rwy_ids and closed_rwy not in rwy_ids:
            closed_rwy = rwy_ids[0]

    flights = generate_flights_for_preset(preset["id"], seed, flight_count, delay_rate_pct)
    disruptions: List[Dict[str, Any]] = []
    if closed_rwy:
        disruptions.append(
            {
                "id": f"DIS_RWY_{closed_rwy}",
                "kind": "RUNWAY_CLOSURE",
                "triggerSec": 1200,
                "durationSec": 4200,
                "targetRunwayId": closed_rwy,
                "description": f"Runway {closed_rwy} closed for FOD/weather inspection (20m - 90m).",
            }
        )
    if preset["id"] == "storm_bank":
        disruptions.append(
            {
                "id": "DIS_STORM_WAVE",
                "kind": "DELAY_WAVE",
                "triggerSec": 1800,
                "durationSec": 3600,
                "delayAddedSec": 1200,
                "affectedRatio": 0.25,
                "description": "Convective cell arrival holding wave (+20m on 25% of inbound bank).",
            }
        )

    return {
        "id": preset["id"],
        "name": ov.get("name") or preset["name"],
        "description": ov.get("description") or preset["description"],
        "airportId": airport["id"] if airport else None,
        "seed": seed,
        "windDirectionDeg": wind_dir,
        "flightCount": flight_count,
        "delayRatePct": delay_rate_pct,
        "closedRunwayId": closed_rwy,
        "flights": flights,
        "disruptions": disruptions,
    }


def _node_latlon(anchor: Optional[Dict[str, Any]], node: Dict[str, Any]) -> Tuple[float, float]:
    if node.get("lat") is not None and node.get("lon") is not None:
        return float(node["lat"]), float(node["lon"])
    return xy_to_latlon(anchor, float(node["x"]), float(node["y"]))


def _geo_canvas_heading(
    anchor: Optional[Dict[str, Any]],
    a: Dict[str, Any],
    b: Dict[str, Any],
    fallback: float = 0.0,
) -> float:
    lat1, lon1 = _node_latlon(anchor, a)
    lat2, lon2 = _node_latlon(anchor, b)
    if abs(lat1 - lat2) < 1e-8 and abs(lon1 - lon2) < 1e-8:
        b2 = canvas_bearing_deg(float(a["x"]), float(a["y"]), float(b["x"]), float(b["y"]))
        return b2 if b2 > 0 else fallback
    compass = true_bearing_deg(lat1, lon1, lat2, lon2)
    return round(compass_to_canvas_heading(compass), 2)


def _sample_point(
    anchor: Optional[Dict[str, Any]],
    time_sec: int,
    node_id: str,
    x: float,
    y: float,
    lat: float,
    lon: float,
    alt_ft: float,
    speed_kt: int,
    heading_deg: float,
    state: str,
) -> Dict[str, Any]:
    return {
        "timeSec": int(time_sec),
        "nodeId": node_id,
        "x": round(x, 2),
        "y": round(y, 2),
        "lat": round(lat, 7),
        "lon": round(lon, 7),
        "altitudeFt": int(round(alt_ft)),
        "speedKt": int(round(speed_kt)),
        "headingDeg": round(heading_deg % 360.0, 2),
        "state": state,
    }


def _build_flight_samples(
    airport: Dict[str, Any],
    inbound_nodes: List[str],
    inbound_times: List[int],
    outbound_nodes: List[str],
    outbound_times: List[int],
    arr_rwy_id: str,
    dep_rwy_id: str,
    stand_node_id: str,
    stand_start_sec: int,
    stand_end_sec: int,
    tsat_sec: int,
    ttot_sec: int,
    pushback_dur_sec: int,
    is_remote: bool,
    tow_out_sec: Optional[int],
    tow_back_sec: Optional[int],
) -> List[Dict[str, Any]]:
    anchor = airport.get("geoAnchor")
    nodes = airport.get("nodes", [])
    node_map = {n["id"]: n for n in nodes}
    runways = airport.get("runways", [])
    arr_rwy = next((r for r in runways if r["id"] == arr_rwy_id), runways[0])
    dep_rwy = next((r for r in runways if r["id"] == dep_rwy_id), runways[0])

    app_node = node_map.get(arr_rwy["approachNodeId"], nodes[0])
    thr_arr_node = node_map.get(arr_rwy["thresholdNodeId"], nodes[0])
    first_taxi_node = node_map.get(inbound_nodes[0], thr_arr_node)
    stand_node = node_map.get(stand_node_id, nodes[0])
    dep_hold_node = node_map.get(dep_rwy["holdingPointNodeId"], stand_node)
    dep_thr_node = node_map.get(dep_rwy["thresholdNodeId"], dep_hold_node)
    dep_exits = dep_rwy.get("exitNodeIds") or []
    dep_end_id = dep_rwy.get("endNodeId") or (dep_exits[-1] if dep_exits else dep_rwy["thresholdNodeId"])
    dep_end_node = node_map.get(dep_end_id, dep_thr_node)
    climb_node = node_map.get(dep_rwy["climboutNodeId"], dep_end_node)

    arr_hdg = _geo_canvas_heading(
        anchor, app_node, thr_arr_node, compass_to_canvas_heading(float(arr_rwy.get("headingDeg", 270)))
    )
    dep_hdg = _geo_canvas_heading(
        anchor, dep_thr_node, climb_node, compass_to_canvas_heading(float(dep_rwy.get("headingDeg", 270)))
    )

    samples: List[Dict[str, Any]] = []
    t_touchdown = inbound_times[0] - 25
    t_app_start = t_touchdown - 75
    field_elev = float(airport.get("fieldElevationFt", 350))

    app_lat, app_lon = _node_latlon(anchor, app_node)
    thr_arr_lat, thr_arr_lon = _node_latlon(anchor, thr_arr_node)
    ft_lat, ft_lon = _node_latlon(anchor, first_taxi_node)
    st_lat, st_lon = _node_latlon(anchor, stand_node)

    samples.append(
        _sample_point(
            anchor,
            t_app_start,
            app_node["id"],
            app_node["x"],
            app_node["y"],
            app_lat,
            app_lon,
            app_node.get("elevationFt", field_elev + 1400),
            148,
            arr_hdg,
            "AIRBORNE_APPROACH",
        )
    )
    samples.append(
        _sample_point(
            anchor,
            t_touchdown,
            thr_arr_node["id"],
            thr_arr_node["x"],
            thr_arr_node["y"],
            thr_arr_lat,
            thr_arr_lon,
            field_elev,
            125,
            arr_hdg,
            "LANDED",
        )
    )
    samples.append(
        _sample_point(
            anchor,
            inbound_times[0],
            first_taxi_node["id"],
            first_taxi_node["x"],
            first_taxi_node["y"],
            ft_lat,
            ft_lon,
            field_elev,
            24,
            _geo_canvas_heading(anchor, thr_arr_node, first_taxi_node, arr_hdg),
            "TAXI_IN",
        )
    )

    for i in range(1, len(inbound_nodes)):
        prev = node_map[inbound_nodes[i - 1]]
        cur = node_map[inbound_nodes[i]]
        clat, clon = _node_latlon(anchor, cur)
        is_last = i == len(inbound_nodes) - 1
        samples.append(
            _sample_point(
                anchor,
                inbound_times[i],
                cur["id"],
                cur["x"],
                cur["y"],
                clat,
                clon,
                field_elev,
                8 if is_last else 19,
                _geo_canvas_heading(anchor, prev, cur, arr_hdg),
                "ON_BLOCK" if is_last else "TAXI_IN",
            )
        )

    turn_mid = int(round((stand_start_sec + stand_end_sec) / 2))
    samples.append(
        _sample_point(
            anchor, stand_start_sec + 15, stand_node_id, stand_node["x"], stand_node["y"], st_lat, st_lon, field_elev, 0, 180.0, "TURNAROUND"
        )
    )
    if is_remote and tow_out_sec is not None and tow_back_sec is not None:
        samples.append(
            _sample_point(
                anchor, tow_out_sec, stand_node_id, stand_node["x"], stand_node["y"], st_lat, st_lon, field_elev, 0, 180.0, "TURNAROUND"
            )
        )
    else:
        samples.append(
            _sample_point(
                anchor,
                max(stand_start_sec + 30, turn_mid),
                stand_node_id,
                stand_node["x"],
                stand_node["y"],
                st_lat,
                st_lon,
                field_elev,
                0,
                180.0,
                "TURNAROUND",
            )
        )

    samples.append(
        _sample_point(
            anchor, max(stand_start_sec + 60, tsat_sec), stand_node_id, stand_node["x"], stand_node["y"], st_lat, st_lon, field_elev, 0, 180.0, "READY"
        )
    )

    push_end = outbound_times[0]
    push_start = max(tsat_sec, push_end - pushback_dur_sec)
    first_out_next = node_map.get(outbound_nodes[1] if len(outbound_nodes) > 1 else outbound_nodes[0], stand_node)
    fon_lat, fon_lon = _node_latlon(anchor, first_out_next)
    mid_x = (stand_node["x"] + first_out_next["x"]) / 2.0
    mid_y = (stand_node["y"] + first_out_next["y"]) / 2.0
    mid_lat = (st_lat + fon_lat) / 2.0
    mid_lon = (st_lon + fon_lon) / 2.0

    samples.append(
        _sample_point(anchor, push_start, stand_node_id, stand_node["x"], stand_node["y"], st_lat, st_lon, field_elev, 4, 180.0, "PUSHBACK")
    )
    samples.append(
        _sample_point(
            anchor,
            push_end,
            first_out_next["id"],
            mid_x,
            mid_y,
            mid_lat,
            mid_lon,
            field_elev,
            6,
            _geo_canvas_heading(anchor, stand_node, first_out_next, dep_hdg),
            "TAXI_OUT",
        )
    )

    for i in range(1, len(outbound_nodes)):
        prev = node_map[outbound_nodes[i - 1]]
        cur = node_map[outbound_nodes[i]]
        plat, plon = _node_latlon(anchor, prev)
        clat, clon = _node_latlon(anchor, cur)
        dt = outbound_times[i] - outbound_times[i - 1]
        dist_m = haversine_m(plat, plon, clat, clon)
        spd_kt = min(25, int(round((dist_m / dt) * 1.94384))) if dt > 0 else 18
        is_hold = cur["id"] == dep_hold_node["id"] and (ttot_sec - outbound_times[i]) > 35
        samples.append(
            _sample_point(
                anchor,
                outbound_times[i],
                cur["id"],
                cur["x"],
                cur["y"],
                clat,
                clon,
                field_elev,
                0 if is_hold else max(8, spd_kt),
                _geo_canvas_heading(anchor, prev, cur, dep_hdg),
                "HOLDING" if is_hold else "TAXI_OUT",
            )
        )

    dh_lat, dh_lon = _node_latlon(anchor, dep_hold_node)
    dt_lat, dt_lon = _node_latlon(anchor, dep_thr_node)
    de_lat, de_lon = _node_latlon(anchor, dep_end_node)
    cb_lat, cb_lon = _node_latlon(anchor, climb_node)

    hold_until = max(outbound_times[-1], ttot_sec - 25)
    samples.append(
        _sample_point(anchor, hold_until, dep_hold_node["id"], dep_hold_node["x"], dep_hold_node["y"], dh_lat, dh_lon, field_elev, 0, dep_hdg, "HOLDING")
    )
    samples.append(
        _sample_point(anchor, ttot_sec - 8, dep_thr_node["id"], dep_thr_node["x"], dep_thr_node["y"], dt_lat, dt_lon, field_elev, 12, dep_hdg, "LINEUP")
    )
    samples.append(
        _sample_point(anchor, ttot_sec, dep_thr_node["id"], dep_thr_node["x"], dep_thr_node["y"], dt_lat, dt_lon, field_elev, 65, dep_hdg, "TAKEOFF")
    )
    samples.append(
        _sample_point(anchor, ttot_sec + 25, dep_end_node["id"], dep_end_node["x"], dep_end_node["y"], de_lat, de_lon, field_elev + 350, 155, dep_hdg, "CLIMBOUT")
    )
    samples.append(
        _sample_point(anchor, ttot_sec + 65, climb_node["id"], climb_node["x"], climb_node["y"], cb_lat, cb_lon, climb_node.get("elevationFt", field_elev + 1500), 215, dep_hdg, "COMPLETED")
    )

    for i in range(1, len(samples)):
        if samples[i]["timeSec"] <= samples[i - 1]["timeSec"]:
            samples[i]["timeSec"] = samples[i - 1]["timeSec"] + 1
    return samples


def _terminal_center_xy(term: Dict[str, Any]) -> Tuple[float, float]:
    poly = term.get("polygonXy") or []
    if poly:
        sx = sum(p[0] for p in poly) / len(poly)
        sy = sum(p[1] for p in poly) / len(poly)
        return sx, sy
    return float(term.get("x", 0.0)) + float(term.get("width", 0.0)) / 2.0, float(term.get("y", 0.0)) + float(term.get("height", 0.0)) / 2.0


def _compute_terminal_metrics(
    airport: Dict[str, Any],
    planned_flights: List[Dict[str, Any]],
    sim_start_sec: int,
    sim_end_sec: int,
) -> List[Dict[str, Any]]:
    terminals = airport.get("terminals", [])
    stands = airport.get("stands", [])
    node_map = {n["id"]: n for n in airport.get("nodes", [])}
    anchor = airport.get("geoAnchor") or {}
    scale = float(anchor.get("scaleMetersPerUnit") or 2.35)

    # Map each stand to its owning terminal building (exact prefix match or nearest centroid)
    term_stands: Dict[str, List[Dict[str, Any]]] = {t["id"]: [] for t in terminals}
    for st in stands:
        st_term = str(st.get("terminal") or "")
        if st_term == "REMOTE" and st.get("kind") == "REMOTE":
            continue
        matched_ids = [
            t["id"]
            for t in terminals
            if t["id"] == st_term or (st_term and t["id"].startswith(f"{st_term}_"))
        ]
        if len(matched_ids) == 1:
            term_stands[matched_ids[0]].append(st)
        elif terminals:
            # Split halls (e.g. LFPG T2_AB / T2_EFG) or custom airports -> nearest building centroid
            pool = [t for t in terminals if t["id"] in matched_ids] if matched_ids else terminals
            sn = node_map.get(st.get("nodeId", ""))
            sx, sy = (float(sn["x"]), float(sn["y"])) if sn else (0.0, 0.0)
            nearest = min(
                pool,
                key=lambda t: (sx - _terminal_center_xy(t)[0]) ** 2 + (sy - _terminal_center_xy(t)[1]) ** 2,
            )
            term_stands[nearest["id"]].append(st)

    span = max(1, sim_end_sec - sim_start_sec)
    buckets = 24
    bucket_times = [int(round(sim_start_sec + (span * i) / max(1, buckets - 1))) for i in range(buckets)]

    results: List[Dict[str, Any]] = []
    for t in terminals:
        tid = t["id"]
        assigned_stands = term_stands.get(tid, [])
        stand_id_set = {s["id"] for s in assigned_stands}
        cap = len(assigned_stands)
        t_flights = [f for f in planned_flights if f["standId"] in stand_id_set]

        # Footprint area in m² (approximate from architectural parts or bounding box)
        parts = t.get("architecturalParts") or []
        area_units = 0.0
        if parts:
            for pt in parts:
                poly = pt.get("polygonXy") or []
                if len(poly) >= 3:
                    acc = 0.0
                    for i in range(len(poly)):
                        x1, y1 = poly[i]
                        x2, y2 = poly[(i + 1) % len(poly)]
                        acc += x1 * y2 - x2 * y1
                    area_units += abs(acc) * 0.5
        else:
            area_units = float(t.get("width", 100.0)) * float(t.get("height", 60.0))
        footprint_m2 = int(round(area_units * scale * scale))

        total_occ_sec = sum(max(0, int(f["standEndSec"]) - int(f["standStartSec"])) for f in t_flights)
        avg_dwell_min = round((total_occ_sec / 60.0) / max(1, len(t_flights)), 1) if t_flights else 0.0
        avg_util_pct = round(min(100.0, (total_occ_sec / max(1, cap * span)) * 100.0), 1) if cap > 0 else 0.0

        timeline_pct: List[float] = []
        peak_occ = 0
        for bt in bucket_times:
            occ = sum(1 for f in t_flights if f["standStartSec"] <= bt <= f["standEndSec"])
            if occ > peak_occ:
                peak_occ = occ
            pct = round(min(100.0, (occ / cap) * 100.0), 1) if cap > 0 else 0.0
            timeline_pct.append(pct)
        peak_util_pct = round(min(100.0, (peak_occ / cap) * 100.0), 1) if cap > 0 else 0.0

        results.append(
            {
                "terminalId": tid,
                "label": t.get("label", tid),
                "schengen": bool(t.get("schengen", True)),
                "shape": t.get("shape", "RECT"),
                "partsCount": max(1, len(parts)),
                "standIds": [s["id"] for s in assigned_stands],
                "contactCount": sum(1 for s in assigned_stands if s.get("kind") == "CONTACT"),
                "remoteCount": sum(1 for s in assigned_stands if s.get("kind") == "REMOTE"),
                "footprintAreaM2": footprint_m2,
                "totalFlights": len(t_flights),
                "inboundCount": sum(1 for f in t_flights if f["aibtSec"] >= sim_start_sec),
                "outboundCount": sum(1 for f in t_flights if f["aobtSec"] <= sim_end_sec),
                "avgDwellMin": avg_dwell_min,
                "peakOccupancy": peak_occ,
                "peakUtilizationPct": peak_util_pct,
                "avgUtilizationPct": avg_util_pct,
                "timelineTimesSec": bucket_times,
                "timelinePct": timeline_pct,
            }
        )
    return results


def _build_ground_vehicles(
    airport: Dict[str, Any],
    planned_flights: List[Dict[str, Any]],
) -> Tuple[List[Dict[str, Any]], int]:
    """Route ground service vehicles along dedicated service roads and enforce aircraft priority yielding."""
    anchor = airport.get("geoAnchor")
    nodes = airport.get("nodes", [])
    node_map = {n["id"]: n for n in nodes}
    stand_map = {s["id"]: s for s in airport.get("stands", [])}
    depot = node_map.get("SVC_DEPOT") or next((n for n in nodes if n["kind"] == "SERVICE_NODE"), nodes[0])
    d_lat, d_lon = _node_latlon(anchor, depot)

    # Pre-index active taxiing/pushback aircraft samples for priority yield checks
    ac_windows: List[Tuple[int, float, float, str]] = []
    for pf in planned_flights:
        cs = pf["callsign"]
        for s in pf.get("samples", []):
            if s.get("state") in ("TAXI_IN", "TAXI_OUT", "PUSHBACK", "LINEUP", "HOLDING"):
                ac_windows.append((int(s["timeSec"]), float(s["x"]), float(s["y"]), cs))

    has_service_roads = any(bool(e.get("isServiceRoad")) for e in airport.get("edges", []))
    route_cache: Dict[Tuple[str, str], List[str]] = {}

    def get_svc_path(src_id: str, dst_id: str) -> List[str]:
        if not has_service_roads or src_id == dst_id:
            return [src_id, dst_id] if src_id != dst_id else [src_id]
        key = (src_id, dst_id)
        if key not in route_cache:
            res = shortest_taxi_path(airport, src_id, dst_id, "C", speed_override_mps=8.5, service_roads_only=True)
            route_cache[key] = res["nodeIds"] if res and res.get("nodeIds") else [src_id, dst_id]
        return route_cache[key]

    def find_yield_conflict(t_sec: int, x: float, y: float) -> Optional[str]:
        # Aircraft always have right-of-way over ground service vehicles within ~42 schematic units (~95m)
        for at, ax, ay, cs in ac_windows:
            if abs(at - t_sec) <= 18:
                if (ax - x) ** 2 + (ay - y) ** 2 <= 42.0 * 42.0:
                    return cs
        return None

    yield_events = 0
    vehicles: List[Dict[str, Any]] = []

    def veh_pt(
        t: int,
        x: float,
        y: float,
        lat: float,
        lon: float,
        hdg: float,
        active: bool,
        yielding: bool = False,
        yield_to: Optional[str] = None,
    ) -> Dict[str, Any]:
        pt: Dict[str, Any] = {
            "timeSec": int(t),
            "x": round(x, 2),
            "y": round(y, 2),
            "lat": round(lat, 7),
            "lon": round(lon, 7),
            "headingDeg": round(hdg, 1),
            "active": active,
        }
        if yielding:
            pt["yielding"] = True
            if yield_to:
                pt["yieldToCallsign"] = yield_to
        return pt

    def emit_route_leg(
        samples: List[Dict[str, Any]],
        node_ids: List[str],
        start_t: int,
        speed_mps: float,
        active: bool,
        lateral_offset_m: float = 0.0,
    ) -> int:
        nonlocal yield_events
        t_cursor = start_t
        for i, nid in enumerate(node_ids):
            nd = node_map.get(nid, depot)
            la, lo = _node_latlon(anchor, nd)
            if lateral_offset_m:
                la, lo = offset_latlon(la, lo, lateral_offset_m, 0.0)
            px = float(nd["x"]) + (lateral_offset_m / 2.4)
            py = float(nd["y"])
            hdg = 0.0
            if i + 1 < len(node_ids):
                nxt = node_map.get(node_ids[i + 1], nd)
                hdg = canvas_bearing_deg(nd["x"], nd["y"], nxt["x"], nxt["y"])
            elif i > 0:
                prv = node_map.get(node_ids[i - 1], nd)
                hdg = canvas_bearing_deg(prv["x"], prv["y"], nd["x"], nd["y"])

            if i > 0:
                prv = node_map.get(node_ids[i - 1], nd)
                p_la, p_lo = _node_latlon(anchor, prv)
                dist_m = max(25.0, haversine_m(p_la, p_lo, la, lo))
                dt = max(6, int(round(dist_m / max(4.0, speed_mps))))
                t_cursor += dt

            yield_cs = find_yield_conflict(t_cursor, px, py) if active and i > 0 and i < len(node_ids) - 1 else None
            if yield_cs:
                yield_events += 1
                samples.append(veh_pt(t_cursor, px, py, la, lo, hdg, active, yielding=True, yield_to=yield_cs))
                t_cursor += 16
                samples.append(veh_pt(t_cursor, px, py, la, lo, hdg, active, yielding=True, yield_to=yield_cs))
            else:
                samples.append(veh_pt(t_cursor, px, py, la, lo, hdg, active))
        return t_cursor

    for idx, pf in enumerate(planned_flights):
        stand_node_id = stand_map.get(pf["standId"], {}).get("nodeId", f"STAND_{pf['standId']}")
        stand_node = node_map.get(stand_node_id, depot)
        s_lat, s_lon = _node_latlon(anchor, stand_node)
        is_tow = bool(pf["isRemote"])

        to_stand = get_svc_path(depot["id"], stand_node_id)
        to_depot = list(reversed(to_stand))

        # 1) Pushback / Tow Tug routed strictly on service roads
        tug_samples: List[Dict[str, Any]] = []
        tug_depart = max(0, pf["aobtSec"] - 280)
        emit_route_leg(tug_samples, to_stand, tug_depart, 8.5, active=True)
        pb_end_t = max(tug_samples[-1]["timeSec"] + 15, pf["aobtSec"])
        lat2, lon2 = offset_latlon(s_lat, s_lon, 0.0, 26.0)
        tug_samples.append(veh_pt(pb_end_t, stand_node["x"], stand_node["y"] - 10, lat2, lon2, 180.0, True))
        emit_route_leg(tug_samples, to_depot, pb_end_t + 35, 8.5, active=True)
        tug_samples.append(veh_pt(tug_samples[-1]["timeSec"] + 10, depot["x"], depot["y"], d_lat, d_lon, 270.0, False))

        vehicles.append(
            {
                "id": f"VEH_TUG_{pf['flightId']}",
                "type": "TOW_TUG" if is_tow else "PUSHBACK_TUG",
                "label": f"{'TOW' if is_tow else 'TUG'}-{idx + 1}",
                "assignedFlightId": pf["flightId"],
                "serviceRoadRouted": has_service_roads,
                "samples": tug_samples,
            }
        )

        # 2) Fuel Truck routed on service roads
        fuel_in = pf["standStartSec"] + 120
        fuel_out = min(pf["standEndSec"] - 180, fuel_in + 900)
        if fuel_out > fuel_in + 60:
            fuel_samples: List[Dict[str, Any]] = []
            emit_route_leg(fuel_samples, to_stand, max(0, fuel_in - 160), 7.5, active=True, lateral_offset_m=8.0)
            sf_lat, sf_lon = offset_latlon(s_lat, s_lon, 18.0, -10.0)
            hold_start = max(fuel_samples[-1]["timeSec"] + 5, fuel_in)
            hold_end = max(hold_start + 30, fuel_out)
            fuel_samples.append(veh_pt(hold_start, stand_node["x"] + 8, stand_node["y"] + 4, sf_lat, sf_lon, 0.0, True))
            fuel_samples.append(veh_pt(hold_end, stand_node["x"] + 8, stand_node["y"] + 4, sf_lat, sf_lon, 0.0, True))
            emit_route_leg(fuel_samples, to_depot, hold_end + 15, 7.5, active=True, lateral_offset_m=8.0)
            fuel_samples.append(veh_pt(fuel_samples[-1]["timeSec"] + 10, depot["x"] + 3, depot["y"], d_lat, d_lon, 180.0, False))
            vehicles.append(
                {
                    "id": f"VEH_FUEL_{pf['flightId']}",
                    "type": "FUEL_TRUCK",
                    "label": f"FUEL-{idx + 1}",
                    "assignedFlightId": pf["flightId"],
                    "serviceRoadRouted": has_service_roads,
                    "samples": fuel_samples,
                }
            )

        # 3) Passenger Bus for Remote Stands
        if pf["isRemote"]:
            bus_samples: List[Dict[str, Any]] = []
            emit_route_leg(bus_samples, to_stand, max(0, pf["standStartSec"] - 60), 9.0, active=True, lateral_offset_m=-8.0)
            emit_route_leg(bus_samples, to_depot, bus_samples[-1]["timeSec"] + 90, 9.0, active=True, lateral_offset_m=-8.0)
            bus_dep_start = max(bus_samples[-1]["timeSec"] + 20, pf["standEndSec"] - 420)
            emit_route_leg(bus_samples, to_stand, bus_dep_start, 9.0, active=True, lateral_offset_m=-8.0)
            emit_route_leg(bus_samples, to_depot, bus_samples[-1]["timeSec"] + 80, 9.0, active=True, lateral_offset_m=-8.0)
            bus_samples.append(veh_pt(bus_samples[-1]["timeSec"] + 10, depot["x"], depot["y"], d_lat, d_lon, 180.0, False))
            vehicles.append(
                {
                    "id": f"VEH_BUS_{pf['flightId']}",
                    "type": "PAX_BUS",
                    "label": f"BUS-{idx + 1}",
                    "assignedFlightId": pf["flightId"],
                    "serviceRoadRouted": has_service_roads,
                    "samples": bus_samples,
                }
            )

    return vehicles, yield_events


def run_simulation(
    scenario: Dict[str, Any],
    mode: str,
    airport: Optional[Dict[str, Any]] = None,
    previous_result: Optional[Dict[str, Any]] = None,
    replan_at_sec: Optional[int] = None,
    overrides: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    t0 = time.perf_counter()
    apt = airport or EDDM_AIRPORT
    ov = overrides or {}
    wind_deg = float(scenario.get("windDirectionDeg", 270))
    active_flow = "WEST_FLOW" if 180 <= wind_deg <= 360 else "EAST_FLOW"
    closed_rwy_id = str(scenario.get("closedRunwayId") or "")
    disruptions = scenario.get("disruptions", [])

    # Apply scenario-level disruptions
    flights_with_disruptions: List[Dict[str, Any]] = []
    for idx, f in enumerate(scenario.get("flights", [])):
        added_arr = 0
        added_dep = 0
        for d in disruptions:
            kind = d.get("kind")
            trig = int(d.get("triggerSec", 0))
            dur = int(d.get("durationSec", 0))
            if kind == "DELAY_WAVE" and trig <= f["scheduledArrivalSec"] <= trig + dur * 2:
                mod = max(1, int(round(1.0 / max(0.1, float(d.get("affectedRatio", 0.25))))))
                if idx % mod == 0:
                    added_arr += int(d.get("delayAddedSec", 900))
            elif (
                not ov.get("ignoreRateDisruptions")
                and kind == "RATE_REDUCTION"
                and trig <= f["scheduledDepartureSec"] <= trig + dur
            ):
                penalty_scale = 1.0 - min(0.95, max(0.3, float(d.get("rateMultiplier", 0.7))))
                added_dep += int(round(dur * penalty_scale * 0.45))

        fc = dict(f)
        fc["inboundDelaySec"] = int(f.get("inboundDelaySec", 0)) + added_arr
        fc["scheduledDepartureSec"] = int(f["scheduledDepartureSec"]) + added_dep
        flights_with_disruptions.append(fc)

    # Frozen horizon determination
    prev_stand_by_flight: Dict[str, str] = {}
    frozen_flight_ids: set[str] = set()
    if previous_result and replan_at_sec is not None:
        for pf in previous_result.get("flights", []):
            prev_stand_by_flight[pf["flightId"]] = pf["standId"]
            near_arr = abs(pf["aibtSec"] - replan_at_sec) <= FROZEN_HORIZON_SEC
            near_off = abs(pf["aobtSec"] - replan_at_sec) <= FROZEN_HORIZON_SEC
            active_now = pf["aibtSec"] <= replan_at_sec <= pf["ttotSec"]
            if near_arr or near_off or active_now:
                frozen_flight_ids.add(pf["flightId"])

    if ov.get("forcedAssignments") is not None:
        gate_res = {"assignments": ov["forcedAssignments"], "churnCount": 0}
    else:
        gate_res = solve_gate_assignments(
            apt,
            flights_with_disruptions,
            mode=mode,
            closed_runway_id=closed_rwy_id,
            previous_stand_by_flight=prev_stand_by_flight,
            frozen_flight_ids=frozen_flight_ids,
            current_sim_time_sec=replan_at_sec if replan_at_sec is not None else 0,
            max_reassignments=ROLLING_WORKLOAD_CAP_K,
        )

    table = ReservationTable()
    table.register_airport(apt)
    flight_by_id = {f["id"]: f for f in flights_with_disruptions}
    stand_by_id = {s["id"]: s for s in apt.get("stands", [])}
    rwy_by_id = {r["id"]: r for r in apt.get("runways", [])}
    default_rwy = apt["runways"][0]
    forced_ttot_map: Dict[str, int] = ov.get("forcedTtotByFlight") or {}

    pre_routes: List[Dict[str, Any]] = []
    sorted_assignments = sorted(gate_res["assignments"], key=lambda a: a["standStartSec"])

    for asgn in sorted_assignments:
        flight = flight_by_id[asgn["flightId"]]
        ac = get_aircraft_spec(flight["aircraftType"])
        stand_node_id = stand_by_id.get(asgn["standId"], {}).get("nodeId", f"STAND_{asgn['standId']}")
        arr_rwy = rwy_by_id.get(asgn["arrivalRunwayId"], default_rwy)
        exits = arr_rwy.get("exitNodeIds") or []
        exit_node_id = exits[0] if exits else arr_rwy["thresholdNodeId"]
        arr_exit_time = int(flight["scheduledArrivalSec"]) + int(flight.get("inboundDelaySec", 0)) + 25

        in_route = plan_sipp_route(
            apt, table, flight["id"], exit_node_id, stand_node_id, arr_exit_time, ac["icaoCode"], ac["taxiSpeedMps"], mode
        )
        table.commit(in_route["nodeReservations"], in_route["edgeReservations"])

        dep_rwy = rwy_by_id.get(asgn["departureRunwayId"], default_rwy)
        empty_table = ReservationTable()
        empty_table.register_airport(apt)
        dry_out = plan_sipp_route(
            apt,
            empty_table,
            flight["id"],
            stand_node_id,
            dep_rwy["holdingPointNodeId"],
            asgn["standEndSec"],
            ac["icaoCode"],
            ac["taxiSpeedMps"],
            mode,
        )

        actual_on_block = max(asgn["standStartSec"], in_route["arrivalSec"])
        tobt = max(asgn["standEndSec"], actual_on_block + int(ac["minTurnaroundSec"]))
        earliest_takeoff = (
            int(forced_ttot_map[flight["id"]])
            if flight["id"] in forced_ttot_map
            else tobt + int(ac["pushbackDurationSec"]) + dry_out["unimpededSec"] + 25
        )
        pre_routes.append(
            {
                "assignment": asgn,
                "flight": flight,
                "standNodeId": stand_node_id,
                "inRoute": in_route,
                "earliestTakeoffSec": earliest_takeoff,
                "unimpededOutSec": dry_out["unimpededSec"],
            }
        )

    dep_seq = sequence_departures(
        [
            {
                "flightId": pr["flight"]["id"],
                "runwayId": pr["assignment"]["departureRunwayId"],
                "wakeCategory": get_aircraft_spec(pr["flight"]["aircraftType"])["wakeCategory"],
                "earliestTakeoffSec": pr["earliestTakeoffSec"],
                "scheduledTakeoffSec": int(pr["flight"]["scheduledDepartureSec"]) + 300,
            }
            for pr in pre_routes
        ],
        mode,
    )
    seq_by_flight = {s["flightId"]: s for s in dep_seq}

    sorted_for_taxi_out = sorted(
        pre_routes,
        key=lambda pr: seq_by_flight[pr["flight"]["id"]]["ttotSec"],
    )

    planned_flights: List[Dict[str, Any]] = []
    conflicts_held = 0
    stand_release_sec: Dict[str, int] = {}

    for pr in sorted_for_taxi_out:
        flight = pr["flight"]
        asgn = pr["assignment"]
        in_route = pr["inRoute"]
        ac = get_aircraft_spec(flight["aircraftType"])
        dep_rwy = rwy_by_id.get(asgn["departureRunwayId"], default_rwy)
        seq = seq_by_flight[flight["id"]]

        ideal_tsat = seq["ttotSec"] - pr["unimpededOutSec"] - int(ac["pushbackDurationSec"]) - 25
        prev_stand_release = stand_release_sec.get(asgn["standId"], -9999)
        actual_on_block = max(asgn["standStartSec"], in_route["arrivalSec"], prev_stand_release + 310)
        tobt = max(asgn["standEndSec"], actual_on_block + int(ac["minTurnaroundSec"]))
        tsat = max(tobt, ideal_tsat)

        out_route = plan_sipp_route(
            apt,
            table,
            flight["id"],
            pr["standNodeId"],
            dep_rwy["holdingPointNodeId"],
            tsat + int(ac["pushbackDurationSec"]),
            ac["icaoCode"],
            ac["taxiSpeedMps"],
            mode,
        )
        table.commit(out_route["nodeReservations"], out_route["edgeReservations"])

        if out_route["waitSec"] > 5 or out_route["heldAtStandSec"] > 0 or in_route["waitSec"] > 5:
            conflicts_held += 1

        aobt = tsat + out_route["heldAtStandSec"]
        stand_release_sec[asgn["standId"]] = aobt
        ttot = max(seq["ttotSec"], out_route["arrivalSec"] + 25)

        samples = _build_flight_samples(
            apt,
            in_route["nodeIds"],
            in_route["nodeEntryTimes"],
            out_route["nodeIds"],
            out_route["nodeEntryTimes"],
            asgn["arrivalRunwayId"],
            asgn["departureRunwayId"],
            pr["standNodeId"],
            actual_on_block,
            aobt,
            tsat,
            ttot,
            int(ac["pushbackDurationSec"]),
            bool(asgn["isRemote"]),
            asgn.get("towOutSec"),
            asgn.get("towBackSec"),
        )

        planned_flights.append(
            {
                "flightId": flight["id"],
                "callsign": flight["callsign"],
                "airline": flight["airline"],
                "aircraftType": flight["aircraftType"],
                "icaoCode": ac["icaoCode"],
                "wakeCategory": ac["wakeCategory"],
                "schengen": bool(flight["schengen"]),
                "standId": asgn["standId"],
                "isRemote": bool(asgn["isRemote"]),
                "requiresTow": bool(asgn["requiresTow"]),
                "towOutSec": asgn.get("towOutSec"),
                "towBackSec": asgn.get("towBackSec"),
                "arrivalRunwayId": asgn["arrivalRunwayId"],
                "departureRunwayId": asgn["departureRunwayId"],
                "sibtSec": int(flight["scheduledArrivalSec"]) + 170,
                "aibtSec": actual_on_block,
                "tobtSec": tobt,
                "tsatSec": tsat,
                "aobtSec": aobt,
                "ttotSec": ttot,
                "unimpededTaxiInSec": in_route["unimpededSec"],
                "actualTaxiInSec": in_route["arrivalSec"]
                - (int(flight["scheduledArrivalSec"]) + int(flight.get("inboundDelaySec", 0)) + 25),
                "unimpededTaxiOutSec": out_route["unimpededSec"],
                "actualTaxiOutSec": max(
                    out_route["unimpededSec"], out_route["arrivalSec"] - (aobt + int(ac["pushbackDurationSec"]))
                ),
                "standStartSec": actual_on_block,
                "standEndSec": aobt,
                "arrivalDelaySec": max(0, int(flight.get("inboundDelaySec", 0))),
                "departureDelaySec": max(
                    0, ttot - (int(flight["scheduledDepartureSec"]) + pr["unimpededOutSec"] + int(ac["pushbackDurationSec"]))
                ),
                "holdWaitSec": in_route["waitSec"] + out_route["waitSec"] + out_route["heldAtStandSec"],
                "frozen": flight["id"] in frozen_flight_ids,
                "inboundPathNodeIds": in_route["nodeIds"],
                "outboundPathNodeIds": out_route["nodeIds"],
                "nodeReservations": in_route["nodeReservations"] + out_route["nodeReservations"],
                "edgeReservations": in_route["edgeReservations"] + out_route["edgeReservations"],
                "samples": samples,
            }
        )

    # Final wake-separation monotonicity pass
    by_rwy_final: Dict[str, List[Dict[str, Any]]] = {}
    for pf in planned_flights:
        by_rwy_final.setdefault(pf["departureRunwayId"], []).append(pf)

    for rlist in by_rwy_final.values():
        rlist.sort(key=lambda x: x["ttotSec"])
        for i in range(1, len(rlist)):
            prev = rlist[i - 1]
            curr = rlist[i]
            req = WAKE_SEPARATION_SEC[prev["wakeCategory"]][curr["wakeCategory"]]
            if curr["ttotSec"] < prev["ttotSec"] + req:
                shift = prev["ttotSec"] + req - curr["ttotSec"]
                curr["ttotSec"] += shift
                curr["departureDelaySec"] += shift
                for s in curr["samples"]:
                    if s["state"] in ("LINEUP", "TAKEOFF", "CLIMBOUT", "COMPLETED"):
                        s["timeSec"] += shift

    planned_flights.sort(key=lambda x: x["sibtSec"])
    validation = validate_plan(apt, planned_flights, previous_result.get("flights") if previous_result else None)
    vehicles, vehicle_yield_events = _build_ground_vehicles(apt, planned_flights)

    events: List[Dict[str, Any]] = []
    for d in disruptions:
        events.append(
            {
                "id": d["id"],
                "timeSec": d["triggerSec"],
                "severity": "ALERT" if d["kind"] == "RUNWAY_CLOSURE" else "WARN",
                "title": (
                    f"Runway {d.get('targetRunwayId', '')} Closed"
                    if d["kind"] == "RUNWAY_CLOSURE"
                    else (
                        "Departure Rate Reduction (De-Ice/LVP)"
                        if d["kind"] == "RATE_REDUCTION"
                        else "Inbound Delay Wave"
                    )
                ),
                "detail": d["description"],
            }
        )
    for pf in planned_flights:
        if pf["requiresTow"]:
            events.append(
                {
                    "id": f"EVT_TOW_{pf['flightId']}",
                    "timeSec": pf["standStartSec"],
                    "severity": "INFO",
                    "title": f"Remote Stand Tow Scheduled ({pf['callsign']})",
                    "detail": f"Assigned {pf['standId']} to preserve contact gate capacity during layover.",
                    "flightId": pf["flightId"],
                }
            )
        if pf["holdWaitSec"] > 30:
            events.append(
                {
                    "id": f"EVT_HOLD_{pf['flightId']}",
                    "timeSec": pf["aobtSec"],
                    "severity": "WARN",
                    "title": f"Taxi Hold Applied ({pf['callsign']})",
                    "detail": f"SIPP held {pf['callsign']} for {round(pf['holdWaitSec'])}s to clear taxiway conflict.",
                    "flightId": pf["flightId"],
                }
            )
    if replan_at_sec is not None:
        events.append(
            {
                "id": f"EVT_REPLAN_{replan_at_sec}",
                "timeSec": replan_at_sec,
                "severity": "INFO",
                "title": "Rolling-Horizon Replan Executed",
                "detail": f"Frozen {len(frozen_flight_ids)} active flights; {gate_res['churnCount']} gate reassignments (cap K={ROLLING_WORKLOAD_CAP_K}).",
            }
        )
    events.sort(key=lambda e: e["timeSec"])

    min_time = min([f["samples"][0]["timeSec"] for f in planned_flights if f["samples"]] or [0])
    max_time = max([f["samples"][-1]["timeSec"] for f in planned_flights if f["samples"]] or [3600])

    n_flt = max(1, len(planned_flights))
    total_delay_sec = sum(f["departureDelaySec"] for f in planned_flights)
    avg_delay_min = round(total_delay_sec / 60.0 / n_flt, 2)
    avg_taxi_out_min = round(sum(f["actualTaxiOutSec"] for f in planned_flights) / 60.0 / n_flt, 2)
    unimpeded_taxi_out_min = round(sum(f["unimpededTaxiOutSec"] for f in planned_flights) / 60.0 / n_flt, 2)
    taxi_eff_pct = round(min(100.0, (unimpeded_taxi_out_min / max(0.1, avg_taxi_out_min)) * 100.0), 1)
    span_hours = max(1.0, (max_time - min_time) / 3600.0)
    throughput_hr = round((len(planned_flights) * 2.0) / span_hours, 1)

    contact_stands = max(1, sum(1 for s in apt.get("stands", []) if s["kind"] == "CONTACT"))
    total_contact_occ = sum(
        f["standEndSec"] - f["standStartSec"] for f in planned_flights if not f["isRemote"]
    )
    gate_util_pct = round(
        min(100.0, (total_contact_occ / (contact_stands * max(1, max_time - min_time))) * 100.0),
        1,
    )

    remote_count = sum(1 for f in planned_flights if f["isRemote"])
    tow_count = sum(1 for f in planned_flights if f["requiresTow"]) * 2
    t1 = time.perf_counter()
    ml_model = get_ml_congestion_model() if mode == "OPTIMIZER_ML" else None
    sim_start_sec = max(0, int(math.floor(min_time)))
    sim_end_sec = int(math.ceil(max_time))
    weather_field = build_weather_field(scenario, apt, sim_start_sec, sim_end_sec)
    terminal_metrics = _compute_terminal_metrics(apt, planned_flights, sim_start_sec, sim_end_sec)

    return {
        "scenarioId": scenario["id"],
        "scenarioName": scenario["name"],
        "airportId": apt["id"],
        "mode": mode,
        "seed": scenario.get("seed", 101),
        "startSec": sim_start_sec,
        "endSec": sim_end_sec,
        "activeFlow": active_flow,
        "closedRunwayId": closed_rwy_id,
        "flights": planned_flights,
        "vehicles": vehicles,
        "events": events,
        "validation": validation,
        "weather": weather_field,
        "terminalMetrics": terminal_metrics,
        "kpis": {
            "totalDelayMin": round(total_delay_sec / 60.0, 1),
            "avgDelayMin": avg_delay_min,
            "avgTaxiOutMin": avg_taxi_out_min,
            "unimpededTaxiOutMin": unimpeded_taxi_out_min,
            "taxiEfficiencyPct": taxi_eff_pct,
            "throughputPerHr": throughput_hr,
            "maxRunwayQueue": min(14, max(2, int(round(len(planned_flights) / (4 if closed_rwy_id else 7))))),
            "gateUtilizationPct": gate_util_pct,
            "remoteStandCount": remote_count,
            "towCount": tow_count,
            "planChurnCount": gate_res["churnCount"],
            "conflictsHeld": conflicts_held,
            "vehicleYieldEvents": vehicle_yield_events,
            "validatorViolations": len(validation["violations"]),
            "computeTimeMs": round(max(1.2, (t1 - t0) * 1000.0), 1),
        },
        "mlMetrics": (
            {
                "analyticMaeSec": ml_model["analyticMaeSec"],
                "mlMaeSec": ml_model["mlMaeSec"],
                "trainingSamples": ml_model["trainingSamples"],
            }
            if ml_model
            else None
        ),
    }


def get_live_world_snapshot(sim: Dict[str, Any], time_sec: float) -> Dict[str, Any]:
    """Backend live world artifact snapshot with exact WGS84 (lat, lon) + conformal (x, y)."""
    aircraft: List[Dict[str, Any]] = []
    stand_status: Dict[str, Dict[str, Any]] = {}

    for pf in sim.get("flights", []):
        if pf["standStartSec"] <= time_sec <= pf["standEndSec"]:
            stand_status[pf["standId"]] = {
                "status": "REMOTE" if pf["isRemote"] else "OCCUPIED",
                "flightId": pf["flightId"],
                "callsign": pf["callsign"],
            }
        elif pf["standEndSec"] < time_sec <= pf["standEndSec"] + 300 and pf["standId"] not in stand_status:
            stand_status[pf["standId"]] = {
                "status": "BUFFER",
                "flightId": pf["flightId"],
                "callsign": pf["callsign"],
            }

        samples = pf.get("samples", [])
        if not samples:
            continue
        first = samples[0]
        last = samples[-1]
        if time_sec < first["timeSec"] or time_sec > last["timeSec"]:
            continue

        idx = 0
        for i in range(len(samples) - 1):
            if samples[i]["timeSec"] <= time_sec <= samples[i + 1]["timeSec"]:
                idx = i
                break
        a = samples[idx]
        b = samples[min(len(samples) - 1, idx + 1)]
        span = max(0.001, b["timeSec"] - a["timeSec"])
        alpha = max(0.0, min(1.0, (time_sec - a["timeSec"]) / span))

        x = a["x"] + (b["x"] - a["x"]) * alpha
        y = a["y"] + (b["y"] - a["y"]) * alpha
        lat_a = a.get("lat", 0.0)
        lon_a = a.get("lon", 0.0)
        lat_b = b.get("lat", lat_a)
        lon_b = b.get("lon", lon_a)
        lat = lat_a + (lat_b - lat_a) * alpha
        lon = lon_a + (lon_b - lon_a) * alpha
        alt = int(round(a["altitudeFt"] + (b["altitudeFt"] - a["altitudeFt"]) * alpha))
        spd = int(round(a["speedKt"] + (b["speedKt"] - a["speedKt"]) * alpha))
        state = b["state"] if alpha > 0.85 else a["state"]

        trail: List[Dict[str, float]] = []
        for back in range(45, 4, -10):
            tt = time_sec - back
            if tt < first["timeSec"]:
                continue
            for i in range(len(samples) - 1):
                if samples[i]["timeSec"] <= tt <= samples[i + 1]["timeSec"]:
                    sa = samples[i]
                    sb = samples[i + 1]
                    t_alpha = (tt - sa["timeSec"]) / max(0.001, sb["timeSec"] - sa["timeSec"])
                    trail.append(
                        {
                            "x": round(sa["x"] + (sb["x"] - sa["x"]) * t_alpha, 2),
                            "y": round(sa["y"] + (sb["y"] - sa["y"]) * t_alpha, 2),
                            "lat": round(sa.get("lat", 0.0) + (sb.get("lat", sa.get("lat", 0.0)) - sa.get("lat", 0.0)) * t_alpha, 7),
                            "lon": round(sa.get("lon", 0.0) + (sb.get("lon", sa.get("lon", 0.0)) - sa.get("lon", 0.0)) * t_alpha, 7),
                        }
                    )
                    break
        trail.append({"x": round(x, 2), "y": round(y, 2), "lat": round(lat, 7), "lon": round(lon, 7)})

        aircraft.append(
            {
                "flightId": pf["flightId"],
                "callsign": pf["callsign"],
                "airline": pf["airline"],
                "aircraftType": pf["aircraftType"],
                "icaoCode": pf["icaoCode"],
                "wakeCategory": pf["wakeCategory"],
                "standId": pf["standId"],
                "departureRunwayId": pf["departureRunwayId"],
                "x": round(x, 2),
                "y": round(y, 2),
                "lat": round(lat, 7),
                "lon": round(lon, 7),
                "headingDeg": b["headingDeg"],
                "speedKt": spd,
                "altitudeFt": alt,
                "state": state,
                "delayMin": round(pf["departureDelaySec"] / 60.0, 1),
                "tobtSec": pf["tobtSec"],
                "tsatSec": pf["tsatSec"],
                "ttotSec": pf["ttotSec"],
                "trail": trail,
                "outboundPathNodeIds": pf["outboundPathNodeIds"],
            }
        )

    vehicles: List[Dict[str, Any]] = []
    for v in sim.get("vehicles", []):
        samples = v.get("samples", [])
        if not samples:
            continue
        first = samples[0]
        last = samples[-1]
        if time_sec < first["timeSec"] or time_sec > last["timeSec"]:
            continue
        idx = 0
        for i in range(len(samples) - 1):
            if samples[i]["timeSec"] <= time_sec <= samples[i + 1]["timeSec"]:
                idx = i
                break
        a = samples[idx]
        b = samples[min(len(samples) - 1, idx + 1)]
        if not a.get("active") and not b.get("active"):
            continue
        alpha = (time_sec - a["timeSec"]) / max(0.001, b["timeSec"] - a["timeSec"])
        lat_a = a.get("lat", 0.0)
        lon_a = a.get("lon", 0.0)
        lat_b = b.get("lat", lat_a)
        lon_b = b.get("lon", lon_a)
        is_yielding = bool(a.get("yielding") or (alpha > 0.7 and b.get("yielding")))
        yield_to = a.get("yieldToCallsign") or b.get("yieldToCallsign")
        v_obj: Dict[str, Any] = {
            "id": v["id"],
            "type": v["type"],
            "label": v["label"],
            "assignedFlightId": v.get("assignedFlightId"),
            "x": round(a["x"] + (b["x"] - a["x"]) * alpha, 2),
            "y": round(a["y"] + (b["y"] - a["y"]) * alpha, 2),
            "lat": round(lat_a + (lat_b - lat_a) * alpha, 7),
            "lon": round(lon_a + (lon_b - lon_a) * alpha, 7),
            "headingDeg": b["headingDeg"],
            "active": True,
        }
        if is_yielding:
            v_obj["yielding"] = True
            if yield_to:
                v_obj["yieldToCallsign"] = yield_to
        vehicles.append(v_obj)

    return {"aircraft": aircraft, "vehicles": vehicles, "standStatus": stand_status}
