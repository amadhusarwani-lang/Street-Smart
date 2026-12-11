import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpDown,
  Bike,
  BookmarkPlus,
  Bus,
  Car,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Eye,
  Footprints,
  Lightbulb,
  LightbulbOff,
  Loader2,
  LocateFixed,
  MapPin,
  Moon,
  RefreshCw,
  Search,
  ShieldCheck,
  Trees,
  X,
} from 'lucide-react';
import { fetchApiJson } from '../lib/apiClient';
import type {
  CityRegion,
  ComputedRouteOption,
  IndicatorConfidence,
  PublicReport,
  RouteCriteria,
  RouteLightingOverlayData,
  SafetyIndicator,
  TransportMode,
  WorldwidePlace,
} from '../types/navigation';

interface RoutePlannerPanelProps {
  activeRegion: CityRegion;
  isOfflineSectorActive: boolean;
  onExitOfflineSector: () => void;
  originNodeId: string;
  destinationNodeId: string;
  onChangeOrigin: (nodeId: string) => void;
  onChangeDestination: (nodeId: string) => void;
  onSwapEndpoints: () => void;
  // Worldwide search state
  worldwideOrigin: WorldwidePlace | null;
  worldwideDestination: WorldwidePlace | null;
  onSelectWorldwideOrigin: (place: WorldwidePlace) => void;
  onSelectWorldwideDestination: (place: WorldwidePlace) => void;
  isRoutingLoading: boolean;
  routingError: string | null;
  routingNotice: string | null;
  onRetryRouting?: () => void;
  onDownloadWorldwideArea: (place: WorldwidePlace) => void;
  // Modes & overlays
  transportMode: TransportMode;
  onChangeMode: (mode: TransportMode) => void;
  nightSafetyMode: boolean;
  onToggleNightSafety: () => void;
  showLightingOverlay: boolean;
  onToggleLightingOverlay: () => void;
  showBusNetwork: boolean;
  onToggleBusNetwork: () => void;
  routes: ComputedRouteOption[];
  selectedRouteId: string | null;
  onSelectRoute: (routeId: string) => void;
  preferredCriteria: RouteCriteria;
  onSaveCustomRoute: (route: ComputedRouteOption, customName: string) => void;
  isOfflineActive: boolean;
  isRegionDownloaded: boolean;
  onOpenOfflineManager: () => void;
  // Traceable Overpass lighting data for selected route
  selectedRouteLighting: RouteLightingOverlayData | null;
  isLightingLoading: boolean;
  onRetryLighting?: () => void;
  routeStreetlightReports: PublicReport[];
  onReportBrokenStreetlight: () => void;
  onMarkStreetlightRepaired: (reportId: string) => void;
}

const SELECTED_ROUTE_COLOR = '#F97316';
const ALT_ROUTE_COLORS = ['#38BDF8', '#10B981', '#A855F7', '#EC4899'];

const MODE_OPTIONS: Array<{ id: TransportMode; label: string; icon: React.FC<{ className?: string }> }> = [
  { id: 'walk', label: 'Walk', icon: Footprints },
  { id: 'bike', label: 'Bike', icon: Bike },
  { id: 'bus', label: 'Bus', icon: Bus },
  { id: 'car', label: 'Car', icon: Car },
];

function formatDistance(meters: number): string {
  return `${(meters / 1000).toFixed(2)} km`;
}

function formatStepDuration(durationMinutes: number, durationSeconds?: number): string {
  if (typeof durationSeconds === 'number' && Number.isFinite(durationSeconds)) {
    if (durationSeconds < 45) {
      return `${Math.max(1, Math.round(durationSeconds))}s`;
    }
    return `${Math.max(1, Math.round(durationSeconds / 60))} min`;
  }
  return durationMinutes < 1 ? '<1 min' : `${durationMinutes} min`;
}

function formatPlaceHierarchy(place: WorldwidePlace): string {
  const parts = [place.city, place.region, place.country].filter(
    (part, idx, arr): part is string => Boolean(part) && arr.indexOf(part) === idx
  );
  if (parts.length > 0) return parts.join(' · ');
  return place.displayName;
}

function formatConfidenceLabel(c: IndicatorConfidence): string {
  if (c === 'high') return 'High';
  if (c === 'medium') return 'Medium';
  if (c === 'low') return 'Low';
  return 'None';
}

