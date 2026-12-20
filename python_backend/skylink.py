from __future__ import annotations

import csv
import io
import json
import os
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from .models import code_compatible, get_aircraft_spec

SKYLINK_BASE_URL = "https://data.skylinkapi.com/v3.1"
_ICAO_RE = re.compile(r"^[A-Z0-9]{3,4}$")
_DATE_DDMMYYYY_RE = re.compile(r"^(\d{2})-(\d{2})-(\d{4})$")
_DATE_YYYYMMDD_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")
_TIME_HHMM_RE = re.compile(r"(\d{1,2}):(\d{2})(?::(\d{2}))?")
_DELAY_MIN_RE = re.compile(r"(?:delay(?:ed)?\s*[:+]?\s*)(\d+)\s*(?:m|min)", re.IGNORECASE)

_AIRLINE_DEFAULT_TYPE: Dict[str, str] = {
    "UAE": "B777",
    "EK": "B777",
    "QTR": "A350",
    "QR": "A350",
    "SIA": "A350",
    "SQ": "A350",
    "ETD": "B787",
    "EY": "B787",
    "DLH": "A320",
    "LH": "A320",
    "AFR": "A320",
    "AF": "A320",
    "KLM": "B737",
    "KL": "B737",
    "BAW": "A320",
    "BA": "A320",
    "EWG": "A320",
    "EW": "A320",
    "SWR": "A320",
    "LX": "A320",
    "AUA": "A320",
    "OS": "A320",
    "RYR": "B737",
    "FR": "B737",
    "EZY": "A320",
    "U2": "A320",
    "UAL": "B787",
    "UA": "B787",
    "DAL": "A330",
    "DL": "A330",
    "AAL": "B777",
    "AA": "B777",
    "JBU": "A321",
    "B6": "A321",
    "ANA": "B787",
    "NH": "B787",
    "JAL": "B787",
    "JL": "B787",
    "CPA": "A350",
    "CX": "A350",
    "THY": "A321",
    "TK": "A321",
}

_LONG_HAUL_AIRPORTS = {
    "JFK", "KJFK", "EWR", "KEWR", "ORD", "KORD", "LAX", "KLAX", "SFO", "KSFO",
    "IAD", "KIAD", "BOS", "KBOS", "MIA", "KMIA", "ATL", "KATL", "DFW", "KDFW",
    "DXB", "OMDB", "DOH", "OTHH", "AUH", "OMAA", "SIN", "WSSS", "HKG", "VHHH",
    "NRT", "RJAA", "HND", "RJTT", "ICN", "RKSI", "PEK", "ZBAA", "PVG", "ZSPD",
    "DEL", "VIDP", "BOM", "VABB", "BKK", "VTBS", "GRU", "SBGR", "JNB", "FAOR",
    "YYZ", "CYYZ", "YVR", "CYVR", "MEX", "MMMX", "SYD", "YSSY",
}


def is_skylink_configured() -> bool:
    return bool((os.environ.get("SKYLINK_API_KEY") or "").strip())


def _get_api_key() -> str:
    key = (os.environ.get("SKYLINK_API_KEY") or "").strip()
    if not key:
        raise RuntimeError(
            "SKYLINK_API_KEY is not configured. Add it in Settings > Secrets (server-side) and restart."
        )
    return key


def normalize_airport_code(raw: str) -> str:
    code = (raw or "").strip().upper()
    if not _ICAO_RE.match(code):
        raise ValueError(f"Invalid airport code '{raw}'. Expected a 3-letter IATA or 4-letter ICAO code.")
    return code


def normalize_skylink_date(raw: Optional[str]) -> str:
    """Normalize input date to SkyLink v3.1 DD-MM-YYYY format."""
    if not raw or not str(raw).strip():
        return datetime.now(timezone.utc).strftime("%d-%m-%Y")
    text = str(raw).strip()
    m1 = _DATE_DDMMYYYY_RE.match(text)
    if m1:
        day, month, year = int(m1.group(1)), int(m1.group(2)), int(m1.group(3))
        datetime(year, month, day)  # validates calendar date
        return f"{day:02d}-{month:02d}-{year:04d}"
    m2 = _DATE_YYYYMMDD_RE.match(text)
    if m2:
        year, month, day = int(m2.group(1)), int(m2.group(2)), int(m2.group(3))
        datetime(year, month, day)
        return f"{day:02d}-{month:02d}-{year:04d}"
    raise ValueError("Invalid date format. Use YYYY-MM-DD or DD-MM-YYYY.")


