from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional

from .airports import enrich_airport_geo

ALLOWED_MIME_TYPES = {
    "image/png",
    "image/jpeg",
    "image/webp",
    "application/pdf",
}

AIRPORT_RESPONSE_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "reply": {
            "type": "string",
            "description": "Concise engineering summary of the generated or modified airfield layout.",
        },
        "airport": {
            "type": "object",
            "properties": {
                "id": {"type": "string"},
                "name": {"type": "string"},
                "iata": {"type": "string"},
                "icao": {"type": "string"},
                "fieldElevationFt": {"type": "number"},
                "geoAnchor": {
                    "type": "object",
                    "properties": {
                        "centerLat": {"type": "number"},
                        "centerLon": {"type": "number"},
                        "scaleMetersPerUnit": {"type": "number"},
                        "rotationDeg": {"type": "number"},
                    },
                    "required": ["centerLat", "centerLon", "scaleMetersPerUnit", "rotationDeg"],
                },
                "terminals": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string"},
                            "label": {"type": "string"},
                            "x": {"type": "number"},
                            "y": {"type": "number"},
                            "width": {"type": "number"},
                            "height": {"type": "number"},
                            "schengen": {"type": "boolean"},
                        },
                        "required": ["id", "label", "x", "y", "width", "height"],
                    },
                },
                "nodes": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string"},
                            "label": {"type": "string"},
                            "kind": {
                                "type": "string",
                                "enum": [
                                    "GATE",
                                    "REMOTE_STAND",
                                    "TAXI_INT",
                                    "HOLD_POINT",
                                    "RWY_ENTRY",
                                    "RWY_EXIT",
                                    "RWY_CROSSING",
                                    "SERVICE_NODE",
                                    "AIR_APPROACH",
                                    "AIR_CLIMBOUT",
                                ],
                            },
                            "x": {"type": "number"},
                            "y": {"type": "number"},
                            "elevationFt": {"type": "number"},
                        },
                        "required": ["id", "label", "kind", "x", "y", "elevationFt"],
                    },
                },
                "edges": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string"},
                            "from": {"type": "string"},
                            "to": {"type": "string"},
                            "lengthM": {"type": "number"},
                            "bidirectional": {"type": "boolean"},
                            "maxCode": {"type": "string", "enum": ["C", "E", "F"]},
                            "speedLimitMps": {"type": "number"},
                            "isRunwayCrossing": {"type": "boolean"},
                            "isServiceRoad": {"type": "boolean"},
                        },
                        "required": ["id", "from", "to", "lengthM", "bidirectional", "maxCode", "speedLimitMps"],
                    },
                },
                "stands": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string"},
                            "nodeId": {"type": "string"},
                            "label": {"type": "string"},
                            "kind": {"type": "string", "enum": ["CONTACT", "REMOTE"]},
                            "terminal": {"type": "string"},
                            "schengen": {"type": "boolean"},
                            "maxCode": {"type": "string", "enum": ["C", "E", "F"]},
                            "neighborIds": {"type": "array", "items": {"type": "string"}},
                            "preferredAirlines": {"type": "array", "items": {"type": "string"}},
                            "busTimeSec": {"type": "number"},
                            "towTimeSec": {"type": "number"},
                        },
                        "required": [
                            "id",
                            "nodeId",
                            "label",
                            "kind",
                            "terminal",
                            "schengen",
                            "maxCode",
                            "neighborIds",
                            "preferredAirlines",
                            "busTimeSec",
                            "towTimeSec",
                        ],
                    },
                },
                "runways": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string"},
                            "name": {"type": "string"},
                            "lengthM": {"type": "number"},
                            "thresholdNodeId": {"type": "string"},
                            "holdingPointNodeId": {"type": "string"},
                            "exitNodeIds": {"type": "array", "items": {"type": "string"}},
                            "crossingNodeIds": {"type": "array", "items": {"type": "string"}},
                            "approachNodeId": {"type": "string"},
                            "climboutNodeId": {"type": "string"},
                            "headingDeg": {"type": "number"},
                            "yMeters": {"type": "number"},
                            "usage": {"type": "string", "enum": ["BOTH", "ARRIVAL_ONLY", "DEPARTURE_ONLY"]},
                        },
                        "required": [
                            "id",
                            "name",
                            "lengthM",
                            "thresholdNodeId",
                            "holdingPointNodeId",
                            "exitNodeIds",
                            "crossingNodeIds",
                            "approachNodeId",
                            "climboutNodeId",
                            "headingDeg",
                            "yMeters",
                        ],
                    },
                },
            },
            "required": ["id", "name", "iata", "fieldElevationFt", "nodes", "edges", "stands", "runways"],
        },
    },
    "required": ["reply", "airport"],
}

