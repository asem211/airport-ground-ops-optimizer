from __future__ import annotations

from typing import Any, Dict, List, Optional, Set, Tuple

from .airports import shortest_taxi_path
from .ml_predictor import (
    analytic_taxi_congestion_estimate,
    get_ml_congestion_model,
    predict_taxi_out_with_ml,
)
from .models import CODE_RANK, code_compatible, get_aircraft_spec
from .validator import STAND_TURNAROUND_BUFFER_SEC


def _intervals_overlap(a_start: int, a_end: int, b_start: int, b_end: int) -> bool:
    return a_start < b_end and b_start < a_end


def _build_taxi_matrix(airport: Dict[str, Any]) -> Dict[str, int]:
    matrix: Dict[str, int] = {}
    for stand in airport.get("stands", []):
        for rwy in airport.get("runways", []):
            p_out = shortest_taxi_path(airport, stand["nodeId"], rwy["holdingPointNodeId"], "C")
            matrix[f"{stand['id']}->{rwy['id']}"] = p_out["travelSec"] if p_out else 320
            exits = rwy.get("exitNodeIds") or []
            exit_node = exits[0] if exits else rwy["thresholdNodeId"]
            p_in = shortest_taxi_path(airport, exit_node, stand["nodeId"], "C")
            matrix[f"{rwy['id']}->{stand['id']}"] = p_in["travelSec"] if p_in else 260
    return matrix


def _select_runways_for_flight(
    airport: Dict[str, Any],
    flight: Dict[str, Any],
    closed_runway_id: str,
    active_queue_by_runway: Dict[str, int],
    use_ml: bool,
) -> Tuple[str, str]:
    ac_spec = get_aircraft_spec(flight["aircraftType"])
    runways = airport.get("runways", [])
    open_runways = [r for r in runways if r["id"] != closed_runway_id]
    base_open = open_runways if open_runways else runways

    dep_candidates = [
        r for r in base_open if r.get("usage", "BOTH") != "ARRIVAL_ONLY" and r["lengthM"] >= ac_spec["requiredRunwayM"]
    ]
    if not dep_candidates:
        dep_candidates = [r for r in base_open if r.get("usage", "BOTH") != "ARRIVAL_ONLY"] or base_open

    arr_candidates = [
        r for r in base_open if r.get("usage", "BOTH") != "DEPARTURE_ONLY" and r["lengthM"] >= ac_spec["requiredRunwayM"]
    ]
    if not arr_candidates:
        arr_candidates = [r for r in base_open if r.get("usage", "BOTH") != "DEPARTURE_ONLY"] or base_open

    ml_model = get_ml_congestion_model() if use_ml else None
    best_dep = dep_candidates[0]
    best_cost = float("inf")
    for idx, rwy in enumerate(dep_candidates):
        q_len = active_queue_by_runway.get(rwy["id"], 0)
        base_taxi = 140 if idx == 0 else 185
        feat = {
            "activeTaxiCount": min(12, q_len * 2 + 2),
            "runwayQueueLen": q_len,
            "heavyRatioAhead": (0.25 if ac_spec["wakeCategory"] == "M" else 0.45) if ml_model else 0.3,
            "unimpededTaxiSec": base_taxi,
            "isSingleRunwayOps": bool(closed_runway_id),
            "bankWaveDensity": 0.55,
        }
        est_cost = predict_taxi_out_with_ml(ml_model, feat) if ml_model else analytic_taxi_congestion_estimate(feat)
        if est_cost < best_cost:
            best_cost = est_cost
            best_dep = rwy

    sorted_arr = sorted(
        arr_candidates,
        key=lambda r: r["lengthM"] if ac_spec["wakeCategory"] == "M" else -r["lengthM"],
    )
    arr_rwy = sorted_arr[0] if sorted_arr else arr_candidates[0]
    return arr_rwy["id"], best_dep["id"]


