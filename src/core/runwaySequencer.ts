import { WAKE_SEPARATION_SEC } from './data';
import type { PlannerMode, WakeCategory } from './types';

export interface DepartureCandidate {
  flightId: string;
  runwayId: string;
  wakeCategory: WakeCategory;
  earliestTakeoffSec: number; // TOBT + pushback + unimpeded taxi
  scheduledTakeoffSec: number;
}

export interface SequencedDeparture {
  flightId: string;
  runwayId: string;
  ttotSec: number;
  delaySec: number;
}

/**
 * Sequences departures per runway subject to ICAO wake separation matrix S(i,j).
 * - B0_NAIVE: strict FIFO by earliestTakeoffSec
 * - B1_HEURISTIC: greedy wake-aware local lookahead (pick next feasible flight minimizing gap)
 * - OPTIMIZER / OPTIMIZER_ML: windowed exact branch-and-bound sequence optimization
 *   with bounded position shifts (maxShift <= 3) for fairness.
 */
export function sequenceDepartures(
  candidates: DepartureCandidate[],
  mode: PlannerMode,
): SequencedDeparture[] {
  const byRunway = new Map<string, DepartureCandidate[]>();
  for (const c of candidates) {
    if (!byRunway.has(c.runwayId)) byRunway.set(c.runwayId, []);
    byRunway.get(c.runwayId)!.push(c);
  }

  const results: SequencedDeparture[] = [];

  for (const [, list] of byRunway.entries()) {
    const fifo = [...list].sort((a, b) => a.earliestTakeoffSec - b.earliestTakeoffSec);

    if (mode === 'B0_NAIVE') {
      let lastTtot = -9999;
      let lastWake: WakeCategory | null = null;
      for (const item of fifo) {
        const sep = lastWake ? WAKE_SEPARATION_SEC[lastWake][item.wakeCategory] : 0;
        const ttot = Math.max(item.earliestTakeoffSec, lastTtot + sep);
        results.push({
          flightId: item.flightId,
          runwayId: item.runwayId,
          ttotSec: ttot,
          delaySec: Math.max(0, ttot - item.scheduledTakeoffSec),
        });
        lastTtot = ttot;
        lastWake = item.wakeCategory;
      }
      continue;
    }

    if (mode === 'B1_HEURISTIC') {
      const remaining = [...fifo];
      let lastTtot = -9999;
      let lastWake: WakeCategory | null = null;
      while (remaining.length > 0) {
        // Look at next 3 FIFO candidates and pick one with earliest completion + smallest wake penalty
        const windowSize = Math.min(3, remaining.length);
        let bestIdx = 0;
        let bestTtot = Infinity;
        for (let i = 0; i < windowSize; i++) {
          const cand = remaining[i];
          const sep = lastWake ? WAKE_SEPARATION_SEC[lastWake][cand.wakeCategory] : 0;
          const ttot = Math.max(cand.earliestTakeoffSec, lastTtot + sep);
          if (ttot < bestTtot) {
            bestTtot = ttot;
            bestIdx = i;
          }
        }
        const chosen = remaining.splice(bestIdx, 1)[0];
        results.push({
          flightId: chosen.flightId,
          runwayId: chosen.runwayId,
          ttotSec: bestTtot,
          delaySec: Math.max(0, bestTtot - chosen.scheduledTakeoffSec),
        });
        lastTtot = bestTtot;
        lastWake = chosen.wakeCategory;
      }
      continue;
    }

    // OPTIMIZER / OPTIMIZER_ML: Sliding-window exact sequence search (window=6, bounded shift=3)
    type IndexedCandidate = DepartureCandidate & { origIdx: number };
    const remaining: IndexedCandidate[] = fifo.map((c, idx) => ({ ...c, origIdx: idx }));
    let lastTtot = -9999;
    let lastWake: WakeCategory | null = null;
    let pos = 0;

    while (remaining.length > 0) {
      const wLen = Math.min(6, remaining.length);
      const windowSlice: IndexedCandidate[] = remaining.slice(0, wLen);
      const bestOrder: IndexedCandidate[] = solveExactWindow(windowSlice, lastTtot, lastWake, pos, 3);
      const picked: IndexedCandidate = bestOrder[0];
      const sep = lastWake ? WAKE_SEPARATION_SEC[lastWake][picked.wakeCategory] : 0;
      const ttot = Math.max(picked.earliestTakeoffSec, lastTtot + sep);

      results.push({
        flightId: picked.flightId,
        runwayId: picked.runwayId,
        ttotSec: ttot,
        delaySec: Math.max(0, ttot - picked.scheduledTakeoffSec),
      });
      lastTtot = ttot;
      lastWake = picked.wakeCategory;
      pos++;
      const remIdx = remaining.findIndex((r) => r.flightId === picked.flightId);
      remaining.splice(remIdx, 1);
    }
  }

  return results;
}

function solveExactWindow<T extends DepartureCandidate & { origIdx: number }>(
  items: T[],
  initTtot: number,
  initWake: WakeCategory | null,
  startPos: number,
  maxShift: number,
): T[] {
  let bestCost = Infinity;
  let bestSeq: T[] = items;
  const used = new Array<boolean>(items.length).fill(false);
  const currSeq: T[] = [];

  function dfs(depth: number, prevTtot: number, prevWake: WakeCategory | null, costAcc: number) {
    if (costAcc >= bestCost) return;
    if (depth === items.length) {
      bestCost = costAcc;
      bestSeq = [...currSeq];
      return;
    }
    const targetPos = startPos + depth;
    for (let i = 0; i < items.length; i++) {
      if (used[i]) continue;
      const item = items[i];
      if (Math.abs(targetPos - item.origIdx) > maxShift) continue;

      const sep = prevWake ? WAKE_SEPARATION_SEC[prevWake][item.wakeCategory] : 0;
      const ttot = Math.max(item.earliestTakeoffSec, prevTtot + sep);
      const delay = Math.max(0, ttot - item.scheduledTakeoffSec);
      const stepCost = delay + (ttot - item.earliestTakeoffSec) * 0.25;

      used[i] = true;
      currSeq.push(item);
      dfs(depth + 1, ttot, item.wakeCategory, costAcc + stepCost);
      currSeq.pop();
      used[i] = false;
    }
  }

  dfs(0, initTtot, initWake, 0);
  return bestSeq;
}
