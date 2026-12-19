from __future__ import annotations

import math
from typing import Any, Dict, List

from .models import create_rng

WORLD_W = 2400.0
WORLD_H = 1300.0


def build_weather_field(
    scenario: Dict[str, Any],
    airport: Dict[str, Any],
    start_sec: int,
    end_sec: int,
) -> Dict[str, Any]:
    """Deterministically generate weather radar precipitation cells and a wind vector grid."""
    preset_id = str(scenario.get("id") or "normal_day")
    seed = int(scenario.get("seed") or 101) + sum(ord(c) for c in str(airport.get("id") or "eddm"))
    rng = create_rng(seed)

    # Meteorological "from" direction in degrees (0 = North, 90 = East, 270 = West)
    wind_from_deg = float(scenario.get("windDirectionDeg") or 270.0) % 360.0
    delay_rate = float(scenario.get("delayRatePct") or 12.0)

    is_storm = (
        preset_id == "storm_bank"
        or "storm" in str(scenario.get("name") or "").lower()
        or "storm" in str(scenario.get("disruptionTag") or "").lower()
        or delay_rate >= 35.0
    )
    is_wet = is_storm or preset_id in ("peak_bank", "runway_closure") or delay_rate >= 18.0

    if is_storm:
        condition = "CONVECTIVE_STORM"
        label = "Convective Rain Band"
        base_speed_kt = 24.0 + round(rng() * 8.0, 1)
        gust_kt = round(base_speed_kt + 11.0 + rng() * 6.0, 1)
        cell_count = 7
        visibility_km = 3.2
    elif is_wet:
        condition = "MODERATE_SHOWERS"
        label = "Scattered Showers"
        base_speed_kt = 14.0 + round(rng() * 5.0, 1)
        gust_kt = round(base_speed_kt + 6.0 + rng() * 4.0, 1)
        cell_count = 5
        visibility_km = 7.5
    else:
        condition = "LIGHT_CELLS"
        label = "Light Passing Cells"
        base_speed_kt = 9.0 + round(rng() * 4.0, 1)
        gust_kt = round(base_speed_kt + 3.0 + rng() * 3.0, 1)
        cell_count = 3
        visibility_km = 10.0

    # Downwind canvas bearing: wind blowing FROM 270° (west) travels TOWARDS 90° (east -> +x)
    # In screen coordinates (x right = East, y down = South), downwind unit vector:
    wind_to_rad = math.radians((wind_from_deg + 180.0) % 360.0)
    downwind_ux = math.sin(wind_to_rad)
    downwind_uy = -math.cos(wind_to_rad)
    # Convert knots to subtle schematic world-units per simulation second (cells drift visibly across bank)
    drift_scale = 0.08 if is_storm else 0.045
    base_drift_vx = downwind_ux * base_speed_kt * drift_scale
    base_drift_vy = downwind_uy * base_speed_kt * drift_scale

    span_sec = max(1800.0, float(end_sec - start_sec))
    cells: List[Dict[str, Any]] = []
    for idx in range(cell_count):
        # Position primary storm cells across the airfield so radar overlay is immediately informative
        if idx == 0:
            cx = 720.0 + (rng() - 0.5) * 320.0
            cy = 480.0 + (rng() - 0.5) * 260.0
        elif idx == 1:
            cx = 1520.0 + (rng() - 0.5) * 360.0
            cy = 740.0 + (rng() - 0.5) * 280.0
        else:
            cx = 260.0 + rng() * (WORLD_W - 520.0)
            cy = 180.0 + rng() * (WORLD_H - 360.0)

        # Back-shift slightly by half-bank drift so cells traverse airfield smoothly
        cx_start = cx - base_drift_vx * (span_sec * 0.08)
        cy_start = cy - base_drift_vy * (span_sec * 0.08)

        if is_storm:
            dbz = round(42.0 + rng() * 20.0, 1) if idx < 3 else round(28.0 + rng() * 18.0, 1)
            rx = round(170.0 + rng() * 170.0, 1)
            ry = round(105.0 + rng() * 115.0, 1)
        elif is_wet:
            dbz = round(34.0 + rng() * 17.0, 1) if idx < 2 else round(20.0 + rng() * 16.0, 1)
            rx = round(140.0 + rng() * 150.0, 1)
            ry = round(90.0 + rng() * 95.0, 1)
        else:
            dbz = round(18.0 + rng() * 16.0, 1)
            rx = round(130.0 + rng() * 130.0, 1)
            ry = round(80.0 + rng() * 80.0, 1)

        # Align cell elongation roughly with wind axis +/- variance
        align_deg = (wind_from_deg + 90.0 + (rng() - 0.5) * 42.0) % 180.0
        cells.append(
            {
                "id": f"WX_CELL_{idx + 1}",
                "x0": round(cx_start, 1),
                "y0": round(cy_start, 1),
                "rx": rx,
                "ry": ry,
                "rotationDeg": round(align_deg, 1),
                "dbz": dbz,
                "driftVx": round(base_drift_vx * (0.82 + rng() * 0.36), 4),
                "driftVy": round(base_drift_vy * (0.82 + rng() * 0.36), 4),
                "phase": round(rng() * math.tau, 3),
            }
        )

    # Generate structured wind vector grid across the 2400x1300 world canvas
    wind_vectors: List[Dict[str, Any]] = []
    cols = 8
    rows = 5
    pad_x = 180.0
    pad_y = 140.0
    step_x = (WORLD_W - 2.0 * pad_x) / (cols - 1)
    step_y = (WORLD_H - 2.0 * pad_y) / (rows - 1)

    for r in range(rows):
        for c in range(cols):
            gx = pad_x + c * step_x
            gy = pad_y + r * step_y
            # Local spatial shear based on proximity to convective cells
            shear_deg = (rng() - 0.5) * (18.0 if is_storm else 10.0)
            local_boost = 0.0
            for cell in cells:
                dist = math.hypot(gx - (cell["x0"] + base_drift_vx * 400.0), gy - (cell["y0"] + base_drift_vy * 400.0))
                if dist < max(cell["rx"], cell["ry"]) * 1.3:
                    weight = max(0.0, 1.0 - dist / (max(cell["rx"], cell["ry"]) * 1.3))
                    local_boost += weight * (8.5 if cell["dbz"] >= 45.0 else 4.0)
            spd = round(max(4.0, base_speed_kt + local_boost + (rng() - 0.5) * 3.5), 1)
            local_from = (wind_from_deg + shear_deg) % 360.0
            wind_vectors.append(
                {
                    "id": f"WV_{r}_{c}",
                    "x": round(gx, 1),
                    "y": round(gy, 1),
                    "fromDeg": round(local_from, 1),
                    "toDeg": round((local_from + 180.0) % 360.0, 1),
                    "speedKt": spd,
                    "phase": round(rng() * math.tau, 3),
                }
            )

    return {
        "condition": condition,
        "label": label,
        "referenceSec": int(start_sec),
        "windFromDeg": int(round(wind_from_deg)) % 360,
        "windSpeedKt": round(base_speed_kt, 1),
        "gustKt": round(gust_kt, 1),
        "visibilityKm": visibility_km,
        "maxDbz": round(max((c["dbz"] for c in cells), default=0.0), 1),
        "cells": cells,
        "windVectors": wind_vectors,
    }
