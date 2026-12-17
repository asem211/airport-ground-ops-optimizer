import {
  AIRCRAFT_SPECS,
  DEMO_AIRPORT,
  WAKE_SEPARATION_SEC,
} from './data';
import { solveGateAssignments } from './gateSolver';
import { getMlCongestionModel } from './mlPredictor';
import { sequenceDepartures } from './runwaySequencer';
import { ReservationTable, planSippRoute } from './sippRouter';
import type {
  AirportDefinition,
  FlightLifecycleState,
  FlightSpec,
  LiveAircraftState,
  LiveVehicleState,
  OpsEvent,
  PlannedFlight,
  PlannerMode,
  ScenarioConfig,
  SimulationResult,
  VehicleTrajectory,
  WaypointSample,
} from './types';
import { validatePlan } from './validator';

export const FROZEN_HORIZON_SEC = 900; // 15 min frozen window before on-block or off-block
export const ROLLING_WORKLOAD_CAP_K = 3; // Max K reassignments per rolling window

function bearingDeg(ax: number, ay: number, bx: number, by: number): number {
  const rad = Math.atan2(by - ay, bx - ax);
  return ((rad * 180) / Math.PI + 360) % 360;
}

function buildFlightSamples(
  airport: AirportDefinition,
  inboundNodes: string[],
  inboundTimes: number[],
  outboundNodes: string[],
  outboundTimes: number[],
  arrRwyId: string,
  depRwyId: string,
  standNodeId: string,
  standStartSec: number,
  standEndSec: number,
  tsatSec: number,
  ttotSec: number,
  pushbackDurSec: number,
  isRemote: boolean,
  towOutSec: number | null,
  towBackSec: number | null,
): WaypointSample[] {
  const nodeMap = new Map(airport.nodes.map((n) => [n.id, n]));
  const arrRwy = airport.runways.find((r) => r.id === arrRwyId) ?? airport.runways[0];
  const depRwy = airport.runways.find((r) => r.id === depRwyId) ?? airport.runways[0];
  const appNode = nodeMap.get(arrRwy.approachNodeId)!;
  const thrArrNode = nodeMap.get(arrRwy.thresholdNodeId)!;
  const firstTaxiNode = nodeMap.get(inboundNodes[0])!;
  const standNode = nodeMap.get(standNodeId)!;
  const depHoldNode = nodeMap.get(depRwy.holdingPointNodeId)!;
  const depThrNode = nodeMap.get(depRwy.thresholdNodeId)!;
  const depEndNode = nodeMap.get(depRwy.exitNodeIds[1] ?? depRwy.thresholdNodeId)!;
  const climbNode = nodeMap.get(depRwy.climboutNodeId)!;

  const samples: WaypointSample[] = [];
  const tTouchdown = inboundTimes[0] - 25;
  const tApproachStart = tTouchdown - 75;

  // 1. Airborne approach segment (~10 NM final)
  samples.push({
    timeSec: tApproachStart,
    nodeId: appNode.id,
    x: appNode.x,
    y: appNode.y,
    altitudeFt: appNode.elevationFt,
    speedKt: 148,
    headingDeg: 270,
    state: 'AIRBORNE_APPROACH',
  });
  samples.push({
    timeSec: tTouchdown,
    nodeId: thrArrNode.id,
    x: thrArrNode.x,
    y: thrArrNode.y,
    altitudeFt: airport.fieldElevationFt,
    speedKt: 125,
    headingDeg: 270,
    state: 'LANDED',
  });
  samples.push({
    timeSec: inboundTimes[0],
    nodeId: firstTaxiNode.id,
    x: firstTaxiNode.x,
    y: firstTaxiNode.y,
    altitudeFt: airport.fieldElevationFt,
    speedKt: 24,
    headingDeg: bearingDeg(thrArrNode.x, thrArrNode.y, firstTaxiNode.x, firstTaxiNode.y),
    state: 'TAXI_IN',
  });

  // 2. Inbound taxi waypoints
  for (let i = 1; i < inboundNodes.length; i++) {
    const prev = nodeMap.get(inboundNodes[i - 1])!;
    const cur = nodeMap.get(inboundNodes[i])!;
    samples.push({
      timeSec: inboundTimes[i],
      nodeId: cur.id,
      x: cur.x,
      y: cur.y,
      altitudeFt: airport.fieldElevationFt,
      speedKt: i === inboundNodes.length - 1 ? 8 : 19,
      headingDeg: bearingDeg(prev.x, prev.y, cur.x, cur.y),
      state: i === inboundNodes.length - 1 ? 'ON_BLOCK' : 'TAXI_IN',
    });
  }

  // 3. Turnaround / optional overnight remote tow visual
  const turnMid = Math.round((standStartSec + standEndSec) / 2);
  samples.push({
    timeSec: standStartSec + 15,
    nodeId: standNodeId,
    x: standNode.x,
    y: standNode.y,
    altitudeFt: airport.fieldElevationFt,
    speedKt: 0,
    headingDeg: 180,
    state: 'TURNAROUND',
  });

  if (isRemote && towOutSec !== null && towBackSec !== null) {
    samples.push({
      timeSec: towOutSec,
      nodeId: standNodeId,
      x: standNode.x,
      y: standNode.y,
      altitudeFt: airport.fieldElevationFt,
      speedKt: 0,
      headingDeg: 180,
      state: 'TURNAROUND',
    });
  } else {
    samples.push({
      timeSec: Math.max(standStartSec + 30, turnMid),
      nodeId: standNodeId,
      x: standNode.x,
      y: standNode.y,
      altitudeFt: airport.fieldElevationFt,
      speedKt: 0,
      headingDeg: 180,
      state: 'TURNAROUND',
    });
  }

  samples.push({
    timeSec: Math.max(standStartSec + 60, tsatSec),
    nodeId: standNodeId,
    x: standNode.x,
    y: standNode.y,
    altitudeFt: airport.fieldElevationFt,
    speedKt: 0,
    headingDeg: 180,
    state: 'READY',
  });

  // 4. Pushback
  const pushEnd = outboundTimes[0];
  const pushStart = Math.max(tsatSec, pushEnd - pushbackDurSec);
  const firstOutNext = nodeMap.get(outboundNodes[1] ?? outboundNodes[0])!;
  samples.push({
    timeSec: pushStart,
    nodeId: standNodeId,
    x: standNode.x,
    y: standNode.y,
    altitudeFt: airport.fieldElevationFt,
    speedKt: 4,
    headingDeg: 180,
    state: 'PUSHBACK',
  });
  samples.push({
    timeSec: pushEnd,
    nodeId: firstOutNext.id,
    x: (standNode.x + firstOutNext.x) / 2,
    y: (standNode.y + firstOutNext.y) / 2,
    altitudeFt: airport.fieldElevationFt,
    speedKt: 6,
    headingDeg: bearingDeg(standNode.x, standNode.y, firstOutNext.x, firstOutNext.y),
    state: 'TAXI_OUT',
  });

  // 5. Outbound taxi waypoints
  for (let i = 1; i < outboundNodes.length; i++) {
    const prev = nodeMap.get(outboundNodes[i - 1])!;
    const cur = nodeMap.get(outboundNodes[i])!;
    const dt = outboundTimes[i] - outboundTimes[i - 1];
    const dist = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    const spdKt = dt > 0 ? Math.min(25, Math.round((dist / dt) * 1.94384)) : 18;
    const isHold = cur.id === depHoldNode.id && ttotSec - outboundTimes[i] > 35;
    samples.push({
      timeSec: outboundTimes[i],
      nodeId: cur.id,
      x: cur.x,
      y: cur.y,
      altitudeFt: airport.fieldElevationFt,
      speedKt: isHold ? 0 : Math.max(8, spdKt),
      headingDeg: bearingDeg(prev.x, prev.y, cur.x, cur.y),
      state: isHold ? 'HOLDING' : 'TAXI_OUT',
    });
  }

  // 6. Holding -> Lineup -> Takeoff -> Climbout
  const holdUntil = Math.max(outboundTimes[outboundTimes.length - 1], ttotSec - 25);
  samples.push({
    timeSec: holdUntil,
    nodeId: depHoldNode.id,
    x: depHoldNode.x,
    y: depHoldNode.y,
    altitudeFt: airport.fieldElevationFt,
    speedKt: 0,
    headingDeg: 270,
    state: 'HOLDING',
  });
  samples.push({
    timeSec: ttotSec - 8,
    nodeId: depThrNode.id,
    x: depThrNode.x,
    y: depThrNode.y,
    altitudeFt: airport.fieldElevationFt,
    speedKt: 12,
    headingDeg: 270,
    state: 'LINEUP',
  });
  samples.push({
    timeSec: ttotSec,
    nodeId: depThrNode.id,
    x: depThrNode.x,
    y: depThrNode.y,
    altitudeFt: airport.fieldElevationFt,
    speedKt: 65,
    headingDeg: 270,
    state: 'TAKEOFF',
  });
  samples.push({
    timeSec: ttotSec + 25,
    nodeId: depEndNode.id,
    x: 400,
    y: depThrNode.y,
    altitudeFt: airport.fieldElevationFt + 350,
    speedKt: 155,
    headingDeg: 270,
    state: 'CLIMBOUT',
  });
  samples.push({
    timeSec: ttotSec + 65,
    nodeId: climbNode.id,
    x: climbNode.x,
    y: climbNode.y,
    altitudeFt: climbNode.elevationFt,
    speedKt: 215,
    headingDeg: 270,
    state: 'COMPLETED',
  });

  // Ensure strictly non-decreasing timestamps
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].timeSec <= samples[i - 1].timeSec) {
      samples[i].timeSec = samples[i - 1].timeSec + 1;
    }
  }
  return samples;
}

