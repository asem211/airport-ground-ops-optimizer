import { codeCompatible } from './data';
import type {
  AirfieldEdge,
  AirportDefinition,
  EdgeReservation,
  IcaoCode,
  NodeReservation,
  PlannerMode,
  TimeInterval,
} from './types';

const VERTEX_BUFFER_SEC = 10;
const EDGE_FOLLOW_GAP_SEC = 12;

export class ReservationTable {
  // Blocked intervals per nodeId
  private nodeBusy = new Map<string, TimeInterval[]>();
  // Directed edge intervals: key = `${edge.id}:${from}->${to}`
  private edgeBusy = new Map<string, { flightId: string; from: string; to: string; startSec: number; endSec: number; isCrossing: boolean }[]>();

  public getSafeIntervals(nodeId: string, horizonEnd = 86400): TimeInterval[] {
    if (nodeId.startsWith('STAND_') || nodeId.startsWith('AIR_')) {
      return [{ startSec: 0, endSec: horizonEnd }];
    }
    const busy = [...(this.nodeBusy.get(nodeId) ?? [])].sort((a, b) => a.startSec - b.startSec);
    const safe: TimeInterval[] = [];
    let cursor = 0;
    for (const b of busy) {
      if (b.startSec > cursor) {
        safe.push({ startSec: cursor, endSec: b.startSec });
      }
      cursor = Math.max(cursor, b.endSec);
    }
    if (cursor < horizonEnd) {
      safe.push({ startSec: cursor, endSec: horizonEnd });
    }
    return safe;
  }

  public findEarliestEdgeTraversal(
    edge: AirfieldEdge,
    from: string,
    to: string,
    earliestDepart: number,
    latestDepart: number,
    durationSec: number,
  ): number | null {
    const recs = this.edgeBusy.get(edge.id) ?? [];
    let t = earliestDepart;

    for (let guard = 0; guard < 120; guard++) {
      if (t > latestDepart) return null;
      const arrival = t + durationSec;
      let conflict = false;

      for (const r of recs) {
        const isHeadOn = r.from === to && r.to === from;
        if (isHeadOn || edge.isRunwayCrossing || r.isCrossing) {
          // Exclusive occupancy required
          if (t < r.endSec && r.startSec < arrival) {
            t = r.endSec;
            conflict = true;
            break;
          }
        } else if (r.from === from && r.to === to) {
          // Same-direction following separation
          if (Math.abs(t - r.startSec) < EDGE_FOLLOW_GAP_SEC || Math.abs(arrival - r.endSec) < EDGE_FOLLOW_GAP_SEC) {
            t = Math.max(t + 1, r.startSec + EDGE_FOLLOW_GAP_SEC);
            conflict = true;
            break;
          }
        }
      }
      if (!conflict) return t;
    }
    return null;
  }

  public commit(nodeRes: NodeReservation[], edgeRes: EdgeReservation[]): void {
    for (const nr of nodeRes) {
      if (nr.nodeId.startsWith('STAND_') || nr.nodeId.startsWith('AIR_')) continue;
      if (!this.nodeBusy.has(nr.nodeId)) this.nodeBusy.set(nr.nodeId, []);
      this.nodeBusy.get(nr.nodeId)!.push({ startSec: nr.startSec, endSec: nr.endSec });
    }
    for (const er of edgeRes) {
      if (!this.edgeBusy.has(er.edgeId)) this.edgeBusy.set(er.edgeId, []);
      this.edgeBusy.get(er.edgeId)!.push({
        flightId: er.flightId,
        from: er.fromNodeId,
        to: er.toNodeId,
        startSec: er.startSec,
        endSec: er.endSec,
        isCrossing: er.isRunwayCrossing,
      });
    }
  }
}

export interface SippRouteResult {
  nodeIds: string[];
  nodeEntryTimes: number[];
  nodeReservations: NodeReservation[];
  edgeReservations: EdgeReservation[];
  arrivalSec: number;
  unimpededSec: number;
  waitSec: number;
  heldAtStandSec: number;
}

