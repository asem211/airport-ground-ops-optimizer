import type { SavedScenarioLibraryItem, ScenarioConfig } from '../core/types';

const LOCAL_STORAGE_KEY = 'aeroturn_saved_scenarios_v1';

export function loadLocalSavedScenarios(): SavedScenarioLibraryItem[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveScenarioToLocalLibrary(
  name: string,
  airportId: string,
  airportIcao: string,
  scenario: ScenarioConfig,
  disruptionTag = 'Custom Ops',
): SavedScenarioLibraryItem {
  const flights = scenario.flights;
  const minT = flights.reduce((m, f) => Math.min(m, f.scheduledArrivalSec), Infinity);
  const maxT = flights.reduce((m, f) => Math.max(m, f.scheduledDepartureSec), 0);
  const mins = Math.max(30, Math.round((maxT - minT) / 60));
  const h = Math.floor(mins / 60);
  const m = mins % 60;

  const counts = { M: 0, H: 0, J: 0 };
  for (const f of flights) {
    if (f.aircraftType === 'A380') counts.J++;
    else if (['B767', 'A330', 'B787', 'A350', 'B777'].includes(f.aircraftType)) counts.H++;
    else counts.M++;
  }

  const item: SavedScenarioLibraryItem = {
    id: `saved_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim().slice(0, 80) || scenario.name,
    airportId,
    airportIcao,
    timeWindowLabel: scenario.timeWindowLabel ?? 'Saved Bank',
    flightCount: flights.length,
    durationLabel: `${h}h ${String(m).padStart(2, '0')}m`,
    disruptionTag,
    wakeMix: counts,
    description: scenario.description,
    isPreloaded: false,
    createdAtMs: Date.now(),
    scenario: {
      ...scenario,
      id: `custom_${Date.now()}`,
      name: name.trim().slice(0, 80) || scenario.name,
      airportId,
    },
  };

  if (typeof window !== 'undefined' && window.localStorage) {
    const existing = loadLocalSavedScenarios();
    const next = [item, ...existing].slice(0, 30);
    window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(next));
  }
  return item;
}

export function deleteLocalSavedScenario(id: string): SavedScenarioLibraryItem[] {
  const next = loadLocalSavedScenarios().filter((s) => s.id !== id);
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(next));
  }
  return next;
}
