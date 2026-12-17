from __future__ import annotations

import math
from typing import Any, Dict, List, Optional

from .airports import EDDM_AIRPORT
from .ml_predictor import get_ml_congestion_model
from .simulation import build_scenario_config, run_simulation

MODE_LABELS: Dict[str, str] = {
    "B0_NAIVE": "B0 Naive (FCFS)",
    "B1_HEURISTIC": "B1 Smart Heuristic",
    "OPTIMIZER": "Optimizer (CP-SAT + SIPP)",
    "OPTIMIZER_ML": "Optimizer + ML Predictor",
}


def _percentile(sorted_vals: List[float], p: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = min(len(sorted_vals) - 1, max(0, int(math.floor((p / 100.0) * len(sorted_vals)))))
    return round(sorted_vals[idx], 2)


def _mean(vals: List[float]) -> float:
    if not vals:
        return 0.0
    return round(sum(vals) / len(vals), 2)


def _std_dev(vals: List[float], avg: float) -> float:
    if len(vals) <= 1:
        return 0.0
    var = sum((v - avg) ** 2 for v in vals) / len(vals)
    return round(math.sqrt(var), 2)


def run_multi_seed_benchmark(
    preset_id: str,
    seed_count: int = 30,
    base_seed: int = 1000,
    airport: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    apt = airport or EDDM_AIRPORT
    modes = ["B0_NAIVE", "B1_HEURISTIC", "OPTIMIZER", "OPTIMIZER_ML"]
    scenario_meta = build_scenario_config(preset_id, {"seed": base_seed}, airport=apt)
    ml_model = get_ml_congestion_model()

    mode_stats: List[Dict[str, Any]] = []
    for mode in modes:
        delays: List[float] = []
        taxis: List[float] = []
        throughputs: List[float] = []
        churns: List[float] = []
        compute_times: List[float] = []
        total_violations = 0

        for s in range(seed_count):
            cfg = build_scenario_config(preset_id, {"seed": base_seed + s * 7}, airport=apt)
            res = run_simulation(cfg, mode, apt)
            delays.append(res["kpis"]["avgDelayMin"])
            taxis.append(res["kpis"]["avgTaxiOutMin"])
            throughputs.append(res["kpis"]["throughputPerHr"])
            churns.append(res["kpis"]["planChurnCount"])
            compute_times.append(res["kpis"]["computeTimeMs"])
            total_violations += res["kpis"]["validatorViolations"]

        sorted_delays = sorted(delays)
        avg_delay = _mean(delays)
        mode_stats.append(
            {
                "mode": mode,
                "label": MODE_LABELS[mode],
                "meanDelayMin": avg_delay,
                "sdDelayMin": _std_dev(delays, avg_delay),
                "p10DelayMin": _percentile(sorted_delays, 10),
                "p90DelayMin": _percentile(sorted_delays, 90),
                "meanTaxiOutMin": _mean(taxis),
                "meanThroughputPerHr": _mean(throughputs),
                "meanChurn": _mean(churns),
                "totalViolations": total_violations,
                "meanComputeMs": _mean(compute_times),
            }
        )

    imp_pct = round(
        ((ml_model["analyticMaeSec"] - ml_model["mlMaeSec"]) / max(1.0, ml_model["analyticMaeSec"])) * 100.0,
        1,
    )

    return {
        "scenarioId": scenario_meta["id"],
        "scenarioName": scenario_meta["name"],
        "seedCount": seed_count,
        "modes": mode_stats,
        "mlMetrics": {
            "analyticMaeSec": ml_model["analyticMaeSec"],
            "mlMaeSec": ml_model["mlMaeSec"],
            "improvementPct": imp_pct,
            "trainingSamples": ml_model["trainingSamples"],
        },
    }
