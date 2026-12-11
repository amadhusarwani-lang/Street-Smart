import dns from 'node:dns';
import { haversineMeters } from './src/data/regions.ts';
import type {
  LatLngPoint,
  OsmLitRoadSegment,
  OsmStreetLampMarker,
  RoadLitTag,
  RouteLightingCoverageStats,
  RouteLightingOverlayData,
} from './src/types/navigation.ts';

// Avoid Node/undici IPv6 connect stalls against overpass-api.de in IPv4-only egress containers
try {
  dns.setDefaultResultOrder('ipv4first');
} catch {
  // Ignore on runtimes that do not support setDefaultResultOrder
}

const GLOBAL_OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
];

// Regional Asia extract mirror — only safe to query for routes inside Asia
const ASIA_OVERPASS_ENDPOINT = 'https://ovp.dresel.systems/api-as/interpreter';

function isRouteInAsia(coords: LatLngPoint[]): boolean {
  if (coords.length === 0) return false;
  return coords.every((c) => c.lat >= -11 && c.lat <= 56 && c.lng >= 60 && c.lng <= 150);
}

function getOverpassEndpointsForRoute(coords: LatLngPoint[]): string[] {
  return isRouteInAsia(coords)
    ? [...GLOBAL_OVERPASS_ENDPOINTS, ASIA_OVERPASS_ENDPOINT]
    : GLOBAL_OVERPASS_ENDPOINTS;
}

const OVERPASS_SOURCE_LABEL =
  'OpenStreetMap via Overpass API (community-mapped data, not independently field-verified)';
const COMMUNITY_DISCLAIMER =
  'OpenStreetMap lighting data is community-mapped, not independently field-verified. A mapped streetlight is not guaranteed operational, and roads without mapped lighting tags are not assumed dark.';

const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 120;
const MAX_CORRIDOR_LENGTH_METERS = 35_000; // Guard against country-scale queries
const MAX_LAMPS_RETURNED = 350;
const MAX_ROAD_SEGMENTS_RETURNED = 300;
const LAMP_AROUND_METERS = 65;
const WAY_AROUND_METERS = 45;
const ROUTE_MATCH_TOLERANCE_METERS = 30;

interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  timestamp?: string;
  version?: number;
  tags?: Record<string, string>;
  geometry?: Array<{ lat: number; lon: number }>;
}

interface OverpassResponse {
  elements?: OverpassElement[];
  remark?: string;
}

const CARRIAGEWAY_HIGHWAYS = new Set([
  'motorway',
  'motorway_link',
  'trunk',
  'trunk_link',
  'primary',
  'primary_link',
  'secondary',
  'secondary_link',
  'tertiary',
  'tertiary_link',
  'unclassified',
  'residential',
  'living_street',
  'service',
  'road',
]);

interface CacheEntry {
  expiresAt: number;
  data: RouteLightingOverlayData;
}

const lightingCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<RouteLightingOverlayData>>();

function computePolylineLengthMeters(coords: LatLngPoint[]): number {
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += haversineMeters(coords[i - 1].lat, coords[i - 1].lng, coords[i].lat, coords[i].lng);
  }
  return total;
}

/**
 * Downsample route polyline to at most `maxPoints` evenly spaced points along distance
 * so the Overpass `around:` query stays tight around the selected route without over-fetching.
 */
function sampleRoutePolyline(coords: LatLngPoint[], maxPoints = 22): LatLngPoint[] {
  if (coords.length <= maxPoints) return coords;
  const totalLen = computePolylineLengthMeters(coords);
  if (totalLen <= 0) return [coords[0], coords[coords.length - 1]];

  const stepMeters = totalLen / (maxPoints - 1);
  const sampled: LatLngPoint[] = [coords[0]];
  let accumulated = 0;
  let nextThreshold = stepMeters;

  for (let i = 1; i < coords.length; i++) {
    const segLen = haversineMeters(
      coords[i - 1].lat,
      coords[i - 1].lng,
      coords[i].lat,
      coords[i].lng
    );
    accumulated += segLen;
    if (accumulated >= nextThreshold && sampled.length < maxPoints - 1) {
      sampled.push(coords[i]);
      nextThreshold += stepMeters;
    }
  }

  const last = coords[coords.length - 1];
  const prev = sampled[sampled.length - 1];
  if (prev.lat !== last.lat || prev.lng !== last.lng) {
    sampled.push(last);
  }
  return sampled;
}