interface SippState {
  nodeId: string;
  intervalIdx: number;
  gTime: number;
  fCost: number;
  parentIdx: number;
  viaEdge: AirfieldEdge | null;
  departTime: number;
}

/**
 * Prioritized SIPP (Safe Interval Path Planning) over the airfield graph.
 * Searches over free safe time intervals at each node instead of every second,
 * supporting wait actions, alternate taxiways, and stand-hold escalation.
 */
export function planSippRoute(
  airport: AirportDefinition,
  table: ReservationTable,
  flightId: string,
  startNodeId: string,
  goalNodeId: string,
  startTimeSec: number,
  icaoCode: IcaoCode,
  speedMps: number,
  mode: PlannerMode,
): SippRouteResult {
  const nodeMap = new Map(airport.nodes.map((n) => [n.id, n]));
  const goalNode = nodeMap.get(goalNodeId)!;

  // Build adjacency
  const adj = new Map<string, { to: string; edge: AirfieldEdge; sec: number }[]>();
  for (const e of airport.edges) {
    if (!codeCompatible(icaoCode, e.maxCode)) continue;
    const spd = Math.min(e.speedLimitMps, speedMps);
    const sec = Math.max(5, Math.round(e.lengthM / Math.max(2, spd)));
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from)!.push({ to: e.to, edge: e, sec });
    if (e.bidirectional) {
      if (!adj.has(e.to)) adj.set(e.to, []);
      adj.get(e.to)!.push({ to: e.from, edge: e, sec });
    }
  }

  // Compute unimpeded Dijkstra baseline for heuristic & KPI comparison
  const unimpededSec = computeUnimpededSec(adj, startNodeId, goalNodeId);

  const heuristic = (nodeId: string): number => {
    const n = nodeMap.get(nodeId);
    if (!n || !goalNode) return 0;
    return Math.round(Math.hypot(n.x - goalNode.x, n.y - goalNode.y) / Math.max(4, speedMps));
  };

  // B0/B1 ignore full safe-interval lookahead during search and simply delay departure at stand if needed
  const safeCache = new Map<string, TimeInterval[]>();
  const getSafe = (nid: string) => {
    if (!safeCache.has(nid)) safeCache.set(nid, table.getSafeIntervals(nid));
    return safeCache.get(nid)!;
  };

  const open: SippState[] = [];
  const closed = new Map<string, number>(); // key: `${nodeId}:${intervalIdx}` -> best gTime
  const allStates: SippState[] = [];

  const startIntervals = getSafe(startNodeId);
  let initIntervalIdx = startIntervals.findIndex(
    (iv) => startTimeSec >= iv.startSec && startTimeSec < iv.endSec,
  );
  let actualStart = startTimeSec;
  if (initIntervalIdx === -1) {
    initIntervalIdx = startIntervals.findIndex((iv) => iv.startSec >= startTimeSec);
    if (initIntervalIdx === -1) initIntervalIdx = 0;
    actualStart = Math.max(startTimeSec, startIntervals[initIntervalIdx]?.startSec ?? startTimeSec);
  }

  const rootState: SippState = {
    nodeId: startNodeId,
    intervalIdx: initIntervalIdx,
    gTime: actualStart,
    fCost: actualStart + heuristic(startNodeId),
    parentIdx: -1,
    viaEdge: null,
    departTime: actualStart,
  };
  allStates.push(rootState);
  open.push(rootState);

  let goalStateIdx = -1;

  while (open.length > 0) {
    open.sort((a, b) => a.fCost - b.fCost);
    const curr = open.shift()!;
    const currIdx = allStates.indexOf(curr);

    if (curr.nodeId === goalNodeId) {
      goalStateIdx = currIdx;
      break;
    }

    const key = `${curr.nodeId}:${curr.intervalIdx}`;
    if ((closed.get(key) ?? Infinity) <= curr.gTime) continue;
    closed.set(key, curr.gTime);

    const currInterval = getSafe(curr.nodeId)[curr.intervalIdx] ?? {
      startSec: curr.gTime,
      endSec: curr.gTime + 3600,
    };

    for (const step of adj.get(curr.nodeId) ?? []) {
      const nextIntervals = getSafe(step.to);
      // Max wait at current node before departing
      const maxDep = Math.min(currInterval.endSec - VERTEX_BUFFER_SEC, curr.gTime + 1800);
      if (maxDep < curr.gTime) continue;

      for (let ivIdx = 0; ivIdx < nextIntervals.length; ivIdx++) {
        const nextIv = nextIntervals[ivIdx];
        if (nextIv.endSec <= curr.gTime + step.sec) continue;
        if (nextIv.startSec > maxDep + step.sec) break;

        const earliestDep = Math.max(curr.gTime, nextIv.startSec - step.sec);
        if (earliestDep > maxDep) continue;

        // Check edge reservation (head-on swap, crossing exclusivity, following gap)
        const depTime = table.findEarliestEdgeTraversal(
          step.edge,
          curr.nodeId,
          step.to,
          earliestDep,
          maxDep,
          step.sec,
        );
        if (depTime === null) continue;

        const arrTime = depTime + step.sec;
        if (arrTime + VERTEX_BUFFER_SEC > nextIv.endSec) continue;

        const nxtKey = `${step.to}:${ivIdx}`;
        if ((closed.get(nxtKey) ?? Infinity) <= arrTime) continue;

        const nxtState: SippState = {
          nodeId: step.to,
          intervalIdx: ivIdx,
          gTime: arrTime,
          fCost: arrTime + heuristic(step.to),
          parentIdx: currIdx,
          viaEdge: step.edge,
          departTime: depTime,
        };
        allStates.push(nxtState);
        open.push(nxtState);
      }
    }
  }

  // Deadlock safety fallback: hold at stand until all path nodes/edges are clear
  if (goalStateIdx === -1) {
    const direct = computeShortestNodeSequence(adj, startNodeId, goalNodeId);
    const nodeEntryTimes: number[] = [];
    const nodeReservations: NodeReservation[] = [];
    const edgeReservations: EdgeReservation[] = [];
    let t = startTimeSec;
    for (const nid of direct.nodes) {
      const ivs = getSafe(nid);
      const lastIv = ivs[ivs.length - 1];
      if (lastIv) t = Math.max(t, lastIv.startSec);
    }
    const heldAtStandSec = Math.max(0, t - startTimeSec);
    for (let i = 0; i < direct.nodes.length; i++) {
      nodeEntryTimes.push(t);
      if (i < direct.edges.length) {
        const e = direct.edges[i];
        const dur = Math.max(5, Math.round(e.lengthM / Math.max(2, Math.min(e.speedLimitMps, speedMps))));
        const safeDep = table.findEarliestEdgeTraversal(e, direct.nodes[i], direct.nodes[i + 1], t, t + 3600, dur) ?? t;
        edgeReservations.push({
          flightId,
          edgeId: e.id,
          fromNodeId: direct.nodes[i],
          toNodeId: direct.nodes[i + 1],
          startSec: safeDep,
          endSec: safeDep + dur,
          isRunwayCrossing: Boolean(e.isRunwayCrossing),
        });
        nodeReservations.push({
          flightId,
          nodeId: direct.nodes[i],
          startSec: t,
          endSec: safeDep + dur + VERTEX_BUFFER_SEC,
        });
        t = safeDep + dur;
      } else {
        nodeReservations.push({
          flightId,
          nodeId: direct.nodes[i],
          startSec: t,
          endSec: t + VERTEX_BUFFER_SEC,
        });
      }
    }
    return {
      nodeIds: direct.nodes,
      nodeEntryTimes,
      nodeReservations,
      edgeReservations,
      arrivalSec: t,
      unimpededSec,
      waitSec: heldAtStandSec,
      heldAtStandSec,
    };
  }

  // Reconstruct path & reservations
  const chain: SippState[] = [];
  let cursor = goalStateIdx;
  while (cursor !== -1) {
    chain.unshift(allStates[cursor]);
    cursor = allStates[cursor].parentIdx;
  }

  const nodeIds = chain.map((s) => s.nodeId);
  const nodeEntryTimes = chain.map((s) => s.gTime);
  const nodeReservations: NodeReservation[] = [];
  const edgeReservations: EdgeReservation[] = [];

  for (let i = 0; i < chain.length; i++) {
    const st = chain[i];
    const nextDepart = i + 1 < chain.length ? chain[i + 1].departTime : st.gTime;
    nodeReservations.push({
      flightId,
      nodeId: st.nodeId,
      startSec: st.gTime,
      endSec: Math.max(st.gTime + VERTEX_BUFFER_SEC, nextDepart + VERTEX_BUFFER_SEC),
    });
    if (i + 1 < chain.length && chain[i + 1].viaEdge) {
      const e = chain[i + 1].viaEdge!;
      const dep = chain[i + 1].departTime;
      const arr = chain[i + 1].gTime;
      edgeReservations.push({
        flightId,
        edgeId: e.id,
        fromNodeId: st.nodeId,
        toNodeId: chain[i + 1].nodeId,
        startSec: dep,
        endSec: arr,
        isRunwayCrossing: Boolean(e.isRunwayCrossing),
      });
    }
  }

  const arrivalSec = chain[chain.length - 1].gTime;
  const totalElapsed = arrivalSec - startTimeSec;
  const waitSec = Math.max(0, totalElapsed - unimpededSec);

  return {
    nodeIds,
    nodeEntryTimes,
    nodeReservations,
    edgeReservations,
    arrivalSec,
    unimpededSec,
    waitSec,
    heldAtStandSec: Math.max(0, actualStart - startTimeSec),
  };
}

