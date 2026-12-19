export type IcaoCode = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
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
  x: number;
  y: number;
  lat?: number;
  lon?: number;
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
  terminal: string;
  schengen: boolean;
  maxCode: IcaoCode;
  neighborIds: string[];
  preferredAirlines: string[];
  busTimeSec: number;
  towTimeSec: number;
}

export type RunwayUsage = 'BOTH' | 'ARRIVAL_ONLY' | 'DEPARTURE_ONLY';

export interface RunwaySpec {
  id: string;
  name: string;
  lengthM: number;
  widthM?: number;
  thresholdNodeId: string;
  endNodeId?: string;
  holdingPointNodeId: string;
  exitNodeIds: string[];
  crossingNodeIds: string[];
  approachNodeId: string;
  climboutNodeId: string;
  headingDeg: number;
  yMeters: number;
  usage?: RunwayUsage;
  polygonLatLon?: [number, number][];
  polygonXy?: [number, number][];
}

export interface GeoAnchor {
  centerLat: number;
  centerLon: number;
  scaleMetersPerUnit: number;
  rotationDeg: number;
}

export interface TerminalBlockSpec {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  schengen?: boolean;
  shape?: 'RECT' | 'CIRCLE' | 'HORSESHOE';
  centerLat?: number;
  centerLon?: number;
  radiusM?: number;
  polygonLatLon?: [number, number][];
  polygonXy?: [number, number][];
}

export interface ApronPolygonSpec {
  id: string;
  label?: string;
  points: [number, number][];
  latLonPoints?: [number, number][];
}

export interface AirportDefinition {
  id: string;
  name: string;
  iata: string;
  icao?: string;
  fieldElevationFt: number;
  geoAnchor?: GeoAnchor;
  terminals?: TerminalBlockSpec[];
  aprons?: ApronPolygonSpec[];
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
  originDest?: string;
  irlAobtSec?: number;
  irlAtotSec?: number;
  irlGateId?: string;
  irlRunwayId?: string;
  irlTaxiPath?: string[];
}

export interface DisruptionEvent {
  id: string;
  kind: 'DELAY_WAVE' | 'RUNWAY_CLOSURE' | 'RATE_REDUCTION';
  triggerSec: number;
  durationSec: number;
  targetRunwayId?: string;
  delayAddedSec?: number;
  affectedRatio?: number;
  rateMultiplier?: number;
  description: string;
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

export interface ScenarioConfig {
  id: string;
  name: string;
  description: string;
  airportId?: string | null;
  seed: number;
  windDirectionDeg: number;
  flightCount: number;
  delayRatePct: number;
  closedRunwayId: string;
  timeWindowLabel?: string;
  disruptionTag?: string;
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
  lat: number;
  lon: number;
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
  sibtSec: number;
  aibtSec: number;
  tobtSec: number;
  tsatSec: number;
  aobtSec: number;
  ttotSec: number;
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
    lat: number;
    lon: number;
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

export interface PrecipitationCell {
  id: string;
  x0: number;
  y0: number;
  rx: number;
  ry: number;
  rotationDeg: number;
  dbz: number;
  driftVx: number;
  driftVy: number;
  phase: number;
}

export interface WindVectorSpec {
  id: string;
  x: number;
  y: number;
  fromDeg: number;
  toDeg: number;
  speedKt: number;
  phase: number;
}

export interface WeatherField {
  condition: 'CONVECTIVE_STORM' | 'MODERATE_SHOWERS' | 'LIGHT_CELLS';
  label: string;
  referenceSec: number;
  windFromDeg: number;
  windSpeedKt: number;
  gustKt: number;
  visibilityKm: number;
  maxDbz: number;
  cells: PrecipitationCell[];
  windVectors: WindVectorSpec[];
}

export interface LiveWeatherState {
  condition: WeatherField['condition'];
  label: string;
  windFromDeg: number;
  windSpeedKt: number;
  gustKt: number;
  visibilityKm: number;
  maxDbz: number;
  cells: {
    id: string;
    x: number;
    y: number;
    rx: number;
    ry: number;
    rotationDeg: number;
    dbz: number;
  }[];
  windVectors: {
    id: string;
    x: number;
    y: number;
    toDeg: number;
    speedKt: number;
  }[];
}

export interface SimulationResult {
  scenarioId: string;
  scenarioName: string;
  airportId: string;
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
  weather?: WeatherField;
  kpis: SimulationKPIs;
  mlMetrics?: {
    analyticMaeSec: number;
    mlMaeSec: number;
    trainingSamples: number;
  } | null;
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
  lat: number;
  lon: number;
  headingDeg: number;
  speedKt: number;
  altitudeFt: number;
  state: FlightLifecycleState;
  delayMin: number;
  tobtSec: number;
  tsatSec: number;
  ttotSec: number;
  trail: { x: number; y: number; lat: number; lon: number }[];
  outboundPathNodeIds: string[];
}

export interface LiveVehicleState {
  id: string;
  type: VehicleType;
  label: string;
  x: number;
  y: number;
  lat: number;
  lon: number;
  headingDeg: number;
  active: boolean;
}

export interface LiveWorldSnapshot {
  aircraft: LiveAircraftState[];
  vehicles: LiveVehicleState[];
  standStatus: Map<
    string,
    { status: 'FREE' | 'OCCUPIED' | 'BUFFER' | 'REMOTE'; flight?: PlannedFlight }
  >;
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

export type DecisionDiffKind =
  | 'GATE_REASSIGNMENT'
  | 'RUNWAY_SWAP'
  | 'DEPARTURE_REORDER'
  | 'REMOTE_TOW';

export interface IrlDecisionDiff {
  id: string;
  flightId: string;
  callsign: string;
  aircraftType: string;
  kind: DecisionDiffKind;
  timeSec: number;
  irlDecision: string;
  optimizerDecision: string;
  delaySavedMin: number;
  taxiSavedMin: number;
  rationale: string;
}

export interface IrlComparisonResult {
  airportId: string;
  irlSim: SimulationResult;
  optSim: SimulationResult;
  deltas: {
    totalDelaySavedMin: number;
    avgTaxiOutSavedMin: number;
    throughputGainPerHr: number;
    peakQueueReduction: number;
    gateChangeChurnCount: number;
  };
  diffs: IrlDecisionDiff[];
}

export interface SavedScenarioLibraryItem {
  id: string;
  name: string;
  airportId: string;
  airportIcao: string;
  timeWindowLabel: string;
  flightCount: number;
  durationLabel: string;
  disruptionTag: string;
  wakeMix: { M: number; H: number; J: number };
  description: string;
  isPreloaded: boolean;
  createdAtMs: number;
  scenario: ScenarioConfig;
}

export interface GoldenScenarioResult {
  id: string;
  title: string;
  description: string;
  passed: boolean;
  detail: string;
}

export interface GraphValidationResult {
  valid: boolean;
  errors: string[];
  orphanNodeIds: string[];
}
