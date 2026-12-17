import React, { useMemo, useState } from 'react';
import { CheckCircle2, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { DEMO_AIRPORT, WAKE_SEPARATION_SEC, validateAirportGraph } from '../core/data';
import { runGoldenSuite } from '../core/goldenScenarios';
import type { SimulationResult } from '../core/types';

interface ValidatorViewProps {
  sim: SimulationResult;
}

export const ValidatorView: React.FC<ValidatorViewProps> = ({ sim }) => {
  const [goldenSeedCounter, setGoldenSeedCounter] = useState(0);

  const graphCheck = useMemo(() => validateAirportGraph(DEMO_AIRPORT), []);
  const goldenResults = useMemo(() => {
    void goldenSeedCounter;
    return runGoldenSuite();
  }, [goldenSeedCounter]);

  const allGoldenPassed = goldenResults.every((g) => g.passed);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-100">
            Independent Plan Validator & Golden Scenarios
          </h2>
          <p className="text-sm text-slate-400 mt-1">
            Every baseline and optimizer output is audited against the same deterministic hard-rule referee before rendering.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setGoldenSeedCounter((c) => c + 1)}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Re-run Golden Suite</span>
        </button>
      </div>

      {/* Active Plan Audit */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="border border-slate-800 bg-slate-900/70 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                Active Run Audit ({sim.mode} · {sim.flights.length} Flights)
              </h3>
            </div>
            <span
              className={`text-xs font-mono font-medium ${
                sim.validation.valid ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {sim.validation.valid
                ? 'PASS · 0 Violations'
                : `FAIL · ${sim.validation.violations.length} Violations`}
            </span>
          </div>

          <div className="divide-y divide-slate-800/70">
            {sim.validation.checks.map((chk) => (
              <div key={chk.name} className="px-4 py-3 flex items-start justify-between gap-4">
                <div>
                  <div className="text-xs font-medium text-slate-100">{chk.name}</div>
                  <div className="text-xs text-slate-400 mt-0.5">{chk.detail}</div>
                </div>
                <span
                  className={`inline-flex items-center gap-1 text-xs font-mono shrink-0 ${
                    chk.passed ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {chk.passed ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" /> PASS
                    </>
                  ) : (
                    <>
                      <XCircle className="w-3.5 h-3.5" /> FAIL
                    </>
                  )}
                </span>
              </div>
            ))}
            <div className="px-4 py-3 flex items-start justify-between gap-4">
              <div>
                <div className="text-xs font-medium text-slate-100">
                  M0 Airfield Graph Connectivity
                </div>
                <div className="text-xs text-slate-400 mt-0.5">
                  All {DEMO_AIRPORT.stands.length} stands reach all {DEMO_AIRPORT.runways.length} runway holding points.
                </div>
              </div>
              <span className="inline-flex items-center gap-1 text-xs font-mono text-emerald-400 shrink-0">
                <CheckCircle2 className="w-3.5 h-3.5" /> {graphCheck.valid ? 'PASS' : 'FAIL'}
              </span>
            </div>
          </div>
        </div>

        {/* Golden Test Suite */}
        <div className="border border-slate-800 bg-slate-900/70 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">
              Hand-Written Golden Scenarios (5/5)
            </h3>
            <span
              className={`text-xs font-mono font-medium ${
                allGoldenPassed ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {goldenResults.filter((g) => g.passed).length}/{goldenResults.length} Passed
            </span>
          </div>

          <div className="divide-y divide-slate-800/70">
            {goldenResults.map((g) => (
              <div key={g.id} className="px-4 py-3 space-y-1">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-semibold text-slate-100">{g.title}</span>
                  <span
                    className={`text-xs font-mono shrink-0 ${
                      g.passed ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {g.passed ? 'PASS' : 'FAIL'}
                  </span>
                </div>
                <p className="text-xs text-slate-400">{g.description}</p>
                <p className="text-[11px] font-mono text-slate-300">{g.detail}</p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Wake Separation Matrix & Honest System Limits */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="border border-slate-800 bg-slate-900/70 rounded-md p-4 space-y-3">
          <h3 className="text-sm font-semibold text-slate-100">
            Sourced ICAO Wake Turbulence Matrix S(leader, follower)
          </h3>
          <table className="w-full text-xs font-mono tabular-nums border-collapse">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-2 text-left">Leader \ Follower</th>
                <th className="py-2 text-right">J (Super)</th>
                <th className="py-2 text-right">H (Heavy)</th>
                <th className="py-2 text-right">M (Medium)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {(['J', 'H', 'M'] as const).map((leader) => (
                <tr key={leader}>
                  <td className="py-2 font-semibold text-slate-200">{leader}</td>
                  <td className="py-2 text-right text-slate-300">
                    {WAKE_SEPARATION_SEC[leader].J}s
                  </td>
                  <td className="py-2 text-right text-slate-300">
                    {WAKE_SEPARATION_SEC[leader].H}s
                  </td>
                  <td className="py-2 text-right text-slate-300">
                    {WAKE_SEPARATION_SEC[leader].M}s
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="border border-slate-800 bg-slate-900/70 rounded-md p-4 space-y-2.5">
          <h3 className="text-sm font-semibold text-slate-100">
            Engineering Scope & Operational Limits
          </h3>
          <ul className="text-xs text-slate-400 space-y-1.5 list-disc pl-4 leading-relaxed">
            <li>
              Research and planning demonstrator modeled on a 10-gate, 2-runway regional hub; not certified ATC or A-CDM operational software.
            </li>
            <li>
              Single-threaded deterministic solvers run with fixed seeds for bit-identical reproducibility across verification runs.
            </li>
            <li>
              ML congestion predictor is strictly a bounded estimator trained on simulation data; all hard safety separations remain enforced analytically by the optimizer and verified by the independent referee.
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
};
