import type {
  FlightLifecycleState,
  LiveAircraftState,
  LiveVehicleState,
  LiveWeatherState,
  LiveWorldSnapshot,
  PlannedFlight,
  SimulationResult,
  WeatherField,
} from './types';

/**
 * Pure presentation reader over Python backend trajectory artifacts.
 * Contains zero routing, scheduling, or geospatial projection logic—all
 * (x, y) and (lat, lon) coordinates originate from Python backend samples.
 */
export function readWorldArtifactsAtTime(
  sim: SimulationResult,
  timeSec: number,
): LiveWorldSnapshot {
  const aircraft: LiveAircraftState[] = [];
  const standStatus = new Map<
    string,
    { status: 'FREE' | 'OCCUPIED' | 'BUFFER' | 'REMOTE'; flight?: PlannedFlight }
  >();

  for (const pf of sim.flights) {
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
    const lat = a.lat + (b.lat - a.lat) * alpha;
    const lon = a.lon + (b.lon - a.lon) * alpha;
    const altitudeFt = Math.round(a.altitudeFt + (b.altitudeFt - a.altitudeFt) * alpha);
    const speedKt = Math.round(a.speedKt + (b.speedKt - a.speedKt) * alpha);
    const state: FlightLifecycleState = alpha > 0.85 ? b.state : a.state;

    const trail: { x: number; y: number; lat: number; lon: number }[] = [];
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
            lat: sa.lat + (sb.lat - sa.lat) * tAlpha,
            lon: sa.lon + (sb.lon - sa.lon) * tAlpha,
          });
          break;
        }
      }
    }
    trail.push({ x, y, lat, lon });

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
      lat,
      lon,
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
    if (!a.active && !b.active) continue;
    const alpha = (timeSec - a.timeSec) / Math.max(0.001, b.timeSec - a.timeSec);
    const isYielding = Boolean(a.yielding || (alpha > 0.7 && b.yielding));
    const yieldToCallsign = a.yieldToCallsign || b.yieldToCallsign;
    vehicles.push({
      id: v.id,
      type: v.type,
      label: v.label,
      assignedFlightId: v.assignedFlightId,
      x: a.x + (b.x - a.x) * alpha,
      y: a.y + (b.y - a.y) * alpha,
      lat: a.lat + (b.lat - a.lat) * alpha,
      lon: a.lon + (b.lon - a.lon) * alpha,
      headingDeg: b.headingDeg,
      active: true,
      ...(isYielding ? { yielding: true, yieldToCallsign } : {}),
    });
  }

  return { aircraft, vehicles, standStatus };
}

const WORLD_W = 2400;
const WORLD_H = 1300;
const WX_MARGIN = 260;

function wrapCoord(val: number, span: number, margin: number): number {
  const min = -margin;
  const max = span + margin;
  const range = max - min;
  return ((((val - min) % range) + range) % range) + min;
}

/**
 * Interpolates backend-supplied weather radar cells and wind vectors at sim time t.
 */
export function sampleWeatherAtTime(
  weather: WeatherField | undefined,
  timeSec: number,
  animPhaseSec = 0,
): LiveWeatherState | null {
  if (!weather) return null;
  const dt = Math.max(0, timeSec - weather.referenceSec);
  const pulsePhase = dt * 0.008 + animPhaseSec * 0.7;

  const cells = weather.cells.map((c) => {
    const rawX = c.x0 + c.driftVx * dt;
    const rawY = c.y0 + c.driftVy * dt;
    const pulse = 1 + Math.sin(pulsePhase + c.phase) * 0.05;
    return {
      id: c.id,
      x: wrapCoord(rawX, WORLD_W, WX_MARGIN),
      y: wrapCoord(rawY, WORLD_H, WX_MARGIN),
      rx: c.rx * pulse,
      ry: c.ry * pulse,
      rotationDeg: c.rotationDeg,
      dbz: c.dbz,
    };
  });

  const windVectors = weather.windVectors.map((w) => {
    const gustWave = Math.sin(pulsePhase * 1.4 + w.phase) * 2.5;
    const dirWave = Math.cos(pulsePhase * 0.9 + w.phase) * 4.5;
    return {
      id: w.id,
      x: w.x,
      y: w.y,
      toDeg: (w.toDeg + dirWave + 360) % 360,
      speedKt: Math.max(3, Number((w.speedKt + gustWave).toFixed(1))),
    };
  });

  return {
    condition: weather.condition,
    label: weather.label,
    windFromDeg: weather.windFromDeg,
    windSpeedKt: weather.windSpeedKt,
    gustKt: weather.gustKt,
    visibilityKm: weather.visibilityKm,
    maxDbz: weather.maxDbz,
    cells,
    windVectors,
  };
}
