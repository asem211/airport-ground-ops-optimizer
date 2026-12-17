from __future__ import annotations

from typing import Any, Dict, List, Optional

from .models import CODE_RANK, WAKE_SEPARATION_SEC, code_compatible, get_aircraft_spec

STAND_TURNAROUND_BUFFER_SEC = 300


def _intervals_overlap(a_start: float, a_end: float, b_start: float, b_end: float) -> bool:
    return a_start < b_end and b_start < a_end


def validate_plan(
    airport: Dict[str, Any],
    planned_flights: List[Dict[str, Any]],
    previous_plan: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """
    Independent Plan Validator (The Referee).
    Every baseline (B0, B1) and optimizer plan is audited by identical hard rules.
    """
    violations: List[Dict[str, Any]] = []
    stand_map = {s["id"]: s for s in airport.get("stands", [])}
    node_kind_map = {n["id"]: n["kind"] for n in airport.get("nodes", [])}

    # 1. Stand Compatibility (code, Schengen)
    compat_ok = True
    for pf in planned_flights:
        stand = stand_map.get(pf["standId"])
        ac_spec = get_aircraft_spec(pf["aircraftType"])
        if not stand or not ac_spec:
            compat_ok = False
            violations.append(
                {
                    "rule": "STAND_COMPATIBILITY",
                    "severity": "HARD",
                    "flightId": pf["flightId"],
                    "timeSec": pf["standStartSec"],
                    "message": f"{pf['callsign']} assigned invalid stand {pf['standId']} or unknown aircraft {pf['aircraftType']}.",
                }
            )
            continue
        if not code_compatible(ac_spec["icaoCode"], stand["maxCode"]):
            compat_ok = False
            violations.append(
                {
                    "rule": "STAND_COMPATIBILITY",
                    "severity": "HARD",
                    "flightId": pf["flightId"],
                    "timeSec": pf["standStartSec"],
                    "message": f"{pf['callsign']} (Code {ac_spec['icaoCode']}) exceeds {stand['label']} max Code {stand['maxCode']}.",
                }
            )
        if not pf.get("isRemote") and bool(pf.get("schengen")) != bool(stand.get("schengen")):
            compat_ok = False
            violations.append(
                {
                    "rule": "STAND_COMPATIBILITY",
                    "severity": "HARD",
                    "flightId": pf["flightId"],
                    "timeSec": pf["standStartSec"],
                    "message": f"{pf['callsign']} ({'Schengen' if pf.get('schengen') else 'Non-Schengen'}) mismatched with {stand['label']}.",
                }
            )

    # 2. Stand No-Overlap (with buffer) & Adjacent-Gate Wingspan Caps
    overlap_ok = True
    neighbor_ok = True
    n_pf = len(planned_flights)
    for i in range(n_pf):
        a = planned_flights[i]
        stand_a = stand_map.get(a["standId"])
        nbrs_a = set(stand_a.get("neighborIds", [])) if stand_a else set()
        for j in range(i + 1, n_pf):
            b = planned_flights[j]
            if a["standId"] == b["standId"]:
                if _intervals_overlap(
                    a["standStartSec"],
                    a["standEndSec"] + STAND_TURNAROUND_BUFFER_SEC,
                    b["standStartSec"],
                    b["standEndSec"] + STAND_TURNAROUND_BUFFER_SEC,
                ):
                    overlap_ok = False
                    violations.append(
                        {
                            "rule": "STAND_OVERLAP",
                            "severity": "HARD",
                            "flightId": a["flightId"],
                            "otherFlightId": b["flightId"],
                            "timeSec": max(a["standStartSec"], b["standStartSec"]),
                            "message": f"{a['callsign']} and {b['callsign']} overlap on {a['standId']} (including 5m buffer).",
                        }
                    )
            else:
                stand_b = stand_map.get(b["standId"])
                is_nbr = b["standId"] in nbrs_a or (stand_b is not None and a["standId"] in stand_b.get("neighborIds", []))
                if is_nbr:
                    both_small = (
                        CODE_RANK.get(a["icaoCode"], 3) <= CODE_RANK["C"]
                        and CODE_RANK.get(b["icaoCode"], 3) <= CODE_RANK["C"]
                    )
                    if not both_small and _intervals_overlap(
                        a["standStartSec"], a["standEndSec"], b["standStartSec"], b["standEndSec"]
                    ):
                        neighbor_ok = False
                        violations.append(
                            {
                                "rule": "NEIGHBOR_WINGSPAN_CAP",
                                "severity": "HARD",
                                "flightId": a["flightId"],
                                "otherFlightId": b["flightId"],
                                "timeSec": max(a["standStartSec"], b["standStartSec"]),
                                "message": f"Wide-body wingspan cap violated between {a['callsign']} ({a['standId']}) and {b['callsign']} ({b['standId']}).",
                            }
                        )

    # 3. Taxiway Vertex, Head-On Edge Swap & Runway Crossing Conflicts
    taxi_ok = True
    nodes_by_id: Dict[str, List[Dict[str, Any]]] = {}
    edges_by_id: Dict[str, List[Dict[str, Any]]] = {}
    for pf in planned_flights:
        for r in pf.get("nodeReservations", []):
            nid = r["nodeId"]
            kind = node_kind_map.get(nid, "")
            if (
                nid.startswith("STAND_")
                or nid.startswith("AIR_")
                or kind in ("GATE", "REMOTE_STAND", "AIR_APPROACH", "AIR_CLIMBOUT")
            ):
                continue
            nodes_by_id.setdefault(nid, []).append(r)
        for er in pf.get("edgeReservations", []):
            edges_by_id.setdefault(er["edgeId"], []).append(er)

    for node_id, rlist in nodes_by_id.items():
        rlist.sort(key=lambda x: x["startSec"])
        for i in range(len(rlist) - 1):
            cur = rlist[i]
            nxt = rlist[i + 1]
            if cur["flightId"] != nxt["flightId"] and cur["endSec"] > nxt["startSec"]:
                taxi_ok = False
                violations.append(
                    {
                        "rule": "VERTEX_CONFLICT",
                        "severity": "HARD",
                        "flightId": cur["flightId"],
                        "otherFlightId": nxt["flightId"],
                        "timeSec": nxt["startSec"],
                        "message": f"Vertex conflict at {node_id} between {cur['flightId']} and {nxt['flightId']} at t={nxt['startSec']}s.",
                    }
                )

    for edge_id, elist in edges_by_id.items():
        elist.sort(key=lambda x: x["startSec"])
        for i in range(len(elist)):
            a = elist[i]
            for j in range(i + 1, len(elist)):
                b = elist[j]
                if b["startSec"] >= a["endSec"]:
                    break
                if a["flightId"] == b["flightId"]:
                    continue
                is_head_on = a["fromNodeId"] == b["toNodeId"] and a["toNodeId"] == b["fromNodeId"]
                if is_head_on:
                    taxi_ok = False
                    violations.append(
                        {
                            "rule": "EDGE_SWAP_CONFLICT",
                            "severity": "HARD",
                            "flightId": a["flightId"],
                            "otherFlightId": b["flightId"],
                            "timeSec": b["startSec"],
                            "message": f"Head-on conflict on {edge_id} between {a['flightId']} and {b['flightId']}.",
                        }
                    )
                elif a.get("isRunwayCrossing") or b.get("isRunwayCrossing"):
                    taxi_ok = False
                    violations.append(
                        {
                            "rule": "RUNWAY_CROSSING_CONFLICT",
                            "severity": "HARD",
                            "flightId": a["flightId"],
                            "otherFlightId": b["flightId"],
                            "timeSec": b["startSec"],
                            "message": f"Simultaneous runway crossing on {edge_id} ({a['flightId']} & {b['flightId']}).",
                        }
                    )

    # 4. Runway Departure Wake Separation Matrix S(leader, follower)
    wake_ok = True
    by_runway: Dict[str, List[Dict[str, Any]]] = {}
    for pf in planned_flights:
        by_runway.setdefault(pf["departureRunwayId"], []).append(pf)

    for rwy_id, rlist in by_runway.items():
        rlist.sort(key=lambda x: x["ttotSec"])
        for i in range(len(rlist) - 1):
            leader = rlist[i]
            follower = rlist[i + 1]
            req_sep = WAKE_SEPARATION_SEC[leader["wakeCategory"]][follower["wakeCategory"]]
            actual_sep = follower["ttotSec"] - leader["ttotSec"]
            if actual_sep < req_sep:
                wake_ok = False
                violations.append(
                    {
                        "rule": "WAKE_SEPARATION",
                        "severity": "HARD",
                        "flightId": follower["flightId"],
                        "otherFlightId": leader["flightId"],
                        "timeSec": follower["ttotSec"],
                        "message": f"RWY {rwy_id}: {follower['callsign']} ({follower['wakeCategory']}) departs {actual_sep}s after {leader['callsign']} ({leader['wakeCategory']}), requires {req_sep}s.",
                    }
                )

    # 5. Frozen Horizon Check
    frozen_ok = True
    if previous_plan:
        prev_map = {p["flightId"]: p for p in previous_plan}
        for pf in planned_flights:
            prev = prev_map.get(pf["flightId"])
            if prev and prev.get("frozen") and prev["standId"] != pf["standId"]:
                frozen_ok = False
                violations.append(
                    {
                        "rule": "FROZEN_HORIZON_BREACH",
                        "severity": "HARD",
                        "flightId": pf["flightId"],
                        "timeSec": pf["standStartSec"],
                        "message": f"Frozen flight {pf['callsign']} changed gate {prev['standId']} -> {pf['standId']}.",
                    }
                )

    return {
        "valid": len(violations) == 0,
        "violations": violations,
        "checks": [
            {
                "name": "Stand Code & Schengen Compatibility",
                "passed": compat_ok,
                "detail": (
                    "All aircraft meet stand wingspan and Schengen boundaries."
                    if compat_ok
                    else "Stand compatibility breach detected."
                ),
            },
            {
                "name": "Stand No-Overlap & Buffer",
                "passed": overlap_ok,
                "detail": (
                    "Zero gate overlaps with 5-min turnaround buffer."
                    if overlap_ok
                    else "Overlapping gate occupancy found."
                ),
            },
            {
                "name": "Adjacent Gate Wingspan Caps",
                "passed": neighbor_ok,
                "detail": (
                    "All neighbor wingspan restrictions satisfied."
                    if neighbor_ok
                    else "Wide-body neighbor cap violated."
                ),
            },
            {
                "name": "SIPP Taxiway & Crossing Reservations",
                "passed": taxi_ok,
                "detail": (
                    "Zero vertex, head-on, or runway-crossing conflicts."
                    if taxi_ok
                    else "Taxiway reservation conflict detected."
                ),
            },
            {
                "name": "ICAO Wake Vortex Separation S(i,j)",
                "passed": wake_ok,
                "detail": (
                    "All departure wake separations meet ICAO matrix."
                    if wake_ok
                    else "Wake separation minimum breached."
                ),
            },
            {
                "name": "Frozen Horizon Stability Lock",
                "passed": frozen_ok,
                "detail": (
                    "Locked flights remained untouched during replanning."
                    if frozen_ok
                    else "Frozen flight altered."
                ),
            },
        ],
    }
