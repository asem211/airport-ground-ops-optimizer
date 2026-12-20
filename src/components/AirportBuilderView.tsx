import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Compass,
  Download,
  Eraser,
  GitBranch,
  Hand,
  Layers,
  MousePointer,
  PlaneLanding,
  Play,
  PlusSquare,
  RotateCw,
  Square,
  Undo2,
  Upload,
  Waypoints,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  enrichAirportGeoOnBackend,
  validateAirportGraphOnBackend,
} from '../api/backendClient';
import type {
  AirfieldEdge,
  AirfieldNode,
  AirportDefinition,
  GraphValidationResult,
  IcaoCode,
  RunwaySpec,
  RunwayUsage,
  StandSpec,
} from '../core/types';
import { AiBuilderChat } from './AiBuilderChat';

type BuilderTool =
  | 'SELECT'
  | 'PAN'
  | 'RUNWAY'
  | 'TAXI_STRAIGHT'
  | 'TAXI_CURVE'
  | 'TAXI_INT'
  | 'HOLD_POINT'
  | 'CONTACT_GATE'
  | 'REMOTE_STAND'
  | 'TERMINAL'
  | 'SERVICE_ROAD'
  | 'ERASER';

interface AirportBuilderViewProps {
  initialAirport: AirportDefinition;
  airportPresets: AirportDefinition[];
  onSaveAndSimulate: (airport: AirportDefinition) => void;
}

const GRID_SNAP = 40;
const NODE_SNAP_DIST = 48;

function cloneAirport(a: AirportDefinition): AirportDefinition {
  return JSON.parse(JSON.stringify(a)) as AirportDefinition;
}

function createBlankStarterAirport(): AirportDefinition {
  return {
    id: `custom_hub_${Date.now().toString().slice(-4)}`,
    name: 'Custom Modular Airfield',
    iata: 'CST',
    icao: 'KCST',
    fieldElevationFt: 350,
    geoAnchor: {
      centerLat: 48.0,
      centerLon: 11.0,
      scaleMetersPerUnit: 2.4,
      rotationDeg: 0,
    },
    terminals: [
      { id: 'T1', label: 'MAIN TERMINAL', x: 880, y: 610, width: 640, height: 60, schengen: true },
    ],
    aprons: [],
    nodes: [
      { id: 'AIR_APP_27', label: 'Final 27', kind: 'AIR_APPROACH', x: 2260, y: 400, elevationFt: 1850 },
      { id: 'RWY_27_THR', label: '27 THR', kind: 'RWY_ENTRY', x: 2040, y: 400, elevationFt: 350 },
      { id: 'RWY_27_E1', label: '27 E1', kind: 'RWY_EXIT', x: 1400, y: 400, elevationFt: 350 },
      { id: 'RWY_27_E2', label: '27 E2', kind: 'RWY_EXIT', x: 760, y: 400, elevationFt: 350 },
      { id: 'RWY_27_END', label: '27 END', kind: 'RWY_ENTRY', x: 400, y: 400, elevationFt: 350 },
      { id: 'AIR_DEP_27', label: 'Climb 27', kind: 'AIR_CLIMBOUT', x: 160, y: 400, elevationFt: 1950 },
      { id: 'HP_27', label: 'HP 27', kind: 'HOLD_POINT', x: 2000, y: 480, elevationFt: 350 },
      { id: 'TWY_E', label: 'Twy E', kind: 'TAXI_INT', x: 2000, y: 560, elevationFt: 350 },
      { id: 'TWY_C', label: 'Twy C', kind: 'TAXI_INT', x: 1400, y: 560, elevationFt: 350 },
      { id: 'TWY_W', label: 'Twy W', kind: 'TAXI_INT', x: 760, y: 560, elevationFt: 350 },
      { id: 'STAND_G1', label: 'G1', kind: 'GATE', x: 1000, y: 600, elevationFt: 350 },
      { id: 'STAND_G2', label: 'G2', kind: 'GATE', x: 1320, y: 600, elevationFt: 350 },
      { id: 'SVC_DEPOT', label: 'GSE Depot', kind: 'SERVICE_NODE', x: 1160, y: 720, elevationFt: 350 },
    ],
    edges: [
      { id: 'E_A', from: 'AIR_APP_27', to: 'RWY_27_THR', lengthM: 1200, bidirectional: false, maxCode: 'F', speedLimitMps: 70 },
      { id: 'E_R1', from: 'RWY_27_THR', to: 'RWY_27_E1', lengthM: 1400, bidirectional: true, maxCode: 'F', speedLimitMps: 45 },
      { id: 'E_R2', from: 'RWY_27_E1', to: 'RWY_27_E2', lengthM: 1400, bidirectional: true, maxCode: 'F', speedLimitMps: 45 },
      { id: 'E_R3', from: 'RWY_27_E2', to: 'RWY_27_END', lengthM: 800, bidirectional: true, maxCode: 'F', speedLimitMps: 45 },
      { id: 'E_D', from: 'RWY_27_END', to: 'AIR_DEP_27', lengthM: 1200, bidirectional: false, maxCode: 'F', speedLimitMps: 75 },
      { id: 'E_HP', from: 'HP_27', to: 'RWY_27_THR', lengthM: 160, bidirectional: false, maxCode: 'F', speedLimitMps: 9 },
      { id: 'E_HPC', from: 'TWY_E', to: 'HP_27', lengthM: 180, bidirectional: true, maxCode: 'F', speedLimitMps: 11 },
      { id: 'E_EX1', from: 'RWY_27_E1', to: 'TWY_C', lengthM: 320, bidirectional: true, maxCode: 'F', speedLimitMps: 12 },
      { id: 'E_EX2', from: 'RWY_27_E2', to: 'TWY_W', lengthM: 320, bidirectional: true, maxCode: 'F', speedLimitMps: 12 },
      { id: 'E_TW1', from: 'TWY_E', to: 'TWY_C', lengthM: 1320, bidirectional: true, maxCode: 'F', speedLimitMps: 12 },
      { id: 'E_TW2', from: 'TWY_C', to: 'TWY_W', lengthM: 1400, bidirectional: true, maxCode: 'F', speedLimitMps: 12 },
      { id: 'E_G1', from: 'TWY_W', to: 'STAND_G1', lengthM: 380, bidirectional: true, maxCode: 'E', speedLimitMps: 6 },
      { id: 'E_G2', from: 'TWY_C', to: 'STAND_G2', lengthM: 220, bidirectional: true, maxCode: 'F', speedLimitMps: 6 },
    ],
    stands: [
      { id: 'G1', nodeId: 'STAND_G1', label: 'Gate G1', kind: 'CONTACT', terminal: 'T1', schengen: true, maxCode: 'E', neighborIds: [], preferredAirlines: ['DLH'], busTimeSec: 0, towTimeSec: 0 },
      { id: 'G2', nodeId: 'STAND_G2', label: 'Gate G2', kind: 'CONTACT', terminal: 'T1', schengen: false, maxCode: 'F', neighborIds: [], preferredAirlines: ['UAL'], busTimeSec: 0, towTimeSec: 0 },
    ],
    runways: [
      {
        id: '27',
        name: 'RWY 09 / 27',
        lengthM: 3600,
        thresholdNodeId: 'RWY_27_THR',
        endNodeId: 'RWY_27_END',
        holdingPointNodeId: 'HP_27',
        exitNodeIds: ['RWY_27_E1', 'RWY_27_E2'],
        crossingNodeIds: [],
        approachNodeId: 'AIR_APP_27',
        climboutNodeId: 'AIR_DEP_27',
        headingDeg: 270,
        yMeters: 400,
        usage: 'BOTH',
      },
    ],
  };
}

const TOOL_ITEMS: { id: BuilderTool; label: string; icon: React.ReactNode; hint: string }[] = [
  { id: 'SELECT', label: 'Select / Move', icon: <MousePointer className="w-3.5 h-3.5" />, hint: 'Inspect, drag nodes, or drag empty canvas to pan' },
  { id: 'PAN', label: 'Pan / Move Map', icon: <Hand className="w-3.5 h-3.5" />, hint: 'Drag anywhere to move airfield canvas' },
  { id: 'RUNWAY', label: 'Runway Segment', icon: <PlaneLanding className="w-3.5 h-3.5" />, hint: 'Place runway + hold + exits' },
  { id: 'TAXI_STRAIGHT', label: 'Taxiway Straight', icon: <Waypoints className="w-3.5 h-3.5" />, hint: 'Click start then end (or runway)' },
  { id: 'TAXI_CURVE', label: 'Taxiway Curve', icon: <GitBranch className="w-3.5 h-3.5" />, hint: 'True Bezier arc (R flips bend)' },
  { id: 'TAXI_INT', label: 'Taxi Intersection', icon: <PlusSquare className="w-3.5 h-3.5" />, hint: 'Drop junction or split runway' },
  { id: 'HOLD_POINT', label: 'Holding Point', icon: <Compass className="w-3.5 h-3.5" />, hint: 'Click runway to attach hold point' },
  { id: 'CONTACT_GATE', label: 'Contact Gate', icon: <Layers className="w-3.5 h-3.5" />, hint: 'ICAO A–F + Schengen' },
  { id: 'REMOTE_STAND', label: 'Remote Stand', icon: <Layers className="w-3.5 h-3.5" />, hint: 'Apron remote pad' },
  { id: 'TERMINAL', label: 'Terminal Block', icon: <Square className="w-3.5 h-3.5" />, hint: 'Concourse building' },
  { id: 'SERVICE_ROAD', label: 'Service Road', icon: <Waypoints className="w-3.5 h-3.5" />, hint: 'Connect GSE service lane' },
  { id: 'ERASER', label: 'Eraser', icon: <Eraser className="w-3.5 h-3.5" />, hint: 'Delete node, edge or pad' },
];