function buildRouteCacheKey(sampled: LatLngPoint[]): string {
  return sampled.map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('|');
}

/**
 * Local tangent-plane projection distance from point P to segment AB in meters.
 * Accurate to sub-meter precision for corridor distances (< 1 km).
 */
function pointToSegmentMeters(p: LatLngPoint, a: LatLngPoint, b: LatLngPoint): number {
  const cosLat = Math.cos(((a.lat + b.lat) * 0.5 * Math.PI) / 180);
  const mPerDegLat = 111_320;
  const mPerDegLng = 111_320 * cosLat;

  const ax = 0;
  const ay = 0;
  const bx = (b.lng - a.lng) * mPerDegLng;
  const by = (b.lat - a.lat) * mPerDegLat;
  const px = (p.lng - a.lng) * mPerDegLng;
  const py = (p.lat - a.lat) * mPerDegLat;

  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) {
    return Math.hypot(px, py);
  }
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return Math.hypot(px - projX, py - projY);
}

function pointToPolylineMeters(p: LatLngPoint, line: LatLngPoint[]): number {
  if (line.length === 0) return Infinity;
  if (line.length === 1) return haversineMeters(p.lat, p.lng, line[0].lat, line[0].lng);
  let min = Infinity;
  for (let i = 1; i < line.length; i++) {
    const d = pointToSegmentMeters(p, line[i - 1], line[i]);
    if (d < min) min = d;
    if (min <= 4) return min;
  }
  return min;
}

function computeWayBoundingBox(coords: LatLngPoint[]): {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
} {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const c of coords) {
    if (c.lat < minLat) minLat = c.lat;
    if (c.lat > maxLat) maxLat = c.lat;
    if (c.lng < minLng) minLng = c.lng;
    if (c.lng > maxLng) maxLng = c.lng;
  }
  return { minLat, maxLat, minLng, maxLng };
}

function normalizeLitTag(raw?: string): RoadLitTag | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === 'yes') return 'yes';
  if (v === 'no') return 'no';
  if (v === '24/7') return '24/7';
  return null;
}

