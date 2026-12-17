import React from 'react';
import { DEMO_AIRPORT } from '../core/data';
import type { PlannedFlight, SimulationResult } from '../core/types';
import { formatSimShort } from './formatTime';

interface GateGanttProps {
  sim: SimulationResult;
  simTimeSec: number;
  selectedFlightId: string | null;
  onSelectFlight: (flightId: string) => void;
}

export const GateGantt: React.FC<GateGanttProps> = ({
  sim,
  simTimeSec,
  selectedFlightId,
  onSelectFlight,
}) => {
  const span = Math.max(3600, sim.endSec - sim.startSec);
  const byStand = new Map<string, PlannedFlight[]>();
  for (const s of DEMO_AIRPORT.stands) byStand.set(s.id, []);
  for (const f of sim.flights) {
    byStand.get(f.standId)?.push(f);
  }

  const playheadPct = Math.max(
    0,
    Math.min(100, ((simTimeSec - sim.startSec) / span) * 100),
  );

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((r) => ({
    pct: r * 100,
    label: formatSimShort(sim.startSec + r * span),
  }));

  return (
    <div className="border border-slate-800 bg-slate-900/70 rounded-md overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-800">
        <div className="flex items-center gap-3">
          <h3 className="text-sm font-semibold text-slate-100">
            Gate & Stand Occupancy Gantt
          </h3>
          <span className="text-xs text-slate-400">
            Contact G1–G10 · Remote R1–R4 · 5m Turnaround Buffer
          </span>
        </div>
        <div className="flex items-center gap-4 text-xs text-slate-400">
          <span>Nominal</span>
          <span aria-hidden="true">·</span>
          <span className="text-amber-400">Delayed (&gt;5m)</span>
          <span aria-hidden="true">·</span>
          <span className="text-purple-400">Remote Tow</span>
        </div>
      </div>

      <div className="p-3 overflow-x-auto">
        <div className="min-w-[680px]">
          {/* Time axis header */}
          <div className="flex items-center mb-1.5 pl-24 relative h-5 text-[11px] font-mono tabular-nums text-slate-400">
            {ticks.map((t, idx) => (
              <span
                key={idx}
                style={{ left: `calc(6rem + (100% - 6rem) * ${t.pct / 100})` }}
                className="absolute -translate-x-1/2"
              >
                {t.label}
              </span>
            ))}
          </div>

          <div className="relative space-y-1">
            {/* Playhead cursor */}
            <div
              style={{ left: `calc(6rem + (100% - 6rem) * ${playheadPct / 100})` }}
              className="absolute top-0 bottom-0 w-px bg-sky-400 z-20 pointer-events-none"
            />

            {DEMO_AIRPORT.stands.map((stand) => {
              const items = byStand.get(stand.id) ?? [];
              return (
                <div
                  key={stand.id}
                  className="flex items-center h-7 border-b border-slate-800/60 last:border-b-0"
                >
                  <div className="w-24 shrink-0 pr-2 flex items-center justify-between text-xs font-mono text-slate-300">
                    <span className="font-semibold">{stand.id}</span>
                    <span className="text-[10px] text-slate-500">
                      {stand.kind === 'REMOTE' ? 'REM' : stand.schengen ? 'SCH' : 'NS'}·{stand.maxCode}
                    </span>
                  </div>

                  <div className="flex-1 h-5 bg-slate-950/60 rounded-sm relative overflow-hidden">
                    {items.map((pf) => {
                      const leftPct = Math.max(0, ((pf.standStartSec - sim.startSec) / span) * 100);
                      const widthPct = Math.max(
                        1.5,
                        ((pf.standEndSec - pf.standStartSec) / span) * 100,
                      );
                      const isSelected = pf.flightId === selectedFlightId;
                      const delayMin = pf.departureDelaySec / 60;

                      const blockCls = pf.isRemote
                        ? 'bg-purple-600/80 hover:bg-purple-500 border-purple-400/50'
                        : delayMin >= 15
                        ? 'bg-rose-600/85 hover:bg-rose-500 border-rose-400/50'
                        : delayMin >= 5
                        ? 'bg-amber-600/85 hover:bg-amber-500 border-amber-400/50'
                        : 'bg-sky-600/85 hover:bg-sky-500 border-sky-400/50';

                      return (
                        <button
                          key={pf.flightId}
                          type="button"
                          onClick={() => onSelectFlight(pf.flightId)}
                          title={`${pf.callsign} (${pf.aircraftType}) · ${formatSimShort(pf.standStartSec)}–${formatSimShort(pf.standEndSec)} · Delay ${delayMin.toFixed(1)}m`}
                          style={{
                            left: `${leftPct}%`,
                            width: `${widthPct}%`,
                          }}
                          className={`absolute top-0.5 bottom-0.5 rounded-[2px] border text-[10px] font-mono text-white px-1 flex items-center truncate transition-colors ${blockCls} ${
                            isSelected ? 'ring-1 ring-white z-10' : ''
                          }`}
                        >
                          {pf.callsign}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
