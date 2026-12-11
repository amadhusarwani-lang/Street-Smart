import { haversineMeters } from '../data/regions.ts';
import type {
  PublicReport,
  ReportCategory,
  ReportSeverity,
  ReportVerificationStatus,
} from '../types/navigation.ts';

export interface ReportCategoryMeta {
  id: ReportCategory;
  label: string;
  shortLabel: string;
  defaultSeverity: ReportSeverity;
  ttlHours: number;
  ttlLabel: string;
  glyph: string;
  colorHex: string;
  subtypes: Array<{ label: string; severity: ReportSeverity }>;
}

export const REPORT_CATEGORIES: ReportCategoryMeta[] = [
  {
    id: 'potholes',
    label: 'Potholes',
    shortLabel: 'Potholes',
    defaultSeverity: 'caution',
    ttlHours: 24 * 30,
    ttlLabel: '30 days',
    glyph: 'P',
    colorHex: '#F59E0B',
    subtypes: [
      { label: 'Deep Pothole / Pavement Collapse', severity: 'hazard' },
      { label: 'Surface Crack / Uneven Asphalt', severity: 'caution' },
    ],
  },
  {
    id: 'broken_streetlights',
    label: 'Broken streetlights',
    shortLabel: 'Streetlights',
    defaultSeverity: 'hazard',
    ttlHours: 24 * 14,
    ttlLabel: '14 days',
    glyph: 'L',
    colorHex: '#EA580C',
    subtypes: [
      { label: 'Streetlight Outage — Dark Stretch', severity: 'hazard' },
      { label: 'Dim / Flickering Streetlamps', severity: 'caution' },
    ],
  },
  {
    id: 'flooding',
    label: 'Flooding',
    shortLabel: 'Flooding',
    defaultSeverity: 'hazard',
    ttlHours: 48,
    ttlLabel: '48 hours',
    glyph: 'F',
    colorHex: '#0284C7',
    subtypes: [
      { label: 'Deep Waterlogging — Impassable', severity: 'hazard' },
      { label: 'Standing Water / Slippery Curb', severity: 'caution' },
    ],
  },
  {
    id: 'accidents',
    label: 'Accidents',
    shortLabel: 'Accidents',
    defaultSeverity: 'hazard',
    ttlHours: 12,
    ttlLabel: '12 hours',
    glyph: 'A',
    colorHex: '#E11D48',
    subtypes: [
      { label: 'Traffic Collision — Lane Blocked', severity: 'hazard' },
      { label: 'Minor Incident / Emergency Crews', severity: 'caution' },
    ],
  },
  {
    id: 'roadblocks',
    label: 'Roadblocks',
    shortLabel: 'Roadblocks',
    defaultSeverity: 'hazard',
    ttlHours: 72,
    ttlLabel: '72 hours',
    glyph: 'R',
    colorHex: '#DC2626',
    subtypes: [
      { label: 'Full Road Closure / Barricade', severity: 'hazard' },
      { label: 'Partial Lane Blockage / Debris', severity: 'caution' },
    ],
  },
  {
    id: 'construction',
    label: 'Construction',
    shortLabel: 'Construction',
    defaultSeverity: 'caution',
    ttlHours: 24 * 30,
    ttlLabel: '30 days',
    glyph: 'C',
    colorHex: '#D97706',
    subtypes: [
      { label: 'Major Roadwork — Detour Required', severity: 'hazard' },
      { label: 'Sidewalk / Utility Trench Work', severity: 'caution' },
    ],
  },
  {
    id: 'other',
    label: 'Other road hazards',
    shortLabel: 'Other',
    defaultSeverity: 'caution',
    ttlHours: 24 * 7,
    ttlLabel: '7 days',
    glyph: '!',
    colorHex: '#7C3AED',
    subtypes: [
      { label: 'Safety / Visibility Hazard', severity: 'hazard' },
      { label: 'Fallen Tree, Ice, or Surface Hazard', severity: 'caution' },
    ],
  },
];

export const REPORT_CATEGORY_MAP: Record<ReportCategory, ReportCategoryMeta> =
  REPORT_CATEGORIES.reduce(
    (acc, item) => {
      acc[item.id] = item;
      return acc;
    },
    {} as Record<ReportCategory, ReportCategoryMeta>
  );

