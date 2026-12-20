import { useState, type ChangeEvent } from 'react';
import { FileUp, Loader2, Play, Radio, Sparkles, X } from 'lucide-react';
import {
  DEFAULT_CSV_COLUMN_MAP,
  fetchIrlSampleOnBackend,
  fetchSkylinkScheduleAndCompare,
  runIrlComparisonOnBackend,
} from '../api/backendClient';
import type {
  AirportDefinition,
  ComparisonReport,
  IrlComparisonResult,
  SkylinkFetchMeta,
} from '../core/types';

interface ImportIrlDayModalProps {
  open: boolean;
  airport: AirportDefinition;
  onClose: () => void;
  onLoaded: (
    comparison: IrlComparisonResult,
    sourceLabel: string,
    report?: ComparisonReport,
    meta?: SkylinkFetchMeta,
  ) => void;
}

function getTodayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function ImportIrlDayModal({
  open,
  airport,
  onClose,
  onLoaded,
}: ImportIrlDayModalProps) {
  const [inputFormat, setInputFormat] = useState<'csv' | 'json'>('csv');
  const [rawText, setRawText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [skylinkDate, setSkylinkDate] = useState<string>(getTodayIsoDate);
  const [maxFlights, setMaxFlights] = useState<number>(36);
  const [loadingSkylink, setLoadingSkylink] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);
  const [loadingCustom, setLoadingCustom] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const isBusy = loadingSkylink || loadingSample || loadingCustom;
  const airportCode = airport.icao || airport.iata;

  const handlePullSkylink = async () => {
    setError(null);
    setLoadingSkylink(true);
    try {
      const res = await fetchSkylinkScheduleAndCompare({
        airport,
        date: skylinkDate,
        maxFlights,
      });
      onLoaded(
        res.comparison,
        `SkyLink API (${airportCode} · ${res.meta.date || skylinkDate})`,
        res.report,
        res.meta,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch schedule from SkyLink API.');
    } finally {
      setLoadingSkylink(false);
    }
  };

  const handleLoadSample = async () => {
    setError(null);
    setLoadingSample(true);
    try {
      const res = await fetchIrlSampleOnBackend(airport);
      onLoaded(
        res.comparison,
        `Sample IRL Day (${airportCode})`,
        res.report,
        res.meta,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load sample IRL day.');
    } finally {
      setLoadingSample(false);
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      setRawText(text);
      setFileName(file.name);
      if (file.name.toLowerCase().endsWith('.json') || text.trim().startsWith('[') || text.trim().startsWith('{')) {
        setInputFormat('json');
      } else {
        setInputFormat('csv');
      }
    } catch {
      setError('Could not read the selected file.');
    } finally {
      e.target.value = '';
    }
  };

  const handleSimulateCustom = async () => {
    const trimmed = rawText.trim();
    if (!trimmed) {
      setError('Paste CSV/JSON flight records or upload a file first.');
      return;
    }
    setError(null);
    setLoadingCustom(true);
    try {
      const res = await runIrlComparisonOnBackend(
        airport,
        trimmed,
        inputFormat,
        DEFAULT_CSV_COLUMN_MAP,
      );
      onLoaded(
        res.comparison,
        fileName || `Imported ${inputFormat.toUpperCase()} Log`,
        res.report,
        res.meta,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to simulate imported IRL day.');
    } finally {
      setLoadingCustom(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-irl-title"
      className="fixed inset-0 z-[1300] bg-black/70 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isBusy) onClose();
      }}
    >
      <div className="w-full max-w-2xl border border-[#262B36] bg-[#161920] rounded shadow-xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-5 py-3.5 border-b border-[#262B36] flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2 id="import-irl-title" className="text-sm font-semibold text-[#F3F4F6]">
              Import Real-World Day into Live Airfield
            </h2>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Pull a live day schedule from SkyLink API, load a sample bank, or upload CSV/JSON for {airport.name} ({airportCode}).
            </p>
          </div>
          <button
            type="button"
            aria-label="Close modal"
            disabled={isBusy}
            onClick={onClose}
            className="p-1.5 rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#9CA3AF] hover:text-[#F3F4F6] disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {/* Live SkyLink API Pull */}
          <div className="border border-[#38BDF8]/40 bg-[#0F1115] rounded p-3.5 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-0.5 min-w-[220px] flex-1">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#38BDF8]">
                  <Radio className="w-3.5 h-3.5" />
                  <span>Pull Live Schedule via SkyLink API v3.1</span>
                </div>
                <p className="text-[11px] text-[#9CA3AF]">
                  Fetches real departures &amp; arrivals for <span className="font-mono text-[#E5E7EB]">{airportCode}</span> using your server-side <span className="font-mono">SKYLINK_API_KEY</span>, simulates it, and builds a downloadable delay &amp; gate comparison report.
                </p>
              </div>
              <button
                type="button"
                data-testid="pull-skylink-btn"
                disabled={isBusy}
                onClick={() => void handlePullSkylink()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white whitespace-nowrap shrink-0"
              >
                {loadingSkylink ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Radio className="w-3.5 h-3.5" />
                )}
                <span>{loadingSkylink ? 'Fetching & Simulating...' : 'Pull SkyLink & Simulate'}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[#262B36] text-xs">
              <label className="flex items-center gap-1.5 text-[#9CA3AF]">
                <span>Date (UTC)</span>
                <input
                  type="date"
                  aria-label="SkyLink schedule date"
                  value={skylinkDate}
                  onChange={(e) => setSkylinkDate(e.target.value)}
                  className="bg-[#161920] border border-[#262B36] rounded px-2 py-1 text-xs font-mono text-[#F3F4F6] [color-scheme:dark]"
                />
              </label>

              <label className="flex items-center gap-1.5 text-[#9CA3AF]">
                <span>Max Flights</span>
                <select
                  aria-label="Maximum SkyLink flights to simulate"
                  value={maxFlights}
                  onChange={(e) => setMaxFlights(Number(e.target.value))}
                  className="bg-[#161920] border border-[#262B36] rounded px-2 py-1 text-xs font-mono text-[#F3F4F6]"
                >
                  <option value={24}>24 flights</option>
                  <option value={36}>36 flights</option>
                  <option value={48}>48 flights</option>
                  <option value={60}>60 flights</option>
                </select>
              </label>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="border border-[#DC2626]/60 bg-[#2B1418] text-[#FCA5A5] rounded px-3 py-2 text-xs"
            >
              {error}
            </div>
          )}

          {/* Quick realistic sample */}
          <div className="border border-[#262B36] bg-[#0F1115] rounded p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5 min-w-[220px] flex-1">
              <div className="text-xs font-medium text-[#F3F4F6]">
                Load Realistic IRL Day (Sample)
              </div>
              <p className="text-[11px] text-[#9CA3AF]">
                Generates a baseline bank matched to {airport.stands.length} stands and {airport.runways.length} runways with downloadable CSV/JSON comparison.
              </p>
            </div>
            <button
              type="button"
              data-testid="load-sample-irl-btn"
              disabled={isBusy}
              onClick={() => void handleLoadSample()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#161920] hover:bg-[#1E232D] disabled:opacity-60 text-[#E5E7EB] whitespace-nowrap shrink-0"
            >
              {loadingSample ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-[#38BDF8]" />
              )}
              <span>{loadingSample ? 'Simulating...' : 'Load Sample Day'}</span>
            </button>
          </div>

          {/* Custom CSV / JSON upload */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-[#D1D5DB]">Custom Flight Log</span>
                <div className="inline-flex p-0.5 rounded bg-[#0F1115] border border-[#262B36]">
                  <button
                    type="button"
                    onClick={() => setInputFormat('csv')}
                    className={`px-2 py-0.5 text-[11px] font-mono rounded ${
                      inputFormat === 'csv'
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                    }`}
                  >
                    CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => setInputFormat('json')}
                    className={`px-2 py-0.5 text-[11px] font-mono rounded ${
                      inputFormat === 'json'
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                    }`}
                  >
                    JSON
                  </button>
                </div>
              </div>

              <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#D1D5DB] cursor-pointer whitespace-nowrap">
                <FileUp className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>{fileName ? `Replace (${fileName})` : 'Upload CSV / JSON'}</span>
                <input
                  type="file"
                  accept=".csv,.json,.txt"
                  onChange={(e) => void handleFileChange(e)}
                  className="hidden"
                />
              </label>
            </div>

            <textarea
              aria-label="Paste IRL flight log data"
              value={rawText}
              onChange={(e) => {
                setRawText(e.target.value);
                setError(null);
              }}
              rows={5}
              placeholder={
                inputFormat === 'csv'
                  ? 'Callsign,AircraftType,OriginDest,ScheduledDeparture,ActualAOBT,ActualATOT,AssignedGate,AssignedRunway,TaxiwayPath\nDLH101,A320,LHR,08:00,08:04,08:19,G102,26R,A1>A2>26R'
                  : '[{"Callsign":"DLH101","AircraftType":"A320","OriginDest":"LHR","ScheduledDeparture":"08:00","ActualAOBT":"08:04","ActualATOT":"08:19","AssignedGate":"G102","AssignedRunway":"26R"}]'
              }
              className="w-full rounded border border-[#262B36] bg-[#0F1115] px-3 py-2 text-[11px] font-mono text-[#E5E7EB] placeholder:text-[#6B7280] focus:outline-none focus:border-[#38BDF8] resize-y"
            />
            <div className="text-[11px] font-mono text-[#6B7280]">
              Expected columns: Callsign, AircraftType, OriginDest, ScheduledDeparture, ActualAOBT, ActualATOT, AssignedGate, AssignedRunway, TaxiwayPath
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#262B36]">
            <button
              type="button"
              disabled={isBusy}
              onClick={onClose}
              className="px-3 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#D1D5DB] disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isBusy || !rawText.trim()}
              onClick={() => void handleSimulateCustom()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded bg-[#10B981] hover:bg-[#059669] disabled:opacity-50 text-[#0F1115]"
            >
              {loadingCustom ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              <span>{loadingCustom ? 'Running...' : 'Simulate in Live Airfield'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
