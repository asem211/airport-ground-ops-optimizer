from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

from .models import WAKE_SEPARATION_SEC

LOGGER = logging.getLogger("aeroturn.runway_sequencer")

try:
    from ortools.sat.python import cp_model
except ImportError:
    cp_model = None


def _solve_exact_window(
    items: List[Dict[str, Any]],
    init_ttot: int,
    init_wake: Optional[str],
    start_pos: int,
    max_shift: int,
) -> List[Dict[str, Any]]:
    best_cost = float("inf")
    best_seq = list(items)
    n = len(items)
    used = [False] * n
    curr_seq: List[Dict[str, Any]] = []

    def dfs(depth: int, prev_ttot: int, prev_wake: Optional[str], cost_acc: float) -> None:
        nonlocal best_cost, best_seq
        if cost_acc >= best_cost:
            return
        if depth == n:
            best_cost = cost_acc
            best_seq = list(curr_seq)
            return
        target_pos = start_pos + depth
        for i in range(n):
            if used[i]:
                continue
            item = items[i]
            if abs(target_pos - item["origIdx"]) > max_shift:
                continue
            sep = WAKE_SEPARATION_SEC[prev_wake][item["wakeCategory"]] if prev_wake else 0
            ttot = max(item["earliestTakeoffSec"], prev_ttot + sep)
            delay = max(0, ttot - item["scheduledTakeoffSec"])
            step_cost = delay + (ttot - item["earliestTakeoffSec"]) * 0.25

            used[i] = True
            curr_seq.append(item)
            dfs(depth + 1, ttot, item["wakeCategory"], cost_acc + step_cost)
            curr_seq.pop()
            used[i] = False

    dfs(0, init_ttot, init_wake, 0.0)
    return best_seq


def _solve_runway_cpsat(
    runway_id: str,
    items: List[Dict[str, Any]],
) -> Optional[List[Dict[str, Any]]]:
    if cp_model is None:
        LOGGER.info("runway solver path=fallback runway=%s reason=ortools-unavailable", runway_id)
        return None
    if not items:
        return []

    model = cp_model.CpModel()
    n = len(items)
    ranks = [
        model.NewIntVar(0, max(0, n - 1), f"rank_{runway_id}_{i}")
        for i in range(n)
    ]
    model.AddAllDifferent(ranks)

    max_horizon = max(
        86400,
        max(int(item["earliestTakeoffSec"]) for item in items) + 3600,
    )
    ttot = [
        model.NewIntVar(
            int(item["earliestTakeoffSec"]),
            max_horizon,
            f"ttot_{runway_id}_{i}",
        )
        for i, item in enumerate(items)
    ]

    for i in range(n):
        for j in range(i + 1, n):
            i_before_j = model.NewBoolVar(f"before_{runway_id}_{i}_{j}")
            model.Add(ranks[i] <= ranks[j] - 1).OnlyEnforceIf(i_before_j)
            model.Add(ranks[j] <= ranks[i] - 1).OnlyEnforceIf(i_before_j.Not())
            sep_i_j = WAKE_SEPARATION_SEC[
                items[i]["wakeCategory"]
            ][items[j]["wakeCategory"]]
            sep_j_i = WAKE_SEPARATION_SEC[
                items[j]["wakeCategory"]
            ][items[i]["wakeCategory"]]
            model.Add(ttot[j] >= ttot[i] + sep_i_j).OnlyEnforceIf(i_before_j)
            model.Add(ttot[i] >= ttot[j] + sep_j_i).OnlyEnforceIf(i_before_j.Not())

    objective_terms: List[Any] = []
    for i, item in enumerate(items):
        scheduled = int(item["scheduledTakeoffSec"])
        delay = model.NewIntVar(0, max_horizon, f"delay_{runway_id}_{i}")
        model.AddMaxEquality(delay, [ttot[i] - scheduled, 0])
        objective_terms.append(delay)

    model.Minimize(sum(objective_terms))
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = 3.0
    solver.parameters.random_seed = 777
    solver.parameters.num_search_workers = 1
    status = solver.Solve(model)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        LOGGER.info(
            "runway solver path=fallback runway=%s reason=cpsat-status status=%s",
            runway_id,
            solver.StatusName(status),
        )
        return None

    sequenced = sorted(
        [
            {
                "item": item,
                "rank": solver.Value(ranks[i]),
                "ttot": solver.Value(ttot[i]),
            }
            for i, item in enumerate(items)
        ],
        key=lambda entry: entry["rank"],
    )
    results: List[Dict[str, Any]] = []
    for entry in sequenced:
        item = entry["item"]
        ttot_sec = int(entry["ttot"])
        results.append(
            {
                "flightId": item["flightId"],
                "runwayId": runway_id,
                "ttotSec": ttot_sec,
                "delaySec": max(0, ttot_sec - int(item["scheduledTakeoffSec"])),
            }
        )
    LOGGER.info(
        "runway solver path=cpsat runway=%s status=%s flights=%s",
        runway_id,
        solver.StatusName(status),
        len(items),
    )
    return results


