import React, { useState } from 'react';
import {
  Bike,
  Bus,
  Car,
  Check,
  Footprints,
  Navigation,
  Plus,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type {
  RouteCriteria,
  SavedCustomRoute,
  TransportMode,
  UserProfile,
} from '../types/navigation';

interface ProfilePanelProps {
  profiles: UserProfile[];
  activeProfile: UserProfile;
  onSelectProfile: (profileId: string) => void;
  onUpdateProfile: (profile: UserProfile) => void;
  onCreateProfile: (payload: {
    name: string;
    bio: string;
    defaultMode: TransportMode;
    preferredCriteria: RouteCriteria;
    nightSafetyAuto: boolean;
  }) => void;
  onLoadSavedRoute: (route: SavedCustomRoute) => void;
  onDeleteSavedRoute: (routeId: string) => void;
}

const CRITERIA_LABELS: Array<{ id: RouteCriteria; label: string; desc: string }> = [
  { id: 'night_safety', label: 'Most Lighting & Safety', desc: 'Bright streets & active crowds' },
  { id: 'fastest', label: 'Shortest Time', desc: 'Fastest arrival with traffic awareness' },
  { id: 'least_crowded', label: 'Least Crowded', desc: 'Quiet sidewalks & lower density' },
  { id: 'scenic', label: 'Scenic & Parks', desc: 'Greenery, landmarks & waterfronts' },
  { id: 'balanced', label: 'Balanced Urban', desc: 'Even blend across all metrics' },
];

export const ProfilePanel: React.FC<ProfilePanelProps> = ({
  profiles,
  activeProfile,
  onSelectProfile,
  onUpdateProfile,
  onCreateProfile,
  onLoadSavedRoute,
  onDeleteSavedRoute,
}) => {
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newBio, setNewBio] = useState('');
  const [newMode, setNewMode] = useState<TransportMode>('walk');
  const [newCriteria, setNewCriteria] = useState<RouteCriteria>('night_safety');
  const [newNightAuto, setNewNightAuto] = useState(true);
  const [savedNotice, setSavedNotice] = useState(false);

  const handleSavePrefs = (
    patch: Partial<Pick<UserProfile, 'defaultMode' | 'preferredCriteria' | 'nightSafetyAuto'>>
  ) => {
    onUpdateProfile({
      ...activeProfile,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    onCreateProfile({
      name: newName.trim(),
      bio: newBio.trim() || 'Personalized navigation profile',
      defaultMode: newMode,
      preferredCriteria: newCriteria,
      nightSafetyAuto: newNightAuto,
    });
    setNewName('');
    setNewBio('');
    setCreating(false);
  };

  const initials = activeProfile.name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="flex flex-col h-full overflow-y-auto thin-scroll">
      {/* Profile Switcher */}
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">
            Traveler Profiles
          </h2>
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>{creating ? 'Cancel' : 'New Profile'}</span>
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {profiles.map((p) => {
            const active = p.id === activeProfile.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => onSelectProfile(p.id)}
                className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <span>{p.name}</span>
              </button>
            );
          })}
        </div>

        {creating && (
          <form
            onSubmit={handleCreateSubmit}
            className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/70 p-3 space-y-2.5"
          >
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Profile name (e.g., Jordan Chen)"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
            <input
              type="text"
              value={newBio}
              onChange={(e) => setNewBio(e.target.value)}
              placeholder="Commute focus (optional)"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={newMode}
                onChange={(e) => setNewMode(e.target.value as TransportMode)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="walk">Default: Walk</option>
                <option value="bike">Default: Bike</option>
                <option value="bus">Default: Bus (Gov)</option>
                <option value="car">Default: Car</option>
              </select>
              <select
                value={newCriteria}
                onChange={(e) => setNewCriteria(e.target.value as RouteCriteria)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              >
                {CRITERIA_LABELS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={newNightAuto}
                onChange={(e) => setNewNightAuto(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>Enable Night Safety Mode by default</span>
            </label>
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create Profile</span>
            </button>
          </form>
        )}

        {/* Active Profile Card */}
        <div className="flex items-center gap-3 pt-1">
          {activeProfile.avatarUrl ? (
            <img
              src={activeProfile.avatarUrl}
              alt={activeProfile.name}
              referrerPolicy="no-referrer"
              className="w-12 h-12 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
            />
          ) : (
            <div className="w-12 h-12 rounded-full bg-slate-800 text-white flex items-center justify-center font-display text-sm font-bold shrink-0">
              {initials}
            </div>
          )}
          <div className="min-w-0">
            <div className="font-display text-sm font-bold text-slate-900 dark:text-white truncate">
              {activeProfile.name}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {activeProfile.handle}
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 line-clamp-2">
              {activeProfile.bio}
            </p>
          </div>
        </div>
      </div>

      {/* Default Preferences */}
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-600 dark:text-slate-400">
            Default Transport &amp; Criteria
          </h3>
          {savedNotice && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
              <Check className="w-3.5 h-3.5" />
              <span>Saved</span>
            </span>
          )}
        </div>

        <div className="grid grid-cols-4 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
          {(
            [
              { id: 'walk', label: 'Walk', icon: Footprints },
              { id: 'bike', label: 'Bike', icon: Bike },
              { id: 'bus', label: 'Bus', icon: Bus },
              { id: 'car', label: 'Car', icon: Car },
            ] as const
          ).map((m) => {
            const Icon = m.icon;
            const active = activeProfile.defaultMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => handleSavePrefs({ defaultMode: m.id })}
                className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-md text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{m.label}</span>
              </button>
            );
          })}
        </div>

        <div className="space-y-1.5">
          {CRITERIA_LABELS.map((crit) => {
            const active = activeProfile.preferredCriteria === crit.id;
            return (
              <button
                key={crit.id}
                type="button"
                onClick={() => handleSavePrefs({ preferredCriteria: crit.id })}
                className={`w-full text-left rounded-lg border px-3 py-2 transition-colors flex items-center justify-between gap-2 ${
                  active
                    ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 text-slate-900 dark:text-white'
                    : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                }`}
              >
                <div>
                  <div className="text-xs font-semibold">{crit.label}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{crit.desc}</div>
                </div>
                {active && <Check className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />}
              </button>
            );
          })}
        </div>

        <label className="flex items-center justify-between gap-2 pt-1 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
          <span>Auto-activate Night Safety Mode for this profile</span>
          <input
            type="checkbox"
            checked={activeProfile.nightSafetyAuto}
            onChange={(e) => handleSavePrefs({ nightSafetyAuto: e.target.checked })}
            className="rounded border-slate-300 h-4 w-4 text-amber-500"
          />
        </label>
      </div>

      {/* Saved Custom Frequent Routes */}
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
            Saved Frequent Routes ({activeProfile.savedRoutes.length})
          </h3>
        </div>

        {activeProfile.savedRoutes.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 text-xs text-slate-500 dark:text-slate-400">
            No custom routes saved yet. Plan a route and click &ldquo;Save to Profile&rdquo; to bookmark your regular commute.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 overflow-hidden">
            {activeProfile.savedRoutes.map((sr) => (
              <div key={sr.id} className="p-3 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white">{sr.name}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {sr.originLabel} → {sr.destinationLabel}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 font-mono-tabular">
                      {sr.transportMode} · {sr.criteria.replace('_', ' ')}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onLoadSavedRoute(sr)}
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700"
                    >
                      <Navigation className="w-3 h-3" />
                      <span>Load</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteSavedRoute(sr.id)}
                      aria-label="Delete saved route"
                      className="rounded-lg border border-slate-200 dark:border-slate-700 p-1 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
