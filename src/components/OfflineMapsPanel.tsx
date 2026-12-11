import React from 'react';
import { Check, Download, HardDrive, RefreshCw, Trash2, Wifi, WifiOff } from 'lucide-react';
import type { CityRegion, OfflineRegionPack, WorldwidePlace } from '../types/navigation';

interface OfflineMapsPanelProps {
  regions: CityRegion[];
  downloadedPacks: Record<string, OfflineRegionPack>;
  downloadingId: string | null;
  activeRegionId: string;
  browserOnline: boolean;
  simulateOffline: boolean;
  onToggleSimulateOffline: () => void;
  onDownloadRegion: (regionId: string) => void;
  onDownloadWorldwideArea: (place: WorldwidePlace) => void;
  worldwideOrigin: WorldwidePlace | null;
  onRemoveRegion: (regionId: string) => void;
  onSelectRegion: (regionId: string) => void;
  pendingReportCount: number;
  onSyncPending: () => void;
}

export const OfflineMapsPanel: React.FC<OfflineMapsPanelProps> = ({
  regions,
  downloadedPacks,
  downloadingId,
  activeRegionId,
  browserOnline,
  simulateOffline,
  onToggleSimulateOffline,
  onDownloadRegion,
  onDownloadWorldwideArea,
  worldwideOrigin,
  onRemoveRegion,
  onSelectRegion,
  pendingReportCount,
  onSyncPending,
}) => {
  const downloadedList = Object.values(downloadedPacks);
  const dynamicPacks = downloadedList.filter((p) => p.region.isDynamicWorldwide);
  const totalMb = downloadedList.reduce((sum, p) => sum + p.region.packageSizeMb, 0);
  const effectiveOffline = !browserOnline || simulateOffline;

  return (
    <div className="flex flex-col h-full overflow-y-auto thin-scroll">
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
        <div>
          <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">
            Offline Regional Maps
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Download vector street networks, lighting grids, parks &amp; transit stops for zero-signal navigation anywhere.
          </p>
        </div>

        {/* Connectivity & Offline Simulator Card */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
              {effectiveOffline ? (
                <WifiOff className="w-4 h-4 text-amber-500" />
              ) : (
                <Wifi className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              )}
              <span>
                {!browserOnline
                  ? 'Device Offline (Automatic)'
                  : simulateOffline
                    ? 'Offline Mode Enabled'
                    : 'Online Connected'}
              </span>
            </div>

            <button
              type="button"
              onClick={onToggleSimulateOffline}
              disabled={!browserOnline}
              className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap ${
                simulateOffline
                  ? 'border-amber-400 bg-amber-500 text-slate-950'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700'
              } disabled:opacity-50`}
            >
              {simulateOffline ? 'Go Online' : 'Test Offline'}
            </button>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
            <span className="inline-flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5" />
              <span>
                {downloadedList.length} region{downloadedList.length === 1 ? '' : 's'} cached ({totalMb.toFixed(1)} MB)
              </span>
            </span>
            {pendingReportCount > 0 && !effectiveOffline && (
              <button
                type="button"
                onClick={onSyncPending}
                className="inline-flex items-center gap-1 font-sans font-semibold text-blue-600 dark:text-blue-400 hover:underline"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Sync {pendingReportCount}</span>
              </button>
            )}
          </div>
        </div>

        {worldwideOrigin && !effectiveOffline && (
          <div className="rounded-xl border border-blue-200 dark:border-blue-800/60 bg-blue-50/70 dark:bg-blue-950/30 p-3 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                Current Worldwide Area: {worldwideOrigin.name}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Download OpenStreetMap street sector around {worldwideOrigin.lat.toFixed(3)}, {worldwideOrigin.lng.toFixed(3)}
              </div>
            </div>
            <button
              type="button"
              disabled={downloadingId === 'worldwide-custom'}
              onClick={() => onDownloadWorldwideArea(worldwideOrigin)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{downloadingId === 'worldwide-custom' ? 'Caching...' : 'Download Area'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Dynamic Downloaded Worldwide Areas */}
      {dynamicPacks.length > 0 && (
        <div className="px-4 pt-4 space-y-2">
          <h3 className="text-xs font-semibold text-slate-600 dark:text-slate-400">
            Saved Worldwide Offline Sectors ({dynamicPacks.length})
          </h3>
          <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 overflow-hidden">
            {dynamicPacks.map((pack) => {
              const r = pack.region;
              const isActive = activeRegionId === r.id;
              return (
                <div key={r.id} className="p-3.5 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {r.version} {isActive ? '· Active map' : ''}
                      </div>
                      <h4 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                        {r.name}
                      </h4>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{r.subtitle}</div>
                    </div>
                    <span className="font-mono-tabular text-xs font-semibold text-slate-600 dark:text-slate-300">
                      {r.packageSizeMb.toFixed(1)} MB
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                      <Check className="w-3.5 h-3.5" />
                      <span>{r.segments.length} OSM streets cached</span>
                    </span>
                    <div className="flex items-center gap-1.5">
                      {!isActive && (
                        <button
                          type="button"
                          onClick={() => onSelectRegion(r.id)}
                          className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          Open
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onRemoveRegion(r.id)}
                        aria-label="Remove offline sector"
                        className="rounded-lg border border-slate-200 dark:border-slate-700 p-1.5 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Preset Regional Packs */}
      <div className="p-4 space-y-3">
        <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 overflow-hidden">
          {regions.map((region) => {
            const pack = downloadedPacks[region.id];
            const isDownloading = downloadingId === region.id;
            const isActive = activeRegionId === region.id;

            return (
              <div key={region.id} className="p-3.5 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {region.country} · v{region.version}
                      {isActive ? ' · Active map' : ''}
                    </div>
                    <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white mt-0.5">
                      {region.name}
                    </h3>
                    <div className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                      {region.subtitle}
                    </div>
                  </div>
                  <span className="font-mono-tabular text-xs font-semibold text-slate-600 dark:text-slate-300 shrink-0">
                    {region.packageSizeMb.toFixed(1)} MB
                  </span>
                </div>

                <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
                  {region.segments.length} streets · {region.busLines.length} gov bus lines · {region.landmarks.length} landmarks
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  {pack ? (
                    <>
                      <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                        <Check className="w-3.5 h-3.5" />
                        <span>
                          Ready offline ({new Date(pack.downloadedAt).toLocaleDateString()})
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {!isActive && (
                          <button
                            type="button"
                            onClick={() => onSelectRegion(region.id)}
                            className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            Open
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onDownloadRegion(region.id)}
                          disabled={isDownloading || effectiveOffline}
                          title="Refresh offline map & reports"
                          className="rounded-lg border border-slate-200 dark:border-slate-700 p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${isDownloading ? 'animate-spin' : ''}`} />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveRegion(region.id)}
                          title="Remove offline map data"
                          className="rounded-lg border border-slate-200 dark:border-slate-700 p-1.5 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <span className="text-xs text-slate-400">Not downloaded</span>
                      <button
                        type="button"
                        onClick={() => onDownloadRegion(region.id)}
                        disabled={isDownloading || effectiveOffline}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{isDownloading ? 'Downloading...' : 'Download Region'}</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
