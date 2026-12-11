import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bus,
  CarFront,
  Construction,
  Crosshair,
  Droplets,
  Hammer,
  Landmark,
  Lightbulb,
  LightbulbOff,
  Minus,
  OctagonAlert,
  Plus,
  ShieldAlert,
  Trees,
} from 'lucide-react';
import { haversineMeters } from '../data/regions';
import type {
  CityRegion,
  ComputedRouteOption,
  LandmarkPOI,
  LatLngPoint,
  PublicReport,
  RoadNode,
  TransportMode,
} from '../types/navigation';

interface OfflineVectorMapProps {
  region: CityRegion;
  routes: ComputedRouteOption[];
  selectedRouteId: string | null;
  onSelectRoute: (routeId: string) => void;
  originNodeId: string;
  destinationNodeId: string;
  reports: PublicReport[];
  nightSafetyMode: boolean;
  showLightingOverlay: boolean;
  showBusNetwork: boolean;
  transportMode: TransportMode;
  pickLocationMode: boolean;
  onMapPickLocation: (coords: LatLngPoint, nearestStreet: string) => void;
  onSelectReport: (report: PublicReport) => void;
  isDarkTheme: boolean;
}

const STRATEGY_COLORS: Record<string, string> = {
  night_safety: '#F59E0B',
  fastest: '#2563EB',
  balanced: '#0EA5E9',
  least_crowded: '#14B8A6',
  scenic: '#10B981',
};