function computeRouteLightingCoverage(
  routeCoords: LatLngPoint[],
  roadSegments: OsmLitRoadSegment[],
  lampCount: number
): RouteLightingCoverageStats {
  const totalRouteLengthMeters = Math.round(computePolylineLengthMeters(routeCoords));
  const litRoadSegmentCount = roadSegments.filter((s) => s.litTag === 'yes').length;
  const continuousLitSegmentCount = roadSegments.filter((s) => s.litTag === '24/7').length;
  const unlitRoadSegmentCount = roadSegments.filter((s) => s.litTag === 'no').length;

  if (routeCoords.length < 2 || totalRouteLengthMeters < 50) {
    return {
      geometrySufficient: false,
      totalRouteLengthMeters,
      mappedLightingLengthMeters: 0,
      illuminatedLengthMeters: 0,
      continuousLitLengthMeters: 0,
      unlitLengthMeters: 0,
      unknownLightingLengthMeters: totalRouteLengthMeters,
      mappedLightingPct: null,
      illuminatedPct: null,
      continuousLitPct: null,
      unlitPct: null,
      unknownLightingPct: null,
      mappedLampCount: lampCount,
      litRoadSegmentCount,
      continuousLitSegmentCount,
      unlitRoadSegmentCount,
      methodNote:
        'Route geometry is too short or unavailable to calculate length-weighted lighting proportions.',
    };
  }

  // Precompute bounding boxes for fast spatial pruning (latitude-adjusted longitude margin)
  const indexedWays = roadSegments.map((seg) => ({
    seg,
    isCarriageway: CARRIAGEWAY_HIGHWAYS.has(seg.highway),
    bbox: computeWayBoundingBox(seg.coordinates),
  }));
  const latMargin = 0.0006; // ~67 m latitude

  let continuousLitMeters = 0;
  let illuminatedOnlyMeters = 0;
  let unlitMeters = 0;
  let unknownMeters = 0;

  // Subdivide each route segment into <= 30m chunks and match each chunk midpoint to nearest OSM lit way
  const MAX_CHUNK_METERS = 30;
  for (let i = 1; i < routeCoords.length; i++) {
    const a = routeCoords[i - 1];
    const b = routeCoords[i];
    const legMeters = haversineMeters(a.lat, a.lng, b.lat, b.lng);
    if (legMeters <= 0) continue;

    const chunks = Math.max(1, Math.ceil(legMeters / MAX_CHUNK_METERS));
    const chunkLen = legMeters / chunks;

    for (let c = 0; c < chunks; c++) {
      const frac = (c + 0.5) / chunks;
      const mid: LatLngPoint = {
        lat: a.lat + (b.lat - a.lat) * frac,
        lng: a.lng + (b.lng - a.lng) * frac,
      };
      const lngMargin = latMargin / Math.max(0.2, Math.cos((mid.lat * Math.PI) / 180));

      let bestRoadDist = ROUTE_MATCH_TOLERANCE_METERS;
      let bestRoadTag: RoadLitTag | null = null;
      let bestAnyDist = ROUTE_MATCH_TOLERANCE_METERS;
      let bestAnyTag: RoadLitTag | null = null;

      for (const item of indexedWays) {
        if (
          mid.lat < item.bbox.minLat - latMargin ||
          mid.lat > item.bbox.maxLat + latMargin ||
          mid.lng < item.bbox.minLng - lngMargin ||
          mid.lng > item.bbox.maxLng + lngMargin
        ) {
          continue;
        }
        const dist = pointToPolylineMeters(mid, item.seg.coordinates);
        if (dist < bestAnyDist) {
          bestAnyDist = dist;
          bestAnyTag = item.seg.litTag;
        }
        if (item.isCarriageway && dist < bestRoadDist) {
          bestRoadDist = dist;
          bestRoadTag = item.seg.litTag;
        }
      }

      // Prefer drivable carriageway lit=* tag over a parallel footway/cycleway when comparable
      const bestTag =
        bestRoadTag !== null && (bestRoadDist <= 18 || bestRoadDist <= bestAnyDist + 10)
          ? bestRoadTag
          : bestAnyTag;

      if (bestTag === '24/7') {
        continuousLitMeters += chunkLen;
      } else if (bestTag === 'yes') {
        illuminatedOnlyMeters += chunkLen;
      } else if (bestTag === 'no') {
        unlitMeters += chunkLen;
      } else {
        unknownMeters += chunkLen;
      }
    }
  }

  const illuminatedMeters = illuminatedOnlyMeters + continuousLitMeters;
  const mappedMeters = illuminatedMeters + unlitMeters;
  const exactTotalMeters = mappedMeters + unknownMeters;
  const denom = Math.max(1, exactTotalMeters);
  const reconciledTotalMeters = Math.round(exactTotalMeters);

  // Reconciled integer lengths so illuminated + unlit === mapped and mapped + unknown === total
  const continuousLitLengthMeters = Math.min(reconciledTotalMeters, Math.round(continuousLitMeters));
  let illuminatedLengthMeters = Math.min(
    reconciledTotalMeters,
    Math.max(continuousLitLengthMeters, Math.round(illuminatedMeters))
  );
  let unlitLengthMeters = Math.min(
    reconciledTotalMeters - illuminatedLengthMeters,
    Math.round(unlitMeters)
  );
  if (unlitLengthMeters < 0) {
    unlitLengthMeters = 0;
    illuminatedLengthMeters = Math.min(reconciledTotalMeters, illuminatedLengthMeters);
  }
  const mappedLightingLengthMeters = illuminatedLengthMeters + unlitLengthMeters;
  const unknownLightingLengthMeters = Math.max(0, reconciledTotalMeters - mappedLightingLengthMeters);

  // Reconciled 1-decimal percentages so illuminatedPct + unlitPct === mappedLightingPct and mapped + unknown === 100.0
  const continuousLitPct = Number(((continuousLitMeters / denom) * 100).toFixed(1));
  let illuminatedPct = Number(
    Math.max(continuousLitPct, Number(((illuminatedMeters / denom) * 100).toFixed(1))).toFixed(1)
  );
  let unlitPct = Number(((unlitMeters / denom) * 100).toFixed(1));
  if (illuminatedPct + unlitPct > 100) {
    const excess = Number((illuminatedPct + unlitPct - 100).toFixed(1));
    if (illuminatedPct >= unlitPct && illuminatedPct - excess >= continuousLitPct) {
      illuminatedPct = Number((illuminatedPct - excess).toFixed(1));
    } else {
      unlitPct = Number(Math.max(0, unlitPct - excess).toFixed(1));
    }
  }
  const mappedLightingPct = Number(Math.min(100, illuminatedPct + unlitPct).toFixed(1));
  const unknownLightingPct = Number(Math.max(0, 100 - mappedLightingPct).toFixed(1));

  return {
    geometrySufficient: true,
    totalRouteLengthMeters: reconciledTotalMeters,
    mappedLightingLengthMeters,
    illuminatedLengthMeters,
    continuousLitLengthMeters,
    unlitLengthMeters,
    unknownLightingLengthMeters,
    mappedLightingPct,
    illuminatedPct,
    continuousLitPct,
    unlitPct,
    unknownLightingPct,
    mappedLampCount: lampCount,
    litRoadSegmentCount,
    continuousLitSegmentCount,
    unlitRoadSegmentCount,
    methodNote:
      'Route length split into ≤30 m sub-segments and matched geometrically (≤30 m tolerance, prioritizing road carriageways over parallel footpaths) against OpenStreetMap ways tagged lit=yes, lit=24/7, or lit=no. Individual highway=street_lamp nodes are counted separately and do not inflate road lit% coverage.',
  };
}

