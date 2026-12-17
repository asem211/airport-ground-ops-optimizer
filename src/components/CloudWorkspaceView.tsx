import React, { useState } from 'react';
import type { User } from 'firebase/auth';
import { Cloud, LogIn, LogOut, Plus, Trash2 } from 'lucide-react';
import { SCENARIO_PRESETS } from '../core/data';
import type {
  CloudBenchmarkRecord,
  CloudRunRecord,
  CloudScenarioRecord,
} from '../services/cloudStore';

interface CloudWorkspaceViewProps {
  user: User | null;
  authReady: boolean;
  loadingCloud: boolean;
  scenarios: CloudScenarioRecord[];
  runs: CloudRunRecord[];
  benchmarks: CloudBenchmarkRecord[];
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onCreateScenario: (input: {
    name: string;
    description: string;
    basePresetId: string;
    seed: number;
    windDirectionDeg: number;
    flightCount: number;
    delayRatePct: number;
    closedRunwayId: string;
  }) => Promise<void>;
  onLoadScenario: (rec: CloudScenarioRecord) => void;
  onDeleteItem: (
    col: 'scenarios' | 'simulationRuns' | 'benchmarkSuites',
    id: string,
  ) => Promise<void>;
}

export const CloudWorkspaceView: React.FC<CloudWorkspaceViewProps> = ({
  user,
  authReady,
  loadingCloud,
  scenarios,
  runs,
  benchmarks,
  onSignIn,
  onSignOut,
  onCreateScenario,
  onLoadScenario,
  onDeleteItem,
}) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [basePresetId, setBasePresetId] = useState('peak_bank');
  const [seed, setSeed] = useState(404);
  const [windDirectionDeg, setWindDirectionDeg] = useState(270);
  const [flightCount, setFlightCount] = useState(32);
  const [delayRatePct, setDelayRatePct] = useState(22);
  const [closedRunwayId, setClosedRunwayId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const trimmed = name.trim();
    if (trimmed.length < 2 || trimmed.length > 80) {
      setFormError('Scenario name must be between 2 and 80 characters.');
      return;
    }
    if (description.trim().length > 280) {
      setFormError('Description cannot exceed 280 characters.');
      return;
    }
    if (flightCount < 4 || flightCount > 120) {
      setFormError('Flight count must be between 4 and 120.');
      return;
    }

    setSubmitting(true);
    try {
      await onCreateScenario({
        name: trimmed,
        description: description.trim(),
        basePresetId,
        seed,
        windDirectionDeg,
        flightCount,
        delayRatePct,
        closedRunwayId,
      });
      setName('');
      setDescription('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save scenario.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!authReady) {
    return (
      <div className="border border-slate-800 bg-slate-900/70 rounded-md p-8 text-center text-sm text-slate-400">
        Initializing authentication session...
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-xl mx-auto border border-slate-800 bg-slate-900/70 rounded-md p-8 space-y-5">
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-sky-400">
            <Cloud className="w-5 h-5" />
            <h2 className="text-lg font-semibold text-slate-100">
              Cloud Scenario & Benchmark Workspace
            </h2>
          </div>
          <p className="text-sm text-slate-400 leading-relaxed">
            Sign in with your verified Google account to persist custom airfield scenarios, simulation KPI runs, and 30-seed Monte Carlo benchmark suites in Cloud Firestore across devices.
          </p>
        </div>

        <button
          type="button"
          onClick={onSignIn}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-md bg-sky-600 hover:bg-sky-500 text-white transition-colors"
        >
          <LogIn className="w-4 h-4" />
          <span>Sign in with Google</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Authenticated Profile Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 border border-slate-800 bg-slate-900/70 rounded-md px-5 py-4">
        <div>
          <div className="text-sm font-semibold text-slate-100">
            {user.displayName || 'Authenticated Operator'}
          </div>
          <div className="text-xs text-slate-400 mt-0.5">
            {user.email} · Verified Account · Role: Operator
          </div>
        </div>
        <button
          type="button"
          onClick={onSignOut}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md border border-slate-700 bg-slate-950 hover:bg-slate-800 text-slate-200 transition-colors whitespace-nowrap shrink-0"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign Out</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Custom Scenario Builder */}
        <form
          onSubmit={handleSubmit}
          className="border border-slate-800 bg-slate-900/70 rounded-md p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-slate-100">
            Create & Save Custom Scenario
          </h3>

          {formError && (
            <div className="text-xs text-rose-300 bg-rose-950/50 border border-rose-800/70 rounded px-3 py-2">
              {formError}
            </div>
          )}

          <div className="space-y-1">
            <label htmlFor="scn-name" className="block text-xs text-slate-300">
              Scenario Name
            </label>
            <input
              id="scn-name"
              type="text"
              required
              minLength={2}
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Winter Peak Crosswind"
              className="w-full bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-xs text-slate-100"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="scn-desc" className="block text-xs text-slate-300">
              Description
            </label>
            <input
              id="scn-desc"
              type="text"
              maxLength={280}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional notes on wave timing or disruptions"
              className="w-full bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-xs text-slate-100"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor="scn-preset" className="block text-xs text-slate-300">
                Traffic Pattern
              </label>
              <select
                id="scn-preset"
                value={basePresetId}
                onChange={(e) => setBasePresetId(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-md px-2.5 py-2 text-xs text-slate-100"
              >
                {SCENARIO_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="scn-rwy" className="block text-xs text-slate-300">
                Closed Runway
              </label>
              <select
                id="scn-rwy"
                value={closedRunwayId}
                onChange={(e) => setClosedRunwayId(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-md px-2.5 py-2 text-xs text-slate-100"
              >
                <option value="">All Open</option>
                <option value="27R">27R Closed</option>
                <option value="27L">27L Closed</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1">
              <label htmlFor="scn-seed" className="block text-xs text-slate-300">
                Seed
              </label>
              <input
                id="scn-seed"
                type="number"
                min={1}
                max={999999}
                value={seed}
                onChange={(e) => setSeed(Number(e.target.value))}
                className="w-full bg-slate-950 border border-slate-700 rounded-md px-2.5 py-2 text-xs font-mono text-slate-100"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="scn-flights" className="block text-xs text-slate-300">
                Flights
              </label>
              <input
                id="scn-flights"
                type="number"
                min={4}
                max={120}
                value={flightCount}
                onChange={(e) => setFlightCount(Number(e.target.value))}
                className="w-full bg-slate-950 border border-slate-700 rounded-md px-2.5 py-2 text-xs font-mono text-slate-100"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="scn-delay" className="block text-xs text-slate-300">
                Delay %
              </label>
              <input
                id="scn-delay"
                type="number"
                min={0}
                max={100}
                value={delayRatePct}
                onChange={(e) => setDelayRatePct(Number(e.target.value))}
                className="w-full bg-slate-950 border border-slate-700 rounded-md px-2.5 py-2 text-xs font-mono text-slate-100"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="scn-wind" className="block text-xs text-slate-300">
              Wind Heading ({windDirectionDeg}°)
            </label>
            <input
              id="scn-wind"
              type="range"
              min={0}
              max={360}
              value={windDirectionDeg}
              onChange={(e) => setWindDirectionDeg(Number(e.target.value))}
              className="w-full accent-sky-500"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{submitting ? 'Saving Scenario...' : 'Save Scenario to Cloud'}</span>
          </button>
        </form>

        {/* Saved Scenarios & Runs */}
        <div className="lg:col-span-2 space-y-6">
          <div className="border border-slate-800 bg-slate-900/70 rounded-md overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">
                Saved Cloud Scenarios ({scenarios.length})
              </h3>
              {loadingCloud && <span className="text-xs text-slate-400">Syncing...</span>}
            </div>
            {scenarios.length === 0 ? (
              <div className="p-6 text-xs text-slate-400">
                No custom scenarios saved yet. Create one using the form to persist it across sessions.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {scenarios.map((s) => (
                  <div
                    key={s.id}
                    className="px-4 py-3 flex items-center justify-between gap-4 hover:bg-slate-800/25"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-100 truncate">
                        {s.name}
                      </div>
                      <div className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                        {s.flightCount} flights · Seed {s.seed} · {s.delayRatePct}% delay
                        {s.closedRunwayId ? ` · RWY ${s.closedRunwayId} closed` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onLoadScenario(s)}
                        className="px-3 py-1.5 text-xs font-medium rounded bg-sky-600/90 hover:bg-sky-500 text-white transition-colors"
                      >
                        Load & Run
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete scenario ${s.name}`}
                        onClick={() => onDeleteItem('scenarios', s.id)}
                        className="p-1.5 text-slate-400 hover:text-rose-400 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="border border-slate-800 bg-slate-900/70 rounded-md overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800">
              <h3 className="text-sm font-semibold text-slate-100">
                Archived Simulation Runs ({runs.length}) & Benchmark Suites ({benchmarks.length})
              </h3>
            </div>
            {runs.length === 0 && benchmarks.length === 0 ? (
              <div className="p-6 text-xs text-slate-400">
                Save a simulation run from the Live Airfield view or a 30-seed suite from Benchmarks & ML to build your cloud history.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70 text-xs">
                {runs.map((r) => (
                  <div
                    key={r.id}
                    className="px-4 py-2.5 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-slate-100">{r.scenarioName}</span>
                      <span className="text-slate-400 font-mono ml-2">
                        {r.mode} · Seed {r.seed} · Delay {r.totalDelayMin}m · Taxi {r.avgTaxiOutMin}m · {r.validatorViolations} viol
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={`Delete run ${r.id}`}
                      onClick={() => onDeleteItem('simulationRuns', r.id)}
                      className="p-1.5 text-slate-400 hover:text-rose-400 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {benchmarks.map((b) => (
                  <div
                    key={b.id}
                    className="px-4 py-2.5 flex items-center justify-between gap-4 bg-slate-950/30"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-sky-300">
                        Benchmark: {b.scenarioName} ({b.seedCount} seeds)
                      </span>
                      <span className="text-slate-400 font-mono ml-2">
                        B0 {b.b0MeanDelayMin}m → Opt+ML {b.optMlMeanDelayMin}m · ML MAE {b.mlTaxiMaeSec}s
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={`Delete benchmark ${b.id}`}
                      onClick={() => onDeleteItem('benchmarkSuites', b.id)}
                      className="p-1.5 text-slate-400 hover:text-rose-400 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
