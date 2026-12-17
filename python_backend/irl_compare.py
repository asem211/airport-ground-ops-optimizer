from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from .airports import shortest_taxi_path
from .models import code_compatible, create_rng, get_aircraft_spec
from .simulation import run_simulation
from .validator import STAND_TURNAROUND_BUFFER_SEC

DEFAULT_CSV_COLUMN_MAP: Dict[str, str] = {
    "callsign": "Callsign",
    "aircraftType": "AircraftType",
    "originDest": "OriginDest",
    "scheduledTime": "ScheduledDeparture",
    "actualAobt": "ActualAOBT",
    "actualAtot": "ActualATOT",
    "assignedGate": "AssignedGate",
    "assignedRunway": "AssignedRunway",
    "taxiPath": "TaxiwayPath",
}


def parse_time_input_to_sec(val: str, fallback_sec: int) -> int:
    trimmed = (val or "").strip()
    if not trimmed:
        return fallback_sec
    if re.fullmatch(r"\d+", trimmed):
        return int(trimmed)
    m = re.search(r"(\d{1,2}):(\d{2})(?::(\d{2}))?", trimmed)
    if m:
        h = int(m.group(1))
        mi = int(m.group(2))
        s = int(m.group(3) or "0")
        return h * 3600 + mi * 60 + s
    try:
        dt = datetime.fromisoformat(trimmed.replace("Z", "+00:00"))
        dt_utc = dt.astimezone(timezone.utc)
        return dt_utc.hour * 3600 + dt_utc.minute * 60 + dt_utc.second
    except ValueError:
        return fallback_sec


def parse_irl_csv(csv_text: str, col_map: Optional[Dict[str, str]], airport: Dict[str, Any]) -> List[Dict[str, Any]]:
    cmap = {**DEFAULT_CSV_COLUMN_MAP, **(col_map or {})}
    lines = [l.strip() for l in csv_text.splitlines() if l.strip()]
    if len(lines) < 2:
        return []

    headers = [h.strip().strip('"') for h in lines[0].split(",")]

    def idx_of(name: str) -> int:
        low = name.lower()
        for i, h in enumerate(headers):
            if h.lower() == low:
                return i
        return -1

    i_call = idx_of(cmap["callsign"])
    i_type = idx_of(cmap["aircraftType"])
    i_orig = idx_of(cmap["originDest"])
    i_sched = idx_of(cmap["scheduledTime"])
    i_aobt = idx_of(cmap["actualAobt"])
    i_atot = idx_of(cmap["actualAtot"])
    i_gate = idx_of(cmap["assignedGate"])
    i_rwy = idx_of(cmap["assignedRunway"])
    i_path = idx_of(cmap["taxiPath"])

    stands = airport.get("stands", [])
    flights: List[Dict[str, Any]] = []

    for r in range(1, len(lines)):
        cells = [c.strip().strip('"') for c in lines[r].split(",")]

        def cell(idx: int) -> str:
            return cells[idx] if 0 <= idx < len(cells) else ""

        callsign = cell(i_call) or f"FLT{100 + r}"
        letters = re.sub(r"[^A-Za-z]", "", callsign).upper()
        airline = (letters[:3] or "DLH")
        ac_type = (cell(i_type) or "A320").upper()
        spec = get_aircraft_spec(ac_type)

        sched_dep = parse_time_input_to_sec(cell(i_sched), 36000 + r * 320)
        irl_aobt = parse_time_input_to_sec(cell(i_aobt), sched_dep)
        irl_atot = parse_time_input_to_sec(cell(i_atot), irl_aobt + 720)
        sched_arr = max(300, sched_dep - int(spec["minTurnaroundSec"]) - 600)

        gate_raw = cell(i_gate)
        rwy_raw = cell(i_rwy)
        matched = next((s for s in stands if s["id"].lower() == gate_raw.lower()), None)
        schengen = bool(matched["schengen"]) if matched else (spec["wakeCategory"] == "M")

        path_raw = cell(i_path)
        taxi_path = [p for p in re.split(r"->|\s+", path_raw) if p] if path_raw else None

        flt: Dict[str, Any] = {
            "id": f"IRL_{str(r).zfill(3)}",
            "callsign": callsign.upper(),
            "airline": airline,
            "aircraftType": spec["typeCode"],
            "schengen": schengen,
            "scheduledArrivalSec": sched_arr,
            "scheduledDepartureSec": sched_dep,
            "inboundDelaySec": max(0, irl_aobt - sched_dep - 120),
            "originDest": cell(i_orig),
            "irlAobtSec": irl_aobt,
            "irlAtotSec": irl_atot,
            "irlGateId": gate_raw or None,
            "irlRunwayId": rwy_raw or None,
        }
        if taxi_path:
            flt["irlTaxiPath"] = taxi_path
        flights.append(flt)

    flights.sort(key=lambda f: f["scheduledArrivalSec"])
    return flights


