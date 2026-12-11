import { haversineMeters } from '../data/regions';
import { isReportExpired } from './reportsMeta';
import { buildSafetyAssessment, SAFETY_WEIGHTS } from './safetyScoring';
import type {
  CityRegion,
  ComputedRouteOption,
  PublicReport,
  RoadNode,
  RoadSegment,
  RouteCriteria,
  RouteStep,
  TransportMode,
} from '../types/navigation';

interface SegmentAdjustment {
  lightingDelta: number;
  crowdDelta: number;
  hazardPenalty: number;
  obstacleDelayFactor: number;
  activeHazards: PublicReport[];
}

function pointToSegmentDistMeters(
  pLat: number,
  pLng: number,
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number
): number {
  const cosLat = Math.cos(((aLat + bLat) * 0.5 * Math.PI) / 180);
  const mPerDegLat = 111_320;
  const mPerDegLng = 111_320 * cosLat;

  const bx = (bLng - aLng) * mPerDegLng;
  const by = (bLat - aLat) * mPerDegLat;
  const px = (pLng - aLng) * mPerDegLng;
  const py = (pLat - aLat) * mPerDegLat;

  const lenSq = bx * bx + by * by;
  if (lenSq <= 1e-6) {
    return haversineMeters(pLat, pLng, aLat, aLng);
  }
  const t = Math.max(0, Math.min(1, (px * bx + py * by) / lenSq));
  return Math.hypot(px - t * bx, py - t * by);
}

function computeSegmentAdjustments(
  region: CityRegion,
  reports: PublicReport[]
): Record<string, SegmentAdjustment> {
  const nodeMap: Record<string, RoadNode> = {};
  for (const n of region.nodes) nodeMap[n.id] = n;

  const adjustments: Record<string, SegmentAdjustment> = {};
  for (const seg of region.segments) {
    adjustments[seg.id] = {
      lightingDelta: 0,
      crowdDelta: 0,
      hazardPenalty: 0,
      obstacleDelayFactor: 1,
      activeHazards: [],
    };
  }

  const nowMs = Date.now();
  const regionalReports = reports.filter(
    (r) => r.regionId === region.id && !r.resolved && !isReportExpired(r, nowMs)
  );
  for (const rep of regionalReports) {
    let closestSegId: string | null = null;
    let closestDist = Infinity;

    for (const seg of region.segments) {
      const a = nodeMap[seg.from];
      const b = nodeMap[seg.to];
      if (!a || !b) continue;
      const d = pointToSegmentDistMeters(rep.lat, rep.lng, a.lat, a.lng, b.lat, b.lng);
      if (d < closestDist) {
        closestDist = d;
        closestSegId = seg.id;
      }
    }

    if (closestSegId && closestDist <= 280) {
      const adj = adjustments[closestSegId];
      if (rep.category === 'broken_streetlights') {
        if (rep.severity === 'hazard') {
          adj.lightingDelta -= 38;
          adj.hazardPenalty += 2.2;
          adj.activeHazards.push(rep);
        } else if (rep.severity === 'caution') {
          adj.lightingDelta -= 18;
          adj.hazardPenalty += 0.9;
          adj.activeHazards.push(rep);
        } else {
          adj.lightingDelta += 10;
        }
      } else if (rep.category === 'other') {
        if (rep.severity === 'hazard') {
          adj.crowdDelta -= 22;
          adj.hazardPenalty += 2.6;
          adj.activeHazards.push(rep);
        } else if (rep.severity === 'caution') {
          adj.crowdDelta -= 15;
          adj.hazardPenalty += 1.0;
          adj.activeHazards.push(rep);
        } else {
          adj.crowdDelta += 14;
        }
      } else {
        // potholes, flooding, accidents, roadblocks, construction
        if (rep.severity === 'hazard') {
          adj.obstacleDelayFactor += rep.category === 'roadblocks' || rep.category === 'flooding' ? 0.6 : 0.45;
          adj.hazardPenalty += 2.0;
          adj.activeHazards.push(rep);
        } else if (rep.severity === 'caution') {
          adj.obstacleDelayFactor += 0.2;
          adj.hazardPenalty += 0.8;
          adj.activeHazards.push(rep);
        }
      }
    }
  }

  return adjustments;
}

