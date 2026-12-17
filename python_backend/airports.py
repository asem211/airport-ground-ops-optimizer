from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

from .models import (
    EARTH_METERS_PER_DEG_LAT,
    code_compatible,
    haversine_m,
    latlon_to_xy,
    meters_per_deg_lon,
    offset_latlon,
    true_bearing_deg,
    xy_to_latlon,
)


def _oriented_rect_latlon(
    center_lat: float,
    center_lon: float,
    length_m: float,
    width_m: float,
    axis_bearing_deg: float,
) -> List[List[float]]:
    """Build a 4-corner WGS84 polygon centered at (center_lat, center_lon)."""
    rad = math.radians(axis_bearing_deg)
    ux = math.sin(rad)
    uy = math.cos(rad)
    nx = uy
    ny = -ux
    hl = length_m / 2.0
    hw = width_m / 2.0
    corners_m = [
        (-hl * ux - hw * nx, -hl * uy - hw * ny),
        (hl * ux - hw * nx, hl * uy - hw * ny),
        (hl * ux + hw * nx, hl * uy + hw * ny),
        (-hl * ux + hw * nx, -hl * uy + hw * ny),
    ]
    pts: List[List[float]] = []
    for em, nm in corners_m:
        lat, lon = offset_latlon(center_lat, center_lon, em, nm)
        pts.append([lat, lon])
    return pts


def _runway_polygon_latlon(
    thr_lat: float,
    thr_lon: float,
    end_lat: float,
    end_lon: float,
    width_m: float = 48.0,
) -> List[List[float]]:
    """Build exact 4-corner WGS84 asphalt polygon from runway threshold to opposite end."""
    brg = true_bearing_deg(thr_lat, thr_lon, end_lat, end_lon)
    rad = math.radians(brg)
    ux = math.sin(rad)
    uy = math.cos(rad)
    nx = uy
    ny = -ux
    hw = max(12.0, width_m / 2.0)
    pad_m = 30.0
    p1 = offset_latlon(thr_lat, thr_lon, -ux * pad_m - nx * hw, -uy * pad_m - ny * hw)
    p2 = offset_latlon(end_lat, end_lon, ux * pad_m - nx * hw, uy * pad_m - ny * hw)
    p3 = offset_latlon(end_lat, end_lon, ux * pad_m + nx * hw, uy * pad_m + ny * hw)
    p4 = offset_latlon(thr_lat, thr_lon, -ux * pad_m + nx * hw, -uy * pad_m + ny * hw)
    return [list(p1), list(p2), list(p3), list(p4)]


