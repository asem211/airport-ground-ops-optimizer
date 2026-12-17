import {
  AIRCRAFT_SPECS,
  CODE_RANK,
  codeCompatible,
  shortestTaxiPath,
} from './data';
import {
  analyticTaxiCongestionEstimate,
  getMlCongestionModel,
  predictTaxiOutWithMl,
} from './mlPredictor';
import type {
  AirportDefinition,
  FlightSpec,
  PlannerMode,
  StandSpec,
} from './types';
import { STAND_TURNAROUND_BUFFER_SEC } from './validator';

export interface GateAssignment {
  flightId: string;
  standId: string;
  isRemote: boolean;
  requiresTow: boolean;
  towOutSec: number | null;
  towBackSec: number | null;
  standStartSec: number;
  standEndSec: number;
  arrivalRunwayId: string;
  departureRunwayId: string;
  taxiCostSec: number;
  changedFromPrevious: boolean;
}

export interface GateSolverOptions {
  mode: PlannerMode;
  closedRunwayId: string;
  previousStandByFlight?: Map<string, string>;
  frozenFlightIds?: Set<string>;
  currentSimTimeSec?: number;
  maxReassignments?: number;
}

interface OccupancyRecord {
  flightId: string;
  icaoCode: 'C' | 'E' | 'F';
  startSec: number;
  endSec: number;
}

function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

function buildTaxiMatrix(airport: AirportDefinition): Map<string, number> {
  const matrix = new Map<string, number>();
  for (const stand of airport.stands) {
    for (const rwy of airport.runways) {
      const pathOut = shortestTaxiPath(airport, stand.nodeId, rwy.holdingPointNodeId, 'C');
      matrix.set(`${stand.id}->${rwy.id}`, pathOut?.travelSec ?? 320);
      const exitNode = rwy.exitNodeIds[0] ?? rwy.thresholdNodeId;
      const pathIn = shortestTaxiPath(airport, exitNode, stand.nodeId, 'C');
      matrix.set(`${rwy.id}->${stand.id}`, pathIn?.travelSec ?? 260);
    }
  }
  return matrix;
}

function selectRunwaysForFlight(
  airport: AirportDefinition,
  flight: FlightSpec,
  closedRunwayId: string,
  activeQueueByRunway: Map<string, number>,
  useMl: boolean,
): { arrRwyId: string; depRwyId: string } {
  const acSpec = AIRCRAFT_SPECS[flight.aircraftType];
  const openRunways = airport.runways.filter(
    (r) => r.id !== closedRunwayId && r.lengthM >= acSpec.requiredRunwayM,
  );
  const eligible = openRunways.length > 0 ? openRunways : airport.runways.filter((r) => r.id !== closedRunwayId);
  const pool = eligible.length > 0 ? eligible : airport.runways;

  if (pool.length === 1) {
    return { arrRwyId: pool[0].id, depRwyId: pool[0].id };
  }

  // Prefer 27R for narrow-body arrivals/departures unless congested, 27L for Heavy/Super
  const mlModel = useMl ? getMlCongestionModel() : null;
  let bestDep = pool[0];
  let bestCost = Infinity;
  for (const rwy of pool) {
    const qLen = activeQueueByRunway.get(rwy.id) ?? 0;
    const baseTaxi = rwy.id === '27R' ? 140 : 185;
    const estCost = mlModel
      ? predictTaxiOutWithMl(mlModel, {
          activeTaxiCount: Math.min(12, qLen * 2 + 2),
          runwayQueueLen: qLen,
          heavyRatioAhead: acSpec.wakeCategory === 'M' ? 0.25 : 0.45,
          unimpededTaxiSec: baseTaxi,
          isSingleRunwayOps: Boolean(closedRunwayId),
          bankWaveDensity: 0.55,
        })
      : analyticTaxiCongestionEstimate({
          activeTaxiCount: Math.min(12, qLen * 2 + 2),
          runwayQueueLen: qLen,
          heavyRatioAhead: 0.3,
          unimpededTaxiSec: baseTaxi,
          isSingleRunwayOps: Boolean(closedRunwayId),
          bankWaveDensity: 0.55,
        });
    if (estCost < bestCost) {
      bestCost = estCost;
      bestDep = rwy;
    }
  }

  // Arrivals prefer 27R for Schengen / medium, 27L for Heavy/Super unless closed
  const arrPref = acSpec.wakeCategory === 'M' ? '27R' : '27L';
  const arrRwy = pool.find((r) => r.id === arrPref) ?? pool[0];
  return { arrRwyId: arrRwy.id, depRwyId: bestDep.id };
}

