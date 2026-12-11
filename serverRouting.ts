import type { LatLngPoint } from './src/types/navigation.ts';

export interface GeoJsonLineString {
  type: 'LineString';
  coordinates: Array<[number, number]>;
}

export interface RawRoutingStep {
  instruction: string;
  streetName: string;
  distanceMeters: number;
  durationSeconds: number;
}

export interface RawDrivingRoute {
  index: number;
  summary: string;
  distanceMeters: number;
  durationSeconds: number;
  geometry: GeoJsonLineString;
  steps: RawRoutingStep[];
}

/**
 * Configurable RoutingProvider interface.
 * Swap OsrmRoutingProvider for GraphHopper, Valhalla, Mapbox Directions, or a self-hosted OSRM instance
 * by setting OSRM_BASE_URL or providing another RoutingProvider implementation.
 */
export interface RoutingProvider {
  readonly id: string;
  readonly name: string;
  readonly attribution: string;
  readonly supportsLiveTraffic: boolean;
  fetchDrivingRoutes(origin: LatLngPoint, destination: LatLngPoint): Promise<RawDrivingRoute[]>;
}

interface OsrmApiRoute {
  distance: number;
  duration: number;
  geometry: GeoJsonLineString;
  legs: Array<{
    summary?: string;
    steps?: Array<{
      name?: string;
      distance: number;
      duration: number;
      maneuver?: { type?: string; modifier?: string };
    }>;
  }>;
}

interface OsrmApiResponse {
  code?: string;
  message?: string;
  routes?: OsrmApiRoute[];
}

const DEFAULT_OSRM_BASE_URL = 'https://router.project-osrm.org';
const MIN_OSRM_INTERVAL_MS = 1000;
const ROUTE_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 300;

export class OsrmRoutingProvider implements RoutingProvider {
  readonly id = 'osrm-driving';
  readonly name = 'OSRM Driving Service';
  readonly attribution = 'Routing by OSRM (router.project-osrm.org) · No live traffic data';
  readonly supportsLiveTraffic = false;

  private readonly baseUrl: string;
  private readonly profile: string;
  private cache = new Map<string, { ts: number; data: RawDrivingRoute[] }>();
  private queueChain: Promise<void> = Promise.resolve();
  private lastRequestCompletedAt = 0;

  constructor(options?: { baseUrl?: string; profile?: string }) {
    const rawBase = options?.baseUrl?.trim() || DEFAULT_OSRM_BASE_URL;
    this.baseUrl = rawBase.replace(/\/+$/, '');
    this.profile = options?.profile || 'driving';
  }

  private enqueueRateLimited<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queueChain.then(async () => {
      const now = Date.now();
      const elapsed = now - this.lastRequestCompletedAt;
      if (this.lastRequestCompletedAt > 0 && elapsed < MIN_OSRM_INTERVAL_MS) {
        await new Promise((resolve) =>
          setTimeout(resolve, MIN_OSRM_INTERVAL_MS - elapsed)
        );
      }
      try {
        return await task();
      } finally {
        this.lastRequestCompletedAt = Date.now();
      }
    });

    this.queueChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private setCache(key: string, data: RawDrivingRoute[]): void {
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, { ts: Date.now(), data });
  }

  async fetchDrivingRoutes(
    origin: LatLngPoint,
    destination: LatLngPoint
  ): Promise<RawDrivingRoute[]> {
    const coordStr = `${origin.lng.toFixed(6)},${origin.lat.toFixed(6)};${destination.lng.toFixed(6)},${destination.lat.toFixed(6)}`;
    const cacheKey = `${this.profile}:${coordStr}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.ts < ROUTE_CACHE_TTL_MS) {
      return cached.data;
    }

    return this.enqueueRateLimited(async () => {
      const postWait = this.cache.get(cacheKey);
      if (postWait && Date.now() - postWait.ts < ROUTE_CACHE_TTL_MS) {
        return postWait.data;
      }

      const url = `${this.baseUrl}/route/v1/${this.profile}/${coordStr}?alternatives=3&steps=true&geometries=geojson&overview=full`;

      const res = await fetch(url, {
        headers: {
          'User-Agent': 'StreetSmartNavigation/1.0',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(9000),
      });

      let json: OsrmApiResponse | null = null;
      try {
        json = (await res.json()) as OsrmApiResponse;
      } catch {
        // Non-JSON response
      }

      if (!res.ok) {
        if (json?.code === 'NoRoute' || json?.code === 'NoSegment') {
          this.setCache(cacheKey, []);
          return [];
        }
        throw new Error(
          json?.message || `OSRM routing service returned HTTP ${res.status}`
        );
      }

      if (!json || json.code === 'NoRoute' || json.code === 'NoSegment') {
        this.setCache(cacheKey, []);
        return [];
      }

      if (json.code !== 'Ok' || !Array.isArray(json.routes)) {
        throw new Error(json.message || `Unexpected OSRM status: ${json.code || 'unknown'}`);
      }

      const parsed: RawDrivingRoute[] = json.routes
        .filter(
          (r) =>
            r.geometry &&
            r.geometry.type === 'LineString' &&
            Array.isArray(r.geometry.coordinates) &&
            r.geometry.coordinates.length >= 2
        )
        .map((r, index) => {
          const summary =
            r.legs
              ?.map((leg) => leg.summary?.trim())
              .filter(Boolean)
              .join(' → ') || `Corridor ${index + 1}`;

          const rawSteps = r.legs?.flatMap((leg) => leg.steps || []) || [];
          const steps: RawRoutingStep[] = rawSteps.map((st) => {
            const action = st.maneuver?.type
              ? st.maneuver.type.replace(/_/g, ' ')
              : 'Continue';
            const mod = st.maneuver?.modifier ? ` ${st.maneuver.modifier}` : '';
            const streetName = st.name?.trim() || 'Local road';
            return {
              instruction: `${action.charAt(0).toUpperCase() + action.slice(1)}${mod} onto ${streetName}`,
              streetName,
              distanceMeters: Math.round(st.distance),
              durationSeconds: Math.round(st.duration),
            };
          });

          return {
            index,
            summary,
            distanceMeters: r.distance,
            durationSeconds: r.duration,
            geometry: r.geometry,
            steps,
          };
        });

      this.setCache(cacheKey, parsed);
      return parsed;
    });
  }
}

// Configurable active routing provider (replaceable via OSRM_BASE_URL or custom RoutingProvider class)
export const activeRoutingProvider: RoutingProvider = new OsrmRoutingProvider({
  baseUrl: process.env.OSRM_BASE_URL,
  profile: 'driving',
});
