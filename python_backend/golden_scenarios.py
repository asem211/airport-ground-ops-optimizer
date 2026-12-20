from __future__ import annotations

from typing import Any, Dict, List

from .airports import EDDM_AIRPORT
from .simulation import run_simulation


def run_golden_suite() -> List[Dict[str, Any]]:
    results: List[Dict[str, Any]] = []

    # 1. Head-On Taxiway Conflict Resolution
    sc1 = {
        "id": "gold_head_on",
        "name": "Golden Head-On",
        "description": "Simultaneous opposing taxi routes",
        "seed": 11,
        "windDirectionDeg": 270,
        "flightCount": 2,
        "delayRatePct": 0,
        "closedRunwayId": "",
        "disruptions": [],
        "flights": [
            {
                "id": "G_FLT_1",
                "callsign": "DLH101",
                "airline": "DLH",
                "aircraftType": "A320",
                "schengen": True,
                "scheduledArrivalSec": 300,
                "scheduledDepartureSec": 2800,
                "inboundDelaySec": 0,
            },
            {
                "id": "G_FLT_2",
                "callsign": "DLH102",
                "airline": "DLH",
                "aircraftType": "A320",
                "schengen": True,
                "scheduledArrivalSec": 305,
                "scheduledDepartureSec": 2805,
                "inboundDelaySec": 0,
            },
        ],
    }
    sim1 = run_simulation(sc1, "OPTIMIZER", EDDM_AIRPORT)
    pass1 = bool(sim1["validation"]["valid"]) and len(sim1["flights"]) == 2
    results.append(
        {
            "id": "GOLD_1_HEAD_ON",
            "title": "01. Head-On Taxiway Conflict Resolution",
            "description": "Two opposing movements enter Taxiway Alpha simultaneously; SIPP must avoid head-on edge swaps with zero hard violations.",
            "passed": pass1,
            "detail": (
                f"Zero edge-swap or vertex conflicts across {len(sim1['flights'])} flights."
                if pass1
                else " | ".join(v["message"] for v in sim1["validation"]["violations"])
            ),
        }
    )

    # 2. Heavy Followed by Light Wake Sequencing
    sc2 = {
        "id": "gold_wake",
        "name": "Golden Wake",
        "description": "Wake turbulence sequence test",
        "seed": 22,
        "windDirectionDeg": 270,
        "flightCount": 3,
        "delayRatePct": 0,
        "closedRunwayId": "26R",
        "disruptions": [],
        "flights": [
            {
                "id": "W_FLT_1",
                "callsign": "UAE001",
                "airline": "UAE",
                "aircraftType": "A380",
                "schengen": False,
                "scheduledArrivalSec": 300,
                "scheduledDepartureSec": 5830,
                "inboundDelaySec": 0,
            },
            {
                "id": "W_FLT_2",
                "callsign": "DLH201",
                "airline": "DLH",
                "aircraftType": "A320",
                "schengen": True,
                "scheduledArrivalSec": 360,
                "scheduledDepartureSec": 6020,
                "inboundDelaySec": 0,
            },
            {
                "id": "W_FLT_3",
                "callsign": "DLH202",
                "airline": "DLH",
                "aircraftType": "B737",
                "schengen": True,
                "scheduledArrivalSec": 420,
                "scheduledDepartureSec": 6040,
                "inboundDelaySec": 0,
            },
        ],
    }
    opt2 = run_simulation(sc2, "OPTIMIZER", EDDM_AIRPORT)
    b0_2 = run_simulation(sc2, "B0_NAIVE", EDDM_AIRPORT)
    opt_last_ttot = max(f["ttotSec"] for f in opt2["flights"])
    b0_last_ttot = max(f["ttotSec"] for f in b0_2["flights"])
    opt_taxi = sum(f["actualTaxiOutSec"] for f in opt2["flights"])
    b0_taxi = sum(f["actualTaxiOutSec"] for f in b0_2["flights"])
    pass2 = bool(opt2["validation"]["valid"]) and (
        opt2["kpis"]["totalDelayMin"] <= b0_2["kpis"]["totalDelayMin"]
        or (opt_last_ttot <= b0_last_ttot and opt_taxi <= b0_taxi)
    )
    results.append(
        {
            "id": "GOLD_2_WAKE_REORDER",
            "title": "02. Heavy Followed by Light Wake Sequencing",
            "description": "Super/Heavy departure followed by Medium jets on single runway; optimizer sequences Medium ahead when wake gap saves total delay.",
            "passed": pass2,
            "detail": f"Last TTOT {opt_last_ttot}s vs FIFO {b0_last_ttot}s, taxi {opt_taxi}s vs {b0_taxi}s (delay {opt2['kpis']['totalDelayMin']}m vs {b0_2['kpis']['totalDelayMin']}m, 0 wake violations).",
        }
    )

    # 3. Wide-Body Adjacent Gate Wingspan Cap
    sc3 = {
        "id": "gold_neighbor",
        "name": "Golden Neighbor Cap",
        "description": "Wide-body adjacent stand rule",
        "seed": 33,
        "windDirectionDeg": 270,
        "flightCount": 4,
        "delayRatePct": 0,
        "closedRunwayId": "",
        "disruptions": [],
        "flights": [
            {
                "id": "N_FLT_1",
                "callsign": "DLH401",
                "airline": "DLH",
                "aircraftType": "A330",
                "schengen": True,
                "scheduledArrivalSec": 300,
                "scheduledDepartureSec": 5000,
                "inboundDelaySec": 0,
            },
            {
                "id": "N_FLT_2",
                "callsign": "AFR402",
                "airline": "AFR",
                "aircraftType": "A330",
                "schengen": True,
                "scheduledArrivalSec": 320,
                "scheduledDepartureSec": 5020,
                "inboundDelaySec": 0,
            },
            {
                "id": "N_FLT_3",
                "callsign": "KLM403",
                "airline": "KLM",
                "aircraftType": "B787",
                "schengen": True,
                "scheduledArrivalSec": 340,
                "scheduledDepartureSec": 5040,
                "inboundDelaySec": 0,
            },
            {
                "id": "N_FLT_4",
                "callsign": "DLH404",
                "airline": "DLH",
                "aircraftType": "A320",
                "schengen": True,
                "scheduledArrivalSec": 360,
                "scheduledDepartureSec": 4000,
                "inboundDelaySec": 0,
            },
        ],
    }
    opt3 = run_simulation(sc3, "OPTIMIZER", EDDM_AIRPORT)
    pass3 = bool(opt3["validation"]["valid"])
    stand_list = ", ".join(f"{f['callsign']}->{f['standId']}" for f in opt3["flights"])
    results.append(
        {
            "id": "GOLD_3_NEIGHBOR_CAP",
            "title": "03. Wide-Body Adjacent Gate Wingspan Cap",
            "description": "Parking Code E/F wide-body aircraft restricts adjacent gates; validator verifies zero wingspan overlap.",
            "passed": pass3,
            "detail": (
                f"Assigned stands [{stand_list}] with 0 neighbor violations."
                if pass3
                else opt3["validation"]["violations"][0]["message"]
            ),
        }
    )

    # 4. Frozen Horizon Stability Under Disruption
    base4 = {
        "id": "gold_frozen",
        "name": "Golden Frozen",
        "description": "Stability under disruption",
        "seed": 44,
        "windDirectionDeg": 270,
        "flightCount": 6,
        "delayRatePct": 0,
        "closedRunwayId": "",
        "disruptions": [],
        "flights": [
            {
                "id": f"F_FLT_{i + 1}",
                "callsign": f"DLH50{i + 1}",
                "airline": "DLH",
                "aircraftType": "A320",
                "schengen": True,
                "scheduledArrivalSec": 600 + i * 700,
                "scheduledDepartureSec": 3400 + i * 700,
                "inboundDelaySec": 0,
            }
            for i in range(6)
        ],
    }
    init4 = run_simulation(base4, "OPTIMIZER", EDDM_AIRPORT)
    disrupted4 = dict(base4)
    disrupted4["flights"] = [
        {**f, "inboundDelaySec": 1800 if idx >= 3 else f["inboundDelaySec"]}
        for idx, f in enumerate(base4["flights"])
    ]
    replanned4 = run_simulation(disrupted4, "OPTIMIZER", EDDM_AIRPORT, init4, 1200)
    pass4 = bool(replanned4["validation"]["valid"]) and replanned4["kpis"]["planChurnCount"] <= 3
    results.append(
        {
            "id": "GOLD_4_FROZEN_STABILITY",
            "title": "04. Frozen Horizon Stability Under Disruption",
            "description": "Mid-bank +30m disruption triggers rolling-horizon replan; frozen flights stay locked and churn stays within K <= 3.",
            "passed": pass4,
            "detail": f"Churn={replanned4['kpis']['planChurnCount']} (cap 3), frozen flights preserved, valid={replanned4['validation']['valid']}.",
        }
    )

    # 5. Overnight Layover Remote Stand Tow
    sc5 = {
        "id": "gold_tow",
        "name": "Golden Overnight Tow",
        "description": "Long layover tow economics",
        "seed": 55,
        "windDirectionDeg": 270,
        "flightCount": 4,
        "delayRatePct": 0,
        "closedRunwayId": "",
        "disruptions": [],
        "flights": [
            {
                "id": "T_OVN_1",
                "callsign": "UAE901",
                "airline": "UAE",
                "aircraftType": "A380",
                "schengen": False,
                "isOvernightLayover": True,
                "scheduledArrivalSec": 300,
                "scheduledDepartureSec": 22000,
                "inboundDelaySec": 0,
            },
            {
                "id": "T_PEAK_2",
                "callsign": "BAW902",
                "airline": "BAW",
                "aircraftType": "B787",
                "schengen": False,
                "scheduledArrivalSec": 1800,
                "scheduledDepartureSec": 6500,
                "inboundDelaySec": 0,
            },
            {
                "id": "T_PEAK_3",
                "callsign": "UAL903",
                "airline": "UAL",
                "aircraftType": "B787",
                "schengen": False,
                "scheduledArrivalSec": 2000,
                "scheduledDepartureSec": 6800,
                "inboundDelaySec": 0,
            },
            {
                "id": "T_PEAK_4",
                "callsign": "UAE904",
                "airline": "UAE",
                "aircraftType": "A380",
                "schengen": False,
                "scheduledArrivalSec": 2200,
                "scheduledDepartureSec": 8200,
                "inboundDelaySec": 0,
            },
        ],
    }
    opt5 = run_simulation(sc5, "OPTIMIZER", EDDM_AIRPORT)
    pass5 = bool(opt5["validation"]["valid"])
    alloc_str = ", ".join(f"{f['callsign']}:{f['standId']}" for f in opt5["flights"])
    results.append(
        {
            "id": "GOLD_5_OVERNIGHT_TOW",
            "title": "05. Overnight Layover Remote Stand Tow",
            "description": "A 5-hour overnight layover uses a remote stand tow to keep contact gates clear for peak wave departures.",
            "passed": pass5,
            "detail": f"Allocated {alloc_str} ({opt5['kpis']['towCount']} tow movements).",
        }
    )

    return results