function buildEmptyStats(totalRouteLengthMeters: number, note: string): RouteLightingCoverageStats {
  return {
    geometrySufficient: false,
    totalRouteLengthMeters,
    mappedLightingLengthMeters: 0,
    illuminatedLengthMeters: 0,
    continuousLitLengthMeters: 0,
    unlitLengthMeters: 0,
    unknownLightingLengthMeters: totalRouteLengthMeters,
    mappedLightingPct: null,
    illuminatedPct: null,
    continuousLitPct: null,
    unlitPct: null,
    unknownLightingPct: null,
    mappedLampCount: 0,
    litRoadSegmentCount: 0,
    continuousLitSegmentCount: 0,
    unlitRoadSegmentCount: 0,
    methodNote: note,
  };
}

interface CorridorBBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

/**
 * Splits a route polyline into tight, corridor-hugging bounding boxes (each spanning <= ~2.5 km)
 * padded by ~85m. This uses Overpass's fast spatial index while strictly querying ONLY the area
 * around the selected route (avoiding large city/country bboxes even on diagonal routes).
 */
function buildCorridorSubBBoxes(coords: LatLngPoint[]): CorridorBBox[] {
  if (coords.length === 0) return [];
  const totalLen = computePolylineLengthMeters(coords);
  // Keep clause count compact (1–4 tight corridor boxes) so Overpass evaluates fast without timing out
  const numBuckets = Math.max(1, Math.min(4, Math.ceil(totalLen / 3000)));
  const targetBucketLen = totalLen / numBuckets;

  const boxes: CorridorBBox[] = [];
  let minLat = coords[0].lat;
  let maxLat = coords[0].lat;
  let minLng = coords[0].lng;
  let maxLng = coords[0].lng;
  let bucketAccum = 0;

  const flushBox = () => {
    const midLat = (minLat + maxLat) * 0.5;
    const latPad = 85 / 111_320;
    const lngPad = 85 / (111_320 * Math.max(0.2, Math.cos((midLat * Math.PI) / 180)));
    boxes.push({
      south: Number((minLat - latPad).toFixed(5)),
      west: Number((minLng - lngPad).toFixed(5)),
      north: Number((maxLat + latPad).toFixed(5)),
      east: Number((maxLng + lngPad).toFixed(5)),
    });
  };

  for (let i = 1; i < coords.length; i++) {
    const prev = coords[i - 1];
    const curr = coords[i];
    const segLen = haversineMeters(prev.lat, prev.lng, curr.lat, curr.lng);

    if (curr.lat < minLat) minLat = curr.lat;
    if (curr.lat > maxLat) maxLat = curr.lat;
    if (curr.lng < minLng) minLng = curr.lng;
    if (curr.lng > maxLng) maxLng = curr.lng;
    bucketAccum += segLen;

    if (bucketAccum >= targetBucketLen && boxes.length < numBuckets - 1 && i < coords.length - 1) {
      flushBox();
      minLat = curr.lat;
      maxLat = curr.lat;
      minLng = curr.lng;
      maxLng = curr.lng;
      bucketAccum = 0;
    }
  }

  flushBox();
  return boxes;
}