def _is_stand_feasible(
    stand: Dict[str, Any],
    flight: Dict[str, Any],
    start_sec: int,
    end_sec: int,
    occupancy: Dict[str, List[Dict[str, Any]]],
    stand_map: Dict[str, Dict[str, Any]],
) -> bool:
    ac = get_aircraft_spec(flight["aircraftType"])
    if not code_compatible(ac["icaoCode"], stand["maxCode"]):
        return False
    if stand["kind"] == "CONTACT" and bool(stand["schengen"]) != bool(flight["schengen"]):
        return False

    for occ in occupancy.get(stand["id"], []):
        if _intervals_overlap(
            start_sec,
            end_sec + STAND_TURNAROUND_BUFFER_SEC,
            occ["startSec"],
            occ["endSec"] + STAND_TURNAROUND_BUFFER_SEC,
        ):
            return False

    for nbr_id in stand.get("neighborIds", []):
        for occ in occupancy.get(nbr_id, []):
            if _intervals_overlap(start_sec, end_sec, occ["startSec"], occ["endSec"]):
                if CODE_RANK[ac["icaoCode"]] > CODE_RANK["C"] or CODE_RANK[occ["icaoCode"]] > CODE_RANK["C"]:
                    return False

    for other_id, other_stand in stand_map.items():
        if other_id == stand["id"] or stand["id"] not in other_stand.get("neighborIds", []):
            continue
        for occ in occupancy.get(other_id, []):
            if _intervals_overlap(start_sec, end_sec, occ["startSec"], occ["endSec"]):
                if CODE_RANK[ac["icaoCode"]] > CODE_RANK["C"] or CODE_RANK[occ["icaoCode"]] > CODE_RANK["C"]:
                    return False

    return True


