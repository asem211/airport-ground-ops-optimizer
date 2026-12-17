import React from 'react';
import type { AirportDefinition, PlannedFlight, SimulationResult } from '../core/types';
import { formatSimShort } from './formatTime';

interface GateGanttProps {
  airport: AirportDefinition;
  sim: SimulationResult;
  simTimeSec: number;
  selectedFlightId: string | null;
  onSelectFlight: (flightId: string) => void;
}

export const GateGantt: React.FC<GateGanttProps> = ({
  airport,
  sim,
  simTimeSec,
  selectedFlightId,
  onSelectFlight,
}) => {
  const span = Math.max(3600, sim.endSec - sim.startSec);
  const byStand = new Map<string, PlannedFlight[]>();
  for (const s of airport.stands) byStand.set(s.id, []);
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

  const contactCount = airport.stands.filter((s) => s.kind === 'CONTACT').length;
  const remoteCount = airport.stands.filter((s) => s.kind === 'REMOTE').length;

  return (
    <div className="border border-[#262B36] bg-[#161920] rounded overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[#262B36]">
        <div className="flex items-center gap-3">
          <h3 className="text-sm font-semibold text-[#F3F4F6]">
            Gate & Stand Occupancy Gantt ({airport.iata})
          </h3>
          <span className="text-xs font-mono text-[#9CA3AF]">
            {contactCount} Contact · {remoteCount} Remote · 5m Buffer
          </span>
        </div>
        <div className="flex items-center gap-3 text-xs text-[#9CA3AF]">
          <span className="text-[#38BDF8]">Nominal</span>
          <span aria-hidden="true">·</span>
          <span className="text-[#F59E0B]">Delayed (&gt;5m)</span>
          <span aria-hidden="true">·</span>
          <span className="text-[#EF4444]">Alert (&gt;15m)</span>
          <span aria-hidden="true">·</span>
          <span className="text-[#8B5CF6]">Remote Tow</span>
        </div>
      </div>

      <div className="p-3 overflow-x-auto">
        <div className="min-w-[680px]">
          <div className="flex items-center mb-1.5 pl-24 relative h-5 text-[11px] font-mono tabular-nums text-[#9CA3AF]">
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

          <div className="relative space-y-1 max-h-[380px] overflow-y-auto">
            <div
              style={{ left: `calc(6rem + (100% - 6rem) * ${playheadPct / 100})` }}
              className="absolute top-0 bottom-0 w-px bg-[#38BDF8] z-20 pointer-events-none"
            />

            {airport.stands.map((stand) => {
              const items = byStand.get(stand.id) ?? [];
              return (
                <div
                  key={stand.id}
                  className="flex items-center h-7 border-b border-[#262B36]/70 last:border-b-0"
                >
                  <div className="w-24 shrink-0 pr-2 flex items-center justify-between text-xs font-mono text-[#D1D5DB]">
                    <span className="font-semibold">{stand.id}</span>
                    <span className="text-[10px] text-[#6B7280]">
                      {stand.kind === 'REMOTE' ? 'REM' : stand.schengen ? 'SCH' : 'NS'}·{stand.maxCode}
                    </span>
                  </div>

                  <div className="flex-1 h-5 bg-[#0F1115] rounded-[2px] relative overflow-hidden">
                    {items.map((pf) => {
                      const leftPct = Math.max(0, ((pf.standStartSec - sim.startSec) / span) * 100);
                      const widthPct = Math.max(
                        1.5,
                        ((pf.standEndSec - pf.standStartSec) / span) * 100,
                      );
                      const isSelected = pf.flightId === selectedFlightId;
                      const delayMin = pf.departureDelaySec / 60;

                      const blockCls = pf.isRemote
                        ? 'bg-[#6D28D9] hover:bg-[#7C3AED] border-[#8B5CF6]'
                        : delayMin >= 15
                        ? 'bg-[#B91C1C] hover:bg-[#DC2626] border-[#EF4444]'
                        : delayMin >= 5
                        ? 'bg-[#B45309] hover:bg-[#D97706] border-[#F59E0B]'
                        : 'bg-[#1D4ED8] hover:bg-[#2563EB] border-[#3B82F6]';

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
                            isSelected ? 'ring-1 ring-[#F3F4F6] z-10' : ''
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