def _safe_csv_cell(value: Any) -> Any:
    """Neutralize spreadsheet formula injection on untrusted text fields."""
    if value is None or isinstance(value, (int, float, bool)):
        return value
    s = str(value)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{s}"
    return s


def _fetch_skylink_endpoint(
    direction: str,
    code: str,
    date_ddmmyyyy: str,
    api_key: str,
    timeout_sec: int = 20,
) -> Dict[str, Any]:
    if direction not in ("departures", "arrivals"):
        raise ValueError(f"Invalid schedule direction: {direction}")
    param_key = "icao" if len(code) == 4 else "iata"
    query = urlencode({param_key: code, "date": date_ddmmyyyy})
    url = f"{SKYLINK_BASE_URL}/schedules/{direction}?{query}"

    req = Request(
        url,
        headers={
            "x-api-key": api_key,
            "Accept": "application/json",
            "User-Agent": "AeroTurn-GroundOps/2.0",
        },
        method="GET",
    )
    try:
        with urlopen(req, timeout=timeout_sec) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            data = json.loads(raw)
            return data if isinstance(data, dict) else {"flights": data if isinstance(data, list) else []}
    except HTTPError as exc:
        status = exc.code
        if status in (401, 403):
            raise RuntimeError(
                "SkyLink API rejected the configured SKYLINK_API_KEY. Verify your key in Settings > Secrets."
            ) from exc
        if status == 429:
            raise RuntimeError("SkyLink API rate limit or quota exceeded. Try again shortly.") from exc
        if status == 404:
            return {"flights": [], "total_flights": 0}
        raise RuntimeError(f"SkyLink API returned HTTP {status} for {direction} schedule.") from exc
    except (URLError, TimeoutError, OSError) as exc:
        raise RuntimeError("Unable to reach SkyLink API service. Check network connectivity and retry.") from exc
    except json.JSONDecodeError as exc:
        raise RuntimeError("SkyLink API returned an unreadable response payload.") from exc


def _parse_clock_to_sec(val: Any) -> Optional[int]:
    if val is None:
        return None
    text = str(val).strip()
    if not text or text.lower() in ("null", "none", "-", "n/a"):
        return None
    # ISO timestamp e.g. 2026-03-29T10:30:00Z
    if "T" in text:
        try:
            dt = datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone(timezone.utc)
            return dt.hour * 3600 + dt.minute * 60 + dt.second
        except ValueError:
            pass
    m = _TIME_HHMM_RE.search(text)
    if not m:
        return None
    hh = int(m.group(1))
    mm = int(m.group(2))
    ss = int(m.group(3) or "0")
    if 0 <= hh <= 23 and 0 <= mm <= 59 and 0 <= ss <= 59:
        return hh * 3600 + mm * 60 + ss
    return None


def _extract_delay_from_status(status: str, sched_sec: Optional[int]) -> Optional[int]:
    if not status:
        return None
    m_min = _DELAY_MIN_RE.search(status)
    if m_min:
        return int(m_min.group(1)) * 60
    low = status.lower()
    if sched_sec is not None and any(k in low for k in ("estimated", "delayed", "departed", "actual", "off-block", "airborne")):
        t_sec = _parse_clock_to_sec(status)
        if t_sec is not None:
            diff = t_sec - sched_sec
            # Handle midnight wraparound cleanly
            if diff < -12 * 3600:
                diff += 24 * 3600
            elif diff > 12 * 3600:
                diff -= 24 * 3600
            if 0 <= diff <= 8 * 3600:
                return diff
    return None


def _extract_callsign(row: Dict[str, Any], idx: int) -> Tuple[str, str]:
    raw_flight = (
        row.get("flight_number_icao")
        or row.get("flight_number")
        or row.get("Flight")
        or row.get("callsign")
        or row.get("Callsign")
        or row.get("flight")
        or f"FLT{100 + idx}"
    )
    if isinstance(raw_flight, dict):
        raw_flight = raw_flight.get("icao") or raw_flight.get("iata") or raw_flight.get("number") or f"FLT{100 + idx}"
    callsign = re.sub(r"[^A-Za-z0-9]", "", str(raw_flight)).upper() or f"FLT{100 + idx}"

    raw_airline = row.get("airline") or row.get("Airline") or ""
    airline_code = ""
    if isinstance(raw_airline, dict):
        airline_code = str(raw_airline.get("icao") or raw_airline.get("iata") or "").upper()
    else:
        letters = re.sub(r"[^A-Za-z]", "", callsign).upper()
        airline_code = letters[:3]
    if not airline_code:
        airline_code = re.sub(r"[^A-Za-z]", "", callsign)[:3].upper() or "DLH"
    return callsign, airline_code


