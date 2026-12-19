import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import { readWorldArtifactsAtTime, sampleWeatherAtTime } from '../core/artifactReader';
import type {
  AirportDefinition,
  LiveAircraftState,
  LiveVehicleState,
  PlannedFlight,
  SimulationResult,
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

  // Reset zoom & pan cleanly when switching airports
  useEffect(() => {
    setView({ zoom: 1, panX: 0, panY: 0 });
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

    // Apron polygons (from backend points)
    for (const apron of airport.aprons ?? []) {
      if (apron.points.length < 3) continue;
      ctx.fillStyle = '#181C24';
      ctx.strokeStyle = '#262B36';
      ctx.lineWidth = 1;
      ctx.beginPath();
      apron.points.forEach(([px, py], i) => {
        const sxp = toScreenX(px);
        const syp = toScreenY(py);
        if (i === 0) ctx.moveTo(sxp, syp);
        else ctx.lineTo(sxp, syp);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // Terminal Concourse Buildings (prefer exact backend polygonXy when available)
    for (const term of airport.terminals ?? []) {
      ctx.fillStyle = '#1E232D';
      ctx.strokeStyle = '#384152';
      ctx.lineWidth = 1.25;
      if (term.shape === 'CIRCLE') {
        const cx = toScreenX(term.x + term.width / 2);
        const cy = toScreenY(term.y + term.height / 2);
        const rad = Math.max(8, ((term.width + term.height) / 4) * baseScale * zoom);
        ctx.beginPath();
        ctx.arc(cx, cy, rad, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#94A3B8';
        ctx.font = `600 ${Math.max(8, Math.min(13, Math.round(9.5 * sy * Math.sqrt(zoom))))}px Inter, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(term.label, cx, cy + 3);
      } else if (term.polygonXy && term.polygonXy.length >= 3) {
        let sumX = 0;
        let sumY = 0;
        ctx.beginPath();
        term.polygonXy.forEach(([px, py], idx) => {
          const xPos = toScreenX(px);
          const yPos = toScreenY(py);
          sumX += xPos;
          sumY += yPos;
          if (idx === 0) ctx.moveTo(xPos, yPos);
          else ctx.lineTo(xPos, yPos);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        const cx = sumX / term.polygonXy.length;
        const cy = sumY / term.polygonXy.length;
        ctx.fillStyle = '#9CA3AF';
        ctx.font = `600 ${Math.max(8, Math.min(12, Math.round(8.5 * sy * Math.sqrt(zoom))))}px Inter, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(term.label, cx, cy + 3);
      } else {
        const rx = toScreenX(term.x);
        const ry = toScreenY(term.y);
        const rw = term.width * sx * zoom;
        const rh = term.height * sy * zoom;
        ctx.beginPath();
        ctx.roundRect(rx, ry, rw, rh, 3);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#9CA3AF';
        ctx.font = `600 ${Math.max(8, Math.min(12, Math.round(9 * sy * Math.sqrt(zoom))))}px Inter, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(term.label, rx + rw / 2, ry + rh / 2 + 3);
      }
    }

    // Taxiways & Service Roads
    for (const edge of airport.edges) {
      const a = nodeMap.get(edge.from);
      const b = nodeMap.get(edge.to);
      if (!a || !b) continue;
      if (a.kind.startsWith('AIR_') || b.kind.startsWith('AIR_')) continue;
      if (a.kind.startsWith('RWY_') && b.kind.startsWith('RWY_')) continue;

      const ax = toScreenX(a.x);
      const ay = toScreenY(a.y);
      const bx = toScreenX(b.x);
      const by = toScreenY(b.y);

      if (edge.isServiceRoad) {
        ctx.strokeStyle = 'rgba(180, 83, 9, 0.35)';
        ctx.lineWidth = Math.max(1.2, 2 * baseScale * Math.sqrt(zoom));
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
        ctx.setLineDash([]);
        continue;
      }

      ctx.strokeStyle = edge.isRunwayCrossing ? '#2F3747' : '#232936';
      ctx.lineWidth = Math.max(4.5, 13 * baseScale * zoom);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();

      ctx.strokeStyle = edge.isRunwayCrossing ? '#D97706' : '#B45309';
      ctx.lineWidth = Math.max(1, 0.9 * Math.sqrt(zoom));
      if (edge.isRunwayCrossing) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.setLineDash([]);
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

    // Stand architectural pads
    const standW = Math.max(15, Math.min(44, 18 * baseScale * zoom * 1.4));
    const standH = Math.max(11, Math.min(34, 14 * baseScale * zoom * 1.4));
    for (const stand of airport.stands) {
      const node = nodeMap.get(stand.nodeId);
      if (!node) continue;
      const st = snapshot.standStatus.get(stand.id);
      const px = toScreenX(node.x);
      const py = toScreenY(node.y);

      let fill = '#161920';
      let stroke = '#2D3442';
      if (st?.status === 'OCCUPIED') {
        fill = 'rgba(59, 130, 246, 0.16)';
        stroke = '#3B82F6';
      } else if (st?.status === 'BUFFER') {
        fill = 'rgba(217, 119, 6, 0.18)';
        stroke = '#D97706';
      } else if (st?.status === 'REMOTE') {
        fill = 'rgba(139, 92, 246, 0.18)';
        stroke = '#8B5CF6';
      }

      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      ctx.fillRect(px - standW / 2, py - standH / 2, standW, standH);
      ctx.strokeRect(px - standW / 2, py - standH / 2, standW, standH);

      ctx.fillStyle = '#CBD5E1';
      ctx.font = `600 ${zoom >= 1.6 ? 9.5 : 8}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.fillText(stand.id, px, py + 3);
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

    // GSE Vehicles
    if (showVehicles) {
      for (const v of snapshot.vehicles) {
        const vx = toScreenX(v.x);
        const vy = toScreenY(v.y);
        ctx.fillStyle =
          v.type === 'TOW_TUG'
            ? '#8B5CF6'
            : v.type === 'FUEL_TRUCK'
            ? '#D97706'
            : v.type === 'PAX_BUS'
            ? '#38BDF8'
            : '#64748B';
        ctx.fillRect(vx - 3, vy - 3, 6, 6);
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
    onSelectFlight(closest ? closest.flightId : null);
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

    if (!showVehicles) {
      if (hoveredVehicle) setHoveredVehicle(null);
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const sx = size.width / WORLD_W;
    const sy = size.height / WORLD_H;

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
  };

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
        }}
        style={{ width: size.width, height: size.height }}
        className="block rounded border border-[#262B36] cursor-grab active:cursor-grabbing bg-[#0F1115]"
      />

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
