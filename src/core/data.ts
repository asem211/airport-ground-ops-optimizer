import type {
  AircraftTypeSpec,
  AirfieldEdge,
  AirfieldNode,
  AirportDefinition,
  FlightSpec,
  IcaoCode,
  ScenarioConfig,
  WakeCategory,
} from './types';

// Sourced aircraft characteristics (ICAO Doc 9157 / Manufacturer ACAP nominal figures)
export const AIRCRAFT_SPECS: Record<string, AircraftTypeSpec> = {
  A320: {
    typeCode: 'A320',
    name: 'Airbus A320neo',
    icaoCode: 'C',
    wakeCategory: 'M',
    wingspanM: 35.8,
    requiredRunwayM: 2100,
    minTurnaroundSec: 2400, // 40 min
    taxiSpeedMps: 10.5, // ~20 kt
    pushbackDurationSec: 180,
  },
  B737: {
    typeCode: 'B737',
    name: 'Boeing 737-800',
    icaoCode: 'C',
    wakeCategory: 'M',
    wingspanM: 35.8,
    requiredRunwayM: 2200,
    minTurnaroundSec: 2400,
    taxiSpeedMps: 10.5,
    pushbackDurationSec: 180,
  },
  A321: {
    typeCode: 'A321',
    name: 'Airbus A321XLR',
    icaoCode: 'C',
    wakeCategory: 'M',
    wingspanM: 35.8,
    requiredRunwayM: 2400,
    minTurnaroundSec: 2700, // 45 min
    taxiSpeedMps: 10.0,
    pushbackDurationSec: 195,
  },
  A330: {
    typeCode: 'A330',
    name: 'Airbus A330-300',
    icaoCode: 'E',
    wakeCategory: 'H',
    wingspanM: 60.3,
    requiredRunwayM: 2750,
    minTurnaroundSec: 4200, // 70 min
    taxiSpeedMps: 9.0,
    pushbackDurationSec: 240,
  },
  B787: {
    typeCode: 'B787',
    name: 'Boeing 787-9',
    icaoCode: 'E',
    wakeCategory: 'H',
    wingspanM: 60.1,
    requiredRunwayM: 2800,
    minTurnaroundSec: 4200,
    taxiSpeedMps: 9.2,
    pushbackDurationSec: 240,
  },
  A380: {
    typeCode: 'A380',
    name: 'Airbus A380-800',
    icaoCode: 'F',
    wakeCategory: 'J',
    wingspanM: 79.8,
    requiredRunwayM: 3200,
    minTurnaroundSec: 5400, // 90 min
    taxiSpeedMps: 8.0,
    pushbackDurationSec: 300,
  },
};

// ICAO Wake Turbulence Departure Separation Matrix S(leader, follower) in integer seconds
export const WAKE_SEPARATION_SEC: Record<WakeCategory, Record<WakeCategory, number>> = {
  J: { J: 120, H: 120, M: 180 },
  H: { J: 96, H: 96, M: 120 },
  M: { J: 72, H: 72, M: 72 },
};

export const CODE_RANK: Record<IcaoCode, number> = { C: 1, E: 2, F: 3 };

export function codeCompatible(aircraft: IcaoCode, maxAllowed: IcaoCode): boolean {
  return CODE_RANK[aircraft] <= CODE_RANK[maxAllowed];
}

