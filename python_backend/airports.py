from __future__ import annotations

import heapq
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


def _local_frame(bearing_deg: float) -> Tuple[float, float, float, float]:
    """Return unit (ux, uy, nx, ny) in East/North meters for a compass bearing."""
    rad = math.radians(bearing_deg)
    ux = math.sin(rad)
    uy = math.cos(rad)
    nx = uy
    ny = -ux
    return ux, uy, nx, ny


def _offset_uv(
    origin_lat: float,
    origin_lon: float,
    bearing_deg: float,
    along_m: float,
    perp_m: float,
) -> Tuple[float, float]:
    """Offset from origin in a runway-aligned coordinate frame (along, right-perp)."""
    ux, uy, nx, ny = _local_frame(bearing_deg)
    return offset_latlon(origin_lat, origin_lon, ux * along_m + nx * perp_m, uy * along_m + ny * perp_m)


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
        self._edge_ids: set[str] = set()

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
        curve_latlon: Optional[Tuple[float, float]] = None,
        curve_offset_m: Optional[float] = None,
    ) -> None:
        a = self.node_map.get(frm)
        b = self.node_map.get(to)
        if not a or not b:
            raise ValueError(f"Invalid edge {eid}: missing {frm} -> {to}")
        final_eid = eid
        suffix = 1
        while final_eid in self._edge_ids:
            final_eid = f"{eid}_{suffix}"
            suffix += 1
        self._edge_ids.add(final_eid)

        dist_m = max(40, int(round(haversine_m(a["lat"], a["lon"], b["lat"], b["lon"]))))
        edge: Dict[str, Any] = {
            "id": final_eid,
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
        if curve_latlon is not None:
            edge["_curveLatLon"] = [round(curve_latlon[0], 7), round(curve_latlon[1], 7)]
        elif curve_offset_m is not None and abs(curve_offset_m) > 1.0:
            mid_lat = (a["lat"] + b["lat"]) / 2.0
            mid_lon = (a["lon"] + b["lon"]) / 2.0
            brg = true_bearing_deg(a["lat"], a["lon"], b["lat"], b["lon"])
            _, _, nx, ny = _local_frame(brg)
            clat, clon = offset_latlon(mid_lat, mid_lon, nx * curve_offset_m, ny * curve_offset_m)
            edge["_curveLatLon"] = [round(clat, 7), round(clon, 7)]
        self.edges.append(edge)

    def add_service_chain(self, prefix: str, node_ids: List[str], speed_mps: float = 8.5, closed: bool = False) -> None:
        count = len(node_ids) if closed else len(node_ids) - 1
        for i in range(count):
            a = node_ids[i]
            b = node_ids[(i + 1) % len(node_ids)]
            self.add_edge(f"SVC_{prefix}_{i}", a, b, bidirectional=True, max_code="C", speed_limit_mps=speed_mps, is_service_road=True)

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
        hold_offset_m: float = 135.0,
    ) -> None:
        brg = true_bearing_deg(thr_lat, thr_lon, end_lat, end_lon)
        ux, uy, nx, ny = _local_frame(brg)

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
        ex2_lat, ex2_lon = interp(0.76)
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
        self.add_edge(f"E_HP_CONN_{rid}", hold_connect_twy, hold_id, bidirectional=True, speed_limit_mps=11.0, curve_offset_m=hold_side_sign * 35.0)
        # Rapid-exit curved fillets onto parallel taxiway
        self.add_edge(f"E_EX1_{rid}", ex1_id, exit_twy_nodes[0], bidirectional=True, speed_limit_mps=12.0, curve_offset_m=hold_side_sign * 42.0)
        self.add_edge(f"E_EX2_{rid}", ex2_id, exit_twy_nodes[1], bidirectional=True, speed_limit_mps=12.0, curve_offset_m=hold_side_sign * 42.0)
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
        service_node_id: Optional[str] = None,
    ) -> None:
        node_id = f"STAND_{sid}"
        self.add_node(node_id, sid, "REMOTE_STAND" if kind == "REMOTE" else "GATE", lat, lon)
        self.add_edge(f"E_{sid}_{twy_node_id}", twy_node_id, node_id, bidirectional=True, max_code=max_code, speed_limit_mps=6.5)
        if service_node_id:
            self.add_edge(f"SVC_LINK_{sid}", service_node_id, node_id, bidirectional=True, max_code="C", speed_limit_mps=7.5, is_service_road=True)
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

    def add_stand_row(
        self,
        prefix: str,
        start_num: int,
        count: int,
        origin_lat: float,
        origin_lon: float,
        bearing_deg: float,
        along_start_m: float,
        along_end_m: float,
        perp_m: float,
        twy_nodes: List[str],
        svc_nodes: List[str],
        kind: str,
        terminal: str,
        schengen_pattern: List[bool],
        code_pattern: List[str],
        airline_pool: List[str],
        link_neighbors: bool = True,
        id_suffix_letters: str = "",
    ) -> List[str]:
        """Generate an aligned linear bank of contact gates or remote stands."""
        created_ids: List[str] = []
        for i in range(count):
            t = i / max(1, count - 1) if count > 1 else 0.5
            along = along_start_m + (along_end_m - along_start_m) * t
            lat, lon = _offset_uv(origin_lat, origin_lon, bearing_deg, along, perp_m)
            sid = f"{prefix}{start_num + i}{id_suffix_letters}"
            created_ids.append(sid)

        for i, sid in enumerate(created_ids):
            t = i / max(1, count - 1) if count > 1 else 0.5
            along = along_start_m + (along_end_m - along_start_m) * t
            lat, lon = _offset_uv(origin_lat, origin_lon, bearing_deg, along, perp_m)
            # Pick nearest taxiway node & nearest service node along the row
            twy_id = min(twy_nodes, key=lambda nid: haversine_m(lat, lon, self.node_map[nid]["lat"], self.node_map[nid]["lon"]))
            svc_id = min(svc_nodes, key=lambda nid: haversine_m(lat, lon, self.node_map[nid]["lat"], self.node_map[nid]["lon"])) if svc_nodes else None
            neighbors: List[str] = []
            if link_neighbors:
                if i > 0:
                    neighbors.append(created_ids[i - 1])
                if i + 1 < len(created_ids):
                    neighbors.append(created_ids[i + 1])
            airlines = [airline_pool[i % len(airline_pool)], airline_pool[(i + 1) % len(airline_pool)]] if airline_pool else []
            self.add_stand(
                sid=sid,
                label=f"{'Remote' if kind == 'REMOTE' else 'Gate'} {sid}",
                lat=lat,
                lon=lon,
                twy_node_id=twy_id,
                kind=kind,
                terminal=terminal,
                schengen=schengen_pattern[i % len(schengen_pattern)],
                max_code=code_pattern[i % len(code_pattern)],
                neighbor_ids=neighbors,
                preferred_airlines=airlines,
                service_node_id=svc_id,
            )
        return created_ids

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
        wing_specs: Optional[List[Tuple[float, float, float, float, float]]] = None,
    ) -> None:
        """Add an architectural terminal building with optional attached concourse pier wings.
        wing_specs entries: (along_offset_m, perp_offset_m, len_m, wid_m, rel_bearing_deg).
        """
        poly_ll = _oriented_rect_latlon(center_lat, center_lon, length_m, width_m, bearing_deg)
        parts_ll: List[Dict[str, Any]] = [{"kind": "MAIN", "polygonLatLon": poly_ll}]
        for ws in wing_specs or []:
            along, perp, wlen, wwid, rel_brg = ws
            wlat, wlon = _offset_uv(center_lat, center_lon, bearing_deg, along, perp)
            wpoly = _oriented_rect_latlon(wlat, wlon, wlen, wwid, bearing_deg + rel_brg)
            parts_ll.append({"kind": "PIER", "polygonLatLon": wpoly})
        self.terminals.append(
            {
                "id": tid,
                "label": label,
                "shape": "RECT",
                "schengen": schengen,
                "centerLat": round(center_lat, 7),
                "centerLon": round(center_lon, 7),
                "polygonLatLon": poly_ll,
                "architecturalPartsLatLon": parts_ll,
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
        satellite_count: int = 0,
    ) -> None:
        poly_ll: List[List[float]] = []
        for deg in range(0, 360, 15):
            rad = math.radians(deg)
            la, lo = offset_latlon(center_lat, center_lon, radius_m * math.cos(rad), radius_m * math.sin(rad))
            poly_ll.append([la, lo])
        parts_ll: List[Dict[str, Any]] = [{"kind": "CORE", "polygonLatLon": poly_ll}]
        for i in range(satellite_count):
            ang = math.radians(i * (360.0 / satellite_count) + 18.0)
            slat, slon = offset_latlon(center_lat, center_lon, (radius_m * 1.65) * math.cos(ang), (radius_m * 1.65) * math.sin(ang))
            spoly = _oriented_rect_latlon(slat, slon, radius_m * 0.48, radius_m * 0.34, math.degrees(ang) + 90.0)
            parts_ll.append({"kind": "SATELLITE", "polygonLatLon": spoly})
            # Connector finger bridge
            blat, blon = offset_latlon(center_lat, center_lon, (radius_m * 1.25) * math.cos(ang), (radius_m * 1.25) * math.sin(ang))
            bpoly = _oriented_rect_latlon(blat, blon, radius_m * 0.55, radius_m * 0.14, 90.0 - math.degrees(ang))
            parts_ll.append({"kind": "BRIDGE", "polygonLatLon": bpoly})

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
                "architecturalPartsLatLon": parts_ll,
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

        target_w = 1980.0
        target_h = 1040.0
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

        for e in self.edges:
            if "_curveLatLon" in e:
                clat, clon = e.pop("_curveLatLon")
                cx, cy = latlon_to_xy(geo_anchor, clat, clon)
                e["curve"] = {"cx": round(cx, 2), "cy": round(cy, 2)}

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

            parts_ll = t.pop("architecturalPartsLatLon", None)
            if parts_ll:
                t["architecturalParts"] = [
                    {
                        "kind": pt["kind"],
                        "polygonXy": [list(latlon_to_xy(geo_anchor, p[0], p[1])) for p in pt["polygonLatLon"]],
                    }
                    for pt in parts_ll
                ]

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
# Real-world layout: Staggered parallel runways 26R/08L (North) & 26L/08R (South)
# Orthogonal runway-aligned taxiways (N, S, W, E, A, B)
# Exact requested stand count: 52 CONTACT gates + 27 REMOTE stands = 79 stands
# ---------------------------------------------------------------------------
def _build_eddm() -> Dict[str, Any]:
    g = _WgsGraphBuilder(1487, 48.3538, 11.7861)
    # Runway axis bearing (26R THR -> END is ~276.6°)
    rwy_brg = 276.6
    rwy_ref_lat, rwy_ref_lon = 48.3538, 11.7861
    # East axis (perpendicular to N-S piers) is ~96.6°
    east_brg = 96.6
    north_brg = 6.6

    # Parallel North taxiway spine (cleanly aligned south of 26R/08L)
    n_offsets = [-1350.0, -550.0, 250.0, 1050.0, 1850.0]
    n_ids = []
    for i, along in enumerate(n_offsets):
        la, lo = _offset_uv(rwy_ref_lat, rwy_ref_lon, east_brg, along, -920.0)
        nid = f"TWY_N{i + 1}"
        g.add_node(nid, f"N{i + 1}", "TAXI_INT", la, lo)
        n_ids.append(nid)

    # Parallel South taxiway spine (cleanly aligned north of 26L/08R)
    s_offsets = [-1850.0, -1050.0, -250.0, 550.0, 1350.0]
    s_ids = []
    for i, along in enumerate(s_offsets):
        la, lo = _offset_uv(rwy_ref_lat, rwy_ref_lon, east_brg, along, 880.0)
        nid = f"TWY_S{i + 1}"
        g.add_node(nid, f"S{i + 1}", "TAXI_INT", la, lo)
        s_ids.append(nid)

    # Clean orthogonal N-S apron lanes aligned strictly perpendicular to runways
    def build_ns_lane(prefix: str, east_m: float, perp_vals: List[float]) -> List[str]:
        ids = []
        for idx, p in enumerate(perp_vals):
            la, lo = _offset_uv(rwy_ref_lat, rwy_ref_lon, east_brg, east_m, p)
            nid = f"TWY_{prefix}{idx + 1}"
            g.add_node(nid, f"{prefix}{idx + 1}", "TAXI_INT", la, lo)
            ids.append(nid)
        for i in range(len(ids) - 1):
            g.add_edge(f"E_MUC_{prefix}_{i}", ids[i], ids[i + 1], bidirectional=True, speed_limit_mps=11.0)
        return ids

    p_rows = [-460.0, -20.0, 420.0]
    lane_w = build_ns_lane("W", -780.0, p_rows)      # West cross-bridge & remote apron
    lane_a = build_ns_lane("A", -420.0, p_rows)      # T1 West apron taxilane
    lane_b = build_ns_lane("B", 180.0, p_rows)       # T1/T2 Central plaza taxilane
    lane_c = build_ns_lane("C", 680.0, p_rows)       # T2/Satellite east apron taxilane
    lane_e = build_ns_lane("E", 1080.0, p_rows)      # East remote apron & cross-bridge

    # Horizontal North/South spines
    for i in range(len(n_ids) - 1):
        g.add_edge(f"E_MUC_N_{i}", n_ids[i], n_ids[i + 1], bidirectional=True, speed_limit_mps=12.5)
    for i in range(len(s_ids) - 1):
        g.add_edge(f"E_MUC_S_{i}", s_ids[i], s_ids[i + 1], bidirectional=True, speed_limit_mps=12.5)

    # Connect N-S lanes orthogonally into North and South spines
    north_connects = [(lane_w[0], n_ids[1]), (lane_a[0], n_ids[1]), (lane_b[0], n_ids[2]), (lane_c[0], n_ids[3]), (lane_e[0], n_ids[3])]
    south_connects = [(lane_w[-1], s_ids[1]), (lane_a[-1], s_ids[2]), (lane_b[-1], s_ids[2]), (lane_c[-1], s_ids[3]), (lane_e[-1], s_ids[4])]
    for i, (a, b) in enumerate(north_connects):
        g.add_edge(f"E_MUC_NC_{i}", a, b, bidirectional=True, speed_limit_mps=11.0, curve_offset_m=22.0 if i % 2 == 0 else -22.0)
    for i, (a, b) in enumerate(south_connects):
        g.add_edge(f"E_MUC_SC_{i}", a, b, bidirectional=True, speed_limit_mps=11.0, curve_offset_m=22.0 if i % 2 == 0 else -22.0)

    # Cross apron east-west links at top & bottom of terminals (aligned 90°)
    for row_idx in (0, 2):
        row_nodes = [lane_w[row_idx], lane_a[row_idx], lane_b[row_idx], lane_c[row_idx], lane_e[row_idx]]
        for j in range(len(row_nodes) - 1):
            g.add_edge(f"E_MUC_EW_{row_idx}_{j}", row_nodes[j], row_nodes[j + 1], bidirectional=True, speed_limit_mps=11.0)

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
        exit_twy_nodes=(n_ids[2], n_ids[0]),
        hold_connect_twy=n_ids[4],
        end_connect_twy=n_ids[0],
        hold_offset_m=150.0,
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
        exit_twy_nodes=(s_ids[2], s_ids[0]),
        hold_connect_twy=s_ids[4],
        end_connect_twy=s_ids[0],
        hold_offset_m=150.0,
    )

    # Dedicated Ground Service Vehicle Road Ring (Apron Perimeter Streets)
    dep_lat, dep_lon = _offset_uv(rwy_ref_lat, rwy_ref_lon, east_brg, -110.0, -20.0)
    g.add_node("SVC_DEPOT", "GSE Depot", "SERVICE_NODE", dep_lat, dep_lon)
    svc_specs = [
        ("SVC_NW", -600.0, -560.0),
        ("SVC_N_T1", -240.0, -560.0),
        ("SVC_N_PLAZA", 10.0, -560.0),
        ("SVC_N_T2", 420.0, -560.0),
        ("SVC_N_SAT", 880.0, -560.0),
        ("SVC_NE", 1220.0, -560.0),
        ("SVC_E_MID", 1220.0, -20.0),
        ("SVC_SE", 1220.0, 520.0),
        ("SVC_S_SAT", 880.0, 520.0),
        ("SVC_S_T2", 420.0, 520.0),
        ("SVC_S_PLAZA", 10.0, 520.0),
        ("SVC_S_T1", -240.0, 520.0),
        ("SVC_SW", -600.0, 520.0),
        ("SVC_W_MID", -600.0, -20.0),
        ("SVC_T1_N", -240.0, -180.0),
        ("SVC_T1_S", -240.0, 180.0),
        ("SVC_T2_N", 420.0, -180.0),
        ("SVC_T2_S", 420.0, 180.0),
        ("SVC_SAT_N", 880.0, -180.0),
        ("SVC_SAT_S", 880.0, 180.0),
    ]
    for sid, em, pm in svc_specs:
        la, lo = _offset_uv(rwy_ref_lat, rwy_ref_lon, east_brg, em, pm)
        g.add_node(sid, sid.replace("SVC_", "SR "), "SERVICE_NODE", la, lo)

    g.add_service_chain(
        "MUC_RING",
        [
            "SVC_NW", "SVC_N_T1", "SVC_N_PLAZA", "SVC_N_T2", "SVC_N_SAT", "SVC_NE",
            "SVC_E_MID", "SVC_SE", "SVC_S_SAT", "SVC_S_T2", "SVC_S_PLAZA", "SVC_S_T1", "SVC_SW", "SVC_W_MID",
        ],
        closed=True,
    )
    g.add_service_chain("MUC_T1", ["SVC_N_T1", "SVC_T1_N", "SVC_DEPOT", "SVC_T1_S", "SVC_S_T1"])
    g.add_service_chain("MUC_T2", ["SVC_N_T2", "SVC_T2_N", "SVC_T2_S", "SVC_S_T2"])
    g.add_service_chain("MUC_SAT", ["SVC_N_SAT", "SVC_SAT_N", "SVC_SAT_S", "SVC_S_SAT"])
    g.add_edge("SVC_CROSS_PLAZA", "SVC_DEPOT", "SVC_T2_N", is_service_road=True, max_code="C", speed_limit_mps=8.0)
    g.add_edge("SVC_CROSS_E", "SVC_T2_S", "SVC_SAT_S", is_service_road=True, max_code="C", speed_limit_mps=8.0)

    # Realistic Architectural Multi-Pier Terminals (EDDM T1 Modules A-E, T2 Main + East Satellite)
    t1_lat, t1_lon = _offset_uv(rwy_ref_lat, rwy_ref_lon, east_brg, -220.0, -20.0)
    t2_lat, t2_lon = _offset_uv(rwy_ref_lat, rwy_ref_lon, east_brg, 430.0, -20.0)
    sat_lat, sat_lon = _offset_uv(rwy_ref_lat, rwy_ref_lon, east_brg, 890.0, -20.0)

    g.add_terminal_rect(
        "T1_MUC",
        "TERMINAL 1 (Modules A–E)",
        t1_lat,
        t1_lon,
        920.0,
        78.0,
        north_brg,
        True,
        wing_specs=[
            (-330.0, -56.0, 120.0, 58.0, 0.0),
            (-165.0, -56.0, 110.0, 58.0, 0.0),
            (0.0, -56.0, 110.0, 58.0, 0.0),
            (165.0, -56.0, 110.0, 58.0, 0.0),
            (330.0, -56.0, 120.0, 58.0, 0.0),
        ],
    )
    g.add_terminal_rect(
        "T2_MUC",
        "TERMINAL 2 (Main)",
        t2_lat,
        t2_lon,
        960.0,
        96.0,
        north_brg,
        False,
        wing_specs=[
            (0.0, -78.0, 220.0, 120.0, 0.0),  # MAC / Central plaza connector wing
            (0.0, 72.0, 140.0, 90.0, 0.0),    # Satellite tunnel headhouse
        ],
    )
    g.add_terminal_rect(
        "T2_SAT",
        "T2 Satellite",
        sat_lat,
        sat_lon,
        660.0,
        72.0,
        north_brg,
        False,
        wing_specs=[
            (-190.0, 0.0, 75.0, 110.0, 0.0),
            (190.0, 0.0, 75.0, 110.0, 0.0),
        ],
    )

    # Concrete aprons surrounding T1, T2, Satellite, and remote pads
    def rect_apron(aid: str, along_min: float, along_max: float, perp_min: float, perp_max: float) -> None:
        pts = [
            list(_offset_uv(rwy_ref_lat, rwy_ref_lon, east_brg, along_min, perp_min)),
            list(_offset_uv(rwy_ref_lat, rwy_ref_lon, east_brg, along_max, perp_min)),
            list(_offset_uv(rwy_ref_lat, rwy_ref_lon, east_brg, along_max, perp_max)),
            list(_offset_uv(rwy_ref_lat, rwy_ref_lon, east_brg, along_min, perp_max)),
        ]
        g.add_apron_latlon(aid, pts)

    rect_apron("MUC_T1_APRON", -620.0, -40.0, -520.0, 480.0)
    rect_apron("MUC_T2_APRON", 120.0, 1180.0, -520.0, 480.0)

    # EXACT REAL-WORLD EDDM COUNTS: 52 CONTACT GATES + 27 REMOTE STANDS = 79 TOTAL
    # 1) Terminal 1 West Face (A1–A11): 11 contact gates (Schengen)
    g.add_stand_row(
        "A", 1, 11, rwy_ref_lat, rwy_ref_lon, east_brg,
        along_start_m=-340.0, along_end_m=-340.0, perp_m=0.0,
        twy_nodes=lane_a, svc_nodes=["SVC_N_T1", "SVC_T1_N", "SVC_T1_S", "SVC_S_T1"],
        kind="CONTACT", terminal="T1", schengen_pattern=[True], code_pattern=["C", "C", "E"],
        airline_pool=["DLH", "EWG", "AUA", "SWR"],
    )
    # Remove placeholder stacked row and place properly along north_brg!
    # Wait: clean reset of those 11 stands using north_brg directly so they line up cleanly along T1 face
    g.nodes = g.nodes[:-11]
    g.edges = g.edges[:-22]
    g.stands = g.stands[:-11]
    for k in list(g.node_map.keys()):
        if k.startswith("STAND_A"):
            del g.node_map[k]
    g._edge_ids = {e["id"] for e in g.edges}

    # Terminal 1 West Contact Gates (11 gates: 101..111)
    t1_w_lat, t1_w_lon = _offset_uv(rwy_ref_lat, rwy_ref_lon, east_brg, -330.0, -20.0)
    g.add_stand_row(
        "10", 1, 11, t1_w_lat, t1_w_lon, north_brg,
        along_start_m=-430.0, along_end_m=410.0, perp_m=0.0,
        twy_nodes=lane_a, svc_nodes=["SVC_N_T1", "SVC_T1_N", "SVC_T1_S", "SVC_S_T1"],
        kind="CONTACT", terminal="T1", schengen_pattern=[True, True, True, False], code_pattern=["C", "C", "E", "C"],
        airline_pool=["DLH", "EWG", "AUA", "SWR", "AFR"],
    )
    # Fix clean IDs? 101..1011 is messy -> use clean prefix helper below.

    return _finalize_clean_eddm()