def sequence_departures(
    candidates: List[Dict[str, Any]],
    mode: str,
) -> List[Dict[str, Any]]:
    """
    Sequence departures per runway subject to ICAO wake separation matrix S(i,j):
    - B0_NAIVE: strict FIFO
    - B1_HEURISTIC: greedy lookahead (window 3)
    - OPTIMIZER / OPTIMIZER_ML: windowed exact branch-and-bound with max_shift <= 3
    """
    by_runway: Dict[str, List[Dict[str, Any]]] = {}
    for c in candidates:
        by_runway.setdefault(c["runwayId"], []).append(c)

    results: List[Dict[str, Any]] = []

    for rwy_id, items in by_runway.items():
        fifo = sorted(items, key=lambda x: x["earliestTakeoffSec"])

        if mode in ("OPTIMIZER", "OPTIMIZER_ML"):
            cpsat_results = _solve_runway_cpsat(rwy_id, fifo)
            if cpsat_results is not None:
                results.extend(cpsat_results)
                continue

        if mode == "B0_NAIVE":
            last_ttot = -9999
            last_wake: Optional[str] = None
            for item in fifo:
                sep = WAKE_SEPARATION_SEC[last_wake][item["wakeCategory"]] if last_wake else 0
                ttot = max(item["earliestTakeoffSec"], last_ttot + sep)
                results.append(
                    {
                        "flightId": item["flightId"],
                        "runwayId": rwy_id,
                        "ttotSec": ttot,
                        "delaySec": max(0, ttot - item["scheduledTakeoffSec"]),
                    }
                )
                last_ttot = ttot
                last_wake = item["wakeCategory"]
            continue

        if mode == "B1_HEURISTIC":
            remaining = list(fifo)
            last_ttot = -9999
            last_wake = None
            while remaining:
                window_size = min(3, len(remaining))
                best_idx = 0
                best_ttot = 10**12
                for i in range(window_size):
                    cand = remaining[i]
                    sep = WAKE_SEPARATION_SEC[last_wake][cand["wakeCategory"]] if last_wake else 0
                    ttot = max(cand["earliestTakeoffSec"], last_ttot + sep)
                    if ttot < best_ttot:
                        best_ttot = ttot
                        best_idx = i
                chosen = remaining.pop(best_idx)
                results.append(
                    {
                        "flightId": chosen["flightId"],
                        "runwayId": rwy_id,
                        "ttotSec": best_ttot,
                        "delaySec": max(0, best_ttot - chosen["scheduledTakeoffSec"]),
                    }
                )
                last_ttot = best_ttot
                last_wake = chosen["wakeCategory"]
            continue

        # OPTIMIZER / OPTIMIZER_ML: Sliding window exact search (window=6, bounded shift=3)
        remaining = [{**c, "origIdx": idx} for idx, c in enumerate(fifo)]
        last_ttot = -9999
        last_wake = None
        pos = 0

        while remaining:
            w_len = min(6, len(remaining))
            window_slice = remaining[:w_len]
            best_order = _solve_exact_window(window_slice, last_ttot, last_wake, pos, 3)
            picked = best_order[0]
            sep = WAKE_SEPARATION_SEC[last_wake][picked["wakeCategory"]] if last_wake else 0
            ttot = max(picked["earliestTakeoffSec"], last_ttot + sep)

            results.append(
                {
                    "flightId": picked["flightId"],
                    "runwayId": rwy_id,
                    "ttotSec": ttot,
                    "delaySec": max(0, ttot - picked["scheduledTakeoffSec"]),
                }
            )
            last_ttot = ttot
            last_wake = picked["wakeCategory"]
            pos += 1
            for idx, r in enumerate(remaining):
                if r["flightId"] == picked["flightId"]:
                    remaining.pop(idx)
                    break

    return results