// Seeded deterministic PRNG (Mulberry32)
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Demo Airport Graph: 10 contact gates (T1 G1-G6 Schengen, T2 G7-G10 Non-Schengen),
// 4 remote stands (R1-R4), 2 parallel runways (27L/09R 3600m, 27R/09L 2950m),
// one-way taxiway loops, 2 runway crossings, and service-road nodes.
const NODES: AirfieldNode[] = [
  // Airborne segments
  { id: 'AIR_APP_27R', label: 'Final 27R', kind: 'AIR_APPROACH', x: 2380, y: 220, elevationFt: 2800 },
  { id: 'AIR_APP_27L', label: 'Final 27L', kind: 'AIR_APPROACH', x: 2380, y: 1080, elevationFt: 2800 },
  { id: 'AIR_DEP_27R', label: 'Climb 27R', kind: 'AIR_CLIMBOUT', x: 20, y: 220, elevationFt: 2900 },
  { id: 'AIR_DEP_27L', label: 'Climb 27L', kind: 'AIR_CLIMBOUT', x: 20, y: 1080, elevationFt: 2900 },

  // North Runway 27R/09L (y = 220)
  { id: 'RWY_27R_THR', label: '27R THR', kind: 'RWY_ENTRY', x: 2150, y: 220, elevationFt: 1480 },
  { id: 'RWY_27R_EXIT1', label: '27R E1', kind: 'RWY_EXIT', x: 1450, y: 220, elevationFt: 1480 },
  { id: 'RWY_27R_CROSS', label: '27R X1', kind: 'RWY_CROSSING', x: 1100, y: 220, elevationFt: 1480 },
  { id: 'RWY_27R_EXIT2', label: '27R E2', kind: 'RWY_EXIT', x: 700, y: 220, elevationFt: 1480 },
  { id: 'RWY_27R_END', label: '27R END', kind: 'RWY_ENTRY', x: 260, y: 220, elevationFt: 1480 },

  // North Taxiway Bravo (one-way westbound/eastbound split + holding)
  { id: 'HP_27R', label: 'HP 27R', kind: 'HOLD_POINT', x: 2050, y: 340, elevationFt: 1480 },
  { id: 'TWY_B4', label: 'B4', kind: 'TAXI_INT', x: 1450, y: 340, elevationFt: 1480 },
  { id: 'TWY_B3', label: 'B3', kind: 'TAXI_INT', x: 1100, y: 340, elevationFt: 1480 },
  { id: 'TWY_B2', label: 'B2', kind: 'TAXI_INT', x: 700, y: 340, elevationFt: 1480 },
  { id: 'TWY_B1', label: 'B1', kind: 'TAXI_INT', x: 350, y: 340, elevationFt: 1480 },

  // Remote Apron (north of Taxiway Bravo, across Runway 27R crossing X1)
  { id: 'TWY_R_ENTRY', label: 'R Entry', kind: 'TAXI_INT', x: 1100, y: 120, elevationFt: 1480 },
  { id: 'STAND_R1', label: 'R1', kind: 'REMOTE_STAND', x: 880, y: 90, elevationFt: 1480 },
  { id: 'STAND_R2', label: 'R2', kind: 'REMOTE_STAND', x: 1000, y: 90, elevationFt: 1480 },
  { id: 'STAND_R3', label: 'R3', kind: 'REMOTE_STAND', x: 1200, y: 90, elevationFt: 1480 },
  { id: 'STAND_R4', label: 'R4', kind: 'REMOTE_STAND', x: 1320, y: 90, elevationFt: 1480 },

  // Central Apron Taxiway Alpha (North & South lanes for pushback & dual-flow)
  { id: 'TWY_A1', label: 'A1', kind: 'TAXI_INT', x: 350, y: 480, elevationFt: 1480 },
  { id: 'TWY_A2', label: 'A2', kind: 'TAXI_INT', x: 640, y: 480, elevationFt: 1480 },
  { id: 'TWY_A3', label: 'A3', kind: 'TAXI_INT', x: 920, y: 480, elevationFt: 1480 },
  { id: 'TWY_A4', label: 'A4', kind: 'TAXI_INT', x: 1200, y: 480, elevationFt: 1480 },
  { id: 'TWY_A5', label: 'A5', kind: 'TAXI_INT', x: 1520, y: 480, elevationFt: 1480 },
  { id: 'TWY_A6', label: 'A6', kind: 'TAXI_INT', x: 1820, y: 480, elevationFt: 1480 },

  // Terminal 1 Gates (G1-G6, Schengen)
  { id: 'STAND_G1', label: 'G1', kind: 'GATE', x: 460, y: 580, elevationFt: 1480 },
  { id: 'STAND_G2', label: 'G2', kind: 'GATE', x: 610, y: 580, elevationFt: 1480 },
  { id: 'STAND_G3', label: 'G3', kind: 'GATE', x: 760, y: 580, elevationFt: 1480 },
  { id: 'STAND_G4', label: 'G4', kind: 'GATE', x: 910, y: 580, elevationFt: 1480 },
  { id: 'STAND_G5', label: 'G5', kind: 'GATE', x: 1060, y: 580, elevationFt: 1480 },
  { id: 'STAND_G6', label: 'G6', kind: 'GATE', x: 1210, y: 580, elevationFt: 1480 },

  // Terminal 2 Gates (G7-G10, Non-Schengen Wide-body Pier)
  { id: 'STAND_G7', label: 'G7', kind: 'GATE', x: 1420, y: 580, elevationFt: 1480 },
  { id: 'STAND_G8', label: 'G8', kind: 'GATE', x: 1570, y: 580, elevationFt: 1480 },
  { id: 'STAND_G9', label: 'G9', kind: 'GATE', x: 1720, y: 580, elevationFt: 1480 },
  { id: 'STAND_G10', label: 'G10', kind: 'GATE', x: 1870, y: 580, elevationFt: 1480 },

  // South Apron Lane Charlie (connects T1/T2 southwards & toward 27L)
  { id: 'TWY_C1', label: 'C1', kind: 'TAXI_INT', x: 350, y: 760, elevationFt: 1480 },
  { id: 'TWY_C2', label: 'C2', kind: 'TAXI_INT', x: 760, y: 760, elevationFt: 1480 },
  { id: 'TWY_C3', label: 'C3', kind: 'TAXI_INT', x: 1210, y: 760, elevationFt: 1480 },
  { id: 'TWY_C4', label: 'C4', kind: 'TAXI_INT', x: 1570, y: 760, elevationFt: 1480 },
  { id: 'TWY_C5', label: 'C5', kind: 'TAXI_INT', x: 1870, y: 760, elevationFt: 1480 },

  // South Taxiway Delta + Hold 27L
  { id: 'TWY_D1', label: 'D1', kind: 'TAXI_INT', x: 350, y: 940, elevationFt: 1480 },
  { id: 'TWY_D2', label: 'D2', kind: 'TAXI_INT', x: 760, y: 940, elevationFt: 1480 },
  { id: 'TWY_D3', label: 'D3', kind: 'TAXI_INT', x: 1210, y: 940, elevationFt: 1480 },
  { id: 'TWY_D4', label: 'D4', kind: 'TAXI_INT', x: 1570, y: 940, elevationFt: 1480 },
  { id: 'HP_27L', label: 'HP 27L', kind: 'HOLD_POINT', x: 2050, y: 940, elevationFt: 1480 },

  // South Runway 27L/09R (y = 1080)
  { id: 'RWY_27L_THR', label: '27L THR', kind: 'RWY_ENTRY', x: 2150, y: 1080, elevationFt: 1480 },
  { id: 'RWY_27L_EXIT1', label: '27L E1', kind: 'RWY_EXIT', x: 1570, y: 1080, elevationFt: 1480 },
  { id: 'RWY_27L_CROSS', label: '27L X2', kind: 'RWY_CROSSING', x: 1210, y: 1080, elevationFt: 1480 },
  { id: 'RWY_27L_EXIT2', label: '27L E2', kind: 'RWY_EXIT', x: 760, y: 1080, elevationFt: 1480 },
  { id: 'RWY_27L_END', label: '27L END', kind: 'RWY_ENTRY', x: 260, y: 1080, elevationFt: 1480 },

  // Service-road nodes for vehicles
  { id: 'SVC_DEPOT', label: 'GSE Depot', kind: 'SERVICE_NODE', x: 520, y: 710, elevationFt: 1480 },
  { id: 'SVC_T1', label: 'SVC T1', kind: 'SERVICE_NODE', x: 880, y: 690, elevationFt: 1480 },
  { id: 'SVC_T2', label: 'SVC T2', kind: 'SERVICE_NODE', x: 1540, y: 690, elevationFt: 1480 },
];