export function normalizeReportCategory(raw?: string | null): ReportCategory {
  if (!raw) return 'other';
  const normalized = raw.trim().toLowerCase();
  if (normalized in REPORT_CATEGORY_MAP) {
    return normalized as ReportCategory;
  }
  // Migrate legacy 3-category names seamlessly
  if (normalized === 'lighting') return 'broken_streetlights';
  if (normalized === 'obstacle') return 'potholes';
  if (normalized === 'safety') return 'other';
  return 'other';
}

export function getCategoryMeta(category: string): ReportCategoryMeta {
  return REPORT_CATEGORY_MAP[normalizeReportCategory(category)];
}

export function computeExpiresAt(category: ReportCategory, createdAtIso: string): string {
  const baseMs = Date.parse(createdAtIso);
  const safeBase = Number.isFinite(baseMs) ? baseMs : Date.now();
  const ttlHours = getCategoryMeta(category).ttlHours;
  return new Date(safeBase + ttlHours * 3600 * 1000).toISOString();
}

export function isReportExpired(
  report: Pick<PublicReport, 'expiresAt' | 'resolved'>,
  nowMs = Date.now()
): boolean {
  if (report.resolved) return false;
  const expMs = Date.parse(report.expiresAt);
  if (!Number.isFinite(expMs)) return false;
  return expMs <= nowMs;
}

export function deriveVerificationStatus(
  report: Pick<PublicReport, 'confirmations' | 'resolved' | 'expiresAt'>,
  nowMs = Date.now()
): ReportVerificationStatus {
  if (report.resolved) return 'resolved';
  if (isReportExpired(report, nowMs)) return 'expired';
  if ((report.confirmations || 1) >= 2) return 'verified';
  return 'unverified';
}

export function formatRemainingTtl(expiresAtIso: string, nowMs = Date.now()): string {
  const expMs = Date.parse(expiresAtIso);
  if (!Number.isFinite(expMs)) return 'Active';
  const diffMs = expMs - nowMs;
  if (diffMs <= 0) return 'Expired';
  const hours = Math.floor(diffMs / 3600000);
  if (hours < 1) {
    const mins = Math.max(1, Math.round(diffMs / 60000));
    return `Expires in ${mins}m`;
  }
  if (hours < 48) {
    return `Expires in ${hours}h`;
  }
  const days = Math.round(hours / 24);
  return `Expires in ${days}d`;
}

// Privacy Protection: Strip accidental emails, phone numbers, URLs with PII, or handles
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_RE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)?\d{3,4}[\s.-]?\d{4}\b/g;

export function redactPersonalContactDetails(input: string): string {
  return input
    .replace(EMAIL_RE, '[redacted contact]')
    .replace(PHONE_RE, (match) => {
      const digits = match.replace(/\D/g, '');
      return digits.length >= 7 ? '[redacted contact]' : match;
    })
    .trim();
}

export function sanitizeContributorAlias(rawName?: string | null): string {
  if (!rawName || !rawName.trim()) return 'Community Contributor';
  const cleaned = redactPersonalContactDetails(rawName).replace(/@[A-Za-z0-9_.-]+/g, '').trim();
  if (!cleaned || cleaned.includes('[redacted contact]')) {
    return 'Community Contributor';
  }
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0].slice(0, 16)} ${parts[1].charAt(0).toUpperCase()}.`;
  }
  return parts[0].slice(0, 24);
}

export interface DuplicateCandidate {
  report: PublicReport;
  distanceMeters: number;
  reason: string;
}

export function findPotentialDuplicates(
  reports: PublicReport[],
  lat: number,
  lng: number,
  category: ReportCategory,
  radiusMeters = 150,
  nowMs = Date.now()
): DuplicateCandidate[] {
  const candidates: DuplicateCandidate[] = [];
  for (const r of reports) {
    if (r.resolved || isReportExpired(r, nowMs)) continue;
    const dist = haversineMeters(lat, lng, r.lat, r.lng);
    const sameCategory = r.category === category;
    const maxDist = sameCategory ? radiusMeters : 50;
    if (dist <= maxDist) {
      candidates.push({
        report: r,
        distanceMeters: dist,
        reason: sameCategory
          ? `Same category (${getCategoryMeta(r.category).label}) within ${dist} m`
          : `Active ${getCategoryMeta(r.category).label.toLowerCase()} hazard at exact spot (${dist} m)`,
      });
    }
  }
  return candidates.sort((a, b) => a.distanceMeters - b.distanceMeters);
}
