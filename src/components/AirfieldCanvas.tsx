import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Building2, Maximize2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { readWorldArtifactsAtTime, sampleWeatherAtTime } from '../core/artifactReader';
import type {
  AirportDefinition,
  LiveAircraftState,
  LiveVehicleState,
  PlannedFlight,
  SimulationResult,
  TerminalBlockSpec,
  TerminalBuildingMetrics,
} from '../core/types';

interface AirfieldCanvasProps {
  airport: AirportDefinition;
  sim: SimulationResult;
  simTimeSec: number;
  selectedFlightId: string | null;
  onSelectFlight: (flightId: string | null) => void;
  showRouteOverlay: boolean;
  showTrails: boolean;
  showVehicles: boolean;
  showWeatherRadar?: boolean;
  showWindVectors?: boolean;
  radarOpacity?: number;
  irlBaselineFlight?: PlannedFlight | null;
}

const WORLD_W = 2400;
const WORLD_H = 1300;
const MIN_ZOOM = 0.6;
const MAX_ZOOM = 6.0;

function stateColor(ac: LiveAircraftState): string {
  if (ac.state === 'HOLDING' || ac.delayMin >= 15) return '#EF4444';
  if (ac.delayMin >= 5 || ac.state === 'PUSHBACK') return '#F59E0B';
  if (ac.state === 'AIRBORNE_APPROACH' || ac.state === 'CLIMBOUT') return '#38BDF8';
  return '#10B981';
}

function shortStateLabel(state: LiveAircraftState['state']): string {
  switch (state) {
    case 'AIRBORNE_APPROACH':
      return 'APP';
    case 'LANDED':
      return 'LND';
    case 'TAXI_IN':
      return 'TXI';
    case 'ON_BLOCK':
      return 'BLK';
    case 'TURNAROUND':
      return 'TRN';
    case 'READY':
      return 'RDY';
    case 'PUSHBACK':
      return 'PSH';
    case 'TAXI_OUT':
      return 'TXO';
    case 'HOLDING':
      return 'HLD';
    case 'LINEUP':
      return 'LUP';
    case 'TAKEOFF':
      return 'TOF';
    case 'CLIMBOUT':
      return 'CLB';
    default:
      return state.slice(0, 3);
  }
}

function runwayPairLabels(rwyId: string): [string, string] {
  const cleanId = rwyId.trim().toUpperCase();
  const num = parseInt(cleanId.replace(/\D/g, ''), 10);
  const suffix = cleanId.replace(/\d/g, '');
  if (!Number.isNaN(num)) {
    const opp = ((num + 17) % 36) + 1;
    const oppSuffix = suffix === 'L' ? 'R' : suffix === 'R' ? 'L' : suffix;
    return [cleanId, `${String(opp).padStart(2, '0')}${oppSuffix}`];
  }
  return [cleanId, cleanId];
}

function pointInPolygon(px: number, py: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi || 1e-6) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function pointNearOrInPolygon(px: number, py: number, poly: [number, number][], pad = 12): boolean {
  if (pointInPolygon(px, py, poly)) return true;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (distToSegment(px, py, a[0], a[1], b[0], b[1]) <= pad) return true;
  }
  return false;
}

function hitTestTerminal(term: TerminalBlockSpec, wx: number, wy: number): boolean {
  if (term.architecturalParts && term.architecturalParts.length > 0) {
    for (const part of term.architecturalParts) {
      if (part.polygonXy && part.polygonXy.length >= 3 && pointNearOrInPolygon(wx, wy, part.polygonXy, 14)) {
        return true;
      }
    }
  }
  if (term.polygonXy && term.polygonXy.length >= 3) {
    return pointNearOrInPolygon(wx, wy, term.polygonXy, 14);
  }
  if (term.shape === 'CIRCLE') {
    const cx = term.x + term.width / 2;
    const cy = term.y + term.height / 2;
    const r = (term.width + term.height) / 4;
    return Math.hypot(wx - cx, wy - cy) <= r + 12;
  }
  return (
    wx >= term.x - 10 &&
    wx <= term.x + term.width + 10 &&
    wy >= term.y - 10 &&
    wy <= term.y + term.height + 10
  );
}

function polygonCenter(poly: [number, number][]): [number, number] {
  if (poly.length === 0) return [0, 0];
  let sx = 0;
  let sy = 0;
  for (const [px, py] of poly) {
    sx += px;
    sy += py;
  }
  return [sx / poly.length, sy / poly.length];
}

function drawArchitecturalPoly(
  ctx: CanvasRenderingContext2D,
  poly: [number, number][],
  toScreenX: (wx: number) => number,
  toScreenY: (wy: number) => number,
  offsetX = 0,
  offsetY = 0,
) {
  ctx.beginPath();
  poly.forEach(([px, py], idx) => {
    const xPos = toScreenX(px) + offsetX;
    const yPos = toScreenY(py) + offsetY;
    if (idx === 0) ctx.moveTo(xPos, yPos);
    else ctx.lineTo(xPos, yPos);
  });
  ctx.closePath();
}

function traceEdgeCurve(
  ctx: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx?: number,
  cy?: number,
) {
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  if (cx !== undefined && cy !== undefined) {
    ctx.quadraticCurveTo(cx, cy, bx, by);
  } else {
    ctx.lineTo(bx, by);
  }
}