const NODE_MAP = new Map(NODES.map((n) => [n.id, n]));

function makeEdge(
  id: string,
  from: string,
  to: string,
  options: {
    bidirectional?: boolean;
    maxCode?: IcaoCode;
    speedLimitMps?: number;
    isRunwayCrossing?: boolean;
    isServiceRoad?: boolean;
  } = {},
): AirfieldEdge {
  const a = NODE_MAP.get(from);
  const b = NODE_MAP.get(to);
  if (!a || !b) {
    throw new Error(`Invalid airfield edge ${id}: missing node ${from} -> ${to}`);
  }
  const dist = Math.round(Math.hypot(a.x - b.x, a.y - b.y));
  return {
    id,
    from,
    to,
    lengthM: Math.max(40, dist),
    bidirectional: options.bidirectional ?? true,
    maxCode: options.maxCode ?? 'F',
    speedLimitMps: options.speedLimitMps ?? 11,
    isRunwayCrossing: options.isRunwayCrossing,
    isServiceRoad: options.isServiceRoad,
  };
}

const EDGES: AirfieldEdge[] = [
  // Airborne arrival / climbout corridors
  makeEdge('E_APP_27R', 'AIR_APP_27R', 'RWY_27R_THR', { bidirectional: false, speedLimitMps: 70 }),
  makeEdge('E_APP_27L', 'AIR_APP_27L', 'RWY_27L_THR', { bidirectional: false, speedLimitMps: 70 }),
  makeEdge('E_DEP_27R', 'RWY_27R_END', 'AIR_DEP_27R', { bidirectional: false, speedLimitMps: 75 }),
  makeEdge('E_DEP_27L', 'RWY_27L_END', 'AIR_DEP_27L', { bidirectional: false, speedLimitMps: 75 }),

  // Runway 27R segments
  makeEdge('E_RWY27R_1', 'RWY_27R_THR', 'RWY_27R_EXIT1', { bidirectional: true, speedLimitMps: 45 }),
  makeEdge('E_RWY27R_2', 'RWY_27R_EXIT1', 'RWY_27R_CROSS', { bidirectional: true, speedLimitMps: 45 }),
  makeEdge('E_RWY27R_3', 'RWY_27R_CROSS', 'RWY_27R_EXIT2', { bidirectional: true, speedLimitMps: 45 }),
  makeEdge('E_RWY27R_4', 'RWY_27R_EXIT2', 'RWY_27R_END', { bidirectional: true, speedLimitMps: 45 }),

  // Runway 27L segments
  makeEdge('E_RWY27L_1', 'RWY_27L_THR', 'RWY_27L_EXIT1', { bidirectional: true, speedLimitMps: 45 }),
  makeEdge('E_RWY27L_2', 'RWY_27L_EXIT1', 'RWY_27L_CROSS', { bidirectional: true, speedLimitMps: 45 }),
  makeEdge('E_RWY27L_3', 'RWY_27L_CROSS', 'RWY_27L_EXIT2', { bidirectional: true, speedLimitMps: 45 }),
  makeEdge('E_RWY27L_4', 'RWY_27L_EXIT2', 'RWY_27L_END', { bidirectional: true, speedLimitMps: 45 }),

  // Runway exits & holding entries (27R)
  makeEdge('E_27R_HP', 'HP_27R', 'RWY_27R_THR', { bidirectional: false, speedLimitMps: 9 }),
  makeEdge('E_27R_E1', 'RWY_27R_EXIT1', 'TWY_B4', { bidirectional: false, speedLimitMps: 12 }),
  makeEdge('E_27R_E2', 'RWY_27R_EXIT2', 'TWY_B2', { bidirectional: false, speedLimitMps: 12 }),
  makeEdge('E_27R_END_B1', 'RWY_27R_END', 'TWY_B1', { bidirectional: true, speedLimitMps: 10 }),

  // Runway crossing X1 to Remote Apron
  makeEdge('E_X1_SOUTH', 'TWY_B3', 'RWY_27R_CROSS', { bidirectional: true, isRunwayCrossing: true, speedLimitMps: 8 }),
  makeEdge('E_X1_NORTH', 'RWY_27R_CROSS', 'TWY_R_ENTRY', { bidirectional: true, isRunwayCrossing: true, speedLimitMps: 8 }),
  makeEdge('E_R1', 'TWY_R_ENTRY', 'STAND_R1', { bidirectional: true, maxCode: 'C', speedLimitMps: 6 }),
  makeEdge('E_R2', 'TWY_R_ENTRY', 'STAND_R2', { bidirectional: true, maxCode: 'E', speedLimitMps: 6 }),
  makeEdge('E_R3', 'TWY_R_ENTRY', 'STAND_R3', { bidirectional: true, maxCode: 'F', speedLimitMps: 6 }),
  makeEdge('E_R4', 'TWY_R_ENTRY', 'STAND_R4', { bidirectional: true, maxCode: 'F', speedLimitMps: 6 }),

  // Taxiway Bravo (One-way eastbound toward HP_27R on main stem, plus bypass links)
  makeEdge('E_B1_B2', 'TWY_B1', 'TWY_B2', { bidirectional: true, speedLimitMps: 12 }),
  makeEdge('E_B2_B3', 'TWY_B2', 'TWY_B3', { bidirectional: true, speedLimitMps: 12 }),
  makeEdge('E_B3_B4', 'TWY_B3', 'TWY_B4', { bidirectional: true, speedLimitMps: 12 }),
  makeEdge('E_B4_HP27R', 'TWY_B4', 'HP_27R', { bidirectional: false, speedLimitMps: 12 }),

  // Cross-links Bravo <-> Alpha
  makeEdge('E_B1_A1', 'TWY_B1', 'TWY_A1', { bidirectional: true, speedLimitMps: 10 }),
  makeEdge('E_B2_A2', 'TWY_B2', 'TWY_A2', { bidirectional: true, speedLimitMps: 10 }),
  makeEdge('E_B3_A3', 'TWY_B3', 'TWY_A3', { bidirectional: true, speedLimitMps: 10 }),
  makeEdge('E_B4_A5', 'TWY_B4', 'TWY_A5', { bidirectional: true, speedLimitMps: 10 }),
  makeEdge('E_HP27R_A6', 'TWY_A6', 'HP_27R', { bidirectional: true, speedLimitMps: 11 }),

  // Taxiway Alpha (bidirectional central spine; A2->A3->A4 narrow-width capped to E/F OK)
  makeEdge('E_A1_A2', 'TWY_A1', 'TWY_A2', { bidirectional: true, speedLimitMps: 10 }),
  makeEdge('E_A2_A3', 'TWY_A2', 'TWY_A3', { bidirectional: true, speedLimitMps: 10 }),
  makeEdge('E_A3_A4', 'TWY_A3', 'TWY_A4', { bidirectional: true, speedLimitMps: 10 }),
  makeEdge('E_A4_A5', 'TWY_A4', 'TWY_A5', { bidirectional: true, speedLimitMps: 10 }),
  makeEdge('E_A5_A6', 'TWY_A5', 'TWY_A6', { bidirectional: true, speedLimitMps: 10 }),

  // Terminal 1 Gates (G1-G6) connected to Alpha
  makeEdge('E_G1_A1', 'TWY_A1', 'STAND_G1', { bidirectional: true, maxCode: 'C', speedLimitMps: 5 }),
  makeEdge('E_G2_A2', 'TWY_A2', 'STAND_G2', { bidirectional: true, maxCode: 'C', speedLimitMps: 5 }),
  makeEdge('E_G3_A2', 'TWY_A2', 'STAND_G3', { bidirectional: true, maxCode: 'E', speedLimitMps: 5 }),
  makeEdge('E_G4_A3', 'TWY_A3', 'STAND_G4', { bidirectional: true, maxCode: 'E', speedLimitMps: 5 }),
  makeEdge('E_G5_A3', 'TWY_A3', 'STAND_G5', { bidirectional: true, maxCode: 'E', speedLimitMps: 5 }),
  makeEdge('E_G6_A4', 'TWY_A4', 'STAND_G6', { bidirectional: true, maxCode: 'C', speedLimitMps: 5 }),

  // Terminal 2 Gates (G7-G10) connected to Alpha
  makeEdge('E_G7_A5', 'TWY_A5', 'STAND_G7', { bidirectional: true, maxCode: 'E', speedLimitMps: 5 }),
  makeEdge('E_G8_A5', 'TWY_A5', 'STAND_G8', { bidirectional: true, maxCode: 'F', speedLimitMps: 5 }),
  makeEdge('E_G9_A6', 'TWY_A6', 'STAND_G9', { bidirectional: true, maxCode: 'E', speedLimitMps: 5 }),
  makeEdge('E_G10_A6', 'TWY_A6', 'STAND_G10', { bidirectional: true, maxCode: 'F', speedLimitMps: 5 }),

  // Links Alpha <-> Charlie (around terminals)
  makeEdge('E_A1_C1', 'TWY_A1', 'TWY_C1', { bidirectional: true, speedLimitMps: 10 }),
  makeEdge('E_A6_C5', 'TWY_A6', 'TWY_C5', { bidirectional: true, speedLimitMps: 10 }),

  // Taxiway Charlie (One-way eastbound bypass + westbound return via Delta)
  makeEdge('E_C1_C2', 'TWY_C1', 'TWY_C2', { bidirectional: true, speedLimitMps: 11 }),
  makeEdge('E_C2_C3', 'TWY_C2', 'TWY_C3', { bidirectional: true, speedLimitMps: 11 }),
  makeEdge('E_C3_C4', 'TWY_C3', 'TWY_C4', { bidirectional: true, speedLimitMps: 11 }),
  makeEdge('E_C4_C5', 'TWY_C4', 'TWY_C5', { bidirectional: true, speedLimitMps: 11 }),

  // Cross-links Charlie <-> Delta
  makeEdge('E_C1_D1', 'TWY_C1', 'TWY_D1', { bidirectional: true, speedLimitMps: 10 }),
  makeEdge('E_C2_D2', 'TWY_C2', 'TWY_D2', { bidirectional: true, speedLimitMps: 10 }),
  makeEdge('E_C3_D3', 'TWY_C3', 'TWY_D3', { bidirectional: true, speedLimitMps: 10 }),
  makeEdge('E_C4_D4', 'TWY_C4', 'TWY_D4', { bidirectional: true, speedLimitMps: 10 }),
  makeEdge('E_C5_HP27L', 'TWY_C5', 'HP_27L', { bidirectional: true, speedLimitMps: 11 }),

  // Taxiway Delta -> HP 27L
  makeEdge('E_D1_D2', 'TWY_D1', 'TWY_D2', { bidirectional: true, speedLimitMps: 12 }),
  makeEdge('E_D2_D3', 'TWY_D2', 'TWY_D3', { bidirectional: true, speedLimitMps: 12 }),
  makeEdge('E_D3_D4', 'TWY_D3', 'TWY_D4', { bidirectional: true, speedLimitMps: 12 }),
  makeEdge('E_D4_HP27L', 'TWY_D4', 'HP_27L', { bidirectional: false, speedLimitMps: 12 }),

  // Runway 27L exits & holding entry
  makeEdge('E_27L_HP', 'HP_27L', 'RWY_27L_THR', { bidirectional: false, speedLimitMps: 9 }),
  makeEdge('E_27L_E1', 'RWY_27L_EXIT1', 'TWY_D4', { bidirectional: false, speedLimitMps: 12 }),
  makeEdge('E_27L_E2', 'RWY_27L_EXIT2', 'TWY_D2', { bidirectional: false, speedLimitMps: 12 }),
  makeEdge('E_27L_X2', 'RWY_27L_CROSS', 'TWY_D3', { bidirectional: true, isRunwayCrossing: true, speedLimitMps: 8 }),
  makeEdge('E_27L_END_D1', 'RWY_27L_END', 'TWY_D1', { bidirectional: true, speedLimitMps: 10 }),
];

