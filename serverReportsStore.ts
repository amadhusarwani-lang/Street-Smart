import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { INITIAL_REPORTS } from './src/data/regions.ts';
import {
  computeExpiresAt,
  deriveVerificationStatus,
  findPotentialDuplicates,
  getCategoryMeta,
  isReportExpired,
  normalizeReportCategory,
  redactPersonalContactDetails,
  sanitizeContributorAlias,
  type DuplicateCandidate,
} from './src/lib/reportsMeta.ts';
import type { PublicReport, ReportCategory, ReportSeverity } from './src/types/navigation.ts';

interface StoredReportRecord extends PublicReport {
  confirmedTokens?: string[];
}

interface SupabaseReportRow {
  id: string;
  region_id: string;
  category: string;
  subtype: string;
  severity: string;
  title: string;
  description: string;
  lat: number;
  lng: number;
  street_name: string;
  reported_by: string;
  verification_status: string;
  confirmations: number;
  confirmed_tokens?: string[] | null;
  resolved: boolean;
  resolved_at?: string | null;
  created_at: string;
  expires_at: string;
}

export type DateFilterRange = 'all' | '24h' | '7d' | '30d';

export interface ListReportsOptions {
  regionId?: string;
  category?: string;
  dateRange?: DateFilterRange;
  includeResolved?: boolean;
  includeExpired?: boolean;
}