function computeCurveControlPoint(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  sign = 1,
  ratio = 0.28,
): { cx: number; cy: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.max(1, Math.hypot(dx, dy));
  const nx = -dy / len;
  const ny = dx / len;
  const bend = Math.max(36, Math.min(180, len * ratio)) * sign;
  return {
    cx: Math.round((ax + bx) / 2 + nx * bend),
    cy: Math.round((ay + by) / 2 + ny * bend),
  };
}

function edgePathD(a: AirfieldNode, b: AirfieldNode, ed: AirfieldEdge): string {
  if (ed.curve) {
    return `M ${a.x} ${a.y} Q ${ed.curve.cx} ${ed.curve.cy} ${b.x} ${b.y}`;
  }
  return `M ${a.x} ${a.y} L ${b.x} ${b.y}`;
}

function projectPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { x: number; y: number; t: number; dist: number } {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  if (len2 < 1) return { x: ax, y: ay, t: 0, dist: Math.hypot(px - ax, py - ay) };
  const t = Math.max(0.08, Math.min(0.92, ((px - ax) * vx + (py - ay) * vy) / len2));
  const x = ax + vx * t;
  const y = ay + vy * t;
  return { x, y, t, dist: Math.hypot(px - x, py - y) };
}

export const AirportBuilderView: React.FC<AirportBuilderViewProps> = ({
  initialAirport,
  airportPresets,
  onSaveAndSimulate,
}) => {
  const [airport, setAirport] = useState<AirportDefinition>(() => cloneAirport(initialAirport));
  const [undoStack, setUndoStack] = useState<AirportDefinition[]>([]);
  const [activeTool, setActiveTool] = useState<BuilderTool>('SELECT');
  const [rightTab, setRightTab] = useState<'properties' | 'ai'>('properties');
  const [savingGeo, setSavingGeo] = useState(false);

  // Placement settings
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [placementAngleDeg, setPlacementAngleDeg] = useState(0);
  const [pendingGateCode, setPendingGateCode] = useState<IcaoCode>('E');
  const [pendingSchengen, setPendingSchengen] = useState(true);
  const [pendingFromNodeId, setPendingFromNodeId] = useState<string | null>(null);
  const [curveSign, setCurveSign] = useState<1 | -1>(1);
  const [cursorWorld, setCursorWorld] = useState<{ x: number; y: number } | null>(null);
  const [hoverRwySnap, setHoverRwySnap] = useState<{
    runwayId: string;
    edgeId: string;
    x: number;
    y: number;
    nx: number;
    ny: number;
  } | null>(null);

  // Viewport zoom / pan (atomic state so wheel zoom never double-pans)
  const [view, setView] = useState({ zoom: 1, panX: 0, panY: 0 });
  const zoom = view.zoom;
  const pan = { x: view.panX, y: view.panY };
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [draggingCurveEdgeId, setDraggingCurveEdgeId] = useState<string | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [spaceDown, setSpaceDown] = useState(false);
  const panStartRef = useRef<{ mx: number; my: number; px: number; py: number } | null>(null);
  const panMovedRef = useRef(false);

  // Selected entities
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedStandId, setSelectedStandId] = useState<string | null>(null);
  const [selectedRunwayId, setSelectedRunwayId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const svgRef = useRef<SVGSVGElement>(null);
  const importRef = useRef<HTMLInputElement>(null);

  const [graphStatus, setGraphStatus] = useState<GraphValidationResult>({
    valid: true,
    errors: [],
    orphanNodeIds: [],
  });
  useEffect(() => {
    let cancelled = false;
    void validateAirportGraphOnBackend(airport).then((res) => {
      if (!cancelled) setGraphStatus(res);
    });
    return () => {
      cancelled = true;
    };
  }, [airport]);

  const nodeMap = useMemo(() => new Map(airport.nodes.map((n) => [n.id, n])), [airport.nodes]);
  const orphanSet = useMemo(() => new Set(graphStatus.orphanNodeIds), [graphStatus.orphanNodeIds]);

  const commitAirport = (next: AirportDefinition, note?: string) => {
    setUndoStack((u) => [cloneAirport(airport), ...u.slice(0, 19)]);
    setAirport(next);
    if (note) setStatusNote(note);
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const [prev, ...rest] = undoStack;
    setAirport(prev);
    setUndoStack(rest);
    setStatusNote('Reverted last builder change.');
  };

  // Keyboard 'R' rotation / curve flip & Space pan shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') {
        e.preventDefault();
        setSpaceDown(true);
        return;
      }
      if (e.key === 'Escape') {
        setPendingFromNodeId(null);
        return;
      }
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        if (activeTool === 'TAXI_CURVE') {
          setCurveSign((s) => (s === 1 ? -1 : 1));
          setStatusNote(`Curve bend flipped ${curveSign === 1 ? 'counter-clockwise' : 'clockwise'}.`);
        }
        setPlacementAngleDeg((prev) => (prev + 45) % 360);
        if (selectedRunwayId && activeTool !== 'TAXI_CURVE') {
          setAirport((cur) => {
            const next = cloneAirport(cur);
            const rwy = next.runways.find((r) => r.id === selectedRunwayId);
            if (rwy) {
              rwy.headingDeg = (rwy.headingDeg + 15) % 360;
              const nThr = next.nodes.find((n) => n.id === rwy.thresholdNodeId);
              const nEnd = rwy.endNodeId ? next.nodes.find((n) => n.id === rwy.endNodeId) : undefined;
              if (nThr && nEnd) {
                const cx = (nThr.x + nEnd.x) / 2;
                const cy = (nThr.y + nEnd.y) / 2;
                const half = Math.hypot(nEnd.x - nThr.x, nEnd.y - nThr.y) / 2;
                const rad = (rwy.headingDeg * Math.PI) / 180;
                const ux = Math.sin(rad);
                const uy = -Math.cos(rad);
                nThr.x = Math.round(cx - ux * half);
                nThr.y = Math.round(cy - uy * half);
                nEnd.x = Math.round(cx + ux * half);
                nEnd.y = Math.round(cy + uy * half);
              }
            }
            return next;
          });
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [selectedRunwayId, activeTool, curveSign]);

  // Smooth cursor-anchored mouse wheel zoom on builder SVG
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const normX = ((e.clientX - rect.left) / rect.width) * 2400;
      const normY = ((e.clientY - rect.top) / rect.height) * 1300;
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      setView((prev) => {
        const nextZoom = Math.max(0.55, Math.min(4.0, Number((prev.zoom * factor).toFixed(3))));
        const ratio = nextZoom / prev.zoom;
        return {
          zoom: nextZoom,
          panX: normX - (normX - prev.panX) * ratio,
          panY: normY - (normY - prev.panY) * ratio,
        };
      });
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, []);

  const toWorldCoords = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 1200, y: 650 };
    const rect = svg.getBoundingClientRect();
    const normX = ((clientX - rect.left) / rect.width) * 2400;
    const normY = ((clientY - rect.top) / rect.height) * 1300;
    const wx = (normX - pan.x) / zoom;
    const wy = (normY - pan.y) / zoom;
    const snap = (v: number) => (snapEnabled ? Math.round(v / GRID_SNAP) * GRID_SNAP : Math.round(v));
    return {
      x: Math.max(40, Math.min(2360, snap(wx))),
      y: Math.max(40, Math.min(1260, snap(wy))),
    };
  };

  const findNearestNode = (x: number, y: number, excludeIds?: Set<string>) => {
    let best: AirfieldNode | null = null;
    let bestDist = NODE_SNAP_DIST;
    for (const n of airport.nodes) {
      if (excludeIds?.has(n.id)) continue;
      if (n.kind.startsWith('AIR_')) continue;
      const d = Math.hypot(n.x - x, n.y - y);
      if (d < bestDist) {
        bestDist = d;
        best = n;
      }
    }
    return best;
  };

  const connectToNearestTaxiway = (next: AirportDefinition, node: AirfieldNode, maxCode: IcaoCode = 'F') => {
    let best: AirfieldNode | null = null;
    let bestD = Infinity;
    for (const cand of next.nodes) {
      if (cand.id === node.id) continue;
      if (cand.kind === 'TAXI_INT' || cand.kind === 'HOLD_POINT' || cand.kind === 'RWY_EXIT') {
        const d = Math.hypot(cand.x - node.x, cand.y - node.y);
        if (d < bestD) {
          bestD = d;
          best = cand;
        }
      }
    }
    if (best) {
      next.edges.push({
        id: `E_${node.id}_${best.id}_${Date.now().toString().slice(-3)}`,
        from: best.id,
        to: node.id,
        lengthM: Math.max(55, Math.round(bestD * 2.2)),
        bidirectional: true,
        maxCode,
        speedLimitMps: node.kind === 'GATE' || node.kind === 'REMOTE_STAND' ? 6 : 11,
      });
    }
  };

  const findNearestRunwayAttachment = (wx: number, wy: number) => {
    let best: {
      runwayId: string;
      edgeId: string;
      x: number;
      y: number;
      nx: number;
      ny: number;
      dist: number;
    } | null = null;
    for (const rwy of airport.runways) {
      const rwyNodes = new Set<string>([
        rwy.thresholdNodeId,
        ...(rwy.endNodeId ? [rwy.endNodeId] : []),
        ...rwy.exitNodeIds,
        ...(rwy.crossingNodeIds ?? []),
      ]);
      for (const ed of airport.edges) {
        if (ed.isServiceRoad) continue;
        if (!rwyNodes.has(ed.from) || !rwyNodes.has(ed.to)) continue;
        const a = nodeMap.get(ed.from);
        const b = nodeMap.get(ed.to);
        if (!a || !b || a.kind.startsWith('AIR_') || b.kind.startsWith('AIR_')) continue;
        const proj = projectPointToSegment(wx, wy, a.x, a.y, b.x, b.y);
        if (proj.dist < 38 && (!best || proj.dist < best.dist)) {
          const len = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
          best = {
            runwayId: rwy.id,
            edgeId: ed.id,
            x: Math.round(proj.x),
            y: Math.round(proj.y),
            nx: -(b.y - a.y) / len,
            ny: (b.x - a.x) / len,
            dist: proj.dist,
          };
        }
      }
    }
    return best;
  };

  const splitRunwayAndAttach = (
    next: AirportDefinition,
    snap: { runwayId: string; edgeId: string; x: number; y: number; nx: number; ny: number },
    kind: 'RWY_EXIT' | 'HOLD_POINT',
  ): AirfieldNode | null => {
    const edIdx = next.edges.findIndex((e) => e.id === snap.edgeId);
    const rwy = next.runways.find((r) => r.id === snap.runwayId);
    if (edIdx < 0 || !rwy) return null;
    const orig = next.edges[edIdx];
    const stamp = Date.now().toString().slice(-3);
    const exId = `RWY_${rwy.id}_EX_${next.nodes.length + 1}_${stamp}`;
    const exNode: AirfieldNode = {
      id: exId,
      label: `${rwy.id} EX`,
      kind: 'RWY_EXIT',
      x: snap.x,
      y: snap.y,
      elevationFt: next.fieldElevationFt,
    };
    next.nodes.push(exNode);
    const a = next.nodes.find((n) => n.id === orig.from);
    const b = next.nodes.find((n) => n.id === orig.to);
    const len1 = a ? Math.max(45, Math.round(Math.hypot(a.x - exNode.x, a.y - exNode.y) * 2.2)) : Math.round(orig.lengthM / 2);
    const len2 = b ? Math.max(45, Math.round(Math.hypot(b.x - exNode.x, b.y - exNode.y) * 2.2)) : Math.round(orig.lengthM / 2);
    next.edges.splice(
      edIdx,
      1,
      { ...orig, id: `${orig.id}_A_${stamp}`, to: exId, lengthM: len1 },
      { ...orig, id: `${orig.id}_B_${stamp}`, from: exId, lengthM: len2 },
    );
    if (!rwy.exitNodeIds.includes(exId)) {
      rwy.exitNodeIds = [...rwy.exitNodeIds, exId];
    }
    if (kind === 'HOLD_POINT') {
      const hpId = `HP_${rwy.id}_${next.nodes.filter((n) => n.kind === 'HOLD_POINT').length + 1}_${stamp}`;
      const hpNode: AirfieldNode = {
        id: hpId,
        label: `HP ${rwy.id}`,
        kind: 'HOLD_POINT',
        x: Math.round(snap.x + snap.nx * 56),
        y: Math.round(snap.y + snap.ny * 56),
        elevationFt: next.fieldElevationFt,
      };
      next.nodes.push(hpNode);
      next.edges.push({
        id: `E_${hpId}_${exId}`,
        from: hpId,
        to: exId,
        lengthM: 125,
        bidirectional: true,
        maxCode: 'F',
        speedLimitMps: 9,
      });
      connectToNearestTaxiway(next, hpNode, 'F');
      return hpNode;
    }
    return exNode;
  };

  const handleCanvasClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (draggingNodeId || draggingCurveEdgeId || panMovedRef.current || activeTool === 'PAN' || spaceDown) {
      panMovedRef.current = false;
      return;
    }
    const { x, y } = toWorldCoords(e.clientX, e.clientY);
    const snapNode = findNearestNode(x, y);
    const rawSvg = svgRef.current;
    let rawWx = x;
    let rawWy = y;
    if (rawSvg) {
      const rect = rawSvg.getBoundingClientRect();
      rawWx = (((e.clientX - rect.left) / rect.width) * 2400 - pan.x) / zoom;
      rawWy = (((e.clientY - rect.top) / rect.height) * 1300 - pan.y) / zoom;
    }
    const rwySnap = findNearestRunwayAttachment(rawWx, rawWy);

    if (activeTool === 'SELECT') {
      if (snapNode) {
        setSelectedNodeId(snapNode.id);
        const stand = airport.stands.find((s) => s.nodeId === snapNode.id);
        setSelectedStandId(stand?.id ?? null);
        setSelectedRunwayId(
          airport.runways.find(
            (r) => r.thresholdNodeId === snapNode.id || r.endNodeId === snapNode.id || r.holdingPointNodeId === snapNode.id,
          )?.id ?? null,
        );
      } else {
        setSelectedNodeId(null);
        setSelectedStandId(null);
        setSelectedEdgeId(null);
      }
      return;
    }

    if (activeTool === 'ERASER') {
      if (snapNode) {
        const next = cloneAirport(airport);
        next.nodes = next.nodes.filter((n) => n.id !== snapNode.id);
        next.edges = next.edges.filter((ed) => ed.from !== snapNode.id && ed.to !== snapNode.id);
        next.stands = next.stands.filter((s) => s.nodeId !== snapNode.id);
        next.runways = next.runways.filter((r) => r.thresholdNodeId !== snapNode.id && r.endNodeId !== snapNode.id);
        commitAirport(next, `Removed node ${snapNode.label} and connected links.`);
      }
      return;
    }

    if (activeTool === 'TAXI_STRAIGHT' || activeTool === 'SERVICE_ROAD' || activeTool === 'TAXI_CURVE') {
      const next = cloneAirport(airport);
      let targetNode = snapNode;
      if (!targetNode && rwySnap && activeTool !== 'SERVICE_ROAD') {
        targetNode = splitRunwayAndAttach(next, rwySnap, 'RWY_EXIT');
      }
      if (!targetNode) {
        const nid = `${activeTool === 'SERVICE_ROAD' ? 'SVC' : 'TWY'}_N_${next.nodes.length + 1}_${Date.now().toString().slice(-3)}`;
        targetNode = {
          id: nid,
          label: activeTool === 'SERVICE_ROAD' ? `SR${next.nodes.filter((n) => n.kind === 'SERVICE_NODE').length + 1}` : `T${next.nodes.filter((n) => n.kind === 'TAXI_INT').length + 1}`,
          kind: activeTool === 'SERVICE_ROAD' ? 'SERVICE_NODE' : 'TAXI_INT',
          x,
          y,
          elevationFt: next.fieldElevationFt,
        };
        next.nodes.push(targetNode);
      }

      if (!pendingFromNodeId) {
        setAirport(next);
        setPendingFromNodeId(targetNode.id);
        setStatusNote(
          activeTool === 'TAXI_CURVE'
            ? `Curve start: ${targetNode.label}. Click destination node (press R to flip bend, Esc to cancel).`
            : `Selected start ${targetNode.label}; click destination point (or runway).`,
        );
      } else if (pendingFromNodeId !== targetNode.id) {
        const fromNode = next.nodes.find((n) => n.id === pendingFromNodeId);
        const lenM = fromNode ? Math.max(50, Math.round(Math.hypot(fromNode.x - targetNode.x, fromNode.y - targetNode.y) * 2.2)) : 180;
        const curve =
          activeTool === 'TAXI_CURVE' && fromNode
            ? computeCurveControlPoint(fromNode.x, fromNode.y, targetNode.x, targetNode.y, curveSign)
            : undefined;
        const newEdgeId = `E_${pendingFromNodeId}_${targetNode.id}_${Date.now().toString().slice(-3)}`;
        next.edges.push({
          id: newEdgeId,
          from: pendingFromNodeId,
          to: targetNode.id,
          lengthM: curve ? Math.round(lenM * 1.12) : lenM,
          bidirectional: true,
          maxCode: 'F',
          speedLimitMps: activeTool === 'SERVICE_ROAD' ? 9 : 12,
          isServiceRoad: activeTool === 'SERVICE_ROAD',
          ...(curve ? { curve } : {}),
        });
        setPendingFromNodeId(null);
        setSelectedEdgeId(newEdgeId);
        commitAirport(
          next,
          curve
            ? `Created curved taxiway ${fromNode?.label ?? pendingFromNodeId} ↷ ${targetNode.label}. Drag the amber handle to adjust bend.`
            : `Connected ${fromNode?.label ?? pendingFromNodeId} ↔ ${targetNode.label}.`,
        );
      }
      return;
    }

    if (activeTool === 'TAXI_INT' || activeTool === 'HOLD_POINT') {
      const next = cloneAirport(airport);
      const isHold = activeTool === 'HOLD_POINT';
      if (rwySnap) {
        const attached = splitRunwayAndAttach(next, rwySnap, isHold ? 'HOLD_POINT' : 'RWY_EXIT');
        if (attached) {
          commitAirport(
            next,
            isHold
              ? `Attached Holding Point ${attached.label} directly to Runway ${rwySnap.runwayId}.`
              : `Split Runway ${rwySnap.runwayId} and added exit node ${attached.label}.`,
          );
          setSelectedNodeId(attached.id);
          return;
        }
      }
      const idx = next.nodes.filter((n) => n.kind === (isHold ? 'HOLD_POINT' : 'TAXI_INT')).length + 1;
      const newNode: AirfieldNode = {
        id: `${isHold ? 'HP' : 'TWY'}_CUSTOM_${idx}_${Date.now().toString().slice(-3)}`,
        label: isHold ? `HP${idx}` : `J${idx}`,
        kind: isHold ? 'HOLD_POINT' : 'TAXI_INT',
        x,
        y,
        elevationFt: next.fieldElevationFt,
      };
      next.nodes.push(newNode);
      connectToNearestTaxiway(next, newNode, 'F');
      commitAirport(next, `Added ${newNode.label} and snapped to taxi network.`);
      setSelectedNodeId(newNode.id);
      return;
    }

    if (activeTool === 'CONTACT_GATE' || activeTool === 'REMOTE_STAND') {
      const next = cloneAirport(airport);
      const isRemote = activeTool === 'REMOTE_STAND';
      const prefix = isRemote ? 'R' : 'G';
      const standNum = next.stands.filter((s) => s.kind === (isRemote ? 'REMOTE' : 'CONTACT')).length + 1;
      const standId = `${prefix}${standNum}_${Date.now().toString().slice(-2)}`;
      const nodeId = `STAND_${standId}`;
      const node: AirfieldNode = {
        id: nodeId,
        label: standId,
        kind: isRemote ? 'REMOTE_STAND' : 'GATE',
        x,
        y,
        elevationFt: next.fieldElevationFt,
      };
      next.nodes.push(node);
      connectToNearestTaxiway(next, node, pendingGateCode);
      next.stands.push({
        id: standId,
        nodeId,
        label: `${isRemote ? 'Remote' : 'Gate'} ${standId}`,
        kind: isRemote ? 'REMOTE' : 'CONTACT',
        terminal: isRemote ? 'REMOTE' : next.terminals?.[0]?.id ?? 'T1',
        schengen: isRemote ? false : pendingSchengen,
        maxCode: pendingGateCode,
        neighborIds: [],
        preferredAirlines: [],
        busTimeSec: isRemote ? 420 : 0,
        towTimeSec: isRemote ? 360 : 0,
      });
      commitAirport(next, `Added ${standId} (Code ${pendingGateCode}, ${pendingSchengen ? 'Schengen' : 'Non-Schengen'}).`);
      setSelectedStandId(standId);
      setSelectedNodeId(nodeId);
      return;
    }

    if (activeTool === 'TERMINAL') {
      const next = cloneAirport(airport);
      const tIdx = (next.terminals?.length ?? 0) + 1;
      const tId = `T${tIdx}`;
      next.terminals = [
        ...(next.terminals ?? []),
        {
          id: tId,
          label: `TERMINAL ${tIdx}`,
          x: Math.max(40, x - 140),
          y: Math.max(40, y - 28),
          width: 280,
          height: 56,
          schengen: pendingSchengen,
        },
      ];
      commitAirport(next, `Placed Terminal Block ${tId}.`);
      return;
    }

    if (activeTool === 'RUNWAY') {
      const next = cloneAirport(airport);
      const rwyDeg = (270 + placementAngleDeg) % 360;
      const rwyNum = Math.max(1, Math.min(36, Math.round(rwyDeg / 10) || 36));
      const rwyId = `${String(rwyNum).padStart(2, '0')}${next.runways.some((r) => r.id.startsWith(String(rwyNum).padStart(2, '0'))) ? 'R' : 'L'}`;
      const rad = (rwyDeg * Math.PI) / 180;
      const ux = Math.sin(rad);
      const uy = -Math.cos(rad);
      const nx = -uy;
      const ny = ux;
      const half = 420;

      const thrId = `RWY_${rwyId}_THR`;
      const ex1Id = `RWY_${rwyId}_E1`;
      const endId = `RWY_${rwyId}_END`;
      const hpId = `HP_${rwyId}`;
      const appId = `AIR_APP_${rwyId}`;
      const depId = `AIR_DEP_${rwyId}`;

      const thrNode: AirfieldNode = { id: thrId, label: `${rwyId} THR`, kind: 'RWY_ENTRY', x: Math.round(x - ux * half), y: Math.round(y - uy * half), elevationFt: next.fieldElevationFt };
      const ex1Node: AirfieldNode = { id: ex1Id, label: `${rwyId} E1`, kind: 'RWY_EXIT', x: Math.round(x), y: Math.round(y), elevationFt: next.fieldElevationFt };
      const endNode: AirfieldNode = { id: endId, label: `${rwyId} END`, kind: 'RWY_ENTRY', x: Math.round(x + ux * half), y: Math.round(y + uy * half), elevationFt: next.fieldElevationFt };
      const hpNode: AirfieldNode = { id: hpId, label: `HP ${rwyId}`, kind: 'HOLD_POINT', x: Math.round(thrNode.x + nx * 60), y: Math.round(thrNode.y + ny * 60), elevationFt: next.fieldElevationFt };
      const appNode: AirfieldNode = { id: appId, label: `Final ${rwyId}`, kind: 'AIR_APPROACH', x: Math.round(thrNode.x - ux * 150), y: Math.round(thrNode.y - uy * 150), elevationFt: next.fieldElevationFt + 1400 };
      const depNode: AirfieldNode = { id: depId, label: `Climb ${rwyId}`, kind: 'AIR_CLIMBOUT', x: Math.round(endNode.x + ux * 150), y: Math.round(endNode.y + uy * 150), elevationFt: next.fieldElevationFt + 1600 };

      next.nodes.push(thrNode, ex1Node, endNode, hpNode, appNode, depNode);
      next.edges.push(
        { id: `E_APP_${rwyId}`, from: appId, to: thrId, lengthM: 1200, bidirectional: false, maxCode: 'F', speedLimitMps: 70 },
        { id: `E_R1_${rwyId}`, from: thrId, to: ex1Id, lengthM: 1100, bidirectional: true, maxCode: 'F', speedLimitMps: 45 },
        { id: `E_R2_${rwyId}`, from: ex1Id, to: endId, lengthM: 1100, bidirectional: true, maxCode: 'F', speedLimitMps: 45 },
        { id: `E_DEP_${rwyId}`, from: endId, to: depId, lengthM: 1200, bidirectional: false, maxCode: 'F', speedLimitMps: 75 },
        { id: `E_HP_${rwyId}`, from: hpId, to: thrId, lengthM: 140, bidirectional: false, maxCode: 'F', speedLimitMps: 9 },
      );
      connectToNearestTaxiway(next, hpNode, 'F');
      connectToNearestTaxiway(next, ex1Node, 'F');

      next.runways.push({
        id: rwyId,
        name: `RWY ${rwyId}`,
        lengthM: 3200,
        thresholdNodeId: thrId,
        endNodeId: endId,
        holdingPointNodeId: hpId,
        exitNodeIds: [ex1Id],
        crossingNodeIds: [],
        approachNodeId: appId,
        climboutNodeId: depId,
        headingDeg: rwyDeg,
        yMeters: y,
        usage: 'BOTH',
      });

      commitAirport(next, `Placed Runway ${rwyId} (${rwyDeg}°) and snapped links.`);
      setSelectedRunwayId(rwyId);
    }
  };

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const rawWx = (((e.clientX - rect.left) / rect.width) * 2400 - pan.x) / zoom;
    const rawWy = (((e.clientY - rect.top) / rect.height) * 1300 - pan.y) / zoom;
    setCursorWorld({ x: rawWx, y: rawWy });

    if (draggingCurveEdgeId) {
      setAirport((cur) => ({
        ...cur,
        edges: cur.edges.map((ed) =>
          ed.id === draggingCurveEdgeId
            ? { ...ed, curve: { cx: Math.round(rawWx), cy: Math.round(rawWy) } }
            : ed,
        ),
      }));
      return;
    }

    if (draggingNodeId) {
      const { x, y } = toWorldCoords(e.clientX, e.clientY);
      setAirport((cur) => ({
        ...cur,
        nodes: cur.nodes.map((n) => (n.id === draggingNodeId ? { ...n, x, y } : n)),
      }));
      return;
    }

    if (isPanning && panStartRef.current) {
      const dxPx = e.clientX - panStartRef.current.mx;
      const dyPx = e.clientY - panStartRef.current.my;
      if (Math.hypot(dxPx, dyPx) > 4) {
        panMovedRef.current = true;
      }
      const dx = (dxPx / rect.width) * 2400;
      const dy = (dyPx / rect.height) * 1300;
      setView((prev) => ({
        ...prev,
        panX: panStartRef.current!.px + dx,
        panY: panStartRef.current!.py + dy,
      }));
      return;
    }

    if (
      activeTool === 'HOLD_POINT' ||
      activeTool === 'TAXI_STRAIGHT' ||
      activeTool === 'TAXI_CURVE' ||
      activeTool === 'TAXI_INT'
    ) {
      setHoverRwySnap(findNearestRunwayAttachment(rawWx, rawWy));
    } else if (hoverRwySnap) {
      setHoverRwySnap(null);
    }
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(airport, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${airport.iata.toLowerCase()}_airport_graph.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as AirportDefinition;
        if (Array.isArray(parsed.nodes) && Array.isArray(parsed.stands) && Array.isArray(parsed.runways)) {
          commitAirport(parsed, `Imported ${parsed.name} (${parsed.stands.length} stands).`);
        } else {
          setStatusNote('Invalid airport JSON schema.');
        }
      } catch {
        setStatusNote('Failed to parse JSON file.');
      }
    };
    reader.readAsText(file);
  };

  const handleAutoConnectOrphans = () => {
    const next = cloneAirport(airport);
    let fixed = 0;
    for (const node of next.nodes) {
      if (node.kind.startsWith('AIR_')) continue;
      if (orphanSet.has(node.id) || node.kind === 'GATE' || node.kind === 'REMOTE_STAND') {
        const hasEdge = next.edges.some((e) => e.from === node.id || e.to === node.id);
        if (!hasEdge || orphanSet.has(node.id)) {
          connectToNearestTaxiway(next, node, 'F');
          fixed++;
        }
      }
    }
    commitAirport(next, `Auto-connected ${fixed} isolated node(s) to nearest taxiway.`);
  };

  const selectedNode = airport.nodes.find((n) => n.id === selectedNodeId) ?? null;
  const selectedStand = airport.stands.find((s) => s.id === selectedStandId) ?? null;
  const selectedRunway = airport.runways.find((r) => r.id === selectedRunwayId) ?? null;
  const selectedEdge = airport.edges.find((e) => e.id === selectedEdgeId) ?? null;

  return (
    <div className="space-y-4">
      {/* Header strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#262B36] pb-3">
        <div>
          <h2 className="text-lg font-semibold text-[#F3F4F6]">
            Modular Airport Builder & Gemini Copilot
          </h2>
          <p className="text-xs text-[#9CA3AF] mt-0.5">
            Drag empty canvas to pan · Scroll to zoom · Press <kbd className="px-1 py-0.5 bg-[#161920] border border-[#262B36] rounded font-mono text-[10px]">R</kbd> to rotate / flip curve · Click directly on runways for exits or holding points.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            data-testid="builder-validator-badge"
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded border text-xs font-mono ${
              graphStatus.valid
                ? 'border-[#10B981]/50 bg-[#10B981]/10 text-[#10B981]'
                : 'border-[#EF4444]/60 bg-[#EF4444]/10 text-[#FCA5A5]'
            }`}
          >
            {graphStatus.valid ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Valid Network · {airport.stands.length} stands · {airport.runways.length} RWY</span>
              </>
            ) : (
              <>
                <AlertCircle className="w-3.5 h-3.5" />
                <span>
                  {graphStatus.orphanNodeIds.length} Orphan / {graphStatus.errors.length} Graph Issue(s)
                </span>
              </>
            )}
          </div>

          {!graphStatus.valid && (
            <button
              type="button"
              onClick={handleAutoConnectOrphans}
              className="px-2.5 py-1.5 text-xs font-medium rounded border border-[#D97706]/60 bg-[#D97706]/10 text-[#FCD34D] hover:bg-[#D97706]/20"
            >
              Auto-Connect Orphans
            </button>
          )}

          <button
            type="button"
            onClick={handleUndo}
            disabled={undoStack.length === 0}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#161920] text-[#D1D5DB] hover:bg-[#1E232D] disabled:opacity-40"
          >
            <Undo2 className="w-3.5 h-3.5" /> Undo
          </button>

          <button
            type="button"
            onClick={() => {
              void (async () => {
                setSavingGeo(true);
                try {
                  const enriched = await enrichAirportGeoOnBackend(airport);
                  onSaveAndSimulate(enriched);
                } catch {
                  onSaveAndSimulate(airport);
                } finally {
                  setSavingGeo(false);
                }
              })();
            }}
            disabled={!graphStatus.valid || savingGeo}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded bg-[#10B981] hover:bg-[#059669] disabled:opacity-45 text-[#0F1115]"
          >
            <Play className="w-3.5 h-3.5" /> {savingGeo ? 'Syncing Geo...' : 'Save & Simulate'}
          </button>
        </div>
      </div>

      {statusNote && (
        <div className="px-3 py-2 rounded border border-[#262B36] bg-[#161920] text-xs text-[#9CA3AF] flex items-center justify-between">
          <span>{statusNote}</span>
          <button type="button" onClick={() => setStatusNote(null)} className="text-[#6B7280] hover:text-white">
            Dismiss
          </button>
        </div>
      )}

      {/* 3-Pane Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left Pane: Tool Palette */}
        <div className="lg:col-span-3 xl:col-span-2 border border-[#262B36] bg-[#161920] rounded overflow-hidden">
          <div className="px-3 py-2 border-b border-[#262B36] text-xs font-semibold text-[#F3F4F6]">
            Tool Palette
          </div>
          <div className="p-2 space-y-1">
            {TOOL_ITEMS.map((tool) => (
              <button
                key={tool.id}
                type="button"
                onClick={() => {
                  setActiveTool(tool.id);
                  setPendingFromNodeId(null);
                }}
                className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded text-left text-xs transition-colors ${
                  activeTool === tool.id
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#D1D5DB] hover:bg-[#1E232D]'
                }`}
              >
                <span className="shrink-0">{tool.icon}</span>
                <div className="min-w-0">
                  <div className="font-medium truncate">{tool.label}</div>
                </div>
              </button>
            ))}
          </div>

          {/* Pending Stand/Piece Parameters */}
          <div className="p-2.5 border-t border-[#262B36] space-y-2 text-xs">
            <div className="text-[11px] font-medium text-[#9CA3AF]">Placement Config</div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#9CA3AF]">ICAO Code</span>
              <select
                aria-label="Default ICAO wingspan code"
                value={pendingGateCode}
                onChange={(e) => setPendingGateCode(e.target.value as IcaoCode)}
                className="bg-[#0F1115] border border-[#262B36] rounded px-2 py-1 text-xs font-mono text-[#F3F4F6]"
              >
                {(['A', 'B', 'C', 'D', 'E', 'F'] as const).map((c) => (
                  <option key={c} value={c}>
                    Code {c}
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-center justify-between text-[#9CA3AF] cursor-pointer">
              <span>Schengen Gate</span>
              <input
                type="checkbox"
                checked={pendingSchengen}
                onChange={(e) => setPendingSchengen(e.target.checked)}
                className="accent-[#2563EB]"
              />
            </label>
            <div className="flex items-center justify-between text-[#9CA3AF]">
              <span>Heading Offset</span>
              <button
                type="button"
                onClick={() => setPlacementAngleDeg((a) => (a + 45) % 360)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#262B36] bg-[#0F1115] font-mono text-[11px] text-[#F3F4F6]"
              >
                <RotateCw className="w-3 h-3" /> {placementAngleDeg}°
              </button>
            </div>
          </div>
        </div>

        {/* Center Pane: Interactive Snap-to-Grid Canvas */}
        <div className="lg:col-span-5 xl:col-span-6 border border-[#262B36] bg-[#161920] rounded overflow-hidden">
          <div className="px-3 py-2 border-b border-[#262B36] flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-mono text-[#9CA3AF]">
              <span>{airport.iata}</span>
              <span>·</span>
              <span>{airport.nodes.length} nodes</span>
              <span>·</span>
              <span>{airport.edges.length} edges</span>
            </div>
            <div className="flex items-center gap-1.5">
              <label className="inline-flex items-center gap-1 text-[11px] text-[#9CA3AF] mr-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={snapEnabled}
                  onChange={(e) => setSnapEnabled(e.target.checked)}
                  className="accent-[#2563EB]"
                />
                Snap 40u
              </label>
              <button
                type="button"
                onClick={() =>
                  setView((prev) => {
                    const nextZoom = Math.max(0.55, Number((prev.zoom / 1.2).toFixed(3)));
                    const ratio = nextZoom / prev.zoom;
                    return {
                      zoom: nextZoom,
                      panX: 1200 - (1200 - prev.panX) * ratio,
                      panY: 650 - (650 - prev.panY) * ratio,
                    };
                  })
                }
                className="p-1 rounded border border-[#262B36] bg-[#0F1115] text-[#D1D5DB]"
                aria-label="Zoom out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="font-mono text-[11px] text-[#D1D5DB] w-10 text-center">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() =>
                  setView((prev) => {
                    const nextZoom = Math.min(4.0, Number((prev.zoom * 1.2).toFixed(3)));
                    const ratio = nextZoom / prev.zoom;
                    return {
                      zoom: nextZoom,
                      panX: 1200 - (1200 - prev.panX) * ratio,
                      panY: 650 - (650 - prev.panY) * ratio,
                    };
                  })
                }
                className="p-1 rounded border border-[#262B36] bg-[#0F1115] text-[#D1D5DB]"
                aria-label="Zoom in"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setView({ zoom: 1, panX: 0, panY: 0 });
                }}
                className="px-2 py-0.5 text-[11px] rounded border border-[#262B36] bg-[#0F1115] text-[#9CA3AF] hover:text-white"
              >
                Reset View
              </button>
            </div>
          </div>

          <div className="bg-[#0F1115] overflow-hidden">
            <svg
              ref={svgRef}
              data-testid="builder-canvas"
              viewBox="0 0 2400 1300"
              onClick={handleCanvasClick}
              onMouseMove={handleMouseMove}
              onMouseDown={(e) => {
                const startPan =
                  e.button === 1 ||
                  activeTool === 'PAN' ||
                  spaceDown ||
                  (e.shiftKey && e.button === 0) ||
                  (activeTool === 'SELECT' && e.button === 0);
                if (startPan) {
                  panMovedRef.current = false;
                  setIsPanning(true);
                  panStartRef.current = { mx: e.clientX, my: e.clientY, px: pan.x, py: pan.y };
                }
              }}
              onMouseUp={() => {
                setDraggingNodeId(null);
                setDraggingCurveEdgeId(null);
                setIsPanning(false);
              }}
              onMouseLeave={() => {
                setDraggingNodeId(null);
                setDraggingCurveEdgeId(null);
                setIsPanning(false);
                setCursorWorld(null);
                setHoverRwySnap(null);
              }}
              className={`w-full h-[520px] block select-none ${
                isPanning
                  ? 'cursor-grabbing'
                  : activeTool === 'PAN' || spaceDown
                    ? 'cursor-grab'
                    : activeTool === 'SELECT'
                      ? 'cursor-default'
                      : 'cursor-crosshair'
              }`}
            >
              <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
                {/* Snap grid */}
                {Array.from({ length: 24 }, (_, i) => (i + 1) * 100).map((gx) => (
                  <line key={`gx_${gx}`} x1={gx} y1={0} x2={gx} y2={1300} stroke="#191E28" strokeWidth={1} />
                ))}
                {Array.from({ length: 13 }, (_, i) => (i + 1) * 100).map((gy) => (
                  <line key={`gy_${gy}`} x1={0} y1={gy} x2={2400} y2={gy} stroke="#191E28" strokeWidth={1} />
                ))}

                {/* 1. Aprons */}
                {(airport.aprons ?? []).map((ap) => (
                  <polygon
                    key={ap.id}
                    points={ap.points.map((p) => `${p[0]},${p[1]}`).join(' ')}
                    fill="#181C24"
                    stroke="#28303E"
                    strokeWidth={1.5}
                  />
                ))}

                {/* 2. Dedicated Ground Service Roads */}
                {airport.edges
                  .filter((ed) => ed.isServiceRoad)
                  .map((ed) => {
                    const a = nodeMap.get(ed.from);
                    const b = nodeMap.get(ed.to);
                    if (!a || !b) return null;
                    const isSel = selectedEdgeId === ed.id;
                    return (
                      <g
                        key={ed.id}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          if (activeTool === 'ERASER') {
                            const next = cloneAirport(airport);
                            next.edges = next.edges.filter((x) => x.id !== ed.id);
                            commitAirport(next, `Removed service road ${ed.id}.`);
                          } else {
                            setSelectedEdgeId(ed.id);
                          }
                        }}
                      >
                        <path
                          d={edgePathD(a, b, ed)}
                          fill="none"
                          stroke={isSel ? '#38BDF8' : '#26303D'}
                          strokeWidth={7}
                          strokeLinecap="round"
                        />
                        <path
                          d={edgePathD(a, b, ed)}
                          fill="none"
                          stroke="#94A3B8"
                          strokeOpacity={0.45}
                          strokeWidth={1}
                          strokeDasharray="6 6"
                        />
                      </g>
                    );
                  })}

                {/* 3. Architectural Multi-Part Terminals */}
                {(airport.terminals ?? []).map((t) =>
                  t.architecturalParts && t.architecturalParts.length > 0 ? (
                    <g key={t.id}>
                      {t.architecturalParts.map((part, idx) => (
                        <polygon
                          key={`${t.id}_${idx}`}
                          points={part.polygonXy.map((p) => `${p[0]},${p[1]}`).join(' ')}
                          fill={part.kind === 'BRIDGE' ? '#212936' : part.kind === 'SATELLITE' ? '#242D3C' : '#1E2532'}
                          stroke={t.schengen === false ? '#6366F1' : '#3B82F6'}
                          strokeOpacity={0.55}
                          strokeWidth={1.6}
                        />
                      ))}
                      <text
                        x={t.x + t.width / 2}
                        y={t.y + t.height / 2 + 4}
                        textAnchor="middle"
                        fill="#CBD5E1"
                        fontSize={12}
                        fontFamily="JetBrains Mono"
                        fontWeight={600}
                        pointerEvents="none"
                      >
                        {t.label}
                      </text>
                    </g>
                  ) : t.shape === 'CIRCLE' ? (
                    <circle
                      key={t.id}
                      cx={t.x + t.width / 2}
                      cy={t.y + t.height / 2}
                      r={(t.width + t.height) / 4}
                      fill="#1E2532"
                      stroke="#3B82F6"
                      strokeOpacity={0.55}
                      strokeWidth={2}
                    />
                  ) : (
                    <g key={t.id}>
                      <rect
                        x={t.x}
                        y={t.y}
                        width={t.width}
                        height={t.height}
                        fill="#1E2532"
                        stroke="#3B82F6"
                        strokeOpacity={0.55}
                        strokeWidth={2}
                      />
                      <text
                        x={t.x + t.width / 2}
                        y={t.y + t.height / 2 + 4}
                        textAnchor="middle"
                        fill="#CBD5E1"
                        fontSize={12}
                        fontFamily="JetBrains Mono"
                        pointerEvents="none"
                      >
                        {t.label}
                      </text>
                    </g>
                  ),
                )}

                {/* 4. Runways (drawn BELOW taxiway connectors & exits so attachments stay clickable & visible) */}
                {airport.runways.map((rwy) => {
                  const thr = nodeMap.get(rwy.thresholdNodeId);
                  const end = (rwy.endNodeId ? nodeMap.get(rwy.endNodeId) : undefined) ?? nodeMap.get(rwy.exitNodeIds[0] ?? rwy.thresholdNodeId);
                  if (!thr || !end) return null;
                  const len = Math.max(80, Math.hypot(end.x - thr.x, end.y - thr.y));
                  const ang = (Math.atan2(end.y - thr.y, end.x - thr.x) * 180) / Math.PI;
                  const isSel = selectedRunwayId === rwy.id;
                  const passThrough =
                    activeTool === 'HOLD_POINT' ||
                    activeTool === 'TAXI_STRAIGHT' ||
                    activeTool === 'TAXI_CURVE' ||
                    activeTool === 'TAXI_INT';
                  return (
                    <g
                      key={rwy.id}
                      transform={`translate(${thr.x}, ${thr.y}) rotate(${ang})`}
                      onClick={(ev) => {
                        if (passThrough) return;
                        ev.stopPropagation();
                        setSelectedRunwayId(rwy.id);
                      }}
                    >
                      <rect
                        x={-8}
                        y={-22}
                        width={len + 16}
                        height={44}
                        fill="#2A313F"
                        stroke={isSel ? '#38BDF8' : '#4B5563'}
                        strokeWidth={isSel ? 3 : 1.5}
                      />
                      <line x1={12} y1={0} x2={len - 12} y2={0} stroke="#E5E7EB" strokeDasharray="18 14" strokeWidth={2} />
                      <text x={20} y={6} fill="#F3F4F6" fontSize={16} fontFamily="JetBrains Mono" fontWeight={700} pointerEvents="none">
                        {rwy.id}
                      </text>
                    </g>
                  );
                })}

                {/* 5. Aircraft Taxiways (Stand lead-ins subtle, main taxiways bold + true Bezier curves) */}
                {airport.edges
                  .filter((ed) => !ed.isServiceRoad)
                  .sort((x, y) => {
                    const xa = nodeMap.get(x.from);
                    const xb = nodeMap.get(x.to);
                    const ya = nodeMap.get(y.from);
                    const yb = nodeMap.get(y.to);
                    const xStand = xa?.kind === 'GATE' || xa?.kind === 'REMOTE_STAND' || xb?.kind === 'GATE' || xb?.kind === 'REMOTE_STAND' ? 0 : 1;
                    const yStand = ya?.kind === 'GATE' || ya?.kind === 'REMOTE_STAND' || yb?.kind === 'GATE' || yb?.kind === 'REMOTE_STAND' ? 0 : 1;
                    return xStand - yStand;
                  })
                  .map((ed) => {
                    const a = nodeMap.get(ed.from);
                    const b = nodeMap.get(ed.to);
                    if (!a || !b) return null;
                    const isAir = a.kind.startsWith('AIR_') || b.kind.startsWith('AIR_');
                    const isStandLead =
                      a.kind === 'GATE' ||
                      a.kind === 'REMOTE_STAND' ||
                      b.kind === 'GATE' ||
                      b.kind === 'REMOTE_STAND';
                    const isSel = selectedEdgeId === ed.id;
                    const d = edgePathD(a, b, ed);
                    return (
                      <g
                        key={ed.id}
                        onClick={(ev) => {
                          if (
                            activeTool === 'HOLD_POINT' ||
                            activeTool === 'TAXI_STRAIGHT' ||
                            activeTool === 'TAXI_CURVE' ||
                            activeTool === 'TAXI_INT'
                          ) {
                            return;
                          }
                          ev.stopPropagation();
                          if (activeTool === 'ERASER') {
                            const next = cloneAirport(airport);
                            next.edges = next.edges.filter((x) => x.id !== ed.id);
                            commitAirport(next, `Removed edge ${ed.id}.`);
                          } else {
                            setSelectedEdgeId(ed.id);
                          }
                        }}
                      >
                        <path
                          d={d}
                          fill="none"
                          stroke={isAir ? '#1F2937' : isSel ? '#38BDF8' : isStandLead ? '#1F2633' : '#262E3D'}
                          strokeWidth={isAir ? 2 : isStandLead ? 4.5 : 13}
                          strokeOpacity={isStandLead ? 0.65 : 1}
                          strokeLinecap="round"
                          strokeDasharray={isAir ? '8 8' : undefined}
                        />
                        {!isAir && (
                          <path
                            d={d}
                            fill="none"
                            stroke={
                              ed.isRunwayCrossing
                                ? '#D97706'
                                : ed.curve
                                  ? '#EAB308'
                                  : isStandLead
                                    ? 'rgba(202, 138, 4, 0.25)'
                                    : '#A16207'
                            }
                            strokeWidth={isStandLead ? 0.9 : 1.5}
                            strokeLinecap="round"
                          />
                        )}
                      </g>
                    );
                  })}

                {/* Live Curve / Straight Preview */}
                {pendingFromNodeId && cursorWorld && (() => {
                  const fromN = nodeMap.get(pendingFromNodeId);
                  if (!fromN) return null;
                  const tx = hoverRwySnap ? hoverRwySnap.x : cursorWorld.x;
                  const ty = hoverRwySnap ? hoverRwySnap.y : cursorWorld.y;
                  const previewD =
                    activeTool === 'TAXI_CURVE'
                      ? (() => {
                          const c = computeCurveControlPoint(fromN.x, fromN.y, tx, ty, curveSign);
                          return `M ${fromN.x} ${fromN.y} Q ${c.cx} ${c.cy} ${tx} ${ty}`;
                        })()
                      : `M ${fromN.x} ${fromN.y} L ${tx} ${ty}`;
                  return (
                    <path
                      d={previewD}
                      fill="none"
                      stroke="#38BDF8"
                      strokeWidth={3}
                      strokeDasharray="10 6"
                      pointerEvents="none"
                    />
                  );
                })()}

                {/* Runway Snap Attachment Indicator */}
                {hoverRwySnap && (
                  <g pointerEvents="none">
                    <circle cx={hoverRwySnap.x} cy={hoverRwySnap.y} r={14} fill="#38BDF8" fillOpacity={0.2} stroke="#38BDF8" strokeWidth={2.5} />
                    <circle cx={hoverRwySnap.x} cy={hoverRwySnap.y} r={5} fill="#FBBF24" />
                    <text
                      x={hoverRwySnap.x}
                      y={hoverRwySnap.y - 20}
                      textAnchor="middle"
                      fill="#93C5FD"
                      fontSize={12}
                      fontFamily="JetBrains Mono"
                      fontWeight={700}
                    >
                      {activeTool === 'HOLD_POINT' ? `Attach HP → ${hoverRwySnap.runwayId}` : `Attach Exit → ${hoverRwySnap.runwayId}`}
                    </text>
                  </g>
                )}

                {/* Draggable Bezier Curve Control Point Handle */}
                {selectedEdge?.curve && (() => {
                  const a = nodeMap.get(selectedEdge.from);
                  const b = nodeMap.get(selectedEdge.to);
                  if (!a || !b) return null;
                  return (
                    <g>
                      <line x1={a.x} y1={a.y} x2={selectedEdge.curve.cx} y2={selectedEdge.curve.cy} stroke="#FBBF24" strokeDasharray="5 5" strokeWidth={1.2} />
                      <line x1={b.x} y1={b.y} x2={selectedEdge.curve.cx} y2={selectedEdge.curve.cy} stroke="#FBBF24" strokeDasharray="5 5" strokeWidth={1.2} />
                      <circle
                        cx={selectedEdge.curve.cx}
                        cy={selectedEdge.curve.cy}
                        r={10}
                        fill="#F59E0B"
                        stroke="#0F1115"
                        strokeWidth={2.5}
                        className="cursor-move"
                        onMouseDown={(ev) => {
                          ev.stopPropagation();
                          setDraggingCurveEdgeId(selectedEdge.id);
                        }}
                      />
                    </g>
                  );
                })()}

                {/* 6. Nodes (adaptive labels so 79-84 stands stay legible) */}
                {airport.nodes.map((n) => {
                  const isOrphan = orphanSet.has(n.id);
                  const isSel = selectedNodeId === n.id || pendingFromNodeId === n.id;
                  const isStand = n.kind === 'GATE' || n.kind === 'REMOTE_STAND';
                  const isSvc = n.kind === 'SERVICE_NODE';
                  const fill =
                    n.kind === 'GATE'
                      ? '#3B82F6'
                      : n.kind === 'REMOTE_STAND'
                        ? '#8B5CF6'
                        : n.kind === 'HOLD_POINT'
                          ? '#F59E0B'
                          : n.kind.startsWith('RWY_')
                            ? '#10B981'
                            : n.kind.startsWith('AIR_')
                              ? '#38BDF8'
                              : isSvc
                                ? '#64748B'
                                : '#94A3B8';
                  const showLabel =
                    isSel ||
                    isOrphan ||
                    n.kind === 'HOLD_POINT' ||
                    n.kind === 'RWY_ENTRY' ||
                    n.kind.startsWith('AIR_') ||
                    (!isStand && !isSvc) ||
                    zoom >= 1.55;
                  return (
                    <g
                      key={n.id}
                      onMouseDown={(ev) => {
                        if (activeTool === 'SELECT') {
                          ev.stopPropagation();
                          setDraggingNodeId(n.id);
                          setSelectedNodeId(n.id);
                        }
                      }}
                      className="cursor-pointer"
                    >
                      {isOrphan && (
                        <circle cx={n.x} cy={n.y} r={16} fill="none" stroke="#EF4444" strokeWidth={2.5} />
                      )}
                      {isStand ? (
                        <rect
                          x={n.x - 5}
                          y={n.y - 5}
                          width={10}
                          height={10}
                          rx={2}
                          fill={fill}
                          stroke={isSel ? '#F8FAFC' : '#0F1115'}
                          strokeWidth={isSel ? 2.5 : 1.5}
                        />
                      ) : (
                        <circle
                          cx={n.x}
                          cy={n.y}
                          r={isSel ? 10 : isSvc ? 4.5 : 7}
                          fill={fill}
                          stroke={isSel ? '#F8FAFC' : '#0F1115'}
                          strokeWidth={isSel ? 2.5 : 1.8}
                        />
                      )}
                      {showLabel && (
                        <text
                          x={n.x}
                          y={n.y - 12}
                          textAnchor="middle"
                          fill="#D1D5DB"
                          fontSize={isStand ? 10 : 12}
                          fontFamily="JetBrains Mono"
                          pointerEvents="none"
                        >
                          {n.label}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            </svg>
          </div>
        </div>

        {/* Right Pane: Tabbed Properties | AI Builder Chat */}
        <div className="lg:col-span-4 border border-[#262B36] bg-[#161920] rounded overflow-hidden">
          <div className="grid grid-cols-2 border-b border-[#262B36] bg-[#12151C]">
            <button
              type="button"
              onClick={() => setRightTab('properties')}
              className={`py-2.5 text-xs font-semibold border-b-2 transition-colors ${
                rightTab === 'properties'
                  ? 'border-[#38BDF8] text-[#F3F4F6]'
                  : 'border-transparent text-[#9CA3AF] hover:text-[#F3F4F6]'
              }`}
            >
              Properties
            </button>
            <button
              type="button"
              onClick={() => setRightTab('ai')}
              className={`py-2.5 text-xs font-semibold border-b-2 transition-colors ${
                rightTab === 'ai'
                  ? 'border-[#38BDF8] text-[#F3F4F6]'
                  : 'border-transparent text-[#9CA3AF] hover:text-[#F3F4F6]'
              }`}
            >
              Gemini Chatbot
            </button>
          </div>

          {rightTab === 'ai' ? (
            <div className="h-[560px]">
              <AiBuilderChat
                currentAirport={airport}
                onApplyAirport={(generated, summary) =>
                  commitAirport(generated, summary || `Applied Gemini layout for ${generated.name}.`)
                }
              />
            </div>
          ) : (
            <div className="p-3.5 space-y-4 text-xs max-h-[560px] overflow-y-auto">
              {/* Starter Template */}
              <div className="space-y-1.5">
                <label className="block text-[11px] font-medium text-[#9CA3AF]">
                  Start From Template
                </label>
                <div className="flex gap-2">
                  <select
                    aria-label="Builder starter template"
                    value={airport.id}
                    onChange={(e) => {
                      if (e.target.value === '__blank__') {
                        commitAirport(createBlankStarterAirport(), 'Loaded blank 1-runway starter.');
                      } else {
                        const found = airportPresets.find((p) => p.id === e.target.value) ?? airportPresets[0];
                        if (found) commitAirport(cloneAirport(found), `Loaded ${found.name} into Builder.`);
                      }
                    }}
                    className="flex-1 bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-1.5 text-xs text-[#F3F4F6]"
                  >
                    {airportPresets.map((p) => {
                      const code = p.icao || p.iata;
                      const label = p.name.startsWith(code) ? p.name : `${code} — ${p.name}`;
                      return (
                        <option key={p.id} value={p.id}>
                          {label}
                        </option>
                      );
                    })}
                    <option value="__blank__">Blank 1-Runway Starter</option>
                  </select>
                </div>
              </div>

              {/* Airport Identity */}
              <div className="space-y-2 border-t border-[#262B36] pt-3">
                <div className="text-[11px] font-semibold text-[#F3F4F6]">Airport Metadata</div>
                <input
                  aria-label="Airport name"
                  type="text"
                  value={airport.name}
                  onChange={(e) => setAirport({ ...airport, name: e.target.value })}
                  className="w-full bg-[#0F1115] border border-[#262B36] rounded px-2.5 py-1.5 text-xs text-[#F3F4F6]"
                />
                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#9CA3AF]">IATA</span>
                    <input
                      type="text"
                      maxLength={4}
                      value={airport.iata}
                      onChange={(e) => setAirport({ ...airport, iata: e.target.value.toUpperCase() })}
                      className="w-full bg-[#0F1115] border border-[#262B36] rounded px-2 py-1 font-mono text-xs text-[#F3F4F6]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#9CA3AF]">Elev (ft)</span>
                    <input
                      type="number"
                      value={airport.fieldElevationFt}
                      onChange={(e) => setAirport({ ...airport, fieldElevationFt: Number(e.target.value) || 0 })}
                      className="w-full bg-[#0F1115] border border-[#262B36] rounded px-2 py-1 font-mono text-xs text-[#F3F4F6]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#9CA3AF]">Center Lat</span>
                    <input
                      type="number"
                      step={0.01}
                      value={airport.geoAnchor?.centerLat ?? 48.35}
                      onChange={(e) =>
                        setAirport({
                          ...airport,
                          geoAnchor: {
                            centerLat: Number(e.target.value),
                            centerLon: airport.geoAnchor?.centerLon ?? 11.78,
                            scaleMetersPerUnit: airport.geoAnchor?.scaleMetersPerUnit ?? 2.4,
                            rotationDeg: airport.geoAnchor?.rotationDeg ?? 0,
                          },
                        })
                      }
                      className="w-full bg-[#0F1115] border border-[#262B36] rounded px-2 py-1 font-mono text-xs text-[#F3F4F6]"
                    />
                  </label>
                </div>
              </div>

              {/* Selected Stand / Runway / Edge / Node Inspector */}
              {selectedStand && (
                <div className="space-y-2 border-t border-[#262B36] pt-3">
                  <div className="text-[11px] font-semibold text-[#38BDF8]">
                    Stand {selectedStand.id}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="text-[10px] text-[#9CA3AF]">Max ICAO Code</span>
                      <select
                        value={selectedStand.maxCode}
                        onChange={(e) => {
                          const next = cloneAirport(airport);
                          const st = next.stands.find((s) => s.id === selectedStand.id);
                          if (st) st.maxCode = e.target.value as IcaoCode;
                          setAirport(next);
                        }}
                        className="w-full bg-[#0F1115] border border-[#262B36] rounded px-2 py-1 font-mono text-xs text-[#F3F4F6]"
                      >
                        {(['A', 'B', 'C', 'D', 'E', 'F'] as const).map((c) => (
                          <option key={c} value={c}>
                            Code {c}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex items-center gap-2 pt-4 text-[#D1D5DB] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedStand.schengen}
                        onChange={(e) => {
                          const next = cloneAirport(airport);
                          const st = next.stands.find((s) => s.id === selectedStand.id);
                          if (st) st.schengen = e.target.checked;
                          setAirport(next);
                        }}
                        className="accent-[#2563EB]"
                      />
                      <span>Schengen</span>
                    </label>
                  </div>
                </div>
              )}

              {selectedRunway && (
                <div className="space-y-2 border-t border-[#262B36] pt-3">
                  <div className="text-[11px] font-semibold text-[#10B981]">
                    Runway {selectedRunway.id}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="text-[10px] text-[#9CA3AF]">Heading (°)</span>
                      <input
                        type="number"
                        value={selectedRunway.headingDeg}
                        onChange={(e) => {
                          const next = cloneAirport(airport);
                          const rw = next.runways.find((r) => r.id === selectedRunway.id);
                          if (rw) rw.headingDeg = Number(e.target.value);
                          setAirport(next);
                        }}
                        className="w-full bg-[#0F1115] border border-[#262B36] rounded px-2 py-1 font-mono text-xs text-[#F3F4F6]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[10px] text-[#9CA3AF]">Usage Mode</span>
                      <select
                        value={selectedRunway.usage ?? 'BOTH'}
                        onChange={(e) => {
                          const next = cloneAirport(airport);
                          const rw = next.runways.find((r) => r.id === selectedRunway.id);
                          if (rw) rw.usage = e.target.value as RunwayUsage;
                          setAirport(next);
                        }}
                        className="w-full bg-[#0F1115] border border-[#262B36] rounded px-2 py-1 font-mono text-xs text-[#F3F4F6]"
                      >
                        <option value="BOTH">ARR & DEP</option>
                        <option value="ARRIVAL_ONLY">ARRIVAL ONLY</option>
                        <option value="DEPARTURE_ONLY">DEPARTURE ONLY</option>
                      </select>
                    </label>
                  </div>
                </div>
              )}

              {selectedEdge && (
                <div className="space-y-2 border-t border-[#262B36] pt-3">
                  <div className="text-[11px] font-semibold text-[#F59E0B]">
                    Taxiway Link ({selectedEdge.from} → {selectedEdge.to})
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-1.5 text-[#D1D5DB]">
                      <input
                        type="checkbox"
                        checked={Boolean(selectedEdge.isRunwayCrossing)}
                        onChange={(e) => {
                          const next = cloneAirport(airport);
                          const ed = next.edges.find((x) => x.id === selectedEdge.id);
                          if (ed) ed.isRunwayCrossing = e.target.checked;
                          setAirport(next);
                        }}
                        className="accent-[#2563EB]"
                      />
                      Runway Crossing
                    </label>
                    <label className="flex items-center gap-1.5 text-[#D1D5DB]">
                      <input
                        type="checkbox"
                        checked={selectedEdge.bidirectional}
                        onChange={(e) => {
                          const next = cloneAirport(airport);
                          const ed = next.edges.find((x) => x.id === selectedEdge.id);
                          if (ed) ed.bidirectional = e.target.checked;
                          setAirport(next);
                        }}
                        className="accent-[#2563EB]"
                      />
                      Two-Way
                    </label>
                  </div>
                  {!selectedEdge.isServiceRoad && (
                    <button
                      type="button"
                      onClick={() => {
                        const next = cloneAirport(airport);
                        const ed = next.edges.find((x) => x.id === selectedEdge.id);
                        if (!ed) return;
                        if (ed.curve) {
                          delete ed.curve;
                          commitAirport(next, 'Converted taxiway link to straight segment.');
                        } else {
                          const a = next.nodes.find((n) => n.id === ed.from);
                          const b = next.nodes.find((n) => n.id === ed.to);
                          if (a && b) {
                            ed.curve = computeCurveControlPoint(a.x, a.y, b.x, b.y, 1);
                            commitAirport(next, 'Converted taxiway to curved Bezier arc. Drag amber handle to tune.');
                          }
                        }
                      }}
                      className="w-full py-1.5 rounded border border-[#262B36] bg-[#0F1115] hover:border-[#F59E0B] text-[#FCD34D] text-[11px] font-medium transition-colors"
                    >
                      {selectedEdge.curve ? 'Straighten Segment' : 'Convert to Bezier Curve'}
                    </button>
                  )}
                </div>
              )}

              {selectedNode && !selectedStand && (
                <div className="space-y-1.5 border-t border-[#262B36] pt-3">
                  <div className="text-[11px] font-semibold text-[#D1D5DB]">
                    Node {selectedNode.label} ({selectedNode.kind})
                  </div>
                  <div className="text-[11px] font-mono text-[#9CA3AF]">
                    X: {selectedNode.x} · Y: {selectedNode.y}
                  </div>
                </div>
              )}

              {/* Graph validation errors list if any */}
              {!graphStatus.valid && (
                <div className="border border-[#EF4444]/40 bg-[#2B1418] rounded p-2.5 space-y-1 text-[11px] text-[#FCA5A5]">
                  {graphStatus.errors.slice(0, 4).map((err, i) => (
                    <div key={i}>• {err}</div>
                  ))}
                </div>
              )}

              {/* Export / Import JSON */}
              <div className="grid grid-cols-2 gap-2 border-t border-[#262B36] pt-3">
                <button
                  type="button"
                  onClick={handleExportJson}
                  className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#D1D5DB] text-xs font-medium"
                >
                  <Download className="w-3.5 h-3.5" /> Export JSON
                </button>
                <input
                  ref={importRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={handleImportJson}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => importRef.current?.click()}
                  className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded border border-[#262B36] bg-[#0F1115] hover:bg-[#1E232D] text-[#D1D5DB] text-xs font-medium"
                >
                  <Upload className="w-3.5 h-3.5" /> Import JSON
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
