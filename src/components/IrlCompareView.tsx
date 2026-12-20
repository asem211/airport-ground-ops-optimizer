import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, FileSpreadsheet, Play, Radio, Sparkles, Upload } from 'lucide-react';
import {
  DEFAULT_CSV_COLUMN_MAP,
  type IrlCsvColumnMap,
  fetchIrlSampleOnBackend,
  fetchSkylinkScheduleAndCompare,
  runIrlComparisonOnBackend,
} from '../api/backendClient';
import type {
  AirportDefinition,
  ComparisonReport,
  DecisionDiffKind,
  IrlComparisonResult,
  IrlDecisionDiff,
  SkylinkFetchMeta,
} from '../core/types';
import { DownloadReportButtons } from './DownloadReportButtons';
import { formatSimShort } from './formatTime';

interface IrlCompareViewProps {
  airport: AirportDefinition;
  externalComparison?: IrlComparisonResult | null;
  externalReport?: ComparisonReport | null;
  externalMeta?: SkylinkFetchMeta | null;
  onJumpToMap: (
    comparison: IrlComparisonResult,
    diff: IrlDecisionDiff,
    report?: ComparisonReport | null,
    meta?: SkylinkFetchMeta | null,
  ) => void;
}

const DIFF_FILTERS: { id: 'ALL' | DecisionDiffKind; label: string }[] = [
  { id: 'ALL', label: 'All Decisions' },
  { id: 'GATE_REASSIGNMENT', label: 'Gate Reassignment' },
  { id: 'RUNWAY_SWAP', label: 'Runway Swap' },
  { id: 'DEPARTURE_REORDER', label: 'Departure Reorder' },
  { id: 'REMOTE_TOW', label: 'Remote Tow' },
];

function extractCsvHeadersLocal(csvText: string): string[] {
  const firstLine = csvText.split(/\r?\n/).find((l) => l.trim().length > 0);
  if (!firstLine) return [];
  return firstLine.split(',').map((h) => h.trim().replace(/^"|"$/g, ''));
}

function getTodayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export const IrlCompareView: React.FC<IrlCompareViewProps> = ({
  airport,
  externalComparison,
  externalReport,
  externalMeta,
  onJumpToMap,
}) => {
  const [rawText, setRawText] = useState<string>('');
  const [inputFormat, setInputFormat] = useState<'csv' | 'json'>('csv');
  const [colMap, setColMap] = useState<IrlCsvColumnMap>(DEFAULT_CSV_COLUMN_MAP);
  const [filterKind, setFilterKind] = useState<'ALL' | DecisionDiffKind>('ALL');
  const [tableTab, setTableTab] = useState<'flights' | 'diffs'>('flights');
  const [skylinkDate, setSkylinkDate] = useState<string>(getTodayIsoDate);
  const [parseError, setParseError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [comparison, setComparison] = useState<IrlComparisonResult | null>(externalComparison ?? null);
  const [report, setReport] = useState<ComparisonReport | null>(externalReport ?? null);
  const [meta, setMeta] = useState<SkylinkFetchMeta | null>(externalMeta ?? null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const reqIdRef = useRef(0);
  const hydratedExternalRef = useRef<string | null>(null);

  const csvHeaders = useMemo(
    () => (inputFormat === 'csv' ? extractCsvHeadersLocal(rawText) : []),
    [rawText, inputFormat],
  );

  const loadSample = async (targetAirport: AirportDefinition) => {
    const rid = ++reqIdRef.current;
    setLoading(true);
    setParseError(null);
    try {
      const sample = await fetchIrlSampleOnBackend(targetAirport);
      if (rid === reqIdRef.current) {
        setInputFormat('csv');
        setColMap(DEFAULT_CSV_COLUMN_MAP);
        setRawText(sample.csvSample);
        setComparison(sample.comparison);
        setReport(sample.report ?? null);
        setMeta(sample.meta ?? null);
      }
    } catch (err) {
      if (rid === reqIdRef.current) {
        setParseError(err instanceof Error ? err.message : 'Unable to load IRL sample sequence.');
      }
    } finally {
      if (rid === reqIdRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (externalComparison && externalComparison.airportId === airport.id) {
      const key = `${airport.id}:${externalReport?.summary.generatedAtUtc ?? ''}:${externalComparison.optSim.kpis.totalDelayMin}`;
      if (hydratedExternalRef.current !== key) {
        hydratedExternalRef.current = key;
        setComparison(externalComparison);
        setReport(externalReport ?? null);
        setMeta(externalMeta ?? null);
        setLoading(false);
        return;
      }
    }
    if (!externalComparison || externalComparison.airportId !== airport.id) {
      void loadSample(airport);
    }
  }, [airport, externalComparison, externalReport, externalMeta]);

  const handlePullSkylink = async () => {
    const rid = ++reqIdRef.current;
    setLoading(true);
    setParseError(null);
    try {
      const res = await fetchSkylinkScheduleAndCompare({
        airport,
        date: skylinkDate,
        maxFlights: 36,
      });
      if (rid === reqIdRef.current) {
        setComparison(res.comparison);
        setReport(res.report);
        setMeta(res.meta);
        setRawText(res.report.csvReport);
        setInputFormat('csv');
        setTableTab('flights');
      }
    } catch (err) {
      if (rid === reqIdRef.current) {
        setParseError(err instanceof Error ? err.message : 'SkyLink API request failed.');
      }
    } finally {
      if (rid === reqIdRef.current) setLoading(false);
    }
  };

  const handleLoadSample = () => {
    void loadSample(airport);
  };

  const handleUploadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result ?? '');
      const trimmed = content.trim();
      setInputFormat(trimmed.startsWith('[') || trimmed.startsWith('{') ? 'json' : 'csv');
      setRawText(content);
      setParseError(null);
    };
    reader.readAsText(file);
  };

  const handleRunComparison = async () => {
    setParseError(null);
    const trimmed = rawText.trim();
    if (!trimmed) {
      setParseError('Paste or upload a CSV/JSON flight movement sequence first.');
      return;
    }
    const rid = ++reqIdRef.current;
    setLoading(true);
    try {
      const fmt = inputFormat === 'json' || trimmed.startsWith('[') || trimmed.startsWith('{') ? 'json' : 'csv';
      const res = await runIrlComparisonOnBackend(airport, trimmed, fmt, colMap);
      if (rid === reqIdRef.current) {
        setComparison(res.comparison);
        setReport(res.report ?? null);
        setMeta(res.meta ?? null);
      }
    } catch (err) {
      if (rid === reqIdRef.current) {
        setParseError(err instanceof Error ? err.message : 'Unable to parse IRL movement data.');
      }
    } finally {
      if (rid === reqIdRef.current) setLoading(false);
    }
  };

  const visibleDiffs = useMemo(() => {
    if (!comparison) return [];
    if (filterKind === 'ALL') return comparison.diffs;
    return comparison.diffs.filter((d) => d.kind === filterKind);
  }, [comparison, filterKind]);

  const flightRows = report?.flightRows ?? [];
  const airportCode = airport.icao || airport.iata;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#262B36] pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold text-[#F3F4F6]">
              IRL Replay &amp; Counterfactual Optimizer Comparison ({airportCode})
            </h2>
            {meta?.source === 'skylink_v3.1' && (
              <span className="px-2 py-0.5 text-[10px] font-mono font-semibold rounded bg-[#0F1115] border border-[#38BDF8]/50 text-[#38BDF8]">
                SKYLINK LIVE · {meta.date}
              </span>
            )}
          </div>
          <p className="text-xs text-[#9CA3AF] mt-0.5">
            Pull real schedules via SkyLink API or load logs to compare actual vs. simulated delays, gate assignments, runways, and export full CSV/JSON reports.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 border border-[#38BDF8]/40 bg-[#0F1115] rounded px-2 py-1">
            <input
              type="date"
              aria-label="SkyLink date"
              value={skylinkDate}
              onChange={(e) => setSkylinkDate(e.target.value)}
              className="bg-transparent text-[11px] font-mono text-[#E5E7EB] focus:outline-none [color-scheme:dark]"
            />
            <button
              type="button"
              data-testid="irl-view-pull-skylink"
              onClick={() => void handlePullSkylink()}
              disabled={loading}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white whitespace-nowrap"
            >
              <Radio className="w-3.5 h-3.5" /> Pull SkyLink Day
            </button>
          </div>

          <button
            type="button"
            onClick={handleLoadSample}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#161920] hover:bg-[#1E232D] disabled:opacity-60 text-[#D1D5DB]"
          >
            <Sparkles className="w-3.5 h-3.5 text-[#38BDF8]" /> Sample
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.json,text/csv,application/json"
            onChange={handleUploadFile}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#161920] hover:bg-[#1E232D] text-[#D1D5DB]"
          >
            <Upload className="w-3.5 h-3.5" /> Upload
          </button>

          <DownloadReportButtons report={report} />

          <button
            type="button"
            onClick={() => void handleRunComparison()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded bg-[#10B981] hover:bg-[#059669] disabled:opacity-60 text-[#0F1115]"
          >
            <Play className="w-3.5 h-3.5" /> {loading ? 'Computing...' : 'Re-Run'}
          </button>
        </div>
      </div>

      {parseError && (
        <div
          role="alert"
          className="text-xs text-[#FCA5A5] bg-[#2B1418] border border-[#7F1D1D] rounded px-4 py-2.5"
        >
          {parseError}
        </div>
      )}

      {!comparison ? (
        <div className="border border-[#262B36] bg-[#161920] rounded p-8 text-center text-xs font-mono text-[#9CA3AF]">
          Running Python IRL counterfactual replay...
        </div>
      ) : (
        <>
          {/* Headline Delta Cards */}
          <section aria-label="IRL vs Optimizer Deltas" className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="border border-[#262B36] bg-[#161920] rounded px-4 py-3">
              <div className="text-xs text-[#9CA3AF]">Total Delay Delta</div>
              <div
                className={`text-xl font-semibold font-mono tabular-nums mt-0.5 ${
                  comparison.deltas.totalDelaySavedMin >= 0 ? 'text-[#10B981]' : 'text-[#F59E0B]'
                }`}
              >
                {comparison.deltas.totalDelaySavedMin > 0
                  ? `-${comparison.deltas.totalDelaySavedMin} min`
                  : comparison.deltas.totalDelaySavedMin < 0
                    ? `+${Math.abs(comparison.deltas.totalDelaySavedMin)} min`
                    : '0 min'}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-[#6B7280] mt-0.5">
                {comparison.irlSim.kpis.totalDelayMin}m → {comparison.optSim.kpis.totalDelayMin}m
              </div>
            </div>

            <div className="border border-[#262B36] bg-[#161920] rounded px-4 py-3">
              <div className="text-xs text-[#9CA3AF]">Avg Taxi-Out Delta</div>
              <div
                className={`text-xl font-semibold font-mono tabular-nums mt-0.5 ${
                  comparison.deltas.avgTaxiOutSavedMin >= 0 ? 'text-[#38BDF8]' : 'text-[#F59E0B]'
                }`}
              >
                {comparison.deltas.avgTaxiOutSavedMin > 0
                  ? `-${comparison.deltas.avgTaxiOutSavedMin} min`
                  : comparison.deltas.avgTaxiOutSavedMin < 0
                    ? `+${Math.abs(comparison.deltas.avgTaxiOutSavedMin)} min`
                    : '0 min'}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-[#6B7280] mt-0.5">
                {comparison.irlSim.kpis.avgTaxiOutMin}m → {comparison.optSim.kpis.avgTaxiOutMin}m
              </div>
            </div>

            <div className="border border-[#262B36] bg-[#161920] rounded px-4 py-3">
              <div className="text-xs text-[#9CA3AF]">Throughput Gain</div>
              <div
                className={`text-xl font-semibold font-mono tabular-nums mt-0.5 ${
                  comparison.deltas.throughputGainPerHr >= 0 ? 'text-[#10B981]' : 'text-[#F59E0B]'
                }`}
              >
                {comparison.deltas.throughputGainPerHr >= 0 ? '+' : ''}
                {comparison.deltas.throughputGainPerHr} ops/hr
              </div>
              <div className="text-[11px] font-mono tabular-nums text-[#6B7280] mt-0.5">
                {comparison.irlSim.kpis.throughputPerHr} → {comparison.optSim.kpis.throughputPerHr}
              </div>
            </div>

            <div className="border border-[#262B36] bg-[#161920] rounded px-4 py-3">
              <div className="text-xs text-[#9CA3AF]">Peak Queue Reduction</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-[#10B981] mt-0.5">
                {comparison.deltas.peakQueueReduction > 0
                  ? `-${comparison.deltas.peakQueueReduction} acft`
                  : '0 acft'}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-[#6B7280] mt-0.5">
                {comparison.irlSim.kpis.maxRunwayQueue} → {comparison.optSim.kpis.maxRunwayQueue} max queue
              </div>
            </div>

            <div className="col-span-2 lg:col-span-1 border border-[#262B36] bg-[#161920] rounded px-4 py-3">
              <div className="text-xs text-[#9CA3AF]">Gate Change Churn</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-[#F59E0B] mt-0.5">
                {comparison.deltas.gateChangeChurnCount} gates
              </div>
              <div className="text-[11px] font-mono tabular-nums text-[#6B7280] mt-0.5">
                {comparison.optSim.kpis.validatorViolations} validator violations
              </div>
            </div>
          </section>

          {/* Comparison Table (Flight-by-Flight Delays & Gates OR Decision Diffs) */}
          <div className="border border-[#262B36] bg-[#161920] rounded overflow-hidden">
            <div className="px-4 py-3 border-b border-[#262B36] flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex p-0.5 rounded bg-[#0F1115] border border-[#262B36]">
                <button
                  type="button"
                  onClick={() => setTableTab('flights')}
                  className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                    tableTab === 'flights'
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                  }`}
                >
                  Actual vs Simulated ({flightRows.length})
                </button>
                <button
                  type="button"
                  onClick={() => setTableTab('diffs')}
                  className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                    tableTab === 'diffs'
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                  }`}
                >
                  Decision Diffs ({comparison.diffs.length})
                </button>
              </div>

              {tableTab === 'diffs' && (
                <div className="flex flex-wrap gap-1">
                  {DIFF_FILTERS.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setFilterKind(f.id)}
                      className={`px-2 py-1 text-[11px] rounded transition-colors ${
                        filterKind === f.id
                          ? 'bg-[#2563EB] text-white font-medium'
                          : 'bg-[#0F1115] text-[#9CA3AF] border border-[#262B36] hover:text-white'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              )}

              {tableTab === 'flights' && report && (
                <div className="text-[11px] font-mono text-[#9CA3AF]">
                  {report.summary.delayImprovedFlights}/{report.summary.flightCount} flights reduced delay ·{' '}
                  {report.summary.gateChangedFlights} gate assignments changed
                </div>
              )}
            </div>

            {tableTab === 'flights' ? (
              <div className="overflow-x-auto max-h-[420px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-[#12151C] border-b border-[#262B36] text-[#9CA3AF]">
                    <tr>
                      <th className="py-2 px-3 font-medium">Flight</th>
                      <th className="py-2 px-3 font-medium">Sched / Actual</th>
                      <th className="py-2 px-3 font-medium">Actual Delay</th>
                      <th className="py-2 px-3 font-medium">Sim Delay</th>
                      <th className="py-2 px-3 font-medium text-right">Delay Diff</th>
                      <th className="py-2 px-3 font-medium">Actual Gate → Sim Gate</th>
                      <th className="py-2 px-3 font-medium">Runway</th>
                      <th className="py-2 px-3 font-medium text-right">Taxi Saved</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#262B36] font-mono tabular-nums">
                    {flightRows.map((row) => (
                      <tr key={row.flightId} className="hover:bg-[#1E232D]">
                        <td className="py-2 px-3">
                          <div className="font-semibold text-[#F3F4F6]">{row.callsign}</div>
                          <div className="text-[10px] text-[#9CA3AF]">
                            {row.aircraftType} {row.originDest ? `· ${row.originDest}` : ''}
                          </div>
                        </td>
                        <td className="py-2 px-3 text-[11px] text-[#D1D5DB]">
                          <div>{row.scheduledDeparture.slice(0, 5)} sched</div>
                          <div className="text-[#9CA3AF]">{row.actualAtot.slice(0, 5)} → {row.simTtot.slice(0, 5)}</div>
                        </td>
                        <td className="py-2 px-3 text-[#F59E0B]">{row.actualDelayMin}m</td>
                        <td className="py-2 px-3 text-[#38BDF8]">{row.simDelayMin}m</td>
                        <td className="py-2 px-3 text-right">
                          <span className={row.delaySavedMin >= 0 ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                            {row.delaySavedMin > 0
                              ? `-${row.delaySavedMin}m`
                              : row.delaySavedMin < 0
                                ? `+${Math.abs(row.delaySavedMin)}m`
                                : '0m'}
                          </span>
                        </td>
                        <td className="py-2 px-3">
                          <div className="flex items-center gap-1.5">
                            <span className={row.gateChanged ? 'text-[#F59E0B]' : 'text-[#9CA3AF]'}>
                              {row.actualGateRaw !== row.actualGateMatched
                                ? `${row.actualGateRaw} (${row.actualGateMatched})`
                                : row.actualGateMatched}
                            </span>
                            <span className="text-[#6B7280]">→</span>
                            <span className={row.gateChanged ? 'text-[#10B981] font-semibold' : 'text-[#D1D5DB]'}>
                              {row.simGate}
                            </span>
                          </div>
                        </td>
                        <td className="py-2 px-3 text-[11px]">
                          {row.runwayChanged ? (
                            <span className="text-[#38BDF8]">
                              {row.actualRunway} → {row.simRunway}
                            </span>
                          ) : (
                            <span className="text-[#9CA3AF]">{row.simRunway}</span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right">
                          <span className={row.taxiSavedMin >= 0 ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                            {row.taxiSavedMin > 0
                              ? `-${row.taxiSavedMin}m`
                              : row.taxiSavedMin < 0
                                ? `+${Math.abs(row.taxiSavedMin)}m`
                                : '0m'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[420px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-[#12151C] border-b border-[#262B36] text-[#9CA3AF]">
                    <tr>
                      <th className="py-2 px-3 font-medium">Flight</th>
                      <th className="py-2 px-3 font-medium">Decision Type</th>
                      <th className="py-2 px-3 font-medium">IRL Baseline</th>
                      <th className="py-2 px-3 font-medium">Optimizer</th>
                      <th className="py-2 px-3 font-medium text-right">Impact</th>
                      <th className="py-2 px-3 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#262B36] font-mono tabular-nums">
                    {visibleDiffs.map((diff) => (
                      <tr key={diff.id} className="hover:bg-[#1E232D]">
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-[#F3F4F6]">{diff.callsign}</div>
                          <div className="text-[10px] text-[#9CA3AF]">
                            {diff.aircraftType} · {formatSimShort(diff.timeSec)}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-sans">
                          <span className="inline-block whitespace-nowrap px-1.5 py-0.5 text-[10px] font-mono rounded border border-[#262B36] bg-[#0F1115] text-[#38BDF8]">
                            {diff.kind.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-[#F59E0B]">{diff.irlDecision}</td>
                        <td className="py-2.5 px-3 text-[#10B981]">{diff.optimizerDecision}</td>
                        <td className="py-2.5 px-3 text-right">
                          <span className={diff.delaySavedMin >= 0 ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                            {diff.delaySavedMin >= 0 ? `-${diff.delaySavedMin}m` : `+${Math.abs(diff.delaySavedMin)}m`}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => onJumpToMap(comparison, diff, report, meta)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-sans font-medium rounded border border-[#262B36] bg-[#0F1115] hover:border-[#38BDF8] text-[#F3F4F6] whitespace-nowrap"
                          >
                            Jump to Map <ArrowRight className="w-3 h-3" />
                          </button>
                        </td>
                      </tr>
                    ))}
                    {visibleDiffs.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-8 text-center font-sans text-xs text-[#9CA3AF]">
                          No differences found for this filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Input & Column Mapping */}
          <div className="border border-[#262B36] bg-[#161920] rounded p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F3F4F6]">
                <FileSpreadsheet className="w-4 h-4 text-[#38BDF8]" />
                <span>IRL Movement Log &amp; Column Mapping</span>
              </div>
              <span className="text-[11px] font-mono text-[#9CA3AF]">
                {inputFormat.toUpperCase()}
              </span>
            </div>

            <textarea
              aria-label="IRL CSV or JSON flight data"
              rows={4}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              className="w-full bg-[#0F1115] border border-[#262B36] rounded p-2.5 text-[11px] font-mono text-[#D1D5DB] focus:outline-none focus:border-[#38BDF8]"
            />

            {csvHeaders.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 pt-1 text-[11px]">
                {(
                  [
                    ['callsign', 'Callsign'],
                    ['aircraftType', 'Aircraft Type'],
                    ['scheduledTime', 'Sched Dep'],
                    ['actualAobt', 'Actual AOBT'],
                    ['assignedGate', 'IRL Gate'],
                    ['assignedRunway', 'IRL Runway'],
                  ] as const
                ).map(([field, label]) => (
                  <label key={field} className="space-y-0.5">
                    <span className="text-[#9CA3AF] block">{label}</span>
                    <select
                      value={colMap[field]}
                      onChange={(e) => setColMap({ ...colMap, [field]: e.target.value })}
                      className="w-full bg-[#0F1115] border border-[#262B36] rounded px-1.5 py-1 font-mono text-[#F3F4F6]"
                    >
                      {csvHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                      {!csvHeaders.includes(colMap[field]) && (
                        <option value={colMap[field]}>{colMap[field]}</option>
                      )}
                    </select>
                  </label>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
