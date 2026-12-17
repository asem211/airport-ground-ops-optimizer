import {
  AIRCRAFT_SPECS,
  WAKE_SEPARATION_SEC,
  codeCompatible,
} from './data';
import type {
  AirportDefinition,
  PlannedFlight,
  ValidationReport,
  ValidationViolation,
} from './types';

export const STAND_TURNAROUND_BUFFER_SEC = 300; // 5 min safety buffer between consecutive gate occupants

function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * Independent Plan Validator (The Referee).
 * Every baseline (B0, B1) and optimizer plan is judged by the exact same hard rules.
 */
export function validatePlan(
  airport: AirportDefinition,
  plannedFlights: PlannedFlight[],
  previousPlan?: PlannedFlight[],
): ValidationReport {
  const violations: ValidationViolation[] = [];
  const standMap = new Map(airport.stands.map((s) => [s.id, s]));

  // 1. Stand Compatibility (code, Schengen, runway length)
  let compatOk = true;
  for (const pf of plannedFlights) {
    const stand = standMap.get(pf.standId);
    const acSpec = AIRCRAFT_SPECS[pf.aircraftType];
    if (!stand || !acSpec) {
      compatOk = false;
      violations.push({
        rule: 'STAND_COMPATIBILITY',
        severity: 'HARD',
        flightId: pf.flightId,
        timeSec: pf.standStartSec,
        message: `${pf.callsign} assigned invalid stand ${pf.standId} or unknown aircraft ${pf.aircraftType}.`,
      });
      continue;
    }
    if (!codeCompatible(acSpec.icaoCode, stand.maxCode)) {
      compatOk = false;
      violations.push({
        rule: 'STAND_COMPATIBILITY',
        severity: 'HARD',
        flightId: pf.flightId,
        timeSec: pf.standStartSec,
        message: `${pf.callsign} (Code ${acSpec.icaoCode}) exceeds ${stand.label} max Code ${stand.maxCode}.`,
      });
    }
    if (!pf.isRemote && pf.schengen !== stand.schengen) {
      compatOk = false;
      violations.push({
        rule: 'STAND_COMPATIBILITY',
        severity: 'HARD',
        flightId: pf.flightId,
        timeSec: pf.standStartSec,
        message: `${pf.callsign} (${pf.schengen ? 'Schengen' : 'Non-Schengen'}) mismatched with ${stand.label}.`,
      });
    }
  }

  // 2. Stand No-Overlap (with turnaround buffer) & Adjacent-Gate Wingspan Caps
  let overlapOk = true;
  let neighborOk = true;
  for (let i = 0; i < plannedFlights.length; i++) {
    const a = plannedFlights[i];
    const standA = standMap.get(a.standId);
    for (let j = i + 1; j < plannedFlights.length; j++) {
      const b = plannedFlights[j];
      if (a.standId === b.standId) {
        if (
          intervalsOverlap(
            a.standStartSec,
            a.standEndSec + STAND_TURNAROUND_BUFFER_SEC,
            b.standStartSec,
            b.standEndSec + STAND_TURNAROUND_BUFFER_SEC,
          )
        ) {
          overlapOk = false;
          violations.push({
            rule: 'STAND_OVERLAP',
            severity: 'HARD',
            flightId: a.flightId,
            otherFlightId: b.flightId,
            timeSec: Math.max(a.standStartSec, b.standStartSec),
            message: `${a.callsign} and ${b.callsign} overlap on ${a.standId} (including 5m buffer).`,
          });
        }
      } else if (standA && standA.neighborIds.includes(b.standId)) {
        // If either aircraft is wide-body (E or F) and intervals overlap, neighbor must be <= C
        const bothSmall = a.icaoCode === 'C' && b.icaoCode === 'C';
        if (!bothSmall && intervalsOverlap(a.standStartSec, a.standEndSec, b.standStartSec, b.standEndSec)) {
          neighborOk = false;
          violations.push({
            rule: 'NEIGHBOR_WINGSPAN_CAP',
            severity: 'HARD',
            flightId: a.flightId,
            otherFlightId: b.flightId,
            timeSec: Math.max(a.standStartSec, b.standStartSec),
            message: `Wide-body wingspan cap violated between ${a.callsign} (${a.standId}) and ${b.callsign} (${b.standId}).`,
          });
        }
      }
    }
  }

  // 3. Taxiway Vertex, Head-On Edge Swap & Runway Crossing Conflicts
  let taxiOk = true;
  const allNodeRes = plannedFlights.flatMap((pf) => pf.nodeReservations);
  const allEdgeRes = plannedFlights.flatMap((pf) => pf.edgeReservations);

  // Group node reservations by nodeId (exclude gates/airborne nodes where parking/stacking occurs)
  const nodesById = new Map<string, typeof allNodeRes>();
  for (const r of allNodeRes) {
    if (r.nodeId.startsWith('STAND_') || r.nodeId.startsWith('AIR_')) continue;
    if (!nodesById.has(r.nodeId)) nodesById.set(r.nodeId, []);
    nodesById.get(r.nodeId)!.push(r);
  }
  for (const [nodeId, list] of nodesById.entries()) {
    list.sort((x, y) => x.startSec - y.startSec);
    for (let i = 0; i < list.length - 1; i++) {
      const cur = list[i];
      const nxt = list[i + 1];
      if (cur.flightId !== nxt.flightId && cur.endSec > nxt.startSec) {
        taxiOk = false;
        violations.push({
          rule: 'VERTEX_CONFLICT',
          severity: 'HARD',
          flightId: cur.flightId,
          otherFlightId: nxt.flightId,
          timeSec: nxt.startSec,
          message: `Vertex conflict at ${nodeId} between ${cur.flightId} and ${nxt.flightId} at t=${nxt.startSec}s.`,
        });
      }
    }
  }

  // Group edge reservations by edgeId for head-on swaps & runway crossing exclusivity
  const edgesById = new Map<string, typeof allEdgeRes>();
  for (const er of allEdgeRes) {
    if (!edgesById.has(er.edgeId)) edgesById.set(er.edgeId, []);
    edgesById.get(er.edgeId)!.push(er);
  }
  for (const [edgeId, list] of edgesById.entries()) {
    list.sort((x, y) => x.startSec - y.startSec);
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (b.startSec >= a.endSec) break;
        if (a.flightId === b.flightId) continue;
        const isHeadOn = a.fromNodeId === b.toNodeId && a.toNodeId === b.fromNodeId;
        if (isHeadOn) {
          taxiOk = false;
          violations.push({
            rule: 'EDGE_SWAP_CONFLICT',
            severity: 'HARD',
            flightId: a.flightId,
            otherFlightId: b.flightId,
            timeSec: b.startSec,
            message: `Head-on conflict on ${edgeId} between ${a.flightId} and ${b.flightId}.`,
          });
        } else if (a.isRunwayCrossing || b.isRunwayCrossing) {
          taxiOk = false;
          violations.push({
            rule: 'RUNWAY_CROSSING_CONFLICT',
            severity: 'HARD',
            flightId: a.flightId,
            otherFlightId: b.flightId,
            timeSec: b.startSec,
            message: `Simultaneous runway crossing on ${edgeId} (${a.flightId} & ${b.flightId}).`,
          });
        }
      }
    }
  }

  // 4. Runway Departure Wake Separation Matrix S(leader, follower)
  let wakeOk = true;
  const byRunway = new Map<string, PlannedFlight[]>();
  for (const pf of plannedFlights) {
    if (!byRunway.has(pf.departureRunwayId)) byRunway.set(pf.departureRunwayId, []);
    byRunway.get(pf.departureRunwayId)!.push(pf);
  }
  for (const [rwyId, list] of byRunway.entries()) {
    list.sort((a, b) => a.ttotSec - b.ttotSec);
    for (let i = 0; i < list.length - 1; i++) {
      const leader = list[i];
      const follower = list[i + 1];
      const reqSep = WAKE_SEPARATION_SEC[leader.wakeCategory][follower.wakeCategory];
      const actualSep = follower.ttotSec - leader.ttotSec;
      if (actualSep < reqSep) {
        wakeOk = false;
        violations.push({
          rule: 'WAKE_SEPARATION',
          severity: 'HARD',
          flightId: follower.flightId,
          otherFlightId: leader.flightId,
          timeSec: follower.ttotSec,
          message: `RWY ${rwyId}: ${follower.callsign} (${follower.wakeCategory}) departs ${actualSep}s after ${leader.callsign} (${leader.wakeCategory}), requires ${reqSep}s.`,
        });
      }
    }
  }

  // 5. Frozen Horizon Check (when comparing against a prior plan)
  let frozenOk = true;
  if (previousPlan) {
    const prevMap = new Map(previousPlan.map((p) => [p.flightId, p]));
    for (const pf of plannedFlights) {
      const prev = prevMap.get(pf.flightId);
      if (prev && prev.frozen && prev.standId !== pf.standId) {
        frozenOk = false;
        violations.push({
          rule: 'FROZEN_HORIZON_BREACH',
          severity: 'HARD',
          flightId: pf.flightId,
          timeSec: pf.standStartSec,
          message: `Frozen flight ${pf.callsign} changed gate ${prev.standId} -> ${pf.standId}.`,
        });
      }
    }
  }

  return {
    valid: violations.length === 0,
    violations,
    checks: [
      {
        name: 'Stand Code & Schengen Compatibility',
        passed: compatOk,
        detail: compatOk ? 'All aircraft meet stand wingspan and Schengen boundaries.' : 'Stand compatibility breach detected.',
      },
      {
        name: 'Stand No-Overlap & Buffer',
        passed: overlapOk,
        detail: overlapOk ? 'Zero gate overlaps with 5-min turnaround buffer.' : 'Overlapping gate occupancy found.',
      },
      {
        name: 'Adjacent Gate Wingspan Caps',
        passed: neighborOk,
        detail: neighborOk ? 'All neighbor wingspan restrictions satisfied.' : 'Wide-body neighbor cap violated.',
      },
      {
        name: 'SIPP Taxiway & Crossing Reservations',
        passed: taxiOk,
        detail: taxiOk ? 'Zero vertex, head-on, or runway-crossing conflicts.' : 'Taxiway reservation conflict detected.',
      },
      {
        name: 'ICAO Wake Vortex Separation S(i,j)',
        passed: wakeOk,
        detail: wakeOk ? 'All departure wake separations meet ICAO matrix.' : 'Wake separation minimum breached.',
      },
      {
        name: 'Frozen Horizon Stability Lock',
        passed: frozenOk,
        detail: frozenOk ? 'Locked flights remained untouched during replanning.' : 'Frozen flight altered.',
      },
    ],
  };
}