class _WgsGraphBuilder:
    def __init__(self, elevation_ft: float, center_lat: float, center_lon: float) -> None:
        self.elevation_ft = elevation_ft
        self.center_lat = center_lat
        self.center_lon = center_lon
        self.nodes: List[Dict[str, Any]] = []
        self.node_map: Dict[str, Dict[str, Any]] = {}
        self.edges: List[Dict[str, Any]] = []
        self.stands: List[Dict[str, Any]] = []
        self.runways: List[Dict[str, Any]] = []
        self.terminals: List[Dict[str, Any]] = []
        self.aprons: List[Dict[str, Any]] = []

    def add_node(
        self,
        nid: str,
        label: str,
        kind: str,
        lat: float,
        lon: float,
        elev_ft: Optional[float] = None,
    ) -> Dict[str, Any]:
        n = {
            "id": nid,
            "label": label,
            "kind": kind,
            "lat": round(lat, 7),
            "lon": round(lon, 7),
            "x": 0.0,
            "y": 0.0,
            "elevationFt": elev_ft if elev_ft is not None else self.elevation_ft,
        }
        self.nodes.append(n)
        self.node_map[nid] = n
        return n

    def add_edge(
        self,
        eid: str,
        frm: str,
        to: str,
        bidirectional: bool = True,
        max_code: str = "F",
        speed_limit_mps: float = 11.0,
        is_runway_crossing: bool = False,
        is_service_road: bool = False,
    ) -> None:
        a = self.node_map.get(frm)
        b = self.node_map.get(to)
        if not a or not b:
            raise ValueError(f"Invalid edge {eid}: missing {frm} -> {to}")
        dist_m = max(40, int(round(haversine_m(a["lat"], a["lon"], b["lat"], b["lon"]))))
        edge: Dict[str, Any] = {
            "id": eid,
            "from": frm,
            "to": to,
            "lengthM": dist_m,
            "bidirectional": bidirectional,
            "maxCode": max_code,
            "speedLimitMps": speed_limit_mps,
        }
        if is_runway_crossing:
            edge["isRunwayCrossing"] = True
        if is_service_road:
            edge["isServiceRoad"] = True
        self.edges.append(edge)

    def add_wgs_runway(
        self,
        rid: str,
        name: str,
        thr_lat: float,
        thr_lon: float,
        end_lat: float,
        end_lon: float,
        length_m: int,
        hold_side_sign: int,
        exit_twy_nodes: Tuple[str, str],
        hold_connect_twy: str,
        end_connect_twy: Optional[str] = None,
        usage: str = "BOTH",
        hold_offset_m: float = 125.0,
    ) -> None:
        brg = true_bearing_deg(thr_lat, thr_lon, end_lat, end_lon)
        rad = math.radians(brg)
        ux = math.sin(rad)
        uy = math.cos(rad)
        # Right-hand perpendicular in East/North meters
        nx = uy
        ny = -ux

        def interp(frac: float, perp_m: float = 0.0) -> Tuple[float, float]:
            lat = thr_lat + (end_lat - thr_lat) * frac
            lon = thr_lon + (end_lon - thr_lon) * frac
            if abs(perp_m) > 0.01:
                return offset_latlon(lat, lon, nx * perp_m, ny * perp_m)
            return round(lat, 7), round(lon, 7)

        app_lat, app_lon = offset_latlon(thr_lat, thr_lon, -ux * 2200.0, -uy * 2200.0)
        clb_lat, clb_lon = offset_latlon(end_lat, end_lon, ux * 2200.0, uy * 2200.0)
        ex1_lat, ex1_lon = interp(0.42)
        xing_lat, xing_lon = interp(0.55)
        ex2_lat, ex2_lon = interp(0.78)
        hold_lat, hold_lon = offset_latlon(
            thr_lat,
            thr_lon,
            ux * 95.0 + nx * hold_side_sign * hold_offset_m,
            uy * 95.0 + ny * hold_side_sign * hold_offset_m,
        )

        app_id = f"AIR_APP_{rid}"
        clb_id = f"AIR_DEP_{rid}"
        thr_id = f"RWY_{rid}_THR"
        ex1_id = f"RWY_{rid}_E1"
        xing_id = f"RWY_{rid}_X1"
        ex2_id = f"RWY_{rid}_E2"
        end_id = f"RWY_{rid}_END"
        hold_id = f"HP_{rid}"

        self.add_node(app_id, f"Final {rid}", "AIR_APPROACH", app_lat, app_lon, self.elevation_ft + 1400)
        self.add_node(clb_id, f"Climb {rid}", "AIR_CLIMBOUT", clb_lat, clb_lon, self.elevation_ft + 1600)
        self.add_node(thr_id, f"{rid} THR", "RWY_ENTRY", thr_lat, thr_lon)
        self.add_node(ex1_id, f"{rid} E1", "RWY_EXIT", ex1_lat, ex1_lon)
        self.add_node(xing_id, f"{rid} X1", "RWY_CROSSING", xing_lat, xing_lon)
        self.add_node(ex2_id, f"{rid} E2", "RWY_EXIT", ex2_lat, ex2_lon)
        self.add_node(end_id, f"{rid} END", "RWY_ENTRY", end_lat, end_lon)
        self.add_node(hold_id, f"HP {rid}", "HOLD_POINT", hold_lat, hold_lon)

        self.add_edge(f"E_APP_{rid}", app_id, thr_id, bidirectional=False, speed_limit_mps=70.0)
        self.add_edge(f"E_DEP_{rid}", end_id, clb_id, bidirectional=False, speed_limit_mps=75.0)
        self.add_edge(f"E_R_{rid}_1", thr_id, ex1_id, bidirectional=True, speed_limit_mps=45.0)
        self.add_edge(f"E_R_{rid}_2", ex1_id, xing_id, bidirectional=True, speed_limit_mps=45.0)
        self.add_edge(f"E_R_{rid}_3", xing_id, ex2_id, bidirectional=True, speed_limit_mps=45.0)
        self.add_edge(f"E_R_{rid}_4", ex2_id, end_id, bidirectional=True, speed_limit_mps=45.0)

        self.add_edge(f"E_HP_{rid}", hold_id, thr_id, bidirectional=False, speed_limit_mps=9.0)
        self.add_edge(f"E_HP_CONN_{rid}", hold_connect_twy, hold_id, bidirectional=True, speed_limit_mps=11.0)
        self.add_edge(f"E_EX1_{rid}", ex1_id, exit_twy_nodes[0], bidirectional=True, speed_limit_mps=12.0)
        self.add_edge(f"E_EX2_{rid}", ex2_id, exit_twy_nodes[1], bidirectional=True, speed_limit_mps=12.0)
        if end_connect_twy:
            self.add_edge(f"E_END_CONN_{rid}", end_id, end_connect_twy, bidirectional=True, speed_limit_mps=10.0)

        self.runways.append(
            {
                "id": rid,
                "name": name,
                "lengthM": length_m,
                "widthM": 48,
                "thresholdNodeId": thr_id,
                "endNodeId": end_id,
                "holdingPointNodeId": hold_id,
                "exitNodeIds": [ex1_id, ex2_id],
                "crossingNodeIds": [xing_id],
                "approachNodeId": app_id,
                "climboutNodeId": clb_id,
                "headingDeg": round(brg, 1),
                "yMeters": 0,
                "usage": usage,
            }
        )

    def add_stand(
        self,
        sid: str,
        label: str,
        lat: float,
        lon: float,
        twy_node_id: str,
        kind: str,
        terminal: str,
        schengen: bool,
        max_code: str,
        neighbor_ids: List[str],
        preferred_airlines: List[str],
    ) -> None:
        node_id = f"STAND_{sid}"
        self.add_node(node_id, sid, "REMOTE_STAND" if kind == "REMOTE" else "GATE", lat, lon)
        self.add_edge(f"E_{sid}_{twy_node_id}", twy_node_id, node_id, bidirectional=True, max_code=max_code, speed_limit_mps=6.0)
        self.stands.append(
            {
                "id": sid,
                "nodeId": node_id,
                "label": label,
                "kind": kind,
                "terminal": terminal,
                "schengen": schengen,
                "maxCode": max_code,
                "neighborIds": neighbor_ids,
                "preferredAirlines": preferred_airlines,
                "busTimeSec": 420 if kind == "REMOTE" else 0,
                "towTimeSec": 360 if kind == "REMOTE" else 0,
            }
        )

    def add_terminal_rect(
        self,
        tid: str,
        label: str,
        center_lat: float,
        center_lon: float,
        length_m: float,
        width_m: float,
        bearing_deg: float,
        schengen: bool,
    ) -> None:
        poly_ll = _oriented_rect_latlon(center_lat, center_lon, length_m, width_m, bearing_deg)
        self.terminals.append(
            {
                "id": tid,
                "label": label,
                "shape": "RECT",
                "schengen": schengen,
                "centerLat": round(center_lat, 7),
                "centerLon": round(center_lon, 7),
                "polygonLatLon": poly_ll,
                "x": 0.0,
                "y": 0.0,
                "width": 0.0,
                "height": 0.0,
            }
        )

    def add_terminal_circle(
        self,
        tid: str,
        label: str,
        center_lat: float,
        center_lon: float,
        radius_m: float,
        schengen: bool,
    ) -> None:
        poly_ll: List[List[float]] = []
        for deg in range(0, 360, 15):
            rad = math.radians(deg)
            la, lo = offset_latlon(center_lat, center_lon, radius_m * math.cos(rad), radius_m * math.sin(rad))
            poly_ll.append([la, lo])
        self.terminals.append(
            {
                "id": tid,
                "label": label,
                "shape": "CIRCLE",
                "schengen": schengen,
                "centerLat": round(center_lat, 7),
                "centerLon": round(center_lon, 7),
                "radiusM": radius_m,
                "polygonLatLon": poly_ll,
                "x": 0.0,
                "y": 0.0,
                "width": 0.0,
                "height": 0.0,
            }
        )

    def add_apron_latlon(self, aid: str, points_ll: List[List[float]]) -> None:
        self.aprons.append(
            {
                "id": aid,
                "latLonPoints": [[round(p[0], 7), round(p[1], 7)] for p in points_ll],
                "points": [],
            }
        )

    def finalize(self, aid: str, name: str, iata: str, icao: str) -> Dict[str, Any]:
        """Compute conformal isotropic schematic projection (x,y in 2400x1300) directly from WGS84 lat/lon."""
        ground = [n for n in self.nodes if not n["kind"].startswith("AIR_")]
        lats = [n["lat"] for n in ground]
        lons = [n["lon"] for n in ground]
        for ap in self.aprons:
            for p in ap.get("latLonPoints", []):
                lats.append(p[0])
                lons.append(p[1])

        min_lat, max_lat = min(lats), max(lats)
        min_lon, max_lon = min(lons), max(lons)
        mid_lat = (min_lat + max_lat) / 2.0
        mid_lon = (min_lon + max_lon) / 2.0

        span_north_m = max(400.0, (max_lat - min_lat) * EARTH_METERS_PER_DEG_LAT)
        span_east_m = max(400.0, (max_lon - min_lon) * meters_per_deg_lon(mid_lat))

        # Fit ground airfield cleanly into [210..2190] x [130..1170]
        target_w = 1960.0
        target_h = 1020.0
        scale_m_per_unit = max(span_east_m / target_w, span_north_m / target_h)

        geo_anchor = {
            "centerLat": round(mid_lat, 7),
            "centerLon": round(mid_lon, 7),
            "scaleMetersPerUnit": round(scale_m_per_unit, 4),
            "rotationDeg": 0.0,
        }

        for n in self.nodes:
            x, y = latlon_to_xy(geo_anchor, n["lat"], n["lon"])
            n["x"] = x
            n["y"] = y

        for t in self.terminals:
            poly_xy: List[List[float]] = []
            xs: List[float] = []
            ys: List[float] = []
            for p in t["polygonLatLon"]:
                px, py = latlon_to_xy(geo_anchor, p[0], p[1])
                poly_xy.append([px, py])
                xs.append(px)
                ys.append(py)
            t["polygonXy"] = poly_xy
            t["x"] = round(min(xs), 2)
            t["y"] = round(min(ys), 2)
            t["width"] = round(max(xs) - min(xs), 2)
            t["height"] = round(max(ys) - min(ys), 2)

        for ap in self.aprons:
            pts_xy: List[List[float]] = []
            for p in ap["latLonPoints"]:
                px, py = latlon_to_xy(geo_anchor, p[0], p[1])
                pts_xy.append([px, py])
            ap["points"] = pts_xy

        for rwy in self.runways:
            thr = self.node_map[rwy["thresholdNodeId"]]
            end = self.node_map[rwy["endNodeId"]]
            rwy["yMeters"] = int(round((thr["y"] + end["y"]) / 2.0))
            poly_ll = _runway_polygon_latlon(
                thr["lat"],
                thr["lon"],
                end["lat"],
                end["lon"],
                float(rwy.get("widthM") or 48.0),
            )
            rwy["polygonLatLon"] = poly_ll
            rwy["polygonXy"] = [list(latlon_to_xy(geo_anchor, p[0], p[1])) for p in poly_ll]

        return {
            "id": aid,
            "name": name,
            "iata": iata,
            "icao": icao,
            "fieldElevationFt": self.elevation_ft,
            "geoAnchor": geo_anchor,
            "terminals": self.terminals,
            "aprons": self.aprons,
            "nodes": self.nodes,
            "edges": self.edges,
            "stands": self.stands,
            "runways": self.runways,
        }


