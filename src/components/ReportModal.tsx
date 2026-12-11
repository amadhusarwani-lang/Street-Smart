import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Crosshair,
  LogIn,
  Shield,
  ThumbsUp,
  X,
} from 'lucide-react';
import {
  findPotentialDuplicates,
  getCategoryMeta,
  REPORT_CATEGORIES,
  type DuplicateCandidate,
} from '../lib/reportsMeta';
import type {
  CityRegion,
  LatLngPoint,
  PublicReport,
  ReportCategory,
  ReportSeverity,
} from '../types/navigation';

interface ReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  region: CityRegion;
  isWorldwide?: boolean;
  worldwideCenter?: { name: string; lat: number; lng: number };
  pickedCoords: LatLngPoint | null;
  pickedStreetName: string;
  onStartMapPick: () => void;
  isOfflineActive: boolean;
  firebaseUser: { uid: string; displayName: string | null } | null;
  onSignInGoogle: () => void;
  initialCategory?: ReportCategory;
  reporterName: string;
  existingReports: PublicReport[];
  onVerifyExisting: (id: string) => void;
  onSubmitReport: (payload: {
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
  }) => Promise<{ ok: boolean; duplicateCandidates?: DuplicateCandidate[]; error?: string }>;
}

function toLocalDateTimeInput(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export const ReportModal: React.FC<ReportModalProps> = ({
  isOpen,
  onClose,
  region,
  isWorldwide,
  worldwideCenter,
  pickedCoords,
  pickedStreetName,
  onStartMapPick,
  isOfflineActive,
  firebaseUser,
  onSignInGoogle,
  initialCategory,
  reporterName,
  existingReports,
  onVerifyExisting,
  onSubmitReport,
}) => {
  const [category, setCategory] = useState<ReportCategory>(initialCategory || 'potholes');
  const [subtypeIdx, setSubtypeIdx] = useState(0);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [observedAtLocal, setObservedAtLocal] = useState(() => toLocalDateTimeInput());
  const [selectedNodeId, setSelectedNodeId] = useState(region.nodes[0]?.id || '');
  const [manualLat, setManualLat] = useState<string>('');
  const [manualLng, setManualLng] = useState<string>('');
  const [serverDuplicates, setServerDuplicates] = useState<DuplicateCandidate[]>([]);
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setSelectedNodeId(region.nodes[0]?.id || '');
  }, [region.id, region.nodes]);

  useEffect(() => {
    if (isOpen) {
      if (initialCategory) {
        setCategory(initialCategory);
        setSubtypeIdx(0);
      }
      setObservedAtLocal(toLocalDateTimeInput());
      setAllowDuplicate(false);
      setFormError(null);
      if (pickedCoords) {
        setManualLat(pickedCoords.lat.toFixed(5));
        setManualLng(pickedCoords.lng.toFixed(5));
      } else {
        setManualLat('');
        setManualLng('');
      }
    }
  }, [isOpen, pickedCoords, initialCategory]);

  const catMeta = getCategoryMeta(category);
  const chosenOption = catMeta.subtypes[subtypeIdx] || catMeta.subtypes[0];
  const fallbackNode = region.nodes.find((n) => n.id === selectedNodeId) || region.nodes[0];

  const defaultLat = pickedCoords
    ? pickedCoords.lat
    : isWorldwide && worldwideCenter
      ? worldwideCenter.lat
      : fallbackNode?.lat ?? region.center.lat;
  const defaultLng = pickedCoords
    ? pickedCoords.lng
    : isWorldwide && worldwideCenter
      ? worldwideCenter.lng
      : fallbackNode?.lng ?? region.center.lng;

  const parsedLat = manualLat.trim() !== '' ? Number(manualLat) : defaultLat;
  const parsedLng = manualLng.trim() !== '' ? Number(manualLng) : defaultLng;
  const targetLat = Number.isFinite(parsedLat) ? parsedLat : defaultLat;
  const targetLng = Number.isFinite(parsedLng) ? parsedLng : defaultLng;

  const targetStreet = pickedCoords
    ? pickedStreetName
    : isWorldwide && worldwideCenter
      ? worldwideCenter.name
      : fallbackNode?.name || 'Street Segment';

  // Local duplicate check (instant)
  const localDuplicates = useMemo(
    () => findPotentialDuplicates(existingReports, targetLat, targetLng, category),
    [existingReports, targetLat, targetLng, category]
  );

  // Server duplicate check when online
  useEffect(() => {
    if (!isOpen || isOfflineActive) {
      setServerDuplicates([]);
      return;
    }
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/reports/duplicates?lat=${encodeURIComponent(targetLat)}&lng=${encodeURIComponent(
            targetLng
          )}&category=${encodeURIComponent(category)}`
        );
        if (res.ok && active) {
          const json = (await res.json()) as { duplicates?: DuplicateCandidate[] };
          setServerDuplicates(Array.isArray(json.duplicates) ? json.duplicates : []);
        }
      } catch {
        // Fallback cleanly to localDuplicates
      }
    }, 220);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [isOpen, isOfflineActive, targetLat, targetLng, category]);

  const duplicateCandidates = useMemo(() => {
    const map = new Map<string, DuplicateCandidate>();
    for (const d of localDuplicates) map.set(d.report.id, d);
    for (const d of serverDuplicates) map.set(d.report.id, d);
    return Array.from(map.values()).sort((a, b) => a.distanceMeters - b.distanceMeters);
  }, [localDuplicates, serverDuplicates]);

  useEffect(() => {
    setAllowDuplicate(false);
  }, [targetLat, targetLng, category]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!isOfflineActive && !firebaseUser) {
      setFormError('Please sign in with Google above to publish reports to Cloud Firestore.');
      return;
    }
    if (targetLat < -90 || targetLat > 90 || targetLng < -180 || targetLng > 180) {
      setFormError('Coordinates must be valid latitude (-90..90) and longitude (-180..180).');
      return;
    }
    if (description.trim().length < 6) {
      setFormError('Please provide a clear description (at least 6 characters).');
      return;
    }
    if (duplicateCandidates.length > 0 && !allowDuplicate) {
      setFormError(
        'A similar active report already exists nearby. Confirm the existing report below or check "Submit as separate report".'
      );
      return;
    }

    const parsedDate = Date.parse(observedAtLocal);
    const createdAtIso = Number.isFinite(parsedDate)
      ? new Date(parsedDate).toISOString()
      : new Date().toISOString();

    const cleanTitle =
      title.trim() || `${catMeta.label} near ${targetStreet}`.slice(0, 120);

    setSubmitting(true);
    try {
      const result = await onSubmitReport({
        category,
        subtype: chosenOption.label,
        severity: chosenOption.severity,
        title: cleanTitle,
        description: description.trim(),
        lat: Number(targetLat.toFixed(6)),
        lng: Number(targetLng.toFixed(6)),
        streetName: targetStreet,
        reportedBy: reporterName || 'Community Contributor',
        createdAt: createdAtIso,
        allowDuplicate,
      });

      if (!result.ok) {
        if (result.duplicateCandidates && result.duplicateCandidates.length > 0) {
          setServerDuplicates(result.duplicateCandidates);
        }
        setFormError(result.error || 'Could not submit report.');
        return;
      }

      setTitle('');
      setDescription('');
      setManualLat('');
      setManualLng('');
      setAllowDuplicate(false);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-4">
      <div className="w-full max-w-xl max-h-[92vh] overflow-y-auto thin-scroll rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800 sticky top-0 bg-white dark:bg-slate-900 z-10">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
              Report Road Hazard or Lighting Issue
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {isOfflineActive
                ? 'Offline queue active — saved locally and synced automatically when online.'
                : 'Persisted to database with automatic verification & category-based expiry.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {!isOfflineActive && !firebaseUser && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-orange-500/40 bg-orange-500/10 px-3.5 py-2.5 text-xs">
              <div className="text-slate-700 dark:text-slate-200">
                <span className="font-semibold">Google Sign-In required to publish:</span>{' '}
                Your email stays private; only an anonymous alias is shown publicly.
              </div>
              <button
                type="button"
                onClick={onSignInGoogle}
                className="inline-flex items-center gap-1.5 rounded-lg bg-orange-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-orange-400 shrink-0"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Sign In</span>
              </button>
            </div>
          )}

          {/* 7 Report Categories */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                Report Category
              </label>
              <span className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400 font-medium">
                <Clock className="w-3 h-3" />
                Auto-expires in {catMeta.ttlLabel}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              {REPORT_CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setCategory(c.id);
                    setSubtypeIdx(0);
                  }}
                  className={`py-2 px-2.5 rounded-lg border text-xs font-semibold text-left transition-colors ${
                    category === c.id
                      ? 'border-orange-500 bg-orange-500/15 text-orange-700 dark:text-orange-300'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          {/* Condition Severity / Subtype & Date/Time */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                Condition Severity
              </label>
              <select
                value={subtypeIdx}
                onChange={(e) => setSubtypeIdx(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
              >
                {catMeta.subtypes.map((opt, idx) => (
                  <option key={opt.label} value={idx}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                Observed Date &amp; Time
              </label>
              <input
                type="datetime-local"
                value={observedAtLocal}
                onChange={(e) => setObservedAtLocal(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 font-mono-tabular"
              />
            </div>
          </div>

          {/* Location Selection & Geographic Coordinates */}
          <div className="space-y-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Location &amp; Geographic Coordinates
              </label>
              <button
                type="button"
                onClick={onStartMapPick}
                className="inline-flex items-center gap-1.5 rounded-lg bg-orange-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-orange-400 transition-colors"
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span>Select on Map</span>
              </button>
            </div>

            <div className="text-xs text-slate-600 dark:text-slate-300">
              Location: <span className="font-semibold text-slate-900 dark:text-white">{targetStreet}</span>
            </div>

            {!pickedCoords && !isWorldwide && region.nodes.length > 0 && (
              <select
                value={selectedNodeId}
                onChange={(e) => {
                  setSelectedNodeId(e.target.value);
                  setManualLat('');
                  setManualLng('');
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              >
                {region.nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    Near {n.name}
                  </option>
                ))}
              </select>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] font-medium text-slate-500 dark:text-slate-400 mb-0.5">
                  Latitude
                </label>
                <input
                  type="number"
                  step="0.00001"
                  value={manualLat !== '' ? manualLat : targetLat.toFixed(5)}
                  onChange={(e) => setManualLat(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono-tabular text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-slate-500 dark:text-slate-400 mb-0.5">
                  Longitude
                </label>
                <input
                  type="number"
                  step="0.00001"
                  value={manualLng !== '' ? manualLng : targetLng.toFixed(5)}
                  onChange={(e) => setManualLng(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono-tabular text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>
          </div>

          {/* Potential Duplicate Detection Alert */}
          {duplicateCandidates.length > 0 && (
            <div className="rounded-xl border border-amber-400/60 bg-amber-50 dark:bg-amber-950/35 p-3 space-y-2">
              <div className="flex items-start gap-2 text-xs text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <span className="font-bold">Potential Duplicate Report Detected:</span>{' '}
                  {duplicateCandidates.length} active report
                  {duplicateCandidates.length > 1 ? 's' : ''} found nearby. Confirming an existing report increases its verification score faster.
                </div>
              </div>

              <div className="space-y-1.5">
                {duplicateCandidates.slice(0, 2).map((dup) => (
                  <div
                    key={dup.report.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-amber-300/60 dark:border-amber-800/70 bg-white/80 dark:bg-slate-900/90 px-2.5 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-white truncate">
                        {dup.report.title}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {dup.reason} · {dup.report.confirmations} confirmations ·{' '}
                        {dup.report.verificationStatus}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onVerifyExisting(dup.report.id);
                        onClose();
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-orange-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-orange-400 shrink-0"
                    >
                      <ThumbsUp className="w-3 h-3" />
                      <span>Confirm Existing</span>
                    </button>
                  </div>
                ))}
              </div>

              <label className="flex items-center gap-2 text-xs text-amber-900 dark:text-amber-200 cursor-pointer pt-0.5">
                <input
                  type="checkbox"
                  checked={allowDuplicate}
                  onChange={(e) => setAllowDuplicate(e.target.checked)}
                  className="rounded border-amber-400 text-orange-500 focus:ring-orange-500"
                />
                <span>This is a distinct issue — submit as a separate new report anyway</span>
              </label>
            </div>
          )}

          {/* Headline (Optional) & Description (Required) */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-600 dark:text-slate-400">
              Summary Headline (Optional)
            </label>
            <input
              type="text"
              maxLength={120}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={`${catMeta.label} near ${targetStreet}`}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-600 dark:text-slate-400">
              Hazard Description <span className="text-rose-500">*</span>
            </label>
            <textarea
              rows={3}
              required
              minLength={6}
              maxLength={400}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe exact lane position, visibility impact, water depth, or detour details..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>

          {/* Privacy Guarantee Banner */}
          <div className="flex items-start gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-[11px] text-slate-600 dark:text-slate-400">
            <Shield className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
            <span>
              Privacy protected: Never include emails, phone numbers, or personal contact info. Any contact details are redacted and reports display only an anonymous contributor alias.
            </span>
          </div>

          {formError && (
            <div className="rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {formError}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-orange-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-orange-400 disabled:opacity-50"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                {submitting
                  ? 'Saving...'
                  : isOfflineActive
                    ? 'Save to Offline Queue'
                    : 'Submit Report'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