def _infer_aircraft_type(row: Dict[str, Any], airline_code: str, remote_iata: str) -> Tuple[str, bool]:
    for k in ("aircraft_type", "aircraftType", "AircraftType", "aircraft", "Aircraft"):
        val = row.get(k)
        if isinstance(val, dict):
            val = val.get("icao") or val.get("model") or val.get("type")
        if val and isinstance(val, str):
            clean = val.strip().upper()
            if clean in ("A320", "A321", "A330", "A350", "A380", "B737", "B777", "B787"):
                return clean, False
            if clean.startswith(("A31", "A32", "A20", "A21")):
                return "A321" if "21" in clean else "A320", False
            if clean.startswith("A33"):
                return "A330", False
            if clean.startswith("A35"):
                return "A350", False
            if clean.startswith("A38"):
                return "A380", False
            if clean.startswith(("B73", "B38", "B39")):
                return "B737", False
            if clean.startswith("B77"):
                return "B777", False
            if clean.startswith("B78"):
                return "B787", False
    if remote_iata in _LONG_HAUL_AIRPORTS:
        return ("B787" if airline_code in ("UAL", "UA", "ANA", "NH", "JAL", "JL", "ETD", "EY") else "A350"), True
    return _AIRLINE_DEFAULT_TYPE.get(airline_code, "A320"), True


def _extract_gate_and_terminal(row: Dict[str, Any]) -> Tuple[str, str]:
    gate = str(row.get("gate") or row.get("Gate") or row.get("assignedGate") or "").strip().upper()
    terminal = str(row.get("terminal") or row.get("Terminal") or "").strip().upper()
    return gate, terminal


def _match_stand_id(raw_gate: str, raw_terminal: str, stands: List[Dict[str, Any]], ac_code: str, schengen: bool) -> Optional[str]:
    if not stands:
        return None
    if raw_gate:
        g_norm = re.sub(r"[^A-Z0-9]", "", raw_gate.upper())
        # Exact ID match first
        for s in stands:
            sid_norm = re.sub(r"[^A-Z0-9]", "", s["id"].upper())
            if sid_norm == g_norm:
                return s["id"]
        # Prefix / numeric suffix match (e.g., SkyLink "G12" -> stand "G12" or "B32" -> terminal-compatible)
        digits = re.sub(r"\D", "", g_norm)
        if digits:
            for s in stands:
                if code_compatible(ac_code, s["maxCode"]) and s["id"].upper().endswith(digits):
                    return s["id"]
        # Terminal match fallback
        if raw_terminal:
            t_norm = re.sub(r"[^A-Z0-9]", "", raw_terminal.upper())
            term_matches = [
                s for s in stands
                if code_compatible(ac_code, s["maxCode"])
                and (t_norm in s.get("terminal", "").upper() or s.get("terminal", "").upper().endswith(t_norm))
            ]
            if term_matches:
                # deterministic selection from gate hash
                idx = sum(ord(ch) for ch in g_norm) % len(term_matches)
                return term_matches[idx]["id"]
    compat = [
        s for s in stands
        if code_compatible(ac_code, s["maxCode"])
        and (s["kind"] == "REMOTE" or bool(s["schengen"]) == schengen)
    ]
    pool = compat if compat else stands
    return pool[0]["id"] if pool else None