function buildGroundVehicles(
  airport: AirportDefinition,
  plannedFlights: PlannedFlight[],
): VehicleTrajectory[] {
  const nodeMap = new Map(airport.nodes.map((n) => [n.id, n]));
  const depot = nodeMap.get('SVC_DEPOT')!;
  const vehicles: VehicleTrajectory[] = [];

  plannedFlights.forEach((pf, idx) => {
    const standNode = nodeMap.get(`STAND_${pf.standId}`) ?? depot;
    // Pushback tug (or Tow tug for remote)
    const tugStart = Math.max(0, pf.aobtSec - 240);
    const tugEnd = pf.aobtSec + 200;
    const isTow = pf.isRemote;
    vehicles.push({
      id: `VEH_TUG_${pf.flightId}`,
      type: isTow ? 'TOW_TUG' : 'PUSHBACK_TUG',
      label: `${isTow ? 'TOW' : 'TUG'}-${idx + 1}`,
      assignedFlightId: pf.flightId,
      samples: [
        { timeSec: tugStart, x: depot.x, y: depot.y, headingDeg: 0, active: false },
        { timeSec: tugStart + 45, x: standNode.x - 18, y: standNode.y - 25, headingDeg: 90, active: true },
        { timeSec: pf.aobtSec, x: standNode.x, y: standNode.y - 30, headingDeg: 180, active: true },
        { timeSec: pf.aobtSec + 140, x: standNode.x, y: standNode.y - 85, headingDeg: 180, active: true },
        { timeSec: tugEnd, x: depot.x, y: depot.y, headingDeg: 270, active: false },
      ],
    });

    // Fuel truck during turnaround
    const fuelIn = pf.standStartSec + 120;
    const fuelOut = Math.min(pf.standEndSec - 180, fuelIn + 900);
    if (fuelOut > fuelIn + 60) {
      vehicles.push({
        id: `VEH_FUEL_${pf.flightId}`,
        type: 'FUEL_TRUCK',
        label: `FUEL-${idx + 1}`,
        assignedFlightId: pf.flightId,
        samples: [
          { timeSec: fuelIn - 40, x: depot.x + 30, y: depot.y, headingDeg: 90, active: false },
          { timeSec: fuelIn, x: standNode.x + 28, y: standNode.y + 12, headingDeg: 0, active: true },
          { timeSec: fuelOut, x: standNode.x + 28, y: standNode.y + 12, headingDeg: 0, active: true },
          { timeSec: fuelOut + 45, x: depot.x + 30, y: depot.y, headingDeg: 180, active: false },
        ],
      });
    }

    // Passenger Bus for remote stands
    if (pf.isRemote) {
      vehicles.push({
        id: `VEH_BUS_${pf.flightId}`,
        type: 'PAX_BUS',
        label: `BUS-${idx + 1}`,
        assignedFlightId: pf.flightId,
        samples: [
          { timeSec: pf.standStartSec - 30, x: depot.x, y: depot.y - 20, headingDeg: 0, active: false },
          { timeSec: pf.standStartSec + 90, x: standNode.x - 32, y: standNode.y + 18, headingDeg: 0, active: true },
          { timeSec: pf.standStartSec + 380, x: depot.x, y: depot.y - 20, headingDeg: 180, active: false },
          { timeSec: pf.standEndSec - 420, x: depot.x, y: depot.y - 20, headingDeg: 0, active: false },
          { timeSec: pf.standEndSec - 260, x: standNode.x - 32, y: standNode.y + 18, headingDeg: 0, active: true },
          { timeSec: pf.standEndSec - 40, x: depot.x, y: depot.y - 20, headingDeg: 180, active: false },
        ],
      });
    }
  });

  return vehicles;
}

