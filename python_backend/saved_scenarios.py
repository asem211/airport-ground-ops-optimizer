from __future__ import annotations

from typing import Any, Dict, List

from .models import create_rng, get_aircraft_spec


def _build_real_world_flights(
    seed: int,
    count: int,
    start_time_sec: int,
    horizon_sec: int,
    airlines_dom: List[str],
    airlines_long: List[str],
    late_cascade_count: int = 0,
    late_trigger_sec: int = 0,
) -> List[Dict[str, Any]]:
    rng = create_rng(seed)
    narrow = ["A220", "A320", "B737", "A321"]
    wide = ["B767", "A330", "B787", "A350", "B777", "A380"]
    flights: List[Dict[str, Any]] = []

    for i in range(count):
        is_long = rng() < 0.36
        schengen = (not is_long) and (rng() < 0.72)
        pool = airlines_dom if schengen else airlines_long
        airline = pool[int(rng() * len(pool))]
        if is_long:
            ac_type = wide[5 if rng() < 0.14 else int(rng() * 5)]
        else:
            ac_type = narrow[int(rng() * len(narrow))]
        if ac_type == "A380" and airline not in ("DLH", "AFR", "UAE", "BAW", "SIA"):
            ac_type = "B777"
        spec = get_aircraft_spec(ac_type)

        wave = i % 3
        wave_offset = (wave / 3.0) * (horizon_sec * 0.58)
        arr_sec = int(round(start_time_sec + 120 + wave_offset + (rng() - 0.35) * (horizon_sec * 0.22)))
        slack = int(round(450 + rng() * 900))
        dep_sec = arr_sec + int(spec["minTurnaroundSec"]) + slack

        inbound_delay_sec = 0
        if rng() < 0.22:
            inbound_delay_sec = int(round(180 + rng() * 720))

        flights.append(
            {
                "id": f"SCN_{seed}_{str(i + 1).zfill(3)}",
                "callsign": f"{airline}{102 + i * 7}",
                "airline": airline,
                "aircraftType": ac_type,
                "schengen": schengen,
                "scheduledArrivalSec": arr_sec,
                "scheduledDepartureSec": dep_sec,
                "inboundDelaySec": inbound_delay_sec,
            }
        )

    flights.sort(key=lambda f: f["scheduledArrivalSec"])

    if late_cascade_count > 0:
        applied = 0
        for f in flights:
            if f["scheduledArrivalSec"] >= late_trigger_sec and applied < late_cascade_count:
                f["inboundDelaySec"] = 1500 + applied * 420
                applied += 1

    return flights


def _summarize_wake_mix(flights: List[Dict[str, Any]]) -> Dict[str, int]:
    counts = {"M": 0, "H": 0, "J": 0}
    for f in flights:
        counts[get_aircraft_spec(f["aircraftType"])["wakeCategory"]] += 1
    return counts