function formatClockHm(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600) % 24;
  const m = Math.floor((s % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function drawVectorArrowPath(
  ctx: CanvasRenderingContext2D,
  points: { x: number; y: number }[],
  strokeStyle: string,
  dashed = false,
) {
  if (points.length < 2) return;
  ctx.save();
  ctx.strokeStyle = strokeStyle;
  ctx.fillStyle = strokeStyle;
  ctx.lineWidth = 2;
  if (dashed) ctx.setLineDash([5, 4]);

  ctx.beginPath();
  points.forEach((p, idx) => {
    if (idx === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  ctx.stroke();
  ctx.setLineDash([]);

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen < 22) continue;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(ang);
    ctx.beginPath();
    ctx.moveTo(4.5, 0);
    ctx.lineTo(-3, -3);
    ctx.lineTo(-3, 3);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

export const AirfieldCanvas: React.FC<AirfieldCanvasProps> = ({
  airport,
  sim,
  simTimeSec,
  selectedFlightId,
  onSelectFlight,
  showRouteOverlay,
  showTrails,
  showVehicles,
  showWeatherRadar = true,
  showWindVectors = true,
  radarOpacity = 0.55,
  irlBaselineFlight,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 960, height: 520 });
  const [hoveredVehicle, setHoveredVehicle] = useState<LiveVehicleState | null>(null);
  const [hoveredTerminalId, setHoveredTerminalId] = useState<string | null>(null);
  const [selectedTerminalId, setSelectedTerminalId] = useState<string | null>(null);

  // Interactive Zoom & Pan state (single atomic object so StrictMode never double-pans)
  const [view, setView] = useState<{ zoom: number; panX: number; panY: number }>({
    zoom: 1,
    panX: 0,
    panY: 0,
  });
  const zoom = view.zoom;
  const pan = useMemo(() => ({ x: view.panX, y: view.panY }), [view.panX, view.panY]);
  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
    moved: boolean;
  }>({ active: false, startX: 0, startY: 0, origPanX: 0, origPanY: 0, moved: false });
  const suppressClickRef = useRef(false);

  const nodeMap = useMemo(() => new Map(airport.nodes.map((n) => [n.id, n])), [airport]);

  // Reset zoom, pan & selected terminal cleanly when switching airports
  useEffect(() => {
    setView({ zoom: 1, panX: 0, panY: 0 });
    setSelectedTerminalId(null);
    setHoveredTerminalId(null);
  }, [airport.id]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const w = Math.max(280, Math.floor(rect.width));
      const h = Math.max(220, Math.floor(w * (1300 / 2400)));
      setSize({ width: w, height: Math.min(540, h) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const applyZoomFactor = useCallback((factor: number, anchorX: number, anchorY: number) => {
    setView((prev) => {
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number((prev.zoom * factor).toFixed(3))));
      const ratio = nextZoom / prev.zoom;
      return {
        zoom: nextZoom,
        panX: anchorX - (anchorX - prev.panX) * ratio,
        panY: anchorY - (anchorY - prev.panY) * ratio,
      };
    });
  }, []);

  // Non-passive wheel zoom anchored on cursor
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      applyZoomFactor(factor, cx, cy);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [applyZoomFactor]);

  const snapshot = useMemo(() => readWorldArtifactsAtTime(sim, simTimeSec), [sim, simTimeSec]);
  const weather = useMemo(
    () => sampleWeatherAtTime(sim.weather, simTimeSec),
    [sim.weather, simTimeSec],
  );

  // Authoritative terminal metrics map (backend-computed; falls back to stand geometry if custom airport)
  const terminalMetricsMap = useMemo(() => {
    const map = new Map<string, TerminalBuildingMetrics>();
    for (const tm of sim.terminalMetrics ?? []) {
      map.set(tm.terminalId, tm);
    }
    return map;
  }, [sim.terminalMetrics]);

  // Precompute nearest terminal anchor for jetbridge rendering on CONTACT gates
  const contactJetbridges = useMemo(() => {
    const terms = airport.terminals ?? [];
    if (terms.length === 0) return [];
    const list: { standId: string; sx: number; sy: number; tx: number; ty: number }[] = [];
    for (const st of airport.stands) {
      if (st.kind !== 'CONTACT') continue;
      const node = nodeMap.get(st.nodeId);
      if (!node) continue;
      let bestDist = Infinity;
      let bestCenter: [number, number] | null = null;
      for (const term of terms) {
        if (term.architecturalParts && term.architecturalParts.length > 0) {
          for (const pt of term.architecturalParts) {
            if (pt.kind === 'BRIDGE') continue;
            const c = polygonCenter(pt.polygonXy);
            const d = Math.hypot(c[0] - node.x, c[1] - node.y);
            if (d < bestDist) {
              bestDist = d;
              bestCenter = c;
            }
          }
        } else {
          const cx = term.x + term.width / 2;
          const cy = term.y + term.height / 2;
          const d = Math.hypot(cx - node.x, cy - node.y);
          if (d < bestDist) {
            bestDist = d;
            bestCenter = [cx, cy];
          }
        }
      }
      if (bestCenter && bestDist < 260) {
        const dx = bestCenter[0] - node.x;
        const dy = bestCenter[1] - node.y;
        const reach = Math.min(28, bestDist * 0.55);
        list.push({
          standId: st.id,
          sx: node.x,
          sy: node.y,
          tx: node.x + (dx / Math.max(1, bestDist)) * reach,
          ty: node.y + (dy / Math.max(1, bestDist)) * reach,
        });
      }
    }
    return list;
  }, [airport.stands, airport.terminals, nodeMap]);

  // Nearest taxiway connector heading for stand lead-in pad orientation
  const standFacingAngle = useMemo(() => {
    const map = new Map<string, number>();
    for (const st of airport.stands) {
      const node = nodeMap.get(st.nodeId);
      if (!node) continue;
      const edge = airport.edges.find(
        (e) => !e.isServiceRoad && (e.from === node.id || e.to === node.id),
      );
      if (edge) {
        const otherId = edge.from === node.id ? edge.to : edge.from;
        const other = nodeMap.get(otherId);
        if (other) {
          map.set(st.id, Math.atan2(other.y - node.y, other.x - node.x));
          continue;
        }
      }
      map.set(st.id, 0);
    }
    return map;
  }, [airport.stands, airport.edges, nodeMap]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== size.width * dpr || canvas.height !== size.height * dpr) {
      canvas.width = size.width * dpr;
      canvas.height = size.height * dpr;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = size.width;
    const h = size.height;
    const sx = w / WORLD_W;
    const sy = h / WORLD_H;
    const baseScale = Math.min(sx, sy);

    const toScreenX = (wx: number) => wx * sx * zoom + pan.x;
    const toScreenY = (wy: number) => wy * sy * zoom + pan.y;

    ctx.save();
    ctx.scale(dpr, dpr);

    // Nocturnal Tower background
    ctx.fillStyle = '#0F1115';
    ctx.fillRect(0, 0, w, h);

    // Structural hairline grid in world coordinates
    ctx.strokeStyle = 'rgba(38, 43, 54, 0.55)';
    ctx.lineWidth = 1;
    for (let gx = 200; gx < WORLD_W; gx += 200) {
      const xPos = toScreenX(gx);
      if (xPos < 0 || xPos > w) continue;
      ctx.beginPath();
      ctx.moveTo(xPos, 0);
      ctx.lineTo(xPos, h);
      ctx.stroke();
    }
    for (let gy = 200; gy < WORLD_H; gy += 200) {
      const yPos = toScreenY(gy);
      if (yPos < 0 || yPos > h) continue;
      ctx.beginPath();
      ctx.moveTo(0, yPos);
      ctx.lineTo(w, yPos);
      ctx.stroke();
    }

    // 1. Concrete Apron Polygons (with subtle double perimeter curb)
    for (const apron of airport.aprons ?? []) {
      if (apron.points.length < 3) continue;
      drawArchitecturalPoly(ctx, apron.points, toScreenX, toScreenY);
      ctx.fillStyle = '#171B23';
      ctx.fill();
      ctx.strokeStyle = '#2B3342';
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }

    // 2. Dedicated Ground Vehicle Service Road Network (strictly separated lanes)
    for (const edge of airport.edges) {
      if (!edge.isServiceRoad) continue;
      const a = nodeMap.get(edge.from);
      const b = nodeMap.get(edge.to);
      if (!a || !b) continue;
      const ax = toScreenX(a.x);
      const ay = toScreenY(a.y);
      const bx = toScreenX(b.x);
      const by = toScreenY(b.y);
      const cx = edge.curve ? toScreenX(edge.curve.cx) : undefined;
      const cy = edge.curve ? toScreenY(edge.curve.cy) : undefined;

      // Narrow service road asphalt
      ctx.strokeStyle = '#1E2530';
      ctx.lineWidth = Math.max(2.6, 5.2 * baseScale * Math.sqrt(zoom));
      ctx.lineCap = 'round';
      traceEdgeCurve(ctx, ax, ay, bx, by, cx, cy);
      ctx.stroke();

      // Subtle dashed lane divider
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
      ctx.lineWidth = Math.max(0.65, 0.65 * Math.sqrt(zoom));
      ctx.setLineDash([3, 4.5]);
      traceEdgeCurve(ctx, ax, ay, bx, by, cx, cy);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // GSE Depot pad marker
    const depotNode = nodeMap.get('SVC_DEPOT');
    if (depotNode) {
      const dx = toScreenX(depotNode.x);
      const dy = toScreenY(depotNode.y);
      ctx.fillStyle = '#1E293B';
      ctx.strokeStyle = '#64748B';
      ctx.lineWidth = 1;
      ctx.fillRect(dx - 7, dy - 5, 14, 10);
      ctx.strokeRect(dx - 7, dy - 5, 14, 10);
      if (zoom >= 1.1) {
        ctx.fillStyle = '#94A3B8';
        ctx.font = `600 7px "JetBrains Mono", monospace`;
        ctx.textAlign = 'center';
        ctx.fillText('GSE', dx, dy - 8);
      }
    }

    // 3. Aircraft Taxiways (separate main spine taxiways from delicate apron stand lead-in stubs)
    const allTaxiEdges = airport.edges.filter((edge) => {
      if (edge.isServiceRoad) return false;
      const a = nodeMap.get(edge.from);
      const b = nodeMap.get(edge.to);
      if (!a || !b) return false;
      if (a.kind.startsWith('AIR_') || b.kind.startsWith('AIR_')) return false;
      if (a.kind.startsWith('RWY_') && b.kind.startsWith('RWY_')) return false;
      return true;
    });

    const isStandEdge = (edge: (typeof allTaxiEdges)[number]) => {
      const a = nodeMap.get(edge.from)!;
      const b = nodeMap.get(edge.to)!;
      return (
        a.kind === 'GATE' ||
        a.kind === 'REMOTE_STAND' ||
        b.kind === 'GATE' ||
        b.kind === 'REMOTE_STAND'
      );
    };
    const standLeadEdges = allTaxiEdges.filter(isStandEdge);
    const taxiEdges = allTaxiEdges.filter((e) => !isStandEdge(e));

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Delicate apron lead-in / pushback guidelines (avoids heavy starburst clutter on dense banks)
    const leadWidth = Math.max(1.4, 3.2 * baseScale * Math.sqrt(zoom));
    for (const edge of standLeadEdges) {
      const a = nodeMap.get(edge.from)!;
      const b = nodeMap.get(edge.to)!;
      const ax = toScreenX(a.x);
      const ay = toScreenY(a.y);
      const bx = toScreenX(b.x);
      const by = toScreenY(b.y);
      const cx = edge.curve ? toScreenX(edge.curve.cx) : undefined;
      const cy = edge.curve ? toScreenY(edge.curve.cy) : undefined;

      ctx.strokeStyle = 'rgba(34, 41, 56, 0.72)';
      ctx.lineWidth = leadWidth + 1.2;
      traceEdgeCurve(ctx, ax, ay, bx, by, cx, cy);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(202, 138, 4, 0.24)';
      ctx.lineWidth = Math.max(0.6, 0.65 * Math.sqrt(zoom));
      traceEdgeCurve(ctx, ax, ay, bx, by, cx, cy);
      ctx.stroke();
    }

    // Pass A: Main taxiway asphalt shoulders / outer curb casing for seamless intersections
    const twyWidth = Math.max(5.5, 13.5 * baseScale * zoom);
    for (const edge of taxiEdges) {
      const a = nodeMap.get(edge.from)!;
      const b = nodeMap.get(edge.to)!;
      const ax = toScreenX(a.x);
      const ay = toScreenY(a.y);
      const bx = toScreenX(b.x);
      const by = toScreenY(b.y);
      const cx = edge.curve ? toScreenX(edge.curve.cx) : undefined;
      const cy = edge.curve ? toScreenY(edge.curve.cy) : undefined;

      ctx.strokeStyle = edge.isRunwayCrossing ? '#454F61' : '#2F3747';
      ctx.lineWidth = twyWidth + 2.2;
      traceEdgeCurve(ctx, ax, ay, bx, by, cx, cy);
      ctx.stroke();
    }

    // Pass B: Interior taxiway asphalt
    for (const edge of taxiEdges) {
      const a = nodeMap.get(edge.from)!;
      const b = nodeMap.get(edge.to)!;
      const ax = toScreenX(a.x);
      const ay = toScreenY(a.y);
      const bx = toScreenX(b.x);
      const by = toScreenY(b.y);
      const cx = edge.curve ? toScreenX(edge.curve.cx) : undefined;
      const cy = edge.curve ? toScreenY(edge.curve.cy) : undefined;

      ctx.strokeStyle = edge.isRunwayCrossing ? '#2D3545' : '#202632';
      ctx.lineWidth = twyWidth;
      traceEdgeCurve(ctx, ax, ay, bx, by, cx, cy);
      ctx.stroke();
    }

    // Pass C: Centerline yellow guidance markings
    for (const edge of taxiEdges) {
      const a = nodeMap.get(edge.from)!;
      const b = nodeMap.get(edge.to)!;
      const ax = toScreenX(a.x);
      const ay = toScreenY(a.y);
      const bx = toScreenX(b.x);
      const by = toScreenY(b.y);
      const cx = edge.curve ? toScreenX(edge.curve.cx) : undefined;
      const cy = edge.curve ? toScreenY(edge.curve.cy) : undefined;

      ctx.strokeStyle = edge.isRunwayCrossing ? '#D97706' : '#A16207';
      ctx.lineWidth = Math.max(0.85, 0.9 * Math.sqrt(zoom));
      if (edge.isRunwayCrossing) ctx.setLineDash([4, 3]);
      traceEdgeCurve(ctx, ax, ay, bx, by, cx, cy);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Taxiway intersection signage tags when zoomed in
    if (zoom >= 1.45) {
      for (const n of airport.nodes) {
        if (n.kind !== 'TAXI_INT') continue;
        const nx = toScreenX(n.x);
        const ny = toScreenY(n.y);
        if (nx < -20 || nx > w + 20 || ny < -20 || ny > h + 20) continue;
        const lbl = n.label;
        ctx.font = `600 7.5px "JetBrains Mono", monospace`;
        const tw = ctx.measureText(lbl).width + 6;
        ctx.fillStyle = 'rgba(202, 138, 4, 0.16)';
        ctx.strokeStyle = 'rgba(202, 138, 4, 0.55)';
        ctx.lineWidth = 0.75;
        ctx.fillRect(nx - tw / 2, ny - 15, tw, 10);
        ctx.strokeRect(nx - tw / 2, ny - 15, tw, 10);
        ctx.fillStyle = '#FCD34D';
        ctx.textAlign = 'center';
        ctx.fillText(lbl, nx, ny - 7.5);
      }
    }

    // 4. Jetbridge Passenger Boarding Arms (connecting contact gates to terminal piers)
    for (const jb of contactJetbridges) {
      const sxp = toScreenX(jb.sx);
      const syp = toScreenY(jb.sy);
      const txp = toScreenX(jb.tx);
      const typ = toScreenY(jb.ty);
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = Math.max(2, 3.2 * Math.sqrt(zoom));
      ctx.lineCap = 'square';
      ctx.beginPath();
      ctx.moveTo(sxp, syp);
      ctx.lineTo(txp, typ);
      ctx.stroke();
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.moveTo(sxp, syp);
      ctx.lineTo(txp, typ);
      ctx.stroke();
    }

    // 5. Architectural Multi-Tier Airport Terminal Buildings (clickable for utilization summary!)
    for (const term of airport.terminals ?? []) {
      const isHovered = hoveredTerminalId === term.id;
      const isSelected = selectedTerminalId === term.id;
      const accentStroke = isSelected
        ? '#38BDF8'
        : isHovered
          ? '#60A5FA'
          : term.schengen === false
            ? '#6366F1'
            : '#3B82F6';
      const tm = terminalMetricsMap.get(term.id);
      let liveOcc = 0;
      const cap = tm ? tm.standIds.length : 0;
      if (tm) {
        for (const sid of tm.standIds) {
          const s = snapshot.standStatus.get(sid);
          if (s && (s.status === 'OCCUPIED' || s.status === 'REMOTE')) liveOcc++;
        }
      }
      const livePct = cap > 0 ? Math.round((liveOcc / cap) * 100) : 0;

      const drawParts = term.architecturalParts && term.architecturalParts.length > 0
        ? term.architecturalParts
        : term.polygonXy && term.polygonXy.length >= 3
          ? [{ kind: 'MAIN', polygonXy: term.polygonXy }]
          : null;

      if (drawParts) {
        // Foundation drop bevel for architectural relief
        for (const part of drawParts) {
          if (!part.polygonXy || part.polygonXy.length < 3) continue;
          drawArchitecturalPoly(ctx, part.polygonXy, toScreenX, toScreenY, 2.5, 3.5);
          ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
          ctx.fill();
        }
        // Main roof slabs + structural inset bevel + accent fascia
        for (const part of drawParts) {
          if (!part.polygonXy || part.polygonXy.length < 3) continue;
          drawArchitecturalPoly(ctx, part.polygonXy, toScreenX, toScreenY);
          const isBridge = part.kind === 'BRIDGE';
          const isSat = part.kind === 'SATELLITE';
          ctx.fillStyle = isSelected
            ? '#243449'
            : isHovered
              ? '#223044'
              : isBridge
                ? '#202733'
                : isSat
                  ? '#252F40'
                  : '#1F2633';
          ctx.fill();
          ctx.strokeStyle = accentStroke;
          ctx.globalAlpha = isSelected ? 1 : isHovered ? 0.9 : 0.65;
          ctx.lineWidth = isSelected ? 2.2 : isHovered ? 1.8 : 1.2;
          ctx.stroke();
          ctx.globalAlpha = 1;

          // Subtle skylight/roof deck inner seam on primary halls & satellites
          if (!isBridge && part.polygonXy.length === 4) {
            const c = polygonCenter(part.polygonXy);
            const inset: [number, number][] = part.polygonXy.map(([px, py]) => [
              c[0] + (px - c[0]) * 0.72,
              c[1] + (py - c[1]) * 0.65,
            ]);
            drawArchitecturalPoly(ctx, inset, toScreenX, toScreenY);
            ctx.fillStyle = 'rgba(56, 189, 248, 0.05)';
            ctx.fill();
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
            ctx.lineWidth = 0.75;
            ctx.stroke();
          } else if (part.kind === 'CORE' && part.polygonXy.length >= 8) {
            const c = polygonCenter(part.polygonXy);
            const inset: [number, number][] = part.polygonXy.map(([px, py]) => [
              c[0] + (px - c[0]) * 0.52,
              c[1] + (py - c[1]) * 0.52,
            ]);
            drawArchitecturalPoly(ctx, inset, toScreenX, toScreenY);
            ctx.fillStyle = '#0F141D';
            ctx.fill();
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
      } else {
        const rx = toScreenX(term.x);
        const ry = toScreenY(term.y);
        const rw = term.width * sx * zoom;
        const rh = term.height * sy * zoom;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
        ctx.fillRect(rx + 2.5, ry + 3.5, rw, rh);
        ctx.fillStyle = isSelected ? '#243449' : isHovered ? '#223044' : '#1F2633';
        ctx.strokeStyle = accentStroke;
        ctx.lineWidth = isSelected ? 2.2 : 1.25;
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
      }

      // Crisp compact building badge label + live utilization micro-bar
      const labelCenter =
        term.polygonXy && term.polygonXy.length >= 3
          ? polygonCenter(term.polygonXy)
          : [term.x + term.width / 2, term.y + term.height / 2];
      const lx = toScreenX(labelCenter[0]);
      const ly = toScreenY(labelCenter[1]);
      const fontSize = Math.max(7.5, Math.min(11, Math.round(8 * Math.sqrt(zoom))));
      ctx.font = `600 ${fontSize}px Inter, sans-serif`;
      const compactLabel = term.label
        .replace(/TERMINAL\s+/i, 'T')
        .replace(/\s*\(.*?\)/g, '')
        .replace(/\s+Satellite/i, ' Sat')
        .trim();
      const lbl = zoom < 1.35 ? compactLabel : term.label;
      const bw = Math.max(30, ctx.measureText(lbl).width + 10);
      const bh = cap > 0 ? fontSize + 9 : fontSize + 5;
      ctx.fillStyle = isSelected ? 'rgba(12, 24, 38, 0.95)' : 'rgba(15, 17, 21, 0.92)';
      ctx.strokeStyle = isSelected ? '#38BDF8' : isHovered ? '#60A5FA' : 'rgba(100, 116, 139, 0.72)';
      ctx.lineWidth = isSelected ? 1.25 : 0.85;
      ctx.fillRect(lx - bw / 2, ly - bh / 2, bw, bh);
      ctx.strokeRect(lx - bw / 2, ly - bh / 2, bw, bh);
      ctx.fillStyle = '#F1F5F9';
      ctx.textAlign = 'center';
      ctx.fillText(lbl, lx, ly - (cap > 0 ? 1 : -2.5));
      if (cap > 0) {
        const barW = bw - 8;
        const barX = lx - barW / 2;
        const barY = ly + bh / 2 - 4;
        ctx.fillStyle = '#1E293B';
        ctx.fillRect(barX, barY, barW, 2.2);
        ctx.fillStyle = livePct >= 80 ? '#EF4444' : livePct >= 50 ? '#F59E0B' : '#10B981';
        ctx.fillRect(barX, barY, Math.max(2, (barW * livePct) / 100), 2.2);
      }
    }

    // Runways (scaled asphalt polygons + threshold bars + TDZ + designators)
    for (const rwy of airport.runways) {
      const thrNode = nodeMap.get(rwy.thresholdNodeId);
      const endNode =
        (rwy.endNodeId ? nodeMap.get(rwy.endNodeId) : undefined) ??
        nodeMap.get(rwy.exitNodeIds[rwy.exitNodeIds.length - 1] ?? rwy.thresholdNodeId);

      let x1: number;
      let y1: number;
      let x2: number;
      let y2: number;
      if (thrNode && endNode && (thrNode.x !== endNode.x || thrNode.y !== endNode.y)) {
        x1 = toScreenX(thrNode.x);
        y1 = toScreenY(thrNode.y);
        x2 = toScreenX(endNode.x);
        y2 = toScreenY(endNode.y);
      } else {
        const cy = toScreenY(rwy.yMeters);
        x1 = toScreenX(240);
        y1 = cy;
        x2 = toScreenX(2170);
        y2 = cy;
      }

      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.max(30, Math.hypot(dx, dy));
      const angle = Math.atan2(dy, dx);
      const rh = Math.max(12, 22 * baseScale * zoom);
      const isClosed = sim.closedRunwayId === rwy.id;
      const [thrLabel, oppLabel] = runwayPairLabels(rwy.id);

      ctx.save();
      ctx.translate(x1, y1);
      ctx.rotate(angle);

      ctx.fillStyle = isClosed ? '#2A181B' : '#2A313F';
      ctx.strokeStyle = isClosed ? '#DC2626' : '#3E4759';
      ctx.lineWidth = 1.2;
      ctx.fillRect(-8, -rh / 2, len + 16, rh);
      ctx.strokeRect(-8, -rh / 2, len + 16, rh);

      // Threshold piano keys
      ctx.fillStyle = '#E5E7EB';
      const bars = 4;
      const barSpacing = (rh - 4) / bars;
      for (let b = 0; b < bars; b++) {
        const by = -rh / 2 + 2 + b * barSpacing + 0.8;
        ctx.fillRect(-3, by, Math.max(5, 8 * Math.sqrt(zoom)), Math.max(1, barSpacing * 0.45));
        ctx.fillRect(len - Math.max(5, 8 * Math.sqrt(zoom)) + 3, by, Math.max(5, 8 * Math.sqrt(zoom)), Math.max(1, barSpacing * 0.45));
      }

      // TDZ markings
      const tdzOffset = Math.min(len * 0.18, 28 * Math.sqrt(zoom));
      ctx.fillRect(tdzOffset, -rh * 0.28, 10, 1.8);
      ctx.fillRect(tdzOffset, rh * 0.28 - 1.8, 10, 1.8);
      ctx.fillRect(len - tdzOffset - 10, -rh * 0.28, 10, 1.8);
      ctx.fillRect(len - tdzOffset - 10, rh * 0.28 - 1.8, 10, 1.8);

      // Dashed white centerline
      ctx.strokeStyle = 'rgba(229, 231, 235, 0.72)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([8, 7]);
      ctx.beginPath();
      ctx.moveTo(tdzOffset + 16, 0);
      ctx.lineTo(Math.max(tdzOffset + 20, len - tdzOffset - 16), 0);
      ctx.stroke();
      ctx.setLineDash([]);

      // Designator markings (kept upright regardless of runway heading)
      const flipText = Math.abs(angle) > Math.PI / 2;
      ctx.fillStyle = isClosed ? '#FCA5A5' : '#F3F4F6';
      ctx.font = `700 ${Math.max(8, Math.min(13, Math.round(9 * Math.sqrt(zoom))))}px "JetBrains Mono", monospace`;
      ctx.textBaseline = 'middle';

      ctx.save();
      ctx.translate(10, 0);
      if (flipText) ctx.rotate(Math.PI);
      ctx.textAlign = flipText ? 'right' : 'left';
      ctx.fillText(isClosed ? `${thrLabel} CLSD` : thrLabel, 0, 0.5);
      ctx.restore();

      ctx.save();
      ctx.translate(len - 10, 0);
      if (flipText) ctx.rotate(Math.PI);
      ctx.textAlign = flipText ? 'left' : 'right';
      ctx.fillText(oppLabel, 0, 0.5);
      ctx.restore();
      ctx.textBaseline = 'alphabetic';

      if (isClosed) {
        ctx.strokeStyle = '#EF4444';
        ctx.lineWidth = 2;
        for (let cx = 60; cx < len - 50; cx += Math.max(70, len / 4)) {
          ctx.beginPath();
          ctx.moveTo(cx - 6, -6);
          ctx.lineTo(cx + 6, 6);
          ctx.moveTo(cx + 6, -6);
          ctx.lineTo(cx - 6, 6);
          ctx.stroke();
        }
      }

      ctx.restore();
    }

    // Holding point markers
    for (const node of airport.nodes) {
      if (node.kind === 'HOLD_POINT') {
        const hx = toScreenX(node.x);
        const hy = toScreenY(node.y);
        ctx.fillStyle = '#D97706';
        ctx.fillRect(hx - 6, hy - 2, 12, 1.5);
        ctx.fillRect(hx - 6, hy + 1, 12, 1.5);
        if (zoom >= 1.15) {
          ctx.font = `600 8px "JetBrains Mono", monospace`;
          ctx.textAlign = 'center';
          ctx.fillText(node.label, hx, hy + 11);
        }
      }
    }

    // Stand parking bays (oriented concrete apron pads + yellow lead-in + stop bar + adaptive labels)
    const padLen = Math.max(10, Math.min(28, 12 * baseScale * zoom * 1.4));
    const padWid = Math.max(7.5, Math.min(22, 9.5 * baseScale * zoom * 1.4));
    const selectedTermStandSet = new Set(
      selectedTerminalId ? terminalMetricsMap.get(selectedTerminalId)?.standIds ?? [] : [],
    );

    for (const stand of airport.stands) {
      const node = nodeMap.get(stand.nodeId);
      if (!node) continue;
      const st = snapshot.standStatus.get(stand.id);
      const px = toScreenX(node.x);
      const py = toScreenY(node.y);
      if (px < -30 || px > w + 30 || py < -30 || py > h + 30) continue;

      const isTermHighlight = selectedTermStandSet.has(stand.id);
      const angle = standFacingAngle.get(stand.id) ?? 0;

      let fill = stand.kind === 'REMOTE' ? 'rgba(30, 35, 48, 0.85)' : 'rgba(22, 26, 35, 0.9)';
      let stroke = isTermHighlight ? '#38BDF8' : stand.kind === 'REMOTE' ? '#3B3F56' : '#334155';
      let dotColor = '#10B981';
      if (st?.status === 'OCCUPIED') {
        fill = 'rgba(59, 130, 246, 0.26)';
        stroke = '#3B82F6';
        dotColor = '#60A5FA';
      } else if (st?.status === 'BUFFER') {
        fill = 'rgba(217, 119, 6, 0.25)';
        stroke = '#D97706';
        dotColor = '#FBBF24';
      } else if (st?.status === 'REMOTE') {
        fill = 'rgba(139, 92, 246, 0.28)';
        stroke = '#8B5CF6';
        dotColor = '#A78BFA';
      }

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(angle);
      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = isTermHighlight ? 1.5 : 0.9;
      ctx.fillRect(-padLen / 2, -padWid / 2, padLen, padWid);
      ctx.strokeRect(-padLen / 2, -padWid / 2, padLen, padWid);

      // Lead-in yellow centerline + nose-wheel stop bar
      ctx.strokeStyle = 'rgba(202, 138, 4, 0.72)';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(padLen / 2, 0);
      ctx.lineTo(-padLen * 0.22, 0);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-padLen * 0.22, -padWid * 0.26);
      ctx.lineTo(-padLen * 0.22, padWid * 0.26);
      ctx.stroke();

      // Tiny occupancy status dot
      ctx.fillStyle = dotColor;
      ctx.beginPath();
      ctx.arc(-padLen * 0.22, 0, Math.max(1.2, Math.min(2.2, zoom * 1.1)), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      const showStandLabel =
        zoom >= 1.45 ||
        st?.status === 'OCCUPIED' ||
        st?.status === 'BUFFER' ||
        st?.status === 'REMOTE' ||
        isTermHighlight;
      if (showStandLabel) {
        ctx.fillStyle = st ? '#F1F5F9' : '#94A3B8';
        ctx.font = `600 ${zoom >= 1.8 ? 8.5 : 7}px "JetBrains Mono", monospace`;
        ctx.textAlign = 'center';
        ctx.fillText(stand.id, px, py + padWid / 2 + 7);
      }
    }

    // Weather Radar Precipitation Overlay (authentic ATC dBZ reflectivity bands)
    if (showWeatherRadar && weather && weather.cells.length > 0) {
      ctx.save();
      for (const cell of weather.cells) {
        const cx = toScreenX(cell.x);
        const cy = toScreenY(cell.y);
        const rx = Math.max(16, cell.rx * sx * zoom);
        const ry = Math.max(12, cell.ry * sy * zoom);
        if (cx + rx < -40 || cx - rx > w + 40 || cy + ry < -40 || cy - ry > h + 40) continue;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate((cell.rotationDeg * Math.PI) / 180);
        ctx.scale(1, ry / rx);

        const grad = ctx.createRadialGradient(0, 0, rx * 0.06, 0, 0, rx);
        const op = Math.max(0.15, Math.min(0.95, radarOpacity));
        if (cell.dbz >= 50) {
          // Severe convective core: Red -> Amber -> Green -> Blue-Cyan
          grad.addColorStop(0, `rgba(220, 38, 38, ${(0.58 * op).toFixed(3)})`);
          grad.addColorStop(0.28, `rgba(217, 119, 6, ${(0.48 * op).toFixed(3)})`);
          grad.addColorStop(0.6, `rgba(16, 185, 129, ${(0.34 * op).toFixed(3)})`);
          grad.addColorStop(0.84, `rgba(37, 99, 235, ${(0.22 * op).toFixed(3)})`);
          grad.addColorStop(1, 'rgba(37, 99, 235, 0)');
        } else if (cell.dbz >= 38) {
          // Heavy shower: Amber -> Green -> Blue-Cyan
          grad.addColorStop(0, `rgba(217, 119, 6, ${(0.50 * op).toFixed(3)})`);
          grad.addColorStop(0.4, `rgba(16, 185, 129, ${(0.36 * op).toFixed(3)})`);
          grad.addColorStop(0.75, `rgba(37, 99, 235, ${(0.22 * op).toFixed(3)})`);
          grad.addColorStop(1, 'rgba(37, 99, 235, 0)');
        } else if (cell.dbz >= 26) {
          // Moderate rain: Emerald -> Blue-Cyan
          grad.addColorStop(0, `rgba(16, 185, 129, ${(0.42 * op).toFixed(3)})`);
          grad.addColorStop(0.58, `rgba(56, 189, 248, ${(0.24 * op).toFixed(3)})`);
          grad.addColorStop(1, 'rgba(37, 99, 235, 0)');
        } else {
          // Light mist/precipitation: muted blue
          grad.addColorStop(0, `rgba(56, 189, 248, ${(0.28 * op).toFixed(3)})`);
          grad.addColorStop(0.68, `rgba(29, 78, 216, ${(0.16 * op).toFixed(3)})`);
          grad.addColorStop(1, 'rgba(29, 78, 216, 0)');
        }

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, rx, 0, Math.PI * 2);
        ctx.fill();

        // Subtle radar reflectivity contour ring
        ctx.strokeStyle =
          cell.dbz >= 50
            ? `rgba(248, 113, 113, ${(0.42 * op).toFixed(3)})`
            : cell.dbz >= 38
            ? `rgba(251, 191, 36, ${(0.34 * op).toFixed(3)})`
            : `rgba(52, 211, 153, ${(0.24 * op).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(0, 0, rx * 0.56, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        // Compact dBZ core marker
        if (cell.dbz >= 26) {
          ctx.fillStyle = `rgba(243, 244, 246, ${Math.min(0.85, op + 0.2).toFixed(2)})`;
          ctx.font = `600 9px "JetBrains Mono", monospace`;
          ctx.textAlign = 'center';
          ctx.fillText(`${Math.round(cell.dbz)} dBZ`, cx, cy + 3);
        }
      }
      ctx.restore();
    }

    // Dynamic Wind Vector Arrows across airfield grid
    if (showWindVectors && weather && weather.windVectors.length > 0) {
      ctx.save();
      const arrowScale = Math.max(0.85, Math.min(1.45, Math.sqrt(zoom)));
      for (const vec of weather.windVectors) {
        const vx = toScreenX(vec.x);
        const vy = toScreenY(vec.y);
        if (vx < -24 || vx > w + 24 || vy < -24 || vy > h + 24) continue;

        const len = Math.max(12, Math.min(34, vec.speedKt * 0.92 * arrowScale));
        // Convert compass bearing (0 = North/up, 90 = East/right) to canvas rotation radians
        const rad = ((vec.toDeg - 90) * Math.PI) / 180;
        const vecColor =
          vec.speedKt >= 25
            ? 'rgba(248, 113, 113, 0.78)'
            : vec.speedKt >= 16
            ? 'rgba(245, 158, 11, 0.72)'
            : 'rgba(125, 211, 252, 0.60)';

        ctx.save();
        ctx.translate(vx, vy);
        ctx.rotate(rad);

        ctx.strokeStyle = vecColor;
        ctx.fillStyle = vecColor;
        ctx.lineWidth = 1.35;

        // Shaft
        ctx.beginPath();
        ctx.moveTo(-len * 0.5, 0);
        ctx.lineTo(len * 0.5, 0);
        ctx.stroke();

        // Arrowhead chevron
        ctx.beginPath();
        ctx.moveTo(len * 0.5, 0);
        ctx.lineTo(len * 0.5 - 5.5, -3.2);
        ctx.moveTo(len * 0.5, 0);
        ctx.lineTo(len * 0.5 - 5.5, 3.2);
        ctx.stroke();

        // Subtle tail dot anchor
        ctx.beginPath();
        ctx.arc(-len * 0.5, 0, 1.4, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();

        if (zoom >= 1.25) {
          ctx.fillStyle = 'rgba(203, 213, 225, 0.68)';
          ctx.font = `500 8px "JetBrains Mono", monospace`;
          ctx.textAlign = 'center';
          ctx.fillText(`${Math.round(vec.speedKt)}kt`, vx, vy + 15);
        }
      }
      ctx.restore();
    }

    // Selected flight flat vector route paths with directional arrowheads
    if (showRouteOverlay && selectedFlightId) {
      const selectedPf = sim.flights.find((f) => f.flightId === selectedFlightId);
      if (selectedPf) {
        const toPts = (ids: string[]) =>
          ids
            .map((nid) => nodeMap.get(nid))
            .filter((n): n is NonNullable<typeof n> => Boolean(n))
            .map((n) => ({ x: toScreenX(n.x), y: toScreenY(n.y) }));

        if (irlBaselineFlight) {
          drawVectorArrowPath(ctx, toPts(irlBaselineFlight.outboundPathNodeIds), '#F59E0B', true);
        }
        drawVectorArrowPath(ctx, toPts(selectedPf.inboundPathNodeIds), '#38BDF8', false);
        drawVectorArrowPath(ctx, toPts(selectedPf.outboundPathNodeIds), '#10B981', false);
      }
    }

    // GSE Vehicles on dedicated service roads (distinct silhouettes + aircraft priority yield badge)
    if (showVehicles) {
      for (const v of snapshot.vehicles) {
        const vx = toScreenX(v.x);
        const vy = toScreenY(v.y);
        if (vx < -20 || vx > w + 20 || vy < -20 || vy > h + 20) continue;

        if (v.yielding) {
          ctx.strokeStyle = '#F59E0B';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(vx, vy, 7.5, 0, Math.PI * 2);
          ctx.stroke();
        }

        ctx.save();
        ctx.translate(vx, vy);
        ctx.rotate((v.headingDeg * Math.PI) / 180);
        if (v.type === 'PAX_BUS') {
          ctx.fillStyle = '#38BDF8';
          ctx.strokeStyle = '#0F1115';
          ctx.lineWidth = 0.7;
          ctx.fillRect(-5, -2.2, 10, 4.4);
          ctx.strokeRect(-5, -2.2, 10, 4.4);
        } else if (v.type === 'FUEL_TRUCK') {
          ctx.fillStyle = '#D97706';
          ctx.strokeStyle = '#0F1115';
          ctx.lineWidth = 0.7;
          ctx.fillRect(-4.2, -2.3, 8.4, 4.6);
          ctx.strokeRect(-4.2, -2.3, 8.4, 4.6);
          ctx.fillStyle = '#FEF3C7';
          ctx.fillRect(-2.4, -1.2, 3.6, 2.4);
        } else if (v.type === 'TOW_TUG') {
          ctx.fillStyle = '#8B5CF6';
          ctx.strokeStyle = '#0F1115';
          ctx.lineWidth = 0.7;
          ctx.fillRect(-3.5, -2.5, 7, 5);
          ctx.strokeRect(-3.5, -2.5, 7, 5);
        } else {
          ctx.fillStyle = '#94A3B8';
          ctx.strokeStyle = '#0F1115';
          ctx.lineWidth = 0.7;
          ctx.fillRect(-2.8, -2, 5.6, 4);
          ctx.strokeRect(-2.8, -2, 5.6, 4);
        }
        ctx.restore();

        if (v.yielding && zoom >= 1.05) {
          ctx.fillStyle = 'rgba(15, 17, 21, 0.9)';
          ctx.strokeStyle = '#F59E0B';
          ctx.lineWidth = 0.8;
          const txt = v.yieldToCallsign ? `YLD ${v.yieldToCallsign}` : 'YLD';
          ctx.font = `600 7px "JetBrains Mono", monospace`;
          const tw = ctx.measureText(txt).width + 6;
          ctx.fillRect(vx + 8, vy - 11, tw, 10);
          ctx.strokeRect(vx + 8, vy - 11, tw, 10);
          ctx.fillStyle = '#FCD34D';
          ctx.textAlign = 'left';
          ctx.fillText(txt, vx + 11, vy - 3.5);
        }
      }
    }

    // Aircraft trails, rotated silhouettes, and collision-avoiding tags
    const placedTagBoxes: { x: number; y: number; w: number; h: number }[] = [];
    const acScaleBoost = Math.min(1.5, Math.max(0.9, Math.sqrt(zoom)));

    for (const ac of snapshot.aircraft) {
      const color = stateColor(ac);
      const isSelected = ac.flightId === selectedFlightId;

      if (showTrails && ac.trail.length > 1) {
        for (let i = 0; i < ac.trail.length - 1; i++) {
          const p0 = ac.trail[i];
          const p1 = ac.trail[i + 1];
          const alpha = ((i + 1) / ac.trail.length) * 0.45;
          ctx.strokeStyle =
            color === '#EF4444'
              ? `rgba(239,68,68,${alpha})`
              : color === '#F59E0B'
              ? `rgba(245,158,11,${alpha})`
              : color === '#38BDF8'
              ? `rgba(56,189,248,${alpha})`
              : `rgba(16,185,129,${alpha})`;
          ctx.lineWidth = isSelected ? 2 : 1.5;
          ctx.beginPath();
          ctx.moveTo(toScreenX(p0.x), toScreenY(p0.y));
          ctx.lineTo(toScreenX(p1.x), toScreenY(p1.y));
          ctx.stroke();
        }
      }

      const px = toScreenX(ac.x);
      const py = toScreenY(ac.y);
      if (px < -40 || px > w + 40 || py < -40 || py > h + 40) continue;

      if (isSelected) {
        ctx.strokeStyle = '#E5E7EB';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(px, py, 12 * acScaleBoost, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate((ac.headingDeg * Math.PI) / 180);
      const scale = (ac.icaoCode === 'F' ? 1.22 : ac.icaoCode === 'E' ? 1.08 : 0.92) * acScaleBoost;
      ctx.scale(scale, scale);
      ctx.fillStyle = color;
      ctx.strokeStyle = '#0F1115';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(9, 0);
      ctx.lineTo(2.5, -1.6);
      ctx.lineTo(-1, -8.5);
      ctx.lineTo(-3, -8.5);
      ctx.lineTo(-2, -1.6);
      ctx.lineTo(-7, -1.2);
      ctx.lineTo(-9.5, -3.8);
      ctx.lineTo(-10.5, -3.8);
      ctx.lineTo(-9, 0);
      ctx.lineTo(-10.5, 3.8);
      ctx.lineTo(-9.5, 3.8);
      ctx.lineTo(-7, 1.2);
      ctx.lineTo(-2, 1.6);
      ctx.lineTo(-3, 8.5);
      ctx.lineTo(-1, 8.5);
      ctx.lineTo(2.5, 1.6);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      const tagW = 94;
      const tagH = 25;
      const offsets = [
        [13, -28],
        [13, 8],
        [-106, -28],
        [-106, 8],
        [13, -55],
        [-106, -55],
        [13, 35],
        [-106, 35],
      ];
      let tagX = px + 13;
      let tagY = py - 28;
      for (const [ox, oy] of offsets) {
        const cx = Math.max(4, Math.min(w - tagW - 4, px + ox));
        const cy = Math.max(4, Math.min(h - tagH - 4, py + oy));
        const hits = placedTagBoxes.some(
          (b) => cx < b.x + b.w && cx + tagW > b.x && cy < b.y + b.h && cy + tagH > b.y,
        );
        if (!hits) {
          tagX = cx;
          tagY = cy;
          break;
        }
      }
      placedTagBoxes.push({ x: tagX, y: tagY, w: tagW, h: tagH });

      ctx.strokeStyle = 'rgba(156, 163, 175, 0.45)';
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(tagX + (tagX > px ? 0 : tagW), tagY + tagH / 2);
      ctx.stroke();

      ctx.fillStyle = isSelected ? 'rgba(15, 17, 21, 0.94)' : 'rgba(15, 17, 21, 0.82)';
      ctx.strokeStyle = isSelected ? '#38BDF8' : '#262B36';
      ctx.lineWidth = 1;
      ctx.fillRect(tagX, tagY, tagW, tagH);
      ctx.strokeRect(tagX, tagY, tagW, tagH);

      ctx.fillStyle = '#F3F4F6';
      ctx.font = `600 9px "JetBrains Mono", monospace`;
      ctx.textAlign = 'left';
      ctx.fillText(`${ac.callsign}|${ac.aircraftType}`, tagX + 4, tagY + 10);

      ctx.fillStyle = '#9CA3AF';
      ctx.font = `400 8.5px "JetBrains Mono", monospace`;
      ctx.fillText(`${ac.speedKt}kt|${shortStateLabel(ac.state)}`, tagX + 4, tagY + 20);
    }

    if (hoveredVehicle) {
      const vx = toScreenX(hoveredVehicle.x);
      const vy = toScreenY(hoveredVehicle.y);
      ctx.fillStyle = '#0F1115';
      ctx.strokeStyle = '#262B36';
      ctx.fillRect(vx + 8, vy - 18, 74, 16);
      ctx.strokeRect(vx + 8, vy - 18, 74, 16);
      ctx.fillStyle = '#E5E7EB';
      ctx.font = `500 9px "JetBrains Mono", monospace`;
      ctx.textAlign = 'left';
      ctx.fillText(hoveredVehicle.label, vx + 12, vy - 7);
    }

    ctx.restore();
  }, [
    airport,
    size,
    zoom,
    pan,
    snapshot,
    sim,
    selectedFlightId,
    showRouteOverlay,
    showTrails,
    showVehicles,
    showWeatherRadar,
    showWindVectors,
    radarOpacity,
    weather,
    hoveredVehicle,
    hoveredTerminalId,
    selectedTerminalId,
    terminalMetricsMap,
    contactJetbridges,
    standFacingAngle,
    nodeMap,
    irlBaselineFlight,
  ]);

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
      moved: false,
    };
  };

  const handleMouseUp = () => {
    if (dragRef.current.active && dragRef.current.moved) {
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 30);
    }
    dragRef.current.active = false;
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (suppressClickRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const sx = size.width / WORLD_W;
    const sy = size.height / WORLD_H;

    let closest: LiveAircraftState | null = null;
    let minDist = 28;
    for (const ac of snapshot.aircraft) {
      const screenX = ac.x * sx * zoom + pan.x;
      const screenY = ac.y * sy * zoom + pan.y;
      const d = Math.hypot(screenX - cx, screenY - cy);
      if (d < minDist) {
        minDist = d;
        closest = ac;
      }
    }
    if (closest) {
      onSelectFlight(closest.flightId);
      return;
    }

    // Check if user clicked on any airport terminal building
    const wx = (cx - pan.x) / (sx * zoom);
    const wy = (cy - pan.y) / (sy * zoom);
    const clickedTerm = (airport.terminals ?? []).find((t) => hitTestTerminal(t, wx, wy)) ?? null;
    if (clickedTerm) {
      setSelectedTerminalId((cur) => (cur === clickedTerm.id ? null : clickedTerm.id));
      onSelectFlight(null);
      return;
    }
    setSelectedTerminalId(null);
    onSelectFlight(null);
  };

  const handleCanvasMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      if (Math.hypot(dx, dy) > 4) {
        dragRef.current.moved = true;
      }
      if (dragRef.current.moved) {
        setView((prev) => ({
          ...prev,
          panX: dragRef.current.origPanX + dx,
          panY: dragRef.current.origPanY + dy,
        }));
      }
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const sx = size.width / WORLD_W;
    const sy = size.height / WORLD_H;

    if (showVehicles) {
      let found: LiveVehicleState | null = null;
      for (const v of snapshot.vehicles) {
        const vx = v.x * sx * zoom + pan.x;
        const vy = v.y * sy * zoom + pan.y;
        if (Math.hypot(vx - cx, vy - cy) < 14) {
          found = v;
          break;
        }
      }
      if (found?.id !== hoveredVehicle?.id) {
        setHoveredVehicle(found);
      }
    } else if (hoveredVehicle) {
      setHoveredVehicle(null);
    }

    const wx = (cx - pan.x) / (sx * zoom);
    const wy = (cy - pan.y) / (sy * zoom);
    const hoveredTerm = (airport.terminals ?? []).find((t) => hitTestTerminal(t, wx, wy)) ?? null;
    const nextTid = hoveredTerm?.id ?? null;
    if (nextTid !== hoveredTerminalId) {
      setHoveredTerminalId(nextTid);
    }
  };

  const selectedTerminal = selectedTerminalId
    ? (airport.terminals ?? []).find((t) => t.id === selectedTerminalId) ?? null
    : null;
  const selectedTermMetrics = selectedTerminalId
    ? terminalMetricsMap.get(selectedTerminalId) ?? null
    : null;
  const selectedTermLiveStats = useMemo(() => {
    if (!selectedTerminal || !selectedTermMetrics) return null;
    const standSet = new Set(selectedTermMetrics.standIds);
    const gates = selectedTermMetrics.standIds.map((sid) => {
      const st = snapshot.standStatus.get(sid);
      return { id: sid, status: st?.status ?? 'FREE', flight: st?.flight };
    });
    const occupied = gates.filter((g) => g.status === 'OCCUPIED' || g.status === 'REMOTE').length;
    const buffer = gates.filter((g) => g.status === 'BUFFER').length;
    const livePct = gates.length > 0 ? Math.round((occupied / gates.length) * 100) : 0;
    const flightIds = new Set(sim.flights.filter((f) => standSet.has(f.standId)).map((f) => f.flightId));
    const activeGse = snapshot.vehicles.filter(
      (v) => v.assignedFlightId && flightIds.has(v.assignedFlightId),
    ).length;
    return { gates, occupied, buffer, livePct, activeGse };
  }, [selectedTerminal, selectedTermMetrics, snapshot.standStatus, snapshot.vehicles, sim.flights]);

  return (
    <div ref={containerRef} className="w-full relative select-none">
      <canvas
        ref={canvasRef}
        data-testid="airfield-canvas"
        data-zoom={zoom.toFixed(2)}
        onMouseDown={handleMouseDown}
        onMouseUp={handleMouseUp}
        onClick={handleCanvasClick}
        onMouseMove={handleCanvasMove}
        onMouseLeave={() => {
          handleMouseUp();
          setHoveredVehicle(null);
          setHoveredTerminalId(null);
        }}
        style={{ width: size.width, height: size.height }}
        className={`block rounded border border-[#262B36] bg-[#0F1115] ${
          hoveredTerminalId ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing'
        }`}
      />

      {/* Interactive Building Summary & Utilization Inspector Card */}
      {selectedTerminal && selectedTermMetrics && selectedTermLiveStats && (
        <div
          data-testid="building-inspector-card"
          className="absolute top-12 right-2.5 z-20 w-[290px] max-h-[calc(100%-64px)] overflow-y-auto rounded border border-[#38BDF8]/60 bg-[#0F1115]/95 p-3 text-[#E2E8F0] space-y-2.5"
        >
          <div className="flex items-start justify-between gap-2 border-b border-[#262B36] pb-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                <span className="text-xs font-semibold truncate">{selectedTerminal.label}</span>
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-[10px] font-mono text-[#94A3B8]">
                <span>{selectedTermMetrics.schengen ? 'Schengen' : 'Non-Schengen'}</span>
                <span>·</span>
                <span>{Math.round(selectedTermMetrics.footprintAreaM2 / 1000)}k m²</span>
                <span>·</span>
                <span>{selectedTermMetrics.partsCount} sect.</span>
              </div>
            </div>
            <button
              type="button"
              aria-label="Close building summary"
              onClick={() => setSelectedTerminalId(null)}
              className="p-0.5 rounded text-[#94A3B8] hover:text-white hover:bg-[#1E232D]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Live Utilization Bar */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] font-mono">
              <span className="text-[#94A3B8] uppercase tracking-wider">Live Utilization</span>
              <span className="font-semibold text-[#F8FAFC] tabular-nums">
                {selectedTermLiveStats.occupied}/{selectedTermLiveStats.gates.length} ({selectedTermLiveStats.livePct}%)
              </span>
            </div>
            <div className="w-full h-2 rounded-sm bg-[#1E232D] overflow-hidden">
              <div
                className="h-full transition-all"
                style={{
                  width: `${selectedTermLiveStats.livePct}%`,
                  backgroundColor:
                    selectedTermLiveStats.livePct >= 80
                      ? '#EF4444'
                      : selectedTermLiveStats.livePct >= 50
                        ? '#F59E0B'
                        : '#10B981',
                }}
              />
            </div>
          </div>

          {/* Metrics Grid */}
          <div className="grid grid-cols-3 gap-1.5 text-center font-mono tabular-nums">
            <div className="rounded border border-[#262B36] bg-[#161920] py-1.5 px-1">
              <div className="text-[9px] text-[#64748B] uppercase">Avg Util</div>
              <div className="text-xs font-semibold text-[#E2E8F0]">{selectedTermMetrics.avgUtilizationPct}%</div>
            </div>
            <div className="rounded border border-[#262B36] bg-[#161920] py-1.5 px-1">
              <div className="text-[9px] text-[#64748B] uppercase">Peak</div>
              <div className="text-xs font-semibold text-[#FBBF24]">{selectedTermMetrics.peakUtilizationPct}%</div>
            </div>
            <div className="rounded border border-[#262B36] bg-[#161920] py-1.5 px-1">
              <div className="text-[9px] text-[#64748B] uppercase">Dwell</div>
              <div className="text-xs font-semibold text-[#38BDF8]">{selectedTermMetrics.avgDwellMin}m</div>
            </div>
            <div className="rounded border border-[#262B36] bg-[#161920] py-1.5 px-1">
              <div className="text-[9px] text-[#64748B] uppercase">Flights</div>
              <div className="text-xs font-semibold text-[#E2E8F0]">{selectedTermMetrics.totalFlights}</div>
            </div>
            <div className="rounded border border-[#262B36] bg-[#161920] py-1.5 px-1">
              <div className="text-[9px] text-[#64748B] uppercase">Arr/Dep</div>
              <div className="text-[11px] font-semibold text-[#E2E8F0]">
                {selectedTermMetrics.inboundCount}/{selectedTermMetrics.outboundCount}
              </div>
            </div>
            <div className="rounded border border-[#262B36] bg-[#161920] py-1.5 px-1">
              <div className="text-[9px] text-[#64748B] uppercase">GSE Act.</div>
              <div className="text-xs font-semibold text-[#10B981]">{selectedTermLiveStats.activeGse}</div>
            </div>
          </div>

          {/* 24-Bucket Utilization Sparkline */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[9px] font-mono text-[#64748B] uppercase">
              <span>Occupancy Profile</span>
              <span>
                {formatClockHm(sim.startSec)} – {formatClockHm(sim.endSec)}
              </span>
            </div>
            <svg viewBox="0 0 240 42" className="w-full h-10 bg-[#161920] rounded border border-[#262B36]">
              {selectedTermMetrics.timelinePct.map((pct, i) => {
                const barW = 240 / selectedTermMetrics.timelinePct.length - 1.5;
                const bh = Math.max(2, (pct / 100) * 34);
                return (
                  <rect
                    key={i}
                    x={i * (240 / selectedTermMetrics.timelinePct.length) + 0.75}
                    y={38 - bh}
                    width={barW}
                    height={bh}
                    fill={pct >= 80 ? '#EF4444' : pct >= 50 ? '#F59E0B' : '#3B82F6'}
                    opacity={0.78}
                  />
                );
              })}
              <line
                x1={Math.max(
                  1,
                  Math.min(
                    239,
                    ((simTimeSec - sim.startSec) / Math.max(1, sim.endSec - sim.startSec)) * 240,
                  ),
                )}
                y1={0}
                x2={Math.max(
                  1,
                  Math.min(
                    239,
                    ((simTimeSec - sim.startSec) / Math.max(1, sim.endSec - sim.startSec)) * 240,
                  ),
                )}
                y2={42}
                stroke="#FBBF24"
                strokeWidth={1.5}
              />
            </svg>
          </div>

          {/* Connected Gates Matrix */}
          <div className="space-y-1">
            <div className="text-[9px] font-mono text-[#64748B] uppercase">
              Connected Stands ({selectedTermLiveStats.gates.length})
            </div>
            <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
              {selectedTermLiveStats.gates.map((g) => {
                const cls =
                  g.status === 'OCCUPIED'
                    ? 'bg-[#3B82F6]/20 border-[#3B82F6] text-[#93C5FD]'
                    : g.status === 'BUFFER'
                      ? 'bg-[#D97706]/20 border-[#D97706] text-[#FCD34D]'
                      : g.status === 'REMOTE'
                        ? 'bg-[#8B5CF6]/20 border-[#8B5CF6] text-[#C4B5FD]'
                        : 'bg-[#161920] border-[#262B36] text-[#64748B]';
                return (
                  <button
                    key={g.id}
                    type="button"
                    title={g.flight ? `${g.id}: ${g.flight.callsign} (${g.flight.aircraftType})` : `${g.id}: Free`}
                    onClick={() => {
                      if (g.flight) onSelectFlight(g.flight.flightId);
                    }}
                    className={`px-1.5 py-0.5 rounded border text-[9px] font-mono ${cls} ${
                      g.flight ? 'cursor-pointer hover:brightness-125' : 'cursor-default'
                    }`}
                  >
                    {g.id}
                    {g.flight ? ` · ${g.flight.callsign}` : ''}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Nocturnal Tower Weather Radar & Wind HUD */}
      {(showWeatherRadar || showWindVectors) && weather && (
        <div
          data-testid="weather-radar-hud"
          className="absolute bottom-2 left-2 sm:bottom-2.5 sm:left-2.5 z-10 px-2 py-1 sm:px-2.5 sm:py-1.5 rounded border border-[#262B36] bg-[#0F1115]/92 text-[10px] font-mono tabular-nums text-[#D1D5DB] space-y-1 pointer-events-none max-w-[calc(100%-16px)]"
        >
          <div className="flex items-center gap-1.5 sm:gap-2 whitespace-nowrap">
            <span className="text-[#38BDF8] font-semibold">
              {String(weather.windFromDeg).padStart(3, '0')}°/{Math.round(weather.windSpeedKt)}kt
            </span>
            <span className="text-[#6B7280]">·</span>
            <span className="text-[#F59E0B]">G{Math.round(weather.gustKt)}</span>
            <span className="text-[#6B7280]">·</span>
            <span className="text-[#9CA3AF]">{weather.visibilityKm.toFixed(1)} km</span>
          </div>
          {showWeatherRadar && (
            <div className="flex items-center gap-2">
              <div
                aria-hidden="true"
                className="w-20 sm:w-24 h-1.5 rounded-sm overflow-hidden shrink-0"
                style={{
                  background:
                    'linear-gradient(90deg, #1D4ED8 0%, #38BDF8 28%, #10B981 55%, #D97706 78%, #DC2626 100%)',
                }}
              />
              <span className="text-[9px] text-[#9CA3AF] whitespace-nowrap">
                15–55+ dBZ · Max {Math.round(weather.maxDbz)}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Nocturnal Tower Zoom & Fit Controls */}
      <div
        data-testid="schematic-zoom-controls"
        className="absolute top-2.5 right-2.5 z-10 flex items-center gap-1 p-1 rounded border border-[#262B36] bg-[#0F1115]/90"
      >
        <button
          type="button"
          aria-label="Schematic zoom out"
          onClick={() => applyZoomFactor(1 / 1.25, size.width / 2, size.height / 2)}
          className="p-1 rounded text-[#D1D5DB] hover:bg-[#1E232D] hover:text-white transition-colors"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <span
          data-testid="schematic-zoom-level"
          className="px-1.5 text-[11px] font-mono tabular-nums text-[#D1D5DB] min-w-[42px] text-center"
        >
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          aria-label="Schematic zoom in"
          onClick={() => applyZoomFactor(1.25, size.width / 2, size.height / 2)}
          className="p-1 rounded text-[#D1D5DB] hover:bg-[#1E232D] hover:text-white transition-colors"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          aria-label="Schematic fit view"
          onClick={() => {
            setView({ zoom: 1, panX: 0, panY: 0 });
          }}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border-l border-[#262B36] text-[10px] font-mono text-[#9CA3AF] hover:text-white transition-colors"
        >
          <Maximize2 className="w-3 h-3" /> Fit
        </button>
      </div>
    </div>
  );
};