function segmentTravelMinutes(
  seg: RoadSegment,
  mode: TransportMode,
  adj: SegmentAdjustment
): number {
  const km = seg.lengthMeters / 1000;
  let speedKmh = 4.8; // walk default
  if (mode === 'walk') {
    speedKmh = seg.isPedestrianFriendly ? 4.9 : 4.2;
    speedKmh *= 1 - (seg.congestionLevel / 100) * 0.12;
  } else if (mode === 'bike') {
    speedKmh = seg.hasBikeLane ? 17.5 : 13.5;
    speedKmh *= 1 - (seg.congestionLevel / 100) * 0.25;
  } else if (mode === 'bus') {
    // Government bus runs faster on segments served by official municipal lines; otherwise walking transfer
    if (seg.busLines.length > 0) {
      speedKmh = 21 - (seg.congestionLevel / 100) * 8;
    } else {
      speedKmh = 4.8; // walk segment to reach bus stop
    }
  } else if (mode === 'car') {
    speedKmh = 36 - (seg.congestionLevel / 100) * 20;
  }

  const baseMinutes = (km / Math.max(3.5, speedKmh)) * 60;
  return baseMinutes * adj.obstacleDelayFactor;
}

function edgeWeight(
  seg: RoadSegment,
  mode: TransportMode,
  strategy: RouteCriteria,
  nightSafetyMode: boolean,
  adj: SegmentAdjustment
): number {
  const timeMins = segmentTravelMinutes(seg, mode, adj);
  const lighting = Math.max(5, Math.min(100, seg.lightingScore + adj.lightingDelta));
  const crowd = Math.max(5, Math.min(100, seg.crowdAvailability + adj.crowdDelta));
  const congestion = seg.congestionLevel;
  const scenic = seg.scenicScore;

  // Mode suitability factors
  const modeBonus =
    mode === 'bus' && seg.busLines.length > 0
      ? 0.55
      : mode === 'bike' && !seg.hasBikeLane
        ? 1.25
        : mode === 'walk' && !seg.isPedestrianFriendly
          ? 1.35
          : 1;

  if (strategy === 'fastest') {
    return timeMins * modeBonus * (1 + adj.hazardPenalty * 0.12);
  }

  if (strategy === 'night_safety') {
    const darkPenalty = Math.pow((100 - lighting) / 25, 2);
    const lowCrowdPenalty = (100 - crowd) / 38;
    const nightMultiplier = nightSafetyMode ? 1.35 : 1.0;
    return (
      timeMins * 0.65 * modeBonus +
      (darkPenalty + lowCrowdPenalty + adj.hazardPenalty * 2.4) * nightMultiplier
    );
  }

  if (strategy === 'least_crowded') {
    const crowdPenalty = (crowd / 28) + (congestion / 30);
    const safetyFloor = nightSafetyMode ? Math.max(0, (70 - lighting) / 20) : 0;
    return timeMins * 0.8 * modeBonus + crowdPenalty + safetyFloor + adj.hazardPenalty * 1.1;
  }

  if (strategy === 'scenic') {
    const scenicReward = (100 - scenic) / 18;
    const parkReward = (100 - seg.greeneryPct) / 24;
    const landmarkBonus = seg.landmarksNearby.length > 0 ? 0.65 : 1.3;
    const safetyCheck = nightSafetyMode ? Math.max(0, (68 - lighting) / 22) : 0;
    return timeMins * 0.45 * modeBonus * landmarkBonus + scenicReward + parkReward + safetyCheck + adj.hazardPenalty * 0.9;
  }

  // balanced
  const darkPenalty = (100 - lighting) / 36;
  const congestionPenalty = congestion / 40;
  return timeMins * 0.9 * modeBonus + darkPenalty + congestionPenalty + adj.hazardPenalty * 1.4;
}

interface DijkstraResult {
  nodeIds: string[];
  segments: RoadSegment[];
}

