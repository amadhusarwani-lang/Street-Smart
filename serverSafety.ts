import { haversineMeters } from './src/data/regions.ts';
import { isReportExpired } from './src/lib/reportsMeta.ts';
import { buildSafetyAssessment, SAFETY_WEIGHTS } from './src/lib/safetyScoring.ts';
import type {
  IndicatorConfidence,
  LatLngPoint,
  PublicReport,
  SafetyAssessment,
  SafetyIndicator,
} from './src/types/navigation.ts';

export interface OsmRoadWay {
  id: number;
  lat: number;
  lng: number;
  points: LatLngPoint[];
  highway: string;
  lit?: string;
  sidewalk?: string;
  footway?: string;
  name?: string;
  timestamp?: string;
}

export interface OsmPointFeature {
  id: number;
  lat: number;
  lng: number;
  name?: string;
  kind?: string;
  timestamp?: string;
}

export interface OsmSampleBox {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

export interface CorridorOsmSnapshot {
  fetchedAt: string;
  boxesAttempted: number;
  boxesSucceeded: number;
  sampleBoxes: OsmSampleBox[];
  latestElementTimestamp: string | null;
  roads: OsmRoadWay[];
  streetLamps: OsmPointFeature[];
  crossings: OsmPointFeature[];
  greenSpaces: OsmPointFeature[];
  landmarks: Array<{ name: string; lat: number; lng: number; kind: 'park' | 'landmark' }>;
  busStops: Array<{ name: string; lat: number; lng: number }>;
}

export interface AtmosphericVisibilitySnapshot {
  available: boolean;
  visibilityMeters: number | null;
  isDay: boolean | null;
  cloudCoverPct: number | null;
  observedAt: string | null;
  source: string;
  error?: string;
}

interface OsmMapResponse {
  elements?: Array<{
    type: 'node' | 'way' | 'relation';
    id: number;
    lat?: number;
    lon?: number;
    nodes?: number[];
    tags?: Record<string, string>;
    timestamp?: string;
  }>;
}

const osmBoxCache = new Map<string, { expiresAt: number; elements: OsmMapResponse['elements'] }>();
const visibilityCache = new Map<string, { expiresAt: number; data: AtmosphericVisibilitySnapshot }>();

const TEN_MIN_MS = 10 * 60 * 1000;
const OSM_BOX_HALF_DEG = 0.0020; // ~220m radius around sample coordinate

function pointToSegmentMeters(p: LatLngPoint, a: LatLngPoint, b: LatLngPoint): number {
  const cosLat = Math.cos(((a.lat + b.lat) * 0.5 * Math.PI) / 180);
  const mPerDegLat = 111_320;
  const mPerDegLng = 111_320 * cosLat;

  const bx = (b.lng - a.lng) * mPerDegLng;
  const by = (b.lat - a.lat) * mPerDegLat;
  const px = (p.lng - a.lng) * mPerDegLng;
  const py = (p.lat - a.lat) * mPerDegLat;

  const lenSq = bx * bx + by * by;
  if (lenSq <= 1e-6) {
    return Math.hypot(px, py);
  }
  const t = Math.max(0, Math.min(1, (px * bx + py * by) / lenSq));
  return Math.hypot(px - t * bx, py - t * by);
}

function minDistanceToPolylineMeters(pt: LatLngPoint, line: LatLngPoint[]): number {
  if (line.length === 0) return Infinity;
  if (line.length === 1) return haversineMeters(pt.lat, pt.lng, line[0].lat, line[0].lng);
  let min = Infinity;
  for (let i = 1; i < line.length; i++) {
    const d = pointToSegmentMeters(pt, line[i - 1], line[i]);
    if (d < min) min = d;
    if (min <= 5) return min;
  }
  return min;
}

function minRoadDistanceToPolylineMeters(road: OsmRoadWay, line: LatLngPoint[]): number {
  const pts = road.points.length > 0 ? road.points : [{ lat: road.lat, lng: road.lng }];
  let min = Infinity;
  for (const pt of pts) {
    const d = minDistanceToPolylineMeters(pt, line);
    if (d < min) min = d;
    if (min <= 15) return min;
  }
  return min;
}

function computeSampledCorridorKm(coords: LatLngPoint[], boxes: OsmSampleBox[], fallbackKm: number): number {
  if (coords.length < 2 || boxes.length === 0) return fallbackKm;
  let sampledMeters = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const segLen = haversineMeters(a.lat, a.lng, b.lat, b.lng);
    if (segLen <= 0) continue;
    const chunks = Math.max(1, Math.ceil(segLen / 40));
    const chunkLen = segLen / chunks;
    for (let c = 0; c < chunks; c++) {
      const frac = (c + 0.5) / chunks;
      const lat = a.lat + (b.lat - a.lat) * frac;
      const lng = a.lng + (b.lng - a.lng) * frac;
      if (
        boxes.some(
          (box) => lat >= box.minLat && lat <= box.maxLat && lng >= box.minLng && lng <= box.maxLng
        )
      ) {
        sampledMeters += chunkLen;
      }
    }
  }
  return Math.max(0.15, Math.min(fallbackKm, sampledMeters / 1000));
}