export const DEMO_AIRPORT: AirportDefinition = {
  id: 'eddm_sim',
  name: 'Munich-North Regional Hub (Demo)',
  iata: 'MUC-SIM',
  fieldElevationFt: 1480,
  nodes: NODES,
  edges: EDGES,
  stands: [
    {
      id: 'G1',
      nodeId: 'STAND_G1',
      label: 'Gate G1',
      kind: 'CONTACT',
      terminal: 'T1',
      schengen: true,
      maxCode: 'C',
      neighborIds: ['G2'],
      preferredAirlines: ['DLH', 'EWG'],
      busTimeSec: 0,
      towTimeSec: 0,
    },
    {
      id: 'G2',
      nodeId: 'STAND_G2',
      label: 'Gate G2',
      kind: 'CONTACT',
      terminal: 'T1',
      schengen: true,
      maxCode: 'C',
      neighborIds: ['G1', 'G3'],
      preferredAirlines: ['DLH', 'AUA'],
      busTimeSec: 0,
      towTimeSec: 0,
    },
    {
      id: 'G3',
      nodeId: 'STAND_G3',
      label: 'Gate G3',
      kind: 'CONTACT',
      terminal: 'T1',
      schengen: true,
      maxCode: 'E',
      neighborIds: ['G2', 'G4'],
      preferredAirlines: ['DLH', 'AFR'],
      busTimeSec: 0,
      towTimeSec: 0,
    },
    {
      id: 'G4',
      nodeId: 'STAND_G4',
      label: 'Gate G4',
      kind: 'CONTACT',
      terminal: 'T1',
      schengen: true,
      maxCode: 'E',
      neighborIds: ['G3', 'G5'],
      preferredAirlines: ['DLH', 'KLM'],
      busTimeSec: 0,
      towTimeSec: 0,
    },
    {
      id: 'G5',
      nodeId: 'STAND_G5',
      label: 'Gate G5',
      kind: 'CONTACT',
      terminal: 'T1',
      schengen: true,
      maxCode: 'E',
      neighborIds: ['G4', 'G6'],
      preferredAirlines: ['DLH', 'SWR'],
      busTimeSec: 0,
      towTimeSec: 0,
    },
    {
      id: 'G6',
      nodeId: 'STAND_G6',
      label: 'Gate G6',
      kind: 'CONTACT',
      terminal: 'T1',
      schengen: true,
      maxCode: 'C',
      neighborIds: ['G5'],
      preferredAirlines: ['EWG', 'RYR'],
      busTimeSec: 0,
      towTimeSec: 0,
    },
    {
      id: 'G7',
      nodeId: 'STAND_G7',
      label: 'Gate G7',
      kind: 'CONTACT',
      terminal: 'T2',
      schengen: false,
      maxCode: 'E',
      neighborIds: ['G8'],
      preferredAirlines: ['BAW', 'UAL'],
      busTimeSec: 0,
      towTimeSec: 0,
    },
    {
      id: 'G8',
      nodeId: 'STAND_G8',
      label: 'Gate G8',
      kind: 'CONTACT',
      terminal: 'T2',
      schengen: false,
      maxCode: 'F',
      neighborIds: ['G7', 'G9'],
      preferredAirlines: ['UAE', 'DLH'],
      busTimeSec: 0,
      towTimeSec: 0,
    },
    {
      id: 'G9',
      nodeId: 'STAND_G9',
      label: 'Gate G9',
      kind: 'CONTACT',
      terminal: 'T2',
      schengen: false,
      maxCode: 'E',
      neighborIds: ['G8', 'G10'],
      preferredAirlines: ['UAL', 'BAW'],
      busTimeSec: 0,
      towTimeSec: 0,
    },
    {
      id: 'G10',
      nodeId: 'STAND_G10',
      label: 'Gate G10',
      kind: 'CONTACT',
      terminal: 'T2',
      schengen: false,
      maxCode: 'F',
      neighborIds: ['G9'],
      preferredAirlines: ['UAE', 'SIA'],
      busTimeSec: 0,
      towTimeSec: 0,
    },
    {
      id: 'R1',
      nodeId: 'STAND_R1',
      label: 'Remote R1',
      kind: 'REMOTE',
      terminal: 'REMOTE',
      schengen: true,
      maxCode: 'C',
      neighborIds: [],
      preferredAirlines: [],
      busTimeSec: 420,
      towTimeSec: 360,
    },
    {
      id: 'R2',
      nodeId: 'STAND_R2',
      label: 'Remote R2',
      kind: 'REMOTE',
      terminal: 'REMOTE',
      schengen: true,
      maxCode: 'E',
      neighborIds: [],
      preferredAirlines: [],
      busTimeSec: 420,
      towTimeSec: 360,
    },
    {
      id: 'R3',
      nodeId: 'STAND_R3',
      label: 'Remote R3',
      kind: 'REMOTE',
      terminal: 'REMOTE',
      schengen: false,
      maxCode: 'F',
      neighborIds: [],
      preferredAirlines: [],
      busTimeSec: 480,
      towTimeSec: 420,
    },
    {
      id: 'R4',
      nodeId: 'STAND_R4',
      label: 'Remote R4',
      kind: 'REMOTE',
      terminal: 'REMOTE',
      schengen: false,
      maxCode: 'F',
      neighborIds: [],
      preferredAirlines: [],
      busTimeSec: 480,
      towTimeSec: 420,
    },
  ],
  runways: [
    {
      id: '27R',
      name: 'RWY 27R / 09L',
      lengthM: 2950,
      thresholdNodeId: 'RWY_27R_THR',
      holdingPointNodeId: 'HP_27R',
      exitNodeIds: ['RWY_27R_EXIT1', 'RWY_27R_EXIT2'],
      crossingNodeIds: ['RWY_27R_CROSS'],
      approachNodeId: 'AIR_APP_27R',
      climboutNodeId: 'AIR_DEP_27R',
      headingDeg: 270,
      yMeters: 220,
    },
    {
      id: '27L',
      name: 'RWY 27L / 09R',
      lengthM: 3600,
      thresholdNodeId: 'RWY_27L_THR',
      holdingPointNodeId: 'HP_27L',
      exitNodeIds: ['RWY_27L_EXIT1', 'RWY_27L_EXIT2'],
      crossingNodeIds: ['RWY_27L_CROSS'],
      approachNodeId: 'AIR_APP_27L',
      climboutNodeId: 'AIR_DEP_27L',
      headingDeg: 270,
      yMeters: 1080,
    },
  ],
};

