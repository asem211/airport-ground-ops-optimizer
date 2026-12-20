import test from 'node:test';
import assert from 'node:assert/strict';
import { readWorldArtifactsAtTime, sampleWeatherAtTime } from './artifactReader';
import type { SimulationResult } from './types';

test('artifactReader interpolates backend WGS84 & conformal XY samples accurately', () => {
  const mockSim: SimulationResult = {
    scenarioId: 'test',
    scenarioName: 'Test',
    airportId: 'eddm',
    mode: 'OPTIMIZER',
    seed: 1,
    startSec: 0,
    endSec: 1200,
    activeFlow: 'WEST_FLOW',
    closedRunwayId: '',
    flights: [
      {
        flightId: 'F1',
        callsign: 'DLH101',
        airline: 'DLH',
        aircraftType: 'A320',
        icaoCode: 'C',
        wakeCategory: 'M',
        schengen: true,
        standId: 'G1',
        isRemote: false,
        requiresTow: false,
        towOutSec: null,
        towBackSec: null,
        arrivalRunwayId: '26R',
        departureRunwayId: '26L',
        sibtSec: 100,
        aibtSec: 100,
        tobtSec: 600,
        tsatSec: 600,
        aobtSec: 600,
        ttotSec: 900,
        unimpededTaxiInSec: 180,
        actualTaxiInSec: 180,
        unimpededTaxiOutSec: 220,
        actualTaxiOutSec: 220,
        standStartSec: 200,
        standEndSec: 500,
        arrivalDelaySec: 0,
        departureDelaySec: 0,
        holdWaitSec: 0,
        frozen: true,
        inboundPathNodeIds: ['RWY_26R_E1', 'STAND_G1'],
        outboundPathNodeIds: ['STAND_G1', 'HP_26L'],
        nodeReservations: [],
        edgeReservations: [],
        samples: [
          {
            timeSec: 100,
            nodeId: 'RWY_26R_E1',
            x: 1000,
            y: 500,
            lat: 48.35,
            lon: 11.78,
            altitudeFt: 1486,
            speedKt: 20,
            headingDeg: 180,
            state: 'TAXI_IN',
          },
          {
            timeSec: 200,
            nodeId: 'STAND_G1',
            x: 1200,
            y: 600,
            lat: 48.36,
            lon: 11.8,
            altitudeFt: 1486,
            speedKt: 0,
            headingDeg: 180,
            state: 'ON_BLOCK',
          },
        ],
      },
    ],
    vehicles: [
      {
        id: 'V1',
        type: 'FUEL_TRUCK',
        label: 'FUEL-1',
        assignedFlightId: 'F1',
        samples: [
          { timeSec: 100, x: 900, y: 400, lat: 48.34, lon: 11.77, headingDeg: 90, active: true, yielding: true, yieldToCallsign: 'DLH101' },
          { timeSec: 200, x: 1100, y: 500, lat: 48.35, lon: 11.79, headingDeg: 90, active: true, yielding: true, yieldToCallsign: 'DLH101' },
        ],
      },
    ],
    events: [],
    validation: { valid: true, violations: [], checks: [] },
    kpis: {
      totalDelayMin: 0,
      avgDelayMin: 0,
      avgTaxiOutMin: 3.7,
      unimpededTaxiOutMin: 3.7,
      taxiEfficiencyPct: 100,
      throughputPerHr: 12,
      maxRunwayQueue: 1,
      gateUtilizationPct: 10,
      remoteStandCount: 0,
      towCount: 0,
      planChurnCount: 0,
      conflictsHeld: 0,
      validatorViolations: 0,
      computeTimeMs: 4,
    },
    mlMetrics: null,
  };

  const snap = readWorldArtifactsAtTime(mockSim, 150);
  assert.equal(snap.aircraft.length, 1);
  assert.equal(snap.aircraft[0].x, 1100);
  assert.equal(snap.aircraft[0].y, 550);
  assert.ok(Math.abs(snap.aircraft[0].lat - 48.355) < 1e-6);
  assert.ok(Math.abs(snap.aircraft[0].lon - 11.79) < 1e-6);
  assert.equal(snap.vehicles.length, 1);
  assert.equal(snap.vehicles[0].x, 1000);
  assert.equal(snap.vehicles[0].yielding, true);
  assert.equal(snap.vehicles[0].yieldToCallsign, 'DLH101');

  const standOccupied = readWorldArtifactsAtTime(mockSim, 300);
  assert.equal(standOccupied.standStatus.get('G1')?.status, 'OCCUPIED');
  const standBuffer = readWorldArtifactsAtTime(mockSim, 600);
  assert.equal(standBuffer.standStatus.get('G1')?.status, 'BUFFER');
});

test('sampleWeatherAtTime drifts precipitation cells and modulates wind vectors', () => {
  const weather = {
    condition: 'CONVECTIVE_STORM' as const,
    label: 'Convective Rain Band',
    referenceSec: 100,
    windFromDeg: 270,
    windSpeedKt: 24,
    gustKt: 36,
    visibilityKm: 3.2,
    maxDbz: 54,
    cells: [
      {
        id: 'C1',
        x0: 800,
        y0: 500,
        rx: 200,
        ry: 120,
        rotationDeg: 20,
        dbz: 54,
        driftVx: 2.0,
        driftVy: 0.0,
        phase: 0,
      },
    ],
    windVectors: [
      { id: 'W1', x: 600, y: 400, fromDeg: 270, toDeg: 90, speedKt: 24, phase: 0 },
    ],
  };

  const t0 = sampleWeatherAtTime(weather, 100);
  const t1 = sampleWeatherAtTime(weather, 200);
  assert.ok(t0 && t1);
  assert.equal(t0.cells[0].x, 800);
  assert.equal(t1.cells[0].x, 1000);
  assert.equal(t1.maxDbz, 54);
  assert.ok(t1.windVectors[0].speedKt > 0);
  assert.ok(t1.windVectors[0].toDeg >= 0 && t1.windVectors[0].toDeg < 360);
});