# ---------------------------------------------------------------------------
# 1. EDDM — Munich International Airport (48.3538, 11.7861)
# Staggered parallel runways 26R/08L (North) & 26L/08R (South), T1, T2 + Satellite
# ---------------------------------------------------------------------------
def _build_eddm() -> Dict[str, Any]:
    g = _WgsGraphBuilder(1487, 48.3538, 11.7861)

    # North parallel taxiways (south of 26R/08L)
    g.add_node("TWY_N1", "N1", "TAXI_INT", 48.3646, 11.7685)
    g.add_node("TWY_N2", "N2", "TAXI_INT", 48.3631, 11.7875)
    g.add_node("TWY_N3", "N3", "TAXI_INT", 48.3619, 11.8035)
    g.add_node("TWY_N4", "N4", "TAXI_INT", 48.3609, 11.8165)

    # West & East cross-taxiway bridges connecting North & South airfields around T1/T2
    g.add_node("TWY_W1", "W1", "TAXI_INT", 48.3578, 11.7738)
    g.add_node("TWY_W2", "W2", "TAXI_INT", 48.3510, 11.7730)
    g.add_node("TWY_E1", "E1", "TAXI_INT", 48.3572, 11.8018)
    g.add_node("TWY_E2", "E2", "TAXI_INT", 48.3502, 11.8010)

    # T1 West Apron Taxiways & T2 East Apron Taxiways
    g.add_node("TWY_A1", "A1", "TAXI_INT", 48.3578, 11.7788)
    g.add_node("TWY_A2", "A2", "TAXI_INT", 48.3548, 11.7785)
    g.add_node("TWY_A3", "A3", "TAXI_INT", 48.3516, 11.7782)
    g.add_node("TWY_B1", "B1", "TAXI_INT", 48.3575, 11.7938)
    g.add_node("TWY_B2", "B2", "TAXI_INT", 48.3542, 11.7935)
    g.add_node("TWY_B3", "B3", "TAXI_INT", 48.3508, 11.7932)

    # South parallel taxiways (north of 26L/08R)
    g.add_node("TWY_S1", "S1", "TAXI_INT", 48.3472, 11.7530)
    g.add_node("TWY_S2", "S2", "TAXI_INT", 48.3458, 11.7725)
    g.add_node("TWY_S3", "S3", "TAXI_INT", 48.3446, 11.7875)
    g.add_node("TWY_S4", "S4", "TAXI_INT", 48.3434, 11.8015)

    # North Remote Apron Entry (across North Runway or East bridge)
    g.add_node("TWY_R_ENTRY", "Rem Apron", "TAXI_INT", 48.3596, 11.7975)
    g.add_node("SVC_DEPOT", "GSE Depot", "SERVICE_NODE", 48.3544, 11.7862)

    sp_lines = [
        ["TWY_N1", "TWY_N2", "TWY_N3", "TWY_N4"],
        ["TWY_S1", "TWY_S2", "TWY_S3", "TWY_S4"],
        ["TWY_N1", "TWY_W1", "TWY_W2", "TWY_S2"],
        ["TWY_N3", "TWY_E1", "TWY_E2", "TWY_S4"],
        ["TWY_N2", "TWY_A1", "TWY_A2", "TWY_A3", "TWY_S3"],
        ["TWY_N2", "TWY_B1", "TWY_B2", "TWY_B3", "TWY_S3"],
    ]
    for li, ln in enumerate(sp_lines):
        for i in range(len(ln) - 1):
            g.add_edge(f"E_MUC_L_{li}_{i}", ln[i], ln[i + 1], bidirectional=True, speed_limit_mps=12.0)

    g.add_edge("E_MUC_WA1", "TWY_W1", "TWY_A1", bidirectional=True, speed_limit_mps=11.0)
    g.add_edge("E_MUC_WA2", "TWY_W2", "TWY_A3", bidirectional=True, speed_limit_mps=11.0)
    g.add_edge("E_MUC_EB1", "TWY_E1", "TWY_B1", bidirectional=True, speed_limit_mps=11.0)
    g.add_edge("E_MUC_EB2", "TWY_E2", "TWY_B3", bidirectional=True, speed_limit_mps=11.0)
    g.add_edge("E_MUC_AB_N", "TWY_A1", "TWY_B1", bidirectional=True, speed_limit_mps=11.0)
    g.add_edge("E_MUC_AB_S", "TWY_A3", "TWY_B3", bidirectional=True, speed_limit_mps=11.0)
    g.add_edge("E_MUC_REM", "TWY_N3", "TWY_R_ENTRY", bidirectional=True, speed_limit_mps=10.0)
    g.add_edge("E_MUC_REM_B", "TWY_B1", "TWY_R_ENTRY", bidirectional=True, speed_limit_mps=10.0)

    # Exact AIP Runways: 26R/08L (North) & 26L/08R (South), West flow 276.6°
    g.add_wgs_runway(
        "26R",
        "RWY 08L / 26R (North)",
        48.362767,
        11.821172,
        48.366886,
        11.767550,
        4000,
        hold_side_sign=-1,
        exit_twy_nodes=("TWY_N2", "TWY_N1"),
        hold_connect_twy="TWY_N4",
        end_connect_twy="TWY_N1",
    )
    g.add_wgs_runway(
        "26L",
        "RWY 08R / 26L (South)",
        48.340669,
        11.804614,
        48.344797,
        11.751017,
        4000,
        hold_side_sign=1,
        exit_twy_nodes=("TWY_S3", "TWY_S1"),
        hold_connect_twy="TWY_S4",
        end_connect_twy="TWY_S1",
    )

    # Real Terminal 1 (West), Terminal 2 (East), and T2 Satellite buildings (N-S concourses)
    g.add_terminal_rect("T1_MUC", "TERMINAL 1 (Modules A–E)", 48.3547, 11.7824, 920.0, 110.0, 6.6, True)
    g.add_terminal_rect("T2_MUC", "TERMINAL 2 (Main)", 48.3540, 11.7902, 880.0, 125.0, 6.6, False)
    g.add_terminal_rect("T2_SAT", "T2 Satellite", 48.3536, 11.7972, 620.0, 80.0, 6.6, False)

    g.add_apron_latlon(
        "MUC_T1_APRON",
        [[48.3586, 11.7765], [48.3582, 11.7845], [48.3504, 11.7835], [48.3508, 11.7755]],
    )
    g.add_apron_latlon(
        "MUC_T2_APRON",
        [[48.3585, 11.7895], [48.3581, 11.7995], [48.3496, 11.7988], [48.3500, 11.7888]],
    )

    stand_defs = [
        ("G1", 48.3574, 11.7808, "TWY_A1", "CONTACT", "T1", True, "C", ["G2"], ["DLH", "EWG"]),
        ("G2", 48.3561, 11.7806, "TWY_A1", "CONTACT", "T1", True, "C", ["G1", "G3"], ["DLH", "AUA"]),
        ("G3", 48.3548, 11.7804, "TWY_A2", "CONTACT", "T1", True, "E", ["G2", "G4"], ["DLH", "AFR"]),
        ("G4", 48.3535, 11.7802, "TWY_A2", "CONTACT", "T1", True, "E", ["G3", "G5"], ["DLH", "KLM"]),
        ("G5", 48.3522, 11.7800, "TWY_A3", "CONTACT", "T1", True, "E", ["G4", "G6"], ["DLH", "SWR"]),
        ("G6", 48.3511, 11.7798, "TWY_A3", "CONTACT", "T1", True, "C", ["G5"], ["EWG", "RYR"]),
        ("G7", 48.3568, 11.7920, "TWY_B1", "CONTACT", "T2", False, "E", ["G8"], ["BAW", "UAL"]),
        ("G8", 48.3550, 11.7918, "TWY_B2", "CONTACT", "T2", False, "F", ["G7", "G9"], ["UAE", "DLH"]),
        ("G9", 48.3532, 11.7916, "TWY_B2", "CONTACT", "T2", False, "E", ["G8", "G10"], ["UAL", "BAW"]),
        ("G10", 48.3516, 11.7914, "TWY_B3", "CONTACT", "T2", False, "F", ["G9"], ["UAE", "SIA"]),
        ("R1", 48.3602, 11.7945, "TWY_R_ENTRY", "REMOTE", "REMOTE", True, "C", [], []),
        ("R2", 48.3600, 11.7968, "TWY_R_ENTRY", "REMOTE", "REMOTE", True, "E", [], []),
        ("R3", 48.3596, 11.7995, "TWY_R_ENTRY", "REMOTE", "REMOTE", False, "F", [], []),
        ("R4", 48.3586, 11.8005, "TWY_E1", "REMOTE", "REMOTE", False, "F", [], []),
    ]
    for s in stand_defs:
        g.add_stand(s[0], f"Stand {s[0]}", s[1], s[2], s[3], s[4], s[5], s[6], s[7], s[8], s[9])

    return g.finalize("eddm_sim", "EDDM — Munich International Airport", "MUC", "EDDM")