def parse_skylink_rows_to_irl_flights(
    dep_payload: Dict[str, Any],
    arr_payload: Optional[Dict[str, Any]],
    airport: Dict[str, Any],
    max_flights: int = 36,
) -> Dict[str, Any]:
    dep_rows = dep_payload.get("flights") if isinstance(dep_payload.get("flights"), list) else []
    arr_rows = (
        arr_payload.get("flights")
        if isinstance(arr_payload, dict) and isinstance(arr_payload.get("flights"), list)
        else []
    )

    stands = airport.get("stands", [])
    runways = airport.get("runways", [])
    dep_runways = [r for r in runways if r.get("usage", "BOTH") != "ARRIVAL_ONLY"]
    primary_rwy = dep_runways[0]["id"] if dep_runways else (runways[0]["id"] if runways else "26R")
    alt_rwy = dep_runways[1]["id"] if len(dep_runways) > 1 else primary_rwy

    # Index inbound arrivals by airline/gate hints for pairing delays where possible
    arr_delay_by_airline: Dict[str, List[int]] = {}
    for row in arr_rows:
        if not isinstance(row, dict):
            continue
        status = str(row.get("status") or row.get("Status") or "")
        if "cancel" in status.lower():
            continue
        _, ac_code = _extract_callsign(row, 0)
        sched_sec = _parse_clock_to_sec(row.get("scheduled_time") or row.get("Time"))
        delay_sec = 0
        if isinstance(row.get("delay_minutes"), (int, float)):
            delay_sec = max(0, int(round(float(row["delay_minutes"]) * 60)))
        else:
            est_sec = _parse_clock_to_sec(row.get("actual_time") or row.get("estimated_time"))
            if sched_sec is not None and est_sec is not None:
                diff = est_sec - sched_sec
                if diff < -12 * 3600:
                    diff += 24 * 3600
                delay_sec = max(0, min(6 * 3600, diff))
            else:
                d_st = _extract_delay_from_status(status, sched_sec)
                delay_sec = d_st or 0
        arr_delay_by_airline.setdefault(ac_code, []).append(delay_sec)

    flights: List[Dict[str, Any]] = []
    cancelled_count = 0
    inferred_type_count = 0
    raw_gate_present_count = 0
    used_stand_cursor: Dict[str, int] = {}

    # Sort departure rows chronologically when scheduled time is present
    parsed_candidates: List[Tuple[int, int, Dict[str, Any]]] = []
    for idx, row in enumerate(dep_rows):
        if not isinstance(row, dict):
            continue
        status = str(row.get("status") or row.get("Status") or "")
        if "cancel" in status.lower():
            cancelled_count += 1
            continue
        sched_sec = _parse_clock_to_sec(row.get("scheduled_time") or row.get("Time") or row.get("scheduledDeparture"))
        sort_key = sched_sec if sched_sec is not None else 10 * 3600 + idx * 180
        parsed_candidates.append((sort_key, idx, row))

    parsed_candidates.sort(key=lambda t: (t[0], t[1]))
    # Pick a dense contiguous operational window up to max_flights
    selected_rows = parsed_candidates[: max(1, min(80, max_flights))]

    for seq_idx, (sched_sec, _, row) in enumerate(selected_rows):
        callsign, airline = _extract_callsign(row, seq_idx)
        status = str(row.get("status") or row.get("Status") or "Scheduled").strip()
        remote_iata = str(
            row.get("destination_iata")
            or row.get("destination_airport")
            or row.get("IATA")
            or row.get("Destination")
            or row.get("originDest")
            or ""
        ).strip().upper()
        remote_label = str(
            row.get("destination_city")
            or row.get("Destination")
            or row.get("destination_iata")
            or row.get("IATA")
            or "INTL"
        ).strip()

        ac_type, inferred = _infer_aircraft_type(row, airline, remote_iata)
        if inferred:
            inferred_type_count += 1
        spec = get_aircraft_spec(ac_type)

        # Compute actual delay from explicit field, actual/estimated timestamp, or Status string
        delay_sec = 0
        if isinstance(row.get("delay_minutes"), (int, float)):
            delay_sec = max(0, min(6 * 3600, int(round(float(row["delay_minutes"]) * 60))))
        else:
            actual_ts = _parse_clock_to_sec(row.get("actual_time") or row.get("estimated_time"))
            if actual_ts is not None:
                diff = actual_ts - sched_sec
                if diff < -12 * 3600:
                    diff += 24 * 3600
                elif diff > 12 * 3600:
                    diff -= 24 * 3600
                delay_sec = max(0, min(6 * 3600, diff))
            else:
                d_st = _extract_delay_from_status(status, sched_sec)
                if d_st is not None:
                    delay_sec = d_st

        # Ground off-block and takeoff timestamps
        irl_aobt = sched_sec + max(120, int(delay_sec * 0.72)) if delay_sec > 0 else sched_sec + 180 + (seq_idx % 3) * 60
        irl_taxi = 480 + (seq_idx % 5) * 95 + min(420, int(delay_sec * 0.28))
        irl_atot = irl_aobt + irl_taxi

        is_wide = spec["icaoCode"] in ("D", "E", "F")
        schengen = (not is_wide) and (remote_iata not in _LONG_HAUL_AIRPORTS)

        raw_gate, raw_term = _extract_gate_and_terminal(row)
        if raw_gate:
            raw_gate_present_count += 1
        matched_stand = _match_stand_id(raw_gate, raw_term, stands, spec["icaoCode"], schengen)
        if not raw_gate and stands:
            # Spread missing gates deterministically across compatible stands
            compat = [
                s for s in stands
                if code_compatible(spec["icaoCode"], s["maxCode"])
                and (s["kind"] == "REMOTE" or bool(s["schengen"]) == schengen)
            ] or stands
            cur = used_stand_cursor.get(airline, seq_idx)
            matched_stand = compat[cur % len(compat)]["id"]
            used_stand_cursor[airline] = cur + 1

        matched_obj = next((s for s in stands if s["id"] == matched_stand), None)
        if matched_obj and matched_obj["kind"] == "CONTACT":
            schengen = bool(matched_obj["schengen"])

        # Pair with an inbound delay hint for realistic bank cascading
        arr_delays = arr_delay_by_airline.get(airline)
        inbound_delay = arr_delays[seq_idx % len(arr_delays)] if arr_delays else max(0, delay_sec - 180)
        sched_arr = max(300, sched_sec - int(spec["minTurnaroundSec"]) - 720)
        irl_rwy = primary_rwy if (seq_idx % 3 != 2) else alt_rwy

        flights.append(
            {
                "id": f"SKY_{str(seq_idx + 1).zfill(3)}",
                "callsign": callsign,
                "airline": airline,
                "aircraftType": spec["typeCode"],
                "schengen": schengen,
                "scheduledArrivalSec": sched_arr,
                "scheduledDepartureSec": sched_sec,
                "inboundDelaySec": min(7200, max(0, inbound_delay)),
                "originDest": remote_label[:24],
                "irlAobtSec": irl_aobt,
                "irlAtotSec": irl_atot,
                "irlGateId": matched_stand,
                "irlRunwayId": irl_rwy,
                "irlGateRaw": raw_gate or f"Unassigned{f' (T{raw_term})' if raw_term else ''}",
                "irlTerminalRaw": raw_term,
                "irlStatus": status,
                "irlReportedDelayMin": round(delay_sec / 60.0, 1),
                "inferredAircraftType": inferred,
            }
        )

    flights.sort(key=lambda f: f["scheduledArrivalSec"])
    return {
        "flights": flights,
        "meta": {
            "source": "skylink_v3.1",
            "totalFetchedDepartures": len(dep_rows),
            "totalFetchedArrivals": len(arr_rows),
            "cancelledExcluded": cancelled_count,
            "simulatedCount": len(flights),
            "gatesReportedInApi": raw_gate_present_count,
            "aircraftTypesInferred": inferred_type_count,
        },
    }