SYSTEM_INSTRUCTIONS = """You are an aviation airfield engineering assistant for AeroTurn.
Produce a strictly connected, simulation-ready AirportDefinition JSON in a 2400x1300 schematic coordinate space (x in [80..2320], y in [80..1220]):
1. Every runway MUST have:
   - approachNodeId (kind AIR_APPROACH), thresholdNodeId (kind RWY_ENTRY), endNode (kind RWY_ENTRY), at least 2 exitNodeIds (kind RWY_EXIT), climboutNodeId (kind AIR_CLIMBOUT), and holdingPointNodeId (kind HOLD_POINT).
   - Directed edges: AIR_APPROACH -> thresholdNodeId -> exit1 -> exit2 -> endNode -> AIR_CLIMBOUT, plus holdingPointNodeId -> thresholdNodeId, plus exitNodeIds -> nearby taxiways.
2. Every stand in stands MUST reference a valid nodeId (prefix STAND_, kind GATE or REMOTE_STAND) and have bidirectional taxiway edges connecting it to the taxiway network so EVERY stand can reach EVERY departure runway holdingPointNodeId and EVERY arrival runway exitNodeIds can reach every stand.
3. Include at least one SERVICE_NODE with id "SVC_DEPOT" for ground service vehicles.
4. Ensure stands include both Schengen (true) and Non-Schengen (false) stands (or appropriate international gates) and maxCode values ('C', 'E', 'F') so narrow-body and wide-body aircraft fit cleanly.
5. Set realistic geoAnchor { centerLat, centerLon, scaleMetersPerUnit: 2.5, rotationDeg: 0 } when generating real-world airports."""


def is_ai_configured() -> bool:
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    return bool(key) and key != "MY_GEMINI_API_KEY"


def _call_interactions_api(payload: Dict[str, Any]) -> Dict[str, Any]:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key or api_key == "MY_GEMINI_API_KEY":
        raise RuntimeError("GEMINI_API_KEY is not configured. Add it in AI Studio Secrets to enable AI Airport Builder.")

    url = "https://generativelanguage.googleapis.com/v1beta/interactions"
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
            "User-Agent": "aistudio-build",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="ignore")
        raise RuntimeError(f"Gemini API error ({err.code}): {detail[:300]}") from err
    except urllib.error.URLError as err:
        raise RuntimeError(f"Network error contacting Gemini API: {err.reason}") from err


def _extract_output_text(resp: Dict[str, Any]) -> str:
    if isinstance(resp.get("output_text"), str) and resp["output_text"]:
        return resp["output_text"]
    outputs = resp.get("outputs") or []
    parts: List[str] = []
    for out in outputs:
        if isinstance(out, dict):
            if isinstance(out.get("text"), str):
                parts.append(out["text"])
            elif isinstance(out.get("content"), list):
                for blk in out["content"]:
                    if isinstance(blk, dict) and isinstance(blk.get("text"), str):
                        parts.append(blk["text"])
    return "\n".join(parts)