function newestIsoTimestamp(timestamps: Array<string | null | undefined>): string | null {
  let latestMs = -Infinity;
  let latestIso: string | null = null;
  for (const ts of timestamps) {
    if (!ts) continue;
    const ms = Date.parse(ts);
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
      latestIso = new Date(ms).toISOString();
    }
  }
  return latestIso;
}

function selectCorridorSamplePoints(routes: Array<{ coordinates: LatLngPoint[] }>): LatLngPoint[] {
  const chosen: LatLngPoint[] = [];
  const fracs = [0.5, 0.2, 0.8, 0.35, 0.65];

  for (const frac of fracs) {
    for (const r of routes) {
      if (r.coordinates.length === 0) continue;
      const idx = Math.min(r.coordinates.length - 1, Math.floor(r.coordinates.length * frac));
      const pt = r.coordinates[idx];
      const tooClose = chosen.some(
        (c) => Math.abs(c.lat - pt.lat) < 0.0026 && Math.abs(c.lng - pt.lng) < 0.0026
      );
      if (!tooClose) {
        chosen.push(pt);
        if (chosen.length >= 4) return chosen;
      }
    }
  }

  return chosen;
}

async function fetchSingleOsmBox(lat: number, lng: number): Promise<{
  ok: boolean;
  box: OsmSampleBox;
  elements: NonNullable<OsmMapResponse['elements']>;
}> {
  const latHalf = OSM_BOX_HALF_DEG;
  const lngHalf = OSM_BOX_HALF_DEG / Math.max(0.25, Math.cos((lat * Math.PI) / 180));
  const box: OsmSampleBox = {
    minLat: lat - latHalf,
    maxLat: lat + latHalf,
    minLng: lng - lngHalf,
    maxLng: lng + lngHalf,
  };

  const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
  const now = Date.now();
  const cached = osmBoxCache.get(key);
  if (cached && cached.expiresAt > now) {
    return { ok: true, box, elements: cached.elements || [] };
  }

  const minLng = box.minLng.toFixed(5);
  const minLat = box.minLat.toFixed(5);
  const maxLng = box.maxLng.toFixed(5);
  const maxLat = box.maxLat.toFixed(5);

  const url = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${minLng},${minLat},${maxLng},${maxLat}`;

  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'StreetSmartNavigation/1.0',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(5500),
    });

    if (!res.ok) {
      return { ok: false, box, elements: [] };
    }

    const json = (await res.json()) as OsmMapResponse;
    const elements = json.elements || [];

    if (osmBoxCache.size > 200) {
      const oldestKey = osmBoxCache.keys().next().value;
      if (oldestKey) osmBoxCache.delete(oldestKey);
    }
    osmBoxCache.set(key, { expiresAt: now + TEN_MIN_MS, elements });

    return { ok: true, box, elements };
  } catch {
    return { ok: false, box, elements: [] };
  }
}

export async function fetchCorridorOsmData(
  routes: Array<{ coordinates: LatLngPoint[] }>
): Promise<CorridorOsmSnapshot> {
  const samplePts = selectCorridorSamplePoints(routes);
  const fetchedAt = new Date().toISOString();

  if (samplePts.length === 0) {
    return {
      fetchedAt,
      boxesAttempted: 0,
      boxesSucceeded: 0,
      sampleBoxes: [],
      latestElementTimestamp: null,
      roads: [],
      streetLamps: [],
      crossings: [],
      greenSpaces: [],
      landmarks: [],
      busStops: [],
    };
  }

  const results = await Promise.all(samplePts.map((pt) => fetchSingleOsmBox(pt.lat, pt.lng)));
  const succeededResults = results.filter((r) => r.ok);
  const boxesSucceeded = succeededResults.length;
  const sampleBoxes = succeededResults.map((r) => r.box);

  const nodeCoords = new Map<number, LatLngPoint>();
  const roadMap = new Map<number, OsmRoadWay>();
  const lampMap = new Map<number, OsmPointFeature>();
  const crossingMap = new Map<number, OsmPointFeature>();
  const greenMap = new Map<number, OsmPointFeature>();
  const landmarkList: CorridorOsmSnapshot['landmarks'] = [];
  const busStopList: CorridorOsmSnapshot['busStops'] = [];
  const seenLandmarkNames = new Set<string>();
  const seenBusStopNames = new Set<string>();
  const timestamps: Array<string | undefined> = [];

  for (const box of results) {
    if (!box.ok) continue;
    for (const el of box.elements) {
      if (el.type === 'node' && typeof el.lat === 'number' && typeof el.lon === 'number') {
        nodeCoords.set(el.id, { lat: el.lat, lng: el.lon });
      }
    }
  }

  for (const box of results) {
    if (!box.ok) continue;
    for (const el of box.elements) {
      const tags = el.tags;
      if (!tags) continue;
      if (el.timestamp) timestamps.push(el.timestamp);

      let lat = el.lat;
      let lng = el.lon;
      const wayPoints: LatLngPoint[] = [];
      if ((typeof lat !== 'number' || typeof lng !== 'number') && el.type === 'way' && el.nodes?.length) {
        let sumLat = 0;
        let sumLng = 0;
        let count = 0;
        const resolvedNodes: LatLngPoint[] = [];
        for (const nid of el.nodes) {
          const c = nodeCoords.get(nid);
          if (c) {
            resolvedNodes.push(c);
            sumLat += c.lat;
            sumLng += c.lng;
            count++;
          }
        }
        if (count > 0) {
          lat = sumLat / count;
          lng = sumLng / count;
          const stride = Math.max(1, Math.floor(resolvedNodes.length / 8));
          for (let i = 0; i < resolvedNodes.length; i += stride) {
            wayPoints.push(resolvedNodes[i]);
          }
          const lastPt = resolvedNodes[resolvedNodes.length - 1];
          if (wayPoints[wayPoints.length - 1] !== lastPt) {
            wayPoints.push(lastPt);
          }
        }
      }

      if (typeof lat !== 'number' || typeof lng !== 'number') continue;

      if (el.type === 'way' && tags.highway) {
        roadMap.set(el.id, {
          id: el.id,
          lat,
          lng,
          points: wayPoints.length > 0 ? wayPoints : [{ lat, lng }],
          highway: tags.highway,
          lit: tags.lit,
          sidewalk: tags.sidewalk,
          footway: tags.footway,
          name: tags.name,
          timestamp: el.timestamp,
        });
      }

      if (el.type === 'node' && tags.highway === 'street_lamp') {
        lampMap.set(el.id, { id: el.id, lat, lng, timestamp: el.timestamp });
      }

      if (
        (el.type === 'node' && tags.highway === 'crossing') ||
        (el.type === 'way' && tags.footway === 'crossing')
      ) {
        crossingMap.set(el.id, { id: el.id, lat, lng, timestamp: el.timestamp });
      }

      if (tags.highway === 'bus_stop' && tags.name && !seenBusStopNames.has(tags.name)) {
        seenBusStopNames.add(tags.name);
        busStopList.push({ name: tags.name, lat, lng });
      }

      const isGreen =
        ['park', 'garden', 'recreation_ground', 'nature_reserve'].includes(tags.leisure || '') ||
        ['forest', 'grass', 'meadow', 'recreation_ground'].includes(tags.landuse || '') ||
        ['wood', 'heath', 'grassland'].includes(tags.natural || '');

      if (isGreen) {
        greenMap.set(el.id, {
          id: el.id,
          lat,
          lng,
          name: tags.name,
          kind: tags.leisure || tags.landuse || tags.natural || 'green',
          timestamp: el.timestamp,
        });
        if (tags.name && !seenLandmarkNames.has(tags.name)) {
          seenLandmarkNames.add(tags.name);
          landmarkList.push({ name: tags.name, lat, lng, kind: 'park' });
        }
      } else if ((tags.tourism || tags.historic) && tags.name && !seenLandmarkNames.has(tags.name)) {
        seenLandmarkNames.add(tags.name);
        landmarkList.push({ name: tags.name, lat, lng, kind: 'landmark' });
      }
    }
  }

  return {
    fetchedAt,
    boxesAttempted: samplePts.length,
    boxesSucceeded,
    sampleBoxes,
    latestElementTimestamp: newestIsoTimestamp(timestamps),
    roads: Array.from(roadMap.values()),
    streetLamps: Array.from(lampMap.values()),
    crossings: Array.from(crossingMap.values()),
    greenSpaces: Array.from(greenMap.values()),
    landmarks: landmarkList,
    busStops: busStopList,
  };
}

export async function fetchOpenMeteoVisibility(
  lat: number,
  lng: number
): Promise<AtmosphericVisibilitySnapshot> {
  const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
  const now = Date.now();
  const cached = visibilityCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lng.toFixed(4)}&current=visibility,is_day,cloud_cover,weather_code&timezone=UTC`;

  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'StreetSmartNavigation/1.0',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(4500),
    });

    if (!res.ok) {
      return {
        available: false,
        visibilityMeters: null,
        isDay: null,
        cloudCoverPct: null,
        observedAt: null,
        source: 'Open-Meteo Atmospheric API',
        error: `HTTP ${res.status}`,
      };
    }

    const json = (await res.json()) as {
      current?: {
        time?: string;
        visibility?: number;
        is_day?: number;
        cloud_cover?: number;
      };
    };

    const vis = json.current?.visibility;
    if (typeof vis !== 'number' || !Number.isFinite(vis)) {
      return {
        available: false,
        visibilityMeters: null,
        isDay: null,
        cloudCoverPct: null,
        observedAt: null,
        source: 'Open-Meteo Atmospheric API',
        error: 'Visibility field absent',
      };
    }

    const rawTime = json.current?.time;
    const observedAt = rawTime
      ? new Date(rawTime.endsWith('Z') ? rawTime : `${rawTime}:00Z`).toISOString()
      : new Date().toISOString();

    const snapshot: AtmosphericVisibilitySnapshot = {
      available: true,
      visibilityMeters: Math.round(vis),
      isDay: typeof json.current?.is_day === 'number' ? json.current.is_day === 1 : null,
      cloudCoverPct: typeof json.current?.cloud_cover === 'number' ? Math.round(json.current.cloud_cover) : null,
      observedAt,
      source: 'Open-Meteo Atmospheric API',
    };

    if (visibilityCache.size > 200) {
      const oldestKey = visibilityCache.keys().next().value;
      if (oldestKey) visibilityCache.delete(oldestKey);
    }
    visibilityCache.set(key, { expiresAt: now + TEN_MIN_MS, data: snapshot });

    return snapshot;
  } catch (err) {
    return {
      available: false,
      visibilityMeters: null,
      isDay: null,
      cloudCoverPct: null,
      observedAt: null,
      source: 'Open-Meteo Atmospheric API',
      error: err instanceof Error ? err.message : 'Timeout',
    };
  }
}

