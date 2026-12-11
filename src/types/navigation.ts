export type TransportMode = 'walk' | 'bike' | 'bus' | 'car';

export type RouteCriteria =
  | 'fastest'
  | 'night_safety'
  | 'least_crowded'
  | 'balanced'
  | 'scenic';

export type ReportCategory =
  | 'potholes'
  | 'broken_streetlights'
  | 'flooding'
  | 'accidents'
  | 'roadblocks'
  | 'construction'
  | 'other';

export type ReportSeverity = 'positive' | 'caution' | 'hazard';

export type ReportVerificationStatus =
  | 'unverified'
  | 'verified'
  | 'resolved'
  | 'expired';

export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface WorldwidePlace {
  id: string;
  name: string;
  displayName: string;
  city?: string;
  region?: string;
  country?: string;
  countryCode?: string;
  lat: number;
  lng: number;
  type?: string;
}

export interface PublicReport {
  id: string;
  regionId: string;
  category: ReportCategory;
  subtype: string;
  severity: ReportSeverity;
  title: string;
  description: string;
  lat: number;
  lng: number;
  streetName: string;
  reportedBy: string;
  authorUid?: string;
  createdAt: string;
  expiresAt: string;
  confirmations: number;
  verificationStatus: ReportVerificationStatus;
  resolved: boolean;
  resolvedAt?: string | null;
  pendingSync?: boolean;
}

export interface SavedCustomRoute {
  id: string;
  name: string;
  regionId: string;
  originNodeId: string;
  destinationNodeId: string;
  originLabel: string;
  destinationLabel: string;
  originCoords?: LatLngPoint;
  destinationCoords?: LatLngPoint;
  transportMode: TransportMode;
  criteria: RouteCriteria;
  createdAt: string;
}

export interface UserProfile {
  id: string;
  name: string;
  handle: string;
  avatarUrl: string;
  bio: string;
  defaultMode: TransportMode;
  preferredCriteria: RouteCriteria;
  nightSafetyAuto: boolean;
  savedRoutes: SavedCustomRoute[];
  updatedAt: string;
}

export interface RoadNode {
  id: string;
  name: string;
  lat: number;
  lng: number;
  kind: 'intersection' | 'transit_hub' | 'landmark' | 'park_gate';
  busStop?: boolean;
}

export interface RoadSegment {
  id: string;
  from: string;
  to: string;
  streetName: string;
  lightingScore: number; // 0-100
  crowdAvailability: number; // 0-100
  congestionLevel: number; // 0-100
  scenicScore: number; // 0-100
  greeneryPct: number; // 0-100
  hasBikeLane: boolean;
  isPedestrianFriendly: boolean;
  busLines: string[];
  landmarksNearby: string[];
  lengthMeters: number;
}

export interface MapPolygon {
  id: string;
  name: string;
  coords: LatLngPoint[];
}

export interface LandmarkPOI {
  id: string;
  name: string;
  category: 'park' | 'architecture' | 'waterfront' | 'civic' | 'transit';
  lat: number;
  lng: number;
  description: string;
}

export interface GovBusLine {
  id: string;
  agency: string;
  lineCode: string;
  name: string;
  headwayMinutes: number;
  stopNodeIds: string[];
  color: string;
  operatingHours: string;
}

export interface CityRegion {
  id: string;
  name: string;
  country: string;
  subtitle: string;
  center: LatLngPoint;
  zoom: number;
  bounds: {
    north: number;
    south: number;
    east: number;
    west: number;
  };
  packageSizeMb: number;
  version: string;
  transitAgency: string;
  isDynamicWorldwide?: boolean;
  nodes: RoadNode[];
  segments: RoadSegment[];
  parks: MapPolygon[];
  waterPolygons: MapPolygon[];
  landmarks: LandmarkPOI[];
  busLines: GovBusLine[];
}

export interface OfflineRegionPack {
  region: CityRegion;
  reports: PublicReport[];
  downloadedAt: string;
  sizeBytes: number;
}

export interface RouteStep {
  instruction: string;
  streetName: string;
  distanceMeters: number;
  durationMinutes: number;
  durationSeconds?: number;
  lightingScore: number | null;
  crowdScore: number | null;
  busLine?: string;
}