function formatIndicatorTime(iso: string | null): string {
  if (!iso) return 'Unavailable';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function IndicatorIcon({ id }: { id: SafetyIndicator['id'] }) {
  if (id === 'lighting') return <Lightbulb className="w-3.5 h-3.5 text-amber-500 shrink-0" />;
  if (id === 'pedestrian') return <Footprints className="w-3.5 h-3.5 text-sky-500 shrink-0" />;
  if (id === 'green_spaces') return <Trees className="w-3.5 h-3.5 text-emerald-500 shrink-0" />;
  if (id === 'hazards') return <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0" />;
  return <Eye className="w-3.5 h-3.5 text-indigo-400 shrink-0" />;
}

const WorldwidePlaceSearchInput: React.FC<{
  id: string;
  label: string;
  placeholder: string;
  selectedPlace: WorldwidePlace | null;
  onSelect: (place: WorldwidePlace) => void;
  disabled?: boolean;
  allowGps?: boolean;
}> = ({ id, label, placeholder, selectedPlace, onSelect, disabled, allowGps }) => {
  const [query, setQuery] = useState(selectedPlace?.name || '');
  const [results, setResults] = useState<WorldwidePlace[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [lastSearchedQuery, setLastSearchedQuery] = useState('');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setQuery(selectedPlace?.name || '');
  }, [selectedPlace?.id, selectedPlace?.name, selectedPlace?.lat, selectedPlace?.lng]);

  // Explicit user-triggered search only (NO autocomplete while typing)
  const executeSearch = async () => {
    const clean = query.trim();
    if (disabled) return;
    if (clean.length < 2) {
      setSearchError('Enter at least 2 characters, then press Enter or Search.');
      setResults([]);
      setHasSearched(false);
      setOpen(true);
      return;
    }

    setSearching(true);
    setSearchError(null);
    setHasSearched(false);
    setLastSearchedQuery(clean);
    setOpen(true);

    try {
      const res = await fetchApiJson<{ results?: WorldwidePlace[]; error?: string }>(
        `/api/geocode/search?q=${encodeURIComponent(clean)}`
      );
      if (!res.ok) {
        setResults([]);
        setSearchError(res.error || 'Geocoding service returned an error.');
      } else {
        setResults(res.data.results || []);
        setHasSearched(true);
      }
    } catch {
      setResults([]);
      setSearchError('Unable to reach Nominatim geocoding service. Check connection and retry.');
    } finally {
      setSearching(false);
    }
  };

  const handleUseGps = () => {
    if (!navigator.geolocation || disabled) return;
    setSearching(true);
    setSearchError(null);
    setOpen(false);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        let labelName = `My Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
        let city: string | undefined;
        let region: string | undefined;
        let country: string | undefined;
        let displayName = labelName;
        try {
          const res = await fetchApiJson<{
            streetName?: string;
            displayName?: string;
            city?: string;
            region?: string;
            country?: string;
          }>(`/api/geocode/reverse?lat=${lat}&lng=${lng}`);
          if (res.ok) {
            const info = res.data;
            if (info.streetName) labelName = info.streetName;
            if (info.displayName) displayName = info.displayName;
            city = info.city;
            region = info.region;
            country = info.country;
          }
        } catch {
          // Keep coordinate label
        }
        onSelect({
          id: `gps-${Date.now()}`,
          name: labelName,
          displayName,
          city,
          region,
          country,
          lat,
          lng,
        });
        setSearching(false);
      },
      () => {
        setSearching(false);
        setSearchError('GPS location permission denied or unavailable.');
        setOpen(true);
      },
      { enableHighAccuracy: true, timeout: 5000 }
    );
  };

  return (
    <div className="relative flex-1 min-w-0">
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1 min-w-0">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id={id}
            type="text"
            aria-label={label}
            disabled={disabled}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (searchError) setSearchError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void executeSearch();
              }
            }}
            placeholder={placeholder}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/80 pl-8 pr-7 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-50"
          />
          {query && !disabled && (
            <button
              type="button"
              aria-label={`Clear ${label}`}
              onClick={() => {
                setQuery('');
                setResults([]);
                setSearchError(null);
                setHasSearched(false);
                setOpen(false);
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => void executeSearch()}
          disabled={disabled || searching}
          className="rounded-lg bg-slate-900 dark:bg-amber-500 px-2.5 py-2 text-xs font-semibold text-white dark:text-slate-950 hover:opacity-90 disabled:opacity-40 whitespace-nowrap shrink-0"
        >
          {searching ? '...' : 'Search'}
        </button>

        {allowGps && (
          <button
            type="button"
            onClick={handleUseGps}
            disabled={disabled || searching}
            title="Use current GPS location"
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-2 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white disabled:opacity-40 shrink-0"
          >
            <LocateFixed className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Selected Coordinates Readout */}
      {selectedPlace && !open && (
        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <span className="truncate">
            {[selectedPlace.city, selectedPlace.region, selectedPlace.country]
              .filter(Boolean)
              .join(', ') || selectedPlace.displayName}
          </span>
          <span className="font-mono-tabular shrink-0 text-amber-600 dark:text-amber-400">
            {selectedPlace.lat.toFixed(4)}, {selectedPlace.lng.toFixed(4)}
          </span>
        </div>
      )}

      {/* Search Results / Loading / Error / No-Results Panel */}
      {open && (
        <div className="mt-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
          <div className="flex items-center justify-between px-3 py-1.5 bg-slate-50 dark:bg-slate-950/70 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
            <span>
              {searching
                ? 'Searching OpenStreetMap Nominatim...'
                : searchError
                  ? 'Search error'
                  : `${results.length} matching location${results.length === 1 ? '' : 's'}`}
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              Close
            </button>
          </div>

          {searching && (
            <div className="px-3 py-3 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <Loader2 className="w-4 h-4 animate-spin text-amber-500 shrink-0" />
              <span>Querying OpenStreetMap Nominatim...</span>
            </div>
          )}

          {!searching && searchError && (
            <div className="p-3 space-y-2">
              <div className="flex items-start gap-2 text-xs text-rose-600 dark:text-rose-400">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{searchError}</span>
              </div>
              <button
                type="button"
                onClick={() => void executeSearch()}
                className="text-xs font-semibold text-amber-600 dark:text-amber-400 hover:underline"
              >
                Retry search
              </button>
            </div>
          )}

          {!searching && !searchError && hasSearched && results.length === 0 && (
            <div className="p-3 text-xs text-slate-600 dark:text-slate-300 space-y-1">
              <p className="font-medium">No matching locations found for &ldquo;{lastSearchedQuery}&rdquo;.</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Try including the city, state, or country name (for example: &ldquo;London, UK&rdquo; or &ldquo;Bengaluru, India&rdquo;).
              </p>
            </div>
          )}

          {!searching && !searchError && results.length > 0 && (
            <div className="max-h-60 overflow-y-auto thin-scroll divide-y divide-slate-100 dark:divide-slate-800">
              {results.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onSelect(item);
                    setQuery(item.name);
                    setOpen(false);
                  }}
                  className="w-full text-left px-3 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                      {item.name}
                    </span>
                    <span className="font-mono-tabular text-[11px] text-amber-600 dark:text-amber-400 shrink-0">
                      {item.lat.toFixed(4)}, {item.lng.toFixed(4)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate mt-0.5">
                    {formatPlaceHierarchy(item)}
                  </div>
                  <div className="text-[10px] text-slate-400 dark:text-slate-500 truncate">
                    {item.displayName}
                  </div>
                </button>
              ))}
            </div>
          )}

          <div className="px-3 py-1.5 bg-slate-50 dark:bg-slate-950/70 border-t border-slate-200 dark:border-slate-800 text-[10px] text-slate-400 dark:text-slate-500">
            Geocoding © OpenStreetMap contributors (Nominatim)
          </div>
        </div>
      )}
    </div>
  );
};

export const RoutePlannerPanel: React.FC<RoutePlannerPanelProps> = ({
  activeRegion,
  isOfflineSectorActive,
  onExitOfflineSector,
  originNodeId,
  destinationNodeId,
  onChangeOrigin,
  onChangeDestination,
  onSwapEndpoints,
  worldwideOrigin,
  worldwideDestination,
  onSelectWorldwideOrigin,
  onSelectWorldwideDestination,
  isRoutingLoading,
  routingError,
  routingNotice,
  onRetryRouting,
  onDownloadWorldwideArea,
  transportMode,
  onChangeMode,
  nightSafetyMode,
  onToggleNightSafety,
  showLightingOverlay,
  onToggleLightingOverlay,
  showBusNetwork,
  onToggleBusNetwork,
  routes,
  selectedRouteId,
  onSelectRoute,
  preferredCriteria,
  onSaveCustomRoute,
  isOfflineActive,
  isRegionDownloaded,
  onOpenOfflineManager,
  selectedRouteLighting,
  isLightingLoading,
  onRetryLighting,
  routeStreetlightReports,
  onReportBrokenStreetlight,
  onMarkStreetlightRepaired,
}) => {
  const [expandedStepsId, setExpandedStepsId] = useState<string | null>(null);
  const [showSafetyBreakdown, setShowSafetyBreakdown] = useState<boolean>(nightSafetyMode);
  const [savingRouteId, setSavingRouteId] = useState<string | null>(null);
  const [routeNameDraft, setRouteNameDraft] = useState('');

  useEffect(() => {
    if (nightSafetyMode) {
      setShowSafetyBreakdown(true);
    }
  }, [nightSafetyMode]);

  const selectedRoute = routes.find((r) => r.id === selectedRouteId) || routes[0] || null;
  let altColorCursor = 0;

  return (
    <div className="flex flex-col h-full overflow-y-auto thin-scroll">
      {/* Worldwide Location Search & Mode Controls */}
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-400">
            Worldwide Location Search
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            © OpenStreetMap
          </span>
        </div>

        {isOfflineActive && !isOfflineSectorActive && (
          <div className="rounded-lg border border-amber-300 dark:border-amber-700/70 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-900 dark:text-amber-200 space-y-2">
            <p className="font-medium">
              Offline mode is active. Open a downloaded offline map sector to compute routes without internet.
            </p>
            <button
              type="button"
              onClick={onOpenOfflineManager}
              className="inline-flex items-center gap-1.5 font-semibold underline hover:no-underline"
            >
              Open Offline Maps Manager
            </button>
          </div>
        )}

        {/* Origin / Destination selectors */}
        {isOfflineSectorActive ? (
          <div className="space-y-2.5 pt-1">
            <div className="rounded-lg border border-amber-300/70 dark:border-amber-700/70 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <div className="font-semibold text-slate-900 dark:text-white truncate">
                  Offline Map: {activeRegion.name}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {isRegionDownloaded ? 'Cached on device' : 'Local sector'}
                </div>
              </div>
              {!isOfflineActive && (
                <button
                  type="button"
                  onClick={onExitOfflineSector}
                  className="text-xs font-semibold text-amber-600 dark:text-amber-400 hover:underline whitespace-nowrap"
                >
                  Worldwide Search
                </button>
              )}
            </div>

            <div className="relative space-y-2">
              <div className="flex items-center gap-2">
                <MapPin className="w-4 h-4 text-slate-500 shrink-0" />
                <select
                  aria-label="Starting point"
                  value={originNodeId}
                  onChange={(e) => onChangeOrigin(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/80 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                >
                  {activeRegion.nodes.map((n) => (
                    <option key={n.id} value={n.id} disabled={n.id === destinationNodeId}>
                      {n.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2">
                <MapPin className="w-4 h-4 text-amber-500 shrink-0" />
                <select
                  aria-label="Destination"
                  value={destinationNodeId}
                  onChange={(e) => onChangeDestination(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/80 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                >
                  {activeRegion.nodes.map((n) => (
                    <option key={n.id} value={n.id} disabled={n.id === originNodeId}>
                      {n.name}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={onSwapEndpoints}
                title="Swap origin and destination"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-1.5 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white shadow-sm"
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5 pt-0.5">
            <div className="flex items-start gap-2">
              <MapPin className="w-4 h-4 text-slate-400 shrink-0 mt-2.5" />
              <WorldwidePlaceSearchInput
                id="worldwide-origin-input"
                label="Starting point"
                placeholder="Start: city, address, landmark (press Enter)"
                selectedPlace={worldwideOrigin}
                onSelect={onSelectWorldwideOrigin}
                disabled={isOfflineActive}
                allowGps
              />
            </div>

            <div className="flex items-start gap-2">
              <MapPin className="w-4 h-4 text-amber-500 shrink-0 mt-2.5" />
              <WorldwidePlaceSearchInput
                id="worldwide-destination-input"
                label="Destination"
                placeholder="Destination: any city or country (press Enter)"
                selectedPlace={worldwideDestination}
                onSelect={onSelectWorldwideDestination}
                disabled={isOfflineActive}
              />
              <button
                type="button"
                onClick={onSwapEndpoints}
                title="Swap origin and destination"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-2 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white shrink-0"
              >
                <ArrowUpDown className="w-4 h-4" />
              </button>
            </div>

            {worldwideOrigin && !isOfflineActive && (
              <div className="flex items-center justify-between pt-0.5 text-xs">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Press Enter or Search to look up any global place
                </span>
                <button
                  type="button"
                  onClick={() => onDownloadWorldwideArea(worldwideOrigin)}
                  className="inline-flex items-center gap-1 font-semibold text-amber-600 dark:text-amber-400 hover:underline whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Save area offline</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Transport Mode Segmented Control */}
        <div className="grid grid-cols-4 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
          {MODE_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = transportMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeMode(opt.id)}
                className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>

        {!isOfflineSectorActive && transportMode !== 'car' && (
          <div className="text-[11px] text-amber-700 dark:text-amber-300/90 leading-snug pt-0.5">
            Public OSRM demo calculates driving road routes only (no separate walk/bike/bus speed or live traffic feed).
          </div>
        )}

        {transportMode === 'bus' && (
          <div className="text-xs text-slate-600 dark:text-slate-300 flex items-center justify-between pt-0.5">
            <span>
              {isOfflineSectorActive
                ? `Agency: ${activeRegion.transitAgency}`
                : 'Transit: Local OSM stops along driving corridor'}
            </span>
            {isOfflineSectorActive && (
              <span className="font-mono-tabular text-sky-700 dark:text-sky-400">
                {activeRegion.busLines.length} lines
              </span>
            )}
          </div>
        )}
      </div>

      {/* Night Safety & Map Layer Switches */}
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 space-y-2.5 bg-slate-50/70 dark:bg-slate-900/50">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Moon
              className={`w-4 h-4 shrink-0 ${
                nightSafetyMode ? 'text-amber-500' : 'text-slate-500 dark:text-slate-400'
              }`}
            />
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Night Safety Mode
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Ranks routes by mapped lights, pedestrian infra, hazards &amp; visibility
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={nightSafetyMode}
            onClick={onToggleNightSafety}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
              nightSafetyMode ? 'bg-amber-500' : 'bg-slate-300 dark:bg-slate-700'
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                nightSafetyMode ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        <div className="flex items-center gap-2 pt-0.5">
          <button
            type="button"
            onClick={onToggleLightingOverlay}
            aria-pressed={showLightingOverlay}
            className={`flex-1 flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              showLightingOverlay
                ? 'border-amber-400/70 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200'
                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Lightbulb className="w-3.5 h-3.5" />
            <span>Lighting Overlay: {showLightingOverlay ? 'On' : 'Off'}</span>
          </button>
          <button
            type="button"
            onClick={onToggleBusNetwork}
            className={`flex-1 flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              showBusNetwork || transportMode === 'bus'
                ? 'border-sky-400/70 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-200'
                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Bus className="w-3.5 h-3.5" />
            <span>Gov Bus Network</span>
          </button>
        </div>
      </div>

      {/* Multi-Criteria Route Options List */}
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Route Options ({routes.length})
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Sorted by {nightSafetyMode ? 'Night Safety' : preferredCriteria.replace('_', ' ')}
          </span>
        </div>

        {isRoutingLoading && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 text-xs text-slate-600 dark:text-slate-300 flex items-center gap-2.5">
            <Loader2 className="w-4 h-4 animate-spin text-orange-500 shrink-0" />
            <span>Fetching driving route &amp; alternatives from OSRM...</span>
          </div>
        )}

        {routingError && !isRoutingLoading && (
          <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-300 space-y-2">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{routingError}</span>
            </div>
            {onRetryRouting && (
              <button
                type="button"
                onClick={onRetryRouting}
                className="font-semibold text-amber-700 dark:text-amber-400 hover:underline"
              >
                Retry route
              </button>
            )}
          </div>
        )}

        {routingNotice && !isRoutingLoading && !routingError && (
          <div className="rounded-xl border border-amber-300/70 dark:border-amber-700/60 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200">
            {routingNotice}
          </div>
        )}

        {!isRoutingLoading && !routingNotice && routes.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 text-sm text-slate-600 dark:text-slate-400">
            Search and select distinct start and destination locations to generate real OSRM driving routes and alternatives.
          </div>
        ) : routes.length === 0 ? null : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900">
            {routes.map((route, idx) => {
              const isSelected = selectedRoute?.id === route.id;
              const isStepsOpen = expandedStepsId === route.id;
              const isSaving = savingRouteId === route.id;
              const isOsrm = route.source === 'osrm_worldwide';
              const swatchColor = isSelected
                ? SELECTED_ROUTE_COLOR
                : ALT_ROUTE_COLORS[altColorCursor++ % ALT_ROUTE_COLORS.length];

              const sa = route.safetyAssessment;
              const lightingInd = sa.indicators.find((i) => i.id === 'lighting');
              const hazardInd = sa.indicators.find((i) => i.id === 'hazards');
              const visInd = sa.indicators.find((i) => i.id === 'visibility');

              return (
                <div
                  key={route.id}
                  className={`transition-colors ${
                    isSelected
                      ? 'border-l-4 border-l-orange-500 bg-amber-50/50 dark:bg-amber-950/20'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectRoute(route.id)}
                    className="w-full text-left p-3.5 focus:outline-none"
                  >
                    {/* Header row */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: swatchColor }}
                            aria-hidden="true"
                          />
                          <span>
                            {isOsrm
                              ? idx === 0
                                ? nightSafetyMode
                                  ? 'Highest Ranked · OSRM Driving'
                                  : 'OSRM Driving · Primary'
                                : nightSafetyMode
                                  ? `Ranked #${idx + 1} · OSRM Driving`
                                  : `OSRM Driving · Alternative ${idx}`
                              : `Option 0${idx + 1} · ${route.strategy === 'night_safety' ? 'Night Safety' : route.strategy === 'scenic' ? 'Parks & Landmarks' : route.strategy === 'fastest' ? 'Time Optimal' : 'Multi-Factor'}`}
                          </span>
                        </div>
                        <div className="font-display text-sm font-bold text-slate-900 dark:text-white mt-0.5 flex items-center gap-1.5">
                          {(nightSafetyMode || route.strategy === 'night_safety') && (
                            <ShieldCheck className="w-4 h-4 text-amber-500 shrink-0" />
                          )}
                          {!nightSafetyMode && route.strategy === 'scenic' && (
                            <Trees className="w-4 h-4 text-emerald-500 shrink-0" />
                          )}
                          {!nightSafetyMode && route.strategy === 'fastest' && (
                            <Clock className="w-4 h-4 text-orange-500 shrink-0" />
                          )}
                          <span className="truncate">{route.title}</span>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono-tabular text-base font-bold text-slate-900 dark:text-white">
                          {route.durationMinutes} min
                        </div>
                        <div className="font-mono-tabular text-xs text-slate-500 dark:text-slate-400">
                          {formatDistance(route.distanceMeters)}
                        </div>
                      </div>
                    </div>

                    {/* Data-driven quantitative summary (never invents percentages) */}
                    <div className="mt-2.5 grid grid-cols-3 gap-2 text-xs">
                      <div className="flex items-center gap-1 text-slate-700 dark:text-slate-300 font-mono-tabular truncate">
                        <Lightbulb className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        <span className="truncate">
                          {isSelected && isOsrm && selectedRouteLighting?.status === 'ok'
                            ? selectedRouteLighting.stats.geometrySufficient &&
                              selectedRouteLighting.stats.illuminatedPct !== null &&
                              (selectedRouteLighting.stats.mappedLightingPct ?? 0) > 0
                              ? `${selectedRouteLighting.stats.illuminatedPct}% lit · ${selectedRouteLighting.stats.unknownLightingPct}% unk`
                              : selectedRouteLighting.stats.mappedLampCount > 0
                                ? `${selectedRouteLighting.stats.mappedLampCount} lamps · lit? unk`
                                : 'Lights: Unknown'
                            : lightingInd?.missing
                              ? 'Lights: Data unavailable'
                              : isOsrm
                                ? route.osmLitCoveragePct !== null &&
                                  route.osmLitCoveragePct !== undefined
                                  ? `${route.osmLitCoveragePct}% tagged lit`
                                  : lightingInd?.measuredValue || 'Data unavailable'
                                : route.avgLightingScore !== null
                                  ? `${route.avgLightingScore}% cached lit`
                                  : lightingInd?.measuredValue || 'Data unavailable'}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 text-slate-700 dark:text-slate-300 font-mono-tabular truncate">
                        <Eye className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                        <span className="truncate">
                          {visInd?.missing
                            ? 'Vis: Unavailable'
                            : visInd?.measuredValue.split(' · ')[0] || 'Data unavailable'}
                        </span>
                      </div>
                      <div className="text-right font-mono-tabular font-semibold text-amber-700 dark:text-amber-400 truncate">
                        {sa.rankingScore !== null ? `Rank ${sa.rankingScore}/100` : 'Rank unavailable'}
                      </div>
                    </div>

                    {/* Data coverage, hazards & context line */}
                    <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-mono-tabular">
                        {sa.availableIndicatorsCount}/{sa.totalIndicatorsCount} indicators ({formatConfidenceLabel(sa.overallConfidence)} conf.)
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {hazardInd?.missing
                          ? 'Hazards: Data unavailable'
                          : hazardInd?.measuredValue}
                      </span>
                      {route.landmarksPassed.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Near: {route.landmarksPassed.slice(0, 2).join(', ')}</span>
                        </>
                      )}
                      {route.busLinesUsed.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-sky-700 dark:text-sky-400 font-medium">
                            {route.busLinesUsed.join(', ')}
                          </span>
                        </>
                      )}
                    </div>

                    {/* Honest Source Provenance line */}
                    <div className="mt-1.5 text-[11px] text-slate-400 dark:text-slate-500">
                      {isOsrm
                        ? 'OSRM driving · No live traffic data · OSM + Open-Meteo + Community'
                        : 'Offline local sector · Live feeds unavailable'}
                    </div>
                  </button>

                  {/* Route Actions, Safety Breakdown & Expandable Turn-by-Turn */}
                  {isSelected && (
                    <div className="px-3.5 pb-3.5 pt-1 space-y-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setShowSafetyBreakdown((v) => !v)}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap ${
                            showSafetyBreakdown
                              ? 'border-amber-400/70 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200'
                              : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          <span>
                            Safety Data ({sa.availableIndicatorsCount}/{sa.totalIndicatorsCount})
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setExpandedStepsId(isStepsOpen ? null : route.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                        >
                          {isStepsOpen ? (
                            <>
                              <ChevronUp className="w-3.5 h-3.5" />
                              <span>Hide Steps ({route.steps.length})</span>
                            </>
                          ) : (
                            <>
                              <ChevronDown className="w-3.5 h-3.5" />
                              <span>Turn-by-Turn ({route.steps.length})</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setSavingRouteId(isSaving ? null : route.id);
                            const label = !isOfflineSectorActive
                              ? `${worldwideOrigin?.name || 'Start'} to ${worldwideDestination?.name || 'End'}`
                              : `${route.title} (${activeRegion.name})`;
                            setRouteNameDraft(label);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                        >
                          <BookmarkPlus className="w-3.5 h-3.5" />
                          <span>Save to Profile</span>
                        </button>
                      </div>

                      {showSafetyBreakdown && (
                        <div className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-950/60 p-3 space-y-2.5">
                          {/* OpenStreetMap Overpass Traceable Lighting Breakdown */}
                          {isOsrm && (
                            <div className="rounded-lg border border-amber-400/40 bg-white dark:bg-slate-900 p-2.5 space-y-2">
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                                    <Lightbulb className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                                    <span>OSM Lighting Coverage (Overpass API)</span>
                                  </div>
                                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                                    Community-mapped OpenStreetMap data · Not independently field-verified
                                  </div>
                                </div>
                                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300 shrink-0">
                                  {selectedRouteLighting?.status === 'ok' &&
                                  ((selectedRouteLighting.stats.mappedLightingPct || 0) > 0 ||
                                    selectedRouteLighting.stats.mappedLampCount > 0)
                                    ? 'Mapped'
                                    : 'Unknown'}
                                </span>
                              </div>

                              {isLightingLoading ? (
                                <div className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 py-1">
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-500 shrink-0" />
                                  <span>Querying Overpass API around selected route corridor...</span>
                                </div>
                              ) : !selectedRouteLighting || selectedRouteLighting.status !== 'ok' ? (
                                <div className="space-y-1.5 text-[11px] text-amber-800 dark:text-amber-300">
                                  <div>
                                    {selectedRouteLighting?.error ||
                                      'Overpass lighting data unavailable for this route.'}
                                  </div>
                                  {onRetryLighting && selectedRouteLighting?.status !== 'too_long' && (
                                    <button
                                      type="button"
                                      onClick={onRetryLighting}
                                      className="inline-flex items-center gap-1 font-semibold text-orange-600 dark:text-orange-400 hover:underline"
                                    >
                                      <RefreshCw className="w-3 h-3" />
                                      <span>Retry Overpass query</span>
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <div className="space-y-2">
                                  {/* Stacked Proportions Bar */}
                                  {selectedRouteLighting.stats.geometrySufficient &&
                                  selectedRouteLighting.stats.mappedLightingPct !== null &&
                                  selectedRouteLighting.stats.unknownLightingPct !== null ? (
                                    <>
                                      <div className="h-2 w-full rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 flex">
                                        {(selectedRouteLighting.stats.illuminatedPct || 0) > 0 && (
                                          <div
                                            className="h-full bg-amber-400"
                                            style={{
                                              width: `${selectedRouteLighting.stats.illuminatedPct}%`,
                                            }}
                                            title={`Illuminated (lit=yes/24/7): ${selectedRouteLighting.stats.illuminatedPct}%`}
                                          />
                                        )}
                                        {(selectedRouteLighting.stats.unlitPct || 0) > 0 && (
                                          <div
                                            className="h-full bg-rose-500"
                                            style={{
                                              width: `${selectedRouteLighting.stats.unlitPct}%`,
                                            }}
                                            title={`Unlit (lit=no): ${selectedRouteLighting.stats.unlitPct}%`}
                                          />
                                        )}
                                        {(selectedRouteLighting.stats.unknownLightingPct || 0) > 0 && (
                                          <div
                                            className="h-full bg-slate-400/60 dark:bg-slate-600"
                                            style={{
                                              width: `${selectedRouteLighting.stats.unknownLightingPct}%`,
                                            }}
                                            title={`Unknown lighting: ${selectedRouteLighting.stats.unknownLightingPct}%`}
                                          />
                                        )}
                                      </div>

                                      {/* Mapped vs Unknown displayed separately */}
                                      <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono-tabular">
                                        <div className="rounded bg-slate-50 dark:bg-slate-950/70 px-2 py-1.5 border border-slate-200/70 dark:border-slate-800">
                                          <div className="text-[10px] text-slate-500 dark:text-slate-400 font-sans">
                                            Mapped lighting info
                                          </div>
                                          <div className="font-bold text-slate-900 dark:text-white">
                                            {selectedRouteLighting.stats.mappedLightingPct}% of route
                                          </div>
                                          <div className="text-[10px] text-amber-700 dark:text-amber-300">
                                            Lit: {selectedRouteLighting.stats.illuminatedPct}%
                                            {(selectedRouteLighting.stats.continuousLitPct || 0) > 0
                                              ? ` (24/7: ${selectedRouteLighting.stats.continuousLitPct}%)`
                                              : ''}{' '}
                                            · Unlit: {selectedRouteLighting.stats.unlitPct}%
                                          </div>
                                        </div>

                                        <div className="rounded bg-slate-50 dark:bg-slate-950/70 px-2 py-1.5 border border-slate-200/70 dark:border-slate-800">
                                          <div className="text-[10px] text-slate-500 dark:text-slate-400 font-sans">
                                            Unknown lighting info
                                          </div>
                                          <div className="font-bold text-slate-700 dark:text-slate-200">
                                            {selectedRouteLighting.stats.unknownLightingPct}% of route
                                          </div>
                                          <div className="text-[10px] text-slate-500 dark:text-slate-400 font-sans">
                                            No OSM lit tag (not assumed dark)
                                          </div>
                                        </div>
                                      </div>
                                    </>
                                  ) : (
                                    <div className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                                      Route lighting proportions: Data unavailable
                                    </div>
                                  )}

                                  {/* Individual Streetlights vs Road lit=* tags */}
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300 border-t border-slate-200/70 dark:border-slate-800 pt-1.5">
                                    <span>
                                      Mapped streetlights (<code className="text-[10px]">street_lamp</code>):{' '}
                                      <strong className="font-mono-tabular text-slate-900 dark:text-white">
                                        {selectedRouteLighting.stats.mappedLampCount}
                                      </strong>
                                    </span>
                                    <span className="font-mono-tabular text-[10px] text-slate-500 dark:text-slate-400">
                                      Ways: {selectedRouteLighting.stats.litRoadSegmentCount} lit ·{' '}
                                      {selectedRouteLighting.stats.continuousLitSegmentCount} 24/7 ·{' '}
                                      {selectedRouteLighting.stats.unlitRoadSegmentCount} unlit
                                    </span>
                                  </div>

                                  <div className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug space-y-0.5">
                                    <div>
                                      Retrieved: {formatIndicatorTime(selectedRouteLighting.retrievedAt)}
                                      {selectedRouteLighting.cached ? ' (cached)' : ''}
                                    </div>
                                    <div className="text-amber-700 dark:text-amber-300/90">
                                      Mapped streetlights are not assumed operational, and roads without mapped lighting are not assumed dark.
                                    </div>
                                  </div>
                                </div>
                              )}

                              {/* Data Quality Reference & Broken Streetlight Actions */}
                              <div className="border-t border-slate-200/70 dark:border-slate-800 pt-2 space-y-2">
                                <div className="grid grid-cols-2 gap-1 text-[10px] text-slate-500 dark:text-slate-400">
                                  <div>
                                    <strong className="text-slate-700 dark:text-slate-200">Mapped:</strong> OSM feature
                                  </div>
                                  <div>
                                    <strong className="text-emerald-700 dark:text-emerald-400">Community confirmed:</strong> User verified
                                  </div>
                                  <div>
                                    <strong className="text-sky-700 dark:text-sky-400">Field verified:</strong> Official survey
                                  </div>
                                  <div>
                                    <strong className="text-slate-600 dark:text-slate-300">Unknown:</strong> Insufficient data
                                  </div>
                                </div>

                                {(() => {
                                  const activeLampReportsCount = routeStreetlightReports.filter(
                                    (r) => !r.resolved
                                  ).length;
                                  const repairedLampReportsCount =
                                    routeStreetlightReports.length - activeLampReportsCount;
                                  return (
                                    <>
                                      <div className="flex items-center justify-between gap-2 pt-0.5">
                                        <span className="text-[11px] font-medium text-slate-700 dark:text-slate-300 flex items-center gap-1">
                                          <LightbulbOff className="w-3.5 h-3.5 text-orange-500 shrink-0" />
                                          <span>
                                            Streetlight reports: {activeLampReportsCount} active
                                            {repairedLampReportsCount > 0
                                              ? ` · ${repairedLampReportsCount} repaired`
                                              : ''}
                                          </span>
                                        </span>
                                        <button
                                          type="button"
                                          onClick={onReportBrokenStreetlight}
                                          className="rounded-md bg-orange-500 px-2 py-1 text-[11px] font-semibold text-slate-950 hover:bg-orange-400 whitespace-nowrap"
                                        >
                                          Report Broken Streetlight
                                        </button>
                                      </div>

                                      {routeStreetlightReports.length > 0 && (
                                        <div className="space-y-1.5">
                                          {routeStreetlightReports.slice(0, 3).map((rep) => (
                                            <div
                                              key={rep.id}
                                              className="flex items-center justify-between gap-2 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 px-2 py-1.5 text-[11px]"
                                            >
                                              <div className="min-w-0">
                                                <div className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                                                  {rep.title}
                                                </div>
                                                <div className="text-[10px] text-slate-500 dark:text-slate-400">
                                                  {rep.resolved
                                                    ? 'Repaired'
                                                    : rep.confirmations >= 2
                                                      ? 'Community confirmed'
                                                      : 'Unverified'}{' '}
                                                  · {rep.streetName}
                                                </div>
                                              </div>
                                              {!rep.resolved ? (
                                                <button
                                                  type="button"
                                                  onClick={() => onMarkStreetlightRepaired(rep.id)}
                                                  className="inline-flex items-center gap-1 rounded border border-emerald-500/50 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 shrink-0"
                                                >
                                                  <CheckCircle2 className="w-3 h-3" />
                                                  <span>Mark Repaired</span>
                                                </button>
                                              ) : (
                                                <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
                                                  Repaired
                                                </span>
                                              )}
                                            </div>
                                          ))}
                                          {routeStreetlightReports.length > 3 && (
                                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                                              +{routeStreetlightReports.length - 3} more in Public Reports
                                            </div>
                                          )}
                                        </div>
                                      )}
                                    </>
                                  );
                                })()}
                              </div>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
                            <div>
                              <div className="text-xs font-bold text-slate-900 dark:text-white">
                                Data-Driven Route Assessment
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                Completeness: {sa.dataCompletenessPct}% ({sa.availableIndicatorsCount}/{sa.totalIndicatorsCount}) · Confidence: {formatConfidenceLabel(sa.overallConfidence)}
                              </div>
                            </div>
                            <div className="text-right font-mono-tabular">
                              <div className="text-xs font-bold text-orange-600 dark:text-orange-400">
                                {sa.rankingScore !== null ? `Rank ${sa.rankingScore}/100` : 'Data unavailable'}
                              </div>
                              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                                {sa.compositeScore !== null ? `Observed avg ${sa.compositeScore}/100` : 'No weighted score'}
                              </div>
                            </div>
                          </div>

                          <div className="space-y-2">
                            {sa.indicators.map((ind) => (
                              <div
                                key={ind.id}
                                className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-2.5 space-y-1"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                                    <IndicatorIcon id={ind.id} />
                                    <span>{ind.label}</span>
                                  </div>
                                  <span
                                    className={`text-[10px] font-mono-tabular font-semibold ${
                                      ind.missing
                                        ? 'text-amber-600 dark:text-amber-400'
                                        : 'text-emerald-700 dark:text-emerald-400'
                                    }`}
                                  >
                                    {ind.missing
                                      ? 'Missing data'
                                      : ind.weight > 0 && ind.numericValue !== null
                                        ? `Score ${ind.numericValue}/100`
                                        : 'Measured'}
                                  </span>
                                </div>

                                <div
                                  className={`text-xs font-mono-tabular ${
                                    ind.missing
                                      ? 'font-semibold text-amber-700 dark:text-amber-300'
                                      : 'text-slate-800 dark:text-slate-200'
                                  }`}
                                >
                                  {ind.measuredValue}
                                </div>

                                <div className="grid grid-cols-1 gap-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                  <div>Source: {ind.source}</div>
                                  <div className="flex flex-wrap items-center justify-between gap-x-2">
                                    <span>Updated: {formatIndicatorTime(ind.lastUpdated)}</span>
                                    <span className="font-mono-tabular">
                                      Confidence: {formatConfidenceLabel(ind.confidence)}
                                      {ind.weight > 0
                                        ? ` · Wt ${Math.round(ind.weight * 100)}%${
                                            ind.weightedContribution !== null
                                              ? ` (+${ind.weightedContribution})`
                                              : ''
                                          }`
                                        : ' · Context (0%)'}
                                    </span>
                                  </div>
                                  <div className="text-[10px] text-slate-400 dark:text-slate-500 leading-snug">
                                    {ind.details}
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>

                          <div className="border-t border-slate-200 dark:border-slate-800 pt-2 space-y-1 text-[10px] text-slate-500 dark:text-slate-400 leading-relaxed">
                            <div>
                              <span className="font-semibold text-slate-700 dark:text-slate-300">Scoring:</span>{' '}
                              {sa.methodologyNote}
                            </div>
                            <div className="text-amber-700 dark:text-amber-300/90 font-medium">
                              {sa.disclaimer}
                            </div>
                          </div>
                        </div>
                      )}

                      {isSaving && (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            if (!routeNameDraft.trim()) return;
                            onSaveCustomRoute(route, routeNameDraft.trim());
                            setSavingRouteId(null);
                          }}
                          className="flex items-center gap-2 pt-1"
                        >
                          <input
                            type="text"
                            value={routeNameDraft}
                            onChange={(e) => setRouteNameDraft(e.target.value)}
                            placeholder="Custom route label..."
                            className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                          />
                          <button
                            type="submit"
                            className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap"
                          >
                            Save
                          </button>
                        </form>
                      )}

                      {isStepsOpen && (
                        <ol className="space-y-2 border-t border-slate-200 dark:border-slate-700 pt-2.5">
                          {route.steps.map((step, sIdx) => (
                            <li key={`${route.id}-step-${sIdx}`} className="text-xs flex items-start justify-between gap-2">
                              <div className="text-slate-700 dark:text-slate-200 leading-snug">
                                <span className="font-mono-tabular text-slate-400 mr-1.5">
                                  {sIdx + 1}.
                                </span>
                                {step.instruction}
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 font-mono-tabular">
                                  {isOsrm
                                    ? `${formatStepDuration(step.durationMinutes, step.durationSeconds)} · ${step.streetName || 'Road segment'}`
                                    : `${formatStepDuration(step.durationMinutes, step.durationSeconds)} · ${step.lightingScore !== null ? `${step.lightingScore}% cached lit` : 'Lights: Data unavailable'} · Offline sector`}
                                  {step.busLine ? ` · ${step.busLine}` : ''}
                                </div>
                              </div>
                              <span className="font-mono-tabular text-slate-500 dark:text-slate-400 shrink-0">
                                {formatDistance(step.distanceMeters)}
                              </span>
                            </li>
                          ))}
                        </ol>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
