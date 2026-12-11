import type { User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import type {
  PublicReport,
  ReportCategory,
  ReportSeverity,
} from '../types/navigation';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  computeExpiresAt,
  deriveVerificationStatus,
  findPotentialDuplicates,
  normalizeReportCategory,
  redactPersonalContactDetails,
  sanitizeContributorAlias,
  type DuplicateCandidate,
} from './reportsMeta';

const VALID_ID_RE = /^[a-zA-Z0-9_-]+$/;

function timestampToIso(value: unknown, fallbackIso: string): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate: () => Date }).toDate === 'function'
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) {
    return value;
  }
  return fallbackIso;
}

function mapDocToPublicReport(data: Record<string, unknown>, docId: string): PublicReport {
  const nowIso = new Date().toISOString();
  const category = normalizeReportCategory(
    typeof data.category === 'string' ? data.category : 'other'
  );
  const createdAt = timestampToIso(data.createdAt, nowIso);
  const expiresAt = timestampToIso(
    data.expiresAt,
    computeExpiresAt(category, createdAt)
  );
  const resolved = Boolean(data.resolved);
  const resolvedAt = data.resolvedAt ? timestampToIso(data.resolvedAt, nowIso) : null;
  const confirmations =
    typeof data.confirmations === 'number' && Number.isFinite(data.confirmations)
      ? Math.max(1, Math.round(data.confirmations))
      : 1;
  const severity: ReportSeverity =
    data.severity === 'positive' || data.severity === 'caution' || data.severity === 'hazard'
      ? data.severity
      : 'caution';

  return {
    id: typeof data.id === 'string' && data.id ? data.id : docId,
    regionId: typeof data.regionId === 'string' ? data.regionId : 'worldwide',
    category,
    subtype: typeof data.subtype === 'string' ? data.subtype : 'Road hazard',
    severity,
    title: typeof data.title === 'string' ? data.title : 'Community Hazard Report',
    description: typeof data.description === 'string' ? data.description : '',
    lat: typeof data.lat === 'number' ? data.lat : 0,
    lng: typeof data.lng === 'number' ? data.lng : 0,
    streetName: typeof data.streetName === 'string' ? data.streetName : 'Marked Location',
    reportedBy:
      typeof data.reportedBy === 'string'
        ? sanitizeContributorAlias(data.reportedBy)
        : 'Community Contributor',
    authorUid: typeof data.authorUid === 'string' ? data.authorUid : undefined,
    createdAt,
    expiresAt,
    confirmations,
    verificationStatus: deriveVerificationStatus({
      confirmations,
      resolved,
      expiresAt,
    }),
    resolved,
    resolvedAt,
    pendingSync: false,
  };
}

export function subscribePublicReports(
  onData: (reports: PublicReport[]) => void,
  onNonFatalError?: (message: string) => void
): Unsubscribe {
  const path = 'publicReports';
  const q = query(collection(db, path), where('isPublic', '==', true));

  return onSnapshot(
    q,
    (snapshot) => {
      const mapped = snapshot.docs.map((d) =>
        mapDocToPublicReport(d.data() as Record<string, unknown>, d.id)
      );
      mapped.sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      onData(mapped);
    },
    (error) => {
      onNonFatalError?.(error.message);
      handleFirestoreError(error, OperationType.GET, path);
    }
  );
}

