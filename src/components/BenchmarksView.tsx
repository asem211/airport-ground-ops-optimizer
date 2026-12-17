import React, { useState } from 'react';
import { BarChart3, CloudUpload, Play } from 'lucide-react';
import { SCENARIO_PRESETS } from '../core/data';
import { runMultiSeedBenchmark } from '../core/benchmark';
import type { BenchmarkSuiteResult } from '../core/types';

interface BenchmarksViewProps {
  isAuthenticated: boolean;
  onSaveBenchmark: (suite: BenchmarkSuiteResult) => Promise<void>;
  onRequireAuth: () => void;
}

export const BenchmarksView: React.FC<BenchmarksViewProps> = ({
  isAuthenticated,
  onSaveBenchmark,
  onRequireAuth,
}) => {
  const [presetId, setPresetId] = useState<string>('peak_bank');
  const [seedCount, setSeedCount] = useState<number>(30);
  const [suite, setSuite] = useState<BenchmarkSuiteResult>(() =>
    runMultiSeedBenchmark('peak_bank', 30, 1000),
  );
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const handleRunSuite = () => {
    setRunning(true);
    setSaveMessage(null);
    window.setTimeout(() => {
      const res = runMultiSeedBenchmark(presetId, seedCount, 1000);
      setSuite(res);
      setRunning(false);
    }, 10);
  };

  const handleSave = async () => {
    if (!isAuthenticated) {
      onRequireAuth();
      return;
    }
    setSaving(true);
    setSaveMessage(null);
    try {
      await onSaveBenchmark(suite);
      setSaveMessage('Benchmark suite saved to Cloud Firestore.');
    } catch (err) {
      setSaveMessage(err instanceof Error ? err.message : 'Failed to save benchmark.');
    } finally {
      setSaving(false);
    }
  };

  const b0 = suite.modes.find((m) => m.mode === 'B0_NAIVE');
  const opt = suite.modes.find((m) => m.mode === 'OPTIMIZER');
  const optMl = suite.modes.find((m) => m.mode === 'OPTIMIZER_ML');

  const delayDeltaVsB0 =
    b0 && optMl && b0.meanDelayMin > 0
      ? (((b0.meanDelayMin - optMl.meanDelayMin) / b0.meanDelayMin) * 100).toFixed(1)
      : '0.0';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-100">
            Multi-Seed Evaluation & ML Congestion Benchmark
          </h2>
          <p className="text-sm text-slate-400 mt-1">
            Compares B0 Naive FCFS, B1 Smart Heuristic, CP-SAT + SIPP Optimizer, and ML-assisted Optimizer over independent random seeds.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <span>Scenario</span>
            <select
              aria-label="Benchmark scenario"
              value={presetId}
              onChange={(e) => setPresetId(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-xs text-slate-100"
            >
              {SCENARIO_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-2 text-xs text-slate-300">
            <span>Seeds</span>
            <select
              aria-label="Seed count"
              value={seedCount}
              onChange={(e) => setSeedCount(Number(e.target.value))}
              className="bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-xs text-slate-100 font-mono tabular-nums"
            >
              <option value={10}>10 seeds</option>
              <option value={30}>30 seeds</option>
              <option value={50}>50 seeds</option>
            </select>
          </label>

          <button
            type="button"
            onClick={handleRunSuite}
            disabled={running}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{running ? 'Running Suite...' : 'Run Benchmark Suite'}</span>
          </button>

          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            <CloudUpload className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : 'Save to Cloud'}</span>
          </button>
        </div>
      </div>

      {saveMessage && (
        <div className="text-xs text-sky-300 bg-slate-900 border border-slate-800 rounded-md px-4 py-2.5">
          {saveMessage}
        </div>
      )}

      {/* Summary Metrics Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="border border-slate-800 bg-slate-900/70 rounded-md p-4">
          <div className="text-xs text-slate-400">Mean Delay Reduction (vs B0)</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-emerald-400 mt-1">
            -{delayDeltaVsB0}%
          </div>
          <div className="text-xs text-slate-400 mt-1 font-mono tabular-nums">
            {b0?.meanDelayMin ?? 0}m → {optMl?.meanDelayMin ?? 0}m avg
          </div>
        </div>

        <div className="border border-slate-800 bg-slate-900/70 rounded-md p-4">
          <div className="text-xs text-slate-400">Optimizer Avg Taxi-Out</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-slate-100 mt-1">
            {opt?.meanTaxiOutMin ?? 0} min
          </div>
          <div className="text-xs text-slate-400 mt-1 font-mono tabular-nums">
            B0 Naive: {b0?.meanTaxiOutMin ?? 0} min
          </div>
        </div>

        <div className="border border-slate-800 bg-slate-900/70 rounded-md p-4">
          <div className="text-xs text-slate-400">ML Congestion Predictor MAE</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-sky-400 mt-1">
            {suite.mlMetrics.mlMaeSec} s
          </div>
          <div className="text-xs text-slate-400 mt-1 font-mono tabular-nums">
            Analytic MAE: {suite.mlMetrics.analyticMaeSec} s (-{suite.mlMetrics.improvementPct}%)
          </div>
        </div>

        <div className="border border-slate-800 bg-slate-900/70 rounded-md p-4">
          <div className="text-xs text-slate-400">Hard Validator Violations</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-emerald-400 mt-1">
            {suite.modes.reduce((acc, m) => acc + m.totalViolations, 0)}
          </div>
          <div className="text-xs text-slate-400 mt-1">
            Across {suite.seedCount * suite.modes.length} evaluated runs
          </div>
        </div>
      </div>

      {/* Results Table */}
      <div className="border border-slate-800 bg-slate-900/70 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              {suite.scenarioName} · {suite.seedCount}-Seed Spread Table
            </h3>
          </div>
          <span className="text-xs text-slate-400">
            All metrics in minutes unless labeled
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400 bg-slate-950/40">
                <th className="py-2.5 px-4 font-medium">Planner Level</th>
                <th className="py-2.5 px-3 font-medium text-right">Mean Delay</th>
                <th className="py-2.5 px-3 font-medium text-right">Std Dev</th>
                <th className="py-2.5 px-3 font-medium text-right">P10–P90 Spread</th>
                <th className="py-2.5 px-3 font-medium text-right">Avg Taxi-Out</th>
                <th className="py-2.5 px-3 font-medium text-right">Throughput / hr</th>
                <th className="py-2.5 px-3 font-medium text-right">Violations</th>
                <th className="py-2.5 px-4 font-medium text-right">Solve Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
              {suite.modes.map((m) => (
                <tr key={m.mode} className="hover:bg-slate-800/30 transition-colors">
                  <td className="py-3 px-4 font-sans font-medium text-slate-100">
                    {m.label}
                  </td>
                  <td className="py-3 px-3 text-right text-slate-100">
                    {m.meanDelayMin.toFixed(2)}m
                  </td>
                  <td className="py-3 px-3 text-right text-slate-400">
                    ±{m.sdDelayMin.toFixed(2)}m
                  </td>
                  <td className="py-3 px-3 text-right text-slate-300">
                    {m.p10DelayMin.toFixed(1)}–{m.p90DelayMin.toFixed(1)}m
                  </td>
                  <td className="py-3 px-3 text-right text-slate-200">
                    {m.meanTaxiOutMin.toFixed(2)}m
                  </td>
                  <td className="py-3 px-3 text-right text-slate-200">
                    {m.meanThroughputPerHr.toFixed(1)}
                  </td>
                  <td
                    className={`py-3 px-3 text-right ${
                      m.totalViolations === 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {m.totalViolations}
                  </td>
                  <td className="py-3 px-4 text-right text-slate-400">
                    {m.meanComputeMs.toFixed(1)} ms
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* ML Predictor Methodological Note */}
      <div className="border border-slate-800 bg-slate-900/50 rounded-md p-5 space-y-2">
        <h3 className="text-sm font-semibold text-slate-100">
          ML Congestion Predictor Training Scope
        </h3>
        <p className="text-xs text-slate-400 leading-relaxed">
          Trained deterministically on {suite.mlMetrics.trainingSamples} simulation-generated movement episodes using a 28-stump gradient-boosted ensemble over active taxi density, runway queue depth, heavy-wake share ahead, single-runway closure state, and bank saturation. Replacing the linear analytic proxy reduces out-of-sample taxi-out prediction error from {suite.mlMetrics.analyticMaeSec}s to {suite.mlMetrics.mlMaeSec}s ({suite.mlMetrics.improvementPct}% reduction), guiding runway selection and stand assignment before congestion materializes.
        </p>
      </div>
    </div>
  );
};
