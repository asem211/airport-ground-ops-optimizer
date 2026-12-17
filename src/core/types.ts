export type IcaoCode = 'C' | 'E' | 'F';
export type WakeCategory = 'M' | 'H' | 'J';

export type PlannerMode = 'B0_NAIVE' | 'B1_HEURISTIC' | 'OPTIMIZER' | 'OPTIMIZER_ML';

export type FlightLifecycleState =
  | 'SCHEDULED'
  | 'AIRBORNE_APPROACH'
  | 'LANDED'
  | 'TAXI_IN'
  | 'ON_BLOCK'
  | 'TURNAROUND'
  | 'READY'
  | 'PUSHBACK'
  | 'TAXI_OUT'
  | 'HOLDING'
  | 'LINEUP'
  | 'TAKEOFF'
  | 'CLIMBOUT'
  | 'COMPLETED';

export type VehicleType = 'PUSHBACK_TUG' | 'TOW_TUG' | 'FUEL_TRUCK' | 'PAX_BUS' | 'FOLLOW_ME';

export interface AircraftTypeSpec {
  typeCode: string;
  name: string;
  icaoCode: IcaoCode;
  wakeCategory: WakeCategory;
  wingspanM: number;
  requiredRunwayM: number;
  minTurnaroundSec: number;
  taxiSpeedMps: number;
  pushbackDurationSec: number;
}

export type NodeKind =
  | 'GATE'
  | 'REMOTE_STAND'
  | 'TAXI_INT'
  | 'HOLD_POINT'
  | 'RWY_ENTRY'
  | 'RWY_EXIT'
  | 'RWY_CROSSING'
  | 'SERVICE_NODE'
  | 'AIR_APPROACH'
  | 'AIR_CLIMBOUT';

export interface AirfieldNode {
  id: string;
  label: string;
  kind: NodeKind;
  x: number; // Airfield meters X (0..2400)
  y: number; // Airfield meters Y (0..1300)
  elevationFt: number;
}

export interface AirfieldEdge {
  id: string;
  from: string;
  to: string;
  lengthM: number;
  bidirectional: boolean;
  maxCode: IcaoCode;
  speedLimitMps: number;
  isRunwayCrossing?: boolean;
  isServiceRoad?: boolean;
}

export interface StandSpec {
  id: string;
  nodeId: string;
  label: string;
  kind: 'CONTACT' | 'REMOTE';
  terminal: 'T1' | 'T2' | 'REMOTE';
  schengen: boolean;
  maxCode: IcaoCode;
  neighborIds: string[]; // Adjacent stands capped to code C when wide-body parked
  preferredAirlines: string[];
  busTimeSec: number;
  towTimeSec: number;
}

export interface RunwaySpec {
  id: string;
  name: string;
  lengthM: number;
  thresholdNodeId: string;
  holdingPointNodeId: string;
  exitNodeIds: string[];
  crossingNodeIds: string[];
  approachNodeId: string;
  climboutNodeId: string;
  headingDeg: number;
  yMeters: number;
}

export interface AirportDefinition {
  id: string;
  name: string;
  iata: string;
  fieldElevationFt: number;
  nodes: AirfieldNode[];
  edges: AirfieldEdge[];
  stands: StandSpec[];
  runways: RunwaySpec[];
}

export interface FlightSpec {
  id: string;
  callsign: string;
  airline: string;
  aircraftType: string;
  schengen: boolean;
  isOvernightLayover?: boolean;
  scheduledArrivalSec: number;
  scheduledDepartureSec: number;
  inboundDelaySec: number;
}

export interface DisruptionEvent {
  id: string;
  kind: 'DELAY_WAVE' | 'RUNWAY_CLOSURE';
  triggerSec: number;
  durationSec: number;
  targetRunwayId?: string;
  delayAddedSec?: number;
  affectedRatio?: number;
  description: string;
}

export interface ScenarioConfig {
  id: string;
  name: string;
  description: string;
  seed: number;
  windDirectionDeg: number;
  flightCount: number;
  delayRatePct: number;
  closedRunwayId: string;
  flights: FlightSpec[];
  disruptions: DisruptionEvent[];
}

export interface TimeInterval {
  startSec: number;
  endSec: number;
}

export interface NodeReservation {
  flightId: string;
  nodeId: string;
  startSec: number;
  endSec: number;
}

export interface EdgeReservation {
  flightId: string;
  edgeId: string;
  fromNodeId: string;
  toNodeId: string;
  startSec: number;
  endSec: number;
  isRunwayCrossing: boolean;
}

export interface WaypointSample {
  timeSec: number;
  nodeId: string;
  x: number;
  y: number;
  altitudeFt: number;
  speedKt: number;
  headingDeg: number;
  state: FlightLifecycleState;
}