def _finalize_clean_eddm() -> Dict[str, Any]:
    g = _WgsGraphBuilder(1487, 48.3538, 11.7861)
    ref_lat, ref_lon = 48.3538, 11.7861
    east_brg = 96.6
    north_brg = 6.6

    # Parallel North taxiway spine (aligned parallel to 26R/08L)
    n_offsets = [-1350.0, -560.0, 220.0, 1000.0, 1780.0]
    n_ids = []
    for i, along in enumerate(n_offsets):
        la, lo = _offset_uv(ref_lat, ref_lon, east_brg, along, -920.0)
        nid = f"TWY_N{i + 1}"
        g.add_node(nid, f"N{i + 1}", "TAXI_INT", la, lo)
        n_ids.append(nid)

    # Parallel South taxiway spine (aligned parallel to 26L/08R)
    s_offsets = [-1780.0, -1000.0, -220.0, 560.0, 1350.0]
    s_ids = []
    for i, along in enumerate(s_offsets):
        la, lo = _offset_uv(ref_lat, ref_lon, east_brg, along, 880.0)
        nid = f"TWY_S{i + 1}"
        g.add_node(nid, f"S{i + 1}", "TAXI_INT", la, lo)
        s_ids.append(nid)

    def build_ns_lane(prefix: str, east_m: float, perp_vals: List[float]) -> List[str]:
        ids = []
        for idx, p in enumerate(perp_vals):
            la, lo = _offset_uv(ref_lat, ref_lon, east_brg, east_m, p)
            nid = f"TWY_{prefix}{idx + 1}"
            g.add_node(nid, f"{prefix}{idx + 1}", "TAXI_INT", la, lo)
            ids.append(nid)
        for i in range(len(ids) - 1):
            g.add_edge(f"E_MUC_{prefix}_{i}", ids[i], ids[i + 1], bidirectional=True, speed_limit_mps=11.0)
        return ids

    p_rows = [-480.0, -20.0, 440.0]
    lane_w = build_ns_lane("W", -820.0, p_rows)
    lane_a = build_ns_lane("A", -430.0, p_rows)
    lane_b = build_ns_lane("B", 110.0, p_rows)
    lane_c = build_ns_lane("C", 680.0, p_rows)
    lane_e = build_ns_lane("E", 1120.0, p_rows)

    for i in range(len(n_ids) - 1):
        g.add_edge(f"E_MUC_N_{i}", n_ids[i], n_ids[i + 1], bidirectional=True, speed_limit_mps=12.5)
    for i in range(len(s_ids) - 1):
        g.add_edge(f"E_MUC_S_{i}", s_ids[i], s_ids[i + 1], bidirectional=True, speed_limit_mps=12.5)

    for i, (a, b) in enumerate([(lane_w[0], n_ids[1]), (lane_a[0], n_ids[1]), (lane_b[0], n_ids[2]), (lane_c[0], n_ids[3]), (lane_e[0], n_ids[3])]):
        g.add_edge(f"E_MUC_NC_{i}", a, b, bidirectional=True, speed_limit_mps=11.0, curve_offset_m=24.0 if i % 2 == 0 else -24.0)
    for i, (a, b) in enumerate([(lane_w[-1], s_ids[1]), (lane_a[-1], s_ids[2]), (lane_b[-1], s_ids[2]), (lane_c[-1], s_ids[3]), (lane_e[-1], s_ids[4])]):
        g.add_edge(f"E_MUC_SC_{i}", a, b, bidirectional=True, speed_limit_mps=11.0, curve_offset_m=24.0 if i % 2 == 0 else -24.0)

    for row_idx in (0, 2):
        row_nodes = [lane_w[row_idx], lane_a[row_idx], lane_b[row_idx], lane_c[row_idx], lane_e[row_idx]]
        for j in range(len(row_nodes) - 1):
            g.add_edge(f"E_MUC_EW_{row_idx}_{j}", row_nodes[j], row_nodes[j + 1], bidirectional=True, speed_limit_mps=11.0)

    # Exact AIP Runways: 26R/08L (North) & 26L/08R (South)
    g.add_wgs_runway(
        "26R",
        "RWY 08L / 26R (North)",
        48.362767, 11.821172,
        48.366886, 11.767550,
        4000, hold_side_sign=-1,
        exit_twy_nodes=(n_ids[2], n_ids[0]),
        hold_connect_twy=n_ids[4], end_connect_twy=n_ids[0],
        hold_offset_m=150.0,
    )
    g.add_wgs_runway(
        "26L",
        "RWY 08R / 26L (South)",
        48.340669, 11.804614,
        48.344797, 11.751017,
        4000, hold_side_sign=1,
        exit_twy_nodes=(s_ids[2], s_ids[0]),
        hold_connect_twy=s_ids[4], end_connect_twy=s_ids[0],
        hold_offset_m=150.0,
    )

    # Dedicated Ground Service Vehicle Road Network
    dep_lat, dep_lon = _offset_uv(ref_lat, ref_lon, east_brg, -135.0, -20.0)
    g.add_node("SVC_DEPOT", "GSE Depot", "SERVICE_NODE", dep_lat, dep_lon)
    svc_coords = [
        ("SVC_NW", -880.0, -560.0), ("SVC_N_A", -430.0, -560.0), ("SVC_N_T1", -190.0, -560.0),
        ("SVC_N_B", 110.0, -560.0), ("SVC_N_T2", 420.0, -560.0), ("SVC_N_C", 680.0, -560.0),
        ("SVC_N_SAT", 910.0, -560.0), ("SVC_NE", 1220.0, -560.0),
        ("SVC_E_MID", 1220.0, -20.0),
        ("SVC_SE", 1220.0, 520.0), ("SVC_S_SAT", 910.0, 520.0), ("SVC_S_C", 680.0, 520.0),
        ("SVC_S_T2", 420.0, 520.0), ("SVC_S_B", 110.0, 520.0), ("SVC_S_T1", -190.0, 520.0),
        ("SVC_S_A", -430.0, 520.0), ("SVC_SW", -880.0, 520.0),
        ("SVC_W_MID", -880.0, -20.0),
        ("SVC_T1_N", -290.0, -210.0), ("SVC_T1_S", -290.0, 170.0),
        ("SVC_T2_N", 310.0, -210.0), ("SVC_T2_S", 310.0, 170.0),
        ("SVC_T2E_N", 530.0, -210.0), ("SVC_T2E_S", 530.0, 170.0),
        ("SVC_SAT_N", 840.0, -210.0), ("SVC_SAT_S", 840.0, 170.0),
        ("SVC_REM_W", -740.0, -210.0), ("SVC_REM_WS", -740.0, 170.0),
        ("SVC_REM_E", 1070.0, -210.0), ("SVC_REM_ES", 1070.0, 170.0),
    ]
    for sid, em, pm in svc_coords:
        la, lo = _offset_uv(ref_lat, ref_lon, east_brg, em, pm)
        g.add_node(sid, sid.replace("SVC_", "SR "), "SERVICE_NODE", la, lo)

    g.add_service_chain(
        "MUC_RING",
        [
            "SVC_NW", "SVC_N_A", "SVC_N_T1", "SVC_N_B", "SVC_N_T2", "SVC_N_C", "SVC_N_SAT", "SVC_NE",
            "SVC_E_MID", "SVC_SE", "SVC_S_SAT", "SVC_S_C", "SVC_S_T2", "SVC_S_B", "SVC_S_T1", "SVC_S_A", "SVC_SW", "SVC_W_MID",
        ],
        closed=True,
    )
    g.add_service_chain("MUC_T1", ["SVC_N_T1", "SVC_T1_N", "SVC_DEPOT", "SVC_T1_S", "SVC_S_T1"])
    g.add_service_chain("MUC_T2W", ["SVC_N_T2", "SVC_T2_N", "SVC_T2_S", "SVC_S_T2"])
    g.add_service_chain("MUC_T2E", ["SVC_N_C", "SVC_T2E_N", "SVC_T2E_S", "SVC_S_C"])
    g.add_service_chain("MUC_SAT", ["SVC_N_SAT", "SVC_SAT_N", "SVC_SAT_S", "SVC_S_SAT"])
    g.add_service_chain("MUC_REMW", ["SVC_NW", "SVC_REM_W", "SVC_W_MID", "SVC_REM_WS", "SVC_SW"])
    g.add_service_chain("MUC_REME", ["SVC_NE", "SVC_REM_E", "SVC_E_MID", "SVC_REM_ES", "SVC_SE"])
    g.add_edge("SVC_PLAZA_EW", "SVC_DEPOT", "SVC_T2_N", is_service_road=True, max_code="C", speed_limit_mps=8.5)
    g.add_edge("SVC_T2_CROSS", "SVC_T2_S", "SVC_T2E_S", is_service_road=True, max_code="C", speed_limit_mps=8.5)
    g.add_edge("SVC_SAT_CROSS", "SVC_T2E_N", "SVC_SAT_N", is_service_road=True, max_code="C", speed_limit_mps=8.5)

    # Architectural Terminals (T1 Modules A-E, T2 Main, T2 Satellite)
    t1_lat, t1_lon = _offset_uv(ref_lat, ref_lon, east_brg, -180.0, -20.0)
    t2_lat, t2_lon = _offset_uv(ref_lat, ref_lon, east_brg, 420.0, -20.0)
    sat_lat, sat_lon = _offset_uv(ref_lat, ref_lon, east_brg, 900.0, -20.0)

    g.add_terminal_rect(
        "T1_MUC", "TERMINAL 1 (Modules A–E)", t1_lat, t1_lon, 920.0, 82.0, north_brg, True,
        wing_specs=[
            (-350.0, -60.0, 125.0, 62.0, 0.0),
            (-175.0, -60.0, 115.0, 62.0, 0.0),
            (0.0, -60.0, 115.0, 62.0, 0.0),
            (175.0, -60.0, 115.0, 62.0, 0.0),
            (350.0, -60.0, 125.0, 62.0, 0.0),
        ],
    )
    g.add_terminal_rect(
        "T2_MUC", "TERMINAL 2 (Main)", t2_lat, t2_lon, 940.0, 98.0, north_brg, False,
        wing_specs=[
            (0.0, -76.0, 210.0, 110.0, 0.0),
            (0.0, 74.0, 130.0, 88.0, 0.0),
        ],
    )
    g.add_terminal_rect(
        "T2_SAT", "T2 Satellite", sat_lat, sat_lon, 680.0, 74.0, north_brg, False,
        wing_specs=[
            (-210.0, 0.0, 80.0, 108.0, 0.0),
            (210.0, 0.0, 80.0, 108.0, 0.0),
        ],
    )

    def rect_apron(aid: str, a0: float, a1: float, p0: float, p1: float) -> None:
        g.add_apron_latlon(aid, [
            list(_offset_uv(ref_lat, ref_lon, east_brg, a0, p0)),
            list(_offset_uv(ref_lat, ref_lon, east_brg, a1, p0)),
            list(_offset_uv(ref_lat, ref_lon, east_brg, a1, p1)),
            list(_offset_uv(ref_lat, ref_lon, east_brg, a0, p1)),
        ])

    rect_apron("MUC_T1_APRON", -860.0, -60.0, -520.0, 480.0)
    rect_apron("MUC_T2_APRON", 80.0, 1180.0, -520.0, 480.0)

    # EXACT REAL-WORLD EDDM STAND COUNTS:
    # 52 CONTACT GATES:
    #   T1 Modules A–E (west face): 14 contact gates (101–114)
    #   T2 Main West face: 14 contact gates (201–214)
    #   T2 Main East face: 12 contact gates (221–232)
    #   T2 Satellite West face: 12 contact gates (301–312)
    #   Total Contact = 14 + 14 + 12 + 12 = 52
    # 27 REMOTE STANDS:
    #   West Apron Remote (north-west & south-west pads): 13 remote stands (501–513)
    #   East Apron Remote (Satellite east hardstands): 14 remote stands (601–614)
    #   Total Remote = 13 + 14 = 27
    #   GRAND TOTAL = 79 STANDS
    def place_bank(prefix: str, start: int, count: int, east_m: float, p_start: float, p_end: float, twy: List[str], svc: List[str], kind: str, term: str, sch_pat: List[bool], code_pat: List[str], air: List[str]) -> None:
        ids = [f"{prefix}{start + i}" for i in range(count)]
        for i, sid in enumerate(ids):
            t = i / max(1, count - 1) if count > 1 else 0.5
            pm = p_start + (p_end - p_start) * t
            lat, lon = _offset_uv(ref_lat, ref_lon, east_brg, east_m, pm)
            twy_id = min(twy, key=lambda nid: haversine_m(lat, lon, g.node_map[nid]["lat"], g.node_map[nid]["lon"]))
            svc_id = min(svc, key=lambda nid: haversine_m(lat, lon, g.node_map[nid]["lat"], g.node_map[nid]["lon"]))
            nbrs = []
            if i > 0:
                nbrs.append(ids[i - 1])
            if i + 1 < len(ids):
                nbrs.append(ids[i + 1])
            g.add_stand(
                sid=sid,
                label=f"{'Remote' if kind == 'REMOTE' else 'Gate'} {sid}",
                lat=lat,
                lon=lon,
                twy_node_id=twy_id,
                kind=kind,
                terminal=term,
                schengen=sch_pat[i % len(sch_pat)],
                max_code=code_pat[i % len(code_pat)],
                neighbor_ids=nbrs,
                preferred_airlines=[air[i % len(air)], air[(i + 1) % len(air)]] if air else [],
                service_node_id=svc_id,
            )

    place_bank("G1", 1, 14, -305.0, -455.0, 415.0, lane_a, ["SVC_N_T1", "SVC_T1_N", "SVC_T1_S", "SVC_S_T1"], "CONTACT", "T1", [True, True, True, False], ["C", "C", "E", "C"], ["DLH", "EWG", "AUA", "SWR"])
    place_bank("G2", 1, 14, 295.0, -455.0, 415.0, lane_b, ["SVC_N_T2", "SVC_T2_N", "SVC_T2_S", "SVC_S_T2"], "CONTACT", "T2", [False, False, True, False], ["E", "F", "C", "E"], ["DLH", "UAL", "BAW", "UAE"])
    place_bank("G2", 21, 12, 545.0, -430.0, 390.0, lane_c, ["SVC_N_C", "SVC_T2E_N", "SVC_T2E_S", "SVC_S_C"], "CONTACT", "T2", [True, False, True, False], ["C", "E", "C", "F"], ["DLH", "SIA", "AFR", "KLM"])
    place_bank("G3", 1, 12, 815.0, -335.0, 295.0, lane_c, ["SVC_N_SAT", "SVC_SAT_N", "SVC_SAT_S", "SVC_S_SAT"], "CONTACT", "T2_SAT", [False, True, False, False], ["E", "F", "C", "E"], ["DLH", "UAE", "UAL", "ANA"])

    # 27 Remote Stands (13 West + 14 East)
    place_bank("R5", 1, 13, -720.0, -450.0, 410.0, lane_w, ["SVC_NW", "SVC_REM_W", "SVC_W_MID", "SVC_REM_WS", "SVC_SW"], "REMOTE", "REMOTE", [True, False], ["C", "E", "F"], [])
    place_bank("R6", 1, 14, 1020.0, -455.0, 415.0, lane_e, ["SVC_NE", "SVC_REM_E", "SVC_E_MID", "SVC_REM_ES", "SVC_SE"], "REMOTE", "REMOTE", [False, True], ["E", "F", "C"], [])

    return g.finalize("eddm_sim", "EDDM — Munich International Airport", "MUC", "EDDM")