function findOptimalPath(
  region: CityRegion,
  originId: string,
  destId: string,
  mode: TransportMode,
  strategy: RouteCriteria,
  nightSafetyMode: boolean,
  adjustments: Record<string, SegmentAdjustment>,
  penalizedSegments: Record<string, number> = {}
): DijkstraResult | null {
  const adjacency: Record<string, Array<{ to: string; seg: RoadSegment }>> = {};
  for (const n of region.nodes) adjacency[n.id] = [];
  for (const seg of region.segments) {
    adjacency[seg.from]?.push({ to: seg.to, seg });
    adjacency[seg.to]?.push({ to: seg.from, seg });
  }

  const dist: Record<string, number> = {};
  const prevNode: Record<string, string | null> = {};
  const prevSeg: Record<string, RoadSegment | null> = {};
  const visited: Record<string, boolean> = {};

  for (const n of region.nodes) {
    dist[n.id] = Infinity;
    prevNode[n.id] = null;
    prevSeg[n.id] = null;
  }
  dist[originId] = 0;

  while (true) {
    let u: string | null = null;
    let best = Infinity;
    for (const n of region.nodes) {
      if (!visited[n.id] && dist[n.id] < best) {
        best = dist[n.id];
        u = n.id;
      }
    }
    if (!u || u === destId || best === Infinity) break;
    visited[u] = true;

    for (const edge of adjacency[u] || []) {
      if (visited[edge.to]) continue;
      const adj = adjustments[edge.seg.id];
      const penaltyBoost = penalizedSegments[edge.seg.id] || 1;
      const w = edgeWeight(edge.seg, mode, strategy, nightSafetyMode, adj) * penaltyBoost;
      const alt = dist[u] + w;
      if (alt < dist[edge.to]) {
        dist[edge.to] = alt;
        prevNode[edge.to] = u;
        prevSeg[edge.to] = edge.seg;
      }
    }
  }

  if (dist[destId] === Infinity) return null;

  const nodeIds: string[] = [];
  const segments: RoadSegment[] = [];
  let curr: string | null = destId;
  while (curr) {
    nodeIds.unshift(curr);
    const s = prevSeg[curr];
    if (s) segments.unshift(s);
    curr = prevNode[curr];
  }

  return { nodeIds, segments };
}

