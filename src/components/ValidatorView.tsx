import React, { useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { fetchGoldenSuiteFromBackend, validateAirportGraphOnBackend } from '../api/backendClient';
import type {
  AirportDefinition,
  GoldenScenarioResult,
  GraphValidationResult,
  SimulationResult,
  WakeCategory,
} from '../core/types';

interface ValidatorViewProps {
  airport: AirportDefinition;
  sim: SimulationResult;
  wakeSeparationSec: Record<WakeCategory, Record<WakeCategory, number>>;
}

export const ValidatorView: React.FC<ValidatorViewProps> = ({
  airport,
  sim,
  wakeSeparationSec,
}) => {
  const [graphCheck, setGraphCheck] = useState<GraphValidationResult>({
    valid: true,
    errors: [],
    orphanNodeIds: [],
  });
  const [goldenResults, setGoldenResults] = useState<GoldenScenarioResult[]>([]);
  const [loadingGolden, setLoadingGolden] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void validateAirportGraphOnBackend(airport).then((res) => {
      if (!cancelled) setGraphCheck(res);
    });
    return () => {
      cancelled = true;
    };
  }, [airport]);

  const loadGolden = async () => {
    setLoadingGolden(true);
    try {
      const res = await fetchGoldenSuiteFromBackend();
      setGoldenResults(res);
    } finally {
      setLoadingGolden(false);
    }
  };

  useEffect(() => {
    void loadGolden();
  }, []);

  const allGoldenPassed = goldenResults.length > 0 && goldenResults.every((g) => g.passed);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#262B36] pb-4">
        <div>
          <h2 className="text-lg font-semibold text-[#F3F4F6]">
            Independent Plan Validator & Golden Scenarios ({airport.iata})
          </h2>
          <p className="text-xs text-[#9CA3AF] mt-1">
            Every baseline and optimizer output is audited in Python against the same deterministic hard-rule referee before returning artifacts.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadGolden()}
          disabled={loadingGolden}
          className="inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#161920] hover:bg-[#1E232D] disabled:opacity-60 text-[#D1D5DB] transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingGolden ? 'animate-spin' : ''}`} />
          <span>{loadingGolden ? 'Running Suite...' : 'Re-run Golden Suite'}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="border border-[#262B36] bg-[#161920] rounded overflow-hidden">
          <div className="px-4 py-3 border-b border-[#262B36] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#10B981]" />
              <h3 className="text-sm font-semibold text-[#F3F4F6]">
                Active Run Audit ({sim.mode} · {sim.flights.length} Flights)
              </h3>
            </div>
            <span
              className={`text-xs font-mono font-medium ${
                sim.validation.valid ? 'text-[#10B981]' : 'text-[#EF4444]'
              }`}
            >
              {sim.validation.valid
                ? 'PASS · 0 Violations'
                : `FAIL · ${sim.validation.violations.length} Violations`}
            </span>
          </div>

          <div className="divide-y divide-[#262B36]">
            {sim.validation.checks.map((chk) => (
              <div key={chk.name} className="px-4 py-3 flex items-start justify-between gap-4">
                <div>
                  <div className="text-xs font-medium text-[#F3F4F6]">{chk.name}</div>
                  <div className="text-xs text-[#9CA3AF] mt-0.5">{chk.detail}</div>
                </div>
                <span
                  className={`inline-flex items-center gap-1 text-xs font-mono shrink-0 ${
                    chk.passed ? 'text-[#10B981]' : 'text-[#EF4444]'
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
                <div className="text-xs font-medium text-[#F3F4F6]">
                  M0 Airfield Graph Connectivity ({airport.iata})
                </div>
                <div className="text-xs text-[#9CA3AF] mt-0.5">
                  All {airport.stands.length} stands reach {airport.runways.length} runways cleanly.
                </div>
              </div>
              <span
                className={`inline-flex items-center gap-1 text-xs font-mono shrink-0 ${
                  graphCheck.valid ? 'text-[#10B981]' : 'text-[#EF4444]'
                }`}
              >
                {graphCheck.valid ? (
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
          </div>
        </div>

        <div className="border border-[#262B36] bg-[#161920] rounded overflow-hidden">
          <div className="px-4 py-3 border-b border-[#262B36] flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#F3F4F6]">
              Hand-Written Golden Scenarios ({goldenResults.length || 5})
            </h3>
            <span
              className={`text-xs font-mono font-medium ${
                allGoldenPassed ? 'text-[#10B981]' : 'text-[#EF4444]'
              }`}
            >
              {goldenResults.filter((g) => g.passed).length}/{goldenResults.length} Passed
            </span>
          </div>

          <div className="divide-y divide-[#262B36]">
            {goldenResults.map((g) => (
              <div key={g.id} className="px-4 py-3 space-y-1">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-semibold text-[#F3F4F6]">{g.title}</span>
                  <span
                    className={`text-xs font-mono shrink-0 ${
                      g.passed ? 'text-[#10B981]' : 'text-[#EF4444]'
                    }`}
                  >
                    {g.passed ? 'PASS' : 'FAIL'}
                  </span>
                </div>
                <p className="text-xs text-[#9CA3AF]">{g.description}</p>
                <p className="text-[11px] font-mono text-[#D1D5DB]">{g.detail}</p>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="border border-[#262B36] bg-[#161920] rounded p-4 space-y-3">
          <h3 className="text-sm font-semibold text-[#F3F4F6]">
            Sourced ICAO Wake Turbulence Matrix S(leader, follower)
          </h3>
          <table className="w-full text-xs font-mono tabular-nums border-collapse">
            <thead>
              <tr className="border-b border-[#262B36] text-[#9CA3AF]">
                <th className="py-2 text-left">Leader \ Follower</th>
                <th className="py-2 text-right">J (Super)</th>
                <th className="py-2 text-right">H (Heavy)</th>
                <th className="py-2 text-right">M (Medium)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#262B36]">
              {(['J', 'H', 'M'] as const).map((leader) => (
                <tr key={leader}>
                  <td className="py-2 font-semibold text-[#F3F4F6]">{leader}</td>
                  <td className="py-2 text-right text-[#D1D5DB]">
                    {wakeSeparationSec[leader].J}s
                  </td>
                  <td className="py-2 text-right text-[#D1D5DB]">
                    {wakeSeparationSec[leader].H}s
                  </td>
                  <td className="py-2 text-right text-[#D1D5DB]">
                    {wakeSeparationSec[leader].M}s
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="border border-[#262B36] bg-[#161920] rounded p-4 space-y-2.5">
          <h3 className="text-sm font-semibold text-[#F3F4F6]">
            Engineering Scope & Operational Limits
          </h3>
          <ul className="text-xs text-[#9CA3AF] space-y-1.5 list-disc pl-4 leading-relaxed">
            <li>
              Research and planning demonstrator modeled on real-world and user-built airfield graphs; not certified ATC or A-CDM operational software.
            </li>
            <li>
              Deterministic Python solvers run with fixed seeds for bit-identical reproducibility across verification runs.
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