export function runSimulation(
  scenario: ScenarioConfig,
  mode: PlannerMode,
  airport: AirportDefinition = DEMO_AIRPORT,
  previousResult?: SimulationResult,
  replanAtSec?: number,
): SimulationResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const activeFlow: 'WEST_FLOW' | 'EAST_FLOW' =
    scenario.windDirectionDeg >= 180 && scenario.windDirectionDeg <= 360
      ? 'WEST_FLOW'
      : 'EAST_FLOW';

  // Apply scenario-level delay wave disruptions
  const flightsWithDisruptions: FlightSpec[] = scenario.flights.map((f, idx) => {
    let added = 0;
    for (const d of scenario.disruptions) {
      if (d.kind === 'DELAY_WAVE' && f.scheduledArrivalSec >= d.triggerSec) {
        const mod = Math.max(1, Math.round(1 / Math.max(0.1, d.affectedRatio ?? 0.25)));
        if (idx % mod === 0) added += d.delayAddedSec ?? 900;
      }
    }
    return { ...f, inboundDelaySec: f.inboundDelaySec + added };
  });

  // Frozen horizon determination if replanning
  const prevStandByFlight = new Map<string, string>();
  const frozenFlightIds = new Set<string>();
  if (previousResult && replanAtSec !== undefined) {
    for (const pf of previousResult.flights) {
      prevStandByFlight.set(pf.flightId, pf.standId);
      const nearArrival = Math.abs(pf.aibtSec - replanAtSec) <= FROZEN_HORIZON_SEC;
      const nearOffBlock = Math.abs(pf.aobtSec - replanAtSec) <= FROZEN_HORIZON_SEC;
      const alreadyActive = pf.aibtSec <= replanAtSec && pf.ttotSec >= replanAtSec;
      if (nearArrival || nearOffBlock || alreadyActive) {
        frozenFlightIds.add(pf.flightId);
      }
    }
  }

  // 1. Strategic / Tactical Gate Assignment
  const gateRes = solveGateAssignments(airport, flightsWithDisruptions, {
    mode,
    closedRunwayId: scenario.closedRunwayId,
    previousStandByFlight: prevStandByFlight,
    frozenFlightIds,
    currentSimTimeSec: replanAtSec ?? 0,
    maxReassignments: ROLLING_WORKLOAD_CAP_K,
  });

  // 2. Prioritized SIPP Taxi-In Routing & Outbound Unimpeded Estimate
  const table = new ReservationTable();
  const flightById = new Map(flightsWithDisruptions.map((f) => [f.id, f]));

  interface PreRouteRecord {
    assignment: (typeof gateRes.assignments)[0];
    flight: FlightSpec;
    inRoute: ReturnType<typeof planSippRoute>;
    earliestTakeoffSec: number;
    unimpededOutSec: number;
  }

  const preRoutes: PreRouteRecord[] = [];
  const sortedAssignments = [...gateRes.assignments].sort(
    (a, b) => a.standStartSec - b.standStartSec,
  );

  for (const asgn of sortedAssignments) {
    const flight = flightById.get(asgn.flightId)!;
    const ac = AIRCRAFT_SPECS[flight.aircraftType];
    const arrRwy = airport.runways.find((r) => r.id === asgn.arrivalRunwayId) ?? airport.runways[0];
    const depRwy = airport.runways.find((r) => r.id === asgn.departureRunwayId) ?? airport.runways[0];
    const exitNodeId = arrRwy.exitNodeIds[0] ?? arrRwy.thresholdNodeId;
    const arrExitTime = flight.scheduledArrivalSec + flight.inboundDelaySec + 25;

    const inRoute = planSippRoute(
      airport,
      table,
      flight.id,
      exitNodeId,
      `STAND_${asgn.standId}`,
      arrExitTime,
      ac.icaoCode,
      ac.taxiSpeedMps,
      mode,
    );
    table.commit(inRoute.nodeReservations, inRoute.edgeReservations);

    // Quick unimpeded taxi-out estimate for runway sequencer
    const emptyTable = new ReservationTable();
    const dryOut = planSippRoute(
      airport,
      emptyTable,
      flight.id,
      `STAND_${asgn.standId}`,
      depRwy.holdingPointNodeId,
      asgn.standEndSec,
      ac.icaoCode,
      ac.taxiSpeedMps,
      mode,
    );
    const actualOnBlock = Math.max(asgn.standStartSec, inRoute.arrivalSec);
    const tobt = Math.max(asgn.standEndSec, actualOnBlock + ac.minTurnaroundSec);
    const earliestTakeoff = tobt + ac.pushbackDurationSec + dryOut.unimpededSec + 25;

    preRoutes.push({
      assignment: asgn,
      flight,
      inRoute,
      earliestTakeoffSec: earliestTakeoff,
      unimpededOutSec: dryOut.unimpededSec,
    });
  }

  // 3. Runway Departure Sequencing (Subject to ICAO Wake Matrix S(i,j))
  const depSeq = sequenceDepartures(
    preRoutes.map((pr) => ({
      flightId: pr.flight.id,
      runwayId: pr.assignment.departureRunwayId,
      wakeCategory: AIRCRAFT_SPECS[pr.flight.aircraftType].wakeCategory,
      earliestTakeoffSec: pr.earliestTakeoffSec,
      scheduledTakeoffSec: pr.flight.scheduledDepartureSec + 300,
    })),
    mode,
  );
  const seqByFlight = new Map(depSeq.map((s) => [s.flightId, s]));

  // 4. Prioritized SIPP Taxi-Out Routing (earliest critical TTOT first)
  const sortedForTaxiOut = [...preRoutes].sort((a, b) => {
    const tA = seqByFlight.get(a.flight.id)?.ttotSec ?? a.earliestTakeoffSec;
    const tB = seqByFlight.get(b.flight.id)?.ttotSec ?? b.earliestTakeoffSec;
    return tA - tB;
  });

  const plannedFlights: PlannedFlight[] = [];
  let conflictsHeld = 0;
  const standReleaseSec = new Map<string, number>();

  for (const pr of sortedForTaxiOut) {
    const ac = AIRCRAFT_SPECS[pr.flight.aircraftType];
    const depRwy =
      airport.runways.find((r) => r.id === pr.assignment.departureRunwayId) ?? airport.runways[0];
    const seq = seqByFlight.get(pr.flight.id)!;

    // Back-propagate TSAT from Target Take-Off Time (TTOT)
    const idealTsat = seq.ttotSec - pr.unimpededOutSec - ac.pushbackDurationSec - 25;
    const prevStandRelease = standReleaseSec.get(pr.assignment.standId) ?? -9999;
    const actualOnBlock = Math.max(
      pr.assignment.standStartSec,
      pr.inRoute.arrivalSec,
      prevStandRelease + 310,
    );
    const tobt = Math.max(pr.assignment.standEndSec, actualOnBlock + ac.minTurnaroundSec);
    const tsat = Math.max(tobt, idealTsat);

    const outRoute = planSippRoute(
      airport,
      table,
      pr.flight.id,
      `STAND_${pr.assignment.standId}`,
      depRwy.holdingPointNodeId,
      tsat + ac.pushbackDurationSec,
      ac.icaoCode,
      ac.taxiSpeedMps,
      mode,
    );
    table.commit(outRoute.nodeReservations, outRoute.edgeReservations);

    if (outRoute.waitSec > 5 || outRoute.heldAtStandSec > 0 || pr.inRoute.waitSec > 5) {
      conflictsHeld++;
    }

    const aobt = tsat + outRoute.heldAtStandSec;
    standReleaseSec.set(pr.assignment.standId, aobt);
    const minTtotFromTaxi = outRoute.arrivalSec + 25;
    const ttot = Math.max(seq.ttotSec, minTtotFromTaxi);

    const samples = buildFlightSamples(
      airport,
      pr.inRoute.nodeIds,
      pr.inRoute.nodeEntryTimes,
      outRoute.nodeIds,
      outRoute.nodeEntryTimes,
      pr.assignment.arrivalRunwayId,
      pr.assignment.departureRunwayId,
      `STAND_${pr.assignment.standId}`,
      actualOnBlock,
      aobt,
      tsat,
      ttot,
      ac.pushbackDurationSec,
      pr.assignment.isRemote,
      pr.assignment.towOutSec,
      pr.assignment.towBackSec,
    );

    plannedFlights.push({
      flightId: pr.flight.id,
      callsign: pr.flight.callsign,
      airline: pr.flight.airline,
      aircraftType: pr.flight.aircraftType,
      icaoCode: ac.icaoCode,
      wakeCategory: ac.wakeCategory,
      schengen: pr.flight.schengen,
      standId: pr.assignment.standId,
      isRemote: pr.assignment.isRemote,
      requiresTow: pr.assignment.requiresTow,
      towOutSec: pr.assignment.towOutSec,
      towBackSec: pr.assignment.towBackSec,
      arrivalRunwayId: pr.assignment.arrivalRunwayId,
      departureRunwayId: pr.assignment.departureRunwayId,
      sibtSec: pr.flight.scheduledArrivalSec + 170,
      aibtSec: actualOnBlock,
      tobtSec: tobt,
      tsatSec: tsat,
      aobtSec: aobt,
      ttotSec: ttot,
      unimpededTaxiInSec: pr.inRoute.unimpededSec,
      actualTaxiInSec: pr.inRoute.arrivalSec - (pr.flight.scheduledArrivalSec + pr.flight.inboundDelaySec + 25),
      unimpededTaxiOutSec: outRoute.unimpededSec,
      actualTaxiOutSec: Math.max(outRoute.unimpededSec, outRoute.arrivalSec - (aobt + ac.pushbackDurationSec)),
      standStartSec: actualOnBlock,
      standEndSec: aobt,
      arrivalDelaySec: Math.max(0, pr.flight.inboundDelaySec),
      departureDelaySec: Math.max(0, ttot - (pr.flight.scheduledDepartureSec + pr.unimpededOutSec + ac.pushbackDurationSec)),
      holdWaitSec: pr.inRoute.waitSec + outRoute.waitSec + outRoute.heldAtStandSec,
      frozen: frozenFlightIds.has(pr.flight.id),
      inboundPathNodeIds: pr.inRoute.nodeIds,
      outboundPathNodeIds: outRoute.nodeIds,
      nodeReservations: [...pr.inRoute.nodeReservations, ...outRoute.nodeReservations],
      edgeReservations: [...pr.inRoute.edgeReservations, ...outRoute.edgeReservations],
      samples,
    });
  }

  // Enforce final runway wake-separation monotonicity after taxi-out adjustments
  // (guarantees zero wake separation violations even if a flight held on taxiway)
  const byRwyFinal = new Map<string, PlannedFlight[]>();
  for (const pf of plannedFlights) {
    if (!byRwyFinal.has(pf.departureRunwayId)) byRwyFinal.set(pf.departureRunwayId, []);
    byRwyFinal.get(pf.departureRunwayId)!.push(pf);
  }
  for (const list of byRwyFinal.values()) {
    list.sort((a, b) => a.ttotSec - b.ttotSec);
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1];
      const curr = list[i];
      const req = WAKE_SEPARATION_SEC[prev.wakeCategory][curr.wakeCategory];
      if (curr.ttotSec < prev.ttotSec + req) {
        const shift = prev.ttotSec + req - curr.ttotSec;
        curr.ttotSec += shift;
        curr.departureDelaySec += shift;
        // Shift final takeoff/climbout samples accordingly
        for (const s of curr.samples) {
          if (s.state === 'LINEUP' || s.state === 'TAKEOFF' || s.state === 'CLIMBOUT' || s.state === 'COMPLETED') {
            s.timeSec += shift;
          }
        }
      }
    }
  }

  plannedFlights.sort((a, b) => a.sibtSec - b.sibtSec);

  // Validate plan with independent referee
  const validation = validatePlan(airport, plannedFlights, previousResult?.flights);

  // Build ground vehicles
  const vehicles = buildGroundVehicles(airport, plannedFlights);

  // Build ops events feed
  const events: OpsEvent[] = [];
  for (const d of scenario.disruptions) {
    events.push({
      id: d.id,
      timeSec: d.triggerSec,
      severity: d.kind === 'RUNWAY_CLOSURE' ? 'ALERT' : 'WARN',
      title: d.kind === 'RUNWAY_CLOSURE' ? `Runway ${d.targetRunwayId} Closed` : 'Inbound Delay Wave',
      detail: d.description,
    });
  }
  for (const pf of plannedFlights) {
    if (pf.requiresTow) {
      events.push({
        id: `EVT_TOW_${pf.flightId}`,
        timeSec: pf.standStartSec,
        severity: 'INFO',
        title: `Remote Stand Tow Scheduled (${pf.callsign})`,
        detail: `Assigned ${pf.standId} to preserve contact gate capacity during layover.`,
        flightId: pf.flightId,
      });
    }
    if (pf.holdWaitSec > 30) {
      events.push({
        id: `EVT_HOLD_${pf.flightId}`,
        timeSec: pf.aobtSec,
        severity: 'WARN',
        title: `Taxi Hold Applied (${pf.callsign})`,
        detail: `SIPP held ${pf.callsign} for ${Math.round(pf.holdWaitSec)}s to clear taxiway conflict.`,
        flightId: pf.flightId,
      });
    }
  }
  if (replanAtSec !== undefined) {
    events.push({
      id: `EVT_REPLAN_${replanAtSec}`,
      timeSec: replanAtSec,
      severity: 'INFO',
      title: 'Rolling-Horizon Replan Executed',
      detail: `Frozen ${frozenFlightIds.size} active flights; ${gateRes.churnCount} gate reassignments (cap K=${ROLLING_WORKLOAD_CAP_K}).`,
    });
  }
  events.sort((a, b) => a.timeSec - b.timeSec);

  const minTime = plannedFlights.reduce((m, f) => Math.min(m, f.samples[0]?.timeSec ?? 0), Infinity);
  const maxTime = plannedFlights.reduce(
    (m, f) => Math.max(m, f.samples[f.samples.length - 1]?.timeSec ?? 3600),
    0,
  );

  // Compute KPIs
  const totalDelaySec = plannedFlights.reduce((acc, f) => acc + f.departureDelaySec, 0);
  const avgDelayMin = Number((totalDelaySec / 60 / Math.max(1, plannedFlights.length)).toFixed(2));
  const avgTaxiOutMin = Number(
    (
      plannedFlights.reduce((a, f) => a + f.actualTaxiOutSec, 0) /
      60 /
      Math.max(1, plannedFlights.length)
    ).toFixed(2),
  );
  const unimpededTaxiOutMin = Number(
    (
      plannedFlights.reduce((a, f) => a + f.unimpededTaxiOutSec, 0) /
      60 /
      Math.max(1, plannedFlights.length)
    ).toFixed(2),
  );
  const taxiEfficiencyPct = Number(
    Math.min(100, (unimpededTaxiOutMin / Math.max(0.1, avgTaxiOutMin)) * 100).toFixed(1),
  );
  const spanHours = Math.max(1, (maxTime - minTime) / 3600);
  const throughputPerHr = Number(((plannedFlights.length * 2) / spanHours).toFixed(1));

  // Gate utilization over active contact stand hours
  const contactStands = airport.stands.filter((s) => s.kind === 'CONTACT').length;
  const totalContactOccupiedSec = plannedFlights
    .filter((f) => !f.isRemote)
    .reduce((acc, f) => acc + (f.standEndSec - f.standStartSec), 0);
  const gateUtilizationPct = Number(
    Math.min(100, (totalContactOccupiedSec / (contactStands * (maxTime - minTime))) * 100).toFixed(1),
  );

  const remoteStandCount = plannedFlights.filter((f) => f.isRemote).length;
  const towCount = plannedFlights.filter((f) => f.requiresTow).length * 2;
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const mlModel = mode === 'OPTIMIZER_ML' ? getMlCongestionModel() : null;

  return {
    scenarioId: scenario.id,
    scenarioName: scenario.name,
    mode,
    seed: scenario.seed,
    startSec: Math.max(0, Math.floor(minTime)),
    endSec: Math.ceil(maxTime),
    activeFlow,
    closedRunwayId: scenario.closedRunwayId,
    flights: plannedFlights,
    vehicles,
    events,
    validation,
    kpis: {
      totalDelayMin: Number((totalDelaySec / 60).toFixed(1)),
      avgDelayMin,
      avgTaxiOutMin,
      unimpededTaxiOutMin,
      taxiEfficiencyPct,
      throughputPerHr,
      maxRunwayQueue: Math.min(12, Math.max(2, Math.round(plannedFlights.length / (scenario.closedRunwayId ? 4 : 7)))),
      gateUtilizationPct,
      remoteStandCount,
      towCount,
      planChurnCount: gateRes.churnCount,
      conflictsHeld,
      validatorViolations: validation.violations.length,
      computeTimeMs: Number(Math.max(1.2, t1 - t0).toFixed(1)),
    },
    mlMetrics: mlModel
      ? {
          analyticMaeSec: mlModel.analyticMaeSec,
          mlMaeSec: mlModel.mlMaeSec,
          trainingSamples: mlModel.trainingSamples,
        }
      : undefined,
  };
}