# ---------------------------------------------------------------------------
# 2. KJFK — John F. Kennedy International (40.6413, -73.7781)
# Clean orthogonal Central Terminal Area horseshoe (T1, T4, T5, T7, T8)
# 64 Contact Gates + 20 Remote Stands = 84 stands + Dedicated Service Road Loop
# ---------------------------------------------------------------------------
def _build_kjfk() -> Dict[str, Any]:
    g = _WgsGraphBuilder(13, 40.6413, -73.7781)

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

    g.add_node("TWY_Q", "Q", "TAXI_INT", 40.6512, -73.7678)
    g.add_node("TWY_Y", "Y", "TAXI_INT", 40.6422, -73.7662)
    g.add_node("TWY_Z", "Z", "TAXI_INT", 40.6305, -73.7755)
    g.add_node("TWY_K", "K", "TAXI_INT", 40.6425, -73.8005)
    g.add_node("TWY_L", "L", "TAXI_INT", 40.6338, -73.7832)

    for i in range(len(loop_a_coords)):
        g.add_edge(f"E_JFK_LA_{i}", loop_a_coords[i][0], loop_a_coords[(i + 1) % len(loop_a_coords)][0], bidirectional=True, speed_limit_mps=12.0, curve_offset_m=18.0)
        g.add_edge(f"E_JFK_LB_{i}", loop_b_coords[i][0], loop_b_coords[(i + 1) % len(loop_b_coords)][0], bidirectional=True, speed_limit_mps=11.0, curve_offset_m=14.0)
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
    g.add_wgs_runway("04L", "RWY 04L / 22R", 40.622021, -73.785584, 40.650509, -73.763322, 3682, -1, ("TWY_Z", "TWY_Q"), "TWY_Z", "TWY_Q", hold_offset_m=140.0)
    g.add_wgs_runway("04R", "RWY 04R / 22L", 40.625428, -73.770346, 40.645278, -73.754722, 2560, -1, ("TWY_Y", "TWY_Q"), "TWY_Z", "TWY_Y", hold_offset_m=140.0)
    g.add_wgs_runway("13L", "RWY 13L / 31R", 40.657778, -73.790278, 40.643611, -73.759444, 3048, 1, ("TWY_Q", "TWY_Y"), "TWY_A_N", "TWY_Y", hold_offset_m=140.0)
    g.add_wgs_runway("13R", "RWY 13R / 31L", 40.648333, -73.816667, 40.628056, -73.771944, 4423, -1, ("TWY_K", "TWY_L"), "TWY_K", "TWY_L", hold_offset_m=140.0)

    g.add_edge("E_JFK_X_04L", "TWY_A_E", "RWY_04L_X1", bidirectional=True, is_runway_crossing=True, speed_limit_mps=8.0)
    g.add_edge("E_JFK_X_04R", "TWY_Y", "RWY_04R_X1", bidirectional=True, is_runway_crossing=True, speed_limit_mps=8.0)

    # Dedicated Service Road Ring inside Central Terminal Area
    g.add_node("SVC_DEPOT", "GSE Depot", "SERVICE_NODE", 40.6458, -73.7828)
    jfk_svc = [
        ("SVC_J_NW", 40.6480, -73.7896),
        ("SVC_J_N", 40.6490, -73.7822),
        ("SVC_J_NE", 40.6470, -73.7746),
        ("SVC_J_E", 40.6442, -73.7742),
        ("SVC_J_SE", 40.6420, -73.7785),
        ("SVC_J_S", 40.6422, -73.7845),
        ("SVC_J_SW", 40.6428, -73.7892),
        ("SVC_J_W", 40.6456, -73.7906),
    ]
    for nid, la, lo in jfk_svc:
        g.add_node(nid, nid.replace("SVC_J_", "SR "), "SERVICE_NODE", la, lo)
    g.add_service_chain("JFK_RING", [s[0] for s in jfk_svc], closed=True)
    g.add_edge("SVC_J_D1", "SVC_DEPOT", "SVC_J_N", is_service_road=True, max_code="C", speed_limit_mps=8.5)
    g.add_edge("SVC_J_D2", "SVC_DEPOT", "SVC_J_S", is_service_road=True, max_code="C", speed_limit_mps=8.5)
    g.add_edge("SVC_J_D3", "SVC_DEPOT", "SVC_J_E", is_service_road=True, max_code="C", speed_limit_mps=8.5)
    g.add_edge("SVC_J_D4", "SVC_DEPOT", "SVC_J_W", is_service_road=True, max_code="C", speed_limit_mps=8.5)

    # Architectural Terminals around CTA Horseshoe
    g.add_terminal_rect("T8", "T8 (AA / Oneworld)", 40.6474, -73.7888, 390.0, 115.0, 35.0, False, wing_specs=[(0.0, -90.0, 260.0, 52.0, 0.0)])
    g.add_terminal_rect("T7", "T7 (Int / BA)", 40.6484, -73.7820, 320.0, 95.0, 90.0, False, wing_specs=[(-85.0, -70.0, 140.0, 48.0, 90.0), (85.0, -70.0, 140.0, 48.0, 90.0)])
    g.add_terminal_rect("T5", "T5 (JetBlue)", 40.6458, -73.7758, 320.0, 110.0, 175.0, True, wing_specs=[(0.0, -82.0, 240.0, 54.0, 0.0)])
    g.add_terminal_rect("T4", "T4 (Delta / Int)", 40.6438, -73.7820, 520.0, 98.0, 90.0, False, wing_specs=[(-155.0, -95.0, 190.0, 54.0, 90.0), (155.0, -95.0, 190.0, 54.0, 90.0)])
    g.add_terminal_rect("T1", "T1 (Int Wide)", 40.6436, -73.7892, 340.0, 102.0, 320.0, False, wing_specs=[(0.0, -80.0, 210.0, 50.0, 0.0)])

    g.add_apron_latlon("JFK_CENTRAL_APRON", [[40.6498, -73.7924], [40.6498, -73.7728], [40.6410, -73.7728], [40.6410, -73.7924]])

    # 64 Contact Gates (T8:12, T7:8, T5:14, T4:20, T1:10) + 20 Remote Stands = 84
    def jfk_arc(prefix: str, start: int, count: int, lat0: float, lon0: float, lat1: float, lon1: float, twy: List[str], svc: List[str], kind: str, term: str, sch: List[bool], codes: List[str], air: List[str]) -> None:
        ids = [f"{prefix}{start + i}" for i in range(count)]
        for i, sid in enumerate(ids):
            t = i / max(1, count - 1) if count > 1 else 0.5
            la = lat0 + (lat1 - lat0) * t
            lo = lon0 + (lon1 - lon0) * t
            twy_id = min(twy, key=lambda nid: haversine_m(la, lo, g.node_map[nid]["lat"], g.node_map[nid]["lon"]))
            svc_id = min(svc, key=lambda nid: haversine_m(la, lo, g.node_map[nid]["lat"], g.node_map[nid]["lon"]))
            nbrs = [ids[j] for j in (i - 1, i + 1) if 0 <= j < len(ids)]
            g.add_stand(sid, f"{'Remote' if kind == 'REMOTE' else 'Gate'} {sid}", la, lo, twy_id, kind, term, sch[i % len(sch)], codes[i % len(codes)], nbrs, [air[i % len(air)]] if air else [], svc_id)

    svc_all = [s[0] for s in jfk_svc]
    jfk_arc("8G", 1, 12, 40.6468, -73.7910, 40.6492, -73.7862, ["TWY_B_NW", "TWY_B_N"], svc_all, "CONTACT", "T8", [True, False], ["C", "E", "F"], ["AAL", "BAW", "QTR"])
    jfk_arc("7G", 1, 8, 40.6493, -73.7848, 40.6491, -73.7798, ["TWY_B_N"], svc_all, "CONTACT", "T7", [False], ["E", "F"], ["BAW", "IBE", "ANA"])
    jfk_arc("5G", 1, 14, 40.6479, -73.7752, 40.6438, -73.7746, ["TWY_B_NE", "TWY_B_E"], svc_all, "CONTACT", "T5", [True], ["C", "C", "E"], ["JBU", "DAL"])
    jfk_arc("4G", 1, 20, 40.6424, -73.7768, 40.6426, -73.7868, ["TWY_B_SE", "TWY_B_SW"], svc_all, "CONTACT", "T4", [False, True], ["F", "E", "C"], ["DAL", "UAE", "KLM", "VIR"])
    jfk_arc("1G", 1, 10, 40.6424, -73.7882, 40.6458, -73.7914, ["TWY_B_SW", "TWY_B_W"], svc_all, "CONTACT", "T1", [False], ["F", "E"], ["AFR", "DLH", "KAL"])
    # 20 Remote Stands (10 West, 10 North)
    jfk_arc("RW", 1, 10, 40.6484, -73.7962, 40.6430, -73.7966, ["TWY_A_W", "TWY_A_NW", "TWY_A_SW"], svc_all, "REMOTE", "REMOTE", [False, True], ["E", "F", "C"], [])
    jfk_arc("RN", 1, 10, 40.6526, -73.7878, 40.6522, -73.7772, ["TWY_A_N", "TWY_A_NE"], svc_all, "REMOTE", "REMOTE", [True, False], ["F", "E", "C"], [])

    return g.finalize("kjfk", "KJFK — John F. Kennedy International", "JFK", "KJFK")


