from __future__ import annotations

import math
from typing import Any, Dict, List, Optional

from .models import create_rng

_CACHED_MODEL: Optional[Dict[str, Any]] = None


def _featurize(f: Dict[str, Any]) -> List[float]:
    return [
        float(f["activeTaxiCount"]),
        float(f["runwayQueueLen"]),
        float(f["heavyRatioAhead"]),
        float(f["unimpededTaxiSec"]),
        1.0 if f["isSingleRunwayOps"] else 0.0,
        float(f["bankWaveDensity"]),
    ]


def analytic_taxi_congestion_estimate(f: Dict[str, Any]) -> int:
    return int(round(f["unimpededTaxiSec"] + f["runwayQueueLen"] * 85 + f["activeTaxiCount"] * 8))


def train_ml_congestion_model(seed: int = 777) -> Dict[str, Any]:
    rng = create_rng(seed)
    sample_count = 600
    x_rows: List[List[float]] = []
    y_rows: List[int] = []
    analytic_preds: List[int] = []

    for _ in range(sample_count):
        active_taxi = int(rng() * 14)
        rwy_q = int(rng() * 10)
        heavy_ratio = round(rng() * 0.75, 2)
        unimpeded = 95 + int(rng() * 130)
        single_rwy = rng() < 0.25
        wave_density = round(rng(), 2)

        feat = {
            "activeTaxiCount": active_taxi,
            "runwayQueueLen": rwy_q,
            "heavyRatioAhead": heavy_ratio,
            "unimpededTaxiSec": unimpeded,
            "isSingleRunwayOps": single_rwy,
            "bankWaveDensity": wave_density,
        }

        sep_per_lead = 72.0 + heavy_ratio * 58.0
        queue_delay = rwy_q * sep_per_lead * (1.38 if single_rwy else 1.0)
        taxi_conflict = (max(0, active_taxi - 3) ** 1.35) * (7.5 + wave_density * 6.5)
        noise = (rng() - 0.5) * 18.0
        actual = max(unimpeded, int(round(unimpeded + queue_delay + taxi_conflict + noise)))

        x_rows.append(_featurize(feat))
        y_rows.append(actual)
        analytic_preds.append(analytic_taxi_congestion_estimate(feat))

    train_n = 450
    base_mean = sum(y_rows[:train_n]) / train_n
    preds = [base_mean] * train_n
    learning_rate = 0.16
    num_stumps = 28
    stumps: List[Dict[str, Any]] = []

    for _ in range(num_stumps):
        residuals = [y_rows[i] - preds[i] for i in range(train_n)]
        best_loss = float("inf")
        best_stump = {"featureIndex": 0, "threshold": 0.0, "leftVal": 0.0, "rightVal": 0.0}

        for f_idx in range(6):
            vals = sorted({x_rows[i][f_idx] for i in range(train_n)})
            step = max(1, len(vals) // 10)
            for vi in range(0, len(vals), step):
                thr = vals[vi]
                l_sum = 0.0
                l_cnt = 0
                r_sum = 0.0
                r_cnt = 0
                for i in range(train_n):
                    if x_rows[i][f_idx] <= thr:
                        l_sum += residuals[i]
                        l_cnt += 1
                    else:
                        r_sum += residuals[i]
                        r_cnt += 1
                if l_cnt == 0 or r_cnt == 0:
                    continue
                l_mean = l_sum / l_cnt
                r_mean = r_sum / r_cnt
                sse = 0.0
                for i in range(train_n):
                    pred = l_mean if x_rows[i][f_idx] <= thr else r_mean
                    diff = residuals[i] - pred
                    sse += diff * diff
                if sse < best_loss:
                    best_loss = sse
                    best_stump = {
                        "featureIndex": f_idx,
                        "threshold": thr,
                        "leftVal": l_mean,
                        "rightVal": r_mean,
                    }

        stumps.append(best_stump)
        fi = int(best_stump["featureIndex"])
        thr = float(best_stump["threshold"])
        lv = float(best_stump["leftVal"])
        rv = float(best_stump["rightVal"])
        for i in range(train_n):
            preds[i] += learning_rate * (lv if x_rows[i][fi] <= thr else rv)

    analytic_err = 0.0
    ml_err = 0.0
    val_count = sample_count - train_n
    for i in range(train_n, sample_count):
        ml_pred = base_mean
        row = x_rows[i]
        for st in stumps:
            ml_pred += learning_rate * (
                st["leftVal"] if row[st["featureIndex"]] <= st["threshold"] else st["rightVal"]
            )
        ml_err += abs(y_rows[i] - ml_pred)
        analytic_err += abs(y_rows[i] - analytic_preds[i])

    return {
        "baseMean": base_mean,
        "stumps": stumps,
        "learningRate": learning_rate,
        "analyticMaeSec": round(analytic_err / val_count, 1),
        "mlMaeSec": round(ml_err / val_count, 1),
        "trainingSamples": train_n,
    }


def get_ml_congestion_model() -> Dict[str, Any]:
    global _CACHED_MODEL
    if _CACHED_MODEL is None:
        _CACHED_MODEL = train_ml_congestion_model(777)
    return _CACHED_MODEL


def predict_taxi_out_with_ml(model: Dict[str, Any], features: Dict[str, Any]) -> int:
    vec = _featurize(features)
    pred = float(model["baseMean"])
    lr = float(model["learningRate"])
    for st in model["stumps"]:
        pred += lr * (st["leftVal"] if vec[st["featureIndex"]] <= st["threshold"] else st["rightVal"])
    return max(int(features["unimpededTaxiSec"]), int(round(pred)))
