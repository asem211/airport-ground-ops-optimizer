from __future__ import annotations

import json
import os
import unittest
from unittest.mock import patch

from python_backend.airports import EDDM_AIRPORT
from python_backend.irl_compare import run_irl_comparison
from python_backend.skylink import (
    _safe_csv_cell,
    build_comparison_report,
    fetch_skylink_irl_schedule,
    normalize_airport_code,
    normalize_skylink_date,
    parse_skylink_rows_to_irl_flights,
)


class SkylinkIntegrationTests(unittest.TestCase):
    def test_validate_airport_code_and_date(self) -> None:
        self.assertEqual(normalize_airport_code("eddm"), "EDDM")
        self.assertEqual(normalize_airport_code("muc"), "MUC")
        with self.assertRaises(ValueError):
            normalize_airport_code("../etc")
        self.assertEqual(normalize_skylink_date("2026-12-20"), "20-12-2026")
        self.assertEqual(normalize_skylink_date("20-12-2026"), "20-12-2026")
        with self.assertRaises(ValueError):
            normalize_skylink_date("not-a-date")

    def test_missing_api_key_raises_sanitized_error(self) -> None:
        with patch.dict(os.environ, {"SKYLINK_API_KEY": ""}, clear=False):
            with self.assertRaises(RuntimeError) as ctx:
                fetch_skylink_irl_schedule(EDDM_AIRPORT)
            self.assertIn("Settings > Secrets", str(ctx.exception))

    def test_parses_title_case_and_snake_case_skylink_payloads(self) -> None:
        dep_title = {
            "flights": [
                {
                    "Time": "10:15",
                    "Date": "20-12-2026",
                    "Flight": "LH123",
                    "Airline": "Lufthansa",
                    "Destination": "London",
                    "IATA": "LHR",
                    "Gate": "G11",
                    "Terminal": "1",
                    "Status": "Estimated 10:40",
                },
                {
                    "Time": "10:20",
                    "Flight": "EK050",
                    "Airline": "Emirates",
                    "Destination": "Dubai",
                    "IATA": "DXB",
                    "Gate": "G24",
                    "Status": "Delayed 30m",
                },
                {
                    "Time": "10:25",
                    "Flight": "AF999",
                    "Status": "Cancelled",
                },
            ]
        }
        arr_snake = {
            "flights": [
                {
                    "flight_number_icao": "DLH122",
                    "scheduled_time": "2026-12-20T09:00:00Z",
                    "delay_minutes": 18,
                    "status": "Landed",
                }
            ]
        }
        parsed = parse_skylink_rows_to_irl_flights(dep_title, arr_snake, EDDM_AIRPORT, max_flights=20)
        self.assertEqual(parsed["meta"]["cancelledExcluded"], 1)
        self.assertEqual(parsed["meta"]["simulatedCount"], 2)
        self.assertEqual(parsed["meta"]["gatesReportedInApi"], 2)
        by_cs = {f["callsign"]: f for f in parsed["flights"]}
        self.assertIn("LH123", by_cs)
        self.assertEqual(by_cs["LH123"]["irlGateId"], "G11")
        self.assertEqual(by_cs["LH123"]["irlReportedDelayMin"], 25.0)
        self.assertEqual(by_cs["EK050"]["irlReportedDelayMin"], 30.0)
        self.assertEqual(by_cs["EK050"]["aircraftType"], "A350")

    def test_report_contains_delay_and_gate_diffs_and_neutralizes_csv_formulas(self) -> None:
        self.assertEqual(_safe_csv_cell("=SUM(A1:A2)"), "'=SUM(A1:A2)")
        self.assertEqual(_safe_csv_cell(-12.5), -12.5)
        self.assertEqual(_safe_csv_cell("G12"), "G12")

        dep_snake = {
            "flights": [
                {
                    "flight_number_icao": "DLH101",
                    "scheduled_time": "2026-12-20T10:00:00Z",
                    "estimated_time": "2026-12-20T10:25:00Z",
                    "gate": "R59",
                    "terminal": "1",
                    "destination_iata": "FRA",
                    "status": "Delayed",
                },
                {
                    "flight_number_icao": "BAW902",
                    "scheduled_time": "2026-12-20T10:06:00Z",
                    "delay_minutes": 15,
                    "gate": "G24",
                    "destination_iata": "LHR",
                    "status": "Boarding",
                },
                {
                    "flight_number_icao": "UAE050",
                    "scheduled_time": "2026-12-20T10:12:00Z",
                    "delay_minutes": 20,
                    "gate": "R62",
                    "destination_iata": "DXB",
                    "status": "Estimated 10:32",
                },
                {
                    "flight_number_icao": "AFR404",
                    "scheduled_time": "2026-12-20T10:18:00Z",
                    "delay_minutes": 10,
                    "gate": "G14",
                    "destination_iata": "CDG",
                    "status": "=cmd|'test'!A0",
                },
            ]
        }
        parsed = parse_skylink_rows_to_irl_flights(dep_snake, None, EDDM_AIRPORT, max_flights=10)
        comp = run_irl_comparison(parsed["flights"], EDDM_AIRPORT)
        report = build_comparison_report(comp, EDDM_AIRPORT, meta=parsed["meta"], source_flights=parsed["flights"])

        self.assertEqual(report["summary"]["flightCount"], 4)
        self.assertIn("DelaySavedMin", report["csvReport"])
        self.assertIn("GateChanged", report["csvReport"])
        self.assertIn("ActualGateRaw", report["csvReport"])
        self.assertIn("'=cmd|'test'!A0", report["csvReport"])

        parsed_json = json.loads(report["jsonReport"])
        self.assertEqual(parsed_json["summary"]["airportCode"], "EDDM")
        self.assertEqual(len(parsed_json["flights"]), 4)
        self.assertIn("gateChanged", parsed_json["flights"][0])
        self.assertIn("delaySavedMin", parsed_json["flights"][0])


if __name__ == "__main__":
    unittest.main()