def handle_ai_builder_request(body: Dict[str, Any]) -> Dict[str, Any]:
    prompt = str(body.get("prompt") or "").strip()
    mode = str(body.get("mode") or "generate")
    if mode not in ("generate", "edit", "vision", "lookup"):
        raise ValueError("Invalid mode; expected generate, edit, vision, or lookup.")
    if not prompt or len(prompt) > 4000:
        raise ValueError("Prompt must be between 1 and 4000 characters.")

    attachment = body.get("attachment")
    if attachment is not None:
        if not isinstance(attachment, dict):
            raise ValueError("Invalid attachment object.")
        mime = str(attachment.get("mimeType") or "")
        b64 = attachment.get("dataBase64")
        if mime not in ALLOWED_MIME_TYPES:
            raise ValueError("Unsupported attachment MIME type. Use PNG, JPEG, WEBP, or PDF.")
        if not isinstance(b64, str) or len(b64) == 0 or len(b64) > 10_000_000:
            raise ValueError("Attachment payload is empty or exceeds size limit.")

    grounded_context = ""
    sources: List[Dict[str, str]] = []

    if mode == "lookup":
        search_resp = _call_interactions_api(
            {
                "model": "gemini-4-hydrogen",
                "input": f"Look up real-world AIP/airport diagram specifications for: {prompt}. List exact lat/lon coordinates, field elevation ft, runway identifiers with true headings and lengths in meters, primary taxiway names, and terminal areas.",
                "tools": [{"type": "google_search"}],
                "store": False,
            }
        )
        grounded_context = _extract_output_text(search_resp)
        for step in search_resp.get("steps") or []:
            if isinstance(step, dict) and step.get("type") == "model_output":
                for block in step.get("content") or []:
                    if isinstance(block, dict) and block.get("type") == "text":
                        for ann in block.get("annotations") or []:
                            if isinstance(ann, dict) and ann.get("type") == "url_citation" and ann.get("url"):
                                sources.append({"url": ann["url"], "title": ann.get("title", "")})

    curr_apt = body.get("currentAirport")
    current_summary = (
        f"\n\nCURRENT AIRPORT JSON ON CANVAS (modify incrementally if requested):\n{json.dumps(curr_apt)[:28000]}"
        if curr_apt
        else ""
    )
    lookup_notes = f"\n\nGROUNDED AIRPORT REFERENCE DATA:\n{grounded_context}" if grounded_context else ""
    full_prompt = f"{SYSTEM_INSTRUCTIONS}\n\nUSER REQUEST ({mode.upper()}): {prompt}{lookup_notes}{current_summary}"

    input_content: List[Dict[str, Any]] = [{"type": "text", "text": full_prompt}]
    if attachment:
        clean_b64 = re.sub(r"^data:[^;]+;base64,", "", str(attachment["dataBase64"]))
        if attachment["mimeType"] == "application/pdf":
            input_content.append({"type": "document", "mime_type": "application/pdf", "data": clean_b64})
        else:
            input_content.append({"type": "image", "mime_type": attachment["mimeType"], "data": clean_b64})

    interaction = _call_interactions_api(
        {
            "model": "gemini-4-hydrogen",
            "input": input_content,
            "response_format": {
                "type": "json_schema",
                "schema": AIRPORT_RESPONSE_SCHEMA,
            },
            "store": False,
        }
    )

    raw_text = _extract_output_text(interaction)
    try:
        parsed = json.loads(raw_text)
    except json.JSONDecodeError as err:
        raise ValueError("AI response could not be parsed as valid airport JSON.") from err

    if not isinstance(parsed, dict) or not isinstance(parsed.get("airport"), dict):
        raise ValueError("AI response did not include an airport definition.")

    enriched = enrich_airport_geo(parsed["airport"])
    return {
        "reply": parsed.get("reply") or "Generated airport layout.",
        "airport": enriched,
        "sources": sources[:6],
    }
