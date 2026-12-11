import React, { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { AlertTriangle, Crosshair, Lightbulb, Loader2, LocateFixed, RefreshCw } from 'lucide-react';
import { getCategoryMeta } from '../lib/reportsMeta';
import type {
  ComputedRouteOption,
  LandmarkPOI,
  LatLngPoint,
  OsmLitRoadSegment,
  OsmStreetLampMarker,
  PublicReport,
  RouteLightingOverlayData,
} from '../types/navigation';

export type SelectedLightingFeature =
  | { kind: 'lamp'; lamp: OsmStreetLampMarker }
  | { kind: 'road'; road: OsmLitRoadSegment };

interface WorldwideLeafletMapProps {
  center: LatLngPoint;
  zoom: number;
  routes: ComputedRouteOption[];
  selectedRouteId: string | null;
  onSelectRoute: (routeId: string) => void;
  originPoint: LatLngPoint | null;
  originLabel: string;
  destinationPoint: LatLngPoint | null;
  destinationLabel: string;
  landmarks: LandmarkPOI[];
  reports: PublicReport[];
  nightSafetyMode: boolean;
  showLightingOverlay: boolean;
  onToggleLightingOverlay?: () => void;
  lightingData: RouteLightingOverlayData | null;
  lightingLoading?: boolean;
  onSelectLightingFeature?: (feature: SelectedLightingFeature) => void;
  pickLocationMode: boolean;
  onMapPickLocation: (coords: LatLngPoint, streetName: string) => void;
  onSelectReport: (report: PublicReport) => void;
}

const OSM_STANDARD_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>';

const SELECTED_ROUTE_COLOR = '#F97316';
const ALT_ROUTE_COLORS = ['#38BDF8', '#10B981', '#A855F7', '#EC4899'];

function buildGeoJsonFeature(route: ComputedRouteOption): GeoJSON.Feature<GeoJSON.LineString> | null {
  if (route.geoJson && route.geoJson.type === 'LineString' && route.geoJson.coordinates.length >= 2) {
    return {
      type: 'Feature',
      properties: { id: route.id },
      geometry: route.geoJson,
    };
  }
  if (route.coordinates.length >= 2) {
    return {
      type: 'Feature',
      properties: { id: route.id },
      geometry: {
        type: 'LineString',
        coordinates: route.coordinates.map((c) => [c.lng, c.lat]),
      },
    };
  }
  return null;
}

export const WorldwideLeafletMap: React.FC<WorldwideLeafletMapProps> = ({
  center,
  zoom,
  routes,
  selectedRouteId,
  onSelectRoute,
  originPoint,
  originLabel,
  destinationPoint,
  destinationLabel,
  landmarks,
  reports,
  nightSafetyMode,
  showLightingOverlay,
  onToggleLightingOverlay,
  lightingData,
  lightingLoading,
  onSelectLightingFeature,
  pickLocationMode,
  onMapPickLocation,
  onSelectReport,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const lightingRoadsUnderLayerRef = useRef<L.LayerGroup | null>(null);
  const routesLayerRef = useRef<L.LayerGroup | null>(null);
  const lightingRoadsOverLayerRef = useRef<L.LayerGroup | null>(null);
  const lightingLampsLayerRef = useRef<L.LayerGroup | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const selectedRouteBoundsRef = useRef<L.LatLngBounds | null>(null);

  const [tileLoadError, setTileLoadError] = useState(false);
  const [tileErrorCount, setTileErrorCount] = useState(0);
  const [tileRetryNonce, setTileRetryNonce] = useState(0);
  const loadedTileCountRef = useRef(0);
  const consecutiveTileErrorsRef = useRef(0);

  // Initialize Leaflet Map with OpenStreetMap standard raster tiles (zero API key required)
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [center.lat, center.lng],
      zoom,
      minZoom: 2,
      maxZoom: 19,
      zoomControl: true,
      scrollWheelZoom: true,
      dragging: true,
      touchZoom: true,
      doubleClickZoom: true,
      boxZoom: true,
      keyboard: true,
      worldCopyJump: true,
      attributionControl: true,
    });

    map.attributionControl.setPrefix(false);

    lightingRoadsUnderLayerRef.current = L.layerGroup().addTo(map);
    routesLayerRef.current = L.layerGroup().addTo(map);
    lightingRoadsOverLayerRef.current = L.layerGroup().addTo(map);
    lightingLampsLayerRef.current = L.layerGroup().addTo(map);
    markersLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    // Ensure Leaflet recalculates viewport dimensions smoothly on container resize
    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    resizeObserver.observe(containerRef.current);

    // One initial invalidation on next frame prevents blank/partial tile strips in flex layouts
    const rafId = requestAnimationFrame(() => {
      map.invalidateSize({ animate: false });
    });

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      lightingRoadsUnderLayerRef.current = null;
      routesLayerRef.current = null;
      lightingRoadsOverLayerRef.current = null;
      lightingLampsLayerRef.current = null;
      markersLayerRef.current = null;
      selectedRouteBoundsRef.current = null;
    };
  }, []);

  // Attach OpenStreetMap Standard Raster Tile Layer (https://tile.openstreetmap.org/{z}/{x}/{y}.png)
  // with tile error detection and retry recovery
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
      tileLayerRef.current = null;
    }

    loadedTileCountRef.current = 0;
    consecutiveTileErrorsRef.current = 0;
    setTileLoadError(false);
    setTileErrorCount(0);

    const tileLayer = L.tileLayer(OSM_STANDARD_TILE_URL, {
      attribution: OSM_ATTRIBUTION,
      maxZoom: 19,
      maxNativeZoom: 19,
      crossOrigin: true,
      keepBuffer: 2,
    });

    const handleTileLoad = () => {
      loadedTileCountRef.current += 1;
      consecutiveTileErrorsRef.current = 0;
      setTileLoadError(false);
    };

    const handleTileError = () => {
      consecutiveTileErrorsRef.current += 1;
      setTileErrorCount((c) => c + 1);
      // Show error banner if multiple tiles fail before any succeed, or on sustained tile failures
      if (
        (loadedTileCountRef.current === 0 && consecutiveTileErrorsRef.current >= 2) ||
        consecutiveTileErrorsRef.current >= 4
      ) {
        setTileLoadError(true);
      }
    };

    tileLayer.on('tileload', handleTileLoad);
    tileLayer.on('tileerror', handleTileError);
    tileLayer.addTo(map);
    tileLayerRef.current = tileLayer;

    return () => {
      tileLayer.off('tileload', handleTileLoad);
      tileLayer.off('tileerror', handleTileError);
      if (map.hasLayer(tileLayer)) {
        map.removeLayer(tileLayer);
      }
    };
  }, [tileRetryNonce]);

  const handleRetryTiles = useCallback(() => {
    setTileLoadError(false);
    setTileErrorCount(0);
    setTileRetryNonce((n) => n + 1);
  }, []);

  const handleCenterOnRoute = useCallback(() => {
    const map = mapRef.current;
    const bounds = selectedRouteBoundsRef.current;
    if (!map) return;
    map.invalidateSize({ animate: false });
    if (bounds && bounds.isValid()) {
      map.fitBounds(bounds, { padding: [56, 56], maxZoom: 16, animate: true });
    } else if (originPoint && destinationPoint) {
      const b = L.latLngBounds(
        [originPoint.lat, originPoint.lng],
        [destinationPoint.lat, destinationPoint.lng]
      );
      if (b.isValid()) {
        map.fitBounds(b, { padding: [64, 64], maxZoom: 15, animate: true });
      }
    }
  }, [originPoint, destinationPoint]);

  // Recenter or fit bounds cleanly when endpoints update and no route is currently drawn
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (routes.length > 0) return;

    selectedRouteBoundsRef.current = null;

    if (originPoint && destinationPoint) {
      const sameSpot =
        Math.abs(originPoint.lat - destinationPoint.lat) < 0.0005 &&
        Math.abs(originPoint.lng - destinationPoint.lng) < 0.0005;
      if (!sameSpot) {
        const bounds = L.latLngBounds(
          [originPoint.lat, originPoint.lng],
          [destinationPoint.lat, destinationPoint.lng]
        );
        if (bounds.isValid()) {
          map.fitBounds(bounds, { padding: [64, 64], maxZoom: 15, animate: true });
          return;
        }
      }
    }
    const focus = originPoint || destinationPoint || center;
    map.setView([focus.lat, focus.lng], zoom, { animate: true });
  }, [
    center.lat,
    center.lng,
    zoom,
    originPoint?.lat,
    originPoint?.lng,
    destinationPoint?.lat,
    destinationPoint?.lng,
    routes.length,
  ]);

  // Handle Pick Location on Map clicks
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const container = map.getContainer();
    container.style.cursor = pickLocationMode ? 'crosshair' : '';

    if (!pickLocationMode) return;

    const handleClick = async (ev: L.LeafletMouseEvent) => {
      const lat = ev.latlng.lat;
      const lng = ev.latlng.lng;
      let streetName = `Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
      try {
        const res = await fetch(`/api/geocode/reverse?lat=${lat}&lng=${lng}`);
        if (res.ok) {
          const info = (await res.json()) as { streetName?: string };
          if (info.streetName) streetName = info.streetName;
        }
      } catch {
        // Keep coordinate label
      }
      onMapPickLocation({ lat, lng }, streetName);
    };

    map.on('click', handleClick);
    return () => {
      map.off('click', handleClick);
      container.style.cursor = '';
    };
  }, [pickLocationMode, onMapPickLocation]);

  // Render GeoJSON Routes (selected in orange, alternatives in distinct colors) and fit bounds
  useEffect(() => {
    const map = mapRef.current;
    const layer = routesLayerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    if (routes.length === 0) {
      if (originPoint && destinationPoint) {
        L.polyline(
          [
            [originPoint.lat, originPoint.lng],
            [destinationPoint.lat, destinationPoint.lng],
          ],
          {
            color: SELECTED_ROUTE_COLOR,
            weight: 2.5,
            opacity: 0.55,
            dashArray: '6 8',
          }
        ).addTo(layer);
      }
      return;
    }

    const selected = routes.find((r) => r.id === selectedRouteId) || routes[0];
    let altColorIdx = 0;

    // Draw unselected alternative routes first in distinct colors
    for (const r of routes) {
      if (r.id === selected?.id) continue;
      const feature = buildGeoJsonFeature(r);
      if (!feature) continue;
      const altColor = ALT_ROUTE_COLORS[altColorIdx % ALT_ROUTE_COLORS.length];
      altColorIdx++;

      const altLayer = L.geoJSON(feature, {
        style: {
          color: altColor,
          weight: 5,
          opacity: 0.72,
        },
      });

      const kmStr = `${(r.distanceMeters / 1000).toFixed(2)} km`;
      altLayer.bindTooltip(`${r.title} · ${r.durationMinutes} min · ${kmStr}`, {
        sticky: true,
      });
      altLayer.on('click', () => onSelectRoute(r.id));
      altLayer.addTo(layer);
    }

    // Draw selected route on top in orange with crisp dark-navy casing halo for high contrast on OSM raster tiles
    if (selected) {
      const selectedFeature = buildGeoJsonFeature(selected);
      if (selectedFeature) {
        L.geoJSON(selectedFeature, {
          style: {
            color: '#0F172A',
            weight: 10,
            opacity: 0.88,
          },
        }).addTo(layer);

        const activeGeoLayer = L.geoJSON(selectedFeature, {
          style: {
            color: SELECTED_ROUTE_COLOR,
            weight: 6,
            opacity: 0.98,
          },
        }).addTo(layer);

        const kmStr = `${(selected.distanceMeters / 1000).toFixed(2)} km`;
        activeGeoLayer.bindTooltip(
          `${selected.title} · ${selected.durationMinutes} min · ${kmStr}`,
          { sticky: true }
        );

        const bounds = activeGeoLayer.getBounds();
        if (bounds.isValid()) {
          selectedRouteBoundsRef.current = bounds;
          map.invalidateSize({ animate: false });
          map.fitBounds(bounds, { padding: [56, 56], maxZoom: 16, animate: true });
        }
      }
    }
  }, [
    routes,
    selectedRouteId,
    nightSafetyMode,
    onSelectRoute,
    originPoint?.lat,
    originPoint?.lng,
    destinationPoint?.lat,
    destinationPoint?.lng,
  ]);

  // Render Overpass API Streetlight Markers (highway=street_lamp) & Illuminated/Unlit Road Segments (lit=yes|24/7|no)
  useEffect(() => {
    const underLayer = lightingRoadsUnderLayerRef.current;
    const overLayer = lightingRoadsOverLayerRef.current;
    const lampsLayer = lightingLampsLayerRef.current;
    if (!underLayer || !overLayer || !lampsLayer) return;

    underLayer.clearLayers();
    overLayer.clearLayers();
    lampsLayer.clearLayers();

    if (!showLightingOverlay || !lightingData || lightingData.status !== 'ok') {
      return;
    }

    // 1. Road segments tagged lit=yes, lit=24/7, or lit=no
    for (const seg of lightingData.roadSegments) {
      if (seg.coordinates.length < 2) continue;
      const latLngs: [number, number][] = seg.coordinates.map((c) => [c.lat, c.lng]);

      const roadLabel = seg.name ? `${seg.name} (${seg.highway})` : `OSM ${seg.highway}`;
      const tagBadge =
        seg.litTag === '24/7'
          ? 'lit=24/7 (Continuously illuminated · Mapped)'
          : seg.litTag === 'yes'
            ? 'lit=yes (Illuminated road · Mapped)'
            : 'lit=no (Mapped unlit road)';

      if (seg.litTag === '24/7') {
        // Wide golden-cyan halo underneath route + crisp clickable road segment
        const halo = L.polyline(latLngs, {
          color: '#FEF08A',
          weight: 13,
          opacity: nightSafetyMode ? 0.52 : 0.65,
          lineCap: 'round',
        });
        halo.bindTooltip(`${roadLabel} · ${tagBadge}`, { sticky: true });
        halo.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          onSelectLightingFeature?.({ kind: 'road', road: seg });
        });
        halo.addTo(underLayer);

        const accent = L.polyline(latLngs, {
          color: '#22D3EE',
          weight: 3,
          opacity: 0.9,
          dashArray: '10 6',
        });
        accent.bindTooltip(`${roadLabel} · ${tagBadge}`, { sticky: true });
        accent.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          onSelectLightingFeature?.({ kind: 'road', road: seg });
        });
        accent.addTo(overLayer);
      } else if (seg.litTag === 'yes') {
        // Warm amber-yellow corridor halo framing illuminated roads
        const litLine = L.polyline(latLngs, {
          color: '#FACC15',
          weight: 12,
          opacity: nightSafetyMode ? 0.42 : 0.55,
          lineCap: 'round',
        });
        litLine.bindTooltip(`${roadLabel} · ${tagBadge}`, { sticky: true });
        litLine.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          onSelectLightingFeature?.({ kind: 'road', road: seg });
        });
        litLine.addTo(underLayer);
      } else {
        // Distinct dashed rose-slate overlay for lit=no (visible even along selected orange route)
        const unlitUnder = L.polyline(latLngs, {
          color: '#9F1239',
          weight: 11,
          opacity: 0.45,
          dashArray: '8 6',
        });
        unlitUnder.addTo(underLayer);

        const unlitOver = L.polyline(latLngs, {
          color: '#FB7185',
          weight: 3.5,
          opacity: 0.95,
          dashArray: '6 7',
        });
        unlitOver.bindTooltip(`${roadLabel} · ${tagBadge}`, { sticky: true });
        unlitOver.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          onSelectLightingFeature?.({ kind: 'road', road: seg });
        });
        unlitOver.addTo(overLayer);
      }
    }

    // 2. Individual mapped streetlights (highway=street_lamp) rendered distinctly from road lit=* lines
    for (const lamp of lightingData.lamps) {
      const marker = L.circleMarker([lamp.lat, lamp.lng], {
        radius: 5.5,
        color: nightSafetyMode ? '#0F172A' : '#78350F',
        weight: 1.75,
        fillColor: '#FDE047',
        fillOpacity: 0.96,
      });

      marker.bindTooltip(
        `Mapped Streetlight (OSM node/${lamp.osmId}) · Click for source & metadata`,
        { direction: 'top' }
      );
      marker.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        onSelectLightingFeature?.({ kind: 'lamp', lamp });
      });
      marker.addTo(lampsLayer);
    }
  }, [showLightingOverlay, lightingData, nightSafetyMode, onSelectLightingFeature]);

  // Render Origin, Destination, Landmarks, and Public Reports
  useEffect(() => {
    const layer = markersLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    if (originPoint) {
      const icon = L.divIcon({
        className: '',
        html: `<div style="background:#0F172A;color:#FFFFFF;border:2px solid #FFFFFF;border-radius:9999px;padding:3px 9px;font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.35);">Start</div>`,
        iconSize: [48, 24],
        iconAnchor: [24, 12],
      });
      L.marker([originPoint.lat, originPoint.lng], { icon })
        .bindTooltip(originLabel, { direction: 'top' })
        .addTo(layer);
    }

    if (destinationPoint) {
      const icon = L.divIcon({
        className: '',
        html: `<div style="background:#F97316;color:#FFFFFF;border:2px solid #FFFFFF;border-radius:9999px;padding:3px 9px;font-size:11px;font-weight:700;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.35);">End</div>`,
        iconSize: [44, 24],
        iconAnchor: [22, 12],
      });
      L.marker([destinationPoint.lat, destinationPoint.lng], { icon })
        .bindTooltip(destinationLabel, { direction: 'top' })
        .addTo(layer);
    }

    for (const lm of landmarks) {
      const icon = L.divIcon({
        className: '',
        html: `<div style="width:22px;height:22px;border-radius:6px;background:#059669;color:#FFFFFF;border:1.5px solid #FFFFFF;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;box-shadow:0 2px 4px rgba(0,0,0,0.25);">P</div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });
      L.marker([lm.lat, lm.lng], { icon })
        .bindPopup(`<strong>${lm.name}</strong><br/><span style="font-size:12px;">${lm.description}</span>`)
        .addTo(layer);
    }

    for (const rep of reports) {
      const catMeta = getCategoryMeta(rep.category);
      const bg = rep.resolved
        ? '#64748B'
        : rep.verificationStatus === 'expired'
          ? '#475569'
          : rep.severity === 'positive'
            ? '#059669'
            : catMeta.colorHex;
      const verifiedRing =
        !rep.resolved && rep.verificationStatus === 'verified' ? '#FDE68A' : '#FFFFFF';
      const icon = L.divIcon({
        className: '',
        html: `<div style="width:26px;height:26px;border-radius:9999px;background:${bg};color:#FFFFFF;border:2px solid ${verifiedRing};display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:800;box-shadow:0 2px 6px rgba(0,0,0,0.35);">${catMeta.glyph}</div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      });
      const marker = L.marker([rep.lat, rep.lng], { icon });
      const statusText =
        rep.category === 'broken_streetlights' && rep.resolved
          ? 'REPAIRED'
          : rep.verificationStatus === 'verified'
            ? 'COMMUNITY CONFIRMED'
            : rep.verificationStatus.toUpperCase();
      marker.bindTooltip(`${catMeta.label} · ${statusText} · ${rep.title}`, {
        direction: 'top',
      });
      marker.on('click', () => onSelectReport(rep));
      marker.addTo(layer);
    }
  }, [originPoint, originLabel, destinationPoint, destinationLabel, landmarks, reports, onSelectReport]);

  return (
    <div className="relative w-full h-full bg-[#0b1120]">
      <div ref={containerRef} className="w-full h-full z-0" />

      {/* Center on Selected Route quick control (below Leaflet zoom buttons) */}
      {(routes.length > 0 || (originPoint && destinationPoint)) && (
        <button
          type="button"
          onClick={handleCenterOnRoute}
          title="Center map on selected route"
          className="absolute top-[96px] left-[10px] z-[450] flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/95 px-2.5 py-2 text-xs font-semibold text-slate-100 shadow-lg hover:bg-orange-500 hover:border-orange-400 hover:text-slate-950 transition-colors"
        >
          <LocateFixed className="w-4 h-4 shrink-0" />
          <span className="hidden sm:inline">Center Route</span>
        </button>
      )}

      {/* Map Tile Load Error State */}
      {tileLoadError && (
        <div
          role="alert"
          className="absolute top-4 left-1/2 -translate-x-1/2 z-[520] max-w-md w-[calc(100%-2rem)] rounded-xl border border-orange-500/60 bg-slate-900/95 px-4 py-3 text-slate-100 shadow-2xl backdrop-blur-sm"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-orange-400 shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <div className="text-xs font-bold text-white">
                OpenStreetMap map tiles could not load
              </div>
              <p className="text-[11px] text-slate-300 mt-0.5 leading-snug">
                Unable to fetch raster tiles from tile.openstreetmap.org ({tileErrorCount} tile
                {tileErrorCount === 1 ? '' : 's'} failed). Check your internet connection or retry;
                route geometry and markers remain active.
              </p>
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleRetryTiles}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-orange-500 px-3 py-1 text-[11px] font-semibold text-slate-950 hover:bg-orange-400 transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry Map Tiles</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTileLoadError(false)}
                  className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:text-white transition-colors"
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {pickLocationMode && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-[500] rounded-xl bg-amber-500 text-slate-950 px-4 py-2 text-xs font-semibold shadow-lg flex items-center gap-2">
          <Crosshair className="w-4 h-4" />
          <span>Click anywhere on the map to place your community report</span>
        </div>
      )}

      {/* Compact Map Key & Lighting Overlay Toggle */}
      <div
        className={`absolute bottom-4 left-4 z-[400] max-w-2xl rounded-xl border px-3.5 py-2 text-xs shadow-lg backdrop-blur-sm space-y-1.5 ${
          nightSafetyMode
            ? 'bg-slate-900/94 border-slate-700/90 text-slate-200'
            : 'bg-slate-900/92 border-slate-700/80 text-slate-200'
        }`}
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-1.5 font-medium text-white">
            <span className="w-3.5 h-1 rounded bg-orange-500 inline-block" />
            Selected Route
          </span>
          <span className="inline-flex items-center gap-1.5 font-medium">
            <span className="w-2.5 h-1 rounded bg-sky-400 inline-block" />
            <span className="w-2.5 h-1 rounded bg-emerald-500 inline-block" />
            Alternatives
          </span>
          {onToggleLightingOverlay && (
            <button
              type="button"
              onClick={onToggleLightingOverlay}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                showLightingOverlay
                  ? 'border-orange-400/70 bg-orange-500/20 text-orange-300'
                  : 'border-slate-700 text-slate-300 hover:text-white'
              }`}
            >
              {lightingLoading ? (
                <Loader2 className="w-3 h-3 animate-spin text-orange-400" />
              ) : (
                <Lightbulb className="w-3 h-3 text-orange-400" />
              )}
              <span>Lighting Overlay: {showLightingOverlay ? 'On' : 'Off'}</span>
            </button>
          )}
          <a
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noopener noreferrer"
            className="text-slate-300 hover:text-orange-300 transition-colors"
          >
            © OpenStreetMap contributors
          </a>
        </div>

        {showLightingOverlay && (
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 pt-1 border-t border-slate-800 text-[11px]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-yellow-300 border border-slate-900 inline-block" />
              <span>Streetlight (street_lamp)</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3.5 h-1.5 rounded bg-yellow-400/80 inline-block" />
              <span>lit=yes</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3.5 h-1.5 rounded bg-cyan-400 border border-yellow-200 inline-block" />
              <span>lit=24/7</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3.5 h-0.5 border-t-2 border-dashed border-rose-400 inline-block" />
              <span>lit=no</span>
            </span>
            <span className="text-slate-400">
              Click any lamp or road line for OSM source &amp; timestamp
            </span>
          </div>
        )}
      </div>
    </div>
  );
};