// Graph integrity validation (M0 Acceptance Test)
export function validateAirportGraph(airport: AirportDefinition): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  const nodeIds = new Set(airport.nodes.map((n) => n.id));
  const adj = new Map<string, string[]>();
  for (const n of airport.nodes) {
    if (!n.kind.startsWith('AIR_')) adj.set(n.id, []);
  }
  for (const e of airport.edges) {
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to)) {
      errors.push(`Edge ${e.id} references unknown node.`);
      continue;
    }
    const fromNode = airport.nodes.find((n) => n.id === e.from)!;
    const toNode = airport.nodes.find((n) => n.id === e.to)!;
    if (!fromNode.kind.startsWith('AIR_') && !toNode.kind.startsWith('AIR_')) {
      adj.get(e.from)?.push(e.to);
      if (e.bidirectional) adj.get(e.to)?.push(e.from);
    }
  }

  // BFS from every stand to verify every stand can reach all runway holding points
  for (const stand of airport.stands) {
    const visited = new Set<string>([stand.nodeId]);
    const q = [stand.nodeId];
    while (q.length > 0) {
      const curr = q.shift()!;
      for (const nxt of adj.get(curr) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          q.push(nxt);
        }
      }
    }
    for (const rwy of airport.runways) {
      if (!visited.has(rwy.holdingPointNodeId)) {
        errors.push(`Stand ${stand.id} cannot reach runway ${rwy.id} holding point ${rwy.holdingPointNodeId}.`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

// Dijkstra shortest-path taxi-time matrix (stand <-> node)
export interface PathResult {
  nodeIds: string[];
  edgeIds: string[];
  travelSec: number;
  distanceM: number;
}

export function shortestTaxiPath(
  airport: AirportDefinition,
  startNodeId: string,
  goalNodeId: string,
  icaoCode: IcaoCode,
  speedOverrideMps?: number,
): PathResult | null {
  if (startNodeId === goalNodeId) {
    return { nodeIds: [startNodeId], edgeIds: [], travelSec: 0, distanceM: 0 };
  }
  const adj = new Map<string, { to: string; edge: AirfieldEdge; sec: number }[]>();
  for (const e of airport.edges) {
    if (!codeCompatible(icaoCode, e.maxCode)) continue;
    const spd = Math.min(e.speedLimitMps, speedOverrideMps ?? e.speedLimitMps);
    const sec = Math.max(5, Math.round(e.lengthM / Math.max(2, spd)));
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from)!.push({ to: e.to, edge: e, sec });
    if (e.bidirectional) {
      if (!adj.has(e.to)) adj.set(e.to, []);
      adj.get(e.to)!.push({ to: e.from, edge: e, sec });
    }
  }

  const dist = new Map<string, number>([[startNodeId, 0]]);
  const prev = new Map<string, { node: string; edge: AirfieldEdge }>();
  const unvisited = new Set<string>(airport.nodes.map((n) => n.id));

  while (unvisited.size > 0) {
    let bestNode: string | null = null;
    let bestDist = Infinity;
    for (const u of unvisited) {
      const d = dist.get(u) ?? Infinity;
      if (d < bestDist) {
        bestDist = d;
        bestNode = u;
      }
    }
    if (!bestNode || bestDist === Infinity) break;
    if (bestNode === goalNodeId) break;
    unvisited.delete(bestNode);

    for (const step of adj.get(bestNode) ?? []) {
      if (!unvisited.has(step.to)) continue;
      const alt = bestDist + step.sec;
      if (alt < (dist.get(step.to) ?? Infinity)) {
        dist.set(step.to, alt);
        prev.set(step.to, { node: bestNode, edge: step.edge });
      }
    }
  }

  if (!prev.has(goalNodeId)) return null;
  const nodeIds: string[] = [];
  const edgeIds: string[] = [];
  let distanceM = 0;
  let curr: string | undefined = goalNodeId;
  while (curr && curr !== startNodeId) {
    nodeIds.unshift(curr);
    const p = prev.get(curr);
    if (!p) break;
    edgeIds.unshift(p.edge.id);
    distanceM += p.edge.lengthM;
    curr = p.node;
  }
  nodeIds.unshift(startNodeId);

  return {
    nodeIds,
    edgeIds,
    travelSec: dist.get(goalNodeId) ?? 0,
    distanceM,
  };
}

export function generateFlightsForPreset(
  presetId: string,
  seed: number,
  flightCount: number,
  delayRatePct: number,
): FlightSpec[] {
  const rng = createRng(seed);
  const airlinesSchengen = ['DLH', 'EWG', 'AFR', 'KLM', 'AUA', 'SWR'];
  const airlinesLongHaul = ['DLH', 'BAW', 'UAL', 'UAE', 'SIA'];
  const narrowTypes = ['A320', 'B737', 'A321'];
  const wideTypes = ['A330', 'B787', 'A380'];

  const flights: FlightSpec[] = [];
  const baseHorizonSec = presetId === 'overnight_towing' ? 36000 : 10800; // 10h overnight vs 3h bank

  for (let i = 0; i < flightCount; i++) {
    const isLongHaul = rng() < (presetId === 'peak_bank' ? 0.34 : 0.25);
    const schengen = !isLongHaul && rng() < 0.78;
    const airlinePool = schengen ? airlinesSchengen : airlinesLongHaul;
    const airline = airlinePool[Math.floor(rng() * airlinePool.length)];
    let aircraftType = isLongHaul
      ? wideTypes[rng() < 0.16 ? 2 : Math.floor(rng() * 2)]
      : narrowTypes[Math.floor(rng() * narrowTypes.length)];
    if (aircraftType === 'A380' && !['UAE', 'DLH', 'SIA'].includes(airline)) {
      aircraftType = 'B787';
    }
    const spec = AIRCRAFT_SPECS[aircraftType];

    // Bank clustering for peak/storm scenarios
    let arrTime: number;
    if (presetId === 'peak_bank' || presetId === 'storm_bank') {
      const wave = i % 3;
      const waveCenter = 900 + wave * 2800;
      arrTime = Math.max(120, Math.round(waveCenter + (rng() - 0.5) * 1400));
    } else {
      arrTime = Math.round(180 + (i / Math.max(1, flightCount - 1)) * (baseHorizonSec * 0.65) + (rng() - 0.5) * 300);
    }

    const isOvernight = presetId === 'overnight_towing' && i % 4 === 0;
    const slackSec = isOvernight
      ? 14400 + Math.round(rng() * 7200) // 4 to 6 hour layover
      : Math.round(420 + rng() * 900);
    const depTime = arrTime + spec.minTurnaroundSec + slackSec;

    // Long-tailed stochastic inbound delay
    let inboundDelaySec = 0;
    if (rng() * 100 < delayRatePct) {
      const tail = Math.pow(rng(), 2);
      inboundDelaySec = Math.round(240 + tail * (presetId === 'storm_bank' ? 2400 : 1200));
    }

    flights.push({
      id: `FLT_${String(i + 1).padStart(3, '0')}`,
      callsign: `${airline}${104 + i * 3}`,
      airline,
      aircraftType,
      schengen,
      isOvernightLayover: isOvernight,
      scheduledArrivalSec: arrTime,
      scheduledDepartureSec: depTime,
      inboundDelaySec,
    });
  }

  return flights.sort((a, b) => a.scheduledArrivalSec - b.scheduledArrivalSec);
}

export interface ScenarioPresetMeta {
  id: string;
  name: string;
  description: string;
  defaultSeed: number;
  windDirectionDeg: number;
  flightCount: number;
  delayRatePct: number;
  closedRunwayId: string;
}

export const SCENARIO_PRESETS: ScenarioPresetMeta[] = [
  {
    id: 'normal_day',
    name: 'Normal Hub Operations',
    description: 'Balanced 24-flight arrival and departure stream with minor stochastic inbound variance.',
    defaultSeed: 101,
    windDirectionDeg: 270,
    flightCount: 24,
    delayRatePct: 12,
    closedRunwayId: '',
  },
  {
    id: 'peak_bank',
    name: 'Peak Hub Bank',
    description: 'High-density 36-flight connecting waves creating stand neighbor caps and wake-vortex queues.',
    defaultSeed: 204,
    windDirectionDeg: 265,
    flightCount: 36,
    delayRatePct: 18,
    closedRunwayId: '',
  },
  {
    id: 'storm_bank',
    name: 'Storm Bank Cascading Delays',
    description: '36 flights with severe long-tailed inbound delays triggering rolling-horizon replanning.',
    defaultSeed: 309,
    windDirectionDeg: 280,
    flightCount: 36,
    delayRatePct: 42,
    closedRunwayId: '',
  },
  {
    id: 'runway_closure',
    name: 'Single-Runway Closure (27R)',
    description: 'Runway 27R closed mid-bank forcing single-runway arrival/departure interleaving on 27L.',
    defaultSeed: 415,
    windDirectionDeg: 275,
    flightCount: 28,
    delayRatePct: 20,
    closedRunwayId: '27R',
  },
  {
    id: 'overnight_towing',
    name: 'Overnight Layover & Remote Tow',
    description: 'Multi-hour layovers where optimizer schedules remote-stand tow-outs to free contact gates.',
    defaultSeed: 522,
    windDirectionDeg: 260,
    flightCount: 24,
    delayRatePct: 10,
    closedRunwayId: '',
  },
];

export function buildScenarioConfig(
  presetId: string,
  overrides: Partial<Pick<ScenarioConfig, 'seed' | 'windDirectionDeg' | 'flightCount' | 'delayRatePct' | 'closedRunwayId' | 'name' | 'description'>> = {},
): ScenarioConfig {
  const preset = SCENARIO_PRESETS.find((p) => p.id === presetId) ?? SCENARIO_PRESETS[0];
  const seed = overrides.seed ?? preset.defaultSeed;
  const flightCount = overrides.flightCount ?? preset.flightCount;
  const delayRatePct = overrides.delayRatePct ?? preset.delayRatePct;
  const closedRunwayId = overrides.closedRunwayId ?? preset.closedRunwayId;
  const windDirectionDeg = overrides.windDirectionDeg ?? preset.windDirectionDeg;

  const flights = generateFlightsForPreset(preset.id, seed, flightCount, delayRatePct);
  const disruptions: ScenarioConfig['disruptions'] = [];

  if (closedRunwayId) {
    disruptions.push({
      id: `DIS_RWY_${closedRunwayId}`,
      kind: 'RUNWAY_CLOSURE',
      triggerSec: 1200,
      durationSec: 4200,
      targetRunwayId: closedRunwayId,
      description: `Runway ${closedRunwayId} closed for FOD/weather inspection (20m - 90m).`,
    });
  }
  if (preset.id === 'storm_bank') {
    disruptions.push({
      id: 'DIS_STORM_WAVE',
      kind: 'DELAY_WAVE',
      triggerSec: 1800,
      durationSec: 3600,
      delayAddedSec: 1200,
      affectedRatio: 0.25,
      description: 'Convective cell arrival holding wave (+20m on 25% of inbound bank).',
    });
  }

  return {
    id: preset.id,
    name: overrides.name ?? preset.name,
    description: overrides.description ?? preset.description,
    seed,
    windDirectionDeg,
    flightCount,
    delayRatePct,
    closedRunwayId,
    flights,
    disruptions,
  };
}
