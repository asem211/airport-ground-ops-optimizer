import type {
  AircraftTypeSpec,
  AirportDefinition,
  BenchmarkSuiteResult,
  ComparisonReport,
  GoldenScenarioResult,
  GraphValidationResult,
  IrlComparisonResult,
  PlannerMode,
  SavedScenarioLibraryItem,
  ScenarioConfig,
  ScenarioPresetMeta,
  SimulationResult,
  SkylinkFetchMeta,
  WakeCategory,
} from '../core/types';

export interface IrlCsvColumnMap {
  callsign: string;
  aircraftType: string;
  originDest: string;
  scheduledTime: string;
  actualAobt: string;
  actualAtot: string;
  assignedGate: string;
  assignedRunway: string;
  taxiPath: string;
}

export const DEFAULT_CSV_COLUMN_MAP: IrlCsvColumnMap = {
  callsign: 'Callsign',
  aircraftType: 'AircraftType',
  originDest: 'OriginDest',
  scheduledTime: 'ScheduledDeparture',
  actualAobt: 'ActualAOBT',
  actualAtot: 'ActualATOT',
  assignedGate: 'AssignedGate',
  assignedRunway: 'AssignedRunway',
  taxiPath: 'TaxiwayPath',
};

async function apiGet<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Backend GET ${url} failed (${res.status})`);
  }
  return data;
}

async function apiPost<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Backend POST ${url} failed (${res.status})`);
  }
  return data;
}

export async function fetchBackendHealth(): Promise<{
  ok: boolean;
  backend: string;
  aiConfigured: boolean;
  skylinkConfigured: boolean;
}> {
  return apiGet('/api/health');
}

export async function fetchAirportsCatalog(): Promise<{
  airports: AirportDefinition[];
  aircraftSpecs: Record<string, AircraftTypeSpec>;
  wakeSeparationSec: Record<WakeCategory, Record<WakeCategory, number>>;
}> {
  return apiGet('/api/airports');
}

export async function fetchScenarioPresets(): Promise<ScenarioPresetMeta[]> {
  const res = await apiGet<{ presets: ScenarioPresetMeta[] }>('/api/scenarios/presets');
  return res.presets;
}

export async function fetchSavedScenarioLibrary(): Promise<SavedScenarioLibraryItem[]> {
  const res = await apiGet<{ items: SavedScenarioLibraryItem[] }>('/api/scenarios/library');
  return res.items;
}

export async function buildScenarioOnBackend(
  presetId: string,
  airport?: AirportDefinition | null,
  overrides: Partial<
    Pick<
      ScenarioConfig,
      'seed' | 'windDirectionDeg' | 'flightCount' | 'delayRatePct' | 'closedRunwayId' | 'name' | 'description'
    >
  > = {},
): Promise<ScenarioConfig> {
  const res = await apiPost<{ scenario: ScenarioConfig }>('/api/scenarios/build', {
    presetId,
    airportId: airport?.id,
    airport,
    overrides,
  });
  return res.scenario;
}

export async function runSimulationOnBackend(params: {
  scenario: ScenarioConfig;
  mode: PlannerMode;
  airport: AirportDefinition;
  previousResult?: SimulationResult;
  replanAtSec?: number;
  timeSec?: number;
}): Promise<SimulationResult> {
  const res = await apiPost<{ simulation: SimulationResult }>('/api/simulate', params);
  return res.simulation;
}

export async function enrichAirportGeoOnBackend(
  airport: AirportDefinition,
): Promise<AirportDefinition> {
  const res = await apiPost<{ airport: AirportDefinition }>('/api/airports/enrich', { airport });
  return res.airport;
}

export async function validateAirportGraphOnBackend(
  airport: AirportDefinition,
): Promise<GraphValidationResult> {
  return apiPost<GraphValidationResult>('/api/airports/validate', { airport });
}

export async function runBenchmarkOnBackend(
  presetId: string,
  seedCount: number,
  baseSeed: number,
  airport: AirportDefinition,
): Promise<BenchmarkSuiteResult> {
  const res = await apiPost<{ suite: BenchmarkSuiteResult }>('/api/benchmark', {
    presetId,
    seedCount,
    baseSeed,
    airport,
  });
  return res.suite;
}

export async function fetchGoldenSuiteFromBackend(): Promise<GoldenScenarioResult[]> {
  const res = await apiGet<{ results: GoldenScenarioResult[] }>('/api/golden');
  return res.results;
}

export async function fetchIrlSampleOnBackend(
  airport: AirportDefinition,
): Promise<{
  csvSample: string;
  comparison: IrlComparisonResult;
  report?: ComparisonReport;
  meta?: SkylinkFetchMeta;
}> {
  return apiPost('/api/irl/sample', { airport });
}

export async function fetchSkylinkScheduleAndCompare(params: {
  airport: AirportDefinition;
  date?: string;
  maxFlights?: number;
  closedRunwayId?: string;
}): Promise<{
  meta: SkylinkFetchMeta;
  comparison: IrlComparisonResult;
  report: ComparisonReport;
}> {
  return apiPost('/api/irl/skylink', params);
}

export async function runIrlComparisonOnBackend(
  airport: AirportDefinition,
  rawText: string,
  inputFormat: 'csv' | 'json',
  columnMap: IrlCsvColumnMap,
): Promise<{
  comparison: IrlComparisonResult;
  report?: ComparisonReport;
  meta?: SkylinkFetchMeta;
}> {
  return apiPost('/api/irl/compare', {
    airport,
    rawText,
    inputFormat,
    columnMap,
  });
}

export type GeminiChatMode = 'chat' | 'generate' | 'edit' | 'vision' | 'lookup';

export interface GeminiChatRequest {
  prompt: string;
  mode: GeminiChatMode;
  model: string;
  history?: { role: 'user' | 'assistant'; text: string }[];
  currentAirport?: AirportDefinition;
  attachment?: { mimeType: string; dataBase64: string };
}

export interface GeminiChatResponse {
  reply: string;
  airport: AirportDefinition | null;
  model?: string;
  sources: { url: string; title: string }[];
}

export async function sendGeminiChatRequest(
  payload: GeminiChatRequest,
): Promise<GeminiChatResponse> {
  return apiPost<GeminiChatResponse>('/api/ai/chat', payload);
}
