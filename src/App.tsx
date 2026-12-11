import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Lightbulb,
  LightbulbOff,
  MapPin,
  ShieldCheck,
  ThumbsUp,
  WifiOff,
  X,
} from 'lucide-react';
import { OfflineMapsPanel } from './components/OfflineMapsPanel';
import { OfflineVectorMap } from './components/OfflineVectorMap';
import { ProfilePanel } from './components/ProfilePanel';
import { ReportModal } from './components/ReportModal';
import { ReportsPanel, type DateFilterValue } from './components/ReportsPanel';
import { RoutePlannerPanel } from './components/RoutePlannerPanel';
import {
  WorldwideLeafletMap,
  type SelectedLightingFeature,
} from './components/WorldwideLeafletMap';
import { CITY_REGIONS, haversineMeters, INITIAL_PROFILES, INITIAL_REPORTS } from './data/regions';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { usePWAInstall } from './hooks/usePWAInstall';
import { auth, signInWithGoogle, signOutGoogle } from './lib/firebase';
import { fetchApiJson } from './lib/apiClient';
import {
  confirmFirestoreReport,
  createFirestoreReport,
  resolveFirestoreReport,
  subscribePublicReports,
} from './lib/firestoreReports';
import {
  cacheProfilesOffline,
  clearPendingOfflineReports,
  deleteOfflineRegionPack,
  getCachedProfilesOffline,
  getOfflineRegionPacks,
  getPendingOfflineReports,
  queueOfflineReport,
  saveOfflineRegionPack,
} from './lib/offlineStorage';
import {
  computeExpiresAt,
  deriveVerificationStatus,
  formatRemainingTtl,
  getCategoryMeta,
  isReportExpired,
  normalizeReportCategory,
  redactPersonalContactDetails,
  sanitizeContributorAlias,
  type DuplicateCandidate,
} from './lib/reportsMeta';
import { computeMultiCriteriaRoutes } from './lib/routingEngine';
import type {
  CityRegion,
  ComputedRouteOption,
  LandmarkPOI,
  LatLngPoint,
  OfflineRegionPack,
  PublicReport,
  ReportCategory,
  ReportSeverity,
  RouteLightingOverlayData,
  SavedCustomRoute,
  TransportMode,
  UserProfile,
  WorldwidePlace,
} from './types/navigation';

type ActiveTab = 'plan' | 'reports' | 'offline' | 'profile';