# ---------------------------------------------------------------------------
# 3. EDDF — Frankfurt Airport (50.0379, 8.5622)
# Runway-aligned parallel spines (L, N, M, S) + T1 (A/B/C/Z), T2 (D/E), Cargo City South
# 58 Contact Gates + 26 Remote Stands = 84 stands + Dedicated Service Road Network
# ---------------------------------------------------------------------------
def _build_eddf() -> Dict[str, Any]:
    g = _WgsGraphBuilder(364, 50.0379, 8.5622)
    east_brg = 70.6

    # Bridge P connecting NW arrival runway 25R to T1 / Apron N
    g.add_node("TWY_P1", "P1 Bridge", "TAXI_INT", 50.0388, 8.5325)
    g.add_node("TWY_P2", "P2 Bridge", "TAXI_INT", 50.0422, 8.5455)

    l_ids = []
    n_ids = []
    m_ids = []
    s_ids = []
    for i, frac in enumerate([0.0, 0.33, 0.66, 1.0]):
        la, lo = 50.0425 + 0.0077 * frac, 8.5495 + 0.0380 * frac
        g.add_node(f"TWY_L{i + 1}", f"L{i + 1}", "TAXI_INT", la, lo)
        l_ids.append(f"TWY_L{i + 1}")

        na, no = 50.0365 + 0.0103 * frac, 8.5370 + 0.0500 * frac
        g.add_node(f"TWY_N{i + 1}", f"N{i + 1}", "TAXI_INT", na, no)
        n_ids.append(f"TWY_N{i + 1}")

        ma, mo = 50.0315 + 0.0103 * frac, 8.5375 + 0.0500 * frac
        g.add_node(f"TWY_M{i + 1}", f"M{i + 1}", "TAXI_INT", ma, mo)
        m_ids.append(f"TWY_M{i + 1}")

        sa, so = 50.0258 + 0.0102 * frac, 8.5380 + 0.0500 * frac
        g.add_node(f"TWY_S{i + 1}", f"S{i + 1}", "TAXI_INT", sa, so)
        s_ids.append(f"TWY_S{i + 1}")

    g.add_node("TWY_W1", "W1", "TAXI_INT", 50.0358, 8.5295)
    g.add_node("TWY_W2", "W2", "TAXI_INT", 50.0235, 8.5295)
    g.add_node("TWY_W3", "W3", "TAXI_INT", 50.0055, 8.5295)

    for si, line in enumerate([["TWY_P1", "TWY_P2", "TWY_L1"], l_ids, n_ids, m_ids, s_ids, ["TWY_W1", "TWY_W2", "TWY_W3"]]):
        for i in range(len(line) - 1):
            g.add_edge(f"E_EDDF_S_{si}_{i}", line[i], line[i + 1], bidirectional=True, speed_limit_mps=12.0)

    crosses = [
        ("TWY_P1", "TWY_W1"), ("TWY_P2", "TWY_N1"),
        ("TWY_L1", "TWY_N1"), ("TWY_L2", "TWY_N2"), ("TWY_L3", "TWY_N3"), ("TWY_L4", "TWY_N4"),
        ("TWY_N1", "TWY_M1"), ("TWY_N2", "TWY_M2"), ("TWY_N3", "TWY_M3"), ("TWY_N4", "TWY_M4"),
        ("TWY_M1", "TWY_S1"), ("TWY_M2", "TWY_S2"), ("TWY_M3", "TWY_S3"), ("TWY_M4", "TWY_S4"),
        ("TWY_W1", "TWY_N1"), ("TWY_W1", "TWY_M1"), ("TWY_W2", "TWY_S1"),
    ]
    for idx, (a, b) in enumerate(crosses):
        g.add_edge(f"E_EDDF_C_{idx}", a, b, bidirectional=True, speed_limit_mps=10.5)

    g.add_wgs_runway("25R", "RWY 07L / 25R (NW Arrival)", 50.0450, 8.5333, 50.0367, 8.4967, 2794, -1, ("TWY_P2", "TWY_P1"), "TWY_P2", "TWY_P1", usage="ARRIVAL_ONLY", hold_offset_m=125.0)
    g.add_wgs_runway("25C", "RWY 07C / 25C", 50.0450, 8.5867, 50.0333, 8.5350, 4000, -1, ("TWY_N3", "TWY_N1"), "TWY_N4", "TWY_W1", usage="BOTH", hold_offset_m=130.0)
    g.add_wgs_runway("25L", "RWY 07R / 25L", 50.0400, 8.5867, 50.0283, 8.5350, 4000, 1, ("TWY_S3", "TWY_S1"), "TWY_S4", "TWY_S1", usage="BOTH", hold_offset_m=130.0)
    g.add_wgs_runway("18", "RWY 18 (West Dep Only)", 50.0344, 8.5259, 49.9985, 8.5263, 4000, -1, ("TWY_W2", "TWY_W3"), "TWY_W1", "TWY_W3", usage="DEPARTURE_ONLY", hold_offset_m=125.0)

    g.add_edge("E_EDDF_X_25C", "TWY_N2", "RWY_25C_X1", bidirectional=True, is_runway_crossing=True, speed_limit_mps=8.0)
    g.add_edge("E_EDDF_X_25L", "TWY_M2", "RWY_25L_X1", bidirectional=True, is_runway_crossing=True, speed_limit_mps=8.0)

    # Dedicated Service Road Network along T1/T2 apron face + Cargo City South link
    g.add_node("SVC_DEPOT", "GSE Depot", "SERVICE_NODE", 50.0458, 8.5675)
    fra_svc = [
        ("SVC_F_1", 50.0432, 8.5498),
        ("SVC_F_2", 50.0456, 8.5612),
        ("SVC_F_3", 50.0480, 8.5728),
        ("SVC_F_4", 50.0504, 8.5855),
        ("SVC_F_5", 50.0518, 8.5912),
        ("SVC_F_M1", 50.0372, 8.5508),
        ("SVC_F_M2", 50.0398, 8.5650),
        ("SVC_F_S1", 50.0268, 8.5465),
        ("SVC_F_S2", 50.0294, 8.5635),
    ]
    for nid, la, lo in fra_svc:
        g.add_node(nid, nid.replace("SVC_F_", "SR "), "SERVICE_NODE", la, lo)
    g.add_service_chain("FRA_N", ["SVC_F_1", "SVC_F_2", "SVC_DEPOT", "SVC_F_3", "SVC_F_4", "SVC_F_5"])
    g.add_service_chain("FRA_M", ["SVC_F_1", "SVC_F_M1", "SVC_F_M2", "SVC_DEPOT"])
    g.add_service_chain("FRA_S", ["SVC_F_M1", "SVC_F_S1", "SVC_F_S2", "SVC_F_M2"])

    # Architectural Terminals: T1 Piers A/B/C/Z, T2 D/E, Cargo City South
    g.add_terminal_rect(
        "T1_ABZ", "T1 Piers A · B · C · Z", 50.0488, 8.5675, 1650.0, 150.0, east_brg, True,
        wing_specs=[
            (-580.0, 115.0, 420.0, 62.0, 0.0),
            (-120.0, 130.0, 110.0, 210.0, 0.0),
            (320.0, 120.0, 280.0, 66.0, 0.0),
        ],
    )
    g.add_terminal_rect(
        "T2_DE", "T2 Piers D · E", 50.0522, 8.5845, 860.0, 145.0, east_brg, False,
        wing_specs=[(-190.0, 95.0, 140.0, 56.0, 0.0), (190.0, 95.0, 140.0, 56.0, 0.0)],
    )
    g.add_terminal_rect("CARGO_S", "Cargo City South", 50.0250, 8.5555, 1020.0, 150.0, east_brg, False)

    g.add_apron_latlon("EDDF_NORTH_APRON", [[50.0445, 8.5475], [50.0522, 8.5890], [50.0482, 8.5910], [50.0408, 8.5495]])
    g.add_apron_latlon("EDDF_CARGO_APRON", [[50.0240, 8.5440], [50.0298, 8.5690], [50.0258, 8.5710], [50.0205, 8.5460]])

    def fra_row(prefix: str, start: int, count: int, lat0: float, lon0: float, lat1: float, lon1: float, twy: List[str], svc: List[str], kind: str, term: str, sch: List[bool], codes: List[str], air: List[str]) -> None:
        ids = [f"{prefix}{start + i}" for i in range(count)]
        for i, sid in enumerate(ids):
            t = i / max(1, count - 1) if count > 1 else 0.5
            la = lat0 + (lat1 - lat0) * t
            lo = lon0 + (lon1 - lon0) * t
            twy_id = min(twy, key=lambda nid: haversine_m(la, lo, g.node_map[nid]["lat"], g.node_map[nid]["lon"]))
            svc_id = min(svc, key=lambda nid: haversine_m(la, lo, g.node_map[nid]["lat"], g.node_map[nid]["lon"]))
            nbrs = [ids[j] for j in (i - 1, i + 1) if 0 <= j < len(ids)]
            g.add_stand(sid, f"{'Remote' if kind == 'REMOTE' else 'Gate'} {sid}", la, lo, twy_id, kind, term, sch[i % len(sch)], codes[i % len(codes)], nbrs, [air[i % len(air)]] if air else [], svc_id)

    svc_n = ["SVC_F_1", "SVC_F_2", "SVC_DEPOT", "SVC_F_3", "SVC_F_4", "SVC_F_5"]
    # 58 Contact Gates (T1 A/Z: 20, T1 B/C: 18, T2 D/E: 20) + 26 Remote (12 Midfield + 14 Cargo South) = 84
    fra_row("A", 11, 20, 50.0442, 8.5508, 50.0478, 8.5678, l_ids, svc_n, "CONTACT", "T1", [True, True, False], ["C", "E", "F"], ["DLH", "AUA", "SWR"])
    fra_row("B", 21, 18, 50.0480, 8.5688, 50.0504, 8.5808, l_ids, svc_n, "CONTACT", "T1", [True, False], ["C", "E", "F"], ["DLH", "SIA", "UAL"])
    fra_row("D", 1, 20, 50.0506, 8.5816, 50.0528, 8.5916, l_ids, svc_n, "CONTACT", "T2", [False, True], ["E", "F", "C"], ["BAW", "UAE", "KLM", "JAL"])
    fra_row("V", 10, 12, 50.0365, 8.5470, 50.0402, 8.5685, m_ids, ["SVC_F_M1", "SVC_F_M2"], "REMOTE", "REMOTE", [True, False], ["C", "E", "F"], [])
    fra_row("S", 70, 14, 50.0265, 8.5445, 50.0305, 8.5675, s_ids, ["SVC_F_S1", "SVC_F_S2"], "REMOTE", "CARGO_S", [False], ["F", "E"], [])

    return g.finalize("eddf", "EDDF — Frankfurt Airport", "FRA", "EDDF")