# ---------------------------------------------------------------------------
# 2. KJFK — John F. Kennedy International (40.6413, -73.7781)
# Real FAA AIP runway coordinates + Central Terminal Area horseshoe (T1, T4, T5, T7, T8)
# ---------------------------------------------------------------------------
def _build_kjfk() -> Dict[str, Any]:
    g = _WgsGraphBuilder(13, 40.6413, -73.7781)

    # Outer Loop Alpha & Inner Loop Bravo encircling the Central Terminal Area horseshoe
    loop_a_coords = [
        ("TWY_A_NW", "A1", 40.6498, -73.7928),
        ("TWY_A_N", "A2", 40.6512, -73.7825),
        ("TWY_A_NE", "A3", 40.6488, -73.7720),
        ("TWY_A_E", "A4", 40.6442, -73.7712),
        ("TWY_A_SE", "A5", 40.6398, -73.7775),
        ("TWY_A_SW", "A6", 40.6408, -73.7918),
        ("TWY_A_W", "A7", 40.6456, -73.7938),
    ]
    loop_b_coords = [
        ("TWY_B_NW", "B1", 40.6486, -73.7910),
        ("TWY_B_N", "B2", 40.6498, -73.7822),
        ("TWY_B_NE", "B3", 40.6476, -73.7738),
        ("TWY_B_E", "B4", 40.6444, -73.7730),
        ("TWY_B_SE", "B5", 40.6412, -73.7782),
        ("TWY_B_SW", "B6", 40.6420, -73.7902),
        ("TWY_B_W", "B7", 40.6456, -73.7918),
    ]
    for nid, lbl, la, lo in loop_a_coords + loop_b_coords:
        g.add_node(nid, lbl, "TAXI_INT", la, lo)

    # Outer Perimeter Connectors Q (NE/13L), Y (East 04L parallel), Z (SE 04L/22R), K (West 13R), L (South 31L)
    g.add_node("TWY_Q", "Q", "TAXI_INT", 40.6512, -73.7678)
    g.add_node("TWY_Y", "Y", "TAXI_INT", 40.6422, -73.7662)
    g.add_node("TWY_Z", "Z", "TAXI_INT", 40.6305, -73.7755)
    g.add_node("TWY_K", "K", "TAXI_INT", 40.6425, -73.8005)
    g.add_node("TWY_L", "L", "TAXI_INT", 40.6338, -73.7832)
    g.add_node("SVC_DEPOT", "GSE Depot", "SERVICE_NODE", 40.6458, -73.7828)

    for i in range(len(loop_a_coords)):
        g.add_edge(f"E_JFK_LA_{i}", loop_a_coords[i][0], loop_a_coords[(i + 1) % len(loop_a_coords)][0], bidirectional=True, speed_limit_mps=12.0)
        g.add_edge(f"E_JFK_LB_{i}", loop_b_coords[i][0], loop_b_coords[(i + 1) % len(loop_b_coords)][0], bidirectional=True, speed_limit_mps=11.0)
        g.add_edge(f"E_JFK_AB_{i}", loop_a_coords[i][0], loop_b_coords[i][0], bidirectional=True, speed_limit_mps=10.0)

    g.add_edge("E_A2_Q", "TWY_A_N", "TWY_Q", bidirectional=True, speed_limit_mps=12.0)
    g.add_edge("E_A3_Q", "TWY_A_NE", "TWY_Q", bidirectional=True, speed_limit_mps=12.0)
    g.add_edge("E_A3_Y", "TWY_A_NE", "TWY_Y", bidirectional=True, speed_limit_mps=12.0)
    g.add_edge("E_A4_Y", "TWY_A_E", "TWY_Y", bidirectional=True, speed_limit_mps=12.0)
    g.add_edge("E_Y_Z", "TWY_Y", "TWY_Z", bidirectional=True, speed_limit_mps=12.0)
    g.add_edge("E_A5_Z", "TWY_A_SE", "TWY_Z", bidirectional=True, speed_limit_mps=12.0)
    g.add_edge("E_A7_K", "TWY_A_W", "TWY_K", bidirectional=True, speed_limit_mps=12.0)
    g.add_edge("E_A6_K", "TWY_A_SW", "TWY_K", bidirectional=True, speed_limit_mps=12.0)
    g.add_edge("E_A6_L", "TWY_A_SW", "TWY_L", bidirectional=True, speed_limit_mps=12.0)
    g.add_edge("E_A5_L", "TWY_A_SE", "TWY_L", bidirectional=True, speed_limit_mps=12.0)
    g.add_edge("E_L_Z", "TWY_L", "TWY_Z", bidirectional=True, speed_limit_mps=12.0)
    g.add_edge("E_K_L", "TWY_K", "TWY_L", bidirectional=True, speed_limit_mps=12.0)

    # Exact FAA runway threshold lat/lons
    g.add_wgs_runway(
        "04L",
        "RWY 04L / 22R",
        40.622021,
        -73.785584,
        40.650509,
        -73.763322,
        3682,
        hold_side_sign=-1,
        exit_twy_nodes=("TWY_Z", "TWY_Q"),
        hold_connect_twy="TWY_Z",
        end_connect_twy="TWY_Q",
        hold_offset_m=140.0,
    )
    g.add_wgs_runway(
        "04R",
        "RWY 04R / 22L",
        40.625428,
        -73.770346,
        40.645278,
        -73.754722,
        2560,
        hold_side_sign=-1,
        exit_twy_nodes=("TWY_Y", "TWY_Q"),
        hold_connect_twy="TWY_Z",
        end_connect_twy="TWY_Y",
        hold_offset_m=140.0,
    )
    g.add_wgs_runway(
        "13L",
        "RWY 13L / 31R",
        40.657778,
        -73.790278,
        40.643611,
        -73.759444,
        3048,
        hold_side_sign=1,
        exit_twy_nodes=("TWY_Q", "TWY_Y"),
        hold_connect_twy="TWY_A_N",
        end_connect_twy="TWY_Y",
        hold_offset_m=140.0,
    )
    g.add_wgs_runway(
        "13R",
        "RWY 13R / 31L",
        40.648333,
        -73.816667,
        40.628056,
        -73.771944,
        4423,
        hold_side_sign=-1,
        exit_twy_nodes=("TWY_K", "TWY_L"),
        hold_connect_twy="TWY_K",
        end_connect_twy="TWY_L",
        hold_offset_m=140.0,
    )

    g.add_edge("E_JFK_X_04L", "TWY_A_E", "RWY_04L_X1", bidirectional=True, is_runway_crossing=True, speed_limit_mps=8.0)
    g.add_edge("E_JFK_X_04R", "TWY_Y", "RWY_04R_X1", bidirectional=True, is_runway_crossing=True, speed_limit_mps=8.0)

    # Real Central Terminal Area buildings
    g.add_terminal_rect("T8", "T8 (AA/Oneworld)", 40.6476, -73.7890, 380.0, 140.0, 35.0, False)
    g.add_terminal_rect("T7", "T7 (Int/BA)", 40.6486, -73.7821, 310.0, 115.0, 95.0, False)
    g.add_terminal_rect("T5", "T5 (JetBlue)", 40.6457, -73.7755, 320.0, 130.0, 175.0, True)
    g.add_terminal_rect("T4", "T4 (Delta/Int)", 40.6442, -73.7822, 460.0, 135.0, 265.0, False)
    g.add_terminal_rect("T1", "T1 (Int Wide)", 40.6438, -73.7892, 340.0, 125.0, 315.0, False)

    g.add_apron_latlon(
        "JFK_CENTRAL_APRON",
        [[40.6495, -73.7918], [40.6495, -73.7735], [40.6415, -73.7735], [40.6415, -73.7918]],
    )

    stand_defs = [
        ("8A", 40.6482, -73.7900, "TWY_B_NW", "CONTACT", "T8", True, "C", ["8B"], ["AAL", "JBU"]),
        ("8B", 40.6488, -73.7885, "TWY_B_NW", "CONTACT", "T8", False, "E", ["8A", "8C"], ["AAL", "BAW"]),
        ("8C", 40.6490, -73.7865, "TWY_B_N", "CONTACT", "T8", False, "F", ["8B"], ["AAL", "QTR"]),
        ("7A", 40.6491, -73.7834, "TWY_B_N", "CONTACT", "T7", False, "E", ["7B"], ["BAW", "IBE"]),
        ("7B", 40.6490, -73.7808, "TWY_B_N", "CONTACT", "T7", False, "E", ["7A"], ["BAW", "ANA"]),
        ("5A", 40.6470, -73.7752, "TWY_B_NE", "CONTACT", "T5", True, "C", ["5B"], ["JBU", "DAL"]),
        ("5B", 40.6458, -73.7746, "TWY_B_E", "CONTACT", "T5", True, "C", ["5A", "5C"], ["JBU", "UAL"]),
        ("5C", 40.6445, -73.7750, "TWY_B_E", "CONTACT", "T5", True, "C", ["5B"], ["JBU", "DAL"]),
        ("4A", 40.6428, -73.7782, "TWY_B_SE", "CONTACT", "T4", False, "F", ["4B"], ["DAL", "UAE", "KLM"]),
        ("4B", 40.6428, -73.7812, "TWY_B_SE", "CONTACT", "T4", False, "E", ["4A", "4C"], ["DAL", "VIR"]),
        ("4C", 40.6430, -73.7842, "TWY_B_SE", "CONTACT", "T4", True, "C", ["4B"], ["DAL", "AAL"]),
        ("1A", 40.6426, -73.7882, "TWY_B_SW", "CONTACT", "T1", False, "F", ["1B"], ["AFR", "DLH", "KAL"]),
        ("1B", 40.6434, -73.7902, "TWY_B_SW", "CONTACT", "T1", False, "E", ["1A", "1C"], ["AFR", "DLH"]),
        ("1C", 40.6450, -73.7908, "TWY_B_W", "CONTACT", "T1", True, "C", ["1B"], ["DAL", "JBU"]),
        ("R1", 40.6476, -73.7962, "TWY_A_W", "REMOTE", "REMOTE", False, "F", [], []),
        ("R2", 40.6444, -73.7965, "TWY_A_W", "REMOTE", "REMOTE", True, "E", [], []),
        ("R3", 40.6526, -73.7845, "TWY_A_N", "REMOTE", "REMOTE", False, "F", [], []),
        ("R4", 40.6524, -73.7798, "TWY_A_N", "REMOTE", "REMOTE", True, "E", [], []),
    ]
    for s in stand_defs:
        g.add_stand(s[0], f"Stand {s[0]}", s[1], s[2], s[3], s[4], s[5], s[6], s[7], s[8], s[9])

    return g.finalize("kjfk", "KJFK — John F. Kennedy International", "JFK", "KJFK")


