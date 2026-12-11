import type { WorldwidePlace } from './src/types/navigation.ts';

export interface ReverseGeocodeResult {
  streetName: string;
  displayName: string;
  city?: string;
  region?: string;
  country?: string;
}

/**
 * Replaceable geocoding provider interface.
 * Swap NominatimGeocodingProvider for Photon, Pelias, Mapbox, or Google Geocoding
 * without changing route handlers or UI components.
 */
export interface GeocodingProvider {
  readonly id: string;
  readonly name: string;
  readonly attribution: string;
  searchPlaces(query: string): Promise<WorldwidePlace[]>;
  reverseGeocode(lat: number, lng: number): Promise<ReverseGeocodeResult>;
}

interface NominatimAddress {
  road?: string;
  pedestrian?: string;
  neighbourhood?: string;
  suburb?: string;
  hamlet?: string;
  village?: string;
  town?: string;
  city?: string;
  municipality?: string;
  city_district?: string;
  county?: string;
  state_district?: string;
  state?: string;
  province?: string;
  region?: string;
  country?: string;
  country_code?: string;
}

interface NominatimSearchItem {
  place_id: number;
  display_name: string;
  name?: string;
  lat: string;
  lon: string;
  type?: string;
  class?: string;
  address?: NominatimAddress;
}

const NOMINATIM_APP_USER_AGENT =
  'LuminaRoute/1.0 (https://luminaroute.app; geocoding@luminaroute.app)';
const MIN_NOMINATIM_INTERVAL_MS = 1100; // Strictly respects <= 1 req/sec app-wide policy
const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;

function extractCity(addr?: NominatimAddress): string | undefined {
  if (!addr) return undefined;
  return (
    addr.city ||
    addr.town ||
    addr.village ||
    addr.municipality ||
    addr.city_district ||
    addr.suburb ||
    addr.hamlet ||
    undefined
  );
}

function extractRegion(addr?: NominatimAddress): string | undefined {
  if (!addr) return undefined;
  return (
    addr.state ||
    addr.province ||
    addr.region ||
    addr.state_district ||
    addr.county ||
    undefined
  );
}

export class NominatimGeocodingProvider implements GeocodingProvider {
  readonly id = 'nominatim';
  readonly name = 'OpenStreetMap Nominatim';
  readonly attribution = 'Geocoding © OpenStreetMap contributors (Nominatim)';

  private searchCache = new Map<string, { ts: number; data: WorldwidePlace[] }>();
  private reverseCache = new Map<string, { ts: number; data: ReverseGeocodeResult }>();
  private queueChain: Promise<void> = Promise.resolve();
  private lastRequestCompletedAt = 0;

  /**
   * Serializes all outbound HTTP requests to Nominatim across the entire application
   * so consecutive requests are always spaced by at least MIN_NOMINATIM_INTERVAL_MS (> 1s).
   */
  private enqueueRateLimited<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queueChain.then(async () => {
      const now = Date.now();
      const elapsed = now - this.lastRequestCompletedAt;
      if (this.lastRequestCompletedAt > 0 && elapsed < MIN_NOMINATIM_INTERVAL_MS) {
        await new Promise((resolve) =>
          setTimeout(resolve, MIN_NOMINATIM_INTERVAL_MS - elapsed)
        );
      }
      try {
        return await task();
      } finally {
        this.lastRequestCompletedAt = Date.now();
      }
    });

    // Keep queue chain alive even if an individual request throws
    this.queueChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private setBoundedCache<V>(map: Map<string, { ts: number; data: V }>, key: string, data: V): void {
    if (map.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        map.delete(oldestKey);
      }
    }
    map.set(key, { ts: Date.now(), data });
  }

  async searchPlaces(query: string): Promise<WorldwidePlace[]> {
    const clean = query.trim();
    if (clean.length < 2) return [];

    const cacheKey = clean.toLowerCase().replace(/\s+/g, ' ');
    const cached = this.searchCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.data;
    }

    return this.enqueueRateLimited(async () => {
      // Re-check cache in case a duplicate queued request just populated it
      const postWaitCached = this.searchCache.get(cacheKey);
      if (postWaitCached && Date.now() - postWaitCached.ts < CACHE_TTL_MS) {
        return postWaitCached.data;
      }

      const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(
        clean
      )}&format=jsonv2&limit=8&addressdetails=1&accept-language=en`;

      const res = await fetch(url, {
        headers: {
          'User-Agent': NOMINATIM_APP_USER_AGENT,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(7000),
      });

      if (!res.ok) {
        throw new Error(`Nominatim search failed (HTTP ${res.status})`);
      }

      const raw = (await res.json()) as NominatimSearchItem[];
      const results: WorldwidePlace[] = raw.map((item) => {
        const addr = item.address;
        const shortName = item.name?.trim() || item.display_name.split(',')[0].trim();
        const city = extractCity(addr);
        const region = extractRegion(addr);
        const country = addr?.country;
        const countryCode = addr?.country_code?.toUpperCase();

        return {
          id: `osm-${item.place_id}`,
          name: shortName,
          displayName: item.display_name,
          city,
          region,
          country,
          countryCode,
          lat: Number(item.lat),
          lng: Number(item.lon),
          type: item.type || item.class,
        };
      });

      this.setBoundedCache(this.searchCache, cacheKey, results);
      return results;
    });
  }

  async reverseGeocode(lat: number, lng: number): Promise<ReverseGeocodeResult> {
    const cacheKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
    const cached = this.reverseCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.data;
    }

    try {
      return await this.enqueueRateLimited(async () => {
        const postWaitCached = this.reverseCache.get(cacheKey);
        if (postWaitCached && Date.now() - postWaitCached.ts < CACHE_TTL_MS) {
          return postWaitCached.data;
        }

        const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=jsonv2&addressdetails=1&accept-language=en`;
        const res = await fetch(url, {
          headers: {
            'User-Agent': NOMINATIM_APP_USER_AGENT,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) {
          throw new Error(`Nominatim reverse failed (HTTP ${res.status})`);
        }
        const data = (await res.json()) as {
          display_name?: string;
          address?: NominatimAddress;
        };
        const addr = data.address;
        const streetName =
          addr?.road ||
          addr?.pedestrian ||
          addr?.neighbourhood ||
          addr?.suburb ||
          extractCity(addr) ||
          'Nearby Street';

        const result: ReverseGeocodeResult = {
          streetName,
          displayName: data.display_name || `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
          city: extractCity(addr),
          region: extractRegion(addr),
          country: addr?.country,
        };
        this.setBoundedCache(this.reverseCache, cacheKey, result);
        return result;
      });
    } catch {
      return {
        streetName: `Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
        displayName: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
      };
    }
  }
}

// Active geocoding provider instance — replaceable via environment/config without modifying callers.
export const activeGeocodingProvider: GeocodingProvider = new NominatimGeocodingProvider();
