import { activeGeocodingProvider, type ReverseGeocodeResult } from './serverGeocoding.ts';
import { activeRoutingProvider } from './serverRouting.ts';
import {
  assessWorldwideRouteSafety,
  fetchCorridorOsmData,
  fetchOpenMeteoVisibility,
} from './serverSafety.ts';
import { haversineMeters } from './src/data/regions.ts';
import type {
  CityRegion,
  ComputedRouteOption,
  LandmarkPOI,
  OfflineRegionPack,
  PublicReport,
  RoadNode,
  RoadSegment,
  RouteCriteria,
  RouteStep,
  TransportMode,
  WorldwidePlace,
} from './src/types/navigation.ts';

export { activeGeocodingProvider, activeRoutingProvider };

export async function searchWorldwidePlaces(query: string): Promise<WorldwidePlace[]> {
  return activeGeocodingProvider.searchPlaces(query);
}

export async function reverseGeocodeWorldwide(
  lat: number,
  lng: number
): Promise<ReverseGeocodeResult> {
  return activeGeocodingProvider.reverseGeocode(lat, lng);
}

export async function computeWorldwideRoutes(params: {
  origin: WorldwidePlace;
  destination: WorldwidePlace;
  mode: TransportMode;
  nightSafetyMode: boolean;
  preferredCriteria: RouteCriteria;
  reports: PublicReport[];
}): Promise<{
  routes: ComputedRouteOption[];
  discoveredLandmarks: LandmarkPOI[];
  notice?: string;
  provider: string;
  attribution: string;
  supportsLiveTraffic: boolean;
}> {
  const { origin, destination, mode, nightSafetyMode, preferredCriteria, reports } = params;

  const straightKm = Math.round(
    haversineMeters(origin.lat, origin.lng, destination.lat, destination.lng) / 1000
  );

  // Skip road routing for transcontinental/interoceanic pairs where no continuous driving road exists
  if (straightKm > 3500) {
    return {
      routes: [],
      discoveredLandmarks: [],
      notice: `Origin (${origin.name}${origin.country ? `, ${origin.country}` : ''}) and destination (${destination.name}${destination.country ? `, ${destination.country}` : ''}) are ${straightKm.toLocaleString()} km apart across regions/oceans. Both coordinates are saved on the map; select endpoints connected by a drivable road network to generate OSRM driving routes.`,
      provider: activeRoutingProvider.name,
      attribution: activeRoutingProvider.attribution,
      supportsLiveTraffic: activeRoutingProvider.supportsLiveTraffic,
    };
  }

  const rawRoutes = await activeRoutingProvider.fetchDrivingRoutes(origin, destination);

  if (rawRoutes.length === 0) {
    return {
      routes: [],
      discoveredLandmarks: [],
      notice: `OSRM found no drivable route connecting ${origin.name} and ${destination.name} (${straightKm.toLocaleString()} km apart). Both locations and coordinates remain pinned on the map.`,
      provider: activeRoutingProvider.name,
      attribution: activeRoutingProvider.attribution,
      supportsLiveTraffic: activeRoutingProvider.supportsLiveTraffic,
    };
  }

  const routeCoordsList = rawRoutes.map((raw) => ({
    coordinates: raw.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })),
  }));

  const midLat = (origin.lat + destination.lat) / 2;
  const midLng = (origin.lng + destination.lng) / 2;

  const [osmSnapshot, visibilitySnapshot] = await Promise.all([
    fetchCorridorOsmData(routeCoordsList),
    fetchOpenMeteoVisibility(midLat, midLng),
  ]);

  const computedRoutes: ComputedRouteOption[] = rawRoutes.map((raw, idx) => {
    const coords = routeCoordsList[idx].coordinates;
    const durationMinutes = Math.max(1, Math.round(raw.durationSeconds / 60));

    const assessed = assessWorldwideRouteSafety({
      coordinates: coords,
      distanceMeters: raw.distanceMeters,
      osm: osmSnapshot,
      visibility: visibilitySnapshot,
      reports,
    });

    const greenInd = assessed.safetyAssessment.indicators.find((i) => i.id === 'green_spaces');

    const steps: RouteStep[] = raw.steps.slice(0, 120).map((st) => ({
      instruction: st.instruction,
      streetName: st.streetName,
      distanceMeters: st.distanceMeters,
      durationMinutes: Math.max(0, Math.round(st.durationSeconds / 60)),
      durationSeconds: Math.max(0, Math.round(st.durationSeconds)),
      lightingScore: assessed.lightingNumeric,
      crowdScore: null,
      busLine: mode === 'bus' ? assessed.busLinesUsed[0] : undefined,
    }));

    const isPrimary = idx === 0;
    const strategy: RouteCriteria = isPrimary ? 'fastest' : 'balanced';

    return {
      id: `osrm-driving-${idx}-${Math.round(raw.distanceMeters)}`,
      strategy,
      title: isPrimary
        ? `Driving Route 1 — via ${raw.summary}`
        : `Alternative ${idx} — via ${raw.summary}`,
      subtitle: isPrimary
        ? 'Primary OSRM driving route (base road speeds, no live traffic)'
        : 'Alternative OSRM driving corridor (base road speeds, no live traffic)',
      routeSummary: raw.summary,
      nodeIds: [],
      coordinates: coords,
      geoJson: raw.geometry,
      distanceMeters: Math.round(raw.distanceMeters),
      durationMinutes,
      durationSeconds: Math.round(raw.durationSeconds),
      avgLightingScore: assessed.lightingNumeric,
      avgCrowdScore: null,
      avgCongestionScore: null,
      avgScenicScore: greenInd?.numericValue ?? null,
      greeneryPct: greenInd?.numericValue ?? null,
      landmarksPassed: assessed.landmarksPassed,
      busLinesUsed: mode === 'bus' ? assessed.busLinesUsed : [],
      activeHazardCount: assessed.activeHazardCount,
      hazardAvoidedCount: assessed.hazardAvoidedCount,
      steps,
      source: 'osrm_worldwide',
      lightingSource: assessed.lightingSource,
      trafficCrowdSource: 'none_osrm_no_live_traffic',
      hasLiveTraffic: activeRoutingProvider.supportsLiveTraffic,
      osmLitCoveragePct: assessed.osmLitCoveragePct,
      safetyAssessment: assessed.safetyAssessment,
    };
  });

  // Rank routes transparently when Night Safety Mode or Scenic criteria is active
  if (nightSafetyMode || preferredCriteria === 'night_safety') {
    computedRoutes.sort((a, b) => {
      const rankA = a.safetyAssessment.rankingScore ?? -1;
      const rankB = b.safetyAssessment.rankingScore ?? -1;
      if (rankB !== rankA) return rankB - rankA;
      if (a.activeHazardCount !== b.activeHazardCount) {
        return a.activeHazardCount - b.activeHazardCount;
      }
      return a.durationMinutes - b.durationMinutes;
    });
  } else if (preferredCriteria === 'scenic') {
    computedRoutes.sort((a, b) => (b.greeneryPct ?? -1) - (a.greeneryPct ?? -1));
  }

  const discoveredLandmarks: LandmarkPOI[] = osmSnapshot.landmarks
    .slice(0, 10)
    .map((p, idx) => ({
      id: `osm-lm-${idx}`,
      name: p.name,
      category: p.kind === 'park' ? 'park' : 'architecture',
      lat: p.lat,
      lng: p.lng,
      description: 'OpenStreetMap mapped point of interest along corridor.',
    }));

  return {
    routes: computedRoutes,
    discoveredLandmarks,
    provider: activeRoutingProvider.name,
    attribution: activeRoutingProvider.attribution,
    supportsLiveTraffic: activeRoutingProvider.supportsLiveTraffic,
  };
}

