import React from 'react';
import {
  AlertTriangle,
  Calendar,
  CarFront,
  CheckCircle2,
  Clock,
  Construction,
  Database,
  Droplets,
  Hammer,
  Lightbulb,
  LightbulbOff,
  LogIn,
  LogOut,
  MapPin,
  OctagonAlert,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ThumbsUp,
} from 'lucide-react';
import {
  formatRemainingTtl,
  getCategoryMeta,
  isReportExpired,
  REPORT_CATEGORIES,
  sanitizeContributorAlias,
} from '../lib/reportsMeta';
import type { PublicReport, ReportCategory } from '../types/navigation';

export type DateFilterValue = 'all' | '24h' | '7d' | '30d';

interface ReportsPanelProps {
  regionName: string;
  reports: PublicReport[];
  totalCount: number;
  categoryFilter: 'all' | ReportCategory;
  onCategoryFilterChange: (cat: 'all' | ReportCategory) => void;
  dateFilter: DateFilterValue;
  onDateFilterChange: (val: DateFilterValue) => void;
  showResolved: boolean;
  onShowResolvedChange: (val: boolean) => void;
  showExpired: boolean;
  onShowExpiredChange: (val: boolean) => void;
  storageBackend: 'firebase' | 'supabase' | 'server_file';
  firebaseUser: { uid: string; displayName: string | null } | null;
  authLoading?: boolean;
  onSignInGoogle: () => void;
  onSignOutGoogle: () => void;
  pendingQueueCount: number;
  confirmedIds: Record<string, boolean>;
  isOfflineActive: boolean;
  onOpenReportModal: () => void;
  onVerifyReport: (id: string) => void;
  onResolveReport: (id: string) => void;
  onSelectReportOnMap: (rep: PublicReport) => void;
  onSyncPending: () => void;
}

function CategoryIcon({ report }: { report: PublicReport }) {
  const statusColor = report.resolved
    ? 'text-slate-400'
    : report.verificationStatus === 'expired'
      ? 'text-slate-500'
      : report.severity === 'positive'
        ? 'text-emerald-600 dark:text-emerald-400'
        : report.severity === 'hazard'
          ? 'text-rose-600 dark:text-rose-400'
          : 'text-amber-600 dark:text-amber-400';

  if (report.category === 'broken_streetlights') {
    return report.severity === 'positive' ? (
      <Lightbulb className={`w-4 h-4 mt-0.5 shrink-0 ${statusColor}`} />
    ) : (
      <LightbulbOff className={`w-4 h-4 mt-0.5 shrink-0 ${statusColor}`} />
    );
  }
  if (report.category === 'flooding') {
    return <Droplets className={`w-4 h-4 mt-0.5 shrink-0 ${statusColor}`} />;
  }
  if (report.category === 'accidents') {
    return <CarFront className={`w-4 h-4 mt-0.5 shrink-0 ${statusColor}`} />;
  }
  if (report.category === 'roadblocks') {
    return <OctagonAlert className={`w-4 h-4 mt-0.5 shrink-0 ${statusColor}`} />;
  }
  if (report.category === 'construction') {
    return <Construction className={`w-4 h-4 mt-0.5 shrink-0 ${statusColor}`} />;
  }
  if (report.category === 'potholes') {
    return <Hammer className={`w-4 h-4 mt-0.5 shrink-0 ${statusColor}`} />;
  }
  return report.severity === 'hazard' ? (
    <ShieldAlert className={`w-4 h-4 mt-0.5 shrink-0 ${statusColor}`} />
  ) : (
    <AlertTriangle className={`w-4 h-4 mt-0.5 shrink-0 ${statusColor}`} />
  );
}

function VerificationBadge({ report }: { report: PublicReport }) {
  const expired = isReportExpired(report) || report.verificationStatus === 'expired';
  const isStreetlight = report.category === 'broken_streetlights';
  if (report.resolved) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 className="w-2.5 h-2.5" />
        {isStreetlight ? 'Repaired' : 'Resolved'}
      </span>
    );
  }
  if (expired) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-slate-200 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
        <Clock className="w-2.5 h-2.5" />
        Expired
      </span>
    );
  }
  if (report.verificationStatus === 'verified' || report.confirmations >= 2) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
        <ShieldCheck className="w-2.5 h-2.5" />
        Community confirmed
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-400">
      <Clock className="w-2.5 h-2.5" />
      Unverified
    </span>
  );
}

