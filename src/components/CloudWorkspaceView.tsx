import React, { useState } from 'react';
import type { User } from 'firebase/auth';
import { Cloud, LogIn, LogOut, Plus, Trash2 } from 'lucide-react';
import type { AirportDefinition, ScenarioPresetMeta } from '../core/types';
import type {
  CloudBenchmarkRecord,
  CloudRunRecord,
  CloudScenarioRecord,
} from '../services/cloudStore';

interface CloudWorkspaceViewProps {
  user: User | null;
  authReady: boolean;
  loadingCloud: boolean;
  activeAirport: AirportDefinition;
  scenarioPresets: ScenarioPresetMeta[];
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
  activeAirport,
  scenarioPresets,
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
      <div className="border border-[#262B36] bg-[#161920] rounded p-8 text-center text-sm text-[#9CA3AF]">
        Initializing authentication session...
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-xl mx-auto border border-[#262B36] bg-[#161920] rounded p-8 space-y-5">
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-[#38BDF8]">
            <Cloud className="w-5 h-5" />
            <h2 className="text-lg font-semibold text-[#F3F4F6]">
              Cloud Scenario & Benchmark Workspace
            </h2>
          </div>
          <p className="text-xs text-[#9CA3AF] leading-relaxed">
            Sign in with your verified Google account to persist custom airfield scenarios, simulation KPI runs, and 30-seed Monte Carlo benchmark suites in Cloud Firestore across devices.
          </p>
        </div>

        <button
          type="button"
          onClick={onSignIn}
          className="inline-flex items-center gap-2 px-5 py-2 text-xs font-semibold rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors"
        >
          <LogIn className="w-4 h-4" />
          <span>Sign in with Google</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 border border-[#262B36] bg-[#161920] rounded px-5 py-4">
        <div>
          <div className="text-sm font-semibold text-[#F3F4F6]">
            {user.displayName || 'Authenticated Operator'}
          </div>
          <div className="text-xs text-[#9CA3AF] mt-0.5">
            {user.email} · Verified Account · Role: Operator
          </div>
        </div>
        <button
          type="button"
          onClick={onSignOut}
          className="inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#D1D5DB] transition-colors whitespace-nowrap shrink-0"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign Out</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <form
          onSubmit={handleSubmit}
          className="border border-[#262B36] bg-[#161920] rounded p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-[#F3F4F6]">
            Create & Save Cloud Scenario
          </h3>

          {formError && (
            <div className="text-xs text-[#FCA5A5] bg-[#2B1418] border border-[#7F1D1D] rounded px-3 py-2">
              {formError}
            </div>
          )}

          <div className="space-y-1">
            <label htmlFor="scn-name" className="block text-xs text-[#D1D5DB]">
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
              className="w-full bg-[#0F1115] border border-[#262B36] rounded px-3 py-2 text-xs text-[#F3F4F6]"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="scn-desc" className="block text-xs text-[#D1D5DB]">
              Description
            </label>
            <input
              id="scn-desc"
              type="text"
              maxLength={280}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional notes on wave timing or disruptions"
              className="w-full bg-[#0F1115] border border-[#262B36] rounded px-3 py-2 text-xs text-[#F3F4F6]"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor="scn-preset" className="block text-xs text-[#D1D5DB]">
                Traffic Pattern
              </label>
              <select
                id="scn-preset"
                value={basePresetId}
                onChange={(e) => setBasePresetId(e.target.value)}
                className="w-full bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-2 text-xs text-[#F3F4F6]"
              >
                {scenarioPresets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="scn-rwy" className="block text-xs text-[#D1D5DB]">
                Closed Runway
              </label>
              <select
                id="scn-rwy"
                value={closedRunwayId}
                onChange={(e) => setClosedRunwayId(e.target.value)}
                className="w-full bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-2 text-xs text-[#F3F4F6]"
              >
                <option value="">All Open</option>
                {activeAirport.runways.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id} Closed
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1">
              <label htmlFor="scn-seed" className="block text-xs text-[#D1D5DB]">
                Seed
              </label>
              <input
                id="scn-seed"
                type="number"
                min={1}
                max={999999}
                value={seed}
                onChange={(e) => setSeed(Number(e.target.value))}
                className="w-full bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-2 text-xs font-mono text-[#F3F4F6]"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="scn-flights" className="block text-xs text-[#D1D5DB]">
                Flights
              </label>
              <input
                id="scn-flights"
                type="number"
                min={4}
                max={120}
                value={flightCount}
                onChange={(e) => setFlightCount(Number(e.target.value))}
                className="w-full bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-2 text-xs font-mono text-[#F3F4F6]"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="scn-delay" className="block text-xs text-[#D1D5DB]">
                Delay %
              </label>
              <input
                id="scn-delay"
                type="number"
                min={0}
                max={100}
                value={delayRatePct}
                onChange={(e) => setDelayRatePct(Number(e.target.value))}
                className="w-full bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-2 text-xs font-mono text-[#F3F4F6]"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="scn-wind" className="block text-xs text-[#D1D5DB]">
              Wind Heading ({windDirectionDeg}°)
            </label>
            <input
              id="scn-wind"
              type="range"
              min={0}
              max={360}
              value={windDirectionDeg}
              onChange={(e) => setWindDirectionDeg(Number(e.target.value))}
              className="w-full accent-[#38BDF8]"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{submitting ? 'Saving Scenario...' : 'Save Scenario to Cloud'}</span>
          </button>
        </form>

        <div className="lg:col-span-2 space-y-5">
          <div className="border border-[#262B36] bg-[#161920] rounded overflow-hidden">
            <div className="px-4 py-3 border-b border-[#262B36] flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#F3F4F6]">
                Saved Cloud Scenarios ({scenarios.length})
              </h3>
              {loadingCloud && <span className="text-xs text-[#9CA3AF]">Syncing...</span>}
            </div>
            {scenarios.length === 0 ? (
              <div className="p-6 text-xs text-[#9CA3AF]">
                No custom scenarios saved yet. Create one using the form to persist it across sessions.
              </div>
            ) : (
              <div className="divide-y divide-[#262B36]">
                {scenarios.map((s) => (
                  <div
                    key={s.id}
                    className="px-4 py-3 flex items-center justify-between gap-4 hover:bg-[#1E232D]"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#F3F4F6] truncate">
                        {s.name}
                      </div>
                      <div className="text-xs text-[#9CA3AF] font-mono tabular-nums mt-0.5">
                        {s.flightCount} flights · Seed {s.seed} · {s.delayRatePct}% delay
                        {s.closedRunwayId ? ` · RWY ${s.closedRunwayId} closed` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onLoadScenario(s)}
                        className="px-3 py-1.5 text-xs font-medium rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors"
                      >
                        Load & Run
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete scenario ${s.name}`}
                        onClick={() => onDeleteItem('scenarios', s.id)}
                        className="p-1.5 text-[#9CA3AF] hover:text-[#EF4444] transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="border border-[#262B36] bg-[#161920] rounded overflow-hidden">
            <div className="px-4 py-3 border-b border-[#262B36]">
              <h3 className="text-sm font-semibold text-[#F3F4F6]">
                Archived Simulation Runs ({runs.length}) & Benchmark Suites ({benchmarks.length})
              </h3>
            </div>
            {runs.length === 0 && benchmarks.length === 0 ? (
              <div className="p-6 text-xs text-[#9CA3AF]">
                Save a simulation run from the Live Airfield view or a 30-seed suite from Benchmarks & ML to build your cloud history.
              </div>
            ) : (
              <div className="divide-y divide-[#262B36] text-xs">
                {runs.map((r) => (
                  <div
                    key={r.id}
                    className="px-4 py-2.5 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-[#F3F4F6]">{r.scenarioName}</span>
                      <span className="text-[#9CA3AF] font-mono ml-2">
                        {r.mode} · Seed {r.seed} · Delay {r.totalDelayMin}m · Taxi {r.avgTaxiOutMin}m · {r.validatorViolations} viol
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={`Delete run ${r.id}`}
                      onClick={() => onDeleteItem('simulationRuns', r.id)}
                      className="p-1.5 text-[#9CA3AF] hover:text-[#EF4444] shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {benchmarks.map((b) => (
                  <div
                    key={b.id}
                    className="px-4 py-2.5 flex items-center justify-between gap-4 bg-[#12151C]"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-[#38BDF8]">
                        Benchmark: {b.scenarioName} ({b.seedCount} seeds)
                      </span>
                      <span className="text-[#9CA3AF] font-mono ml-2">
                        B0 {b.b0MeanDelayMin}m → Opt+ML {b.optMlMeanDelayMin}m · ML MAE {b.mlTaxiMaeSec}s
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={`Delete benchmark ${b.id}`}
                      onClick={() => onDeleteItem('benchmarkSuites', b.id)}
                      className="p-1.5 text-[#9CA3AF] hover:text-[#EF4444] shrink-0"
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