function buildOverpassQuery(routeCoords: LatLngPoint[]): string {
  const boxes = buildCorridorSubBBoxes(routeCoords);
  const clauses = boxes
    .map((b) => {
      const bbox = `${b.south},${b.west},${b.north},${b.east}`;
      return `  node["highway"="street_lamp"](${bbox});\n  way["highway"]["lit"~"^(yes|no|24/7)$"](${bbox});`;
    })
    .join('\n');

  return `[out:json][timeout:15][maxsize:8388608];
(
${clauses}
);
out geom;`;
}

function isWayNearRoute(wayCoords: LatLngPoint[], routeCoords: LatLngPoint[], maxMeters: number): boolean {
  const step = Math.max(1, Math.floor(wayCoords.length / 24));
  for (let i = 0; i < wayCoords.length; i += step) {
    if (pointToPolylineMeters(wayCoords[i], routeCoords) <= maxMeters) {
      return true;
    }
  }
  const last = wayCoords[wayCoords.length - 1];
  return pointToPolylineMeters(last, routeCoords) <= maxMeters;
}

function validateOverpassJson(parsed: OverpassResponse): OverpassElement[] {
  if (
    typeof parsed.remark === 'string' &&
    /runtime error|timed out|timeout|out of memory|memory limit|too busy|quota/i.test(parsed.remark)
  ) {
    throw new Error(`Overpass server error: ${parsed.remark}`);
  }
  return Array.isArray(parsed.elements) ? parsed.elements : [];
}