export async function createFirestoreReport(
  user: User,
  payload: {
    id?: string;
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
    createdAt: string;
    allowDuplicate?: boolean;
  },
  existingReports: PublicReport[]
): Promise<{
  ok: boolean;
  report?: PublicReport;
  duplicateCandidates?: DuplicateCandidate[];
  error?: string;
}> {
  if (!user.emailVerified) {
    return {
      ok: false,
      error: 'Please sign in with a verified Google account to publish reports.',
    };
  }

  const category = normalizeReportCategory(payload.category);
  const duplicates = findPotentialDuplicates(
    existingReports,
    payload.lat,
    payload.lng,
    category
  );
  if (duplicates.length > 0 && !payload.allowDuplicate) {
    return {
      ok: false,
      duplicateCandidates: duplicates,
      error:
        'A similar active report already exists nearby. Confirm the existing report or submit as a distinct report.',
    };
  }

  const rawId =
    payload.id && VALID_ID_RE.test(payload.id)
      ? payload.id.slice(0, 128)
      : `rep-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const cleanStreet = redactPersonalContactDetails(
    payload.streetName || 'Marked Location'
  ).slice(0, 140);
  let cleanTitle = redactPersonalContactDetails(
    payload.title || `Hazard near ${cleanStreet}`
  ).slice(0, 140);
  if (cleanTitle.length < 3) {
    cleanTitle = `Road hazard (${category})`.slice(0, 140);
  }
  const cleanDescription = redactPersonalContactDetails(
    payload.description || 'Reported road condition.'
  ).slice(0, 500);
  const safeAlias = sanitizeContributorAlias(
    payload.reportedBy || user.displayName || 'Community Contributor'
  ).slice(0, 40);
  const safeRegionId = (payload.regionId || 'worldwide').slice(0, 64);
  const safeSubtype = redactPersonalContactDetails(payload.subtype || 'Road hazard').slice(
    0,
    100
  );

  // Enforce future expiration relative to server time even if user backdated observation time slightly
  const nowIso = new Date().toISOString();
  const baseForTtl =
    Date.parse(payload.createdAt) > Date.now() - 3600 * 1000 ? payload.createdAt : nowIso;
  let expiresAtIso = computeExpiresAt(category, baseForTtl);
  if (Date.parse(expiresAtIso) <= Date.now() + 60_000) {
    expiresAtIso = computeExpiresAt(category, nowIso);
  }
  const expiresAtTs = Timestamp.fromDate(new Date(expiresAtIso));

  const reportDocRef = doc(db, 'publicReports', rawId);
  const confirmationDocRef = doc(db, 'publicReports', rawId, 'confirmations', user.uid);

  const batch = writeBatch(db);
  batch.set(reportDocRef, {
    id: rawId,
    regionId: safeRegionId,
    category,
    subtype: safeSubtype,
    severity: payload.severity,
    title: cleanTitle,
    description: cleanDescription,
    lat: Number(Math.max(-90, Math.min(90, payload.lat)).toFixed(6)),
    lng: Number(Math.max(-180, Math.min(180, payload.lng)).toFixed(6)),
    streetName: cleanStreet || 'Marked Location',
    reportedBy: safeAlias || 'Community Contributor',
    authorUid: user.uid,
    verificationStatus: 'unverified',
    confirmations: 1,
    resolved: false,
    resolvedAt: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    expiresAt: expiresAtTs,
    isPublic: true,
  });

  batch.set(confirmationDocRef, {
    userId: user.uid,
    reportId: rawId,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `publicReports/${rawId}`);
  }

  return {
    ok: true,
    report: {
      id: rawId,
      regionId: safeRegionId,
      category,
      subtype: safeSubtype,
      severity: payload.severity,
      title: cleanTitle,
      description: cleanDescription,
      lat: Number(payload.lat.toFixed(6)),
      lng: Number(payload.lng.toFixed(6)),
      streetName: cleanStreet || 'Marked Location',
      reportedBy: safeAlias || 'Community Contributor',
      authorUid: user.uid,
      createdAt: nowIso,
      expiresAt: expiresAtIso,
      confirmations: 1,
      verificationStatus: 'unverified',
      resolved: false,
      resolvedAt: null,
      pendingSync: false,
    },
  };
}

export async function confirmFirestoreReport(
  user: User,
  report: PublicReport
): Promise<{ ok: boolean; alreadyConfirmed?: boolean; nextCount?: number }> {
  const confirmationPath = `publicReports/${report.id}/confirmations/${user.uid}`;
  const confirmationRef = doc(db, 'publicReports', report.id, 'confirmations', user.uid);

  try {
    const existingSnap = await getDoc(confirmationRef);
    if (existingSnap.exists()) {
      return { ok: true, alreadyConfirmed: true, nextCount: report.confirmations };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, confirmationPath);
  }

  const nextCount = (report.confirmations || 1) + 1;
  const nextStatus = nextCount >= 2 ? 'verified' : 'unverified';
  const reportRef = doc(db, 'publicReports', report.id);

  const batch = writeBatch(db);
  batch.update(reportRef, {
    confirmations: nextCount,
    verificationStatus: nextStatus,
    updatedAt: serverTimestamp(),
  });
  batch.set(confirmationRef, {
    userId: user.uid,
    reportId: report.id,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `publicReports/${report.id}`);
  }

  return { ok: true, alreadyConfirmed: false, nextCount };
}

export async function resolveFirestoreReport(
  _user: User,
  report: PublicReport
): Promise<{ ok: boolean; nextResolved: boolean }> {
  const nextResolved = !report.resolved;
  const nextStatus = nextResolved
    ? 'resolved'
    : report.confirmations >= 2
      ? 'verified'
      : 'unverified';
  const reportRef = doc(db, 'publicReports', report.id);

  try {
    await updateDoc(reportRef, {
      resolved: nextResolved,
      resolvedAt: nextResolved ? serverTimestamp() : null,
      verificationStatus: nextStatus,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `publicReports/${report.id}`);
  }

  return { ok: true, nextResolved };
}

export async function hasUserConfirmedFirestoreReport(
  user: User,
  reportId: string
): Promise<boolean> {
  const confirmationPath = `publicReports/${reportId}/confirmations/${user.uid}`;
  try {
    const snap = await getDoc(doc(db, 'publicReports', reportId, 'confirmations', user.uid));
    return snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, confirmationPath);
  }
}
