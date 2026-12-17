from __future__ import annotations

import math
from typing import Any, Callable, Dict, List, Optional, Tuple

CODE_RANK: Dict[str, int] = {
    "A": 1,
    "B": 2,
    "C": 3,
    "D": 4,
    "E": 5,
    "F": 6,
}

WAKE_SEPARATION_SEC: Dict[str, Dict[str, int]] = {
    "J": {"J": 120, "H": 120, "M": 180},
    "H": {"J": 96, "H": 96, "M": 120},
    "M": {"J": 72, "H": 72, "M": 72},
}

AIRCRAFT_SPECS: Dict[str, Dict[str, Any]] = {
    "A220": {
        "typeCode": "A220",
        "name": "Airbus A220-300",
        "icaoCode": "C",
        "wakeCategory": "M",
        "wingspanM": 35.1,
        "requiredRunwayM": 1950,
        "minTurnaroundSec": 2100,
        "taxiSpeedMps": 10.8,
        "pushbackDurationSec": 170,
    },
    "A320": {
        "typeCode": "A320",
        "name": "Airbus A320neo",
        "icaoCode": "C",
        "wakeCategory": "M",
        "wingspanM": 35.8,
        "requiredRunwayM": 2100,
        "minTurnaroundSec": 2400,
        "taxiSpeedMps": 10.5,
        "pushbackDurationSec": 180,
    },
    "B737": {
        "typeCode": "B737",
        "name": "Boeing 737-800",
        "icaoCode": "C",
        "wakeCategory": "M",
        "wingspanM": 35.8,
        "requiredRunwayM": 2200,
        "minTurnaroundSec": 2400,
        "taxiSpeedMps": 10.5,
        "pushbackDurationSec": 180,
    },
    "A321": {
        "typeCode": "A321",
        "name": "Airbus A321XLR",
        "icaoCode": "C",
        "wakeCategory": "M",
        "wingspanM": 35.8,
        "requiredRunwayM": 2400,
        "minTurnaroundSec": 2700,
        "taxiSpeedMps": 10.0,
        "pushbackDurationSec": 195,
    },
    "B767": {
        "typeCode": "B767",
        "name": "Boeing 767-300ER",
        "icaoCode": "D",
        "wakeCategory": "H",
        "wingspanM": 47.6,
        "requiredRunwayM": 2550,
        "minTurnaroundSec": 3600,
        "taxiSpeedMps": 9.4,
        "pushbackDurationSec": 220,
    },
    "A330": {
        "typeCode": "A330",
        "name": "Airbus A330-300",
        "icaoCode": "E",
        "wakeCategory": "H",
        "wingspanM": 60.3,
        "requiredRunwayM": 2750,
        "minTurnaroundSec": 4200,
        "taxiSpeedMps": 9.0,
        "pushbackDurationSec": 240,
    },
    "B787": {
        "typeCode": "B787",
        "name": "Boeing 787-9",
        "icaoCode": "E",
        "wakeCategory": "H",
        "wingspanM": 60.1,
        "requiredRunwayM": 2800,
        "minTurnaroundSec": 4200,
        "taxiSpeedMps": 9.2,
        "pushbackDurationSec": 240,
    },
    "A350": {
        "typeCode": "A350",
        "name": "Airbus A350-900",
        "icaoCode": "E",
        "wakeCategory": "H",
        "wingspanM": 64.7,
        "requiredRunwayM": 2800,
        "minTurnaroundSec": 4500,
        "taxiSpeedMps": 9.0,
        "pushbackDurationSec": 250,
    },
    "B777": {
        "typeCode": "B777",
        "name": "Boeing 777-300ER",
        "icaoCode": "E",
        "wakeCategory": "H",
        "wingspanM": 64.8,
        "requiredRunwayM": 3000,
        "minTurnaroundSec": 4500,
        "taxiSpeedMps": 8.8,
        "pushbackDurationSec": 255,
    },
    "A380": {
        "typeCode": "A380",
        "name": "Airbus A380-800",
        "icaoCode": "F",
        "wakeCategory": "J",
        "wingspanM": 79.8,
        "requiredRunwayM": 3200,
        "minTurnaroundSec": 5400,
        "taxiSpeedMps": 8.0,
        "pushbackDurationSec": 300,
    },
}