async function fetchSingleOverpassMirror(
  endpoint: string,
  ql: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<{ elements: OverpassElement[]; endpointUsed: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  const onExternalAbort = () => controller.abort(new Error('cancelled'));
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      throw new Error('cancelled');
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent': 'StreetSmartNavigation/1.0 (Overpass corridor lighting query)',
        Accept: 'application/json',
      },
      body: `data=${encodeURIComponent(ql)}`,
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Overpass HTTP ${res.status}`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('json')) {
      const text = await res.text();
      if (text.trim().startsWith('{')) {
        const parsed = JSON.parse(text) as OverpassResponse;
        return { elements: validateOverpassJson(parsed), endpointUsed: endpoint };
      }
      throw new Error(`Overpass returned non-JSON (${contentType || 'busy'})`);
    }

    const json = (await res.json()) as OverpassResponse;
    return {
      elements: validateOverpassJson(json),
      endpointUsed: endpoint,
    };
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function queryOverpassWithFallback(
  ql: string,
  endpoints: string[]
): Promise<{
  ok: boolean;
  elements: OverpassElement[];
  endpointUsed?: string;
  error?: string;
}> {
  let lastError = 'Overpass API unavailable';
  const [primary, ...backups] = endpoints;
  const raceController = new AbortController();

  // Hedged failover: start primary first (respects public rate limits when fast),
  // and if primary fails or takes >3.5s, launch backup mirrors (including ovp.dresel.systems) in parallel.
  const primaryPromise = fetchSingleOverpassMirror(primary, ql, 14_000, raceController.signal).catch(
    (err) => {
      const msg = err instanceof Error ? err.message : 'timeout';
      if (msg !== 'cancelled') {
        lastError = msg;
        console.warn(`[Overpass] Primary mirror ${primary} unavailable (${msg}).`);
      }
      throw err;
    }
  );

  let hedgeTimer: ReturnType<typeof setTimeout> | null = null;
  let triggerBackups!: () => void;
  const startBackupsGate = new Promise<void>((resolve) => {
    triggerBackups = resolve;
  });

  // Trigger backup race either after 3.5s if primary is slow, or immediately if primary fails
  hedgeTimer = setTimeout(() => triggerBackups(), 3_500);
  primaryPromise.then(
    () => {
      if (hedgeTimer) clearTimeout(hedgeTimer);
      raceController.abort();
    },
    () => {
      if (hedgeTimer) clearTimeout(hedgeTimer);
      triggerBackups();
    }
  );

  const backupPromises = backups.map((endpoint) =>
    startBackupsGate.then(() => {
      if (raceController.signal.aborted) {
        throw new Error('cancelled');
      }
      return fetchSingleOverpassMirror(endpoint, ql, 14_000, raceController.signal).catch((err) => {
        const msg = err instanceof Error ? err.message : 'timeout';
        if (msg !== 'cancelled') {
          console.warn(`[Overpass] Backup mirror ${endpoint} unavailable (${msg}).`);
        }
        throw err;
      });
    })
  );

  try {
    const winner = await Promise.any([primaryPromise, ...backupPromises]);
    if (hedgeTimer) clearTimeout(hedgeTimer);
    raceController.abort();
    return { ok: true, elements: winner.elements, endpointUsed: winner.endpointUsed };
  } catch (aggErr) {
    if (hedgeTimer) clearTimeout(hedgeTimer);
    raceController.abort();
    if (aggErr instanceof AggregateError && aggErr.errors.length > 0) {
      const nonCancelled = aggErr.errors.find(
        (e) => !(e instanceof Error && e.message === 'cancelled')
      );
      if (nonCancelled) {
        lastError = nonCancelled instanceof Error ? nonCancelled.message : String(nonCancelled);
      }
    }
    console.warn(
      `[Overpass] All Overpass mirrors temporarily unavailable (${lastError}). Returning graceful Data unavailable.`
    );
    return { ok: false, elements: [], error: lastError };
  }
}

export async function fetchRouteLightingFromOverpass(params: {
  routeId: string;
  coordinates: LatLngPoint[];
}): Promise<RouteLightingOverlayData> {
  const { routeId, coordinates } = params;
  const nowIso = new Date().toISOString();

  if (!Array.isArray(coordinates) || coordinates.length < 2) {
    return {
      routeId,
      status: 'unavailable',
      source: OVERPASS_SOURCE_LABEL,
      retrievedAt: nowIso,
      cached: false,
      error: 'Insufficient route coordinates to query lighting data.',
      communityDisclaimer: COMMUNITY_DISCLAIMER,
      lamps: [],
      roadSegments: [],
      stats: buildEmptyStats(0, 'Route geometry missing.'),
    };
  }

  const totalLengthMeters = Math.round(computePolylineLengthMeters(coordinates));
  if (totalLengthMeters > MAX_CORRIDOR_LENGTH_METERS) {
    return {
      routeId,
      status: 'too_long',
      source: OVERPASS_SOURCE_LABEL,
      retrievedAt: nowIso,
      cached: false,
      error: `Route length (${(totalLengthMeters / 1000).toFixed(1)} km) exceeds the ${(MAX_CORRIDOR_LENGTH_METERS / 1000).toFixed(0)} km corridor query limit to avoid overloading OpenStreetMap Overpass.`,
      communityDisclaimer: COMMUNITY_DISCLAIMER,
      lamps: [],
      roadSegments: [],
      stats: buildEmptyStats(
        totalLengthMeters,
        'Overpass corridor lighting query is limited to routes under 35 km.'
      ),
    };
  }

  const sampled = sampleRoutePolyline(coordinates, 20);
  const cacheKey = buildRouteCacheKey(sampled);
  const nowMs = Date.now();

  const cached = lightingCache.get(cacheKey);
  if (cached && cached.expiresAt > nowMs) {
    return {
      ...cached.data,
      routeId,
      cached: true,
    };
  }

  const pending = inFlightRequests.get(cacheKey);
  if (pending) {
    const shared = await pending;
    return { ...shared, routeId };
  }

  const work = (async (): Promise<RouteLightingOverlayData> => {
    const ql = buildOverpassQuery(coordinates);
    const endpoints = getOverpassEndpointsForRoute(coordinates);
    const response = await queryOverpassWithFallback(ql, endpoints);
    const retrievedAt = new Date().toISOString();

    if (!response.ok) {
      return {
        routeId,
        status: 'unavailable',
        source: OVERPASS_SOURCE_LABEL,
        retrievedAt,
        cached: false,
        error: `OpenStreetMap Overpass API could not be reached (${response.error || 'timeout'}). No lighting values were invented.`,
        communityDisclaimer: COMMUNITY_DISCLAIMER,
        lamps: [],
        roadSegments: [],
        stats: buildEmptyStats(
          totalLengthMeters,
          'Overpass API unavailable — lighting coverage is marked Data unavailable.'
        ),
      };
    }

    const lamps: OsmStreetLampMarker[] = [];
    const roadSegments: OsmLitRoadSegment[] = [];
    const seenLampIds = new Set<number>();
    const seenWayIds = new Set<number>();

    for (const el of response.elements) {
      const tags = el.tags || {};

      if (
        el.type === 'node' &&
        tags.highway === 'street_lamp' &&
        typeof el.lat === 'number' &&
        typeof el.lon === 'number' &&
        !seenLampIds.has(el.id)
      ) {
        // Strictly retain streetlights within LAMP_AROUND_METERS of the selected route polyline
        if (pointToPolylineMeters({ lat: el.lat, lng: el.lon }, coordinates) > LAMP_AROUND_METERS) {
          continue;
        }
        seenLampIds.add(el.id);
        lamps.push({
          osmType: 'node',
          osmId: el.id,
          lat: el.lat,
          lng: el.lon,
          tags,
          osmTimestamp: el.timestamp || null,
          osmVersion: el.version,
          retrievedAt,
          source: OVERPASS_SOURCE_LABEL,
          dataQuality: 'Mapped',
          osmUrl: `https://www.openstreetmap.org/node/${el.id}`,
        });
      } else if (
        el.type === 'way' &&
        tags.highway &&
        Array.isArray(el.geometry) &&
        el.geometry.length >= 2 &&
        !seenWayIds.has(el.id)
      ) {
        const litTag = normalizeLitTag(tags.lit);
        if (!litTag) continue;

        const segCoords: LatLngPoint[] = el.geometry.map((pt) => ({
          lat: pt.lat,
          lng: pt.lon,
        }));
        // Strictly retain lit/unlit road segments along the selected route corridor
        if (!isWayNearRoute(segCoords, coordinates, WAY_AROUND_METERS)) {
          continue;
        }
        seenWayIds.add(el.id);

        roadSegments.push({
          osmType: 'way',
          osmId: el.id,
          name: tags.name || null,
          highway: tags.highway,
          litTag,
          coordinates: segCoords,
          lengthMeters: Math.round(computePolylineLengthMeters(segCoords)),
          tags,
          osmTimestamp: el.timestamp || null,
          osmVersion: el.version,
          retrievedAt,
          source: OVERPASS_SOURCE_LABEL,
          dataQuality: 'Mapped',
          osmUrl: `https://www.openstreetmap.org/way/${el.id}`,
        });
      }
    }

    // Compute exact coverage stats using ALL retrieved ways before capping visual overlay payload
    const stats = computeRouteLightingCoverage(coordinates, roadSegments, lamps.length);

    // Cap rendered markers/polylines gently for crisp map performance while keeping full count in stats
    const limitedLamps =
      lamps.length > MAX_LAMPS_RETURNED
        ? lamps.filter((_, idx) => idx % Math.ceil(lamps.length / MAX_LAMPS_RETURNED) === 0)
        : lamps;
    const limitedRoadSegments = roadSegments.slice(0, MAX_ROAD_SEGMENTS_RETURNED);

    const payload: RouteLightingOverlayData = {
      routeId,
      status: 'ok',
      source: OVERPASS_SOURCE_LABEL,
      endpointUsed: response.endpointUsed,
      retrievedAt,
      cached: false,
      communityDisclaimer: COMMUNITY_DISCLAIMER,
      lamps: limitedLamps,
      roadSegments: limitedRoadSegments,
      stats,
    };

    if (lightingCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = lightingCache.keys().next().value;
      if (oldestKey) lightingCache.delete(oldestKey);
    }
    lightingCache.set(cacheKey, {
      expiresAt: Date.now() + CACHE_TTL_MS,
      data: payload,
    });

    return payload;
  })();

  inFlightRequests.set(cacheKey, work);
  try {
    return await work;
  } finally {
    inFlightRequests.delete(cacheKey);
  }
}