export const ReportsPanel: React.FC<ReportsPanelProps> = ({
  regionName,
  reports,
  totalCount,
  categoryFilter,
  onCategoryFilterChange,
  dateFilter,
  onDateFilterChange,
  showResolved,
  onShowResolvedChange,
  showExpired,
  onShowExpiredChange,
  storageBackend,
  firebaseUser,
  authLoading,
  onSignInGoogle,
  onSignOutGoogle,
  pendingQueueCount,
  confirmedIds,
  isOfflineActive,
  onOpenReportModal,
  onVerifyReport,
  onResolveReport,
  onSelectReportOnMap,
  onSyncPending,
}) => {
  return (
    <div className="flex flex-col h-full overflow-y-auto thin-scroll">
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">
              Community Street Reports
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {regionName} · {reports.length} shown ({totalCount} active in area)
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenReportModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-orange-500 px-3 py-1.5 text-xs font-semibold text-white dark:text-slate-950 hover:opacity-90 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Report</span>
          </button>
        </div>

        {/* Persistence & Privacy Status */}
        <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-2.5 py-1.5 text-[11px] text-slate-600 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Database className="w-3 h-3 text-orange-500" />
            <span>
              DB:{' '}
              {storageBackend === 'firebase'
                ? 'Cloud Firestore'
                : storageBackend === 'supabase'
                  ? 'Supabase Postgres'
                  : 'Persistent Server Store'}
            </span>
          </span>
          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
            <Shield className="w-3 h-3" />
            <span>No PII exposed</span>
          </span>
        </div>

        {/* Google Auth for Verified Community Actions */}
        {!isOfflineActive && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 px-2.5 py-2 text-xs">
            {firebaseUser ? (
              <>
                <div className="min-w-0">
                  <div className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                    Signed in as {sanitizeContributorAlias(firebaseUser.displayName)}
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">
                    Public alias only — email stays private
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onSignOutGoogle}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                >
                  <LogOut className="w-3 h-3" />
                  <span>Sign Out</span>
                </button>
              </>
            ) : (
              <>
                <span className="text-[11px] text-slate-600 dark:text-slate-300">
                  Sign in with Google to publish, confirm, or resolve reports.
                </span>
                <button
                  type="button"
                  disabled={authLoading}
                  onClick={onSignInGoogle}
                  className="inline-flex items-center gap-1 rounded-md bg-orange-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-orange-400 disabled:opacity-60 shrink-0"
                >
                  <LogIn className="w-3 h-3" />
                  <span>Sign In</span>
                </button>
              </>
            )}
          </div>
        )}

        {/* Pending Offline Outbox Banner */}
        {pendingQueueCount > 0 && (
          <div className="rounded-lg border border-amber-300 dark:border-amber-700/70 bg-amber-50 dark:bg-amber-950/40 p-2.5 flex items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
            <span>
              {pendingQueueCount} report{pendingQueueCount > 1 ? 's' : ''} saved offline &amp; queued
            </span>
            {!isOfflineActive && (
              <button
                type="button"
                onClick={onSyncPending}
                className="inline-flex items-center gap-1 font-semibold underline hover:no-underline whitespace-nowrap"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Sync Now</span>
              </button>
            )}
          </div>
        )}

        {/* Category & Date Filters */}
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
              Filter by Category
            </label>
            <select
              aria-label="Filter reports by category"
              value={categoryFilter}
              onChange={(e) => onCategoryFilterChange(e.target.value as 'all' | ReportCategory)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="all">All 7 Categories</option>
              {REPORT_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1">
              <Calendar className="w-3 h-3" />
              <span>Filter by Date</span>
            </label>
            <select
              aria-label="Filter reports by date"
              value={dateFilter}
              onChange={(e) => onDateFilterChange(e.target.value as DateFilterValue)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="all">All Dates</option>
              <option value="24h">Last 24 Hours</option>
              <option value="7d">Last 7 Days</option>
              <option value="30d">Last 30 Days</option>
            </select>
          </div>
        </div>

        <div className="flex items-center gap-4 text-[11px] text-slate-600 dark:text-slate-400">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={showResolved}
              onChange={(e) => onShowResolvedChange(e.target.checked)}
              className="rounded border-slate-400 text-orange-500 focus:ring-orange-500"
            />
            <span>Show resolved</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={showExpired}
              onChange={(e) => onShowExpiredChange(e.target.checked)}
              className="rounded border-slate-400 text-orange-500 focus:ring-orange-500"
            />
            <span>Show expired</span>
          </label>
        </div>
      </div>

      {/* Report List */}
      <div className="p-4">
        {reports.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-6 text-center space-y-2">
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
              No reports match the current filters in {regionName}.
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Report potholes, broken streetlights, flooding, accidents, roadblocks, or construction directly from the map.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 overflow-hidden">
            {reports.map((rep) => {
              const catMeta = getCategoryMeta(rep.category);
              const alreadyConfirmed = Boolean(confirmedIds[rep.id]);
              const expired = isReportExpired(rep) || rep.verificationStatus === 'expired';
              const createdFormatted = new Date(rep.createdAt).toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              });

              return (
                <div
                  key={rep.id}
                  className={`p-3.5 space-y-2 ${rep.resolved || expired ? 'opacity-65' : ''}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <CategoryIcon report={rep} />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                            {catMeta.label}
                          </span>
                          <VerificationBadge report={rep} />
                          {rep.pendingSync && (
                            <span className="text-[10px] text-amber-500 font-medium">
                              Queued offline
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => onSelectReportOnMap(rep)}
                          className="text-left font-display text-sm font-semibold text-slate-900 dark:text-white hover:text-orange-500 dark:hover:text-orange-400 mt-0.5"
                        >
                          {rep.title}
                        </button>
                      </div>
                    </div>
                  </div>

                  {rep.description && (
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed pl-6">
                      {rep.description}
                    </p>
                  )}

                  <div className="pl-6 space-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3 h-3" />
                        {rep.streetName}
                      </span>
                      <span className="font-mono-tabular">
                        ({rep.lat.toFixed(4)}, {rep.lng.toFixed(4)})
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>{createdFormatted}</span>
                      <span>·</span>
                      <span>
                        {rep.resolved
                          ? rep.category === 'broken_streetlights'
                            ? 'Repaired'
                            : 'Resolved'
                          : formatRemainingTtl(rep.expiresAt)}
                      </span>
                      <span>·</span>
                      <span>By {rep.reportedBy}</span>
                    </div>
                  </div>

                  <div className="pl-6 flex items-center justify-end gap-2 pt-1 text-xs">
                    <button
                      type="button"
                      disabled={alreadyConfirmed || expired}
                      onClick={() => onVerifyReport(rep.id)}
                      title={
                        alreadyConfirmed
                          ? 'You already confirmed this report'
                          : 'Confirm this hazard is still active'
                      }
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono-tabular transition-colors ${
                        alreadyConfirmed
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 cursor-default'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
                      } disabled:opacity-70`}
                    >
                      <ThumbsUp className="w-3 h-3" />
                      <span>
                        {alreadyConfirmed ? `Confirmed (${rep.confirmations})` : `Confirm (${rep.confirmations})`}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={rep.resolved && Boolean(rep.authorUid) && firebaseUser?.uid !== rep.authorUid}
                      onClick={() => onResolveReport(rep.id)}
                      title={
                        rep.resolved && rep.authorUid && firebaseUser?.uid !== rep.authorUid
                          ? 'Only the original author can reopen a resolved report'
                          : undefined
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      <span>
                        {rep.category === 'broken_streetlights'
                          ? rep.resolved
                            ? 'Reopen Outage'
                            : 'Mark as Repaired'
                          : rep.resolved
                            ? 'Reopen'
                            : 'Mark Resolved'}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
