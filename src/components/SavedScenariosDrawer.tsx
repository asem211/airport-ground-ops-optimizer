import React, { useEffect, useState } from 'react';
import { BookmarkPlus, Play, Trash2, X } from 'lucide-react';
import { fetchSavedScenarioLibrary } from '../api/backendClient';
import type { AirportDefinition, SavedScenarioLibraryItem, ScenarioConfig } from '../core/types';
import {
  deleteLocalSavedScenario,
  loadLocalSavedScenarios,
  saveScenarioToLocalLibrary,
} from '../services/localScenarios';

interface SavedScenariosDrawerProps {
  open: boolean;
  onClose: () => void;
  activeAirport: AirportDefinition;
  activeScenario: ScenarioConfig;
  onLoadScenario: (item: SavedScenarioLibraryItem) => void;
  onSaveScenarioCloudOptional?: (item: SavedScenarioLibraryItem) => void;
}

export const SavedScenariosDrawer: React.FC<SavedScenariosDrawerProps> = ({
  open,
  onClose,
  activeAirport,
  activeScenario,
  onLoadScenario,
  onSaveScenarioCloudOptional,
}) => {
  const [preloaded, setPreloaded] = useState<SavedScenarioLibraryItem[]>([]);
  const [localItems, setLocalItems] = useState<SavedScenarioLibraryItem[]>(() => loadLocalSavedScenarios());
  const [saveName, setSaveName] = useState('');
  const [saveTag, setSaveTag] = useState('Custom Snapshot');

  useEffect(() => {
    let cancelled = false;
    void fetchSavedScenarioLibrary()
      .then((res) => {
        if (!cancelled) setPreloaded(res);
      })
      .catch(() => {
        // Ignore transient network failures
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!open) return null;

  const items = [...localItems, ...preloaded];

  const handleSaveCurrent = (e: React.FormEvent) => {
    e.preventDefault();
    const title = saveName.trim() || `${activeAirport.iata} ${activeScenario.name}`;
    const created = saveScenarioToLocalLibrary(
      title,
      activeAirport.id,
      activeAirport.icao || activeAirport.iata,
      activeScenario,
      saveTag.trim() || 'Operator Snapshot',
    );
    setLocalItems(loadLocalSavedScenarios());
    setSaveName('');
    onSaveScenarioCloudOptional?.(created);
  };

  const handleDeleteLocal = (id: string) => {
    setLocalItems(deleteLocalSavedScenario(id));
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Saved Scenarios Library"
      className="fixed inset-0 z-[2000] flex justify-end bg-black/65"
    >
      <div className="w-full max-w-xl bg-[#0F1115] border-l border-[#262B36] h-full flex flex-col">
        <div className="px-5 py-4 border-b border-[#262B36] flex items-center justify-between bg-[#161920]">
          <div>
            <h2 className="text-sm font-semibold text-[#F3F4F6]">
              Saved Scenarios Library ({items.length})
            </h2>
            <p className="text-xs text-[#9CA3AF] mt-0.5">
              Realistic multi-airport operational banks and saved snapshots.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close scenarios drawer"
            className="p-1.5 rounded border border-[#262B36] bg-[#0F1115] text-[#9CA3AF] hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Save Current Scenario Form */}
        <form
          onSubmit={handleSaveCurrent}
          className="p-4 border-b border-[#262B36] bg-[#12151C] space-y-2.5"
        >
          <div className="text-xs font-semibold text-[#F3F4F6]">
            Save Active Scenario ({activeAirport.icao || activeAirport.iata} · {activeScenario.flights.length} flights)
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              placeholder={`Name (default: ${activeAirport.iata} ${activeScenario.name})`}
              className="flex-1 min-w-[180px] bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-1.5 text-xs text-[#F3F4F6]"
            />
            <input
              type="text"
              value={saveTag}
              onChange={(e) => setSaveTag(e.target.value)}
              placeholder="Disruption tag"
              className="w-36 bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-1.5 text-xs text-[#F3F4F6]"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white whitespace-nowrap"
            >
              <BookmarkPlus className="w-3.5 h-3.5" /> Save Current
            </button>
          </div>
        </form>

        {/* Scenario Cards */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {items.map((item) => {
            const totalWake = Math.max(1, item.wakeMix.M + item.wakeMix.H + item.wakeMix.J);
            const mPct = Math.round((item.wakeMix.M / totalWake) * 100);
            const hPct = Math.round((item.wakeMix.H / totalWake) * 100);
            const jPct = Math.max(0, 100 - mPct - hPct);

            return (
              <div
                key={item.id}
                data-testid={`saved-scenario-${item.id}`}
                className="border border-[#262B36] bg-[#161920] rounded p-3.5 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold bg-[#0F1115] border border-[#262B36] text-[#38BDF8] rounded">
                        {item.airportIcao}
                      </span>
                      <span className="px-1.5 py-0.5 text-[10px] font-mono bg-[#0F1115] border border-[#262B36] text-[#F59E0B] rounded">
                        {item.disruptionTag}
                      </span>
                      {!item.isPreloaded && (
                        <span className="px-1.5 py-0.5 text-[10px] font-mono bg-[#0F1115] border border-[#262B36] text-[#10B981] rounded">
                          USER SAVED
                        </span>
                      )}
                    </div>
                    <h3 className="text-xs font-semibold text-[#F3F4F6] truncate">
                      {item.name}
                    </h3>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        onLoadScenario(item);
                        onClose();
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-[#10B981] hover:bg-[#059669] text-[#0F1115] text-xs font-semibold whitespace-nowrap"
                    >
                      <Play className="w-3 h-3" /> Load & Run
                    </button>
                    {!item.isPreloaded && (
                      <button
                        type="button"
                        onClick={() => handleDeleteLocal(item.id)}
                        aria-label={`Delete ${item.name}`}
                        className="p-1.5 text-[#9CA3AF] hover:text-[#EF4444]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <p className="text-[11px] text-[#9CA3AF] leading-relaxed">
                  {item.description}
                </p>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-[11px] font-mono tabular-nums text-[#D1D5DB]">
                  <span>{item.flightCount} flights · {item.durationLabel} · {item.timeWindowLabel}</span>
                  <span className="text-[#9CA3AF]">
                    M {item.wakeMix.M} · H {item.wakeMix.H} · J {item.wakeMix.J}
                  </span>
                </div>

                {/* Wake mix proportion bar */}
                <div className="h-1.5 w-full bg-[#0F1115] rounded overflow-hidden flex">
                  <div style={{ width: `${mPct}%` }} className="bg-[#38BDF8]" title={`Medium ${mPct}%`} />
                  <div style={{ width: `${hPct}%` }} className="bg-[#F59E0B]" title={`Heavy ${hPct}%`} />
                  <div style={{ width: `${jPct}%` }} className="bg-[#8B5CF6]" title={`Super ${jPct}%`} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
