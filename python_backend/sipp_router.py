from __future__ import annotations

import heapq
import math
from typing import Any, Dict, List, Optional, Set, Tuple

from .models import code_compatible, haversine_m

VERTEX_BUFFER_SEC = 10
EDGE_FOLLOW_GAP_SEC = 12


class ReservationTable:
    def __init__(self) -> None:
        self.node_busy: Dict[str, List[Dict[str, int]]] = {}
        self.edge_busy: Dict[str, List[Dict[str, Any]]] = {}
        self.parking_nodes: Set[str] = set()

    def register_airport(self, airport: Dict[str, Any]) -> None:
        for n in airport.get("nodes", []):
            if n["kind"] in ("GATE", "REMOTE_STAND", "AIR_APPROACH", "AIR_CLIMBOUT"):
                self.parking_nodes.add(n["id"])

    def _is_parking_or_air(self, node_id: str) -> bool:
        return (
            node_id.startswith("STAND_")
            or node_id.startswith("AIR_")
            or node_id in self.parking_nodes
        )

    def get_safe_intervals(self, node_id: str, horizon_end: int = 86400) -> List[Dict[str, int]]:
        if self._is_parking_or_air(node_id):
            return [{"startSec": 0, "endSec": horizon_end}]
        busy = sorted(self.node_busy.get(node_id, []), key=lambda b: b["startSec"])
        safe: List[Dict[str, int]] = []
        cursor = 0
        for b in busy:
            if b["startSec"] > cursor:
                safe.append({"startSec": cursor, "endSec": b["startSec"]})
            if b["endSec"] > cursor:
                cursor = b["endSec"]
        if cursor < horizon_end:
            safe.append({"startSec": cursor, "endSec": horizon_end})
        return safe

    def find_earliest_edge_traversal(
        self,
        edge: Dict[str, Any],
        frm: str,
        to: str,
        earliest_depart: int,
        latest_depart: int,
        duration_sec: int,
    ) -> Optional[int]:
        recs = self.edge_busy.get(edge["id"], [])
        t = earliest_depart
        is_cross = bool(edge.get("isRunwayCrossing"))

        for _ in range(120):
            if t > latest_depart:
                return None
            arrival = t + duration_sec
            conflict = False
            for r in recs:
                is_head_on = r["from"] == to and r["to"] == frm
                if is_head_on or is_cross or r["isCrossing"]:
                    if t < r["endSec"] and r["startSec"] < arrival:
                        t = int(r["endSec"])
                        conflict = True
                        break
                elif r["from"] == frm and r["to"] == to:
                    if abs(t - r["startSec"]) < EDGE_FOLLOW_GAP_SEC or abs(arrival - r["endSec"]) < EDGE_FOLLOW_GAP_SEC:
                        t = max(t + 1, int(r["startSec"]) + EDGE_FOLLOW_GAP_SEC)
                        conflict = True
                        break
            if not conflict:
                return t
        return None

    def commit(self, node_res: List[Dict[str, Any]], edge_res: List[Dict[str, Any]]) -> None:
        for nr in node_res:
            nid = nr["nodeId"]
            if self._is_parking_or_air(nid):
                continue
            self.node_busy.setdefault(nid, []).append(
                {"startSec": int(nr["startSec"]), "endSec": int(nr["endSec"])}
            )
        for er in edge_res:
            self.edge_busy.setdefault(er["edgeId"], []).append(
                {
                    "flightId": er["flightId"],
                    "from": er["fromNodeId"],
                    "to": er["toNodeId"],
                    "startSec": int(er["startSec"]),
                    "endSec": int(er["endSec"]),
                    "isCrossing": bool(er.get("isRunwayCrossing")),
                }
            )


def _compute_unimpeded_sec(
    adj: Dict[str, List[Tuple[str, Dict[str, Any], int]]],
    start: str,
    goal: str,
) -> int:
    dist: Dict[str, int] = {start: 0}
    pq: List[Tuple[int, str]] = [(0, start)]
    while pq:
        d, u = heapq.heappop(pq)
        if u == goal:
            return d
        if d > dist.get(u, 10**12):
            continue
        for nxt, _edge, sec in adj.get(u, []):
            nd = d + sec
            if nd < dist.get(nxt, 10**12):
                dist[nxt] = nd
                heapq.heappush(pq, (nd, nxt))
    return 180


def _compute_shortest_node_sequence(
    adj: Dict[str, List[Tuple[str, Dict[str, Any], int]]],
    start: str,
    goal: str,
) -> Tuple[List[str], List[Dict[str, Any]]]:
    dist: Dict[str, int] = {start: 0}
    prev: Dict[str, Tuple[str, Dict[str, Any]]] = {}
    pq: List[Tuple[int, str]] = [(0, start)]
    while pq:
        d, u = heapq.heappop(pq)
        if u == goal:
            break
        if d > dist.get(u, 10**12):
            continue
        for nxt, edge, sec in adj.get(u, []):
            nd = d + sec
            if nd < dist.get(nxt, 10**12):
                dist[nxt] = nd
                prev[nxt] = (u, edge)
                heapq.heappush(pq, (nd, nxt))

    nodes: List[str] = []
    edges: List[Dict[str, Any]] = []
    curr = goal
    while curr and curr != start:
        nodes.insert(0, curr)
        p = prev.get(curr)
        if not p:
            break
        edges.insert(0, p[1])
        curr = p[0]
    nodes.insert(0, start)
    return nodes, edges


