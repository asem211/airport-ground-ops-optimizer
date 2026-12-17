import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import { readWorldArtifactsAtTime } from '../core/artifactReader';
import type {
  AirportDefinition,
  LiveAircraftState,
  PlannedFlight,
  SimulationResult,
} from '../core/types';

interface GeographicAirfieldMapProps {
  airport: AirportDefinition;
  sim: SimulationResult;
  simTimeSec: number;
  selectedFlightId: string | null;
  onSelectFlight: (flightId: string | null) => void;
  showRouteOverlay: boolean;
  showTrails: boolean;
  showVehicles: boolean;
  basemapOpacity: number;
  irlBaselineFlight?: PlannedFlight | null;
}

function stateColor(ac: LiveAircraftState): string {
  if (ac.state === 'HOLDING' || ac.delayMin >= 15) return '#EF4444';
  if (ac.delayMin >= 5 || ac.state === 'PUSHBACK') return '#F59E0B';
  if (ac.state === 'AIRBORNE_APPROACH' || ac.state === 'CLIMBOUT') return '#38BDF8';
  return '#10B981';
}

export const GeographicAirfieldMap: React.FC<GeographicAirfieldMapProps> = ({
  airport,
  sim,
  simTimeSec,
  selectedFlightId,
  onSelectFlight,
  showRouteOverlay,
  showTrails,
  showVehicles,
  basemapOpacity,
  irlBaselineFlight,
}) => {
  const mapDivRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const staticLayerRef = useRef<L.LayerGroup | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const dynamicLayerRef = useRef<L.LayerGroup | null>(null);
  const fittedAirportKeyRef = useRef<string | null>(null);

  const [zoomLevel, setZoomLevel] = useState<number>(14);

  const nodeMap = useMemo(() => new Map(airport.nodes.map((n) => [n.id, n])), [airport]);
  const snapshot = useMemo(() => readWorldArtifactsAtTime(sim, simTimeSec), [sim, simTimeSec]);

  const groundBounds = useMemo(() => {
    const pts: [number, number][] = [];
    for (const n of airport.nodes) {
      if (!n.kind.startsWith('AIR_') && typeof n.lat === 'number' && typeof n.lon === 'number') {
        pts.push([n.lat, n.lon]);
      }
    }
    return pts.length > 0 ? L.latLngBounds(pts) : null;
  }, [airport.nodes]);

  const handleFitBounds = useCallback(() => {
    const map = mapRef.current;
    if (!map || !groundBounds) return;
    map.fitBounds(groundBounds, { padding: [26, 26], animate: false });
    setZoomLevel(map.getZoom());
  }, [groundBounds]);

  // Initialize Leaflet map once
  useEffect(() => {
    const el = mapDivRef.current;
    if (!el || mapRef.current) return;

    const anchor = airport.geoAnchor ?? {
      centerLat: 48.3538,
      centerLon: 11.7861,
      scaleMetersPerUnit: 2.35,
      rotationDeg: 0,
    };

    const map = L.map(el, {
      center: [anchor.centerLat, anchor.centerLon],
      zoom: 14,
      minZoom: 11,
      maxZoom: 20,
      zoomControl: false,
      scrollWheelZoom: true,
      preferCanvas: false,
    });

    const tiles = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: '&copy; Esri &copy; OpenStreetMap contributors',
        maxNativeZoom: 16,
        maxZoom: 20,
        opacity: basemapOpacity,
      },
    ).addTo(map);

    map.on('zoomend', () => {
      setZoomLevel(map.getZoom());
    });

    staticLayerRef.current = L.layerGroup().addTo(map);
    routeLayerRef.current = L.layerGroup().addTo(map);
    dynamicLayerRef.current = L.layerGroup().addTo(map);
    tileLayerRef.current = tiles;
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      staticLayerRef.current = null;
      routeLayerRef.current = null;
      dynamicLayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update basemap tile opacity smoothly
  useEffect(() => {
    tileLayerRef.current?.setOpacity(basemapOpacity);
  }, [basemapOpacity]);

  // Render static WGS84 airport infrastructure directly from Python backend artifacts
  useEffect(() => {
    const map = mapRef.current;
    const layer = staticLayerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();

    // Aprons (exact backend latLonPoints)
    for (const apron of airport.aprons ?? []) {
      const coords = apron.latLonPoints;
      if (!coords || coords.length < 3) continue;
      L.polygon(coords, {
        color: '#262B36',
        weight: 1,
        fillColor: '#181C24',
        fillOpacity: 0.72,
      }).addTo(layer);
    }

    // Terminals (exact backend circle center/radius or rotated polygonLatLon)
    for (const term of airport.terminals ?? []) {
      if (
        term.shape === 'CIRCLE' &&
        typeof term.centerLat === 'number' &&
        typeof term.centerLon === 'number'
      ) {
        L.circle([term.centerLat, term.centerLon], {
          radius: term.radiusM ?? 165,
          color: '#384152',
          weight: 1.5,
          fillColor: '#1E232D',
          fillOpacity: 0.88,
        }).addTo(layer);
      } else if (term.polygonLatLon && term.polygonLatLon.length >= 3) {
        L.polygon(term.polygonLatLon, {
          color: '#384152',
          weight: 1.2,
          fillColor: '#1E232D',
          fillOpacity: 0.9,
        }).addTo(layer);
      }
    }

    // Taxiways & Service Roads (exact backend node lat/lon)
    for (const edge of airport.edges) {
      const a = nodeMap.get(edge.from);
      const b = nodeMap.get(edge.to);
      if (!a || !b) continue;
      if (typeof a.lat !== 'number' || typeof a.lon !== 'number') continue;
      if (typeof b.lat !== 'number' || typeof b.lon !== 'number') continue;
      if (a.kind.startsWith('AIR_') || b.kind.startsWith('AIR_')) continue;
      if (a.kind.startsWith('RWY_') && b.kind.startsWith('RWY_')) continue;

      if (edge.isServiceRoad) {
        L.polyline(
          [
            [a.lat, a.lon],
            [b.lat, b.lon],
          ],
          { color: '#B45309', weight: 1.5, dashArray: '4 4', opacity: 0.45 },
        ).addTo(layer);
        continue;
      }

      L.polyline(
        [
          [a.lat, a.lon],
          [b.lat, b.lon],
        ],
        {
          color: '#232936',
          weight: 6.5,
          opacity: 0.92,
        },
      ).addTo(layer);
      L.polyline(
        [
          [a.lat, a.lon],
          [b.lat, b.lon],
        ],
        {
          color: edge.isRunwayCrossing ? '#D97706' : '#B45309',
          weight: 1,
          dashArray: edge.isRunwayCrossing ? '4 4' : undefined,
          opacity: 0.85,
        },
      ).addTo(layer);
    }

    // Runways (exact backend WGS84 asphalt polygons + centerlines + threshold badges)
    for (const rwy of airport.runways) {
      const thr = nodeMap.get(rwy.thresholdNodeId);
      const end =
        (rwy.endNodeId ? nodeMap.get(rwy.endNodeId) : undefined) ??
        nodeMap.get(rwy.exitNodeIds[rwy.exitNodeIds.length - 1] ?? rwy.thresholdNodeId);
      if (!thr || !end) continue;
      if (typeof thr.lat !== 'number' || typeof thr.lon !== 'number') continue;
      if (typeof end.lat !== 'number' || typeof end.lon !== 'number') continue;

      const isClosed = sim.closedRunwayId === rwy.id;

      if (rwy.polygonLatLon && rwy.polygonLatLon.length >= 3) {
        L.polygon(rwy.polygonLatLon, {
          color: isClosed ? '#DC2626' : '#475569',
          weight: 1.5,
          fillColor: isClosed ? '#2A181B' : '#2A313F',
          fillOpacity: 0.95,
        }).addTo(layer);
      } else {
        L.polyline(
          [
            [thr.lat, thr.lon],
            [end.lat, end.lon],
          ],
          {
            color: isClosed ? '#DC2626' : '#2A313F',
            weight: 16,
            opacity: 0.95,
          },
        ).addTo(layer);
      }

      L.polyline(
        [
          [thr.lat, thr.lon],
          [end.lat, end.lon],
        ],
        {
          color: '#E5E7EB',
          weight: 1.5,
          dashArray: '8 8',
          opacity: 0.72,
        },
      ).addTo(layer);

      L.marker([thr.lat, thr.lon], {
        interactive: false,
        icon: L.divIcon({
          className: '',
          html: `<div style="font:700 10px 'JetBrains Mono',monospace;color:${isClosed ? '#FCA5A5' : '#E5E7EB'};background:#0F1115CC;padding:1px 4px;border:1px solid #262B36;white-space:nowrap">${rwy.id}${isClosed ? ' CLSD' : ''}</div>`,
          iconSize: [44, 16],
          iconAnchor: [22, 8],
        }),
      }).addTo(layer);
    }

    // Fit bounds ONLY when switching airports / loading a new layout—never reset user zoom on closure or replan!
    const fitKey = `${airport.id}:${airport.nodes.length}:${airport.geoAnchor?.centerLat ?? 0}:${airport.geoAnchor?.centerLon ?? 0}`;
    if (fittedAirportKeyRef.current !== fitKey && groundBounds) {
      fittedAirportKeyRef.current = fitKey;
      map.fitBounds(groundBounds, { padding: [26, 26], animate: false });
      setZoomLevel(map.getZoom());
    }
  }, [airport, nodeMap, sim.closedRunwayId, groundBounds]);

  // Selected flight flat vector route paths + IRL baseline comparison route
  useEffect(() => {
    const layer = routeLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!showRouteOverlay || !selectedFlightId) return;

    const pf = sim.flights.find((f) => f.flightId === selectedFlightId);
    if (!pf) return;

    const drawPath = (nodeIds: string[], color: string, dashed = false) => {
      const coords = nodeIds
        .map((id) => nodeMap.get(id))
        .filter(
          (n): n is NonNullable<typeof n> =>
            Boolean(n && typeof n.lat === 'number' && typeof n.lon === 'number'),
        )
        .map((n) => [n.lat as number, n.lon as number] as [number, number]);
      if (coords.length < 2) return;
      L.polyline(coords, {
        color,
        weight: 2.5,
        dashArray: dashed ? '6 5' : undefined,
        opacity: 0.9,
      }).addTo(layer);
    };

    if (irlBaselineFlight) {
      drawPath(irlBaselineFlight.outboundPathNodeIds, '#F59E0B', true);
    }
    drawPath(pf.inboundPathNodeIds, '#38BDF8', false);
    drawPath(pf.outboundPathNodeIds, '#10B981', false);
  }, [nodeMap, sim.flights, selectedFlightId, showRouteOverlay, irlBaselineFlight]);

  // Dynamic layer: stand status, trails, GSE vehicles, and moving rotated SVG aircraft silhouettes
  useEffect(() => {
    const layer = dynamicLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    for (const stand of airport.stands) {
      const node = nodeMap.get(stand.nodeId);
      if (!node || typeof node.lat !== 'number' || typeof node.lon !== 'number') continue;
      const st = snapshot.standStatus.get(stand.id);
      const color =
        st?.status === 'OCCUPIED'
          ? '#3B82F6'
          : st?.status === 'BUFFER'
          ? '#D97706'
          : st?.status === 'REMOTE'
          ? '#8B5CF6'
          : '#384152';
      L.circleMarker([node.lat, node.lon], {
        radius: 5,
        color,
        weight: 1.5,
        fillColor: '#161920',
        fillOpacity: 0.9,
        interactive: false,
      }).addTo(layer);
    }

    if (showVehicles) {
      for (const v of snapshot.vehicles) {
        const color =
          v.type === 'TOW_TUG'
            ? '#8B5CF6'
            : v.type === 'FUEL_TRUCK'
            ? '#D97706'
            : '#38BDF8';
        L.circleMarker([v.lat, v.lon], {
          radius: 3.5,
          color: '#0F1115',
          weight: 1,
          fillColor: color,
          fillOpacity: 0.95,
          interactive: false,
        }).addTo(layer);
      }
    }

    for (const ac of snapshot.aircraft) {
      const color = stateColor(ac);
      const isSelected = ac.flightId === selectedFlightId;

      if (showTrails && ac.trail.length > 1) {
        const trailCoords = ac.trail.map((pt) => [pt.lat, pt.lon] as [number, number]);
        L.polyline(trailCoords, {
          color,
          weight: isSelected ? 2 : 1.5,
          opacity: 0.55,
          interactive: false,
        }).addTo(layer);
      }

      const rot = ac.headingDeg;
      const html = `
        <div style="position:relative;width:24px;height:24px;display:flex;align-items:center;justify-content:center;cursor:pointer;">
          <svg width="22" height="22" viewBox="-12 -12 24 24" style="transform:rotate(${rot}deg);display:block;">
            <path d="M9,0 L2.5,-1.6 L-1,-8.5 L-3,-8.5 L-2,-1.6 L-7,-1.2 L-9.5,-3.8 L-10.5,-3.8 L-9,0 L-10.5,3.8 L-9.5,3.8 L-7,1.2 L-2,1.6 L-3,8.5 L-1,8.5 L2.5,1.6 Z"
              fill="${color}" stroke="#0F1115" stroke-width="1" />
          </svg>
          ${isSelected ? `<div style="position:absolute;inset:-2px;border:1.5px solid #E5E7EB;border-radius:9999px;pointer-events:none;"></div>` : ''}
          <div style="position:absolute;left:22px;top:-14px;background:#0F1115CC;border:1px solid ${isSelected ? '#38BDF8' : '#262B36'};padding:1px 4px;font:600 9px/1.2 'JetBrains Mono',monospace;color:#F3F4F6;white-space:nowrap;pointer-events:none;">
            ${ac.callsign}|${ac.aircraftType} <span style="color:#9CA3AF;font-weight:400;">${ac.speedKt}kt</span>
          </div>
        </div>
      `;

      const marker = L.marker([ac.lat, ac.lon], {
        icon: L.divIcon({
          className: '',
          html,
          iconSize: [24, 24],
          iconAnchor: [12, 12],
        }),
      });
      marker.on('click', () => onSelectFlight(ac.flightId));
      marker.addTo(layer);
    }
  }, [airport, nodeMap, snapshot, selectedFlightId, showTrails, showVehicles, onSelectFlight]);

  return (
    <div className="relative w-full h-[520px]">
      <div
        ref={mapDivRef}
        data-testid="leaflet-geo-map"
        data-zoom={zoomLevel}
        className="w-full h-full rounded border border-[#262B36] bg-[#0F1115] overflow-hidden"
      />

      {/* Nocturnal Tower Map Zoom & Fit Controls */}
      <div
        data-testid="geo-zoom-controls"
        className="absolute top-2.5 right-2.5 z-[500] flex items-center gap-1 p-1 rounded border border-[#262B36] bg-[#0F1115]/90"
      >
        <button
          type="button"
          aria-label="Map zoom out"
          onClick={() => mapRef.current?.zoomOut()}
          className="p-1 rounded text-[#D1D5DB] hover:bg-[#1E232D] hover:text-white transition-colors"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <span
          data-testid="geo-zoom-level"
          className="px-1.5 text-[11px] font-mono tabular-nums text-[#D1D5DB] min-w-[34px] text-center"
        >
          Z{zoomLevel}
        </span>
        <button
          type="button"
          aria-label="Map zoom in"
          onClick={() => mapRef.current?.zoomIn()}
          className="p-1 rounded text-[#D1D5DB] hover:bg-[#1E232D] hover:text-white transition-colors"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          data-testid="geo-fit-button"
          aria-label="Map fit airport"
          onClick={handleFitBounds}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border-l border-[#262B36] text-[10px] font-mono text-[#9CA3AF] hover:text-white transition-colors"
        >
          <Maximize2 className="w-3 h-3" /> Fit
        </button>
      </div>
    </div>
  );
};