function computeUnimpededSec(
  adj: Map<string, { to: string; edge: AirfieldEdge; sec: number }[]>,
  start: string,
  goal: string,
): number {
  const dist = new Map<string, number>([[start, 0]]);
  const pq: [number, string][] = [[0, start]];
  while (pq.length > 0) {
    pq.sort((a, b) => a[0] - b[0]);
    const [d, u] = pq.shift()!;
    if (u === goal) return d;
    if (d > (dist.get(u) ?? Infinity)) continue;
    for (const step of adj.get(u) ?? []) {
      const nd = d + step.sec;
      if (nd < (dist.get(step.to) ?? Infinity)) {
        dist.set(step.to, nd);
        pq.push([nd, step.to]);
      }
    }
  }
  return 180;
}

function computeShortestNodeSequence(
  adj: Map<string, { to: string; edge: AirfieldEdge; sec: number }[]>,
  start: string,
  goal: string,
): { nodes: string[]; edges: AirfieldEdge[] } {
  const dist = new Map<string, number>([[start, 0]]);
  const prev = new Map<string, { node: string; edge: AirfieldEdge }>();
  const pq: [number, string][] = [[0, start]];
  while (pq.length > 0) {
    pq.sort((a, b) => a[0] - b[0]);
    const [d, u] = pq.shift()!;
    if (u === goal) break;
    if (d > (dist.get(u) ?? Infinity)) continue;
    for (const step of adj.get(u) ?? []) {
      const nd = d + step.sec;
      if (nd < (dist.get(step.to) ?? Infinity)) {
        dist.set(step.to, nd);
        prev.set(step.to, { node: u, edge: step.edge });
        pq.push([nd, step.to]);
      }
    }
  }
  const nodes: string[] = [];
  const edges: AirfieldEdge[] = [];
  let curr: string | undefined = goal;
  while (curr && curr !== start) {
    nodes.unshift(curr);
    const p = prev.get(curr);
    if (!p) break;
    edges.unshift(p.edge);
    curr = p.node;
  }
  nodes.unshift(start);
  return { nodes, edges };
}