export interface PlannedFlight {
  flightId: string;
  callsign: string;
  airline: string;
  aircraftType: string;
  icaoCode: IcaoCode;
  wakeCategory: WakeCategory;
  schengen: boolean;
  standId: string;
  isRemote: boolean;
  requiresTow: boolean;
  towOutSec: number | null;
  towBackSec: number | null;
  arrivalRunwayId: string;
  departureRunwayId: string;
  // A-CDM timestamps (integer seconds)
  sibtSec: number; // Scheduled In-Block
  aibtSec: number; // Actual/Estimated In-Block
  tobtSec: number; // Target Off-Block
  tsatSec: number; // Target Start-Up Approval
  aobtSec: number; // Actual Off-Block
  ttotSec: number; // Target Take-Off
  unimpededTaxiInSec: number;
  actualTaxiInSec: number;
  unimpededTaxiOutSec: number;
  actualTaxiOutSec: number;
  standStartSec: number;
  standEndSec: number;
  arrivalDelaySec: number;
  departureDelaySec: number;
  holdWaitSec: number;
  frozen: boolean;
  inboundPathNodeIds: string[];
  outboundPathNodeIds: string[];
  nodeReservations: NodeReservation[];
  edgeReservations: EdgeReservation[];
  samples: WaypointSample[];
}

export interface VehicleTrajectory {
  id: string;
  type: VehicleType;
  label: string;
  assignedFlightId: string;
  samples: {
    timeSec: number;
    x: number;
    y: number;
    headingDeg: number;
    active: boolean;
  }[];
}

export interface OpsEvent {
  id: string;
  timeSec: number;
  severity: 'INFO' | 'WARN' | 'ALERT';
  title: string;
  detail: string;
  flightId?: string;
}

export interface ValidationViolation {
  rule:
    | 'STAND_COMPATIBILITY'
    | 'STAND_OVERLAP'
    | 'NEIGHBOR_WINGSPAN_CAP'
    | 'VERTEX_CONFLICT'
    | 'EDGE_SWAP_CONFLICT'
    | 'RUNWAY_CROSSING_CONFLICT'
    | 'WAKE_SEPARATION'
    | 'FROZEN_HORIZON_BREACH';
  severity: 'HARD';
  flightId: string;
  otherFlightId?: string;
  timeSec: number;
  message: string;
}

export interface ValidationReport {
  valid: boolean;
  violations: ValidationViolation[];
  checks: {
    name: string;
    passed: boolean;
    detail: string;
  }[];
}

export interface SimulationKPIs {
  totalDelayMin: number;
  avgDelayMin: number;
  avgTaxiOutMin: number;
  unimpededTaxiOutMin: number;
  taxiEfficiencyPct: number;
  throughputPerHr: number;
  maxRunwayQueue: number;
  gateUtilizationPct: number;
  remoteStandCount: number;
  towCount: number;
  planChurnCount: number;
  conflictsHeld: number;
  validatorViolations: number;
  computeTimeMs: number;
}

export interface SimulationResult {
  scenarioId: string;
  scenarioName: string;
  mode: PlannerMode;
  seed: number;
  startSec: number;
  endSec: number;
  activeFlow: 'WEST_FLOW' | 'EAST_FLOW';
  closedRunwayId: string;
  flights: PlannedFlight[];
  vehicles: VehicleTrajectory[];
  events: OpsEvent[];
  validation: ValidationReport;
  kpis: SimulationKPIs;
  mlMetrics?: {
    analyticMaeSec: number;
    mlMaeSec: number;
    trainingSamples: number;
  };
}

export interface LiveAircraftState {
  flightId: string;
  callsign: string;
  airline: string;
  aircraftType: string;
  icaoCode: IcaoCode;
  wakeCategory: WakeCategory;
  standId: string;
  departureRunwayId: string;
  x: number;
  y: number;
  headingDeg: number;
  speedKt: number;
  altitudeFt: number;
  state: FlightLifecycleState;
  delayMin: number;
  tobtSec: number;
  tsatSec: number;
  ttotSec: number;
  trail: { x: number; y: number }[];
  outboundPathNodeIds: string[];
}

export interface LiveVehicleState {
  id: string;
  type: VehicleType;
  label: string;
  x: number;
  y: number;
  headingDeg: number;
  active: boolean;
}

export interface BenchmarkModeStats {
  mode: PlannerMode;
  label: string;
  meanDelayMin: number;
  sdDelayMin: number;
  p10DelayMin: number;
  p90DelayMin: number;
  meanTaxiOutMin: number;
  meanThroughputPerHr: number;
  meanChurn: number;
  totalViolations: number;
  meanComputeMs: number;
}

export interface BenchmarkSuiteResult {
  scenarioId: string;
  scenarioName: string;
  seedCount: number;
  modes: BenchmarkModeStats[];
  mlMetrics: {
    analyticMaeSec: number;
    mlMaeSec: number;
    improvementPct: number;
    trainingSamples: number;
  };
}