function isStandFeasible(
  stand: StandSpec,
  flight: FlightSpec,
  startSec: number,
  endSec: number,
  occupancy: Map<string, OccupancyRecord[]>,
  standMap: Map<string, StandSpec>,
): boolean {
  const ac = AIRCRAFT_SPECS[flight.aircraftType];
  if (!codeCompatible(ac.icaoCode, stand.maxCode)) return false;
  if (stand.kind === 'CONTACT' && stand.schengen !== flight.schengen) return false;

  // Check overlap on this stand with buffer
  const list = occupancy.get(stand.id) ?? [];
  for (const occ of list) {
    if (
      intervalsOverlap(
        startSec,
        endSec + STAND_TURNAROUND_BUFFER_SEC,
        occ.startSec,
        occ.endSec + STAND_TURNAROUND_BUFFER_SEC,
      )
    ) {
      return false;
    }
  }

  // Check adjacent neighbor wingspan caps
  for (const nbrId of stand.neighborIds) {
    const nbrOccs = occupancy.get(nbrId) ?? [];
    for (const occ of nbrOccs) {
      if (intervalsOverlap(startSec, endSec, occ.startSec, occ.endSec)) {
        if (ac.icaoCode !== 'C' || occ.icaoCode !== 'C') {
          return false;
        }
      }
    }
  }

  // Also check if another stand lists this stand as neighbor
  for (const [otherId, otherStand] of standMap.entries()) {
    if (otherId === stand.id || !otherStand.neighborIds.includes(stand.id)) continue;
    const otherOccs = occupancy.get(otherId) ?? [];
    for (const occ of otherOccs) {
      if (intervalsOverlap(startSec, endSec, occ.startSec, occ.endSec)) {
        if (ac.icaoCode !== 'C' || occ.icaoCode !== 'C') {
          return false;
        }
      }
    }
  }

  return true;
}

