import React, { useEffect, useRef, useState } from 'react';
import { BarChart3, CloudUpload, Play } from 'lucide-react';
import { runBenchmarkOnBackend } from '../api/backendClient';
import type { AirportDefinition, BenchmarkSuiteResult, ScenarioPresetMeta } from '../core/types';

interface BenchmarksViewProps {
  airport: AirportDefinition;
  scenarioPresets: ScenarioPresetMeta[];
  isAuthenticated: boolean;
  onSaveBenchmark: (suite: BenchmarkSuiteResult) => Promise<void>;
  onRequireAuth: () => void;
}

export const BenchmarksView: React.FC<BenchmarksViewProps> = ({
  airport,
  scenarioPresets,
  isAuthenticated,
  onSaveBenchmark,
  onRequireAuth,
}) => {
  const [presetId, setPresetId] = useState<string>(scenarioPresets[0]?.id ?? 'peak_bank');
  const [seedCount, setSeedCount] = useState<number>(30);
  const [suite, setSuite] = useState<BenchmarkSuiteResult | null>(null);
  const [running, setRunning] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const reqIdRef = useRef(0);

  const executeSuite = async (targetPresetId: string, targetSeeds: number, targetAirport: AirportDefinition) => {
    const rid = ++reqIdRef.current;
    setRunning(true);
    setErrorMsg(null);
    setSaveMessage(null);
    try {
      const res = await runBenchmarkOnBackend(targetPresetId, targetSeeds, 1000, targetAirport);
      if (rid === reqIdRef.current) {
        setSuite(res);
      }
    } catch (err) {
      if (rid === reqIdRef.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to execute benchmark suite.');
      }
    } finally {
      if (rid === reqIdRef.current) {
        setRunning(false);
      }
    }
  };

  useEffect(() => {
    void executeSuite(presetId, seedCount, airport);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [airport.id]);

  const handleRunSuite = () => {
    void executeSuite(presetId, seedCount, airport);
  };

  const handleSave = async () => {
    if (!suite) return;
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

  const b0 = suite?.modes.find((m) => m.mode === 'B0_NAIVE');
  const opt = suite?.modes.find((m) => m.mode === 'OPTIMIZER');
  const optMl = suite?.modes.find((m) => m.mode === 'OPTIMIZER_ML');

  const delayDeltaVsB0 =
    b0 && optMl && b0.meanDelayMin > 0
      ? (((b0.meanDelayMin - optMl.meanDelayMin) / b0.meanDelayMin) * 100).toFixed(1)
      : '0.0';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#262B36] pb-4">
        <div>
          <h2 className="text-lg font-semibold text-[#F3F4F6]">
            Multi-Seed Evaluation & ML Congestion Benchmark ({airport.iata})
          </h2>
          <p className="text-xs text-[#9CA3AF] mt-1">
            Compares B0 Naive FCFS, B1 Smart Heuristic, CP-SAT + SIPP Optimizer, and ML-assisted Optimizer in Python over independent random seeds.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-[#D1D5DB]">
            <span>Scenario</span>
            <select
              aria-label="Benchmark scenario"
              value={presetId}
              onChange={(e) => setPresetId(e.target.value)}
              className="bg-[#0F1115] border border-[#262B36] rounded px-3 py-1.5 text-xs text-[#F3F4F6]"
            >
              {scenarioPresets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-2 text-xs text-[#D1D5DB]">
            <span>Seeds</span>
            <select
              aria-label="Seed count"
              value={seedCount}
              onChange={(e) => setSeedCount(Number(e.target.value))}
              className="bg-[#0F1115] border border-[#262B36] rounded px-3 py-1.5 text-xs text-[#F3F4F6] font-mono tabular-nums"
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
            className="inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{running ? 'Running Suite...' : 'Run Benchmark Suite'}</span>
          </button>

          <button
            type="button"
            onClick={handleSave}
            disabled={saving || !suite}
            className="inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#161920] hover:bg-[#1E232D] disabled:opacity-50 text-[#D1D5DB] transition-colors whitespace-nowrap shrink-0"
          >
            <CloudUpload className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : 'Save to Cloud'}</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="text-xs text-[#FCA5A5] bg-[#2B1418] border border-[#7F1D1D] rounded px-4 py-2.5">
          {errorMsg}
        </div>
      )}

      {saveMessage && (
        <div className="text-xs text-[#38BDF8] bg-[#161920] border border-[#262B36] rounded px-4 py-2.5">
          {saveMessage}
        </div>
      )}

      {!suite ? (
        <div className="border border-[#262B36] bg-[#161920] rounded p-8 text-center text-xs font-mono text-[#9CA3AF]">
          Executing {seedCount}-seed Python solver suite...
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="border border-[#262B36] bg-[#161920] rounded p-4">
              <div className="text-xs text-[#9CA3AF]">Mean Delay Reduction (vs B0)</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-[#10B981] mt-1">
                -{delayDeltaVsB0}%
              </div>
              <div className="text-xs text-[#6B7280] mt-1 font-mono tabular-nums">
                {b0?.meanDelayMin ?? 0}m → {optMl?.meanDelayMin ?? 0}m avg
              </div>
            </div>

            <div className="border border-[#262B36] bg-[#161920] rounded p-4">
              <div className="text-xs text-[#9CA3AF]">Optimizer Avg Taxi-Out</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-[#F3F4F6] mt-1">
                {opt?.meanTaxiOutMin ?? 0} min
              </div>
              <div className="text-xs text-[#6B7280] mt-1 font-mono tabular-nums">
                B0 Naive: {b0?.meanTaxiOutMin ?? 0} min
              </div>
            </div>

            <div className="border border-[#262B36] bg-[#161920] rounded p-4">
              <div className="text-xs text-[#9CA3AF]">ML Congestion Predictor MAE</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-[#38BDF8] mt-1">
                {suite.mlMetrics.mlMaeSec} s
              </div>
              <div className="text-xs text-[#6B7280] mt-1 font-mono tabular-nums">
                Analytic MAE: {suite.mlMetrics.analyticMaeSec} s (-{suite.mlMetrics.improvementPct}%)
              </div>
            </div>

            <div className="border border-[#262B36] bg-[#161920] rounded p-4">
              <div className="text-xs text-[#9CA3AF]">Hard Validator Violations</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-[#10B981] mt-1">
                {suite.modes.reduce((acc, m) => acc + m.totalViolations, 0)}
              </div>
              <div className="text-xs text-[#6B7280] mt-1">
                Across {suite.seedCount * suite.modes.length} evaluated runs
              </div>
            </div>
          </div>

          <div className="border border-[#262B36] bg-[#161920] rounded overflow-hidden">
            <div className="px-4 py-3 border-b border-[#262B36] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-[#38BDF8]" />
                <h3 className="text-sm font-semibold text-[#F3F4F6]">
                  {suite.scenarioName} · {suite.seedCount}-Seed Spread Table
                </h3>
              </div>
              <span className="text-xs text-[#9CA3AF]">
                All metrics in minutes unless labeled
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#262B36] text-[#9CA3AF] bg-[#12151C]">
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
                <tbody className="divide-y divide-[#262B36] font-mono tabular-nums">
                  {suite.modes.map((m) => (
                    <tr key={m.mode} className="hover:bg-[#1E232D] transition-colors">
                      <td className="py-3 px-4 font-sans font-medium text-[#F3F4F6]">
                        {m.label}
                      </td>
                      <td className="py-3 px-3 text-right text-[#F3F4F6]">
                        {m.meanDelayMin.toFixed(2)}m
                      </td>
                      <td className="py-3 px-3 text-right text-[#9CA3AF]">
                        ±{m.sdDelayMin.toFixed(2)}m
                      </td>
                      <td className="py-3 px-3 text-right text-[#D1D5DB]">
                        {m.p10DelayMin.toFixed(1)}–{m.p90DelayMin.toFixed(1)}m
                      </td>
                      <td className="py-3 px-3 text-right text-[#D1D5DB]">
                        {m.meanTaxiOutMin.toFixed(2)}m
                      </td>
                      <td className="py-3 px-3 text-right text-[#D1D5DB]">
                        {m.meanThroughputPerHr.toFixed(1)}
                      </td>
                      <td
                        className={`py-3 px-3 text-right ${
                          m.totalViolations === 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                        }`}
                      >
                        {m.totalViolations}
                      </td>
                      <td className="py-3 px-4 text-right text-[#9CA3AF]">
                        {m.meanComputeMs.toFixed(1)} ms
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="border border-[#262B36] bg-[#161920] rounded p-5 space-y-2">
            <h3 className="text-sm font-semibold text-[#F3F4F6]">
              ML Congestion Predictor Training Scope
            </h3>
            <p className="text-xs text-[#9CA3AF] leading-relaxed">
              Trained deterministically on {suite.mlMetrics.trainingSamples} simulation-generated movement episodes using a 28-stump gradient-boosted ensemble over active taxi density, runway queue depth, heavy-wake share ahead, single-runway closure state, and bank saturation. Replacing the linear analytic proxy reduces out-of-sample taxi-out prediction error from {suite.mlMetrics.analyticMaeSec}s to {suite.mlMetrics.mlMaeSec}s ({suite.mlMetrics.improvementPct}% reduction), guiding runway selection and stand assignment before congestion materializes.
            </p>
          </div>
        </>
      )}
    </div>
  );
};