# ---------------------------------------------------------------------------
# 3. EDDF — Frankfurt Airport (50.0379, 8.5622)
# Exact DFS thresholds: 25R (NW landing), 25C (Center), 25L (South), 18 (West dep only)
# T1 & T2 north of 25C tilted at ~70°, Cargo City South south of 25L, Bridge P to 25R
# ---------------------------------------------------------------------------
def _build_eddf() -> Dict[str, Any]:
    g = _WgsGraphBuilder(364, 50.0379, 8.5622)

    # Taxiway Bridge P connecting NW Runway 25R south across to Terminal 1 / Apron N
    g.add_node("TWY_P1", "P1 Bridge", "TAXI_INT", 50.0388, 8.5325)
    g.add_node("TWY_P2", "P2 Bridge", "TAXI_INT", 50.0422, 8.5455)

    # North Terminal Apron Spine L (directly south of Terminal 1 & 2, north of 25C)
    g.add_node("TWY_L1", "L1", "TAXI_INT", 50.0425, 8.5495)
    g.add_node("TWY_L2", "L2", "TAXI_INT", 50.0454, 8.5625)
    g.add_node("TWY_L3", "L3", "TAXI_INT", 50.0480, 8.5750)
    g.add_node("TWY_L4", "L4", "TAXI_INT", 50.0502, 8.5875)

    # Parallel Taxiway N (along north side of 25C)
    g.add_node("TWY_N1", "N1", "TAXI_INT", 50.0365, 8.5370)
    g.add_node("TWY_N2", "N2", "TAXI_INT", 50.0398, 8.5535)
    g.add_node("TWY_N3", "N3", "TAXI_INT", 50.0432, 8.5705)
    g.add_node("TWY_N4", "N4", "TAXI_INT", 50.0468, 8.5870)

    # Center Spine M (between 25C and 25L)
    g.add_node("TWY_M1", "M1", "TAXI_INT", 50.0315, 8.5375)
    g.add_node("TWY_M2", "M2", "TAXI_INT", 50.0348, 8.5540)
    g.add_node("TWY_M3", "M3", "TAXI_INT", 50.0382, 8.5710)
    g.add_node("TWY_M4", "M4", "TAXI_INT", 50.0418, 8.5875)

    # South Spine S (south of 25L, serving Cargo City South)
    g.add_node("TWY_S1", "S1", "TAXI_INT", 50.0258, 8.5380)
    g.add_node("TWY_S2", "S2", "TAXI_INT", 50.0290, 8.5545)
    g.add_node("TWY_S3", "S3", "TAXI_INT", 50.0325, 8.5715)
    g.add_node("TWY_S4", "S4", "TAXI_INT", 50.0360, 8.5880)

    # West Perimeter W feeding Runway 18 West
    g.add_node("TWY_W1", "W1", "TAXI_INT", 50.0358, 8.5295)
    g.add_node("TWY_W2", "W2", "TAXI_INT", 50.0235, 8.5295)
    g.add_node("TWY_W3", "W3", "TAXI_INT", 50.0055, 8.5295)
    g.add_node("SVC_DEPOT", "GSE Depot", "SERVICE_NODE", 50.0448, 8.5690)

    spines = [
        ["TWY_P1", "TWY_P2", "TWY_L1"],
        ["TWY_L1", "TWY_L2", "TWY_L3", "TWY_L4"],
        ["TWY_N1", "TWY_N2", "TWY_N3", "TWY_N4"],
        ["TWY_M1", "TWY_M2", "TWY_M3", "TWY_M4"],
        ["TWY_S1", "TWY_S2", "TWY_S3", "TWY_S4"],
        ["TWY_W1", "TWY_W2", "TWY_W3"],
    ]
    for si, line in enumerate(spines):
        for i in range(len(line) - 1):
            g.add_edge(f"E_EDDF_S_{si}_{i}", line[i], line[i + 1], bidirectional=True, speed_limit_mps=12.0)

    crosses = [
        ("TWY_P1", "TWY_W1"),
        ("TWY_P2", "TWY_N1"),
        ("TWY_L1", "TWY_N1"),
        ("TWY_L2", "TWY_N2"),
        ("TWY_L3", "TWY_N3"),
        ("TWY_L4", "TWY_N4"),
        ("TWY_N1", "TWY_M1"),
        ("TWY_N2", "TWY_M2"),
        ("TWY_N3", "TWY_M3"),
        ("TWY_N4", "TWY_M4"),
        ("TWY_M1", "TWY_S1"),
        ("TWY_M2", "TWY_S2"),
        ("TWY_M3", "TWY_S3"),
        ("TWY_M4", "TWY_S4"),
        ("TWY_W1", "TWY_N1"),
        ("TWY_W1", "TWY_M1"),
        ("TWY_W2", "TWY_S1"),
    ]
    for idx, (a, b) in enumerate(crosses):
        g.add_edge(f"E_EDDF_C_{idx}", a, b, bidirectional=True, speed_limit_mps=10.5)

    # Exact DFS Runways
    g.add_wgs_runway(
        "25R",
        "RWY 07L / 25R (NW Arrival)",
        50.0450,
        8.5333,
        50.0367,
        8.4967,
        2794,
        hold_side_sign=-1,
        exit_twy_nodes=("TWY_P2", "TWY_P1"),
        hold_connect_twy="TWY_P2",
        end_connect_twy="TWY_P1",
        usage="ARRIVAL_ONLY",
        hold_offset_m=125.0,
    )
    g.add_wgs_runway(
        "25C",
        "RWY 07C / 25C",
        50.0450,
        8.5867,
        50.0333,
        8.5350,
        4000,
        hold_side_sign=-1,
        exit_twy_nodes=("TWY_N3", "TWY_N1"),
        hold_connect_twy="TWY_N4",
        end_connect_twy="TWY_W1",
        usage="BOTH",
        hold_offset_m=130.0,
    )
    g.add_wgs_runway(
        "25L",
        "RWY 07R / 25L",
        50.0400,
        8.5867,
        50.0283,
        8.5350,
        4000,
        hold_side_sign=1,
        exit_twy_nodes=("TWY_S3", "TWY_S1"),
        hold_connect_twy="TWY_S4",
        end_connect_twy="TWY_S1",
        usage="BOTH",
        hold_offset_m=130.0,
    )
    g.add_wgs_runway(
        "18",
        "RWY 18 (West Dep Only)",
        50.0344,
        8.5259,
        49.9985,
        8.5263,
        4000,
        hold_side_sign=-1,
        exit_twy_nodes=("TWY_W2", "TWY_W3"),
        hold_connect_twy="TWY_W1",
        end_connect_twy="TWY_W3",
        usage="DEPARTURE_ONLY",
        hold_offset_m=125.0,
    )

    g.add_edge("E_EDDF_X_25C", "TWY_N2", "RWY_25C_X1", bidirectional=True, is_runway_crossing=True, speed_limit_mps=8.0)
    g.add_edge("E_EDDF_X_25L", "TWY_M2", "RWY_25L_X1", bidirectional=True, is_runway_crossing=True, speed_limit_mps=8.0)

    # Real Terminal 1 (A/B/C/Z), Terminal 2 (D/E), Cargo City South
    g.add_terminal_rect("T1_ABZ", "T1 Piers A · B · C · Z", 50.0485, 8.5675, 1650.0, 220.0, 70.6, True)
    g.add_terminal_rect("T2_DE", "T2 Piers D · E", 50.0512, 8.5835, 850.0, 190.0, 70.6, False)
    g.add_terminal_rect("CARGO_S", "Cargo City South", 50.0252, 8.5550, 950.0, 180.0, 70.6, False)

    g.add_apron_latlon(
        "EDDF_NORTH_APRON",
        [[50.0445, 8.5475], [50.0522, 8.5890], [50.0482, 8.5910], [50.0408, 8.5495]],
    )
    g.add_apron_latlon(
        "EDDF_CARGO_APRON",
        [[50.0240, 8.5440], [50.0298, 8.5690], [50.0258, 8.5710], [50.0205, 8.5460]],
    )

    stands = [
        ("A11", 50.0450, 8.5535, "TWY_L1", "CONTACT", "T1", True, "C", ["A15"], ["DLH", "AUA"]),
        ("A15", 50.0458, 8.5570, "TWY_L1", "CONTACT", "T1", True, "E", ["A11", "A21"], ["DLH", "SWR"]),
        ("A21", 50.0466, 8.5605, "TWY_L2", "CONTACT", "T1", True, "C", ["A15"], ["DLH", "EWG"]),
        ("Z52", 50.0472, 8.5642, "TWY_L2", "CONTACT", "T1", False, "F", ["Z56"], ["DLH", "UAL"]),
        ("Z56", 50.0478, 8.5678, "TWY_L2", "CONTACT", "T1", False, "E", ["Z52"], ["DLH", "ACA"]),
        ("B22", 50.0485, 8.5715, "TWY_L3", "CONTACT", "T1", True, "C", ["B42"], ["DLH", "SAS"]),
        ("B42", 50.0492, 8.5748, "TWY_L3", "CONTACT", "T1", False, "E", ["B22", "C14"], ["DLH", "SIA"]),
        ("C14", 50.0498, 8.5782, "TWY_L3", "CONTACT", "T1", False, "F", ["B42"], ["DLH", "UAE"]),
        ("D4", 50.0504, 8.5820, "TWY_L4", "CONTACT", "T2", False, "E", ["D8"], ["BAW", "DAL"]),
        ("D8", 50.0510, 8.5852, "TWY_L4", "CONTACT", "T2", True, "C", ["D4", "E5"], ["KLM", "AFR"]),
        ("E5", 50.0516, 8.5882, "TWY_L4", "CONTACT", "T2", False, "F", ["D8"], ["UAE", "JAL"]),
        ("E9", 50.0522, 8.5905, "TWY_L4", "CONTACT", "T2", False, "E", [], ["DAL", "ANA"]),
        ("V10", 50.0368, 8.5515, "TWY_M2", "REMOTE", "REMOTE", True, "C", [], []),
        ("V12", 50.0384, 8.5610, "TWY_M2", "REMOTE", "REMOTE", True, "E", [], []),
        ("S70", 50.0268, 8.5495, "TWY_S1", "REMOTE", "CARGO_S", False, "F", [], []),
        ("S72", 50.0280, 8.5565, "TWY_S2", "REMOTE", "CARGO_S", False, "F", [], []),
        ("S74", 50.0292, 8.5635, "TWY_S2", "REMOTE", "CARGO_S", False, "E", [], []),
    ]
    for s in stands:
        g.add_stand(s[0], f"Stand {s[0]}", s[1], s[2], s[3], s[4], s[5], s[6], s[7], s[8], s[9])

    return g.finalize("eddf", "EDDF — Frankfurt Airport", "FRA", "EDDF")