export type IndicatorConfidence = 'high' | 'medium' | 'low' | 'none';

export interface SafetyIndicator {
  id: 'lighting' | 'pedestrian' | 'green_spaces' | 'hazards' | 'visibility';
  label: string;
  measuredValue: string;
  numericValue: number | null;
  weight: number;
  weightedContribution: number | null;
  source: string;
  lastUpdated: string | null;
  confidence: IndicatorConfidence;
  missing: boolean;
  details: string;
}

export interface SafetyAssessment {
  compositeScore: number | null;
  rankingScore: number | null;
  overallConfidence: IndicatorConfidence;
  availableIndicatorsCount: number;
  totalIndicatorsCount: number;
  dataCompletenessPct: number;
  missingIndicators: string[];
  methodologyNote: string;
  disclaimer: string;
  indicators: SafetyIndicator[];
}

export interface ComputedRouteOption {
  id: string;
  strategy: RouteCriteria;
  title: string;
  subtitle: string;
  routeSummary?: string;
  nodeIds: string[];
  coordinates: LatLngPoint[];
  geoJson?: {
    type: 'LineString';
    coordinates: Array<[number, number]>;
  };
  distanceMeters: number;
  durationMinutes: number;
  durationSeconds?: number;
  avgLightingScore: number | null;
  avgCrowdScore: number | null;
  avgCongestionScore: number | null;
  avgScenicScore: number | null;
  greeneryPct: number | null;
  landmarksPassed: string[];
  busLinesUsed: string[];
  activeHazardCount: number;
  hazardAvoidedCount: number;
  steps: RouteStep[];
  source: 'google_routes' | 'osrm_worldwide' | 'local_graph';
  lightingSource: 'osm_tags' | 'data_unavailable' | 'cached_offline';
  trafficCrowdSource: 'none_osrm_no_live_traffic' | 'cached_offline_baseline';
  hasLiveTraffic?: boolean;
  osmLitCoveragePct?: number | null;
  safetyAssessment: SafetyAssessment;
}

export type DataQualityLabel =
  | 'Mapped'
  | 'Community confirmed'
  | 'Field verified'
  | 'Unknown';

export type RoadLitTag = 'yes' | 'no' | '24/7';

export interface OsmStreetLampMarker {
  osmType: 'node';
  osmId: number;
  lat: number;
  lng: number;
  tags: Record<string, string>;
  osmTimestamp: string | null;
  osmVersion?: number;
  retrievedAt: string;
  source: string;
  dataQuality: DataQualityLabel;
  osmUrl: string;
}

export interface OsmLitRoadSegment {
  osmType: 'way';
  osmId: number;
  name: string | null;
  highway: string;
  litTag: RoadLitTag;
  coordinates: LatLngPoint[];
  lengthMeters: number;
  tags: Record<string, string>;
  osmTimestamp: string | null;
  osmVersion?: number;
  retrievedAt: string;
  source: string;
  dataQuality: DataQualityLabel;
  osmUrl: string;
}

export interface RouteLightingCoverageStats {
  geometrySufficient: boolean;
  totalRouteLengthMeters: number;
  mappedLightingLengthMeters: number;
  illuminatedLengthMeters: number;
  continuousLitLengthMeters: number;
  unlitLengthMeters: number;
  unknownLightingLengthMeters: number;
  mappedLightingPct: number | null;
  illuminatedPct: number | null;
  continuousLitPct: number | null;
  unlitPct: number | null;
  unknownLightingPct: number | null;
  mappedLampCount: number;
  litRoadSegmentCount: number;
  continuousLitSegmentCount: number;
  unlitRoadSegmentCount: number;
  methodNote: string;
}

export interface RouteLightingOverlayData {
  routeId: string;
  status: 'ok' | 'unavailable' | 'too_long';
  source: string;
  endpointUsed?: string;
  retrievedAt: string;
  cached: boolean;
  error?: string;
  communityDisclaimer: string;
  lamps: OsmStreetLampMarker[];
  roadSegments: OsmLitRoadSegment[];
  stats: RouteLightingCoverageStats;
}