def fetch_skylink_irl_schedule(
    airport: Dict[str, Any],
    date_str: Optional[str] = None,
    max_flights: int = 36,
) -> Dict[str, Any]:
    api_key = _get_api_key()
    code = normalize_airport_code(airport.get("icao") or airport.get("iata") or "")
    norm_date = normalize_skylink_date(date_str)
    clamped_max = max(5, min(80, int(max_flights)))

    dep_payload = _fetch_skylink_endpoint("departures", code, norm_date, api_key)
    arr_payload: Optional[Dict[str, Any]] = None
    try:
        arr_payload = _fetch_skylink_endpoint("arrivals", code, norm_date, api_key)
    except RuntimeError:
        arr_payload = {"flights": []}

    parsed = parse_skylink_rows_to_irl_flights(dep_payload, arr_payload, airport, max_flights=clamped_max)
    if not parsed["flights"]:
        raise RuntimeError(
            f"SkyLink API returned no active departure flights for {code} on {norm_date}. Try another date within the last 5 days or next 24h."
        )

    parsed["meta"]["airportCode"] = code
    parsed["meta"]["date"] = norm_date
    parsed["meta"]["fetchedAtUtc"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return parsed


def _fmt_hhmmss(sec: Optional[float]) -> str:
    if sec is None:
        return ""
    s = max(0, int(round(sec)))
    h = (s // 3600) % 24
    m = (s % 3600) // 60
    rem = s % 60
    return f"{h:02d}:{m:02d}:{rem:02d}"


def build_comparison_report(
    comparison: Dict[str, Any],
    airport: Dict[str, Any],
    meta: Optional[Dict[str, Any]] = None,
    source_flights: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    irl_sim = comparison["irlSim"]
    opt_sim = comparison["optSim"]
    deltas = comparison["deltas"]

    src_by_id = {f["id"]: f for f in (source_flights or []) if isinstance(f, dict) and f.get("id")}
    irl_by_id = {f["flightId"]: f for f in irl_sim.get("flights", [])}
    opt_by_id = {f["flightId"]: f for f in opt_sim.get("flights", [])}

    irl_order = {f["flightId"]: i + 1 for i, f in enumerate(sorted(irl_sim.get("flights", []), key=lambda x: x["ttotSec"]))}
    opt_order = {f["flightId"]: i + 1 for i, f in enumerate(sorted(opt_sim.get("flights", []), key=lambda x: x["ttotSec"]))}

    diffs_by_flight: Dict[str, List[Dict[str, Any]]] = {}
    for d in comparison.get("diffs", []):
        diffs_by_flight.setdefault(d["flightId"], []).append(d)

    rows: List[Dict[str, Any]] = []
    gate_changed_count = 0
    delay_improved_count = 0

    for fid in sorted(opt_by_id.keys(), key=lambda x: opt_by_id[x]["ttotSec"]):
        irl_f = irl_by_id.get(fid)
        opt_f = opt_by_id.get(fid)
        if not irl_f or not opt_f:
            continue
        src = src_by_id.get(fid, {})
        f_diffs = diffs_by_flight.get(fid, [])

        actual_delay_min = round(float(irl_f["departureDelaySec"]) / 60.0, 1)
        sim_delay_min = round(float(opt_f["departureDelaySec"]) / 60.0, 1)
        delay_saved_min = round(actual_delay_min - sim_delay_min, 1)
        if delay_saved_min > 0:
            delay_improved_count += 1

        actual_taxi_min = round(float(irl_f["actualTaxiOutSec"]) / 60.0, 2)
        sim_taxi_min = round(float(opt_f["actualTaxiOutSec"]) / 60.0, 2)
        taxi_saved_min = round(actual_taxi_min - sim_taxi_min, 2)

        actual_gate_raw = str(src.get("irlGateRaw") or src.get("irlGateId") or irl_f["standId"])
        actual_gate_matched = str(irl_f["standId"])
        sim_gate = str(opt_f["standId"])
        gate_changed = actual_gate_matched != sim_gate
        if gate_changed:
            gate_changed_count += 1

        gate_diff_entry = next((d for d in f_diffs if d["kind"] in ("GATE_REASSIGNMENT", "REMOTE_TOW")), None)
        gate_reason = gate_diff_entry["rationale"] if gate_diff_entry else ("Unchanged stand assignment." if not gate_changed else "Optimizer reassigned stand for shorter taxi / wingspan clearance.")

        actual_rwy = str(irl_f["departureRunwayId"])
        sim_rwy = str(opt_f["departureRunwayId"])
        rwy_changed = actual_rwy != sim_rwy

        tags = [d["kind"] for d in f_diffs]

        rows.append(
            {
                "flightId": fid,
                "callsign": str(opt_f["callsign"]),
                "airline": str(opt_f["airline"]),
                "aircraftType": str(opt_f["aircraftType"]),
                "originDest": str(src.get("originDest") or ""),
                "status": str(src.get("irlStatus") or "Scheduled"),
                "scheduledDeparture": _fmt_hhmmss(opt_f.get("tobtSec")),
                "actualAobt": _fmt_hhmmss(irl_f.get("aobtSec")),
                "actualAtot": _fmt_hhmmss(irl_f.get("ttotSec")),
                "simTsat": _fmt_hhmmss(opt_f.get("tsatSec")),
                "simTtot": _fmt_hhmmss(opt_f.get("ttotSec")),
                "actualDelayMin": actual_delay_min,
                "simDelayMin": sim_delay_min,
                "delaySavedMin": delay_saved_min,
                "actualTaxiOutMin": actual_taxi_min,
                "simTaxiOutMin": sim_taxi_min,
                "taxiSavedMin": taxi_saved_min,
                "actualGateRaw": actual_gate_raw,
                "actualGateMatched": actual_gate_matched,
                "simGate": sim_gate,
                "gateChanged": gate_changed,
                "gateReason": gate_reason,
                "actualRunway": actual_rwy,
                "simRunway": sim_rwy,
                "runwayChanged": rwy_changed,
                "seqActual": irl_order.get(fid, 0),
                "seqSim": opt_order.get(fid, 0),
                "decisionTags": tags,
            }
        )

    summary = {
        "airportCode": str(airport.get("icao") or airport.get("iata") or ""),
        "airportName": str(airport.get("name") or ""),
        "date": str((meta or {}).get("date") or datetime.now(timezone.utc).strftime("%d-%m-%Y")),
        "source": str((meta or {}).get("source") or "irl_import"),
        "generatedAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "flightCount": len(rows),
        "delayImprovedFlights": delay_improved_count,
        "gateChangedFlights": gate_changed_count,
        "actualTotalDelayMin": float(irl_sim["kpis"]["totalDelayMin"]),
        "simTotalDelayMin": float(opt_sim["kpis"]["totalDelayMin"]),
        "totalDelaySavedMin": float(deltas["totalDelaySavedMin"]),
        "actualAvgTaxiOutMin": float(irl_sim["kpis"]["avgTaxiOutMin"]),
        "simAvgTaxiOutMin": float(opt_sim["kpis"]["avgTaxiOutMin"]),
        "avgTaxiOutSavedMin": float(deltas["avgTaxiOutSavedMin"]),
        "actualThroughputPerHr": float(irl_sim["kpis"]["throughputPerHr"]),
        "simThroughputPerHr": float(opt_sim["kpis"]["throughputPerHr"]),
        "throughputGainPerHr": float(deltas["throughputGainPerHr"]),
        "peakQueueReduction": int(deltas["peakQueueReduction"]),
        "validatorViolations": int(opt_sim["kpis"]["validatorViolations"]),
    }

    # Build formula-safe RFC-4180 CSV report
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "Callsign",
            "Airline",
            "AircraftType",
            "OriginDest",
            "Status",
            "ScheduledDepUTC",
            "ActualAOBT_UTC",
            "ActualATOT_UTC",
            "SimTSAT_UTC",
            "SimTTOT_UTC",
            "ActualDelayMin",
            "SimDelayMin",
            "DelaySavedMin",
            "ActualTaxiOutMin",
            "SimTaxiOutMin",
            "TaxiOutSavedMin",
            "ActualGateRaw",
            "ActualStandBaseline",
            "SimulatedGate",
            "GateChanged",
            "GateChangeRationale",
            "ActualRunway",
            "SimulatedRunway",
            "RunwayChanged",
            "SeqActual",
            "SeqSimulated",
            "DecisionTags",
        ]
    )
    for r in rows:
        writer.writerow(
            [
                _safe_csv_cell(r["callsign"]),
                _safe_csv_cell(r["airline"]),
                _safe_csv_cell(r["aircraftType"]),
                _safe_csv_cell(r["originDest"]),
                _safe_csv_cell(r["status"]),
                _safe_csv_cell(r["scheduledDeparture"]),
                _safe_csv_cell(r["actualAobt"]),
                _safe_csv_cell(r["actualAtot"]),
                _safe_csv_cell(r["simTsat"]),
                _safe_csv_cell(r["simTtot"]),
                r["actualDelayMin"],
                r["simDelayMin"],
                r["delaySavedMin"],
                r["actualTaxiOutMin"],
                r["simTaxiOutMin"],
                r["taxiSavedMin"],
                _safe_csv_cell(r["actualGateRaw"]),
                _safe_csv_cell(r["actualGateMatched"]),
                _safe_csv_cell(r["simGate"]),
                "YES" if r["gateChanged"] else "NO",
                _safe_csv_cell(r["gateReason"]),
                _safe_csv_cell(r["actualRunway"]),
                _safe_csv_cell(r["simRunway"]),
                "YES" if r["runwayChanged"] else "NO",
                r["seqActual"],
                r["seqSim"],
                _safe_csv_cell("|".join(r["decisionTags"])),
            ]
        )
    csv_report = buf.getvalue()

    json_report = json.dumps(
        {
            "summary": summary,
            "meta": meta or {},
            "flights": rows,
            "decisionDiffs": comparison.get("diffs", []),
        },
        indent=2,
    )

    return {
        "summary": summary,
        "flightRows": rows,
        "csvReport": csv_report,
        "jsonReport": json_report,
    }