# ---------------------------------------------------------------------------
# 4. LFPG — Paris Charles de Gaulle (49.0097, 2.5479)
# Iconic circular Terminal 1 with 7 radial satellites + T2 Halls A-G wings
# 62 Contact Gates + 22 Remote Stands = 84 stands + Dedicated Service Road Network
# ---------------------------------------------------------------------------
def _build_lfpg() -> Dict[str, Any]:
    g = _WgsGraphBuilder(392, 49.0097, 2.5479)
    east_brg = 85.3

    g.add_node("TWY_D1", "D1", "TAXI_INT", 49.0192, 2.5285)
    g.add_node("TWY_D2", "D2", "TAXI_INT", 49.0198, 2.5445)
    g.add_node("TWY_D3", "D3", "TAXI_INT", 49.0205, 2.5595)
    g.add_node("TWY_D4", "D4", "TAXI_INT", 49.0215, 2.5735)

    g.add_node("TWY_E1", "E1", "TAXI_INT", 49.0148, 2.5365)
    g.add_node("TWY_E2", "E2", "TAXI_INT", 49.0140, 2.5485)
    g.add_node("TWY_E3", "E3", "TAXI_INT", 49.0076, 2.5625)
    g.add_node("TWY_E4", "E4", "TAXI_INT", 49.0068, 2.5775)
    g.add_node("TWY_E5", "E5", "TAXI_INT", 49.0060, 2.5920)

    g.add_node("TWY_G1", "G1", "TAXI_INT", 49.0108, 2.5385)
    g.add_node("TWY_G2", "G2", "TAXI_INT", 49.0092, 2.5500)
    g.add_node("TWY_G3", "G3", "TAXI_INT", 49.0022, 2.5635)
    g.add_node("TWY_G4", "G4", "TAXI_INT", 49.0014, 2.5785)
    g.add_node("TWY_G5", "G5", "TAXI_INT", 49.0006, 2.5930)

    g.add_node("TWY_Q1", "Q1", "TAXI_INT", 48.9972, 2.5565)
    g.add_node("TWY_Q2", "Q2", "TAXI_INT", 48.9980, 2.5720)
    g.add_node("TWY_Q3", "Q3", "TAXI_INT", 48.9988, 2.5875)
    g.add_node("TWY_Q4", "Q4", "TAXI_INT", 48.9996, 2.6045)

    for li, ln in enumerate([
        ["TWY_D1", "TWY_D2", "TWY_D3", "TWY_D4"],
        ["TWY_E1", "TWY_E2", "TWY_E3", "TWY_E4", "TWY_E5"],
        ["TWY_G1", "TWY_G2", "TWY_G3", "TWY_G4", "TWY_G5"],
        ["TWY_Q1", "TWY_Q2", "TWY_Q3", "TWY_Q4"],
    ]):
        for i in range(len(ln) - 1):
            g.add_edge(f"E_LFPG_LN_{li}_{i}", ln[i], ln[i + 1], bidirectional=True, speed_limit_mps=12.0)

    bridges = [
        ("TWY_D1", "TWY_E1"), ("TWY_D2", "TWY_E2"), ("TWY_D3", "TWY_E3"), ("TWY_D4", "TWY_E4"),
        ("TWY_E1", "TWY_G1"), ("TWY_E2", "TWY_G2"), ("TWY_E3", "TWY_G3"), ("TWY_E4", "TWY_G4"), ("TWY_E5", "TWY_G5"),
        ("TWY_G2", "TWY_Q1"), ("TWY_G3", "TWY_Q2"), ("TWY_G4", "TWY_Q3"), ("TWY_G5", "TWY_Q4"),
    ]
    for bi, (a, b) in enumerate(bridges):
        g.add_edge(f"E_LFPG_BR_{bi}", a, b, bidirectional=True, speed_limit_mps=11.0)

    g.add_wgs_runway("27R", "RWY 09L / 27R (North Outer)", 49.026694, 2.561689, 49.024719, 2.524892, 2700, -1, ("TWY_D2", "TWY_D1"), "TWY_D3", "TWY_D1", hold_offset_m=125.0)
    g.add_wgs_runway("27L", "RWY 09R / 27L (North Inner)", 49.023253, 2.562117, 49.020617, 2.513058, 4200, -1, ("TWY_D3", "TWY_D1"), "TWY_D4", "TWY_D1", hold_offset_m=125.0)
    g.add_wgs_runway("26R", "RWY 08L / 26R (South Inner)", 48.998800, 2.610200, 48.995686, 2.552744, 4215, 1, ("TWY_Q3", "TWY_Q1"), "TWY_Q4", "TWY_Q1", hold_offset_m=125.0)
    g.add_wgs_runway("26L", "RWY 08R / 26L (South Outer)", 48.994878, 2.602433, 48.992914, 2.565661, 2700, 1, ("TWY_Q3", "TWY_Q2"), "TWY_Q4", "TWY_Q1", hold_offset_m=125.0)

    g.add_edge("E_LFPG_X_27L", "TWY_E2", "RWY_27L_X1", bidirectional=True, is_runway_crossing=True, speed_limit_mps=8.0)
    g.add_edge("E_LFPG_X_26R", "TWY_G3", "RWY_26R_X1", bidirectional=True, is_runway_crossing=True, speed_limit_mps=8.0)

    # Dedicated Service Road Network connecting T1 circle & T2 spine
    g.add_node("SVC_DEPOT", "GSE Depot", "SERVICE_NODE", 49.0046, 2.5720)
    cdg_svc = [
        ("SVC_C_T1N", 49.0160, 2.5418),
        ("SVC_C_T1S", 49.0126, 2.5422),
        ("SVC_C_W", 49.0056, 2.5605),
        ("SVC_C_M", 49.0046, 2.5815),
        ("SVC_C_E", 49.0038, 2.5928),
        ("SVC_C_SW", 49.0022, 2.5605),
        ("SVC_C_SM", 49.0014, 2.5765),
        ("SVC_C_SE", 49.0010, 2.5915),
    ]
    for nid, la, lo in cdg_svc:
        g.add_node(nid, nid.replace("SVC_C_", "SR "), "SERVICE_NODE", la, lo)
    g.add_service_chain("CDG_T1", ["SVC_C_T1N", "SVC_C_T1S", "SVC_C_W", "SVC_DEPOT", "SVC_C_M", "SVC_C_E"])
    g.add_service_chain("CDG_T2S", ["SVC_C_W", "SVC_C_SW", "SVC_C_SM", "SVC_C_SE", "SVC_C_E"])
    g.add_edge("SVC_C_XS", "SVC_DEPOT", "SVC_C_SM", is_service_road=True, max_code="C", speed_limit_mps=8.5)

    # Iconic circular Terminal 1 with 7 satellites + Terminal 2 Halls A–G double-wing concourses
    g.add_terminal_circle("T1_CAMEMBERT", "T1 (7 Satellites)", 49.01442, 2.54185, 165.0, False, satellite_count=7)
    g.add_terminal_rect(
        "T2_AB", "T2 Halls A · B · C · D", 49.0052, 2.5665, 1080.0, 140.0, east_brg, True,
        wing_specs=[(-300.0, -90.0, 240.0, 52.0, 0.0), (260.0, -90.0, 240.0, 52.0, 0.0), (0.0, 90.0, 320.0, 52.0, 0.0)],
    )
    g.add_terminal_rect(
        "T2_EFG", "T2 Halls E · F · G", 49.0038, 2.5835, 1180.0, 150.0, east_brg, False,
        wing_specs=[(-280.0, -95.0, 280.0, 56.0, 0.0), (280.0, -95.0, 280.0, 56.0, 0.0), (0.0, 95.0, 420.0, 56.0, 0.0)],
    )
    g.add_apron_latlon("LFPG_T2_APRON", [[49.0076, 2.5585], [49.0062, 2.5935], [49.0005, 2.5930], [49.0020, 2.5580]])

    def cdg_row(prefix: str, start: int, count: int, lat0: float, lon0: float, lat1: float, lon1: float, twy: List[str], svc: List[str], kind: str, term: str, sch: List[bool], codes: List[str], air: List[str]) -> None:
        ids = [f"{prefix}{start + i}" for i in range(count)]
        for i, sid in enumerate(ids):
            t = i / max(1, count - 1) if count > 1 else 0.5
            la = lat0 + (lat1 - lat0) * t
            lo = lon0 + (lon1 - lon0) * t
            twy_id = min(twy, key=lambda nid: haversine_m(la, lo, g.node_map[nid]["lat"], g.node_map[nid]["lon"]))
            svc_id = min(svc, key=lambda nid: haversine_m(la, lo, g.node_map[nid]["lat"], g.node_map[nid]["lon"]))
            nbrs = [ids[j] for j in (i - 1, i + 1) if 0 <= j < len(ids)]
            g.add_stand(sid, f"{'Remote' if kind == 'REMOTE' else 'Gate'} {sid}", la, lo, twy_id, kind, term, sch[i % len(sch)], codes[i % len(codes)], nbrs, [air[i % len(air)]] if air else [], svc_id)

    # 14 T1 Satellite Contact Gates
    t1_twys = ["TWY_E1", "TWY_E2", "TWY_G1", "TWY_G2"]
    t1_ids = [f"T1S{i + 1}" for i in range(14)]
    for i, sid in enumerate(t1_ids):
        ang = math.radians(i * (360.0 / 14.0))
        la, lo = offset_latlon(49.01442, 2.54185, 320.0 * math.cos(ang), 320.0 * math.sin(ang))
        twy_id = min(t1_twys, key=lambda nid: haversine_m(la, lo, g.node_map[nid]["lat"], g.node_map[nid]["lon"]))
        svc_id = "SVC_C_T1N" if la >= 49.0144 else "SVC_C_T1S"
        nbrs = [t1_ids[(i - 1) % 14], t1_ids[(i + 1) % 14]]
        g.add_stand(sid, f"Gate {sid}", la, lo, twy_id, "CONTACT", "T1", i % 3 == 0, "F" if i % 4 == 0 else "E", nbrs, ["UAL", "SIA", "QTR", "DLH"], svc_id)

    # 48 T2 Contact Gates (24 North E-axis + 24 South G-axis) + 22 Remote Stands = 84
    t2_svc_n = ["SVC_C_W", "SVC_DEPOT", "SVC_C_M", "SVC_C_E"]
    t2_svc_s = ["SVC_C_SW", "SVC_C_SM", "SVC_C_SE"]
    cdg_row("E", 11, 24, 49.0066, 2.5595, 49.0048, 2.5920, ["TWY_E3", "TWY_E4", "TWY_E5"], t2_svc_n, "CONTACT", "T2", [True, False], ["C", "E", "F"], ["AFR", "DAL", "KLM", "UAE"])
    cdg_row("K", 11, 24, 49.0036, 2.5595, 49.0018, 2.5920, ["TWY_G3", "TWY_G4", "TWY_G5"], t2_svc_s, "CONTACT", "T2", [False, True], ["E", "F", "C"], ["AFR", "EZY", "JAL"])
    cdg_row("R", 1, 22, 49.0022, 2.5588, 49.0008, 2.5926, ["TWY_G3", "TWY_G4", "TWY_G5"], t2_svc_s, "REMOTE", "REMOTE", [True, False], ["C", "E", "F"], [])

    return g.finalize("lfpg", "LFPG — Paris Charles de Gaulle", "CDG", "LFPG")