def get_aircraft_spec(type_code: str) -> Dict[str, Any]:
    upper = (type_code or "A320").strip().upper()
    return AIRCRAFT_SPECS.get(upper, AIRCRAFT_SPECS["A320"])


def code_compatible(aircraft_code: str, max_allowed: str) -> bool:
    return CODE_RANK.get(aircraft_code, 3) <= CODE_RANK.get(max_allowed, 3)


def create_rng(seed: int) -> Callable[[], float]:
    """Deterministic Mulberry32 PRNG matching the original seeded simulation."""
    state = seed & 0xFFFFFFFF

    def _next() -> float:
        nonlocal state
        state = (state + 0x6D2B79F5) & 0xFFFFFFFF
        t = ((state ^ (state >> 15)) * (1 | state)) & 0xFFFFFFFF
        t = (t + (((t ^ (t >> 7)) * (61 | t)) & 0xFFFFFFFF)) ^ t
        t = t & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

    return _next


# ---------------------------------------------------------------------------
# High-Precision WGS84 Geodesy & Conformal Local Projection
# ---------------------------------------------------------------------------

EARTH_METERS_PER_DEG_LAT = 111194.9266


def meters_per_deg_lon(lat_deg: float) -> float:
    return EARTH_METERS_PER_DEG_LAT * max(0.15, math.cos(math.radians(lat_deg)))


def offset_latlon(lat: float, lon: float, east_m: float, north_m: float) -> Tuple[float, float]:
    """Shift a WGS84 point by exact east/north meter offsets."""
    d_lat = north_m / EARTH_METERS_PER_DEG_LAT
    d_lon = east_m / meters_per_deg_lon(lat + d_lat * 0.5)
    return round(lat + d_lat, 7), round(lon + d_lon, 7)


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in meters."""
    r = 6371000.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def true_bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compass true bearing in degrees [0..360) from point 1 to point 2."""
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def latlon_to_xy(
    geo_anchor: Optional[Dict[str, Any]],
    lat: float,
    lon: float,
) -> Tuple[float, float]:
    anchor = geo_anchor or {
        "centerLat": 48.3538,
        "centerLon": 11.7861,
        "scaleMetersPerUnit": 2.35,
        "rotationDeg": 0.0,
    }
    clat = float(anchor["centerLat"])
    clon = float(anchor["centerLon"])
    scale = max(0.05, float(anchor.get("scaleMetersPerUnit", 2.35)))
    rot = math.radians(-float(anchor.get("rotationDeg", 0.0)))

    north_m = (lat - clat) * EARTH_METERS_PER_DEG_LAT
    east_m = (lon - clon) * meters_per_deg_lon(clat)
    dx = east_m * math.cos(rot) - north_m * math.sin(rot)
    dy = east_m * math.sin(rot) + north_m * math.cos(rot)
    return round(1200.0 + dx / scale, 2), round(650.0 - dy / scale, 2)


def xy_to_latlon(
    geo_anchor: Optional[Dict[str, Any]],
    x: float,
    y: float,
) -> Tuple[float, float]:
    anchor = geo_anchor or {
        "centerLat": 48.3538,
        "centerLon": 11.7861,
        "scaleMetersPerUnit": 2.35,
        "rotationDeg": 0.0,
    }
    clat = float(anchor["centerLat"])
    clon = float(anchor["centerLon"])
    scale = max(0.05, float(anchor.get("scaleMetersPerUnit", 2.35)))
    rot = math.radians(float(anchor.get("rotationDeg", 0.0)))

    dx = (x - 1200.0) * scale
    dy = -(y - 650.0) * scale
    east_m = dx * math.cos(rot) - dy * math.sin(rot)
    north_m = dx * math.sin(rot) + dy * math.cos(rot)
    d_lat = north_m / EARTH_METERS_PER_DEG_LAT
    d_lon = east_m / meters_per_deg_lon(clat)
    return round(clat + d_lat, 7), round(clon + d_lon, 7)


def compass_to_canvas_heading(compass_deg: float) -> float:
    return (compass_deg - 90.0 + 360.0) % 360.0


def canvas_bearing_deg(ax: float, ay: float, bx: float, by: float) -> float:
    if abs(bx - ax) < 1e-6 and abs(by - ay) < 1e-6:
        return 0.0
    return (math.degrees(math.atan2(by - ay, bx - ax)) + 360.0) % 360.0