export const OfflineVectorMap: React.FC<OfflineVectorMapProps> = ({
  region,
  routes,
  selectedRouteId,
  onSelectRoute,
  originNodeId,
  destinationNodeId,
  reports,
  nightSafetyMode,
  showLightingOverlay,
  showBusNetwork,
  transportMode,
  pickLocationMode,
  onMapPickLocation,
  onSelectReport,
  isDarkTheme,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [zoomScale, setZoomScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const movedDuringDragRef = useRef(false);
  const [activeLandmark, setActiveLandmark] = useState<LandmarkPOI | null>(null);

  const VB_W = 1000;
  const VB_H = 680;
  const PAD = 72;

  const project = useMemo(() => {
    const { north, south, east, west } = region.bounds;
    const spanLng = Math.max(0.001, east - west);
    const spanLat = Math.max(0.001, north - south);
    const cosLat = Math.cos(((north + south) / 2) * (Math.PI / 180));
    const effW = VB_W - PAD * 2;
    const effH = VB_H - PAD * 2;

    const geoRatio = (spanLng * cosLat) / spanLat;
    const boxRatio = effW / effH;

    let drawW = effW;
    let drawH = effH;
    if (geoRatio > boxRatio) {
      drawH = effW / geoRatio;
    } else {
      drawW = effH * geoRatio;
    }

    const offsetX = (VB_W - drawW) / 2;
    const offsetY = (VB_H - drawH) / 2;

    const toXY = (lat: number, lng: number) => ({
      x: offsetX + ((lng - west) / spanLng) * drawW,
      y: offsetY + ((north - lat) / spanLat) * drawH,
    });

    const toLatLng = (svgX: number, svgY: number): LatLngPoint => ({
      lat: north - ((svgY - offsetY) / drawH) * spanLat,
      lng: west + ((svgX - offsetX) / drawW) * spanLng,
    });

    return { toXY, toLatLng };
  }, [region.bounds]);

  const nodeMap = useMemo(() => {
    const map: Record<string, RoadNode> = {};
    for (const n of region.nodes) map[n.id] = n;
    return map;
  }, [region.nodes]);

  const findNearestStreet = (lat: number, lng: number): string => {
    let bestName = 'City Street';
    let bestDist = Infinity;
    for (const seg of region.segments) {
      const a = nodeMap[seg.from];
      const b = nodeMap[seg.to];
      if (!a || !b) continue;
      const midLat = (a.lat + b.lat) / 2;
      const midLng = (a.lng + b.lng) / 2;
      const d = haversineMeters(lat, lng, midLat, midLng);
      if (d < bestDist) {
        bestDist = d;
        bestName = seg.streetName;
      }
    }
    return bestName;
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    movedDuringDragRef.current = false;
    setIsDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!isDragging || !dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    if (Math.hypot(dx, dy) > 4) {
      movedDuringDragRef.current = true;
    }
    setPan({
      x: dragStartRef.current.panX + dx,
      y: dragStartRef.current.panY + dy,
    });
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    setIsDragging(false);
    dragStartRef.current = null;

    if (pickLocationMode && !movedDuringDragRef.current && svgRef.current) {
      const rect = svgRef.current.getBoundingClientRect();
      const normX = ((e.clientX - rect.left) / rect.width) * VB_W;
      const normY = ((e.clientY - rect.top) / rect.height) * VB_H;
      // Undo pan/zoom transform centered around (VB_W/2, VB_H/2)
      const cx = VB_W / 2;
      const cy = VB_H / 2;
      const panInVbX = (pan.x / rect.width) * VB_W;
      const panInVbY = (pan.y / rect.height) * VB_H;
      const rawX = (normX - cx - panInVbX) / zoomScale + cx;
      const rawY = (normY - cy - panInVbY) / zoomScale + cy;
      const coords = project.toLatLng(rawX, rawY);
      const street = findNearestStreet(coords.lat, coords.lng);
      onMapPickLocation(coords, street);
    }
  };

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setZoomScale((prev) => Math.max(0.75, Math.min(3.5, Number((prev * factor).toFixed(2)))));
  };

  const resetView = () => {
    setZoomScale(1);
    setPan({ x: 0, y: 0 });
  };

  const originNode = nodeMap[originNodeId];
  const destNode = nodeMap[destinationNodeId];
  const regionalReports = reports.filter((r) => r.regionId === region.id);
  const selectedRoute = routes.find((r) => r.id === selectedRouteId) || routes[0] || null;
  const unselectedRoutes = routes.filter((r) => r.id !== selectedRoute?.id);

  // Compute grid lines for subtle cartographic precision
  const gridLinesX = [100, 250, 400, 550, 700, 850];
  const gridLinesY = [100, 220, 340, 460, 580];

  return (
    <div
      className={`relative w-full h-full overflow-hidden select-none ${
        isDarkTheme ? 'bg-[#090F1D]' : 'bg-[#EEF2F6]'
      }`}
    >
      <svg
        ref={svgRef}
        viewBox={`0 0 ${VB_W} ${VB_H}`}
        preserveAspectRatio="xMidYMid slice"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          setIsDragging(false);
          dragStartRef.current = null;
        }}
        onWheel={handleWheel}
        className={`w-full h-full ${
          pickLocationMode ? 'cursor-crosshair' : isDragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        <defs>
          <filter id="luminaGlow" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Cartographic Grid */}
        <g opacity={isDarkTheme ? 0.12 : 0.35}>
          {gridLinesX.map((gx) => (
            <line
              key={`gx-${gx}`}
              x1={gx}
              y1={0}
              x2={gx}
              y2={VB_H}
              stroke={isDarkTheme ? '#334155' : '#CBD5E1'}
              strokeWidth={0.75}
            />
          ))}
          {gridLinesY.map((gy) => (
            <line
              key={`gy-${gy}`}
              x1={0}
              y1={gy}
              x2={VB_W}
              y2={gy}
              stroke={isDarkTheme ? '#334155' : '#CBD5E1'}
              strokeWidth={0.75}
            />
          ))}
        </g>

        <g
          transform={`translate(${VB_W / 2 + pan.x}, ${VB_H / 2 + pan.y}) scale(${zoomScale}) translate(${
            -VB_W / 2
          }, ${-VB_H / 2})`}
        >
          {/* Water bodies */}
          {region.waterPolygons.map((w) => {
            const pts = w.coords.map((c) => {
              const p = project.toXY(c.lat, c.lng);
              return `${p.x},${p.y}`;
            });
            return (
              <polygon
                key={w.id}
                points={pts.join(' ')}
                fill={isDarkTheme ? '#0F223D' : '#CFE2F7'}
                stroke={isDarkTheme ? '#1E3A5F' : '#A7C8EC'}
                strokeWidth={1.2}
              />
            );
          })}

          {/* Parks & greenery */}
          {region.parks.map((park) => {
            const pts = park.coords.map((c) => {
              const p = project.toXY(c.lat, c.lng);
              return `${p.x},${p.y}`;
            });
            const centroid = park.coords.reduce(
              (acc, c) => ({ lat: acc.lat + c.lat / park.coords.length, lng: acc.lng + c.lng / park.coords.length }),
              { lat: 0, lng: 0 }
            );
            const labelPt = project.toXY(centroid.lat, centroid.lng);
            return (
              <g key={park.id}>
                <polygon
                  points={pts.join(' ')}
                  fill={isDarkTheme ? '#122B24' : '#D5EAD9'}
                  stroke={isDarkTheme ? '#1E4D3E' : '#A9D6B4'}
                  strokeWidth={1.2}
                  rx={8}
                />
                <text
                  x={labelPt.x}
                  y={labelPt.y}
                  textAnchor="middle"
                  fill={isDarkTheme ? '#6EE7B7' : '#166534'}
                  fontSize={10}
                  fontWeight={600}
                  opacity={0.75}
                >
                  {park.name}
                </text>
              </g>
            );
          })}

          {/* Base Street Network */}
          {region.segments.map((seg) => {
            const a = nodeMap[seg.from];
            const b = nodeMap[seg.to];
            if (!a || !b) return null;
            const pa = project.toXY(a.lat, a.lng);
            const pb = project.toXY(b.lat, b.lng);

            let stroke = isDarkTheme ? '#283548' : '#CBD5E1';
            let width = 4.5;

            if (showLightingOverlay || nightSafetyMode) {
              if (seg.lightingScore >= 88) {
                stroke = isDarkTheme ? '#FBBF24' : '#F59E0B';
                width = 5.5;
              } else if (seg.lightingScore >= 72) {
                stroke = isDarkTheme ? '#92702A' : '#FCD34D';
                width = 4.5;
              } else {
                stroke = isDarkTheme ? '#475569' : '#94A3B8';
                width = 3.5;
              }
            }

            return (
              <g key={seg.id}>
                <line
                  x1={pa.x}
                  y1={pa.y}
                  x2={pb.x}
                  y2={pb.y}
                  stroke={isDarkTheme ? '#0F172A' : '#FFFFFF'}
                  strokeWidth={width + 3}
                  strokeLinecap="round"
                />
                <line
                  x1={pa.x}
                  y1={pa.y}
                  x2={pb.x}
                  y2={pb.y}
                  stroke={stroke}
                  strokeWidth={width}
                  strokeLinecap="round"
                  opacity={showLightingOverlay || nightSafetyMode ? 0.65 : 0.9}
                />
                {/* Bike Lane highlight in bike mode */}
                {transportMode === 'bike' && seg.hasBikeLane && (
                  <line
                    x1={pa.x}
                    y1={pa.y}
                    x2={pb.x}
                    y2={pb.y}
                    stroke="#10B981"
                    strokeWidth={1.6}
                    strokeDasharray="4 4"
                    opacity={0.75}
                  />
                )}
                {/* Government Bus Corridor highlight */}
                {(showBusNetwork || transportMode === 'bus') && seg.busLines.length > 0 && (
                  <line
                    x1={pa.x}
                    y1={pa.y}
                    x2={pb.x}
                    y2={pb.y}
                    stroke="#0284C7"
                    strokeWidth={2.2}
                    strokeDasharray="6 4"
                    opacity={0.85}
                  />
                )}
              </g>
            );
          })}

          {/* Unselected Alternative Routes (Clickable) */}
          {unselectedRoutes.map((route) => {
            const pts = route.coordinates.map((c) => {
              const p = project.toXY(c.lat, c.lng);
              return `${p.x},${p.y}`;
            });
            return (
              <polyline
                key={route.id}
                points={pts.join(' ')}
                fill="none"
                stroke={STRATEGY_COLORS[route.strategy] || '#64748B'}
                strokeWidth={5}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray="8 6"
                opacity={0.45}
                className="cursor-pointer hover:opacity-80 transition-opacity"
                onClick={(ev) => {
                  ev.stopPropagation();
                  onSelectRoute(route.id);
                }}
              />
            );
          })}

          {/* Selected Active Route */}
          {selectedRoute && (
            <g>
              <polyline
                points={selectedRoute.coordinates
                  .map((c) => {
                    const p = project.toXY(c.lat, c.lng);
                    return `${p.x},${p.y}`;
                  })
                  .join(' ')}
                fill="none"
                stroke={isDarkTheme ? '#090F1D' : '#FFFFFF'}
                strokeWidth={11}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={0.9}
              />
              <polyline
                points={selectedRoute.coordinates
                  .map((c) => {
                    const p = project.toXY(c.lat, c.lng);
                    return `${p.x},${p.y}`;
                  })
                  .join(' ')}
                fill="none"
                stroke={STRATEGY_COLORS[selectedRoute.strategy] || '#2563EB'}
                strokeWidth={6.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                filter={nightSafetyMode ? 'url(#luminaGlow)' : undefined}
              />
            </g>
          )}

          {/* Road Nodes & Labels */}
          {region.nodes.map((node) => {
            const p = project.toXY(node.lat, node.lng);
            const isOrigin = node.id === originNodeId;
            const isDest = node.id === destinationNodeId;
            const isOnSelected = selectedRoute?.nodeIds.includes(node.id);
            if (isOrigin || isDest) return null;
            return (
              <g key={node.id}>
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={isOnSelected ? 4.5 : 3.2}
                  fill={
                    node.busStop && (showBusNetwork || transportMode === 'bus')
                      ? '#0284C7'
                      : isDarkTheme
                        ? '#94A3B8'
                        : '#475569'
                  }
                  stroke={isDarkTheme ? '#0F172A' : '#FFFFFF'}
                  strokeWidth={1.5}
                />
                {(isOnSelected || node.kind === 'transit_hub') && (
                  <text
                    x={p.x}
                    y={p.y - 9}
                    textAnchor="middle"
                    fontSize={9.5}
                    fontWeight={600}
                    fill={isDarkTheme ? '#E2E8F0' : '#1E293B'}
                    stroke={isDarkTheme ? '#090F1D' : '#EEF2F6'}
                    strokeWidth={3}
                    paintOrder="stroke"
                  >
                    {node.name}
                  </text>
                )}
              </g>
            );
          })}

          {/* Origin & Destination Markers */}
          {originNode && (() => {
            const p = project.toXY(originNode.lat, originNode.lng);
            return (
              <g>
                <circle cx={p.x} cy={p.y} r={11} fill="#0F172A" stroke="#FFFFFF" strokeWidth={3} />
                <circle cx={p.x} cy={p.y} r={4} fill="#38BDF8" />
                <text
                  x={p.x}
                  y={p.y - 16}
                  textAnchor="middle"
                  fontSize={11}
                  fontWeight={700}
                  fill={isDarkTheme ? '#F8FAFC' : '#0F172A'}
                  stroke={isDarkTheme ? '#090F1D' : '#EEF2F6'}
                  strokeWidth={3.5}
                  paintOrder="stroke"
                >
                  Start: {originNode.name}
                </text>
              </g>
            );
          })()}

          {destNode && (() => {
            const p = project.toXY(destNode.lat, destNode.lng);
            return (
              <g>
                <circle cx={p.x} cy={p.y} r={12} fill="#2563EB" stroke="#FFFFFF" strokeWidth={3} />
                <circle cx={p.x} cy={p.y} r={4.5} fill="#FFFFFF" />
                <text
                  x={p.x}
                  y={p.y - 17}
                  textAnchor="middle"
                  fontSize={11}
                  fontWeight={700}
                  fill={isDarkTheme ? '#93C5FD' : '#1D4ED8'}
                  stroke={isDarkTheme ? '#090F1D' : '#EEF2F6'}
                  strokeWidth={3.5}
                  paintOrder="stroke"
                >
                  End: {destNode.name}
                </text>
              </g>
            );
          })()}
        </g>
      </svg>

      {/* Interactive HTML Overlay Pins for Landmarks & Public Reports (crisp Lucide icons) */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {region.landmarks.map((lm) => {
          const p = project.toXY(lm.lat, lm.lng);
          const leftPct = ((VB_W / 2 + pan.x + (p.x - VB_W / 2) * zoomScale) / VB_W) * 100;
          const topPct = ((VB_H / 2 + pan.y + (p.y - VB_H / 2) * zoomScale) / VB_H) * 100;
          if (leftPct < -5 || leftPct > 105 || topPct < -5 || topPct > 105) return null;
          return (
            <button
              key={lm.id}
              type="button"
              onClick={() => setActiveLandmark(activeLandmark?.id === lm.id ? null : lm)}
              style={{ left: `${leftPct}%`, top: `${topPct}%` }}
              title={lm.name}
              className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 flex items-center justify-center w-7 h-7 rounded-lg bg-emerald-600/90 text-white shadow-sm border border-white/80 hover:scale-110 transition-transform"
            >
              {lm.category === 'park' ? <Trees className="w-3.5 h-3.5" /> : <Landmark className="w-3.5 h-3.5" />}
            </button>
          );
        })}

        {regionalReports.map((rep) => {
          const p = project.toXY(rep.lat, rep.lng);
          const leftPct = ((VB_W / 2 + pan.x + (p.x - VB_W / 2) * zoomScale) / VB_W) * 100;
          const topPct = ((VB_H / 2 + pan.y + (p.y - VB_H / 2) * zoomScale) / VB_H) * 100;
          if (leftPct < -5 || leftPct > 105 || topPct < -5 || topPct > 105) return null;

          const colorClass = rep.resolved
            ? 'bg-slate-500 text-white border-white/70 opacity-60'
            : rep.severity === 'positive'
              ? 'bg-emerald-600 text-white border-white'
              : rep.severity === 'hazard'
                ? 'bg-rose-600 text-white border-white'
                : 'bg-amber-500 text-slate-950 border-white';

          return (
            <button
              key={rep.id}
              type="button"
              onClick={() => onSelectReport(rep)}
              style={{ left: `${leftPct}%`, top: `${topPct}%` }}
              title={`${rep.title} (${rep.streetName})`}
              className={`pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 flex items-center justify-center w-8 h-8 rounded-full shadow-md border-2 hover:scale-110 transition-transform ${colorClass}`}
            >
              {rep.category === 'broken_streetlights' ? (
                rep.severity === 'positive' ? (
                  <Lightbulb className="w-4 h-4" />
                ) : (
                  <LightbulbOff className="w-4 h-4" />
                )
              ) : rep.category === 'flooding' ? (
                <Droplets className="w-4 h-4" />
              ) : rep.category === 'accidents' ? (
                <CarFront className="w-4 h-4" />
              ) : rep.category === 'roadblocks' ? (
                <OctagonAlert className="w-4 h-4" />
              ) : rep.category === 'construction' ? (
                <Construction className="w-4 h-4" />
              ) : rep.category === 'potholes' ? (
                <Hammer className="w-4 h-4" />
              ) : rep.severity === 'hazard' ? (
                <ShieldAlert className="w-4 h-4" />
              ) : (
                <AlertTriangle className="w-4 h-4" />
              )}
            </button>
          );
        })}
      </div>

      {/* Landmark Popover */}
      {activeLandmark && (
        <div
          className={`absolute top-4 left-4 z-20 max-w-xs rounded-xl border p-3.5 shadow-lg ${
            isDarkTheme
              ? 'bg-slate-900/95 border-slate-700 text-slate-100'
              : 'bg-white/95 border-slate-200 text-slate-900'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                Scenic Landmark · {activeLandmark.category}
              </div>
              <div className="font-display text-sm font-semibold mt-0.5">{activeLandmark.name}</div>
            </div>
            <button
              type="button"
              onClick={() => setActiveLandmark(null)}
              className="text-xs text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
              Close
            </button>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">
            {activeLandmark.description}
          </p>
        </div>
      )}

      {/* Map Pick Banner */}
      {pickLocationMode && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-20 rounded-xl bg-amber-500 text-slate-950 px-4 py-2 text-xs font-semibold shadow-lg flex items-center gap-2">
          <Crosshair className="w-4 h-4" />
          <span>Click anywhere on the street map to place your community report</span>
        </div>
      )}

      {/* Zoom & Legend Controls */}
      <div className="absolute bottom-4 right-4 z-20 flex flex-col gap-2">
        <div
          className={`flex flex-col rounded-xl border shadow-sm overflow-hidden ${
            isDarkTheme ? 'bg-slate-900/95 border-slate-700' : 'bg-white/95 border-slate-200'
          }`}
        >
          <button
            type="button"
            onClick={() => setZoomScale((z) => Math.min(3.5, Number((z * 1.2).toFixed(2))))}
            aria-label="Zoom in"
            className="p-2.5 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors text-slate-700 dark:text-slate-200 border-b border-slate-200 dark:border-slate-800"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setZoomScale((z) => Math.max(0.75, Number((z * 0.82).toFixed(2))))}
            aria-label="Zoom out"
            className="p-2.5 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors text-slate-700 dark:text-slate-200 border-b border-slate-200 dark:border-slate-800"
          >
            <Minus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={resetView}
            aria-label="Reset map view"
            className="p-2.5 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors text-slate-700 dark:text-slate-200"
          >
            <Crosshair className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Bottom-Left Cartographic Map Key */}
      <div
        className={`absolute bottom-4 left-4 z-20 rounded-xl border px-3.5 py-2.5 text-xs shadow-sm backdrop-blur-sm ${
          isDarkTheme
            ? 'bg-slate-900/90 border-slate-800 text-slate-300'
            : 'bg-white/90 border-slate-200 text-slate-700'
        }`}
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <span className="w-3 h-1 rounded bg-amber-500 inline-block" />
            Night Safety / Lit
          </span>
          <span className="inline-flex items-center gap-1.5 font-medium">
            <span className="w-3 h-1 rounded bg-blue-600 inline-block" />
            Fastest
          </span>
          <span className="inline-flex items-center gap-1.5 font-medium">
            <span className="w-3 h-1 rounded bg-emerald-500 inline-block" />
            Scenic &amp; Parks
          </span>
          {(showBusNetwork || transportMode === 'bus') && (
            <span className="inline-flex items-center gap-1.5 font-medium text-sky-600 dark:text-sky-400">
              <Bus className="w-3.5 h-3.5" />
              {region.transitAgency}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