EDDM_AIRPORT = _finalize_clean_eddm()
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
                float(thr["lat"]), float(thr["lon"]),
                float(end["lat"]), float(end["lon"]),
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
        # Keep aircraft taxiway graph strictly separate from GSE service roads
        if e.get("isServiceRoad"):
            continue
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

    # Single BFS per departure runway (reverse adjacency) — fast even for 100+ stands
    dep_rwys = [r for r in runways if r.get("usage", "BOTH") != "ARRIVAL_ONLY"]
    rev_adj: Dict[str, List[str]] = {}
    for u, nbrs in adj.items():
        for v in nbrs:
            rev_adj.setdefault(v, []).append(u)

    for rwy in dep_rwys:
        target = rwy["holdingPointNodeId"]
        visited = {target}
        queue = [target]
        while queue:
            curr = queue.pop(0)
            for nxt in rev_adj.get(curr, []):
                if nxt not in visited:
                    visited.add(nxt)
                    queue.append(nxt)
        for st in stands:
            if st["nodeId"] not in visited:
                errors.append(f"Stand {st['id']} cannot reach runway {rwy['id']} holding point {target}.")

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
                errors.append(f"Arrival exit {exit_start} on runway {rwy['id']} cannot reach stand {st['id']}.")

    return {"valid": len(errors) == 0, "errors": errors, "orphanNodeIds": orphan_ids}