export interface CreateReportInput {
  id?: string;
  regionId?: string;
  category?: string;
  subtype?: string;
  severity?: ReportSeverity;
  title?: string;
  description?: string;
  lat?: number;
  lng?: number;
  streetName?: string;
  reportedBy?: string;
  createdAt?: string;
  voterToken?: string;
  allowDuplicate?: boolean;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const DB_FILE = path.join(DATA_DIR, 'lumina_db.json');
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

let supabaseClient: SupabaseClient | null = null;
let supabaseInitAttempted = false;

function getSupabase(): SupabaseClient | null {
  if (supabaseInitAttempted) return supabaseClient;
  supabaseInitAttempted = true;
  const url = process.env.SUPABASE_URL?.trim();
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.SUPABASE_ANON_KEY?.trim();
  if (url && key) {
    supabaseClient = createClient(url, key, {
      auth: { persistSession: false },
    });
  }
  return supabaseClient;
}

export function getReportsStorageBackend(): 'supabase' | 'server_file' {
  return getSupabase() ? 'supabase' : 'server_file';
}

function hashToken(rawToken?: string | null): string | null {
  if (!rawToken || !rawToken.trim()) return null;
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex').slice(0, 24);
}

function normalizeStoredRecord(raw: Partial<StoredReportRecord>, nowMs = Date.now()): StoredReportRecord {
  const category = normalizeReportCategory(raw.category);
  const meta = getCategoryMeta(category);
  const createdAt =
    raw.createdAt && Number.isFinite(Date.parse(raw.createdAt))
      ? new Date(Date.parse(raw.createdAt)).toISOString()
      : new Date(nowMs).toISOString();
  const expiresAt =
    raw.expiresAt && Number.isFinite(Date.parse(raw.expiresAt))
      ? new Date(Date.parse(raw.expiresAt)).toISOString()
      : computeExpiresAt(category, createdAt);
  const resolved = Boolean(raw.resolved);
  const confirmations = Math.max(1, Number(raw.confirmations) || 1);
  const verificationStatus = deriveVerificationStatus(
    { confirmations, resolved, expiresAt },
    nowMs
  );

  const cleanDescription = redactPersonalContactDetails(raw.description || '').slice(0, 500);
  const rawTitle = redactPersonalContactDetails(raw.title || '').slice(0, 140);
  const cleanTitle = rawTitle || `${meta.label} near ${redactPersonalContactDetails(raw.streetName || 'street segment')}`;

  return {
    id:
      raw.id && /^rep-[a-zA-Z0-9_-]{3,80}$/.test(raw.id)
        ? raw.id
        : `rep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    regionId: raw.regionId || 'worldwide',
    category,
    subtype: redactPersonalContactDetails(raw.subtype || meta.subtypes[0]?.label || meta.label).slice(0, 100),
    severity:
      raw.severity === 'positive' || raw.severity === 'caution' || raw.severity === 'hazard'
        ? raw.severity
        : meta.defaultSeverity,
    title: cleanTitle,
    description: cleanDescription,
    lat: Number(raw.lat) || 0,
    lng: Number(raw.lng) || 0,
    streetName: redactPersonalContactDetails(raw.streetName || 'Nearby Street Segment').slice(0, 140),
    reportedBy: sanitizeContributorAlias(raw.reportedBy),
    createdAt,
    expiresAt,
    confirmations,
    verificationStatus,
    resolved,
    resolvedAt: resolved ? raw.resolvedAt || null : null,
    confirmedTokens: Array.isArray(raw.confirmedTokens) ? raw.confirmedTokens.slice(0, 200) : [],
  };
}

function toPublicReport(rec: StoredReportRecord, nowMs = Date.now()): PublicReport {
  const { confirmedTokens: _omit, ...pub } = rec;
  return {
    ...pub,
    verificationStatus: deriveVerificationStatus(rec, nowMs),
  };
}

function fromSupabaseRow(row: SupabaseReportRow, nowMs = Date.now()): StoredReportRecord {
  return normalizeStoredRecord(
    {
      id: row.id,
      regionId: row.region_id,
      category: normalizeReportCategory(row.category),
      subtype: row.subtype,
      severity: row.severity as ReportSeverity,
      title: row.title,
      description: row.description,
      lat: row.lat,
      lng: row.lng,
      streetName: row.street_name,
      reportedBy: row.reported_by,
      confirmations: row.confirmations,
      confirmedTokens: Array.isArray(row.confirmed_tokens) ? row.confirmed_tokens : [],
      resolved: row.resolved,
      resolvedAt: row.resolved_at || null,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    },
    nowMs
  );
}

function toSupabaseRow(rec: StoredReportRecord): SupabaseReportRow {
  return {
    id: rec.id,
    region_id: rec.regionId,
    category: rec.category,
    subtype: rec.subtype,
    severity: rec.severity,
    title: rec.title,
    description: rec.description,
    lat: rec.lat,
    lng: rec.lng,
    street_name: rec.streetName,
    reported_by: rec.reportedBy,
    verification_status: rec.verificationStatus,
    confirmations: rec.confirmations,
    confirmed_tokens: rec.confirmedTokens || [],
    resolved: rec.resolved,
    resolved_at: rec.resolvedAt || null,
    created_at: rec.createdAt,
    expires_at: rec.expiresAt,
  };
}

function readLocalReportsRaw(): StoredReportRecord[] {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    const seeded = INITIAL_REPORTS.map((r) => normalizeStoredRecord(r));
    fs.writeFileSync(DB_FILE, JSON.stringify({ reports: seeded, profiles: [] }, null, 2), 'utf8');
    return seeded;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw) as { reports?: Partial<StoredReportRecord>[]; profiles?: unknown[] };
    const list = Array.isArray(parsed.reports) ? parsed.reports : INITIAL_REPORTS;
    return list.map((item) => normalizeStoredRecord(item));
  } catch {
    return INITIAL_REPORTS.map((r) => normalizeStoredRecord(r));
  }
}

function writeLocalReportsRaw(reports: StoredReportRecord[]): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  let existingProfiles: unknown[] = [];
  if (fs.existsSync(DB_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) as { profiles?: unknown[] };
      if (Array.isArray(parsed.profiles)) existingProfiles = parsed.profiles;
    } catch {
      // Ignore
    }
  }
  fs.writeFileSync(
    DB_FILE,
    JSON.stringify({ reports, profiles: existingProfiles }, null, 2),
    'utf8'
  );
}

/**
 * Loads all reports from Supabase (if configured) or persistent server file,
 * automatically updates expired report statuses, and prunes reports expired > 7 days.
 */
async function loadAllNormalizedReports(): Promise<StoredReportRecord[]> {
  const nowMs = Date.now();
  const sb = getSupabase();

  if (sb) {
    const { data, error } = await sb
      .from('public_reports')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(500);

    if (!error && Array.isArray(data)) {
      if (data.length === 0) {
        const seeded = INITIAL_REPORTS.map((r) => normalizeStoredRecord(r, nowMs));
        await sb.from('public_reports').upsert(seeded.map(toSupabaseRow));
        return seeded;
      }

      const records: StoredReportRecord[] = [];
      const expiredIdsToUpdate: string[] = [];
      const staleIdsToDelete: string[] = [];

      for (const row of data as SupabaseReportRow[]) {
        const rec = fromSupabaseRow(row, nowMs);
        const expMs = Date.parse(rec.expiresAt);
        if (!rec.resolved && Number.isFinite(expMs) && nowMs - expMs > SEVEN_DAYS_MS) {
          staleIdsToDelete.push(rec.id);
          continue;
        }
        if (rec.verificationStatus === 'expired' && row.verification_status !== 'expired') {
          expiredIdsToUpdate.push(rec.id);
        }
        records.push(rec);
      }

      if (expiredIdsToUpdate.length > 0) {
        await sb
          .from('public_reports')
          .update({ verification_status: 'expired' })
          .in('id', expiredIdsToUpdate);
      }
      if (staleIdsToDelete.length > 0) {
        await sb.from('public_reports').delete().in('id', staleIdsToDelete);
      }
      return records;
    }
  }

  // Persistent local server file fallback (migrates legacy categories & prunes old expired entries)
  const local = readLocalReportsRaw();
  const retained: StoredReportRecord[] = [];
  let changed = false;

  for (const rec of local) {
    const expMs = Date.parse(rec.expiresAt);
    if (!rec.resolved && Number.isFinite(expMs) && nowMs - expMs > SEVEN_DAYS_MS) {
      changed = true;
      continue;
    }
    const freshStatus = deriveVerificationStatus(rec, nowMs);
    if (freshStatus !== rec.verificationStatus) {
      changed = true;
      retained.push({ ...rec, verificationStatus: freshStatus });
    } else {
      retained.push(rec);
    }
  }

  if (changed) {
    writeLocalReportsRaw(retained);
  }
  return retained;
}

export async function listReports(options: ListReportsOptions = {}): Promise<{
  reports: PublicReport[];
  storageBackend: 'supabase' | 'server_file';
  expiredCount: number;
}> {
  const nowMs = Date.now();
  const all = await loadAllNormalizedReports();
  let expiredCount = 0;

  const filtered = all
    .map((r) => toPublicReport(r, nowMs))
    .filter((r) => {
      const expired = isReportExpired(r, nowMs);
      if (expired) expiredCount++;

      if (!options.includeExpired && expired) return false;
      if (options.includeResolved === false && r.resolved) return false;
      if (options.regionId && r.regionId !== options.regionId) return false;
      if (options.category && options.category !== 'all') {
        const targetCat = normalizeReportCategory(options.category);
        if (r.category !== targetCat) return false;
      }

      if (options.dateRange && options.dateRange !== 'all') {
        const createdMs = Date.parse(r.createdAt);
        const maxAgeHours =
          options.dateRange === '24h' ? 24 : options.dateRange === '7d' ? 24 * 7 : 24 * 30;
        if (Number.isFinite(createdMs) && nowMs - createdMs > maxAgeHours * 3600 * 1000) {
          return false;
        }
      }
      return true;
    });

  return {
    reports: filtered,
    storageBackend: getReportsStorageBackend(),
    expiredCount,
  };
}

export async function getActiveReportsForRouting(): Promise<PublicReport[]> {
  const { reports } = await listReports({
    includeExpired: false,
    includeResolved: false,
  });
  return reports;
}

export async function checkDuplicateReports(params: {
  lat: number;
  lng: number;
  category: ReportCategory;
}): Promise<DuplicateCandidate[]> {
  const { reports } = await listReports({
    includeExpired: false,
    includeResolved: false,
  });
  return findPotentialDuplicates(reports, params.lat, params.lng, params.category);
}

export async function createReport(input: CreateReportInput): Promise<{
  created: boolean;
  report?: PublicReport;
  duplicateCandidates?: DuplicateCandidate[];
  error?: string;
}> {
  if (
    typeof input.lat !== 'number' ||
    typeof input.lng !== 'number' ||
    !Number.isFinite(input.lat) ||
    !Number.isFinite(input.lng) ||
    input.lat < -90 ||
    input.lat > 90 ||
    input.lng < -180 ||
    input.lng > 180
  ) {
    return { created: false, error: 'Valid geographic coordinates (lat/lng) are required.' };
  }

  const cleanDesc = redactPersonalContactDetails(input.description || '').slice(0, 500);
  const cleanTitle = redactPersonalContactDetails(input.title || '').slice(0, 140);
  if (!cleanDesc && !cleanTitle) {
    return { created: false, error: 'A description of the road condition is required.' };
  }

  const category = normalizeReportCategory(input.category);
  const nowMs = Date.now();
  const existing = await loadAllNormalizedReports();

  if (!input.allowDuplicate) {
    const activePublic = existing
      .map((r) => toPublicReport(r, nowMs))
      .filter((r) => !r.resolved && !isReportExpired(r, nowMs));
    const dupes = findPotentialDuplicates(activePublic, input.lat, input.lng, category, 150, nowMs);
    if (dupes.length > 0) {
      return {
        created: false,
        duplicateCandidates: dupes,
        error: 'Potential duplicate report detected nearby.',
      };
    }
  }

  const tokenHash = hashToken(input.voterToken);
  const record = normalizeStoredRecord(
    {
      id: input.id,
      regionId: input.regionId || 'worldwide',
      category,
      subtype: input.subtype,
      severity: input.severity,
      title: cleanTitle || cleanDesc.slice(0, 80),
      description: cleanDesc || cleanTitle,
      lat: input.lat,
      lng: input.lng,
      streetName: input.streetName,
      reportedBy: input.reportedBy,
      createdAt: input.createdAt,
      confirmations: 1,
      confirmedTokens: tokenHash ? [tokenHash] : [],
      resolved: false,
    },
    nowMs
  );

  const sb = getSupabase();
  if (sb) {
    const { error } = await sb.from('public_reports').upsert(toSupabaseRow(record));
    if (!error) {
      return { created: true, report: toPublicReport(record, nowMs) };
    }
  }

  const updated = [record, ...existing.filter((r) => r.id !== record.id)];
  writeLocalReportsRaw(updated);
  return { created: true, report: toPublicReport(record, nowMs) };
}

export async function syncOfflineReports(
  incoming: Partial<PublicReport>[]
): Promise<{ syncedIds: string[]; createdReports: PublicReport[] }> {
  const existing = await loadAllNormalizedReports();
  const existingIds = new Set(existing.map((r) => r.id));
  const syncedIds: string[] = [];
  const createdRecords: StoredReportRecord[] = [];
  const nowMs = Date.now();

  for (const item of incoming) {
    if (
      typeof item.lat !== 'number' ||
      typeof item.lng !== 'number' ||
      (!item.title && !item.description)
    ) {
      continue;
    }
    const cleanId =
      item.id && /^rep-[a-zA-Z0-9_-]{3,80}$/.test(item.id)
        ? item.id
        : `rep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    syncedIds.push(cleanId);
    if (!existingIds.has(cleanId)) {
      const rec = normalizeStoredRecord({ ...item, id: cleanId }, nowMs);
      existingIds.add(cleanId);
      createdRecords.push(rec);
    }
  }

  if (createdRecords.length > 0) {
    const sb = getSupabase();
    if (sb) {
      await sb.from('public_reports').upsert(createdRecords.map(toSupabaseRow));
    } else {
      writeLocalReportsRaw([...createdRecords, ...existing]);
    }
  }

  return {
    syncedIds,
    createdReports: createdRecords.map((r) => toPublicReport(r, nowMs)),
  };
}

export async function verifyReport(
  id: string,
  voterToken?: string | null
): Promise<{ report?: PublicReport; alreadyConfirmed?: boolean; notFound?: boolean }> {
  const nowMs = Date.now();
  const all = await loadAllNormalizedReports();
  const idx = all.findIndex((r) => r.id === id);
  if (idx === -1) return { notFound: true };

  const target = all[idx];
  const tokenHash = hashToken(voterToken);
  const tokens = Array.isArray(target.confirmedTokens) ? [...target.confirmedTokens] : [];

  if (tokenHash && tokens.includes(tokenHash)) {
    return { report: toPublicReport(target, nowMs), alreadyConfirmed: true };
  }

  if (tokenHash) tokens.push(tokenHash);
  const nextConfirmations = target.confirmations + 1;
  const nextRecord: StoredReportRecord = {
    ...target,
    confirmations: nextConfirmations,
    confirmedTokens: tokens.slice(-200),
    verificationStatus: deriveVerificationStatus(
      {
        confirmations: nextConfirmations,
        resolved: target.resolved,
        expiresAt: target.expiresAt,
      },
      nowMs
    ),
  };

  const sb = getSupabase();
  if (sb) {
    const { error } = await sb
      .from('public_reports')
      .update({
        confirmations: nextRecord.confirmations,
        confirmed_tokens: nextRecord.confirmedTokens,
        verification_status: nextRecord.verificationStatus,
      })
      .eq('id', id);
    if (!error) {
      return { report: toPublicReport(nextRecord, nowMs), alreadyConfirmed: false };
    }
  }

  all[idx] = nextRecord;
  writeLocalReportsRaw(all);
  return { report: toPublicReport(nextRecord, nowMs), alreadyConfirmed: false };
}

export async function resolveReport(
  id: string,
  explicitResolved?: boolean
): Promise<{ report?: PublicReport; notFound?: boolean }> {
  const nowMs = Date.now();
  const all = await loadAllNormalizedReports();
  const idx = all.findIndex((r) => r.id === id);
  if (idx === -1) return { notFound: true };

  const target = all[idx];
  const nextResolved =
    typeof explicitResolved === 'boolean' ? explicitResolved : !target.resolved;
  const resolvedAt = nextResolved ? new Date(nowMs).toISOString() : null;
  const nextStatus = deriveVerificationStatus(
    {
      confirmations: target.confirmations,
      resolved: nextResolved,
      expiresAt: target.expiresAt,
    },
    nowMs
  );

  const nextRecord: StoredReportRecord = {
    ...target,
    resolved: nextResolved,
    resolvedAt,
    verificationStatus: nextStatus,
  };

  const sb = getSupabase();
  if (sb) {
    const { error } = await sb
      .from('public_reports')
      .update({
        resolved: nextRecord.resolved,
        resolved_at: nextRecord.resolvedAt,
        verification_status: nextRecord.verificationStatus,
      })
      .eq('id', id);
    if (!error) {
      return { report: toPublicReport(nextRecord, nowMs) };
    }
  }

  all[idx] = nextRecord;
  writeLocalReportsRaw(all);
  return { report: toPublicReport(nextRecord, nowMs) };
}