export async function buildWorldwideOfflinePack(
  lat: number,
  lng: number,
  name: string,
  regionalReports: PublicReport[]
): Promise<OfflineRegionPack> {
  const delta = 0.012;
  const bounds = {
    north: lat + delta,
    south: lat - delta,
    east: lng + delta,
    west: lng - delta,
  };
  const regionId = `world-${lat.toFixed(3)}-${lng.toFixed(3)}`;

  const ql = `
[out:json][timeout:6];
(
  way["highway"~"primary|secondary|tertiary|residential|pedestrian|cycleway"]["name"](${bounds.south.toFixed(5)},${bounds.west.toFixed(5)},${bounds.north.toFixed(5)},${bounds.east.toFixed(5)});
  node["leisure"="park"]["name"](${bounds.south.toFixed(5)},${bounds.west.toFixed(5)},${bounds.north.toFixed(5)},${bounds.east.toFixed(5)});
  node["highway"="bus_stop"]["name"](${bounds.south.toFixed(5)},${bounds.west.toFixed(5)},${bounds.north.toFixed(5)},${bounds.east.toFixed(5)});
);
out body 120;
>;
out skel qt;
`;

  const nodes: RoadNode[] = [];
  const segments: RoadSegment[] = [];
  const landmarks: LandmarkPOI[] = [];

  try {
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'StreetSmartNavigation/1.0',
      },
      body: `data=${encodeURIComponent(ql)}`,
      signal: AbortSignal.timeout(6500),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        remark?: string;
        elements?: Array<{
          type: string;
          id: number;
          lat?: number;
          lon?: number;
          nodes?: number[];
          tags?: Record<string, string>;
        }>;
      };
      const hasRemarkError =
        typeof data.remark === 'string' &&
        /runtime error|timed out|timeout|out of memory|memory limit/i.test(data.remark);
      const osmNodes: Record<number, { lat: number; lng: number; tags?: Record<string, string> }> = {};
      for (const el of hasRemarkError ? [] : data.elements || []) {
        if (el.type === 'node' && typeof el.lat === 'number' && typeof el.lon === 'number') {
          osmNodes[el.id] = { lat: el.lat, lng: el.lon, tags: el.tags };
          if (el.tags?.leisure === 'park' && el.tags?.name) {
            landmarks.push({
              id: `wlm-${el.id}`,
              name: el.tags.name,
              category: 'park',
              lat: el.lat,
              lng: el.lon,
              description: 'Cached OpenStreetMap park.',
            });
          }
        }
      }

      const addedNodeIds = new Set<string>();
      for (const el of data.elements || []) {
        if (el.type !== 'way' || !el.nodes || el.nodes.length < 2 || !el.tags?.name) continue;
        const first = osmNodes[el.nodes[0]];
        const last = osmNodes[el.nodes[el.nodes.length - 1]];
        if (!first || !last) continue;

        const idA = `wn-${el.nodes[0]}`;
        const idB = `wn-${el.nodes[el.nodes.length - 1]}`;
        if (!addedNodeIds.has(idA)) {
          addedNodeIds.add(idA);
          nodes.push({
            id: idA,
            name: `${el.tags.name} North/West`,
            lat: first.lat,
            lng: first.lng,
            kind: 'intersection',
          });
        }
        if (!addedNodeIds.has(idB)) {
          addedNodeIds.add(idB);
          nodes.push({
            id: idB,
            name: `${el.tags.name} South/East`,
            lat: last.lat,
            lng: last.lng,
            kind: 'intersection',
          });
        }
        const isLit = el.tags.lit ? el.tags.lit !== 'no' : el.tags.highway === 'primary' || el.tags.highway === 'secondary';
        segments.push({
          id: `ws-${el.id}`,
          from: idA,
          to: idB,
          streetName: el.tags.name,
          lightingScore: isLit ? 84 : 58,
          crowdAvailability: 60,
          congestionLevel: el.tags.highway === 'primary' ? 58 : 34,
          scenicScore: el.tags.highway === 'pedestrian' || el.tags.highway === 'cycleway' ? 78 : 50,
          greeneryPct: 35,
          hasBikeLane: el.tags.highway === 'cycleway' || Boolean(el.tags.cycleway),
          isPedestrianFriendly: el.tags.highway !== 'primary',
          busLines: [],
          landmarksNearby: [],
          lengthMeters: haversineMeters(first.lat, first.lng, last.lat, last.lng),
        });
        if (nodes.length >= 24) break;
      }
    }
  } catch {
    // Fallback below if Overpass times out
  }

  // Ensure connectivity fallback if Overpass returned sparse nodes
  if (nodes.length < 4) {
    const offsets = [
      { id: `${regionId}-c`, name: `${name} Center`, dLat: 0, dLng: 0 },
      { id: `${regionId}-n`, name: `${name} North`, dLat: 0.006, dLng: 0.001 },
      { id: `${regionId}-e`, name: `${name} East`, dLat: 0.001, dLng: 0.007 },
      { id: `${regionId}-s`, name: `${name} South`, dLat: -0.006, dLng: -0.001 },
      { id: `${regionId}-w`, name: `${name} West`, dLat: -0.001, dLng: -0.007 },
    ];
    for (const o of offsets) {
      nodes.push({
        id: o.id,
        name: o.name,
        lat: lat + o.dLat,
        lng: lng + o.dLng,
        kind: 'intersection',
      });
    }
    const pairs = [
      [0, 1],
      [0, 2],
      [0, 3],
      [0, 4],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 1],
    ];
    pairs.forEach(([i, j], idx) => {
      segments.push({
        id: `${regionId}-seg-${idx}`,
        from: nodes[i].id,
        to: nodes[j].id,
        streetName: `${name} Corridor ${idx + 1}`,
        lightingScore: 72,
        crowdAvailability: 60,
        congestionLevel: 40,
        scenicScore: 55,
        greeneryPct: 30,
        hasBikeLane: true,
        isPedestrianFriendly: true,
        busLines: [],
        landmarksNearby: [],
        lengthMeters: haversineMeters(nodes[i].lat, nodes[i].lng, nodes[j].lat, nodes[j].lng),
      });
    });
  }

  const region: CityRegion = {
    id: regionId,
    name,
    country: 'Worldwide Area',
    subtitle: `Cached OSM sector (${lat.toFixed(3)}, ${lng.toFixed(3)})`,
    center: { lat, lng },
    zoom: 14,
    bounds,
    packageSizeMb: Math.max(2.4, Number(((segments.length * 0.18) + 2.1).toFixed(1))),
    version: 'OSM Live Pack',
    transitAgency: 'Local Municipal Transit (OSM)',
    isDynamicWorldwide: true,
    nodes,
    segments,
    parks: [],
    waterPolygons: [],
    landmarks,
    busLines: [],
  };

  return {
    region,
    reports: regionalReports,
    downloadedAt: new Date().toISOString(),
    sizeBytes: Math.round(region.packageSizeMb * 1024 * 1024),
  };
}