# ---------------------------------------------------------------------------
# 4. LFPG — Paris Charles de Gaulle (49.0097, 2.5479)
# Exact AIP thresholds: 27R/09L, 27L/09R (North doublet), 26R/08L, 26L/08R (South doublet)
# Circular Terminal 1 at (49.01442, 2.54185), Terminal 2 Halls A-G on East
# ---------------------------------------------------------------------------
def _build_lfpg() -> Dict[str, Any]:
    g = _WgsGraphBuilder(392, 49.0097, 2.5479)

    # North Doublet Taxiways (D)
    g.add_node("TWY_D1", "D1", "TAXI_INT", 49.0192, 2.5285)
    g.add_node("TWY_D2", "D2", "TAXI_INT", 49.0198, 2.5445)
    g.add_node("TWY_D3", "D3", "TAXI_INT", 49.0205, 2.5595)
    g.add_node("TWY_D4", "D4", "TAXI_INT", 49.0215, 2.5735)

    # Central Terminal North Corridor (E)
    g.add_node("TWY_E1", "E1", "TAXI_INT", 49.0148, 2.5365)
    g.add_node("TWY_E2", "E2", "TAXI_INT", 49.0140, 2.5485)
    g.add_node("TWY_E3", "E3", "TAXI_INT", 49.0076, 2.5625)
    g.add_node("TWY_E4", "E4", "TAXI_INT", 49.0068, 2.5775)
    g.add_node("TWY_E5", "E5", "TAXI_INT", 49.0060, 2.5920)

    # Central Terminal South Corridor (G)
    g.add_node("TWY_G1", "G1", "TAXI_INT", 49.0108, 2.5385)
    g.add_node("TWY_G2", "G2", "TAXI_INT", 49.0092, 2.5500)
    g.add_node("TWY_G3", "G3", "TAXI_INT", 49.0022, 2.5635)
    g.add_node("TWY_G4", "G4", "TAXI_INT", 49.0014, 2.5785)
    g.add_node("TWY_G5", "G5", "TAXI_INT", 49.0006, 2.5930)

    # South Doublet Taxiways (Q)
    g.add_node("TWY_Q1", "Q1", "TAXI_INT", 48.9972, 2.5565)
    g.add_node("TWY_Q2", "Q2", "TAXI_INT", 48.9980, 2.5720)
    g.add_node("TWY_Q3", "Q3", "TAXI_INT", 48.9988, 2.5875)
    g.add_node("TWY_Q4", "Q4", "TAXI_INT", 48.9996, 2.6045)
    g.add_node("SVC_DEPOT", "GSE Depot", "SERVICE_NODE", 49.0048, 2.5705)

    lines = [
        ["TWY_D1", "TWY_D2", "TWY_D3", "TWY_D4"],
        ["TWY_E1", "TWY_E2", "TWY_E3", "TWY_E4", "TWY_E5"],
        ["TWY_G1", "TWY_G2", "TWY_G3", "TWY_G4", "TWY_G5"],
        ["TWY_Q1", "TWY_Q2", "TWY_Q3", "TWY_Q4"],
    ]
    for li, ln in enumerate(lines):
        for i in range(len(ln) - 1):
            g.add_edge(f"E_LFPG_LN_{li}_{i}", ln[i], ln[i + 1], bidirectional=True, speed_limit_mps=12.0)

    bridges = [
        ("TWY_D1", "TWY_E1"),
        ("TWY_D2", "TWY_E2"),
        ("TWY_D3", "TWY_E3"),
        ("TWY_D4", "TWY_E4"),
        ("TWY_E1", "TWY_G1"),
        ("TWY_E2", "TWY_G2"),
        ("TWY_E3", "TWY_G3"),
        ("TWY_E4", "TWY_G4"),
        ("TWY_E5", "TWY_G5"),
        ("TWY_G2", "TWY_Q1"),
        ("TWY_G3", "TWY_Q2"),
        ("TWY_G4", "TWY_Q3"),
        ("TWY_G5", "TWY_Q4"),
    ]
    for bi, (a, b) in enumerate(bridges):
        g.add_edge(f"E_LFPG_BR_{bi}", a, b, bidirectional=True, speed_limit_mps=11.0)

    # Exact AIP doublets (West Flow 265°)
    g.add_wgs_runway(
        "27R",
        "RWY 09L / 27R (North Outer)",
        49.026694,
        2.561689,
        49.024719,
        2.524892,
        2700,
        hold_side_sign=-1,
        exit_twy_nodes=("TWY_D2", "TWY_D1"),
        hold_connect_twy="TWY_D3",
        end_connect_twy="TWY_D1",
        hold_offset_m=125.0,
    )
    g.add_wgs_runway(
        "27L",
        "RWY 09R / 27L (North Inner)",
        49.023253,
        2.562117,
        49.020617,
        2.513058,
        4200,
        hold_side_sign=-1,
        exit_twy_nodes=("TWY_D3", "TWY_D1"),
        hold_connect_twy="TWY_D4",
        end_connect_twy="TWY_D1",
        hold_offset_m=125.0,
    )
    g.add_wgs_runway(
        "26R",
        "RWY 08L / 26R (South Inner)",
        48.998800,
        2.610200,
        48.995686,
        2.552744,
        4215,
        hold_side_sign=1,
        exit_twy_nodes=("TWY_Q3", "TWY_Q1"),
        hold_connect_twy="TWY_Q4",
        end_connect_twy="TWY_Q1",
        hold_offset_m=125.0,
    )
    g.add_wgs_runway(
        "26L",
        "RWY 08R / 26L (South Outer)",
        48.994878,
        2.602433,
        48.992914,
        2.565661,
        2700,
        hold_side_sign=1,
        exit_twy_nodes=("TWY_Q3", "TWY_Q2"),
        hold_connect_twy="TWY_Q4",
        end_connect_twy="TWY_Q1",
        hold_offset_m=125.0,
    )

    g.add_edge("E_LFPG_X_27L", "TWY_E2", "RWY_27L_X1", bidirectional=True, is_runway_crossing=True, speed_limit_mps=8.0)
    g.add_edge("E_LFPG_X_26R", "TWY_G3", "RWY_26R_X1", bidirectional=True, is_runway_crossing=True, speed_limit_mps=8.0)

    # Iconic circular Terminal 1 + T2 Halls A-D & E-G
    g.add_terminal_circle("T1_CAMEMBERT", "T1 (7 Satellites)", 49.01442, 2.54185, 165.0, False)
    g.add_terminal_rect("T2_AB", "T2 Halls A · B · C · D", 49.0052, 2.5665, 1050.0, 230.0, 85.3, True)
    g.add_terminal_rect("T2_EFG", "T2 Halls E · F · G", 49.0038, 2.5825, 1180.0, 240.0, 85.3, False)

    g.add_apron_latlon(
        "LFPG_T2_APRON",
        [[49.0076, 2.5585], [49.0062, 2.5935], [49.0005, 2.5930], [49.0020, 2.5580]],
    )

    stands = [
        ("T1S1", 49.0160, 2.5385, "TWY_E1", "CONTACT", "T1", False, "E", ["T1S2"], ["UAL", "SIA"]),
        ("T1S2", 49.0162, 2.5450, "TWY_E2", "CONTACT", "T1", False, "F", ["T1S1"], ["QTR", "UAE"]),
        ("T1S3", 49.0124, 2.5455, "TWY_G2", "CONTACT", "T1", True, "C", [], ["DLH", "SAS"]),
        ("T1S4", 49.0124, 2.5385, "TWY_G1", "CONTACT", "T1", False, "E", [], ["ACA", "THY"]),
        ("A12", 49.0064, 2.5610, "TWY_E3", "CONTACT", "T2", False, "E", ["B14"], ["AFR", "DAL"]),
        ("B14", 49.0062, 2.5645, "TWY_E3", "CONTACT", "T2", True, "C", ["A12", "C10"], ["AFR", "EZY"]),
        ("C10", 49.0058, 2.5682, "TWY_E3", "CONTACT", "T2", True, "C", ["B14"], ["AFR", "KLM"]),
        ("D20", 49.0055, 2.5720, "TWY_E4", "CONTACT", "T2", True, "C", [], ["AFR", "EZY"]),
        ("E32", 49.0052, 2.5762, "TWY_E4", "CONTACT", "T2", False, "F", ["E36"], ["AFR", "UAE"]),
        ("E36", 49.0049, 2.5800, "TWY_E4", "CONTACT", "T2", False, "E", ["E32", "F24"], ["AFR", "DAL"]),
        ("F24", 49.0046, 2.5840, "TWY_E5", "CONTACT", "T2", True, "C", ["E36", "F28"], ["AFR", "KLM"]),
        ("F28", 49.0042, 2.5880, "TWY_E5", "CONTACT", "T2", True, "E", ["F24"], ["AFR", "ITA"]),
        ("G12", 49.0038, 2.5920, "TWY_E5", "CONTACT", "T2", True, "C", [], ["AFR"]),
        ("K40", 49.0022, 2.5790, "TWY_G4", "CONTACT", "T2", False, "F", [], ["AFR", "JAL"]),
        ("R1", 49.0024, 2.5610, "TWY_G3", "REMOTE", "REMOTE", True, "C", [], []),
        ("R2", 49.0022, 2.5690, "TWY_G3", "REMOTE", "REMOTE", True, "E", [], []),
        ("R3", 49.0018, 2.5750, "TWY_G4", "REMOTE", "REMOTE", False, "F", [], []),
        ("R4", 49.0012, 2.5890, "TWY_G5", "REMOTE", "REMOTE", False, "F", [], []),
    ]
    for s in stands:
        g.add_stand(s[0], f"Stand {s[0]}", s[1], s[2], s[3], s[4], s[5], s[6], s[7], s[8], s[9])

    return g.finalize("lfpg", "LFPG — Paris Charles de Gaulle", "CDG", "LFPG")