def plan_sipp_route(
    airport: Dict[str, Any],
    table: ReservationTable,
    flight_id: str,
    start_node_id: str,
    goal_node_id: str,
    start_time_sec: int,
    icao_code: str,
    speed_mps: float,
    mode: str,
) -> Dict[str, Any]:
    """
    Prioritized SIPP (Safe Interval Path Planning) over the airfield graph using
    true geodesic distance (meters) heuristic for admissibility.
    """
    table.register_airport(airport)
    node_map = {n["id"]: n for n in airport.get("nodes", [])}
    goal_node = node_map.get(goal_node_id)
    scale = float((airport.get("geoAnchor") or {}).get("scaleMetersPerUnit", 2.35))

    adj: Dict[str, List[Tuple[str, Dict[str, Any], int]]] = {}
    for e in airport.get("edges", []):
        if not code_compatible(icao_code, e["maxCode"]):
            continue
        spd = min(float(e["speedLimitMps"]), float(speed_mps))
        sec = max(5, int(round(float(e["lengthM"]) / max(2.0, spd))))
        adj.setdefault(e["from"], []).append((e["to"], e, sec))
        if e.get("bidirectional", True):
            adj.setdefault(e["to"], []).append((e["from"], e, sec))

    unimpeded_sec = _compute_unimpeded_sec(adj, start_node_id, goal_node_id)

    def heuristic(node_id: str) -> int:
        n = node_map.get(node_id)
        if not n or not goal_node:
            return 0
        if n.get("lat") is not None and goal_node.get("lat") is not None:
            meters = haversine_m(n["lat"], n["lon"], goal_node["lat"], goal_node["lon"])
        else:
            meters = math.hypot(n["x"] - goal_node["x"], n["y"] - goal_node["y"]) * scale
        return int(round(meters / max(4.0, float(speed_mps))))

    safe_cache: Dict[str, List[Dict[str, int]]] = {}

    def get_safe(nid: str) -> List[Dict[str, int]]:
        if nid not in safe_cache:
            safe_cache[nid] = table.get_safe_intervals(nid)
        return safe_cache[nid]

    start_intervals = get_safe(start_node_id)
    init_interval_idx = -1
    for idx, iv in enumerate(start_intervals):
        if iv["startSec"] <= start_time_sec < iv["endSec"]:
            init_interval_idx = idx
            break
    actual_start = start_time_sec
    if init_interval_idx == -1:
        for idx, iv in enumerate(start_intervals):
            if iv["startSec"] >= start_time_sec:
                init_interval_idx = idx
                break
        if init_interval_idx == -1:
            init_interval_idx = 0
        actual_start = max(start_time_sec, start_intervals[init_interval_idx]["startSec"])

    all_states: List[Dict[str, Any]] = [
        {
            "nodeId": start_node_id,
            "intervalIdx": init_interval_idx,
            "gTime": actual_start,
            "fCost": actual_start + heuristic(start_node_id),
            "parentIdx": -1,
            "viaEdge": None,
            "departTime": actual_start,
        }
    ]
    open_pq: List[Tuple[int, int]] = [(all_states[0]["fCost"], 0)]
    closed: Dict[str, int] = {}
    goal_state_idx = -1

    while open_pq:
        _fcost, curr_idx = heapq.heappop(open_pq)
        curr = all_states[curr_idx]
        if curr["nodeId"] == goal_node_id:
            goal_state_idx = curr_idx
            break

        key = f"{curr['nodeId']}:{curr['intervalIdx']}"
        if closed.get(key, 10**12) <= curr["gTime"]:
            continue
        closed[key] = curr["gTime"]

        curr_ivs = get_safe(curr["nodeId"])
        curr_iv = (
            curr_ivs[curr["intervalIdx"]]
            if curr["intervalIdx"] < len(curr_ivs)
            else {"startSec": curr["gTime"], "endSec": curr["gTime"] + 3600}
        )

        for nxt_node, edge, step_sec in adj.get(curr["nodeId"], []):
            next_ivs = get_safe(nxt_node)
            max_dep = min(curr_iv["endSec"] - VERTEX_BUFFER_SEC, curr["gTime"] + 1800)
            if max_dep < curr["gTime"]:
                continue

            for iv_idx, next_iv in enumerate(next_ivs):
                if next_iv["endSec"] <= curr["gTime"] + step_sec:
                    continue
                if next_iv["startSec"] > max_dep + step_sec:
                    break

                earliest_dep = max(curr["gTime"], next_iv["startSec"] - step_sec)
                if earliest_dep > max_dep:
                    continue

                dep_time = table.find_earliest_edge_traversal(
                    edge, curr["nodeId"], nxt_node, earliest_dep, max_dep, step_sec
                )
                if dep_time is None:
                    continue

                arr_time = dep_time + step_sec
                if arr_time + VERTEX_BUFFER_SEC > next_iv["endSec"]:
                    continue

                nxt_key = f"{nxt_node}:{iv_idx}"
                if closed.get(nxt_key, 10**12) <= arr_time:
                    continue

                nxt_state = {
                    "nodeId": nxt_node,
                    "intervalIdx": iv_idx,
                    "gTime": arr_time,
                    "fCost": arr_time + heuristic(nxt_node),
                    "parentIdx": curr_idx,
                    "viaEdge": edge,
                    "departTime": dep_time,
                }
                nxt_idx = len(all_states)
                all_states.append(nxt_state)
                heapq.heappush(open_pq, (nxt_state["fCost"], nxt_idx))

    # Deadlock safety fallback: hold at stand until path clears
    if goal_state_idx == -1:
        direct_nodes, direct_edges = _compute_shortest_node_sequence(adj, start_node_id, goal_node_id)
        node_entry_times: List[int] = []
        node_res: List[Dict[str, Any]] = []
        edge_res: List[Dict[str, Any]] = []
        t = start_time_sec
        for nid in direct_nodes:
            ivs = get_safe(nid)
            if ivs:
                t = max(t, ivs[-1]["startSec"])
        held_at_stand = max(0, t - start_time_sec)
        for i, nid in enumerate(direct_nodes):
            node_entry_times.append(t)
            if i < len(direct_edges):
                e = direct_edges[i]
                dur = max(5, int(round(float(e["lengthM"]) / max(2.0, min(float(e["speedLimitMps"]), float(speed_mps))))))
                safe_dep = table.find_earliest_edge_traversal(
                    e, direct_nodes[i], direct_nodes[i + 1], t, t + 3600, dur
                )
                if safe_dep is None:
                    safe_dep = t
                edge_res.append(
                    {
                        "flightId": flight_id,
                        "edgeId": e["id"],
                        "fromNodeId": direct_nodes[i],
                        "toNodeId": direct_nodes[i + 1],
                        "startSec": safe_dep,
                        "endSec": safe_dep + dur,
                        "isRunwayCrossing": bool(e.get("isRunwayCrossing")),
                    }
                )
                node_res.append(
                    {
                        "flightId": flight_id,
                        "nodeId": nid,
                        "startSec": t,
                        "endSec": safe_dep + dur + VERTEX_BUFFER_SEC,
                    }
                )
                t = safe_dep + dur
            else:
                node_res.append(
                    {
                        "flightId": flight_id,
                        "nodeId": nid,
                        "startSec": t,
                        "endSec": t + VERTEX_BUFFER_SEC,
                    }
                )
        return {
            "nodeIds": direct_nodes,
            "nodeEntryTimes": node_entry_times,
            "nodeReservations": node_res,
            "edgeReservations": edge_res,
            "arrivalSec": t,
            "unimpededSec": unimpeded_sec,
            "waitSec": held_at_stand,
            "heldAtStandSec": held_at_stand,
        }

    # Reconstruct chain
    chain: List[Dict[str, Any]] = []
    cursor = goal_state_idx
    while cursor != -1:
        st = all_states[cursor]
        chain.insert(0, st)
        cursor = st["parentIdx"]

    node_ids = [s["nodeId"] for s in chain]
    node_entry_times = [s["gTime"] for s in chain]
    node_res = []
    edge_res = []

    for i, st in enumerate(chain):
        next_depart = chain[i + 1]["departTime"] if i + 1 < len(chain) else st["gTime"]
        node_res.append(
            {
                "flightId": flight_id,
                "nodeId": st["nodeId"],
                "startSec": st["gTime"],
                "endSec": max(st["gTime"] + VERTEX_BUFFER_SEC, next_depart + VERTEX_BUFFER_SEC),
            }
        )
        if i + 1 < len(chain) and chain[i + 1]["viaEdge"] is not None:
            e = chain[i + 1]["viaEdge"]
            edge_res.append(
                {
                    "flightId": flight_id,
                    "edgeId": e["id"],
                    "fromNodeId": st["nodeId"],
                    "toNodeId": chain[i + 1]["nodeId"],
                    "startSec": chain[i + 1]["departTime"],
                    "endSec": chain[i + 1]["gTime"],
                    "isRunwayCrossing": bool(e.get("isRunwayCrossing")),
                }
            )

    arrival_sec = chain[-1]["gTime"]
    total_elapsed = arrival_sec - start_time_sec
    wait_sec = max(0, total_elapsed - unimpeded_sec)
    return {
        "nodeIds": node_ids,
        "nodeEntryTimes": node_entry_times,
        "nodeReservations": node_res,
        "edgeReservations": edge_res,
        "arrivalSec": arrival_sec,
        "unimpededSec": unimpeded_sec,
        "waitSec": wait_sec,
        "heldAtStandSec": max(0, actual_start - start_time_sec),
    }