function buildRouteOption(
  region: CityRegion,
  path: DijkstraResult,
  strategy: RouteCriteria,
  title: string,
  subtitle: string,
  mode: TransportMode,
  adjustments: Record<string, SegmentAdjustment>,
  totalRegionAlerts: number,
  totalRegionReports: number
): ComputedRouteOption {
  const nodeMap: Record<string, RoadNode> = {};
  for (const n of region.nodes) nodeMap[n.id] = n;

  const coordinates = path.nodeIds
    .map((id) => nodeMap[id])
    .filter(Boolean)
    .map((n) => ({ lat: n.lat, lng: n.lng }));

  let distanceMeters = 0;
  let durationMinutes = 0;
  let lightingSum = 0;
  let crowdSum = 0;
  let congestionSum = 0;
  let scenicSum = 0;
  let greenerySum = 0;
  let pedFriendlyDist = 0;
  const landmarkSet = new Set<string>();
  const busLineSet = new Set<string>();
  const hazardIds = new Set<string>();
  const hazardTimestamps: string[] = [];
  const steps: RouteStep[] = [];

  for (let i = 0; i < path.segments.length; i++) {
    const seg = path.segments[i];
    const adj = adjustments[seg.id];
    const segMins = segmentTravelMinutes(seg, mode, adj);
    const segLight = Math.max(5, Math.min(100, Math.round(seg.lightingScore + adj.lightingDelta)));
    const segCrowd = Math.max(5, Math.min(100, Math.round(seg.crowdAvailability + adj.crowdDelta)));

    distanceMeters += seg.lengthMeters;
    durationMinutes += segMins;
    lightingSum += segLight * seg.lengthMeters;
    crowdSum += segCrowd * seg.lengthMeters;
    congestionSum += seg.congestionLevel * seg.lengthMeters;
    scenicSum += seg.scenicScore * seg.lengthMeters;
    greenerySum += seg.greeneryPct * seg.lengthMeters;
    if (seg.isPedestrianFriendly) pedFriendlyDist += seg.lengthMeters;

    for (const lm of seg.landmarksNearby) landmarkSet.add(lm);
    for (const h of adj.activeHazards) {
      hazardIds.add(h.id);
      hazardTimestamps.push(h.createdAt);
    }

    let stepBusLine: string | undefined;
    if (mode === 'bus' && seg.busLines.length > 0) {
      stepBusLine = seg.busLines[0];
      busLineSet.add(seg.busLines[0]);
    }

    const toNodeId = path.nodeIds[i + 1];
    const toNode = nodeMap[toNodeId];
    const verb =
      mode === 'bus' && stepBusLine
        ? `Ride ${stepBusLine} along`
        : mode === 'bike'
          ? seg.hasBikeLane
            ? 'Cycle protected lane on'
            : 'Cycle along'
          : mode === 'car'
            ? 'Drive via'
            : 'Walk via';

    steps.push({
      instruction: `${verb} ${seg.streetName} toward ${toNode?.name || 'destination'}`,
      streetName: seg.streetName,
      distanceMeters: seg.lengthMeters,
      durationMinutes: Math.max(0, Math.round(segMins)),
      durationSeconds: Math.max(1, Math.round(segMins * 60)),
      lightingScore: segLight,
      crowdScore: segCrowd,
      busLine: stepBusLine,
    });
  }

  // Add government bus boarding wait if transit mode uses a municipal bus
  if (mode === 'bus' && busLineSet.size > 0) {
    durationMinutes += 4;
  }

  const safeDiv = Math.max(1, distanceMeters);
  const activeHazardCount = hazardIds.size;
  const avgLighting = Math.round(lightingSum / safeDiv);
  const pedPct = Math.round((pedFriendlyDist / safeDiv) * 100);
  const avgGreenPct = Math.round(greenerySum / safeDiv);
  const hazardScore = Math.max(0, Math.min(100, 100 - activeHazardCount * 35));

  const safetyAssessment = buildSafetyAssessment([
    {
      id: 'lighting',
      label: 'Streetlight Coverage',
      measuredValue: `${avgLighting}% (cached offline sector baseline)`,
      numericValue: avgLighting,
      weight: SAFETY_WEIGHTS.lighting,
      weightedContribution: null,
      source: `Offline Sector Pack (${region.name})`,
      lastUpdated: `${region.version}`,
      confidence: 'low',
      missing: false,
      details: 'Static offline street pack estimate plus local queued/cached community reports.',
    },
    {
      id: 'pedestrian',
      label: 'Pedestrian Infrastructure',
      measuredValue: `${pedPct}% pedestrian-friendly segments`,
      numericValue: pedPct,
      weight: SAFETY_WEIGHTS.pedestrian,
      weightedContribution: null,
      source: `Offline Sector Pack (${region.name})`,
      lastUpdated: `${region.version}`,
      confidence: 'low',
      missing: false,
      details: 'Derived from offline sector segment pedestrian attributes.',
    },
    {
      id: 'green_spaces',
      label: 'Nearby Green Spaces',
      measuredValue: `${region.parks.length} sector parks · ${avgGreenPct}% corridor canopy`,
      numericValue: avgGreenPct,
      weight: SAFETY_WEIGHTS.green_spaces,
      weightedContribution: null,
      source: `Offline Sector Pack (${region.name})`,
      lastUpdated: `${region.version}`,
      confidence: 'low',
      missing: false,
      details: 'Contextual only (0% weight in Night Safety score).',
    },
    {
      id: 'hazards',
      label: 'Recent Verified Road Hazards',
      measuredValue:
        totalRegionReports === 0
          ? 'Data unavailable'
          : `${activeHazardCount} active report${activeHazardCount === 1 ? '' : 's'} on path`,
      numericValue: totalRegionReports === 0 ? null : hazardScore,
      weight: SAFETY_WEIGHTS.hazards,
      weightedContribution: null,
      source: 'Cached + Local Offline Reports',
      lastUpdated: hazardTimestamps.sort().at(-1) || null,
      confidence:
        totalRegionReports === 0 ? 'none' : activeHazardCount > 0 ? 'medium' : 'low',
      missing: totalRegionReports === 0,
      details:
        totalRegionReports === 0
          ? '0 cached community reports in this offline sector. Absence of reports is not treated as hazard-free safety.'
          : 'Uses locally cached and offline-queued reports while disconnected.',
    },
    {
      id: 'visibility',
      label: 'Atmospheric Visibility',
      measuredValue: 'Data unavailable',
      numericValue: null,
      weight: SAFETY_WEIGHTS.visibility,
      weightedContribution: null,
      source: 'Open-Meteo Atmospheric API (Offline)',
      lastUpdated: null,
      confidence: 'none',
      missing: true,
      details: 'Live visibility requires internet connectivity.',
    },
  ]);

  return {
    id: `route-${region.id}-${strategy}-${mode}`,
    strategy,
    title,
    subtitle,
    nodeIds: path.nodeIds,
    coordinates,
    distanceMeters: Math.round(distanceMeters),
    durationMinutes: Math.max(1, Math.round(durationMinutes)),
    durationSeconds: Math.max(1, Math.round(durationMinutes * 60)),
    avgLightingScore: avgLighting,
    avgCrowdScore: Math.round(crowdSum / safeDiv),
    avgCongestionScore: Math.round(congestionSum / safeDiv),
    avgScenicScore: Math.round(scenicSum / safeDiv),
    greeneryPct: avgGreenPct,
    landmarksPassed: Array.from(landmarkSet),
    busLinesUsed: Array.from(busLineSet),
    activeHazardCount,
    hazardAvoidedCount: Math.max(0, totalRegionAlerts - activeHazardCount),
    steps,
    source: 'local_graph',
    lightingSource: 'cached_offline',
    trafficCrowdSource: 'cached_offline_baseline',
    safetyAssessment,
  };
}