EDDM_AIRPORT = _build_eddm()
KJFK_AIRPORT = _build_kjfk()
EDDF_AIRPORT = _build_eddf()
LFPG_AIRPORT = _build_lfpg()

AIRPORT_PRESETS: List[Dict[str, Any]] = [
    EDDM_AIRPORT,
    KJFK_AIRPORT,
    EDDF_AIRPORT,
    LFPG_AIRPORT,
]

_PRESETS_BY_ID: Dict[str, Dict[str, Any]] = {a["id"]: a for a in AIRPORT_PRESETS}


def enrich_airport_geo(airport: Dict[str, Any]) -> Dict[str, Any]:
    """Ensure any custom user/AI airport has backend-computed lat/lon precision on every node & polygon."""
    anchor = airport.get("geoAnchor") or {
        "centerLat": 48.3538,
        "centerLon": 11.7861,
        "scaleMetersPerUnit": 2.35,
        "rotationDeg": 0.0,
    }
    airport = dict(airport)
    airport["geoAnchor"] = anchor

    nodes = []
    node_map = {}
    for n in airport.get("nodes", []):
        nc = dict(n)
        if nc.get("lat") is None or nc.get("lon") is None:
            lat, lon = xy_to_latlon(anchor, float(nc["x"]), float(nc["y"]))
            nc["lat"] = lat
            nc["lon"] = lon
        nodes.append(nc)
        node_map[nc["id"]] = nc
    airport["nodes"] = nodes

    # Ensure edge distances match real meters if custom-built
    edges = []
    for e in airport.get("edges", []):
        ec = dict(e)
        a = node_map.get(ec["from"])
        b = node_map.get(ec["to"])
        if a and b and a.get("lat") is not None and b.get("lat") is not None:
            dist_m = max(40, int(round(haversine_m(a["lat"], a["lon"], b["lat"], b["lon"]))))
            ec["lengthM"] = dist_m
        edges.append(ec)
    airport["edges"] = edges

    terminals = []
    for t in airport.get("terminals", []):
        tc = dict(t)
        if not tc.get("polygonLatLon"):
            if tc.get("polygonXy"):
                tc["polygonLatLon"] = [list(xy_to_latlon(anchor, p[0], p[1])) for p in tc["polygonXy"]]
            else:
                x = float(tc.get("x", 0))
                y = float(tc.get("y", 0))
                w = float(tc.get("width", 100))
                h = float(tc.get("height", 60))
                if tc.get("shape") == "CIRCLE":
                    clat, clon = xy_to_latlon(anchor, x + w / 2.0, y + h / 2.0)
                    rad_m = ((w + h) / 4.0) * float(anchor.get("scaleMetersPerUnit", 2.35))
                    tc["centerLat"] = clat
                    tc["centerLon"] = clon
                    tc["radiusM"] = rad_m
                    tc["polygonLatLon"] = [
                        list(offset_latlon(clat, clon, rad_m * math.cos(math.radians(d)), rad_m * math.sin(math.radians(d))))
                        for d in range(0, 360, 15)
                    ]
                else:
                    tc["polygonLatLon"] = [
                        list(xy_to_latlon(anchor, x, y)),
                        list(xy_to_latlon(anchor, x + w, y)),
                        list(xy_to_latlon(anchor, x + w, y + h)),
                        list(xy_to_latlon(anchor, x, y + h)),
                    ]
        terminals.append(tc)
    airport["terminals"] = terminals

    aprons = []
    for ap in airport.get("aprons", []):
        apc = dict(ap)
        if not apc.get("latLonPoints") and apc.get("points"):
            apc["latLonPoints"] = [list(xy_to_latlon(anchor, p[0], p[1])) for p in apc["points"]]
        aprons.append(apc)
    airport["aprons"] = aprons

    runways = []
    for rwy in airport.get("runways", []):
        rc = dict(rwy)
        thr = node_map.get(rc.get("thresholdNodeId", ""))
        end_id = rc.get("endNodeId") or (rc.get("exitNodeIds") or [None])[-1]
        end = node_map.get(end_id or "")
        if thr and end and thr.get("lat") is not None and end.get("lat") is not None:
            poly_ll = _runway_polygon_latlon(
                float(thr["lat"]),
                float(thr["lon"]),
                float(end["lat"]),
                float(end["lon"]),
                float(rc.get("widthM") or 48.0),
            )
            rc["polygonLatLon"] = poly_ll
            rc["polygonXy"] = [list(latlon_to_xy(anchor, p[0], p[1])) for p in poly_ll]
        runways.append(rc)
    airport["runways"] = runways
    return airport