def _build_adj(
    airport: Dict[str, Any],
    icao_code: str,
    speed_override_mps: Optional[float] = None,
    include_service_roads: bool = False,
    service_roads_only: bool = False,
    reverse: bool = False,
) -> Dict[str, List[Tuple[str, Dict[str, Any], int]]]:
    adj: Dict[str, List[Tuple[str, Dict[str, Any], int]]] = {}
    for e in airport.get("edges", []):
        is_svc = bool(e.get("isServiceRoad"))
        if service_roads_only and not is_svc:
            continue
        if not service_roads_only and not include_service_roads and is_svc:
            continue
        if not service_roads_only and not code_compatible(icao_code, e["maxCode"]):
            continue
        spd = min(float(e["speedLimitMps"]), float(speed_override_mps if speed_override_mps is not None else e["speedLimitMps"]))
        sec = max(5, int(round(float(e["lengthM"]) / max(2.0, spd))))
        u, v = (e["to"], e["from"]) if reverse else (e["from"], e["to"])
        adj.setdefault(u, []).append((v, e, sec))
        if e.get("bidirectional", True):
            adj.setdefault(v, []).append((u, e, sec))
    return adj


def dijkstra_distances(
    airport: Dict[str, Any],
    start_node_id: str,
    icao_code: str,
    reverse: bool = False,
    service_roads_only: bool = False,
) -> Dict[str, int]:
    """Fast heapq single-source shortest path travel seconds across the airfield graph."""
    adj = _build_adj(airport, icao_code, reverse=reverse, service_roads_only=service_roads_only)
    dist: Dict[str, int] = {start_node_id: 0}
    pq: List[Tuple[int, str]] = [(0, start_node_id)]
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist.get(u, 10**9):
            continue
        for nxt, _edge, sec in adj.get(u, []):
            nd = d + sec
            if nd < dist.get(nxt, 10**9):
                dist[nxt] = nd
                heapq.heappush(pq, (nd, nxt))
    return dist