export default function App() {
  const browserOnline = useOnlineStatus();
  const { isInstallable, install: installPWA } = usePWAInstall();

  const [activeTab, setActiveTab] = useState<ActiveTab>('plan');
  const [simulateOffline, setSimulateOffline] = useState(false);
  const isOfflineActive = !browserOnline || simulateOffline;

  // Regional & Offline Map Pack State
  const [downloadedPacks, setDownloadedPacks] = useState<Record<string, OfflineRegionPack>>({});
  const [downloadingRegionId, setDownloadingRegionId] = useState<string | null>(null);
  const [activeRegionId, setActiveRegionId] = useState<string>('worldwide');

  // Worldwide Dynamic Routing State (persisted lat/lng in localStorage)
  const [worldwideOrigin, setWorldwideOrigin] = useState<WorldwidePlace | null>(() => {
    try {
      const saved = localStorage.getItem('luminaroute_ww_origin');
      if (saved) return JSON.parse(saved) as WorldwidePlace;
    } catch {
      // Ignore storage errors
    }
    return {
      id: 'ww-def-origin',
      name: 'Eiffel Tower, Paris',
      displayName: 'Eiffel Tower, Champ de Mars, Paris, France',
      city: 'Paris',
      region: 'Île-de-France',
      country: 'France',
      countryCode: 'FR',
      lat: 48.8584,
      lng: 2.2945,
    };
  });
  const [worldwideDestination, setWorldwideDestination] = useState<WorldwidePlace | null>(() => {
    try {
      const saved = localStorage.getItem('luminaroute_ww_destination');
      if (saved) return JSON.parse(saved) as WorldwidePlace;
    } catch {
      // Ignore storage errors
    }
    return {
      id: 'ww-def-dest',
      name: 'Louvre Museum, Paris',
      displayName: 'Musée du Louvre, Rue de Rivoli, Paris, France',
      city: 'Paris',
      region: 'Île-de-France',
      country: 'France',
      countryCode: 'FR',
      lat: 48.8606,
      lng: 2.3376,
    };
  });
  const [worldwideRoutes, setWorldwideRoutes] = useState<ComputedRouteOption[]>([]);
  const [worldwideLandmarks, setWorldwideLandmarks] = useState<LandmarkPOI[]>([]);
  const [isRoutingLoading, setIsRoutingLoading] = useState(false);
  const [routingError, setRoutingError] = useState<string | null>(null);
  const [routingNotice, setRoutingNotice] = useState<string | null>(null);
  const [routingTrigger, setRoutingTrigger] = useState(0);

  useEffect(() => {
    try {
      if (worldwideOrigin) {
        localStorage.setItem('luminaroute_ww_origin', JSON.stringify(worldwideOrigin));
      } else {
        localStorage.removeItem('luminaroute_ww_origin');
      }
    } catch {
      // Ignore
    }
  }, [worldwideOrigin]);

  useEffect(() => {
    try {
      if (worldwideDestination) {
        localStorage.setItem('luminaroute_ww_destination', JSON.stringify(worldwideDestination));
      } else {
        localStorage.removeItem('luminaroute_ww_destination');
      }
    } catch {
      // Ignore
    }
  }, [worldwideDestination]);

  // Profiles State
  const [profiles, setProfiles] = useState<UserProfile[]>(INITIAL_PROFILES);
  const [activeProfileId, setActiveProfileId] = useState<string>(INITIAL_PROFILES[0].id);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) || profiles[0],
    [profiles, activeProfileId]
  );

  // Route Planning Controls
  const [originNodeId, setOriginNodeId] = useState<string>('sf-civic');
  const [destinationNodeId, setDestinationNodeId] = useState<string>('sf-ferry');
  const [transportMode, setTransportMode] = useState<TransportMode>('car');
  const [nightSafetyMode, setNightSafetyMode] = useState<boolean>(INITIAL_PROFILES[0].nightSafetyAuto);
  const [showLightingOverlay, setShowLightingOverlay] = useState<boolean>(true);
  const [showBusNetwork, setShowBusNetwork] = useState<boolean>(false);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);

  // Firebase Auth State
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);

  // Public Community Reports (Cloud Firestore + Baseline + Offline Outbox) + Filters
  const [firestoreReports, setFirestoreReports] = useState<PublicReport[]>([]);
  const [reports, setReports] = useState<PublicReport[]>(INITIAL_REPORTS);
  const [pendingReports, setPendingReports] = useState<PublicReport[]>([]);
  const [inspectedReport, setInspectedReport] = useState<PublicReport | null>(null);
  const [reportsStorageBackend, setReportsStorageBackend] = useState<
    'firebase' | 'supabase' | 'server_file'
  >('firebase');
  const [reportCategoryFilter, setReportCategoryFilter] = useState<'all' | ReportCategory>('all');
  const [reportDateFilter, setReportDateFilter] = useState<DateFilterValue>('all');
  const [showResolvedReports, setShowResolvedReports] = useState<boolean>(true);
  const [showExpiredReports, setShowExpiredReports] = useState<boolean>(false);

  const [voterToken] = useState<string>(() => {
    try {
      const existing = localStorage.getItem('lumina_voter_token');
      if (existing) return existing;
      const created = `vt-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
      localStorage.setItem('lumina_voter_token', created);
      return created;
    } catch {
      return `vt-${Date.now().toString(36)}`;
    }
  });

  const [confirmedReportIds, setConfirmedReportIds] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem('lumina_confirmed_reports');
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });

  // Report Modal & Map Location Picking
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reportInitialCategory, setReportInitialCategory] = useState<ReportCategory>('potholes');
  const [pickLocationMode, setPickLocationMode] = useState(false);
  const [pickedCoords, setPickedCoords] = useState<LatLngPoint | null>(null);
  const [pickedStreetName, setPickedStreetName] = useState('');

  // Traceable Overpass Lighting Overlay State & Client-Side Cache (per selected route only)
  const lightingCacheRef = useRef<Map<string, RouteLightingOverlayData>>(new Map());
  const [selectedRouteLighting, setSelectedRouteLighting] =
    useState<RouteLightingOverlayData | null>(null);
  const [isLightingLoading, setIsLightingLoading] = useState(false);
  const [lightingRetryTrigger, setLightingRetryTrigger] = useState(0);
  const [inspectedLightingFeature, setInspectedLightingFeature] =
    useState<SelectedLightingFeature | null>(null);

  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((curr) => (curr === msg ? null : curr));
    }, 3200);
  }, []);

  // Sync Night Safety Mode with Tailwind `.dark` class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', nightSafetyMode);
  }, [nightSafetyMode]);

  // Available regions (dynamic worldwide offline sectors + preset cities merged with cached packs)
  const availableRegions = useMemo<CityRegion[]>(() => {
    const presets = CITY_REGIONS.map((r) => downloadedPacks[r.id]?.region || r);
    const dynamic = Object.values(downloadedPacks)
      .filter((p) => p.region.isDynamicWorldwide)
      .map((p) => p.region);
    return [...dynamic, ...presets];
  }, [downloadedPacks]);

  const isWorldwide = activeRegionId === 'worldwide';

  const activeRegion = useMemo(
    () => availableRegions.find((r) => r.id === activeRegionId) || availableRegions[0],
    [availableRegions, activeRegionId]
  );

  // Track Firebase Auth readiness & live user
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthLoading(false);
    });
    return () => unsub();
  }, []);

  const handleSignInGoogle = useCallback(async () => {
    try {
      const user = await signInWithGoogle();
      showToast(`Signed in as ${sanitizeContributorAlias(user.displayName)}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in cancelled';
      if (!msg.includes('popup-closed-by-user')) {
        showToast('Could not complete Google Sign-In. Please try again.');
      }
    }
  }, [showToast]);

  const handleSignOutGoogle = useCallback(async () => {
    await signOutGoogle();
    showToast('Signed out');
  }, [showToast]);

  const firestoreReportIds = useMemo(
    () => new Set(firestoreReports.map((r) => r.id)),
    [firestoreReports]
  );

  // Combined reports (Cloud Firestore + baseline regional examples + offline queued)
  const allReports = useMemo(() => {
    const byId: Record<string, PublicReport> = {};
    for (const r of reports) byId[r.id] = r;
    for (const fr of firestoreReports) byId[fr.id] = fr;
    for (const pr of pendingReports) byId[pr.id] = pr;
    return Object.values(byId).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }, [reports, firestoreReports, pendingReports]);

  const regionalReports = useMemo(() => {
    if (isWorldwide) {
      const refPoint = worldwideOrigin || worldwideDestination;
      if (!refPoint) return allReports.filter((r) => r.regionId === 'worldwide');
      return allReports.filter(
        (r) =>
          haversineMeters(r.lat, r.lng, refPoint.lat, refPoint.lng) <= 25000 ||
          (r.regionId === 'worldwide' &&
            worldwideDestination &&
            haversineMeters(r.lat, r.lng, worldwideDestination.lat, worldwideDestination.lng) <= 25000)
      );
    }
    return allReports.filter(
      (r) =>
        r.regionId === activeRegion.id ||
        haversineMeters(r.lat, r.lng, activeRegion.center.lat, activeRegion.center.lng) <= 12000
    );
  }, [allReports, isWorldwide, activeRegion, worldwideOrigin, worldwideDestination]);

  const filteredRegionalReports = useMemo(() => {
    const nowMs = Date.now();
    return regionalReports.filter((r) => {
      const expired = isReportExpired(r, nowMs);
      if (!showExpiredReports && expired) return false;
      if (!showResolvedReports && r.resolved) return false;
      if (reportCategoryFilter !== 'all' && r.category !== reportCategoryFilter) return false;
      if (reportDateFilter !== 'all') {
        const createdMs = Date.parse(r.createdAt);
        const maxHours =
          reportDateFilter === '24h' ? 24 : reportDateFilter === '7d' ? 24 * 7 : 24 * 30;
        if (Number.isFinite(createdMs) && nowMs - createdMs > maxHours * 3600 * 1000) {
          return false;
        }
      }
      return true;
    });
  }, [
    regionalReports,
    showExpiredReports,
    showResolvedReports,
    reportCategoryFilter,
    reportDateFilter,
  ]);

  const activeRegionalNonExpiredCount = useMemo(
    () => regionalReports.filter((r) => !isReportExpired(r) && !r.resolved).length,
    [regionalReports]
  );

  // Initial Hydrate: IndexedDB Offline Packs, Pending Reports, Cached Profiles, plus Server Data
  useEffect(() => {
    let active = true;
    async function hydrate() {
      const [packs, pending, cachedProfiles] = await Promise.all([
        getOfflineRegionPacks(),
        getPendingOfflineReports(),
        getCachedProfilesOffline(),
      ]);
      if (!active) return;

      const packRecord: Record<string, OfflineRegionPack> = {};
      for (const p of packs) packRecord[p.region.id] = p;
      setDownloadedPacks(packRecord);
      setPendingReports(pending);

      if (cachedProfiles.length > 0) {
        setProfiles(cachedProfiles);
      }

      if (navigator.onLine) {
        try {
          const [repRes, profRes] = await Promise.all([
            fetchApiJson<{ reports?: PublicReport[] }>('/api/reports?includeExpired=true', {}, 2),
            fetchApiJson<{ profiles?: UserProfile[] }>('/api/profiles', {}, 2),
          ]);
          if (repRes.ok && Array.isArray(repRes.data.reports) && active) {
            setReports(repRes.data.reports);
          }
          if (
            profRes.ok &&
            Array.isArray(profRes.data.profiles) &&
            profRes.data.profiles.length > 0 &&
            active
          ) {
            setProfiles(profRes.data.profiles);
            void cacheProfilesOffline(profRes.data.profiles);
          }
        } catch {
          // Offline fallback already loaded from IndexedDB
        }
      }
    }
    void hydrate();
    return () => {
      active = false;
    };
  }, []);

  // Live Cloud Firestore subscription for persistent Public Reports
  useEffect(() => {
    if (isOfflineActive) return;
    setReportsStorageBackend('firebase');
    const unsub = subscribePublicReports(
      (fsReports) => {
        setFirestoreReports(fsReports);
        setReportsStorageBackend('firebase');
      },
      () => {
        // Error surfaced cleanly via handleFirestoreError + ErrorBoundary
      }
    );
    return () => unsub();
  }, [isOfflineActive]);

  // Real-time SSE listener when online
  useEffect(() => {
    if (isOfflineActive) return;
    const es = new EventSource('/api/events');

    es.addEventListener('report_created', (ev) => {
      try {
        const rep = JSON.parse((ev as MessageEvent).data) as PublicReport;
        setReports((prev) => (prev.some((r) => r.id === rep.id) ? prev : [rep, ...prev]));
      } catch {
        // Ignore malformed event
      }
    });

    es.addEventListener('report_updated', (ev) => {
      try {
        const rep = JSON.parse((ev as MessageEvent).data) as PublicReport;
        setReports((prev) => prev.map((r) => (r.id === rep.id ? rep : r)));
      } catch {
        // Ignore
      }
    });

    es.addEventListener('profile_updated', (ev) => {
      try {
        const prof = JSON.parse((ev as MessageEvent).data) as UserProfile;
        setProfiles((prev) => {
          const next = prev.some((p) => p.id === prof.id)
            ? prev.map((p) => (p.id === prof.id ? prof : p))
            : [...prev, prof];
          void cacheProfilesOffline(next);
          return next;
        });
      } catch {
        // Ignore
      }
    });

    return () => es.close();
  }, [isOfflineActive]);

  // Sync Offline Queued Reports back to Cloud Firestore (when signed in)
  const syncPendingReports = useCallback(async () => {
    if (isOfflineActive || pendingReports.length === 0) return;
    if (!firebaseUser) {
      showToast('Sign in with Google in Public Reports to sync offline reports to Cloud Firestore');
      return;
    }
    const syncedIds: string[] = [];
    for (const item of pendingReports) {
      try {
        const res = await createFirestoreReport(
          firebaseUser,
          {
            id: item.id,
            regionId: item.regionId,
            category: item.category,
            subtype: item.subtype,
            severity: item.severity,
            title: item.title,
            description: item.description,
            lat: item.lat,
            lng: item.lng,
            streetName: item.streetName,
            reportedBy: item.reportedBy,
            createdAt: item.createdAt,
            allowDuplicate: true,
          },
          allReports
        );
        if (res.ok) {
          syncedIds.push(item.id);
        }
      } catch {
        // Leave unsynced items in IndexedDB queue
      }
    }
    if (syncedIds.length > 0) {
      await clearPendingOfflineReports(syncedIds);
      const syncedSet = new Set(syncedIds);
      setPendingReports((prev) => prev.filter((p) => !syncedSet.has(p.id)));
      showToast(`Synced ${syncedIds.length} offline report${syncedIds.length > 1 ? 's' : ''} to Cloud Firestore`);
    }
  }, [isOfflineActive, pendingReports, firebaseUser, allReports, showToast]);

  // Auto-sync when connectivity returns and user is signed in
  useEffect(() => {
    if (!isOfflineActive && pendingReports.length > 0 && firebaseUser) {
      void syncPendingReports();
    }
  }, [isOfflineActive, pendingReports.length, firebaseUser, syncPendingReports]);

  // Switch Region safely (updates origin/destination defaults)
  const handleChangeRegion = useCallback(
    (regionId: string) => {
      if (regionId === 'worldwide') {
        setActiveRegionId('worldwide');
        setSelectedRouteId(null);
        setInspectedReport(null);
        return;
      }
      const target = availableRegions.find((r) => r.id === regionId);
      if (!target) return;
      setActiveRegionId(regionId);
      setOriginNodeId(target.nodes[0]?.id || '');
      const midIdx = Math.min(target.nodes.length - 1, Math.max(1, Math.floor(target.nodes.length * 0.65)));
      setDestinationNodeId(target.nodes[midIdx]?.id || target.nodes[1]?.id || '');
      setSelectedRouteId(null);
      setInspectedReport(null);
    },
    [availableRegions]
  );

  const reportsRoutingSignature = useMemo(
    () =>
      allReports
        .filter((r) => !isReportExpired(r))
        .map((r) => `${r.id}:${r.confirmations}:${r.resolved ? 1 : 0}`)
        .join('|'),
    [allReports]
  );

  // Compute Worldwide OSRM + OSM Routes when in worldwide mode and online
  useEffect(() => {
    if (!isWorldwide || isOfflineActive || !worldwideOrigin || !worldwideDestination) {
      if (!isWorldwide) {
        setRoutingError(null);
        setRoutingNotice(null);
        setIsRoutingLoading(false);
      }
      return;
    }

    const controller = new AbortController();
    let active = true;

    async function loadWorldwideRoutes() {
      setIsRoutingLoading(true);
      setRoutingError(null);
      setRoutingNotice(null);
      try {
        const nonExpiredReportsForRouting = allReports.filter((r) => !isReportExpired(r));
        const result = await fetchApiJson<{
          routes?: ComputedRouteOption[];
          discoveredLandmarks?: LandmarkPOI[];
          notice?: string;
          error?: string;
        }>('/api/routes/worldwide', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            origin: worldwideOrigin,
            destination: worldwideDestination,
            mode: transportMode,
            nightSafetyMode,
            preferredCriteria: activeProfile.preferredCriteria,
            reports: nonExpiredReportsForRouting,
          }),
          signal: controller.signal,
        });
        if (!active) return;
        if (!result.ok) {
          setWorldwideRoutes([]);
          setWorldwideLandmarks([]);
          setRoutingNotice(null);
          setRoutingError(result.error || 'Could not compute worldwide routes for these points.');
        } else {
          setWorldwideRoutes(result.data.routes || []);
          setWorldwideLandmarks(result.data.discoveredLandmarks || []);
          setRoutingNotice(result.data.notice || null);
          setRoutingError(null);
        }
      } catch (err) {
        if (!active || (err instanceof Error && err.name === 'AbortError')) return;
        setWorldwideRoutes([]);
        setRoutingNotice(null);
        setRoutingError('Network error while contacting worldwide OSRM routing service.');
      } finally {
        if (active) setIsRoutingLoading(false);
      }
    }

    void loadWorldwideRoutes();
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    isWorldwide,
    isOfflineActive,
    worldwideOrigin,
    worldwideDestination,
    transportMode,
    nightSafetyMode,
    activeProfile.preferredCriteria,
    reportsRoutingSignature,
    routingTrigger,
  ]);

  // Compute Multi-Criteria Routes (local graph for preset/offline regions, OSRM for worldwide)
  const isRegionDownloaded = !isWorldwide && Boolean(downloadedPacks[activeRegion.id]);

  const computedRoutes = useMemo(() => {
    if (isWorldwide) {
      return isOfflineActive ? [] : worldwideRoutes;
    }
    if (isOfflineActive && !isRegionDownloaded) {
      return [];
    }
    return computeMultiCriteriaRoutes({
      region: activeRegion,
      originId: originNodeId,
      destinationId: destinationNodeId,
      mode: transportMode,
      nightSafetyMode,
      preferredCriteria: activeProfile.preferredCriteria,
      reports: allReports,
    });
  }, [
    isWorldwide,
    isOfflineActive,
    worldwideRoutes,
    isRegionDownloaded,
    activeRegion,
    originNodeId,
    destinationNodeId,
    transportMode,
    nightSafetyMode,
    activeProfile.preferredCriteria,
    allReports,
  ]);

  // Keep selectedRouteId valid when routes update
  useEffect(() => {
    if (computedRoutes.length === 0) {
      setSelectedRouteId(null);
      return;
    }
    if (!selectedRouteId || !computedRoutes.some((r) => r.id === selectedRouteId)) {
      setSelectedRouteId(computedRoutes[0].id);
    }
  }, [computedRoutes, selectedRouteId]);

  const selectedRoute = useMemo(
    () => computedRoutes.find((r) => r.id === selectedRouteId) || computedRoutes[0] || null,
    [computedRoutes, selectedRouteId]
  );

  // Query Overpass API lighting data ONLY for the selected worldwide route (cached client & server-side)
  useEffect(() => {
    if (
      !isWorldwide ||
      isOfflineActive ||
      !selectedRoute ||
      selectedRoute.source !== 'osrm_worldwide' ||
      selectedRoute.coordinates.length < 2
    ) {
      setSelectedRouteLighting(null);
      setIsLightingLoading(false);
      setInspectedLightingFeature(null);
      return;
    }

    const firstPt = selectedRoute.coordinates[0];
    const lastPt = selectedRoute.coordinates[selectedRoute.coordinates.length - 1];
    const cacheKey = `${selectedRoute.id}:${firstPt.lat.toFixed(4)},${firstPt.lng.toFixed(4)}:${lastPt.lat.toFixed(4)},${lastPt.lng.toFixed(4)}`;

    const cached = lightingCacheRef.current.get(cacheKey);
    if (cached) {
      setSelectedRouteLighting({ ...cached, cached: true });
      setIsLightingLoading(false);
      return;
    }

    const controller = new AbortController();
    let active = true;

    async function loadSelectedRouteLighting() {
      setIsLightingLoading(true);
      setInspectedLightingFeature(null);
      try {
        const result = await fetchApiJson<RouteLightingOverlayData>('/api/lighting/corridor', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            routeId: selectedRoute!.id,
            coordinates: selectedRoute!.coordinates,
          }),
          signal: controller.signal,
        });
        if (!active) return;
        if (result.ok && result.data && result.data.status) {
          const data = result.data;
          setSelectedRouteLighting(data);
          if (data.status === 'ok' || data.status === 'too_long') {
            if (lightingCacheRef.current.size > 40) {
              const firstKey = lightingCacheRef.current.keys().next().value;
              if (firstKey) lightingCacheRef.current.delete(firstKey);
            }
            lightingCacheRef.current.set(cacheKey, data);
          }
        } else {
          setSelectedRouteLighting({
            routeId: selectedRoute!.id,
            status: 'unavailable',
            source: 'OpenStreetMap via Overpass API (community-mapped data)',
            retrievedAt: new Date().toISOString(),
            cached: false,
            error:
              (!result.ok && result.error) ||
              'OpenStreetMap Overpass API did not return lighting data for this route.',
            communityDisclaimer:
              'OpenStreetMap lighting data is community-mapped, not independently field-verified.',
            lamps: [],
            roadSegments: [],
            stats: {
              geometrySufficient: false,
              totalRouteLengthMeters: selectedRoute!.distanceMeters,
              mappedLightingLengthMeters: 0,
              illuminatedLengthMeters: 0,
              continuousLitLengthMeters: 0,
              unlitLengthMeters: 0,
              unknownLightingLengthMeters: selectedRoute!.distanceMeters,
              mappedLightingPct: null,
              illuminatedPct: null,
              continuousLitPct: null,
              unlitPct: null,
              unknownLightingPct: null,
              mappedLampCount: 0,
              litRoadSegmentCount: 0,
              continuousLitSegmentCount: 0,
              unlitRoadSegmentCount: 0,
              methodNote:
                !result.ok && result.isHtmlFallback
                  ? 'Express backend was restarting; retry to load lighting data.'
                  : 'Overpass lighting feed unavailable.',
            },
          });
        }
      } catch (err) {
        if (!active || (err instanceof Error && err.name === 'AbortError')) return;
        setSelectedRouteLighting({
          routeId: selectedRoute!.id,
          status: 'unavailable',
          source: 'OpenStreetMap via Overpass API (community-mapped data)',
          retrievedAt: new Date().toISOString(),
          cached: false,
          error: 'Network error while querying OpenStreetMap Overpass API. No values were invented.',
          communityDisclaimer:
            'OpenStreetMap lighting data is community-mapped, not independently field-verified.',
          lamps: [],
          roadSegments: [],
          stats: {
            geometrySufficient: false,
            totalRouteLengthMeters: selectedRoute!.distanceMeters,
            mappedLightingLengthMeters: 0,
            illuminatedLengthMeters: 0,
            continuousLitLengthMeters: 0,
            unlitLengthMeters: 0,
            unknownLightingLengthMeters: selectedRoute!.distanceMeters,
            mappedLightingPct: null,
            illuminatedPct: null,
            continuousLitPct: null,
            unlitPct: null,
            unknownLightingPct: null,
            mappedLampCount: 0,
            litRoadSegmentCount: 0,
            continuousLitSegmentCount: 0,
            unlitRoadSegmentCount: 0,
            methodNote: 'Overpass lighting feed unavailable.',
          },
        });
      } finally {
        if (active) setIsLightingLoading(false);
      }
    }

    void loadSelectedRouteLighting();
    return () => {
      active = false;
      controller.abort();
    };
  }, [isWorldwide, isOfflineActive, selectedRoute?.id, lightingRetryTrigger]);

  // Broken streetlight reports (active or recently repaired) within 200m of the selected route polyline
  const routeStreetlightReports = useMemo(() => {
    if (!selectedRoute || selectedRoute.coordinates.length === 0) return [];
    const coords = selectedRoute.coordinates;
    const isNearRoute = (pLat: number, pLng: number): boolean => {
      if (coords.length === 1) {
        return haversineMeters(pLat, pLng, coords[0].lat, coords[0].lng) <= 200;
      }
      for (let i = 1; i < coords.length; i++) {
        const a = coords[i - 1];
        const b = coords[i];
        const cosLat = Math.cos(((a.lat + b.lat) * 0.5 * Math.PI) / 180);
        const mPerDegLat = 111_320;
        const mPerDegLng = 111_320 * cosLat;
        const bx = (b.lng - a.lng) * mPerDegLng;
        const by = (b.lat - a.lat) * mPerDegLat;
        const px = (pLng - a.lng) * mPerDegLng;
        const py = (pLat - a.lat) * mPerDegLat;
        const lenSq = bx * bx + by * by;
        const t = lenSq <= 1e-6 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / lenSq));
        if (Math.hypot(px - t * bx, py - t * by) <= 200) {
          return true;
        }
      }
      return false;
    };
    return allReports
      .filter((r) => r.category === 'broken_streetlights' && !isReportExpired(r) && isNearRoute(r.lat, r.lng))
      .sort((a, b) => Number(a.resolved) - Number(b.resolved));
  }, [allReports, selectedRoute]);

  // Offline Map Download / Remove
  const handleDownloadRegion = async (regionId: string) => {
    if (isOfflineActive) return;
    setDownloadingRegionId(regionId);
    try {
      const res = await fetch(`/api/regions/${regionId}/pack`);
      let pack: OfflineRegionPack;
      if (res.ok) {
        pack = (await res.json()) as OfflineRegionPack;
      } else {
        const fallbackRegion = CITY_REGIONS.find((r) => r.id === regionId)!;
        pack = {
          region: fallbackRegion,
          reports: allReports.filter((r) => r.regionId === regionId),
          downloadedAt: new Date().toISOString(),
          sizeBytes: Math.round(fallbackRegion.packageSizeMb * 1024 * 1024),
        };
      }
      await saveOfflineRegionPack(pack);
      setDownloadedPacks((prev) => ({ ...prev, [regionId]: pack }));
      showToast(`${pack.region.name} offline map downloaded (${pack.region.packageSizeMb} MB)`);
    } finally {
      setDownloadingRegionId(null);
    }
  };

  const handleDownloadWorldwideArea = async (place: WorldwidePlace) => {
    if (isOfflineActive) return;
    setDownloadingRegionId('worldwide-custom');
    try {
      const res = await fetch(
        `/api/regions/worldwide/pack?lat=${place.lat}&lng=${place.lng}&name=${encodeURIComponent(place.name)}`
      );
      if (!res.ok) {
        showToast('Failed to download OpenStreetMap offline sector');
        return;
      }
      const pack = (await res.json()) as OfflineRegionPack;
      await saveOfflineRegionPack(pack);
      setDownloadedPacks((prev) => ({ ...prev, [pack.region.id]: pack }));
      showToast(`Cached "${pack.region.name}" offline (${pack.region.segments.length} OSM streets)`);
    } catch {
      showToast('Unable to download offline sector right now');
    } finally {
      setDownloadingRegionId(null);
    }
  };

  const handleRemoveRegion = async (regionId: string) => {
    await deleteOfflineRegionPack(regionId);
    setDownloadedPacks((prev) => {
      const next = { ...prev };
      delete next[regionId];
      return next;
    });
    if (activeRegionId === regionId) {
      setActiveRegionId('worldwide');
    }
    showToast('Offline region pack removed from device storage');
  };

  // Profile Management
  const handleSelectProfile = (profileId: string) => {
    const next = profiles.find((p) => p.id === profileId);
    if (!next) return;
    setActiveProfileId(profileId);
    setTransportMode(next.defaultMode);
    setNightSafetyMode(next.nightSafetyAuto);
    showToast(`Switched profile to ${next.name}`);
  };

  const handleUpdateProfile = async (updated: UserProfile) => {
    setProfiles((prev) => {
      const next = prev.map((p) => (p.id === updated.id ? updated : p));
      void cacheProfilesOffline(next);
      return next;
    });
    if (!isOfflineActive) {
      try {
        await fetch(`/api/profiles/${updated.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(updated),
        });
      } catch {
        // Cached in IndexedDB
      }
    }
  };

  const handleCreateProfile = async (payload: {
    name: string;
    bio: string;
    defaultMode: TransportMode;
    preferredCriteria: UserProfile['preferredCriteria'];
    nightSafetyAuto: boolean;
  }) => {
    if (!isOfflineActive) {
      try {
        const res = await fetch('/api/profiles', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          const data = (await res.json()) as { profile: UserProfile };
          setProfiles((prev) => {
            const next = [...prev, data.profile];
            void cacheProfilesOffline(next);
            return next;
          });
          setActiveProfileId(data.profile.id);
          setTransportMode(data.profile.defaultMode);
          setNightSafetyMode(data.profile.nightSafetyAuto);
          showToast(`Created profile for ${data.profile.name}`);
          return;
        }
      } catch {
        // Fallback local creation
      }
    }
    const localProfile: UserProfile = {
      id: `prof-${Date.now()}`,
      name: payload.name,
      handle: `@${payload.name.toLowerCase().replace(/[^a-z0-9]+/g, '')}`,
      avatarUrl: '',
      bio: payload.bio,
      defaultMode: payload.defaultMode,
      preferredCriteria: payload.preferredCriteria,
      nightSafetyAuto: payload.nightSafetyAuto,
      savedRoutes: [],
      updatedAt: new Date().toISOString(),
    };
    setProfiles((prev) => {
      const next = [...prev, localProfile];
      void cacheProfilesOffline(next);
      return next;
    });
    setActiveProfileId(localProfile.id);
    setTransportMode(localProfile.defaultMode);
    setNightSafetyMode(localProfile.nightSafetyAuto);
  };

  const handleSaveCustomRoute = (route: ComputedRouteOption, customName: string) => {
    let entry: SavedCustomRoute;
    if (isWorldwide) {
      if (!worldwideOrigin || !worldwideDestination) return;
      entry = {
        id: `sr-${Date.now()}`,
        name: customName,
        regionId: 'worldwide',
        originNodeId: worldwideOrigin.id,
        destinationNodeId: worldwideDestination.id,
        originLabel: worldwideOrigin.name,
        destinationLabel: worldwideDestination.name,
        originCoords: { lat: worldwideOrigin.lat, lng: worldwideOrigin.lng },
        destinationCoords: { lat: worldwideDestination.lat, lng: worldwideDestination.lng },
        transportMode,
        criteria: route.strategy,
        createdAt: new Date().toISOString(),
      };
    } else {
      const originNode = activeRegion.nodes.find((n) => n.id === originNodeId);
      const destNode = activeRegion.nodes.find((n) => n.id === destinationNodeId);
      if (!originNode || !destNode) return;
      entry = {
        id: `sr-${Date.now()}`,
        name: customName,
        regionId: activeRegion.id,
        originNodeId,
        destinationNodeId,
        originLabel: originNode.name,
        destinationLabel: destNode.name,
        transportMode,
        criteria: route.strategy,
        createdAt: new Date().toISOString(),
      };
    }

    void handleUpdateProfile({
      ...activeProfile,
      savedRoutes: [entry, ...activeProfile.savedRoutes],
    });
    showToast(`Saved "${customName}" to ${activeProfile.name}'s profile`);
  };

  const handleLoadSavedRoute = (sr: SavedCustomRoute) => {
    if (sr.regionId === 'worldwide' && sr.originCoords && sr.destinationCoords) {
      setActiveRegionId('worldwide');
      setWorldwideOrigin({
        id: sr.originNodeId,
        name: sr.originLabel,
        displayName: sr.originLabel,
        lat: sr.originCoords.lat,
        lng: sr.originCoords.lng,
      });
      setWorldwideDestination({
        id: sr.destinationNodeId,
        name: sr.destinationLabel,
        displayName: sr.destinationLabel,
        lat: sr.destinationCoords.lat,
        lng: sr.destinationCoords.lng,
      });
    } else {
      setActiveRegionId(sr.regionId);
      setOriginNodeId(sr.originNodeId);
      setDestinationNodeId(sr.destinationNodeId);
    }
    setTransportMode(sr.transportMode);
    if (sr.criteria === 'night_safety') {
      setNightSafetyMode(true);
    }
    setActiveTab('plan');
    showToast(`Loaded "${sr.name}"`);
  };

  const handleDeleteSavedRoute = (routeId: string) => {
    void handleUpdateProfile({
      ...activeProfile,
      savedRoutes: activeProfile.savedRoutes.filter((r) => r.id !== routeId),
    });
  };

  // Report Contribution & Moderation (Cloud Firestore + Offline Outbox)
  const handleSubmitReport = async (payload: {
    category: ReportCategory;
    subtype: string;
    severity: ReportSeverity;
    title: string;
    description: string;
    lat: number;
    lng: number;
    streetName: string;
    reportedBy: string;
    createdAt: string;
    allowDuplicate?: boolean;
  }): Promise<{ ok: boolean; duplicateCandidates?: DuplicateCandidate[]; error?: string }> => {
    const cleanCategory = normalizeReportCategory(payload.category);
    const createdAtIso = payload.createdAt || new Date().toISOString();
    const expiresAtIso = computeExpiresAt(cleanCategory, createdAtIso);
    const cleanTitle = redactPersonalContactDetails(payload.title);
    const cleanDesc = redactPersonalContactDetails(payload.description);
    const safeAlias = sanitizeContributorAlias(
      firebaseUser?.displayName || payload.reportedBy
    );

    const draft: PublicReport = {
      id: `rep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      regionId: isWorldwide ? 'worldwide' : activeRegion.id,
      category: cleanCategory,
      subtype: payload.subtype,
      severity: payload.severity,
      title: cleanTitle,
      description: cleanDesc,
      lat: payload.lat,
      lng: payload.lng,
      streetName: redactPersonalContactDetails(payload.streetName),
      reportedBy: safeAlias,
      authorUid: firebaseUser?.uid,
      createdAt: createdAtIso,
      expiresAt: expiresAtIso,
      confirmations: 1,
      verificationStatus: 'unverified',
      resolved: false,
      resolvedAt: null,
      pendingSync: isOfflineActive,
    };

    const markConfirmed = (id: string) => {
      setConfirmedReportIds((prev) => {
        const next = { ...prev, [id]: true };
        try {
          localStorage.setItem('lumina_confirmed_reports', JSON.stringify(next));
        } catch {
          // Ignore
        }
        return next;
      });
    };

    if (isOfflineActive) {
      setPickedCoords(null);
      setPickedStreetName('');
      await queueOfflineReport(draft);
      setPendingReports((prev) => [draft, ...prev]);
      markConfirmed(draft.id);
      showToast('Report saved offline and applied to local route calculation');
      return { ok: true };
    }

    if (!firebaseUser) {
      return {
        ok: false,
        error: 'Please sign in with Google to save reports to Cloud Firestore.',
      };
    }

    const result = await createFirestoreReport(
      firebaseUser,
      {
        id: draft.id,
        regionId: draft.regionId,
        category: cleanCategory,
        subtype: payload.subtype,
        severity: payload.severity,
        title: cleanTitle,
        description: cleanDesc,
        lat: payload.lat,
        lng: payload.lng,
        streetName: draft.streetName,
        reportedBy: safeAlias,
        createdAt: createdAtIso,
        allowDuplicate: Boolean(payload.allowDuplicate),
      },
      allReports
    );

    if (!result.ok) {
      return result;
    }

    setPickedCoords(null);
    setPickedStreetName('');
    setReportsStorageBackend('firebase');
    if (result.report) {
      markConfirmed(result.report.id);
    }
    showToast('Published hazard report to Cloud Firestore');
    return { ok: true };
  };

  const handleVerifyReport = async (id: string) => {
    if (confirmedReportIds[id]) {
      showToast('You have already confirmed this report');
      return;
    }

    const target = allReports.find((r) => r.id === id);
    if (!target) return;

    const markLocalConfirmed = () => {
      setConfirmedReportIds((prev) => {
        const next = { ...prev, [id]: true };
        try {
          localStorage.setItem('lumina_confirmed_reports', JSON.stringify(next));
        } catch {
          // Ignore
        }
        return next;
      });
    };

    if (!isOfflineActive && firestoreReportIds.has(id)) {
      if (!firebaseUser) {
        showToast('Sign in with Google to confirm community reports');
        return;
      }
      const res = await confirmFirestoreReport(firebaseUser, target);
      markLocalConfirmed();
      showToast(
        res.alreadyConfirmed
          ? 'You already confirmed this report'
          : `Confirmed (${res.nextCount}) in Cloud Firestore`
      );
      return;
    }

    if (!isOfflineActive) {
      try {
        const res = await fetch(`/api/reports/${id}/verify`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'x-lumina-voter': voterToken,
          },
          body: JSON.stringify({ voterToken }),
        });
        if (res.ok) {
          const json = (await res.json()) as {
            report: PublicReport;
            alreadyConfirmed?: boolean;
          };
          setReports((prev) => prev.map((r) => (r.id === id ? json.report : r)));
          setInspectedReport((curr) => (curr && curr.id === id ? json.report : curr));
          markLocalConfirmed();
          showToast(
            json.alreadyConfirmed
              ? 'You already confirmed this report'
              : `Confirmed (${json.report.confirmations}) · Status: ${json.report.verificationStatus}`
          );
          return;
        }
      } catch {
        // Fallback to optimistic update below
      }
    }

    setReports((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const nextConfirmations = r.confirmations + 1;
        return {
          ...r,
          confirmations: nextConfirmations,
          verificationStatus: deriveVerificationStatus({
            confirmations: nextConfirmations,
            resolved: r.resolved,
            expiresAt: r.expiresAt,
          }),
        };
      })
    );
    markLocalConfirmed();
  };

  const handleResolveReport = async (id: string) => {
    const target = allReports.find((r) => r.id === id);
    if (!target) return;

    if (!isOfflineActive && firestoreReportIds.has(id)) {
      if (!firebaseUser) {
        showToast('Sign in with Google to mark hazards resolved');
        return;
      }
      if (target.resolved && target.authorUid && firebaseUser.uid !== target.authorUid) {
        showToast('Only the original author can reopen a resolved report');
        return;
      }
      const res = await resolveFirestoreReport(firebaseUser, target);
      const isLamp = target.category === 'broken_streetlights';
      showToast(
        res.nextResolved
          ? isLamp
            ? 'Streetlight marked as repaired in Cloud Firestore'
            : 'Hazard marked as resolved in Cloud Firestore'
          : isLamp
            ? 'Broken streetlight outage reopened'
            : 'Hazard reopened for travelers'
      );
      return;
    }

    if (!isOfflineActive) {
      try {
        const res = await fetch(`/api/reports/${id}/resolve`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
        });
        if (res.ok) {
          const json = (await res.json()) as { report: PublicReport };
          setReports((prev) => prev.map((r) => (r.id === id ? json.report : r)));
          setInspectedReport((curr) => (curr && curr.id === id ? json.report : curr));
          const isLamp = json.report.category === 'broken_streetlights';
          showToast(
            json.report.resolved
              ? isLamp
                ? 'Streetlight marked as repaired'
                : 'Hazard marked as resolved'
              : isLamp
                ? 'Broken streetlight outage reopened'
                : 'Hazard reopened for travelers'
          );
          return;
        }
      } catch {
        // Fallback to optimistic update
      }
    }

    setReports((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const nextResolved = !r.resolved;
        return {
          ...r,
          resolved: nextResolved,
          resolvedAt: nextResolved ? new Date().toISOString() : null,
          verificationStatus: deriveVerificationStatus({
            confirmations: r.confirmations,
            resolved: nextResolved,
            expiresAt: r.expiresAt,
          }),
        };
      })
    );
  };

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="h-14 shrink-0 flex items-center justify-between gap-8 px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 z-30">
        {/* Zone 1: Single-line Brand Wordmark */}
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('plan');
          }}
          className="font-display text-lg font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
        >
          Street-Smart
        </a>

        {/* Zone 2: 4 Clean Single-Line Nav Links */}
        <nav className="flex items-center gap-6 h-full overflow-x-auto thin-scroll">
          {(
            [
              { id: 'plan', label: 'Plan Route' },
              { id: 'reports', label: 'Public Reports' },
              { id: 'offline', label: 'Offline Maps' },
              { id: 'profile', label: 'Profile' },
            ] as const
          ).map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`relative h-full flex items-center text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'text-slate-900 dark:text-white font-semibold'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <span>{item.label}</span>
                {active && (
                  <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-blue-600 dark:bg-amber-500" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 Primary Action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => {
              setPickedCoords(null);
              setPickedStreetName('');
              setReportInitialCategory('potholes');
              setReportModalOpen(true);
            }}
            className="rounded-lg bg-slate-900 dark:bg-amber-500 px-4 py-2 text-xs font-semibold text-white dark:text-slate-950 hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
          >
            Report Condition
          </button>
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
        {/* Left Control & Data Sidebar */}
        <aside className="w-full lg:w-[420px] xl:w-[440px] shrink-0 h-[48vh] lg:h-full border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col min-h-0">
          <div className="flex-1 min-h-0">
            {activeTab === 'plan' && (
              <RoutePlannerPanel
                activeRegion={activeRegion}
                isOfflineSectorActive={!isWorldwide}
                onExitOfflineSector={() => handleChangeRegion('worldwide')}
                originNodeId={originNodeId}
                destinationNodeId={destinationNodeId}
                onChangeOrigin={setOriginNodeId}
                onChangeDestination={setDestinationNodeId}
                onSwapEndpoints={() => {
                  if (isWorldwide) {
                    const prevO = worldwideOrigin;
                    setWorldwideOrigin(worldwideDestination);
                    setWorldwideDestination(prevO);
                  } else {
                    setOriginNodeId(destinationNodeId);
                    setDestinationNodeId(originNodeId);
                  }
                }}
                worldwideOrigin={worldwideOrigin}
                worldwideDestination={worldwideDestination}
                onSelectWorldwideOrigin={(place) => {
                  setWorldwideOrigin(place);
                  showToast(
                    `Start saved: ${place.name} (${place.lat.toFixed(4)}, ${place.lng.toFixed(4)})`
                  );
                }}
                onSelectWorldwideDestination={(place) => {
                  setWorldwideDestination(place);
                  showToast(
                    `Destination saved: ${place.name} (${place.lat.toFixed(4)}, ${place.lng.toFixed(4)})`
                  );
                }}
                isRoutingLoading={isRoutingLoading}
                routingError={routingError}
                routingNotice={routingNotice}
                onRetryRouting={() => setRoutingTrigger((n) => n + 1)}
                onDownloadWorldwideArea={handleDownloadWorldwideArea}
                transportMode={transportMode}
                onChangeMode={setTransportMode}
                nightSafetyMode={nightSafetyMode}
                onToggleNightSafety={() => {
                  setNightSafetyMode((v) => {
                    const next = !v;
                    if (next) setShowLightingOverlay(true);
                    return next;
                  });
                }}
                showLightingOverlay={showLightingOverlay}
                onToggleLightingOverlay={() => setShowLightingOverlay((v) => !v)}
                showBusNetwork={showBusNetwork}
                onToggleBusNetwork={() => setShowBusNetwork((v) => !v)}
                routes={computedRoutes}
                selectedRouteId={selectedRouteId}
                onSelectRoute={setSelectedRouteId}
                preferredCriteria={activeProfile.preferredCriteria}
                onSaveCustomRoute={handleSaveCustomRoute}
                isOfflineActive={isOfflineActive}
                isRegionDownloaded={isRegionDownloaded}
                onOpenOfflineManager={() => setActiveTab('offline')}
                selectedRouteLighting={selectedRouteLighting}
                isLightingLoading={isLightingLoading}
                onRetryLighting={() => {
                  if (selectedRoute && selectedRoute.coordinates.length >= 2) {
                    const firstPt = selectedRoute.coordinates[0];
                    const lastPt =
                      selectedRoute.coordinates[selectedRoute.coordinates.length - 1];
                    const key = `${selectedRoute.id}:${firstPt.lat.toFixed(4)},${firstPt.lng.toFixed(4)}:${lastPt.lat.toFixed(4)},${lastPt.lng.toFixed(4)}`;
                    lightingCacheRef.current.delete(key);
                  }
                  setLightingRetryTrigger((n) => n + 1);
                }}
                routeStreetlightReports={routeStreetlightReports}
                onReportBrokenStreetlight={() => {
                  setPickedCoords(null);
                  setPickedStreetName('');
                  setReportInitialCategory('broken_streetlights');
                  setReportModalOpen(true);
                }}
                onMarkStreetlightRepaired={handleResolveReport}
              />
            )}

            {activeTab === 'reports' && (
              <ReportsPanel
                regionName={isWorldwide ? 'Worldwide Search Area' : activeRegion.name}
                reports={filteredRegionalReports}
                totalCount={activeRegionalNonExpiredCount}
                categoryFilter={reportCategoryFilter}
                onCategoryFilterChange={setReportCategoryFilter}
                dateFilter={reportDateFilter}
                onDateFilterChange={setReportDateFilter}
                showResolved={showResolvedReports}
                onShowResolvedChange={setShowResolvedReports}
                showExpired={showExpiredReports}
                onShowExpiredChange={setShowExpiredReports}
                storageBackend={reportsStorageBackend}
                firebaseUser={
                  firebaseUser
                    ? { uid: firebaseUser.uid, displayName: firebaseUser.displayName }
                    : null
                }
                authLoading={authLoading}
                onSignInGoogle={handleSignInGoogle}
                onSignOutGoogle={handleSignOutGoogle}
                pendingQueueCount={pendingReports.length}
                confirmedIds={confirmedReportIds}
                isOfflineActive={isOfflineActive}
                onOpenReportModal={() => {
                  setPickedCoords(null);
                  setReportModalOpen(true);
                }}
                onVerifyReport={handleVerifyReport}
                onResolveReport={handleResolveReport}
                onSelectReportOnMap={(rep) => setInspectedReport(rep)}
                onSyncPending={syncPendingReports}
              />
            )}

            {activeTab === 'offline' && (
              <OfflineMapsPanel
                regions={CITY_REGIONS}
                downloadedPacks={downloadedPacks}
                downloadingId={downloadingRegionId}
                activeRegionId={activeRegionId}
                browserOnline={browserOnline}
                simulateOffline={simulateOffline}
                onToggleSimulateOffline={() => setSimulateOffline((v) => !v)}
                onDownloadRegion={handleDownloadRegion}
                onDownloadWorldwideArea={handleDownloadWorldwideArea}
                worldwideOrigin={worldwideOrigin}
                onRemoveRegion={handleRemoveRegion}
                onSelectRegion={(id) => {
                  handleChangeRegion(id);
                  setActiveTab('plan');
                }}
                pendingReportCount={pendingReports.length}
                onSyncPending={syncPendingReports}
              />
            )}

            {activeTab === 'profile' && (
              <ProfilePanel
                profiles={profiles}
                activeProfile={activeProfile}
                onSelectProfile={handleSelectProfile}
                onUpdateProfile={handleUpdateProfile}
                onCreateProfile={handleCreateProfile}
                onLoadSavedRoute={handleLoadSavedRoute}
                onDeleteSavedRoute={handleDeleteSavedRoute}
              />
            )}
          </div>

          {/* Quiet Profile / Offline / PWA Footer Strip */}
          <div className="shrink-0 px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
            <button
              type="button"
              onClick={() => setActiveTab('profile')}
              className="truncate hover:text-slate-900 dark:hover:text-white font-medium text-left"
            >
              Profile: {activeProfile.name} · {activeProfile.defaultMode}
            </button>

            <div className="flex items-center gap-3 shrink-0">
              {isOfflineActive && (
                <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-semibold">
                  <WifiOff className="w-3.5 h-3.5" />
                  <span>Offline</span>
                </span>
              )}
              {isInstallable && (
                <button
                  type="button"
                  onClick={installPWA}
                  className="inline-flex items-center gap-1 font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Install App</span>
                </button>
              )}
            </div>
          </div>
        </aside>

        {/* Right Interactive Map Viewport */}
        <main className="relative flex-1 min-h-0 h-full">
          {isOfflineActive ? (
            <OfflineVectorMap
              region={activeRegion}
              routes={computedRoutes}
              selectedRouteId={selectedRouteId}
              onSelectRoute={setSelectedRouteId}
                originNodeId={originNodeId}
                destinationNodeId={destinationNodeId}
                reports={filteredRegionalReports}
                nightSafetyMode={nightSafetyMode}
                showLightingOverlay={showLightingOverlay}
                showBusNetwork={showBusNetwork}
                transportMode={transportMode}
                pickLocationMode={pickLocationMode}
                onMapPickLocation={(coords, street) => {
                  setPickedCoords(coords);
                  setPickedStreetName(street);
                  setPickLocationMode(false);
                  setReportModalOpen(true);
                }}
                onSelectReport={(rep) => setInspectedReport(rep)}
                isDarkTheme={nightSafetyMode}
              />
          ) : (
            <WorldwideLeafletMap
              center={
                isWorldwide
                  ? worldwideOrigin
                    ? { lat: worldwideOrigin.lat, lng: worldwideOrigin.lng }
                    : { lat: 48.8584, lng: 2.2945 }
                  : activeRegion.center
              }
              zoom={isWorldwide ? 14 : activeRegion.zoom}
              routes={computedRoutes}
              selectedRouteId={selectedRouteId}
              onSelectRoute={setSelectedRouteId}
              originPoint={
                isWorldwide
                  ? worldwideOrigin
                    ? { lat: worldwideOrigin.lat, lng: worldwideOrigin.lng }
                    : null
                  : activeRegion.nodes.find((n) => n.id === originNodeId) || null
              }
              originLabel={
                isWorldwide
                  ? worldwideOrigin?.name || 'Start'
                  : activeRegion.nodes.find((n) => n.id === originNodeId)?.name || 'Start'
              }
              destinationPoint={
                isWorldwide
                  ? worldwideDestination
                    ? { lat: worldwideDestination.lat, lng: worldwideDestination.lng }
                    : null
                  : activeRegion.nodes.find((n) => n.id === destinationNodeId) || null
              }
              destinationLabel={
                isWorldwide
                  ? worldwideDestination?.name || 'End'
                  : activeRegion.nodes.find((n) => n.id === destinationNodeId)?.name || 'End'
              }
              landmarks={isWorldwide ? worldwideLandmarks : activeRegion.landmarks}
              reports={filteredRegionalReports}
              nightSafetyMode={nightSafetyMode}
              showLightingOverlay={showLightingOverlay}
              onToggleLightingOverlay={() => setShowLightingOverlay((v) => !v)}
              lightingData={selectedRouteLighting}
              lightingLoading={isLightingLoading}
              onSelectLightingFeature={(feat) => {
                setInspectedReport(null);
                setInspectedLightingFeature(feat);
              }}
              pickLocationMode={pickLocationMode}
              onMapPickLocation={(coords, street) => {
                setPickedCoords(coords);
                setPickedStreetName(street);
                setPickLocationMode(false);
                setReportModalOpen(true);
              }}
              onSelectReport={(rep) => {
                setInspectedLightingFeature(null);
                setInspectedReport(rep);
              }}
            />
          )}

          {/* Selected Route Telemetry Summary Overlay (top-right of map) */}
          {selectedRoute && (() => {
            const sa = selectedRoute.safetyAssessment;
            const lightingInd = sa.indicators.find((i) => i.id === 'lighting');
            const visInd = sa.indicators.find((i) => i.id === 'visibility');
            const hazInd = sa.indicators.find((i) => i.id === 'hazards');
            const ovStats =
              selectedRouteLighting?.status === 'ok' ? selectedRouteLighting.stats : null;
            return (
              <div className="hidden md:block absolute top-4 right-4 z-[450] max-w-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm px-4 py-3 shadow-lg">
                <div className="flex items-center justify-between gap-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {selectedRoute.source === 'osrm_worldwide'
                      ? 'OSRM Driving · Selected Route'
                      : `${activeRegion.name} · Offline Sector`}
                  </div>
                  <div className="font-mono-tabular text-xs font-bold text-orange-600 dark:text-orange-400">
                    {selectedRoute.durationMinutes} min · {(selectedRoute.distanceMeters / 1000).toFixed(2)} km
                  </div>
                </div>
                <div className="font-display text-sm font-bold text-slate-900 dark:text-white mt-0.5 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-amber-500 shrink-0" />
                  <span className="truncate">{selectedRoute.title}</span>
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-3 text-xs text-slate-700 dark:text-slate-200 font-mono-tabular">
                  <span>
                    {sa.rankingScore !== null
                      ? `Safety Rank: ${sa.rankingScore}/100`
                      : 'Safety Rank: Data unavailable'}
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">
                    {sa.availableIndicatorsCount}/{sa.totalIndicatorsCount} data · {sa.overallConfidence} conf.
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5">
                  <div className="truncate">
                    {isLightingLoading
                      ? 'OSM Lighting: Querying Overpass API...'
                      : ovStats && ovStats.geometrySufficient && ovStats.mappedLightingPct !== null
                        ? `OSM Mapped: ${ovStats.mappedLightingPct}% (Lit ${ovStats.illuminatedPct}%, Unlit ${ovStats.unlitPct}%) · Unknown: ${ovStats.unknownLightingPct}% · ${ovStats.mappedLampCount} lamps`
                        : `Lights: ${lightingInd?.missing ? 'Data unavailable' : lightingInd?.measuredValue}`}
                  </div>
                  <div className="truncate">
                    Visibility: {visInd?.missing ? 'Data unavailable' : visInd?.measuredValue}
                  </div>
                  <div className="truncate">
                    Hazards: {hazInd?.missing ? 'Data unavailable' : hazInd?.measuredValue}
                  </div>
                </div>
                <div className="mt-1.5 text-[10px] text-slate-400 dark:text-slate-500 leading-snug">
                  OSM community-mapped (not field-verified) · Missing data is not treated as safe
                </div>
              </div>
            );
          })()}

          {/* Inspected Overpass Lighting Feature Popover (Streetlight Marker or Lit/Unlit Road Segment) */}
          {inspectedLightingFeature && (() => {
            const isLamp = inspectedLightingFeature.kind === 'lamp';
            const lat = isLamp
              ? inspectedLightingFeature.lamp.lat
              : inspectedLightingFeature.road.coordinates[
                  Math.floor(inspectedLightingFeature.road.coordinates.length / 2)
                ]?.lat ?? 0;
            const lng = isLamp
              ? inspectedLightingFeature.lamp.lng
              : inspectedLightingFeature.road.coordinates[
                  Math.floor(inspectedLightingFeature.road.coordinates.length / 2)
                ]?.lng ?? 0;

            const osmType = isLamp
              ? inspectedLightingFeature.lamp.osmType
              : inspectedLightingFeature.road.osmType;
            const osmId = isLamp
              ? inspectedLightingFeature.lamp.osmId
              : inspectedLightingFeature.road.osmId;
            const osmUrl = isLamp
              ? inspectedLightingFeature.lamp.osmUrl
              : inspectedLightingFeature.road.osmUrl;
            const osmTimestamp = isLamp
              ? inspectedLightingFeature.lamp.osmTimestamp
              : inspectedLightingFeature.road.osmTimestamp;
            const osmVersion = isLamp
              ? inspectedLightingFeature.lamp.osmVersion
              : inspectedLightingFeature.road.osmVersion;
            const retrievedAt = isLamp
              ? inspectedLightingFeature.lamp.retrievedAt
              : inspectedLightingFeature.road.retrievedAt;
            const source = isLamp
              ? inspectedLightingFeature.lamp.source
              : inspectedLightingFeature.road.source;
            const tags = isLamp
              ? inspectedLightingFeature.lamp.tags
              : inspectedLightingFeature.road.tags;

            const nearbyLampReport = allReports.find(
              (r) =>
                r.category === 'broken_streetlights' &&
                !isReportExpired(r) &&
                haversineMeters(r.lat, r.lng, lat, lng) <= 45
            );
            const qualityLabel =
              nearbyLampReport && !nearbyLampReport.resolved && nearbyLampReport.confirmations >= 2
                ? 'Community confirmed'
                : 'Mapped';

            const tagEntries = Object.entries(tags).slice(0, 6);
            const roadHeading = !isLamp
              ? inspectedLightingFeature.road.litTag === '24/7'
                ? 'Continuously Illuminated Road (lit=24/7)'
                : inspectedLightingFeature.road.litTag === 'yes'
                  ? 'Illuminated Road Segment (lit=yes)'
                  : 'Unlit Road Segment (lit=no)'
              : 'Mapped Individual Streetlight (highway=street_lamp)';

            const placeLabel = !isLamp && inspectedLightingFeature.road.name
              ? `${inspectedLightingFeature.road.name} (OSM way/${osmId})`
              : `OSM ${osmType}/${osmId}`;

            return (
              <div className="absolute bottom-20 right-4 z-[460] w-80 sm:w-96 rounded-xl border border-amber-500/40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm p-4 shadow-2xl space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="inline-flex items-center gap-1 font-semibold text-amber-600 dark:text-amber-400">
                        <Lightbulb className="w-3.5 h-3.5" />
                        <span>{isLamp ? 'Streetlight Node' : 'Road Lighting Way'}</span>
                      </span>
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                        {qualityLabel}
                      </span>
                    </div>
                    <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white mt-0.5">
                      {roadHeading}
                    </h3>
                    {!isLamp && inspectedLightingFeature.road.name && (
                      <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
                        {inspectedLightingFeature.road.name} · {inspectedLightingFeature.road.lengthMeters} m
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label="Close lighting inspector"
                    onClick={() => setInspectedLightingFeature(null)}
                    className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Traceable Source, OSM Object & Retrieval Time */}
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 p-2.5 space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                  <div>
                    <span className="font-semibold text-slate-800 dark:text-slate-100">Source:</span>{' '}
                    {source}
                  </div>
                  <div className="flex items-center justify-between gap-2 font-mono-tabular">
                    <span>
                      <span className="font-sans font-semibold text-slate-800 dark:text-slate-100">
                        OSM Object:
                      </span>{' '}
                      {osmType}/{osmId}
                      {osmVersion ? ` (v${osmVersion})` : ''}
                    </span>
                    <a
                      href={osmUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-sans font-semibold text-orange-600 dark:text-orange-400 hover:underline"
                    >
                      <span>View OSM</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                  <div className="font-mono-tabular text-[10px] text-slate-500 dark:text-slate-400">
                    Coordinates: {lat.toFixed(5)}, {lng.toFixed(5)}
                  </div>
                  <div>
                    <span className="font-semibold text-slate-800 dark:text-slate-100">
                      Retrieved:
                    </span>{' '}
                    {new Date(retrievedAt).toLocaleString()}
                    {selectedRouteLighting?.cached ? ' (cached)' : ''}
                  </div>
                  {osmTimestamp && (
                    <div>
                      <span className="font-semibold text-slate-800 dark:text-slate-100">
                        OSM Last Edited:
                      </span>{' '}
                      {new Date(osmTimestamp).toLocaleString()}
                    </div>
                  )}
                </div>

                {/* OSM Tags */}
                {tagEntries.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {tagEntries.map(([k, v]) => (
                      <span
                        key={k}
                        className="rounded border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono-tabular text-[10px] text-slate-700 dark:text-slate-300"
                      >
                        {k}={v}
                      </span>
                    ))}
                  </div>
                )}

                {/* Nearby Community Broken Streetlight Status */}
                {nearbyLampReport && (
                  <div className="rounded-lg border border-orange-400/50 bg-orange-500/10 px-2.5 py-2 text-[11px] flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-white truncate">
                        {nearbyLampReport.resolved
                          ? 'Previously broken — Marked Repaired'
                          : 'Broken streetlight reported here'}
                      </div>
                      <div className="text-[10px] text-slate-600 dark:text-slate-300">
                        {nearbyLampReport.resolved
                          ? 'Repaired'
                          : nearbyLampReport.confirmations >= 2
                            ? 'Community confirmed'
                            : 'Unverified report'}{' '}
                        · {nearbyLampReport.confirmations} confirmation
                        {nearbyLampReport.confirmations === 1 ? '' : 's'}
                      </div>
                    </div>
                    {!nearbyLampReport.resolved && (
                      <button
                        type="button"
                        onClick={() => handleResolveReport(nearbyLampReport.id)}
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-emerald-500 shrink-0"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Mark Repaired</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Honest Operational Disclaimer */}
                <p className="text-[10px] text-amber-700 dark:text-amber-300/90 leading-snug">
                  {isLamp
                    ? 'Community-mapped in OpenStreetMap — never assumed operational without recent confirmation or field verification.'
                    : 'Community-mapped OSM road attribute — not independently field-verified. Roads without lit tags are Unknown, not assumed dark.'}
                </p>

                {/* Direct Broken Streetlight Report Button */}
                <div className="flex items-center justify-end gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setPickedCoords({ lat, lng });
                      setPickedStreetName(placeLabel);
                      setReportInitialCategory('broken_streetlights');
                      setInspectedLightingFeature(null);
                      setReportModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-orange-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-orange-400"
                  >
                    <LightbulbOff className="w-3.5 h-3.5" />
                    <span>Report Broken Streetlight Here</span>
                  </button>
                </div>
              </div>
            );
          })()}

          {/* Inspected Community Report Popover */}
          {inspectedReport && (() => {
            const liveReport =
              allReports.find((r) => r.id === inspectedReport.id) || inspectedReport;
            const catMeta = getCategoryMeta(liveReport.category);
            const isStreetlight = liveReport.category === 'broken_streetlights';
            const alreadyConfirmed = Boolean(confirmedReportIds[liveReport.id]);
            const expired =
              isReportExpired(liveReport) || liveReport.verificationStatus === 'expired';
            const reopenRestricted =
              liveReport.resolved &&
              Boolean(liveReport.authorUid) &&
              firebaseUser?.uid !== liveReport.authorUid;
            const statusLabel = liveReport.resolved
              ? isStreetlight
                ? 'Repaired'
                : 'Resolved'
              : liveReport.verificationStatus === 'verified'
                ? 'Community confirmed'
                : liveReport.verificationStatus;
            return (
              <div className="absolute bottom-16 right-4 z-[450] w-80 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm p-4 shadow-xl space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="font-semibold text-orange-600 dark:text-orange-400">
                        {catMeta.label}
                      </span>
                      <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-600 dark:text-slate-300">
                        {statusLabel}
                      </span>
                    </div>
                    <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white mt-0.5">
                      {liveReport.title}
                    </h3>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-tabular">
                      {liveReport.streetName} · ({liveReport.lat.toFixed(4)},{' '}
                      {liveReport.lng.toFixed(4)})
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setInspectedReport(null)}
                    className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                {liveReport.description && (
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {liveReport.description}
                  </p>
                )}
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {new Date(liveReport.createdAt).toLocaleString()} ·{' '}
                  {liveReport.resolved
                    ? isStreetlight
                      ? 'Repaired'
                      : 'Resolved'
                    : formatRemainingTtl(liveReport.expiresAt)}
                </div>
                <div className="flex items-center justify-between pt-1 text-xs">
                  <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                    <MapPin className="w-3 h-3" />
                    {liveReport.reportedBy}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={alreadyConfirmed || expired}
                      onClick={() => handleVerifyReport(liveReport.id)}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono-tabular ${
                        alreadyConfirmed
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                      } disabled:opacity-70`}
                    >
                      <ThumbsUp className="w-3 h-3" />
                      <span>{liveReport.confirmations}</span>
                    </button>
                    <button
                      type="button"
                      disabled={reopenRestricted}
                      onClick={() => handleResolveReport(liveReport.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      <span>
                        {isStreetlight
                          ? liveReport.resolved
                            ? 'Reopen Outage'
                            : 'Mark Repaired'
                          : liveReport.resolved
                            ? 'Reopen'
                            : 'Resolve'}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Toast Notification */}
          {toastMessage && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 z-[900] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-4 py-2 text-xs font-semibold shadow-lg">
              {toastMessage}
            </div>
          )}
        </main>
      </div>

      {/* Report Contribution Modal */}
      <ReportModal
        isOpen={reportModalOpen}
        onClose={() => {
          setReportModalOpen(false);
          setPickLocationMode(false);
        }}
        region={activeRegion}
        isWorldwide={isWorldwide}
        worldwideCenter={
          worldwideOrigin
            ? { name: worldwideOrigin.name, lat: worldwideOrigin.lat, lng: worldwideOrigin.lng }
            : { name: 'Paris Center', lat: 48.8584, lng: 2.2945 }
        }
        pickedCoords={pickedCoords}
        pickedStreetName={pickedStreetName}
        onStartMapPick={() => {
          setReportModalOpen(false);
          setPickLocationMode(true);
        }}
        isOfflineActive={isOfflineActive}
        firebaseUser={
          firebaseUser
            ? { uid: firebaseUser.uid, displayName: firebaseUser.displayName }
            : null
        }
        onSignInGoogle={handleSignInGoogle}
        initialCategory={reportInitialCategory}
        reporterName={firebaseUser?.displayName || activeProfile.name}
        existingReports={allReports}
        onVerifyExisting={handleVerifyReport}
        onSubmitReport={handleSubmitReport}
      />
    </div>
  );
}