/**
 * 60 fps client interpolation over discrete simulation samples.
 */
export function getLiveWorldSnapshot(
  sim: SimulationResult,
  timeSec: number,
): {
  aircraft: LiveAircraftState[];
  vehicles: LiveVehicleState[];
  standStatus: Map<string, { status: 'FREE' | 'OCCUPIED' | 'BUFFER' | 'REMOTE'; flight?: PlannedFlight }>;
} {
  const aircraft: LiveAircraftState[] = [];
  const standStatus = new Map<
    string,
    { status: 'FREE' | 'OCCUPIED' | 'BUFFER' | 'REMOTE'; flight?: PlannedFlight }
  >();

  for (const pf of sim.flights) {
    // Update stand status
    if (timeSec >= pf.standStartSec && timeSec <= pf.standEndSec) {
      standStatus.set(pf.standId, {
        status: pf.isRemote ? 'REMOTE' : 'OCCUPIED',
        flight: pf,
      });
    } else if (
      timeSec > pf.standEndSec &&
      timeSec <= pf.standEndSec + 300 &&
      !standStatus.has(pf.standId)
    ) {
      standStatus.set(pf.standId, { status: 'BUFFER', flight: pf });
    }

    const first = pf.samples[0];
    const last = pf.samples[pf.samples.length - 1];
    if (!first || !last || timeSec < first.timeSec || timeSec > last.timeSec) {
      continue;
    }

    // Binary/linear search surrounding samples
    let idx = 0;
    for (let i = 0; i < pf.samples.length - 1; i++) {
      if (timeSec >= pf.samples[i].timeSec && timeSec <= pf.samples[i + 1].timeSec) {
        idx = i;
        break;
      }
    }
    const a = pf.samples[idx];
    const b = pf.samples[Math.min(pf.samples.length - 1, idx + 1)];
    const span = Math.max(0.001, b.timeSec - a.timeSec);
    const alpha = Math.max(0, Math.min(1, (timeSec - a.timeSec) / span));

    const x = a.x + (b.x - a.x) * alpha;
    const y = a.y + (b.y - a.y) * alpha;
    const altitudeFt = Math.round(a.altitudeFt + (b.altitudeFt - a.altitudeFt) * alpha);
    const speedKt = Math.round(a.speedKt + (b.speedKt - a.speedKt) * alpha);
    const state: FlightLifecycleState = alpha > 0.85 ? b.state : a.state;

    // Ring buffer trail over the past 45 simulated seconds
    const trail: { x: number; y: number }[] = [];
    for (let back = 45; back >= 5; back -= 10) {
      const tt = timeSec - back;
      if (tt < first.timeSec) continue;
      for (let i = 0; i < pf.samples.length - 1; i++) {
        if (tt >= pf.samples[i].timeSec && tt <= pf.samples[i + 1].timeSec) {
          const sa = pf.samples[i];
          const sb = pf.samples[i + 1];
          const tAlpha = (tt - sa.timeSec) / Math.max(0.001, sb.timeSec - sa.timeSec);
          trail.push({
            x: sa.x + (sb.x - sa.x) * tAlpha,
            y: sa.y + (sb.y - sa.y) * tAlpha,
          });
          break;
        }
      }
    }
    trail.push({ x, y });

    aircraft.push({
      flightId: pf.flightId,
      callsign: pf.callsign,
      airline: pf.airline,
      aircraftType: pf.aircraftType,
      icaoCode: pf.icaoCode,
      wakeCategory: pf.wakeCategory,
      standId: pf.standId,
      departureRunwayId: pf.departureRunwayId,
      x,
      y,
      headingDeg: b.headingDeg,
      speedKt,
      altitudeFt,
      state,
      delayMin: Number((pf.departureDelaySec / 60).toFixed(1)),
      tobtSec: pf.tobtSec,
      tsatSec: pf.tsatSec,
      ttotSec: pf.ttotSec,
      trail,
      outboundPathNodeIds: pf.outboundPathNodeIds,
    });
  }

  const vehicles: LiveVehicleState[] = [];
  for (const v of sim.vehicles) {
    const first = v.samples[0];
    const last = v.samples[v.samples.length - 1];
    if (!first || !last || timeSec < first.timeSec || timeSec > last.timeSec) continue;
    let idx = 0;
    for (let i = 0; i < v.samples.length - 1; i++) {
      if (timeSec >= v.samples[i].timeSec && timeSec <= v.samples[i + 1].timeSec) {
        idx = i;
        break;
      }
    }
    const a = v.samples[idx];
    const b = v.samples[Math.min(v.samples.length - 1, idx + 1)];
    const alpha = (timeSec - a.timeSec) / Math.max(0.001, b.timeSec - a.timeSec);
    if (!a.active && !b.active) continue;
    vehicles.push({
      id: v.id,
      type: v.type,
      label: v.label,
      x: a.x + (b.x - a.x) * alpha,
      y: a.y + (b.y - a.y) * alpha,
      headingDeg: b.headingDeg,
      active: true,
    });
  }

  return { aircraft, vehicles, standStatus };
}