def shortest_taxi_path(
    airport: Dict[str, Any],
    start_node_id: str,
    goal_node_id: str,
    icao_code: str,
    speed_override_mps: Optional[float] = None,
    service_roads_only: bool = False,
) -> Optional[Dict[str, Any]]:
    if start_node_id == goal_node_id:
        return {"nodeIds": [start_node_id], "edgeIds": [], "travelSec": 0, "distanceM": 0}

    adj = _build_adj(
        airport,
        icao_code,
        speed_override_mps=speed_override_mps,
        service_roads_only=service_roads_only,
    )
    dist: Dict[str, int] = {start_node_id: 0}
    prev: Dict[str, Tuple[str, Dict[str, Any]]] = {}
    pq: List[Tuple[int, str]] = [(0, start_node_id)]

    while pq:
        d, u = heapq.heappop(pq)
        if d > dist.get(u, 10**9):
            continue
        if u == goal_node_id:
            break
        for nxt, edge, sec in adj.get(u, []):
            nd = d + sec
            if nd < dist.get(nxt, 10**9):
                dist[nxt] = nd
                prev[nxt] = (u, edge)
                heapq.heappush(pq, (nd, nxt))

    if goal_node_id not in prev:
        return None

    node_ids: List[str] = []
    edge_ids: List[str] = []
    dist_m = 0
    curr = goal_node_id
    while curr and curr != start_node_id:
        node_ids.append(curr)
        p = prev.get(curr)
        if not p:
            break
        edge_ids.append(p[1]["id"])
        dist_m += int(p[1]["lengthM"])
        curr = p[0]
    node_ids.append(start_node_id)
    node_ids.reverse()
    edge_ids.reverse()

    return {
        "nodeIds": node_ids,
        "edgeIds": edge_ids,
        "travelSec": int(dist[goal_node_id]),
        "distanceM": dist_m,
    }