def _build_preloaded_library() -> List[Dict[str, Any]]:
    eddf_flights = _build_real_world_flights(
        6101,
        45,
        6 * 3600,
        9000,
        ["DLH", "AUA", "SWR", "EWG", "KLM"],
        ["DLH", "UAL", "ACA", "SIA", "UAE", "ANA"],
    )
    eddf_disruptions = [
        {
            "id": "EDDF_LVP_DEICE",
            "kind": "RATE_REDUCTION",
            "triggerSec": 6 * 3600 + 45 * 60,
            "durationSec": 1200,
            "rateMultiplier": 0.7,
            "description": "06:45 UTC: 20-min de-icing & LVP departure rate reduction (-30% capacity).",
        }
    ]
    eddf_scenario = {
        "id": "preloaded_eddf_morning",
        "name": "EDDF — Morning Long-Haul Bank & Runway 18 Queue",
        "description": "45-flight Frankfurt morning bank (06:00–08:30) with Runway 25R arrivals, RWY 18 West departures, and a 20-min de-icing capacity drop.",
        "airportId": "eddf",
        "seed": 6101,
        "windDirectionDeg": 250,
        "flightCount": 45,
        "delayRatePct": 22,
        "closedRunwayId": "",
        "timeWindowLabel": "06:00–08:30 UTC",
        "disruptionTag": "06:45 De-Ice -30% Rate",
        "flights": eddf_flights,
        "disruptions": eddf_disruptions,
    }

    kjfk_flights = _build_real_world_flights(
        7202,
        55,
        17 * 3600,
        9000,
        ["JBU", "DAL", "AAL", "UAL"],
        ["BAW", "AFR", "DLH", "VIR", "KLM", "UAE", "KAL"],
        3,
        17 * 3600 + 1800,
    )
    kjfk_disruptions = [
        {
            "id": "KJFK_INBOUND_CASCADE",
            "kind": "DELAY_WAVE",
            "triggerSec": 17 * 3600 + 30 * 60,
            "durationSec": 2400,
            "delayAddedSec": 1500,
            "affectedRatio": 0.12,
            "description": "17:30 UTC: 3 transatlantic arrivals incur +25 to +40m inbound cascade at Terminals 1 & 4.",
        }
    ]
    kjfk_scenario = {
        "id": "preloaded_kjfk_evening",
        "name": "KJFK — Transatlantic Evening Push",
        "description": "55-flight JFK evening peak (17:00–19:30) across Terminals 1, 4, 5, 7, 8 with late-inbound widebody gate pressure.",
        "airportId": "kjfk",
        "seed": 7202,
        "windDirectionDeg": 310,
        "flightCount": 55,
        "delayRatePct": 26,
        "closedRunwayId": "",
        "timeWindowLabel": "17:00–19:30 UTC",
        "disruptionTag": "17:30 Late Inbound Cascade",
        "flights": kjfk_flights,
        "disruptions": kjfk_disruptions,
    }

    lfpg_flights = _build_real_world_flights(
        8303,
        50,
        11 * 3600,
        9000,
        ["AFR", "EZY", "KLM", "DLH", "ITA"],
        ["AFR", "DAL", "UAE", "SIA", "JAL", "ACA"],
    )
    lfpg_disruptions = [
        {
            "id": "LFPG_27L_CLOSURE",
            "kind": "RUNWAY_CLOSURE",
            "triggerSec": 11 * 3600 + 40 * 60,
            "durationSec": 900,
            "targetRunwayId": "27L",
            "description": "11:40 UTC: Runway 27L closed 15 min for FOD inspection; departures rebalance to South doublet 26R.",
        }
    ]
    lfpg_scenario = {
        "id": "preloaded_lfpg_midday",
        "name": "LFPG — Mid-Day Hub Wave & Dual-Doublet Rebalancing",
        "description": "50-flight Paris CDG connecting wave (11:00–13:30) with Runway 27L closure triggering North/South doublet rerouting.",
        "airportId": "lfpg",
        "seed": 8303,
        "windDirectionDeg": 265,
        "flightCount": 50,
        "delayRatePct": 20,
        "closedRunwayId": "27L",
        "timeWindowLabel": "11:00–13:30 UTC",
        "disruptionTag": "11:40 RWY 27L Closure",
        "flights": lfpg_flights,
        "disruptions": lfpg_disruptions,
    }

    storm_flights = _build_real_world_flights(
        9404,
        60,
        14 * 3600,
        10800,
        ["DLH", "AFR", "JBU", "DAL", "AAL"],
        ["BAW", "UAE", "UAL", "SIA", "AAL", "DLH"],
        5,
        14 * 3600 + 2100,
    )
    storm_disruptions = [
        {
            "id": "STORM_GROUND_STOP",
            "kind": "RATE_REDUCTION",
            "triggerSec": 14 * 3600 + 25 * 60,
            "durationSec": 2100,
            "rateMultiplier": 0.45,
            "description": "14:25 UTC: Convective cell 35-min ground stop followed by compressed peak release wave.",
        },
        {
            "id": "STORM_INBOUND_HOLD",
            "kind": "DELAY_WAVE",
            "triggerSec": 14 * 3600 + 20 * 60,
            "durationSec": 3000,
            "delayAddedSec": 1440,
            "affectedRatio": 0.35,
            "description": "14:20 UTC: Terminal area thunderstorm holding delays (+24m on 35% of wave).",
        },
    ]
    storm_scenario = {
        "id": "preloaded_convective_storm",
        "name": "Severe Convective Storm & Recovery",
        "description": "60-flight severe storm stress test (14:00–17:00) featuring a 35-min ground stop and post-storm recovery surge. Adapts to active airport.",
        "airportId": "any",
        "seed": 9404,
        "windDirectionDeg": 270,
        "flightCount": 60,
        "delayRatePct": 38,
        "closedRunwayId": "",
        "timeWindowLabel": "14:00–17:00 UTC",
        "disruptionTag": "35m Ground Stop + Recovery",
        "flights": storm_flights,
        "disruptions": storm_disruptions,
    }

    return [
        {
            "id": eddf_scenario["id"],
            "name": eddf_scenario["name"],
            "airportId": "eddf",
            "airportIcao": "EDDF",
            "timeWindowLabel": "06:00–08:30 UTC",
            "flightCount": 45,
            "durationLabel": "2h 30m",
            "disruptionTag": "De-Icing -30% Rate",
            "wakeMix": _summarize_wake_mix(eddf_flights),
            "description": eddf_scenario["description"],
            "isPreloaded": True,
            "createdAtMs": 1735000000001,
            "scenario": eddf_scenario,
        },
        {
            "id": kjfk_scenario["id"],
            "name": kjfk_scenario["name"],
            "airportId": "kjfk",
            "airportIcao": "KJFK",
            "timeWindowLabel": "17:00–19:30 UTC",
            "flightCount": 55,
            "durationLabel": "2h 30m",
            "disruptionTag": "Late Inbound Cascade",
            "wakeMix": _summarize_wake_mix(kjfk_flights),
            "description": kjfk_scenario["description"],
            "isPreloaded": True,
            "createdAtMs": 1735000000002,
            "scenario": kjfk_scenario,
        },
        {
            "id": lfpg_scenario["id"],
            "name": lfpg_scenario["name"],
            "airportId": "lfpg",
            "airportIcao": "LFPG",
            "timeWindowLabel": "11:00–13:30 UTC",
            "flightCount": 50,
            "durationLabel": "2h 30m",
            "disruptionTag": "RWY 27L Closure (15m)",
            "wakeMix": _summarize_wake_mix(lfpg_flights),
            "description": lfpg_scenario["description"],
            "isPreloaded": True,
            "createdAtMs": 1735000000003,
            "scenario": lfpg_scenario,
        },
        {
            "id": storm_scenario["id"],
            "name": storm_scenario["name"],
            "airportId": "any",
            "airportIcao": "ALL",
            "timeWindowLabel": "14:00–17:00 UTC",
            "flightCount": 60,
            "durationLabel": "3h 00m",
            "disruptionTag": "35m Ground Stop",
            "wakeMix": _summarize_wake_mix(storm_flights),
            "description": storm_scenario["description"],
            "isPreloaded": True,
            "createdAtMs": 1735000000004,
            "scenario": storm_scenario,
        },
    ]


PRELOADED_SAVED_SCENARIOS: List[Dict[str, Any]] = _build_preloaded_library()