const PEDESTRIAN_HIGHWAYS = new Set(['footway', 'pedestrian', 'living_street', 'path', 'steps']);
const LIT_YES_VALUES = new Set(['yes', '24/7', 'automatic', 'sunset-sunrise', 'dusk-dawn', 'true']);
const LIT_NO_VALUES = new Set(['no', 'disused', 'false']);
const SIDEWALK_YES_VALUES = new Set(['both', 'left', 'right', 'yes', 'separate']);

export function assessWorldwideRouteSafety(params: {
  coordinates: LatLngPoint[];
  distanceMeters: number;
  osm: CorridorOsmSnapshot;
  visibility: AtmosphericVisibilitySnapshot;
  reports: PublicReport[];
}): {
  safetyAssessment: SafetyAssessment;
  lightingNumeric: number | null;
  lightingSource: 'osm_tags' | 'data_unavailable';
  osmLitCoveragePct: number | null;
  activeHazardCount: number;
  hazardAvoidedCount: number;
  landmarksPassed: string[];
  busLinesUsed: string[];
} {
  const { coordinates, distanceMeters, osm, visibility, reports } = params;
  const osmAvailable = osm.boxesSucceeded > 0;
  const routeKm = Math.max(0.2, distanceMeters / 1000);

  // Match OSM features directly to this specific route corridor using true segment distance
  const nearRoads = osmAvailable
    ? osm.roads.filter((r) => minRoadDistanceToPolylineMeters(r, coordinates) <= 180)
    : [];
  const nearLamps = osmAvailable
    ? osm.streetLamps.filter((l) => minDistanceToPolylineMeters(l, coordinates) <= 140)
    : [];
  const nearCrossings = osmAvailable
    ? osm.crossings.filter((c) => minDistanceToPolylineMeters(c, coordinates) <= 140)
    : [];
  const nearGreenSpaces = osmAvailable
    ? osm.greenSpaces.filter((g) => minDistanceToPolylineMeters(g, coordinates) <= 300)
    : [];

  // 1. Streetlight Coverage Indicator
  let litYes = 0;
  let litNo = 0;
  let untaggedRoads = 0;
  const lightingTimestamps: Array<string | undefined> = [];

  for (const road of nearRoads) {
    if (road.lit) {
      const val = road.lit.toLowerCase();
      if (LIT_YES_VALUES.has(val)) {
        litYes++;
        lightingTimestamps.push(road.timestamp);
      } else if (LIT_NO_VALUES.has(val)) {
        litNo++;
        lightingTimestamps.push(road.timestamp);
      } else {
        untaggedRoads++;
      }
    } else {
      untaggedRoads++;
    }
  }
  for (const lamp of nearLamps) {
    lightingTimestamps.push(lamp.timestamp);
  }

  // Evaluate community lighting reports within 220m of route (active & non-expired only)
  const nowCheckMs = Date.now();
  const activeReports = reports.filter((r) => !r.resolved && !isReportExpired(r, nowCheckMs));
  let verifiedLightingHazards = 0;
  let verifiedLightingPositives = 0;
  const lightingReportTimestamps: string[] = [];

  for (const rep of activeReports) {
    if (rep.category !== 'broken_streetlights') continue;
    if (minDistanceToPolylineMeters({ lat: rep.lat, lng: rep.lng }, coordinates) <= 220) {
      lightingReportTimestamps.push(rep.createdAt);
      if (rep.severity === 'hazard' && rep.confirmations >= 2) verifiedLightingHazards++;
      else if (rep.severity === 'caution' && rep.confirmations >= 2) verifiedLightingHazards += 0.5;
      else if (rep.severity === 'positive' && rep.confirmations >= 2) verifiedLightingPositives++;
    }
  }

  const litTaggedCount = litYes + litNo;
  let lightingIndicator: SafetyIndicator;
  let lightingNumeric: number | null = null;
  let osmLitCoveragePct: number | null = null;

  if (!osmAvailable || (litTaggedCount === 0 && nearLamps.length === 0)) {
    lightingIndicator = {
      id: 'lighting',
      label: 'Streetlight Coverage',
      measuredValue: 'Data unavailable',
      numericValue: null,
      weight: SAFETY_WEIGHTS.lighting,
      weightedContribution: null,
      source: 'OpenStreetMap (community-mapped, not field-verified)',
      lastUpdated: null,
      confidence: 'none',
      missing: true,
      details: !osmAvailable
        ? 'OpenStreetMap corridor metadata could not be retrieved.'
        : `0 of ${nearRoads.length} sampled nearby roads carry 'lit' tags and 0 street_lamp nodes are mapped. Absence of tags does not prove a road is dark.`,
    };
  } else if (litTaggedCount > 0) {
    const rawLitPct = Math.round((litYes / litTaggedCount) * 100);
    osmLitCoveragePct = rawLitPct;
    const tagCoverage = litTaggedCount / Math.max(1, nearRoads.length);
    const coverageScale = Math.min(1, litTaggedCount / Math.max(4, Math.round(nearRoads.length * 0.25)));
    const communityAdjusted = Math.max(
      0,
      Math.min(
        100,
        Math.round(
          rawLitPct * (0.4 + 0.6 * coverageScale) -
            verifiedLightingHazards * 18 +
            verifiedLightingPositives * 4
        )
      )
    );
    lightingNumeric = communityAdjusted;

    const confidence: IndicatorConfidence =
      litTaggedCount >= 12 && tagCoverage >= 0.35
        ? 'high'
        : litTaggedCount >= 4 || nearLamps.length >= 4
          ? 'medium'
          : 'low';

    lightingIndicator = {
      id: 'lighting',
      label: 'Streetlight Coverage',
      measuredValue: `${rawLitPct}% of tagged roads lit (${litYes}/${litTaggedCount} tagged · ${nearLamps.length} lamps)`,
      numericValue: communityAdjusted,
      weight: SAFETY_WEIGHTS.lighting,
      weightedContribution: null,
      source:
        lightingReportTimestamps.length > 0
          ? 'OpenStreetMap (community-mapped) + Community Reports'
          : 'OpenStreetMap (community-mapped, not field-verified)',
      lastUpdated: newestIsoTimestamp([...lightingTimestamps, ...lightingReportTimestamps]) || osm.fetchedAt,
      confidence,
      missing: false,
      details: `${untaggedRoads} of ${nearRoads.length} sampled nearby roads lack OSM 'lit' tags (status Unknown — neither assumed lit nor dark). Mapped lamps are not guaranteed operational.`,
    };
  } else {
    // Only street_lamp point nodes exist without road 'lit' tags — normalize by actual sampled corridor length
    const sampledCorridorKm = computeSampledCorridorKm(coordinates, osm.sampleBoxes, routeKm);
    const lampsPerKm = nearLamps.length / sampledCorridorKm;
    const lampDensityScore = Math.min(85, Math.round((lampsPerKm / 12) * 85));
    lightingNumeric = lampDensityScore;

    lightingIndicator = {
      id: 'lighting',
      label: 'Streetlight Coverage',
      measuredValue: `${nearLamps.length} mapped street_lamp node${nearLamps.length === 1 ? '' : 's'} (~${lampsPerKm.toFixed(1)}/km sampled)`,
      numericValue: lampDensityScore,
      weight: SAFETY_WEIGHTS.lighting,
      weightedContribution: null,
      source: 'OpenStreetMap (community-mapped street_lamp nodes)',
      lastUpdated: newestIsoTimestamp(lightingTimestamps) || osm.fetchedAt,
      confidence: 'low',
      missing: false,
      details: `Road-level 'lit' tags are missing on all ${nearRoads.length} sampled roads (across ~${sampledCorridorKm.toFixed(2)} km sampled corridor); mapped lamps are not independently field-verified as operational.`,
    };
  }

  // 2. Pedestrian Infrastructure Indicator
  let dedicatedPedWays = 0;
  let roadsWithSidewalk = 0;
  let roadsNoSidewalk = 0;
  const pedTimestamps: Array<string | undefined> = [];

  for (const road of nearRoads) {
    const sw = road.sidewalk?.toLowerCase();
    if (PEDESTRIAN_HIGHWAYS.has(road.highway)) {
      dedicatedPedWays++;
      pedTimestamps.push(road.timestamp);
    } else if (sw && SIDEWALK_YES_VALUES.has(sw)) {
      roadsWithSidewalk++;
      pedTimestamps.push(road.timestamp);
    } else if (sw === 'no') {
      roadsNoSidewalk++;
      pedTimestamps.push(road.timestamp);
    }
  }
  for (const cr of nearCrossings) {
    pedTimestamps.push(cr.timestamp);
  }

  const pedTaggedCount = dedicatedPedWays + roadsWithSidewalk + roadsNoSidewalk;
  let pedestrianIndicator: SafetyIndicator;

  if (!osmAvailable || nearRoads.length === 0 || (pedTaggedCount === 0 && nearCrossings.length === 0)) {
    pedestrianIndicator = {
      id: 'pedestrian',
      label: 'Pedestrian Infrastructure',
      measuredValue: 'Data unavailable',
      numericValue: null,
      weight: SAFETY_WEIGHTS.pedestrian,
      weightedContribution: null,
      source: 'OpenStreetMap API v0.6 (footway, sidewalk & crossing tags)',
      lastUpdated: null,
      confidence: 'none',
      missing: true,
      details: !osmAvailable
        ? 'OpenStreetMap pedestrian infrastructure data could not be retrieved.'
        : `0 sidewalk, footway, or crossing features are mapped across ${nearRoads.length} sampled nearby roads.`,
    };
  } else {
    const positivePed = dedicatedPedWays + roadsWithSidewalk;
    const roadDenominator = Math.max(positivePed + roadsNoSidewalk, Math.round(nearRoads.length * 0.65), 1);
    const ratioScore = Math.round(
      Math.min(85, (positivePed / roadDenominator) * 85) + Math.min(15, nearCrossings.length * 1.5)
    );
    const pedScore = Math.max(5, Math.min(100, ratioScore));
    const totalSignals = pedTaggedCount + nearCrossings.length;
    const confidence: IndicatorConfidence =
      totalSignals >= 15 ? 'high' : totalSignals >= 5 ? 'medium' : 'low';

    pedestrianIndicator = {
      id: 'pedestrian',
      label: 'Pedestrian Infrastructure',
      measuredValue: `${positivePed} footways/sidewalks · ${nearCrossings.length} crossings`,
      numericValue: pedScore,
      weight: SAFETY_WEIGHTS.pedestrian,
      weightedContribution: null,
      source: 'OpenStreetMap API v0.6 (footway, sidewalk & crossing tags)',
      lastUpdated: newestIsoTimestamp(pedTimestamps) || osm.fetchedAt,
      confidence,
      missing: false,
      details: `${dedicatedPedWays} pedestrian/footway segments, ${roadsWithSidewalk} roads with sidewalks, ${roadsNoSidewalk} marked sidewalk=no out of ${nearRoads.length} sampled ways.`,
    };
  }

  // 3. Nearby Green Spaces Indicator (contextual; weight 0 in Night Safety score)
  let greenIndicator: SafetyIndicator;
  if (!osmAvailable || (nearRoads.length === 0 && nearGreenSpaces.length === 0)) {
    greenIndicator = {
      id: 'green_spaces',
      label: 'Nearby Green Spaces',
      measuredValue: 'Data unavailable',
      numericValue: null,
      weight: SAFETY_WEIGHTS.green_spaces,
      weightedContribution: null,
      source: 'OpenStreetMap API v0.6 (park, garden, forest & grass tags)',
      lastUpdated: null,
      confidence: 'none',
      missing: true,
      details: 'OpenStreetMap green space layer unavailable for this corridor.',
    };
  } else {
    const namedParks = Array.from(
      new Set(nearGreenSpaces.map((g) => g.name).filter((n): n is string => Boolean(n)))
    ).slice(0, 3);
    const greenScore = Math.min(100, nearGreenSpaces.length * 15);
    const greenTimestamps = nearGreenSpaces.map((g) => g.timestamp);

    greenIndicator = {
      id: 'green_spaces',
      label: 'Nearby Green Spaces',
      measuredValue:
        nearGreenSpaces.length > 0
          ? `${nearGreenSpaces.length} mapped green space${nearGreenSpaces.length === 1 ? '' : 's'} within 300 m`
          : '0 mapped green spaces within 300 m',
      numericValue: greenScore,
      weight: SAFETY_WEIGHTS.green_spaces,
      weightedContribution: null,
      source: 'OpenStreetMap API v0.6 (leisure/landuse/natural)',
      lastUpdated: newestIsoTimestamp(greenTimestamps) || osm.latestElementTimestamp || osm.fetchedAt,
      confidence: nearRoads.length >= 25 ? 'high' : nearRoads.length >= 8 ? 'medium' : 'low',
      missing: false,
      details:
        namedParks.length > 0
          ? `Includes ${namedParks.join(', ')}. Informational only (0% weight in Night Safety score).`
          : 'Informational context only (0% weight in Night Safety score; unlit parks do not boost safety).',
    };
  }

  // 4. Recent Verified Road Hazards Indicator
  const midPt = coordinates[Math.floor(coordinates.length / 2)] || coordinates[0];
  const nowMs = Date.now();
  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

  const recentAreaReports = reports.filter((r) => {
    if (isReportExpired(r, nowMs)) return false;
    const ageMs = nowMs - Date.parse(r.createdAt);
    const isRecent = Number.isFinite(ageMs) && ageMs >= -60_000 && ageMs <= THIRTY_DAYS_MS;
    return isRecent && midPt && haversineMeters(r.lat, r.lng, midPt.lat, midPt.lng) <= 15000;
  });

  const routeAlerts = recentAreaReports.filter(
    (r) =>
      !r.resolved &&
      !isReportExpired(r, nowMs) &&
      minDistanceToPolylineMeters({ lat: r.lat, lng: r.lng }, coordinates) <= 250
  );
  const verifiedHazards = routeAlerts.filter(
    (r) => r.severity === 'hazard' && r.confirmations >= 2
  );
  const verifiedCautions = routeAlerts.filter(
    (r) => r.severity === 'caution' && r.confirmations >= 2
  );
  const unverifiedWarnings = routeAlerts.filter(
    (r) => r.severity !== 'positive' && r.confirmations < 2
  );
  const verifiedPositives = routeAlerts.filter(
    (r) => r.severity === 'positive' && r.confirmations >= 2
  );

  const areaTotalHazards = recentAreaReports.filter(
    (r) => !r.resolved && r.severity === 'hazard' && r.confirmations >= 2
  ).length;

  let hazardIndicator: SafetyIndicator;
  if (recentAreaReports.length === 0) {
    hazardIndicator = {
      id: 'hazards',
      label: 'Recent Verified Road Hazards',
      measuredValue: 'Data unavailable',
      numericValue: null,
      weight: SAFETY_WEIGHTS.hazards,
      weightedContribution: null,
      source: 'Street-Smart Community Reports (/api/reports)',
      lastUpdated: null,
      confidence: 'none',
      missing: true,
      details:
        '0 community reports recorded within 15 km in the past 30 days. Absence of reports is not treated as hazard-free safety.',
    };
  } else {
    const penalty =
      verifiedHazards.length * 38 +
      verifiedCautions.length * 18 +
      unverifiedWarnings.length * 8 -
      Math.min(6, verifiedPositives.length * 3);
    const hazardScore = Math.max(0, Math.min(100, Math.round(100 - penalty)));
    const verifiedTotalOnRoute = verifiedHazards.length + verifiedCautions.length;
    const confidence: IndicatorConfidence =
      verifiedTotalOnRoute > 0 || recentAreaReports.length >= 3
        ? 'high'
        : recentAreaReports.length >= 2
          ? 'medium'
          : 'low';

    hazardIndicator = {
      id: 'hazards',
      label: 'Recent Verified Road Hazards',
      measuredValue:
        verifiedHazards.length > 0 || verifiedCautions.length > 0
          ? `${verifiedHazards.length} verified hazard${verifiedHazards.length === 1 ? '' : 's'}, ${verifiedCautions.length} caution${verifiedCautions.length === 1 ? '' : 's'} on route`
          : `0 verified hazards on route (${recentAreaReports.length} area reports)`,
      numericValue: hazardScore,
      weight: SAFETY_WEIGHTS.hazards,
      weightedContribution: null,
      source: 'Street-Smart Community Reports (/api/reports)',
      lastUpdated: newestIsoTimestamp(recentAreaReports.map((r) => r.createdAt)),
      confidence,
      missing: false,
      details:
        unverifiedWarnings.length > 0
          ? `${unverifiedWarnings.length} unconfirmed (<2 votes) warning${unverifiedWarnings.length === 1 ? '' : 's'} also within 250 m.`
          : 'Verified reports require >= 2 community confirmations within the last 30 days.',
    };
  }

  // 5. Visibility Information Indicator (Open-Meteo Atmospheric API)
  let visibilityIndicator: SafetyIndicator;
  if (!visibility.available || visibility.visibilityMeters === null) {
    visibilityIndicator = {
      id: 'visibility',
      label: 'Atmospheric Visibility',
      measuredValue: 'Data unavailable',
      numericValue: null,
      weight: SAFETY_WEIGHTS.visibility,
      weightedContribution: null,
      source: visibility.source,
      lastUpdated: null,
      confidence: 'none',
      missing: true,
      details: `Live meteorological visibility unavailable (${visibility.error || 'feed unreachable'}).`,
    };
  } else {
    const meters = visibility.visibilityMeters;
    const km = (meters / 1000).toFixed(1);
    let visScore: number;
    if (meters >= 10000) {
      visScore = 100;
    } else if (meters >= 1000) {
      visScore = Math.round(25 + ((meters - 1000) / 9000) * 75);
    } else {
      visScore = Math.max(0, Math.round((meters / 1000) * 25));
    }

    const contextBits: string[] = [];
    if (visibility.isDay !== null) contextBits.push(visibility.isDay ? 'Daylight' : 'Nighttime');
    if (visibility.cloudCoverPct !== null) contextBits.push(`${visibility.cloudCoverPct}% cloud`);

    visibilityIndicator = {
      id: 'visibility',
      label: 'Atmospheric Visibility',
      measuredValue: `${km} km (${meters.toLocaleString()} m)${contextBits.length ? ` · ${contextBits.join(', ')}` : ''}`,
      numericValue: visScore,
      weight: SAFETY_WEIGHTS.visibility,
      weightedContribution: null,
      source: visibility.source,
      lastUpdated: visibility.observedAt,
      confidence: 'medium',
      missing: false,
      details: 'Real-time meteorological visibility (~11 km atmospheric grid); local fog/smoke can vary.',
    };
  }

  const safetyAssessment = buildSafetyAssessment([
    lightingIndicator,
    pedestrianIndicator,
    greenIndicator,
    hazardIndicator,
    visibilityIndicator,
  ]);

  const landmarksPassed = osm.landmarks
    .filter((lm) => minDistanceToPolylineMeters({ lat: lm.lat, lng: lm.lng }, coordinates) <= 280)
    .map((lm) => lm.name)
    .slice(0, 4);

  const busStopsAlongRoute = osm.busStops
    .filter((s) => minDistanceToPolylineMeters({ lat: s.lat, lng: s.lng }, coordinates) <= 220)
    .map((s) => s.name)
    .slice(0, 3);

  return {
    safetyAssessment,
    lightingNumeric,
    lightingSource: lightingIndicator.missing ? 'data_unavailable' : 'osm_tags',
    osmLitCoveragePct,
    activeHazardCount: verifiedHazards.length + verifiedCautions.length,
    hazardAvoidedCount: Math.max(0, areaTotalHazards - verifiedHazards.length),
    landmarksPassed,
    busLinesUsed: busStopsAlongRoute.length > 0 ? [`Stops: ${busStopsAlongRoute.join(', ')}`] : [],
  };
}