def parse_irl_json(json_text: str, airport: Dict[str, Any]) -> List[Dict[str, Any]]:
    parsed = json.loads(json_text)
    if isinstance(parsed, list):
        rows = parsed
    elif isinstance(parsed, dict) and isinstance(parsed.get("flights"), list):
        rows = parsed["flights"]
    else:
        rows = []

    stands = airport.get("stands", [])
    flights: List[Dict[str, Any]] = []

    for idx, row in enumerate(rows):
        if not isinstance(row, dict):
            continue
        callsign = str(row.get("callsign") or row.get("Callsign") or f"IRL{200 + idx}").upper()
        letters = re.sub(r"[^A-Za-z]", "", callsign)
        airline = letters[:3] or "DLH"
        ac_type = str(row.get("aircraftType") or row.get("type") or "A320").upper()
        spec = get_aircraft_spec(ac_type)

        sched_dep = parse_time_input_to_sec(
            str(row.get("scheduledDeparture") or row.get("scheduledTime") or ""),
            36000 + idx * 340,
        )
        irl_aobt = parse_time_input_to_sec(str(row.get("actualAobt") or row.get("aobt") or ""), sched_dep + 180)
        irl_atot = parse_time_input_to_sec(str(row.get("actualAtot") or row.get("atot") or ""), irl_aobt + 840)
        gate_raw = str(row.get("assignedGate") or row.get("gate") or "")
        matched = next((s for s in stands if s["id"].lower() == gate_raw.lower()), None)

        if isinstance(row.get("schengen"), bool):
            schengen = row["schengen"]
        elif matched is not None:
            schengen = bool(matched["schengen"])
        else:
            schengen = spec["wakeCategory"] == "M"

        flights.append(
            {
                "id": f"IRL_{str(idx + 1).zfill(3)}",
                "callsign": callsign,
                "airline": airline,
                "aircraftType": spec["typeCode"],
                "schengen": schengen,
                "scheduledArrivalSec": max(300, sched_dep - int(spec["minTurnaroundSec"]) - 600),
                "scheduledDepartureSec": sched_dep,
                "inboundDelaySec": max(0, irl_aobt - sched_dep - 120),
                "originDest": str(row.get("originDest") or ""),
                "irlAobtSec": irl_aobt,
                "irlAtotSec": irl_atot,
                "irlGateId": gate_raw or None,
                "irlRunwayId": str(row["assignedRunway"]) if row.get("assignedRunway") else None,
            }
        )

    return flights


