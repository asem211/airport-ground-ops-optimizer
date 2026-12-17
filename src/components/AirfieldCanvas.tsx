import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DEMO_AIRPORT } from '../core/data';
import { getLiveWorldSnapshot } from '../core/simulation';
import type { LiveAircraftState, LiveVehicleState, SimulationResult } from '../core/types';

interface AirfieldCanvasProps {
  sim: SimulationResult;
  simTimeSec: number;
  selectedFlightId: string | null;
  onSelectFlight: (flightId: string | null) => void;
  showRouteOverlay: boolean;
  showTrails: boolean;
  showVehicles: boolean;
}

const WORLD_W = 2400;
const WORLD_H = 1300;

function stateColor(ac: LiveAircraftState): string {
  if (ac.state === 'HOLDING' || ac.delayMin >= 15) return '#DC2626'; // Crimson alert
  if (ac.delayMin >= 5 || ac.state === 'PUSHBACK') return '#D97706'; // Amber delayed/pushback
  if (ac.state === 'AIRBORNE_APPROACH' || ac.state === 'CLIMBOUT') return '#38BDF8'; // Sky airborne
  return '#16A34A'; // Nominal ground flow
}

function drawStaticAirfield(ctx: CanvasRenderingContext2D, w: number, h: number, closedRunwayId: string) {
  const sx = w / WORLD_W;
  const sy = h / WORLD_H;
  const mapX = (x: number) => x * sx;
  const mapY = (y: number) => y * sy;

  // Background airfield grass/ground
  ctx.fillStyle = '#0B1120';
  ctx.fillRect(0, 0, w, h);

  // Subtle coordinate grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.05)';
  ctx.lineWidth = 1;
  for (let gx = 200; gx < WORLD_W; gx += 200) {
    ctx.beginPath();
    ctx.moveTo(mapX(gx), 0);
    ctx.lineTo(mapX(gx), h);
    ctx.stroke();
  }
  for (let gy = 200; gy < WORLD_H; gy += 200) {
    ctx.beginPath();
    ctx.moveTo(0, mapY(gy));
    ctx.lineTo(w, mapY(gy));
    ctx.stroke();
  }

  // Apron pavement (Terminal 1 & Terminal 2)
  ctx.fillStyle = '#151E32';
  ctx.strokeStyle = '#24324B';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(mapX(390), mapY(530), mapX(1560) - mapX(390), mapY(695) - mapY(530), 8);
  ctx.fill();
  ctx.stroke();

  // Terminal Concourse Buildings
  ctx.fillStyle = '#1E293B';
  ctx.strokeStyle = '#475569';
  ctx.beginPath();
  ctx.roundRect(mapX(420), mapY(620), mapX(1240) - mapX(420), mapY(675) - mapY(620), 4);
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.roundRect(mapX(1370), mapY(620), mapX(1920) - mapX(1370), mapY(675) - mapY(620), 4);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#94A3B8';
  ctx.font = `600 ${Math.max(10, Math.round(11 * sy))}px "Plus Jakarta Sans", sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('TERMINAL 1 · SCHENGEN (G1–G6)', mapX(830), mapY(653));
  ctx.fillText('TERMINAL 2 · NON-SCHENGEN WIDE (G7–G10)', mapX(1645), mapY(653));

  // Remote Apron pavement
  ctx.fillStyle = '#151E32';
  ctx.strokeStyle = '#24324B';
  ctx.beginPath();
  ctx.roundRect(mapX(820), mapY(55), mapX(1380) - mapX(820), mapY(135) - mapY(55), 6);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#64748B';
  ctx.font = `500 ${Math.max(9, Math.round(10 * sy))}px "DM Sans", sans-serif`;
  ctx.fillText('REMOTE APRON (R1–R4)', mapX(1100), mapY(45));

  // Service road loop
  ctx.strokeStyle = 'rgba(217, 119, 6, 0.25)';
  ctx.lineWidth = Math.max(1.5, 2 * sx);
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(mapX(500), mapY(710));
  ctx.lineTo(mapX(1850), mapY(710));
  ctx.stroke();
  ctx.setLineDash([]);

  // Taxiways
  const nodeMap = new Map(DEMO_AIRPORT.nodes.map((n) => [n.id, n]));
  for (const edge of DEMO_AIRPORT.edges) {
    const a = nodeMap.get(edge.from);
    const b = nodeMap.get(edge.to);
    if (!a || !b) continue;
    if (a.kind.startsWith('AIR_') || b.kind.startsWith('AIR_')) continue;
    if (a.kind.startsWith('RWY_') && b.kind.startsWith('RWY_')) continue;

    ctx.strokeStyle = edge.isRunwayCrossing ? '#475569' : '#283548';
    ctx.lineWidth = Math.max(4, 14 * sy);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(mapX(a.x), mapY(a.y));
    ctx.lineTo(mapX(b.x), mapY(b.y));
    ctx.stroke();

    // Taxiway centerline
    ctx.strokeStyle = edge.isRunwayCrossing ? '#F59E0B' : 'rgba(250, 204, 21, 0.42)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(mapX(a.x), mapY(a.y));
    ctx.lineTo(mapX(b.x), mapY(b.y));
    ctx.stroke();
  }

  // Runways (27R top, 27L bottom)
  for (const rwy of DEMO_AIRPORT.runways) {
    const ry = mapY(rwy.yMeters);
    const rx1 = mapX(240);
    const rx2 = mapX(2170);
    const rh = Math.max(18, 38 * sy);
    const isClosed = closedRunwayId === rwy.id;

    // Runway asphalt
    ctx.fillStyle = isClosed ? '#2A181D' : '#1E293B';
    ctx.strokeStyle = isClosed ? '#DC2626' : '#475569';
    ctx.lineWidth = 1.5;
    ctx.fillRect(rx1, ry - rh / 2, rx2 - rx1, rh);
    ctx.strokeRect(rx1, ry - rh / 2, rx2 - rx1, rh);

    // Centerline dashes
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.65)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([12, 10]);
    ctx.beginPath();
    ctx.moveTo(rx1 + 26, ry);
    ctx.lineTo(rx2 - 26, ry);
    ctx.stroke();
    ctx.setLineDash([]);

    // Threshold piano keys
    ctx.fillStyle = '#E2E8F0';
    for (let k = -2; k <= 2; k++) {
      ctx.fillRect(rx2 - 20, ry + k * 4 - 1, 14, 2);
      ctx.fillRect(rx1 + 6, ry + k * 4 - 1, 14, 2);
    }

    // Runway labels
    ctx.fillStyle = isClosed ? '#FCA5A5' : '#E2E8F0';
    ctx.font = `700 ${Math.max(10, Math.round(12 * sy))}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'right';
    ctx.fillText(isClosed ? `${rwy.id} CLOSED` : rwy.id, rx2 - 28, ry + 4);
    ctx.textAlign = 'left';
    ctx.fillText(rwy.id === '27R' ? '09L' : '09R', rx1 + 28, ry + 4);

    if (isClosed) {
      ctx.strokeStyle = '#EF4444';
      ctx.lineWidth = 2.5;
      for (let cx = 500; cx <= 1900; cx += 450) {
        const px = mapX(cx);
        ctx.beginPath();
        ctx.moveTo(px - 10, ry - 10);
        ctx.lineTo(px + 10, ry + 10);
        ctx.moveTo(px + 10, ry - 10);
        ctx.lineTo(px - 10, ry + 10);
        ctx.stroke();
      }
    }
  }

  // Holding point markers
  for (const node of DEMO_AIRPORT.nodes) {
    if (node.kind === 'HOLD_POINT') {
      ctx.fillStyle = '#F59E0B';
      ctx.fillRect(mapX(node.x) - 10, mapY(node.y) - 2, 20, 4);
      ctx.fillStyle = '#FCD34D';
      ctx.font = `600 9px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.fillText(node.label, mapX(node.x), mapY(node.y) + 15);
    }
  }
}

export const AirfieldCanvas: React.FC<AirfieldCanvasProps> = ({
  sim,
  simTimeSec,
  selectedFlightId,
  onSelectFlight,
  showRouteOverlay,
  showTrails,
  showVehicles,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const staticCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 960, height: 520 });
  const [hoveredVehicle, setHoveredVehicle] = useState<LiveVehicleState | null>(null);

  const nodeMap = useMemo(() => new Map(DEMO_AIRPORT.nodes.map((n) => [n.id, n])), []);

  // Observe container resize for crisp DPR rendering
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const w = Math.max(280, Math.floor(rect.width));
      const h = Math.max(210, Math.floor(w * (1300 / 2400)));
      setSize({ width: w, height: Math.min(540, h) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Cache static airfield layer whenever size or closedRunwayId changes
  useEffect(() => {
    const offscreen = document.createElement('canvas');
    const dpr = window.devicePixelRatio || 1;
    offscreen.width = size.width * dpr;
    offscreen.height = size.height * dpr;
    const ctx = offscreen.getContext('2d');
    if (ctx) {
      ctx.scale(dpr, dpr);
      drawStaticAirfield(ctx, size.width, size.height, sim.closedRunwayId);
    }
    staticCanvasRef.current = offscreen;
  }, [size.width, size.height, sim.closedRunwayId]);

  const snapshot = useMemo(() => getLiveWorldSnapshot(sim, simTimeSec), [sim, simTimeSec]);

  // Draw dynamic frame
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

    ctx.save();
    ctx.scale(dpr, dpr);

    // 1. Blit cached static airfield
    if (staticCanvasRef.current) {
      ctx.drawImage(staticCanvasRef.current, 0, 0, size.width, size.height);
    }

    const sx = size.width / WORLD_W;
    const sy = size.height / WORLD_H;
    const mapX = (x: number) => x * sx;
    const mapY = (y: number) => y * sy;

    // 2. Stand status pads
    for (const stand of DEMO_AIRPORT.stands) {
      const node = nodeMap.get(stand.nodeId);
      if (!node) continue;
      const st = snapshot.standStatus.get(stand.id);
      const px = mapX(node.x);
      const py = mapY(node.y);

      let fill = 'rgba(30, 41, 59, 0.85)';
      let stroke = '#475569';
      if (st?.status === 'OCCUPIED') {
        fill = 'rgba(14, 165, 233, 0.25)';
        stroke = '#38BDF8';
      } else if (st?.status === 'BUFFER') {
        fill = 'rgba(217, 119, 6, 0.22)';
        stroke = '#D97706';
      } else if (st?.status === 'REMOTE') {
        fill = 'rgba(168, 85, 247, 0.25)';
        stroke = '#A855F7';
      }

      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(px - 14, py - 12, 28, 24, 3);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#CBD5E1';
      ctx.font = `600 9px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.fillText(stand.id, px, py + 3);
    }

    // 3. Selected flight reserved SIPP route overlay
    if (showRouteOverlay && selectedFlightId) {
      const selectedPf = sim.flights.find((f) => f.flightId === selectedFlightId);
      if (selectedPf) {
        const drawRoute = (nodeIds: string[], strokeStyle: string) => {
          if (nodeIds.length < 2) return;
          ctx.strokeStyle = strokeStyle;
          ctx.lineWidth = 2.5;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          nodeIds.forEach((nid, i) => {
            const n = nodeMap.get(nid);
            if (!n) return;
            if (i === 0) ctx.moveTo(mapX(n.x), mapY(n.y));
            else ctx.lineTo(mapX(n.x), mapY(n.y));
          });
          ctx.stroke();
          ctx.setLineDash([]);
        };
        drawRoute(selectedPf.inboundPathNodeIds, 'rgba(56, 189, 248, 0.65)');
        drawRoute(selectedPf.outboundPathNodeIds, 'rgba(34, 197, 94, 0.85)');
      }
    }

    // 4. Ground vehicles
    if (showVehicles) {
      for (const v of snapshot.vehicles) {
        const vx = mapX(v.x);
        const vy = mapY(v.y);
        ctx.fillStyle =
          v.type === 'TOW_TUG'
            ? '#A855F7'
            : v.type === 'FUEL_TRUCK'
            ? '#F59E0B'
            : v.type === 'PAX_BUS'
            ? '#38BDF8'
            : '#94A3B8';
        ctx.fillRect(vx - 3.5, vy - 3.5, 7, 7);
      }
    }

    // 5. Aircraft trails & rotated aircraft glyphs + collision-avoiding data tags
    const placedTagBoxes: { x: number; y: number; w: number; h: number }[] = [];

    for (const ac of snapshot.aircraft) {
      const color = stateColor(ac);
      const isSelected = ac.flightId === selectedFlightId;

      // Fading position trail
      if (showTrails && ac.trail.length > 1) {
        for (let i = 0; i < ac.trail.length - 1; i++) {
          const p0 = ac.trail[i];
          const p1 = ac.trail[i + 1];
          const alpha = ((i + 1) / ac.trail.length) * 0.55;
          ctx.strokeStyle =
            color === '#DC2626'
              ? `rgba(220,38,38,${alpha})`
              : color === '#D97706'
              ? `rgba(217,119,6,${alpha})`
              : color === '#38BDF8'
              ? `rgba(56,189,248,${alpha})`
              : `rgba(22,163,74,${alpha})`;
          ctx.lineWidth = isSelected ? 2.5 : 1.75;
          ctx.beginPath();
          ctx.moveTo(mapX(p0.x), mapY(p0.y));
          ctx.lineTo(mapX(p1.x), mapY(p1.y));
          ctx.stroke();
        }
      }

      const px = mapX(ac.x);
      const py = mapY(ac.y);

      // Selection ring
      if (isSelected) {
        ctx.strokeStyle = '#F8FAFC';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(px, py, 12, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Rotated aircraft silhouette
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate((ac.headingDeg * Math.PI) / 180);
      const scale = ac.icaoCode === 'F' ? 1.25 : ac.icaoCode === 'E' ? 1.1 : 0.92;
      ctx.scale(scale, scale);
      ctx.fillStyle = color;
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(8, 0); // nose
      ctx.lineTo(2, -2);
      ctx.lineTo(-1, -8); // left wing
      ctx.lineTo(-3, -8);
      ctx.lineTo(-2, -2);
      ctx.lineTo(-7, -1.5);
      ctx.lineTo(-9, -4); // tail
      ctx.lineTo(-10, -4);
      ctx.lineTo(-9, 0);
      ctx.lineTo(-10, 4);
      ctx.lineTo(-9, 4);
      ctx.lineTo(-7, 1.5);
      ctx.lineTo(-2, 2);
      ctx.lineTo(-3, 8); // right wing
      ctx.lineTo(-1, 8);
      ctx.lineTo(2, 2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Collision-avoiding data tag
      const tagW = 86;
      const tagH = 26;
      const offsets = [
        [12, -28],
        [12, 8],
        [-96, -28],
        [-96, 8],
        [12, -56],
        [-96, -56],
        [12, 36],
        [-96, 36],
      ];
      let tagX = px + 12;
      let tagY = py - 28;
      for (const [ox, oy] of offsets) {
        const cx = Math.max(4, Math.min(size.width - tagW - 4, px + ox));
        const cy = Math.max(4, Math.min(size.height - tagH - 4, py + oy));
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

      // Leader line
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(tagX + (tagX > px ? 0 : tagW), tagY + tagH / 2);
      ctx.stroke();

      // Tag box
      ctx.fillStyle = isSelected ? 'rgba(15, 23, 42, 0.96)' : 'rgba(15, 23, 42, 0.84)';
      ctx.strokeStyle = isSelected ? '#38BDF8' : 'rgba(71, 85, 105, 0.65)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(tagX, tagY, tagW, tagH, 3);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#F8FAFC';
      ctx.font = `600 9.5px "JetBrains Mono", monospace`;
      ctx.textAlign = 'left';
      ctx.fillText(`${ac.callsign} ${ac.aircraftType}`, tagX + 4, tagY + 10);

      ctx.fillStyle = '#94A3B8';
      ctx.font = `400 8.5px "JetBrains Mono", monospace`;
      ctx.fillText(`${ac.speedKt}kt ${ac.altitudeFt}ft`, tagX + 4, tagY + 21);
    }

    // Hover label for ground vehicle
    if (hoveredVehicle) {
      const vx = mapX(hoveredVehicle.x);
      const vy = mapY(hoveredVehicle.y);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
      ctx.strokeStyle = '#64748B';
      ctx.fillRect(vx + 8, vy - 18, 74, 16);
      ctx.strokeRect(vx + 8, vy - 18, 74, 16);
      ctx.fillStyle = '#E2E8F0';
      ctx.font = `500 9px "JetBrains Mono", monospace`;
      ctx.textAlign = 'left';
      ctx.fillText(hoveredVehicle.label, vx + 12, vy - 7);
    }

    ctx.restore();
  }, [size, snapshot, sim, selectedFlightId, showRouteOverlay, showTrails, showVehicles, hoveredVehicle, nodeMap]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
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
      const d = Math.hypot(ac.x * sx - cx, ac.y * sy - cy);
      if (d < minDist) {
        minDist = d;
        closest = ac;
      }
    }
    onSelectFlight(closest ? closest.flightId : null);
  };

  const handleCanvasMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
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
      if (Math.hypot(v.x * sx - cx, v.y * sy - cy) < 12) {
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
        onClick={handleCanvasClick}
        onMouseMove={handleCanvasMove}
        onMouseLeave={() => setHoveredVehicle(null)}
        style={{ width: size.width, height: size.height }}
        className="block rounded-md border border-slate-800 cursor-crosshair bg-slate-950"
      />
    </div>
  );
};