export function solveGateAssignments(
  airport: AirportDefinition,
  flights: FlightSpec[],
  options: GateSolverOptions,
): { assignments: GateAssignment[]; churnCount: number } {
  const taxiMatrix = buildTaxiMatrix(airport);
  const standMap = new Map(airport.stands.map((s) => [s.id, s]));
  const occupancy = new Map<string, OccupancyRecord[]>();
  for (const s of airport.stands) occupancy.set(s.id, []);

  const ordered = [...flights].sort((a, b) => {
    // Frozen flights must be placed first so they always keep their locks
    const aFrozen = options.frozenFlightIds?.has(a.id) ? 0 : 1;
    const bFrozen = options.frozenFlightIds?.has(b.id) ? 0 : 1;
    if (aFrozen !== bFrozen) return aFrozen - bFrozen;
    return a.scheduledArrivalSec + a.inboundDelaySec - (b.scheduledArrivalSec + b.inboundDelaySec);
  });

  const assignments: GateAssignment[] = [];
  const queueProxy = new Map<string, number>();
  let churnCount = 0;

  for (const flight of ordered) {
    const ac = AIRCRAFT_SPECS[flight.aircraftType];
    const actualArrSec = flight.scheduledArrivalSec + flight.inboundDelaySec;
    const estTaxiIn = 170;
    const onBlockSec = actualArrSec + estTaxiIn;
    const tobtSec = Math.max(onBlockSec + ac.minTurnaroundSec, flight.scheduledDepartureSec);
    const layoverSec = tobtSec - onBlockSec;

    const { arrRwyId, depRwyId } = selectRunwaysForFlight(
      airport,
      flight,
      options.closedRunwayId,
      queueProxy,
      options.mode === 'OPTIMIZER_ML',
    );
    queueProxy.set(depRwyId, (queueProxy.get(depRwyId) ?? 0) + 1);

    const prevStandId = options.previousStandByFlight?.get(flight.id);
    const isFrozen = Boolean(options.frozenFlightIds?.has(flight.id));

    // Frozen flight keeps its exact stand
    if (isFrozen && prevStandId) {
      const stand = standMap.get(prevStandId)!;
      occupancy.get(stand.id)!.push({
        flightId: flight.id,
        icaoCode: ac.icaoCode,
        startSec: onBlockSec,
        endSec: tobtSec,
      });
      assignments.push({
        flightId: flight.id,
        standId: stand.id,
        isRemote: stand.kind === 'REMOTE',
        requiresTow: stand.kind === 'REMOTE',
        towOutSec: null,
        towBackSec: null,
        standStartSec: onBlockSec,
        standEndSec: tobtSec,
        arrivalRunwayId: arrRwyId,
        departureRunwayId: depRwyId,
        taxiCostSec:
          (taxiMatrix.get(`${arrRwyId}->${stand.id}`) ?? 200) +
          (taxiMatrix.get(`${stand.id}->${depRwyId}`) ?? 200),
        changedFromPrevious: false,
      });
      continue;
    }

    // Candidate stands
    const candidates = airport.stands.filter((s) => codeCompatible(ac.icaoCode, s.maxCode));

    // B0: First compatible contact gate by ID, ignoring taxi time & neighbor optimality
    if (options.mode === 'B0_NAIVE') {
      let chosen: StandSpec | undefined = candidates.find((s) =>
        isStandFeasible(s, flight, onBlockSec, tobtSec + 350, occupancy, standMap),
      );
      let startShift = 0;
      if (!chosen) {
        chosen =
          candidates.find(
            (s) => s.kind === 'REMOTE' && isStandFeasible(s, flight, onBlockSec, tobtSec + 350, occupancy, standMap),
          ) ??
          candidates.find((s) => s.kind === 'REMOTE') ??
          candidates.find((s) => s.schengen === flight.schengen) ??
          candidates[0];
        const occs = occupancy.get(chosen.id) ?? [];
        const lastEnd = occs.reduce((m, o) => Math.max(m, o.endSec + STAND_TURNAROUND_BUFFER_SEC + 350), onBlockSec);
        startShift = Math.max(0, lastEnd - onBlockSec);
      }
      const sStart = onBlockSec + startShift;
      const sEnd = Math.max(tobtSec, sStart + ac.minTurnaroundSec);
      occupancy.get(chosen.id)!.push({
        flightId: flight.id,
        icaoCode: ac.icaoCode,
        startSec: sStart,
        endSec: sEnd + 350,
      });
      const changed = Boolean(prevStandId && prevStandId !== chosen.id);
      if (changed) churnCount++;
      assignments.push({
        flightId: flight.id,
        standId: chosen.id,
        isRemote: chosen.kind === 'REMOTE',
        requiresTow: chosen.kind === 'REMOTE',
        towOutSec: null,
        towBackSec: null,
        standStartSec: sStart,
        standEndSec: sEnd,
        arrivalRunwayId: arrRwyId,
        departureRunwayId: depRwyId,
        taxiCostSec:
          (taxiMatrix.get(`${arrRwyId}->${chosen.id}`) ?? 220) +
          (taxiMatrix.get(`${chosen.id}->${depRwyId}`) ?? 220),
        changedFromPrevious: changed,
      });
      continue;
    }

    // B1 Heuristic vs Optimizer (CP-SAT weighted scoring + lookahead & towing)
    let bestStand: StandSpec | null = null;
    let bestScore = Infinity;
    let bestStart = onBlockSec;
    let bestEnd = tobtSec;
    let bestTowOut: number | null = null;
    let bestTowBack: number | null = null;

    for (const stand of candidates) {
      // Check Schengen constraint for contact stands
      if (stand.kind === 'CONTACT' && stand.schengen !== flight.schengen) continue;

      const feasibleNow = isStandFeasible(stand, flight, onBlockSec, tobtSec + 350, occupancy, standMap);
      let candidateStart = onBlockSec;
      let candidateEnd = tobtSec;
      let waitPenalty = 0;

      if (!feasibleNow) {
        // Compute earliest feasible slot on this stand
        const occs = [...(occupancy.get(stand.id) ?? [])].sort((a, b) => a.startSec - b.startSec);
        let probe = onBlockSec;
        for (const occ of occs) {
          if (intervalsOverlap(probe, probe + layoverSec + STAND_TURNAROUND_BUFFER_SEC + 350, occ.startSec, occ.endSec + STAND_TURNAROUND_BUFFER_SEC)) {
            probe = Math.max(probe, occ.endSec + STAND_TURNAROUND_BUFFER_SEC);
          }
        }
        if (!isStandFeasible(stand, flight, probe, probe + layoverSec + 350, occupancy, standMap)) {
          continue;
        }
        candidateStart = probe;
        candidateEnd = probe + layoverSec;
        waitPenalty = (candidateStart - onBlockSec) * 4.5;
      }

      const taxiIn = taxiMatrix.get(`${arrRwyId}->${stand.id}`) ?? 220;
      const taxiOut = taxiMatrix.get(`${stand.id}->${depRwyId}`) ?? 220;
      const taxiTotal = taxiIn + taxiOut;

      if (options.mode === 'B1_HEURISTIC') {
        // B1: Best-fit smallest compatible code + nearest runway, heavy remote penalty
        const codeWaste = (CODE_RANK[stand.maxCode] - CODE_RANK[ac.icaoCode]) * 90;
        const remotePen = stand.kind === 'REMOTE' ? 950 : 0;
        const score = taxiTotal + codeWaste + remotePen + waitPenalty;
        if (score < bestScore) {
          bestScore = score;
          bestStand = stand;
          bestStart = candidateStart;
          bestEnd = candidateEnd;
        }
        continue;
      }

      // OPTIMIZER / OPTIMIZER_ML objective:
      // Minimize taxi + code-preservation + airline affinity + remote/tow cost + time-dependent change penalty
      const codeWaste = (CODE_RANK[stand.maxCode] - CODE_RANK[ac.icaoCode]) * 65;
      const affinityBonus = stand.preferredAirlines.includes(flight.airline) ? -75 : 35;

      // Explicit Remote Stand & Overnight Towing economics (Section 5.1)
      let remoteCost = 0;
      let towOut: number | null = null;
      let towBack: number | null = null;
      if (stand.kind === 'REMOTE') {
        const isLongLayover = layoverSec >= 10800 || Boolean(flight.isOvernightLayover); // >= 3 hours
        if (isLongLayover) {
          // Overnight/long-layover tow frees contact gates for peak waves; pay tow time, skip bus penalty
          remoteCost = stand.towTimeSec * 1.2;
          towOut = candidateStart + 1800;
          towBack = candidateEnd - 1800;
        } else {
          remoteCost = stand.busTimeSec + stand.towTimeSec * 1.8 + 420;
        }
      }

      // Time-dependent change penalty (Section 5.5): base + k / minutesUntilEvent
      let changePenalty = 0;
      if (prevStandId && prevStandId !== stand.id) {
        const now = options.currentSimTimeSec ?? 0;
        const minsUntil = Math.max(1, (onBlockSec - now) / 60);
        changePenalty = 240 + 4800 / minsUntil;
        if (options.maxReassignments !== undefined && churnCount >= options.maxReassignments) {
          changePenalty += 50000; // Enforce workload cap K unless repair required
        }
      }

      const score = taxiTotal + codeWaste + affinityBonus + remoteCost + waitPenalty + changePenalty;
      if (score < bestScore) {
        bestScore = score;
        bestStand = stand;
        bestStart = candidateStart;
        bestEnd = candidateEnd;
        bestTowOut = towOut;
        bestTowBack = towBack;
      }
    }

    // Ultimate fallback if all stands saturated: pick compatible remote stand after last occupant
    if (!bestStand) {
      const fallback = candidates.find((s) => s.kind === 'REMOTE') ?? candidates[0];
      const occs = occupancy.get(fallback.id) ?? [];
      const lastEnd = occs.reduce((m, o) => Math.max(m, o.endSec + STAND_TURNAROUND_BUFFER_SEC), onBlockSec);
      bestStand = fallback;
      bestStart = lastEnd;
      bestEnd = lastEnd + layoverSec;
    }

    occupancy.get(bestStand.id)!.push({
      flightId: flight.id,
      icaoCode: ac.icaoCode,
      startSec: bestStart,
      endSec: bestEnd + 350,
    });

    const changed = Boolean(prevStandId && prevStandId !== bestStand.id);
    if (changed) churnCount++;

    assignments.push({
      flightId: flight.id,
      standId: bestStand.id,
      isRemote: bestStand.kind === 'REMOTE',
      requiresTow: bestStand.kind === 'REMOTE' || bestTowOut !== null,
      towOutSec: bestTowOut,
      towBackSec: bestTowBack,
      standStartSec: bestStart,
      standEndSec: bestEnd,
      arrivalRunwayId: arrRwyId,
      departureRunwayId: depRwyId,
      taxiCostSec:
        (taxiMatrix.get(`${arrRwyId}->${bestStand.id}`) ?? 200) +
        (taxiMatrix.get(`${bestStand.id}->${depRwyId}`) ?? 200),
      changedFromPrevious: changed,
    });
  }

  return { assignments, churnCount };
}