def generate_sample_irl_sequence(airport: Dict[str, Any]) -> Dict[str, Any]:
    rng = create_rng(9120 + len(airport["id"]) * 17)
    runways = airport.get("runways", [])
    dep_runways = [r for r in runways if r.get("usage", "BOTH") != "ARRIVAL_ONLY"]
    primary_rwy = dep_runways[0] if dep_runways else runways[0]
    alt_rwy = dep_runways[1] if len(dep_runways) > 1 else primary_rwy

    stands = airport.get("stands", [])
    contact_stands = [s for s in stands if s["kind"] == "CONTACT"]
    remote_stands = [s for s in stands if s["kind"] == "REMOTE"]

    airlines_m = ["DLH", "AFR", "KLM", "EWG", "JBU", "DAL"]
    airlines_h = ["UAL", "BAW", "UAE", "SIA", "DLH", "AFR"]
    types_m = ["A320", "B737", "A321"]
    types_h = ["A330", "B787", "A350", "A380"]

    base_dep = 10 * 3600
    flights: List[Dict[str, Any]] = []
    csv_lines = [
        "Callsign,AircraftType,OriginDest,ScheduledDeparture,ActualAOBT,ActualATOT,AssignedGate,AssignedRunway,TaxiwayPath"
    ]
    stand_occ: Dict[str, List[Dict[str, Any]]] = {}

    def fmt(sec: int) -> str:
        h = (sec // 3600) % 24
        m = (sec % 3600) // 60
        s = sec % 60
        return f"{str(h).zfill(2)}:{str(m).zfill(2)}:{str(s).zfill(2)}"

    for i in range(28):
        is_heavy = i % 4 == 0 or i % 7 == 0
        ac_type = types_h[i % len(types_h)] if is_heavy else types_m[i % len(types_m)]
        spec = get_aircraft_spec(ac_type)
        is_wide = spec["icaoCode"] in ("D", "E", "F")
        schengen = (not is_heavy) and (rng() < 0.72)
        airline_pool = airlines_m if schengen else airlines_h
        airline = airline_pool[i % len(airline_pool)]
        callsign = f"{airline}{301 + i * 5}"

        sched_dep = base_dep + (i // 2) * 320 + (i % 2) * 90
        sched_arr = sched_dep - int(spec["minTurnaroundSec"]) - 720

        compatible = [
            s
            for s in (contact_stands + remote_stands)
            if code_compatible(spec["icaoCode"], s["maxCode"])
            and (s["kind"] == "REMOTE" or bool(s["schengen"]) == schengen)
        ]

        def is_sample_free(s: Dict[str, Any]) -> bool:
            s_start = sched_arr + 120
            s_end = max(sched_dep + 1800, sched_arr + 14400) if is_heavy else sched_dep + 1800
            for o in stand_occ.get(s["id"], []):
                if s_start < o["end"] + 420 and o["start"] < s_end + 420:
                    return False
            for nid in s.get("neighborIds", []):
                for o in stand_occ.get(nid, []):
                    if (is_wide or o["isWide"]) and s_start < o["end"] + 120 and o["start"] < s_end + 120:
                        return False
            return True

        free_compat = [s for s in compatible if is_sample_free(s)]
        if free_compat:
            chosen_stand = free_compat[-1]
        else:
            chosen_stand = (
                next((s for s in compatible if s["kind"] == "REMOTE" and is_sample_free(s)), None)
                or next((s for s in stands if s["kind"] == "REMOTE" and code_compatible(spec["icaoCode"], s["maxCode"])), None)
                or (compatible[0] if compatible else stands[0])
            )

        stand_occ.setdefault(chosen_stand["id"], []).append(
            {
                "start": sched_arr + 120,
                "end": max(sched_dep + 1800, sched_arr + 15000 if i in (2, 14) else sched_dep + 1800),
                "isWide": is_wide,
            }
        )

        irl_rwy = alt_rwy if i % 5 == 4 else primary_rwy
        irl_aobt = sched_dep + 180 + (i % 4) * 140
        irl_taxi_wait = 540 + (i % 6) * 130
        irl_atot = irl_aobt + irl_taxi_wait

        flights.append(
            {
                "id": f"IRL_{str(i + 1).zfill(3)}",
                "callsign": callsign,
                "airline": airline,
                "aircraftType": ac_type,
                "schengen": bool(chosen_stand["schengen"]) if chosen_stand["kind"] == "CONTACT" else schengen,
                "isOvernightLayover": i in (2, 14),
                "scheduledArrivalSec": sched_arr,
                "scheduledDepartureSec": sched_arr + 14400 if i in (2, 14) else sched_dep,
                "inboundDelaySec": 480 if i % 5 == 0 else 0,
                "originDest": "EDDM/LFPG" if schengen else "KJFK/OMDB",
                "irlAobtSec": irl_aobt,
                "irlAtotSec": irl_atot,
                "irlGateId": chosen_stand["id"],
                "irlRunwayId": irl_rwy["id"],
            }
        )
        csv_lines.append(
            f"{callsign},{ac_type},{'Intra-Hub' if schengen else 'Long-Haul'},{fmt(sched_dep)},{fmt(irl_aobt)},{fmt(irl_atot)},{chosen_stand['id']},{irl_rwy['id']},AUTO"
        )

    flights.sort(key=lambda f: f["scheduledArrivalSec"])
    return {"flights": flights, "csvSample": "\n".join(csv_lines)}


def _earliest_free_window_for_stand(
    stand: Dict[str, Any],
    desired_start: int,
    duration_sec: int,
    is_wide: bool,
    occupancy: Dict[str, List[Dict[str, Any]]],
) -> int:
    candidate = desired_start
    eff_dur = duration_sec + 2400
    for _ in range(40):
        shifted = False
        end = candidate + eff_dur
        for o in occupancy.get(stand["id"], []):
            if candidate < o["end"] + STAND_TURNAROUND_BUFFER_SEC and o["start"] < end + STAND_TURNAROUND_BUFFER_SEC:
                candidate = o["end"] + STAND_TURNAROUND_BUFFER_SEC + 60
                shifted = True
                break
        if shifted:
            continue
        for nid in stand.get("neighborIds", []):
            for o in occupancy.get(nid, []):
                if (is_wide or o["isWide"]) and candidate < o["end"] + 120 and o["start"] < end + 120:
                    candidate = o["end"] + 120
                    shifted = True
                    break
            if shifted:
                break
        if not shifted:
            return candidate
    return candidate


def _resolve_stand_for_irl(
    airport: Dict[str, Any],
    flight: Dict[str, Any],
    occupancy: Dict[str, List[Dict[str, Any]]],
) -> Dict[str, Any]:
    ac = get_aircraft_spec(flight["aircraftType"])
    is_wide = ac["icaoCode"] in ("D", "E", "F")
    start = int(flight["scheduledArrivalSec"]) + int(flight.get("inboundDelaySec", 0)) + 170
    duration = max(int(ac["minTurnaroundSec"]), int((flight.get("irlAobtSec") or flight["scheduledDepartureSec"]) - start))

    stands = airport.get("stands", [])
    compatible = [
        s
        for s in stands
        if code_compatible(ac["icaoCode"], s["maxCode"])
        and (s["kind"] == "REMOTE" or bool(s["schengen"]) == bool(flight["schengen"]))
    ]
    pool = compatible if compatible else stands

    gate_raw = (flight.get("irlGateId") or "").lower()
    exact = next((s for s in pool if s["id"].lower() == gate_raw), None)
    if exact:
        earliest = _earliest_free_window_for_stand(exact, start, duration, is_wide, occupancy)
        if earliest == start:
            return {
                "stand": exact,
                "startSec": start,
                "endSec": start + duration,
                "effEndSec": start + duration + 2400,
            }

    best_stand = pool[0]
    best_start = 10**12
    for s in pool:
        earliest = _earliest_free_window_for_stand(s, start, duration, is_wide, occupancy)
        if earliest < best_start:
            best_start = earliest
            best_stand = s
            if earliest == start:
                break

    return {
        "stand": best_stand,
        "startSec": best_start,
        "endSec": best_start + duration,
        "effEndSec": best_start + duration + 2400,
    }


def run_irl_comparison(
    irl_flights: List[Dict[str, Any]],
    airport: Dict[str, Any],
    closed_runway_id: str = "",
) -> Dict[str, Any]:
    scenario = {
        "id": f"irl_compare_{airport['id']}",
        "name": f"{airport['iata']} IRL Replay vs AeroTurn Optimizer",
        "description": f"Dual-run replay comparing {len(irl_flights)} recorded IRL movements against AeroTurn Optimizer.",
        "airportId": airport["id"],
        "seed": 1001,
        "windDirectionDeg": 270,
        "flightCount": len(irl_flights),
        "delayRatePct": 20,
        "closedRunwayId": closed_runway_id,
        "flights": irl_flights,
        "disruptions": [],
    }

    occupancy: Dict[str, List[Dict[str, Any]]] = {}
    forced_assignments: List[Dict[str, Any]] = []
    forced_ttot_by_flight: Dict[str, int] = {}

    runways = airport.get("runways", [])
    arr_runways = [r for r in runways if r.get("usage", "BOTH") != "DEPARTURE_ONLY" and r["id"] != closed_runway_id]
    dep_runways = [r for r in runways if r.get("usage", "BOTH") != "ARRIVAL_ONLY" and r["id"] != closed_runway_id]
    default_arr = arr_runways[0] if arr_runways else runways[0]
    default_dep = dep_runways[0] if dep_runways else runways[0]

    for flt in irl_flights:
        ac = get_aircraft_spec(flt["aircraftType"])
        is_wide = ac["icaoCode"] in ("D", "E", "F")
        res = _resolve_stand_for_irl(airport, flt, occupancy)
        stand = res["stand"]
        occupancy.setdefault(stand["id"], []).append(
            {"start": res["startSec"], "end": res["effEndSec"], "isWide": is_wide}
        )

        rwy_raw = (flt.get("irlRunwayId") or "").lower()
        dep_rwy = next((r for r in dep_runways if r["id"].lower() == rwy_raw), default_dep)

        exits = default_arr.get("exitNodeIds") or []
        exit_node = exits[0] if exits else default_arr["thresholdNodeId"]
        p_in = shortest_taxi_path(airport, exit_node, stand["nodeId"], ac["icaoCode"])
        p_out = shortest_taxi_path(airport, stand["nodeId"], dep_rwy["holdingPointNodeId"], ac["icaoCode"])
        taxi_in = p_in["travelSec"] if p_in else 220
        taxi_out = p_out["travelSec"] if p_out else 260

        forced_assignments.append(
            {
                "flightId": flt["id"],
                "standId": stand["id"],
                "isRemote": stand["kind"] == "REMOTE",
                "requiresTow": stand["kind"] == "REMOTE",
                "towOutSec": None,
                "towBackSec": None,
                "standStartSec": res["startSec"],
                "standEndSec": res["endSec"],
                "arrivalRunwayId": default_arr["id"],
                "departureRunwayId": dep_rwy["id"],
                "taxiCostSec": taxi_in + taxi_out,
                "changedFromPrevious": False,
            }
        )

        if flt.get("irlAtotSec") is not None:
            forced_ttot_by_flight[flt["id"]] = max(
                res["endSec"] + int(ac["pushbackDurationSec"]) + taxi_out,
                int(flt["irlAtotSec"]),
            )

    irl_sim = run_simulation(
        scenario,
        "B0_NAIVE",
        airport,
        overrides={"forcedAssignments": forced_assignments, "forcedTtotByFlight": forced_ttot_by_flight},
    )
    opt_sim = run_simulation(scenario, "OPTIMIZER", airport)

    irl_by_id = {f["flightId"]: f for f in irl_sim["flights"]}
    opt_by_id = {f["flightId"]: f for f in opt_sim["flights"]}

    irl_order = [f["flightId"] for f in sorted(irl_sim["flights"], key=lambda x: x["ttotSec"])]
    opt_order = [f["flightId"] for f in sorted(opt_sim["flights"], key=lambda x: x["ttotSec"])]
    irl_rank = {fid: idx + 1 for idx, fid in enumerate(irl_order)}
    opt_rank = {fid: idx + 1 for idx, fid in enumerate(opt_order)}

    diffs: List[Dict[str, Any]] = []
    gate_churn = 0

    for flt in irl_flights:
        irl_f = irl_by_id.get(flt["id"])
        opt_f = opt_by_id.get(flt["id"])
        if not irl_f or not opt_f:
            continue

        delay_saved = round((irl_f["departureDelaySec"] - opt_f["departureDelaySec"]) / 60.0, 1)
        taxi_saved = round((irl_f["actualTaxiOutSec"] - opt_f["actualTaxiOutSec"]) / 60.0, 1)

        if opt_f["requiresTow"] and not irl_f["requiresTow"]:
            gate_churn += 1
            diffs.append(
                {
                    "id": f"DIFF_TOW_{flt['id']}",
                    "flightId": flt["id"],
                    "callsign": flt["callsign"],
                    "aircraftType": flt["aircraftType"],
                    "kind": "REMOTE_TOW",
                    "timeSec": opt_f["standStartSec"],
                    "irlDecision": f"Contact Gate {irl_f['standId']} (held during layover)",
                    "optimizerDecision": f"Remote Tow {opt_f['standId']}",
                    "delaySavedMin": delay_saved,
                    "taxiSavedMin": taxi_saved,
                    "rationale": "Long layover moved to remote apron to free contact gates for bank waves.",
                }
            )
        elif irl_f["standId"] != opt_f["standId"]:
            gate_churn += 1
            diffs.append(
                {
                    "id": f"DIFF_GATE_{flt['id']}",
                    "flightId": flt["id"],
                    "callsign": flt["callsign"],
                    "aircraftType": flt["aircraftType"],
                    "kind": "GATE_REASSIGNMENT",
                    "timeSec": min(irl_f["aobtSec"], opt_f["aobtSec"]),
                    "irlDecision": f"Stand {irl_f['standId']}",
                    "optimizerDecision": f"Stand {opt_f['standId']}",
                    "delaySavedMin": delay_saved,
                    "taxiSavedMin": taxi_saved,
                    "rationale": "Reassigned stand to shorten taxi distance and respect neighbor wingspan caps.",
                }
            )

        if irl_f["departureRunwayId"] != opt_f["departureRunwayId"]:
            diffs.append(
                {
                    "id": f"DIFF_RWY_{flt['id']}",
                    "flightId": flt["id"],
                    "callsign": flt["callsign"],
                    "aircraftType": flt["aircraftType"],
                    "kind": "RUNWAY_SWAP",
                    "timeSec": opt_f["aobtSec"],
                    "irlDecision": f"RWY {irl_f['departureRunwayId']}",
                    "optimizerDecision": f"RWY {opt_f['departureRunwayId']}",
                    "delaySavedMin": delay_saved,
                    "taxiSavedMin": taxi_saved,
                    "rationale": "Load-balanced departure runway to bypass peak queue saturation.",
                }
            )

        r1 = irl_rank.get(flt["id"], 0)
        r2 = opt_rank.get(flt["id"], 0)
        if abs(r1 - r2) >= 2:
            diffs.append(
                {
                    "id": f"DIFF_SEQ_{flt['id']}",
                    "flightId": flt["id"],
                    "callsign": flt["callsign"],
                    "aircraftType": flt["aircraftType"],
                    "kind": "DEPARTURE_REORDER",
                    "timeSec": min(irl_f["ttotSec"], opt_f["ttotSec"]),
                    "irlDecision": f"Seq #{r1} (RWY {irl_f['departureRunwayId']})",
                    "optimizerDecision": f"Seq #{r2} (RWY {opt_f['departureRunwayId']})",
                    "delaySavedMin": delay_saved,
                    "taxiSavedMin": taxi_saved,
                    "rationale": "Wake-turbulence window search reordered departures to reduce S(i,j) gaps.",
                }
            )

    diffs.sort(
        key=lambda d: -(abs(d["delaySavedMin"]) + abs(d["taxiSavedMin"])),
    )

    return {
        "airportId": airport["id"],
        "irlSim": irl_sim,
        "optSim": opt_sim,
        "deltas": {
            "totalDelaySavedMin": round(irl_sim["kpis"]["totalDelayMin"] - opt_sim["kpis"]["totalDelayMin"], 1),
            "avgTaxiOutSavedMin": round(irl_sim["kpis"]["avgTaxiOutMin"] - opt_sim["kpis"]["avgTaxiOutMin"], 2),
            "throughputGainPerHr": round(opt_sim["kpis"]["throughputPerHr"] - irl_sim["kpis"]["throughputPerHr"], 1),
            "peakQueueReduction": max(0, irl_sim["kpis"]["maxRunwayQueue"] - opt_sim["kpis"]["maxRunwayQueue"]),
            "gateChangeChurnCount": gate_churn,
        },
        "diffs": diffs,
    }