def solve_gate_assignments(
    airport: Dict[str, Any],
    flights: List[Dict[str, Any]],
    mode: str,
    closed_runway_id: str = "",
    previous_stand_by_flight: Optional[Dict[str, str]] = None,
    frozen_flight_ids: Optional[Set[str]] = None,
    current_sim_time_sec: int = 0,
    max_reassignments: Optional[int] = None,
) -> Dict[str, Any]:
    taxi_matrix = _build_taxi_matrix(airport)
    stands = airport.get("stands", [])
    stand_map = {s["id"]: s for s in stands}
    occupancy: Dict[str, List[Dict[str, Any]]] = {s["id"]: [] for s in stands}

    frozen_set = frozen_flight_ids or set()
    prev_map = previous_stand_by_flight or {}

    ordered = sorted(
        flights,
        key=lambda f: (
            0 if f["id"] in frozen_set else 1,
            int(f["scheduledArrivalSec"]) + int(f.get("inboundDelaySec", 0)),
        ),
    )

    assignments: List[Dict[str, Any]] = []
    queue_proxy: Dict[str, int] = {}
    churn_count = 0

    for flight in ordered:
        ac = get_aircraft_spec(flight["aircraftType"])
        actual_arr = int(flight["scheduledArrivalSec"]) + int(flight.get("inboundDelaySec", 0))
        on_block = actual_arr + 170
        tobt = max(on_block + int(ac["minTurnaroundSec"]), int(flight["scheduledDepartureSec"]))
        layover = tobt - on_block

        arr_rwy_id, dep_rwy_id = _select_runways_for_flight(
            airport, flight, closed_runway_id, queue_proxy, mode == "OPTIMIZER_ML"
        )
        queue_proxy[dep_rwy_id] = queue_proxy.get(dep_rwy_id, 0) + 1

        prev_stand_id = prev_map.get(flight["id"])
        is_frozen = flight["id"] in frozen_set

        if is_frozen and prev_stand_id and prev_stand_id in stand_map:
            stand = stand_map[prev_stand_id]
            occupancy[stand["id"]].append(
                {
                    "flightId": flight["id"],
                    "icaoCode": ac["icaoCode"],
                    "startSec": on_block,
                    "endSec": tobt,
                }
            )
            assignments.append(
                {
                    "flightId": flight["id"],
                    "standId": stand["id"],
                    "isRemote": stand["kind"] == "REMOTE",
                    "requiresTow": stand["kind"] == "REMOTE",
                    "towOutSec": None,
                    "towBackSec": None,
                    "standStartSec": on_block,
                    "standEndSec": tobt,
                    "arrivalRunwayId": arr_rwy_id,
                    "departureRunwayId": dep_rwy_id,
                    "taxiCostSec": taxi_matrix.get(f"{arr_rwy_id}->{stand['id']}", 200)
                    + taxi_matrix.get(f"{stand['id']}->{dep_rwy_id}", 200),
                    "changedFromPrevious": False,
                }
            )
            continue

        candidates = [s for s in stands if code_compatible(ac["icaoCode"], s["maxCode"])]

        if mode == "B0_NAIVE":
            chosen = next(
                (s for s in candidates if _is_stand_feasible(s, flight, on_block, tobt + 350, occupancy, stand_map)),
                None,
            )
            start_shift = 0
            if chosen is None:
                chosen = (
                    next(
                        (
                            s
                            for s in candidates
                            if s["kind"] == "REMOTE"
                            and _is_stand_feasible(s, flight, on_block, tobt + 350, occupancy, stand_map)
                        ),
                        None,
                    )
                    or next((s for s in candidates if s["kind"] == "REMOTE"), None)
                    or next((s for s in candidates if bool(s["schengen"]) == bool(flight["schengen"])), None)
                    or candidates[0]
                )
                occs = occupancy.get(chosen["id"], [])
                last_end = max([o["endSec"] + STAND_TURNAROUND_BUFFER_SEC + 350 for o in occs] + [on_block])
                start_shift = max(0, last_end - on_block)

            s_start = on_block + start_shift
            s_end = max(tobt, s_start + int(ac["minTurnaroundSec"]))
            occupancy[chosen["id"]].append(
                {
                    "flightId": flight["id"],
                    "icaoCode": ac["icaoCode"],
                    "startSec": s_start,
                    "endSec": s_end + 350,
                }
            )
            changed = bool(prev_stand_id and prev_stand_id != chosen["id"])
            if changed:
                churn_count += 1
            assignments.append(
                {
                    "flightId": flight["id"],
                    "standId": chosen["id"],
                    "isRemote": chosen["kind"] == "REMOTE",
                    "requiresTow": chosen["kind"] == "REMOTE",
                    "towOutSec": None,
                    "towBackSec": None,
                    "standStartSec": s_start,
                    "standEndSec": s_end,
                    "arrivalRunwayId": arr_rwy_id,
                    "departureRunwayId": dep_rwy_id,
                    "taxiCostSec": taxi_matrix.get(f"{arr_rwy_id}->{chosen['id']}", 220)
                    + taxi_matrix.get(f"{chosen['id']}->{dep_rwy_id}", 220),
                    "changedFromPrevious": changed,
                }
            )
            continue

        # B1 / OPTIMIZER / OPTIMIZER_ML
        best_stand: Optional[Dict[str, Any]] = None
        best_score = float("inf")
        best_start = on_block
        best_end = tobt
        best_tow_out: Optional[int] = None
        best_tow_back: Optional[int] = None

        for stand in candidates:
            if stand["kind"] == "CONTACT" and bool(stand["schengen"]) != bool(flight["schengen"]):
                continue

            feasible_now = _is_stand_feasible(stand, flight, on_block, tobt + 350, occupancy, stand_map)
            cand_start = on_block
            cand_end = tobt
            wait_pen = 0.0

            if not feasible_now:
                occs = sorted(occupancy.get(stand["id"], []), key=lambda o: o["startSec"])
                probe = on_block
                for occ in occs:
                    if _intervals_overlap(
                        probe,
                        probe + layover + STAND_TURNAROUND_BUFFER_SEC + 350,
                        occ["startSec"],
                        occ["endSec"] + STAND_TURNAROUND_BUFFER_SEC,
                    ):
                        probe = max(probe, occ["endSec"] + STAND_TURNAROUND_BUFFER_SEC)
                if not _is_stand_feasible(stand, flight, probe, probe + layover + 350, occupancy, stand_map):
                    continue
                cand_start = probe
                cand_end = probe + layover
                wait_pen = (cand_start - on_block) * 4.5

            taxi_in = taxi_matrix.get(f"{arr_rwy_id}->{stand['id']}", 220)
            taxi_out = taxi_matrix.get(f"{stand['id']}->{dep_rwy_id}", 220)
            taxi_total = taxi_in + taxi_out

            if mode == "B1_HEURISTIC":
                code_waste = (CODE_RANK[stand["maxCode"]] - CODE_RANK[ac["icaoCode"]]) * 90
                remote_pen = 950 if stand["kind"] == "REMOTE" else 0
                score = taxi_total + code_waste + remote_pen + wait_pen
                if score < best_score:
                    best_score = score
                    best_stand = stand
                    best_start = cand_start
                    best_end = cand_end
                continue

            code_waste = (CODE_RANK[stand["maxCode"]] - CODE_RANK[ac["icaoCode"]]) * 65
            affinity_bonus = -75 if flight["airline"] in stand.get("preferredAirlines", []) else 35

            remote_cost = 0.0
            tow_out: Optional[int] = None
            tow_back: Optional[int] = None
            if stand["kind"] == "REMOTE":
                is_long = layover >= 10800 or bool(flight.get("isOvernightLayover"))
                if is_long:
                    remote_cost = stand.get("towTimeSec", 320) * 1.2
                    tow_out = cand_start + 1800
                    tow_back = cand_end - 1800
                else:
                    remote_cost = stand.get("busTimeSec", 420) + stand.get("towTimeSec", 320) * 1.8 + 420

            change_pen = 0.0
            if prev_stand_id and prev_stand_id != stand["id"]:
                mins_until = max(1.0, (on_block - current_sim_time_sec) / 60.0)
                change_pen = 240.0 + 4800.0 / mins_until
                if max_reassignments is not None and churn_count >= max_reassignments:
                    change_pen += 50000.0

            score = taxi_total + code_waste + affinity_bonus + remote_cost + wait_pen + change_pen
            if score < best_score:
                best_score = score
                best_stand = stand
                best_start = cand_start
                best_end = cand_end
                best_tow_out = tow_out
                best_tow_back = tow_back

        if best_stand is None:
            fallback = next((s for s in candidates if s["kind"] == "REMOTE"), None) or candidates[0]
            occs = occupancy.get(fallback["id"], [])
            last_end = max([o["endSec"] + STAND_TURNAROUND_BUFFER_SEC for o in occs] + [on_block])
            best_stand = fallback
            best_start = last_end
            best_end = last_end + layover

        occupancy[best_stand["id"]].append(
            {
                "flightId": flight["id"],
                "icaoCode": ac["icaoCode"],
                "startSec": best_start,
                "endSec": best_end + 350,
            }
        )
        changed = bool(prev_stand_id and prev_stand_id != best_stand["id"])
        if changed:
            churn_count += 1

        assignments.append(
            {
                "flightId": flight["id"],
                "standId": best_stand["id"],
                "isRemote": best_stand["kind"] == "REMOTE",
                "requiresTow": best_stand["kind"] == "REMOTE" or best_tow_out is not None,
                "towOutSec": best_tow_out,
                "towBackSec": best_tow_back,
                "standStartSec": best_start,
                "standEndSec": best_end,
                "arrivalRunwayId": arr_rwy_id,
                "departureRunwayId": dep_rwy_id,
                "taxiCostSec": taxi_matrix.get(f"{arr_rwy_id}->{best_stand['id']}", 200)
                + taxi_matrix.get(f"{best_stand['id']}->{dep_rwy_id}", 200),
                "changedFromPrevious": changed,
            }
        )

    return {"assignments": assignments, "churnCount": churn_count}