def get_airport_by_id(
    airport_id: str,
    custom_airports: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    if custom_airports:
        for a in custom_airports:
            if a.get("id") == airport_id:
                return enrich_airport_geo(a)
    if airport_id in _PRESETS_BY_ID:
        return _PRESETS_BY_ID[airport_id]
    return EDDM_AIRPORT


def validate_airport_graph(airport: Dict[str, Any]) -> Dict[str, Any]:
    errors: List[str] = []
    nodes = airport.get("nodes", [])
    edges = airport.get("edges", [])
    stands = airport.get("stands", [])
    runways = airport.get("runways", [])

    node_map = {n["id"]: n for n in nodes}
    degree: Dict[str, int] = {n["id"]: 0 for n in nodes}
    adj: Dict[str, List[str]] = {n["id"]: [] for n in nodes if not n["kind"].startswith("AIR_")}

    for e in edges:
        frm = e["from"]
        to = e["to"]
        if frm not in node_map or to not in node_map:
            errors.append(f"Edge {e['id']} references unknown node.")
            continue
        degree[frm] += 1
        degree[to] += 1
        if not node_map[frm]["kind"].startswith("AIR_") and not node_map[to]["kind"].startswith("AIR_"):
            adj.setdefault(frm, []).append(to)
            if e.get("bidirectional", True):
                adj.setdefault(to, []).append(frm)

    orphan_ids = [
        n["id"]
        for n in nodes
        if n["kind"] != "SERVICE_NODE" and degree.get(n["id"], 0) == 0
    ]
    for oid in orphan_ids:
        errors.append(f"Orphan node {oid} has zero taxiway connections.")

    if not stands:
        errors.append("Airport must define at least one gate or remote stand.")
    if not runways:
        errors.append("Airport must define at least one runway.")

    dep_rwys = [r for r in runways if r.get("usage", "BOTH") != "ARRIVAL_ONLY"]
    for st in stands:
        start_id = st["nodeId"]
        visited = {start_id}
        queue = [start_id]
        while queue:
            curr = queue.pop(0)
            for nxt in adj.get(curr, []):
                if nxt not in visited:
                    visited.add(nxt)
                    queue.append(nxt)
        for rwy in dep_rwys:
            if rwy["holdingPointNodeId"] not in visited:
                errors.append(
                    f"Stand {st['id']} cannot reach runway {rwy['id']} holding point {rwy['holdingPointNodeId']}."
                )

    arr_rwys = [r for r in runways if r.get("usage", "BOTH") != "DEPARTURE_ONLY"]
    for rwy in arr_rwys:
        exits = rwy.get("exitNodeIds") or []
        exit_start = exits[0] if exits else rwy["thresholdNodeId"]
        visited = {exit_start}
        queue = [exit_start]
        while queue:
            curr = queue.pop(0)
            for nxt in adj.get(curr, []):
                if nxt not in visited:
                    visited.add(nxt)
                    queue.append(nxt)
        for st in stands:
            if st["nodeId"] not in visited:
                errors.append(
                    f"Arrival exit {exit_start} on runway {rwy['id']} cannot reach stand {st['id']}."
                )

    return {"valid": len(errors) == 0, "errors": errors, "orphanNodeIds": orphan_ids}


def shortest_taxi_path(
    airport: Dict[str, Any],
    start_node_id: str,
    goal_node_id: str,
    icao_code: str,
    speed_override_mps: Optional[float] = None,
) -> Optional[Dict[str, Any]]:
    if start_node_id == goal_node_id:
        return {"nodeIds": [start_node_id], "edgeIds": [], "travelSec": 0, "distanceM": 0}

    adj: Dict[str, List[Tuple[str, Dict[str, Any], int]]] = {}
    for e in airport.get("edges", []):
        if not code_compatible(icao_code, e["maxCode"]):
            continue
        spd = min(float(e["speedLimitMps"]), float(speed_override_mps if speed_override_mps is not None else e["speedLimitMps"]))
        sec = max(5, int(round(float(e["lengthM"]) / max(2.0, spd))))
        adj.setdefault(e["from"], []).append((e["to"], e, sec))
        if e.get("bidirectional", True):
            adj.setdefault(e["to"], []).append((e["from"], e, sec))

    dist: Dict[str, float] = {start_node_id: 0.0}
    prev: Dict[str, Tuple[str, Dict[str, Any]]] = {}
    unvisited = {n["id"] for n in airport.get("nodes", [])}

    while unvisited:
        best_node = None
        best_dist = float("inf")
        for u in unvisited:
            d = dist.get(u, float("inf"))
            if d < best_dist:
                best_dist = d
                best_node = u
        if best_node is None or best_dist == float("inf"):
            break
        if best_node == goal_node_id:
            break
        unvisited.remove(best_node)
        for nxt, edge, sec in adj.get(best_node, []):
            if nxt not in unvisited:
                continue
            alt = best_dist + sec
            if alt < dist.get(nxt, float("inf")):
                dist[nxt] = alt
                prev[nxt] = (best_node, edge)

    if goal_node_id not in prev:
        return None

    node_ids: List[str] = []
    edge_ids: List[str] = []
    dist_m = 0
    curr = goal_node_id
    while curr and curr != start_node_id:
        node_ids.insert(0, curr)
        p = prev.get(curr)
        if not p:
            break
        edge_ids.insert(0, p[1]["id"])
        dist_m += int(p[1]["lengthM"])
        curr = p[0]
    node_ids.insert(0, start_node_id)

    return {
        "nodeIds": node_ids,
        "edgeIds": edge_ids,
        "travelSec": int(dist[goal_node_id]),
        "distanceM": dist_m,
    }