export function computeMultiCriteriaRoutes(params: {
  region: CityRegion;
  originId: string;
  destinationId: string;
  mode: TransportMode;
  nightSafetyMode: boolean;
  preferredCriteria: RouteCriteria;
  reports: PublicReport[];
}): ComputedRouteOption[] {
  const { region, originId, destinationId, mode, nightSafetyMode, preferredCriteria, reports } = params;
  if (!originId || !destinationId || originId === destinationId) return [];

  const nowMs = Date.now();
  const adjustments = computeSegmentAdjustments(region, reports);
  const regionalNonExpired = reports.filter(
    (r) => r.regionId === region.id && !isReportExpired(r, nowMs)
  );
  const totalRegionReports = regionalNonExpired.length;
  const totalRegionAlerts = regionalNonExpired.filter(
    (r) => !r.resolved && r.severity !== 'positive'
  ).length;

  const definitions: Array<{
    strategy: RouteCriteria;
    title: string;
    subtitle: string;
  }> = [
    {
      strategy: 'night_safety',
      title: 'Night Safety Priority',
      subtitle: 'Maximum streetlight coverage, active crowds & hazard avoidance',
    },
    {
      strategy: 'fastest',
      title: 'Fastest Direct',
      subtitle: 'Lowest travel time with congestion-aware corridor selection',
    },
    {
      strategy: preferredCriteria === 'least_crowded' ? 'least_crowded' : 'balanced',
      title: preferredCriteria === 'least_crowded' ? 'Least Crowded Calm' : 'Balanced Urban',
      subtitle:
        preferredCriteria === 'least_crowded'
          ? 'Low pedestrian & traffic density with steady visibility'
          : 'Optimal blend of time, lighting, crowd presence & smooth surface',
    },
    {
      strategy: 'scenic',
      title: 'Scenic & Landmarks',
      subtitle: 'Prioritizes parks, greenery canopy, waterfronts & architecture',
    },
  ];

  const results: ComputedRouteOption[] = [];
  const usedSignatures = new Set<string>();

  for (const def of definitions) {
    let path = findOptimalPath(
      region,
      originId,
      destinationId,
      mode,
      def.strategy,
      nightSafetyMode,
      adjustments
    );
    if (!path) continue;

    let sig = path.nodeIds.join('>');
    // If an identical path was already produced by another strategy, gently nudge shared middle edges
    // so the user always sees genuinely distinct multi-route alternatives when available in the street graph.
    if (usedSignatures.has(sig) && path.segments.length > 2) {
      const penalties: Record<string, number> = {};
      for (let i = 1; i < path.segments.length - 1; i++) {
        penalties[path.segments[i].id] = 1.85;
      }
      const altPath = findOptimalPath(
        region,
        originId,
        destinationId,
        mode,
        def.strategy,
        nightSafetyMode,
        adjustments,
        penalties
      );
      if (altPath && altPath.nodeIds.join('>') !== sig) {
        path = altPath;
        sig = altPath.nodeIds.join('>');
      }
    }
    usedSignatures.add(sig);

    results.push(
      buildRouteOption(
        region,
        path,
        def.strategy,
        def.title,
        def.subtitle,
        mode,
        adjustments,
        totalRegionAlerts,
        totalRegionReports
      )
    );
  }

  // Order routes by Night Safety Mode or user's preferred criteria
  const targetTop: RouteCriteria = nightSafetyMode ? 'night_safety' : preferredCriteria;
  results.sort((a, b) => {
    if (nightSafetyMode) {
      return (b.safetyAssessment.rankingScore ?? -1) - (a.safetyAssessment.rankingScore ?? -1);
    }
    if (a.strategy === targetTop && b.strategy !== targetTop) return -1;
    if (b.strategy === targetTop && a.strategy !== targetTop) return 1;
    return 0;
  });

  return results;
}
