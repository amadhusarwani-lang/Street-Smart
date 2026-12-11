import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  checkDuplicateReports,
  createReport,
  getActiveReportsForRouting,
  getReportsStorageBackend,
  listReports,
  resolveReport,
  syncOfflineReports,
  verifyReport,
  type DateFilterRange,
} from './serverReportsStore.ts';
import { fetchRouteLightingFromOverpass } from './serverLighting.ts';
import {
  activeGeocodingProvider,
  buildWorldwideOfflinePack,
  computeWorldwideRoutes,
  reverseGeocodeWorldwide,
  searchWorldwidePlaces,
} from './serverWorldwide.ts';
import { CITY_REGIONS, INITIAL_PROFILES, INITIAL_REPORTS } from './src/data/regions.ts';
import { normalizeReportCategory } from './src/lib/reportsMeta.ts';
import type {
  PublicReport,
  RouteCriteria,
  TransportMode,
  UserProfile,
  WorldwidePlace,
} from './src/types/navigation.ts';

dotenv.config();

interface DbSchema {
  reports: PublicReport[];
  profiles: UserProfile[];
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const DB_FILE = path.join(DATA_DIR, 'lumina_db.json');

function ensureDb(): DbSchema {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    const seed: DbSchema = {
      reports: INITIAL_REPORTS,
      profiles: INITIAL_PROFILES,
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(seed, null, 2), 'utf8');
    return seed;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<DbSchema>;
    return {
      reports: Array.isArray(parsed.reports) ? parsed.reports : INITIAL_REPORTS,
      profiles: Array.isArray(parsed.profiles) ? parsed.profiles : INITIAL_PROFILES,
    };
  } catch {
    return { reports: INITIAL_REPORTS, profiles: INITIAL_PROFILES };
  }
}

function saveDb(db: DbSchema): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  let latestReports = db.reports;
  if (fs.existsSync(DB_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) as Partial<DbSchema>;
      if (Array.isArray(parsed.reports)) {
        latestReports = parsed.reports;
      }
    } catch {
      // Keep current reports
    }
  }
  fs.writeFileSync(
    DB_FILE,
    JSON.stringify({ reports: latestReports, profiles: db.profiles }, null, 2),
    'utf8'
  );
}

// SSE client registry for real-time public contribution updates
const sseClients = new Set<express.Response>();

function broadcastEvent(event: string, payload: unknown): void {
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(data);
    } catch {
      sseClients.delete(res);
    }
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  let db = ensureDb();

  // Structured server-side request & error logging + no-cache headers for all /api/* routes
  app.use('/api', (req, res, next) => {
    const startMs = Date.now();
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('X-Backend-Server', 'street-smart-express');
    res.on('finish', () => {
      const durationMs = Date.now() - startMs;
      if (res.statusCode >= 500) {
        console.error(`[API ERROR] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${durationMs}ms)`);
      } else if (res.statusCode >= 400) {
        console.warn(`[API WARN] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${durationMs}ms)`);
      } else {
        console.log(`[API] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${durationMs}ms)`);
      }
    });
    next();
  });

  app.get('/api/health', async (_req, res) => {
    const basePayload = {
      status: 'ok' as const,
      service: 'street-smart-express',
      environment: process.env.NODE_ENV || 'development',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      endpoints: ['/api/health', '/api/lighting/corridor'],
      regions: CITY_REGIONS.length,
    };
    try {
      const { reports, storageBackend } = await listReports({ includeExpired: false });
      res.json({
        ...basePayload,
        reports: reports.length,
        reportsStorage: storageBackend,
      });
    } catch (err) {
      console.error('[API /api/health] Failed to query reports store:', err);
      res.json({
        ...basePayload,
        reports: 0,
        reportsStorage: getReportsStorageBackend(),
        warning: err instanceof Error ? err.message : 'Reports store check failed.',
      });
    }
  });

  // Real-time Server-Sent Events stream
  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    sseClients.add(res);

    const heartbeat = setInterval(() => {
      res.write(': ping\n\n');
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });

  // Public Reports API (Persistent Supabase or Server Storage + Privacy + Expiration + Duplicate Check)
  app.get('/api/reports', async (req, res) => {
    try {
      const regionId = typeof req.query.regionId === 'string' ? req.query.regionId : undefined;
      const category = typeof req.query.category === 'string' ? req.query.category : 'all';
      const dateRangeRaw = typeof req.query.dateRange === 'string' ? req.query.dateRange : 'all';
      const dateRange: DateFilterRange =
        dateRangeRaw === '24h' || dateRangeRaw === '7d' || dateRangeRaw === '30d'
          ? dateRangeRaw
          : 'all';
      const includeExpired = req.query.includeExpired === 'true';
      const includeResolved = req.query.includeResolved !== 'false';

      const result = await listReports({
        regionId,
        category,
        dateRange,
        includeExpired,
        includeResolved,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load public reports.',
      });
    }
  });

  app.get('/api/reports/duplicates', async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    const category = normalizeReportCategory(
      typeof req.query.category === 'string' ? req.query.category : undefined
    );
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      res.status(400).json({ error: 'Valid lat and lng are required.', duplicates: [] });
      return;
    }
    try {
      const duplicates = await checkDuplicateReports({ lat, lng, category });
      res.json({ duplicates });
    } catch {
      res.json({ duplicates: [] });
    }
  });

  app.post('/api/reports', async (req, res) => {
    const body = req.body as Partial<PublicReport> & {
      voterToken?: string;
      allowDuplicate?: boolean;
    };
    const voterToken =
      body.voterToken ||
      (typeof req.headers['x-lumina-voter'] === 'string' ? req.headers['x-lumina-voter'] : undefined);

    try {
      const outcome = await createReport({
        id: body.id,
        regionId: body.regionId,
        category: body.category,
        subtype: body.subtype,
        severity: body.severity,
        title: body.title,
        description: body.description,
        lat: body.lat,
        lng: body.lng,
        streetName: body.streetName,
        reportedBy: body.reportedBy,
        createdAt: body.createdAt,
        voterToken,
        allowDuplicate: Boolean(body.allowDuplicate),
      });

      if (!outcome.created) {
        if (outcome.duplicateCandidates && outcome.duplicateCandidates.length > 0) {
          res.status(409).json({
            error: outcome.error,
            duplicateCandidates: outcome.duplicateCandidates,
          });
          return;
        }
        res.status(400).json({ error: outcome.error || 'Invalid report payload.' });
        return;
      }

      if (outcome.report) {
        broadcastEvent('report_created', outcome.report);
        res.status(201).json({
          report: outcome.report,
          storageBackend: getReportsStorageBackend(),
        });
      }
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to save public report.',
      });
    }
  });

  // Batch sync endpoint for reports contributed while offline
  app.post('/api/reports/sync', async (req, res) => {
    const incoming = Array.isArray(req.body?.reports) ? (req.body.reports as Partial<PublicReport>[]) : [];
    try {
      const { syncedIds, createdReports } = await syncOfflineReports(incoming);
      for (const r of createdReports) {
        broadcastEvent('report_created', r);
      }
      res.json({ syncedIds, createdCount: createdReports.length });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to sync offline reports.',
      });
    }
  });

  app.patch('/api/reports/:id/verify', async (req, res) => {
    const { id } = req.params;
    const voterToken =
      (req.body as { voterToken?: string } | undefined)?.voterToken ||
      (typeof req.headers['x-lumina-voter'] === 'string' ? req.headers['x-lumina-voter'] : undefined);

    try {
      const result = await verifyReport(id, voterToken);
      if (result.notFound || !result.report) {
        res.status(404).json({ error: 'Report not found.' });
        return;
      }
      if (!result.alreadyConfirmed) {
        broadcastEvent('report_updated', result.report);
      }
      res.json({
        report: result.report,
        alreadyConfirmed: Boolean(result.alreadyConfirmed),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to verify report.',
      });
    }
  });

  app.patch('/api/reports/:id/resolve', async (req, res) => {
    const { id } = req.params;
    const explicitResolved =
      typeof (req.body as { resolved?: unknown } | undefined)?.resolved === 'boolean'
        ? (req.body as { resolved: boolean }).resolved
        : undefined;
    try {
      const result = await resolveReport(id, explicitResolved);
      if (result.notFound || !result.report) {
        res.status(404).json({ error: 'Report not found.' });
        return;
      }
      broadcastEvent('report_updated', result.report);
      res.json({ report: result.report });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to update report resolution.',
      });
    }
  });

  // User Profiles API
  app.get('/api/profiles', (_req, res) => {
    res.json({ profiles: db.profiles });
  });

  app.post('/api/profiles', (req, res) => {
    const body = req.body as Partial<UserProfile>;
    if (!body.name || !body.name.trim()) {
      res.status(400).json({ error: 'Profile name is required.' });
      return;
    }
    const cleanName = body.name.trim().slice(0, 60);
    const handle =
      body.handle?.trim() ||
      `@${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 18) || 'navigator'}`;
    const newProfile: UserProfile = {
      id: `prof-${Date.now()}`,
      name: cleanName,
      handle,
      avatarUrl: body.avatarUrl || '',
      bio: (body.bio || 'Custom urban mobility profile').slice(0, 180),
      defaultMode: body.defaultMode || 'walk',
      preferredCriteria: body.preferredCriteria || 'night_safety',
      nightSafetyAuto: body.nightSafetyAuto ?? true,
      savedRoutes: Array.isArray(body.savedRoutes) ? body.savedRoutes : [],
      updatedAt: new Date().toISOString(),
    };
    db.profiles = [...db.profiles, newProfile];
    saveDb(db);
    broadcastEvent('profile_updated', newProfile);
    res.status(201).json({ profile: newProfile });
  });

  app.put('/api/profiles/:id', (req, res) => {
    const { id } = req.params;
    const idx = db.profiles.findIndex((p) => p.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Profile not found.' });
      return;
    }
    const incoming = req.body as Partial<UserProfile>;
    const updated: UserProfile = {
      ...db.profiles[idx],
      ...incoming,
      id,
      updatedAt: new Date().toISOString(),
    };
    db.profiles[idx] = updated;
    saveDb(db);
    broadcastEvent('profile_updated', updated);
    res.json({ profile: updated });
  });

  // Offline Map Regions API
  app.get('/api/regions', (_req, res) => {
    const summary = CITY_REGIONS.map((r) => ({
      id: r.id,
      name: r.name,
      country: r.country,
      subtitle: r.subtitle,
      packageSizeMb: r.packageSizeMb,
      version: r.version,
      transitAgency: r.transitAgency,
      nodeCount: r.nodes.length,
      segmentCount: r.segments.length,
      busLineCount: r.busLines.length,
      landmarkCount: r.landmarks.length,
      center: r.center,
    }));
    res.json({ regions: summary });
  });

  app.get('/api/regions/worldwide/pack', async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    const name = typeof req.query.name === 'string' && req.query.name.trim() ? req.query.name.trim() : 'Saved Area';
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      res.status(400).json({ error: 'Valid lat and lng are required.' });
      return;
    }
    const activeReports = await getActiveReportsForRouting();
    const regionalReports = activeReports.filter(
      (r) => Math.abs(r.lat - lat) < 0.025 && Math.abs(r.lng - lng) < 0.025
    );
    const pack = await buildWorldwideOfflinePack(lat, lng, name, regionalReports);
    res.json(pack);
  });

  app.get('/api/regions/:regionId/pack', async (req, res) => {
    const region = CITY_REGIONS.find((r) => r.id === req.params.regionId);
    if (!region) {
      res.status(404).json({ error: 'Region pack not found.' });
      return;
    }
    const activeReports = await getActiveReportsForRouting();
    const regionalReports = activeReports.filter((rep) => rep.regionId === region.id);
    const payload = {
      region,
      reports: regionalReports,
      downloadedAt: new Date().toISOString(),
      sizeBytes: Math.round(region.packageSizeMb * 1024 * 1024),
    };
    res.json(payload);
  });

  // Worldwide Geocoding & Routing
  app.get('/api/geocode/search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 2) {
      res.status(400).json({
        error: 'Please enter at least 2 characters to search.',
        results: [],
        provider: activeGeocodingProvider.name,
        attribution: activeGeocodingProvider.attribution,
      });
      return;
    }
    try {
      const results = await searchWorldwidePlaces(q);
      res.json({
        results,
        provider: activeGeocodingProvider.name,
        attribution: activeGeocodingProvider.attribution,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Worldwide geocoding unavailable.',
        results: [],
        provider: activeGeocodingProvider.name,
        attribution: activeGeocodingProvider.attribution,
      });
    }
  });

  app.get('/api/geocode/reverse', async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      res.status(400).json({ error: 'Invalid lat/lng coordinates.' });
      return;
    }
    const info = await reverseGeocodeWorldwide(lat, lng);
    res.json(info);
  });

  app.post('/api/routes/worldwide', async (req, res) => {
    const body = req.body as {
      origin?: WorldwidePlace;
      destination?: WorldwidePlace;
      mode?: TransportMode;
      nightSafetyMode?: boolean;
      preferredCriteria?: RouteCriteria;
      reports?: PublicReport[];
    };
    if (
      !body.origin ||
      !body.destination ||
      !Number.isFinite(body.origin.lat) ||
      !Number.isFinite(body.origin.lng) ||
      !Number.isFinite(body.destination.lat) ||
      !Number.isFinite(body.destination.lng)
    ) {
      res.status(400).json({ error: 'Valid worldwide origin and destination coordinates required.' });
      return;
    }
    try {
      const serverReports = await getActiveReportsForRouting();
      const mergedMap = new Map<string, PublicReport>();
      for (const r of serverReports) {
        mergedMap.set(r.id, r);
      }
      if (Array.isArray(body.reports)) {
        const nowMs = Date.now();
        for (const r of body.reports) {
          if (
            r &&
            typeof r.id === 'string' &&
            typeof r.lat === 'number' &&
            typeof r.lng === 'number'
          ) {
            const expMs = r.expiresAt ? Date.parse(r.expiresAt) : NaN;
            const expired = !r.resolved && Number.isFinite(expMs) && expMs <= nowMs;
            if (r.resolved || expired) {
              mergedMap.delete(r.id);
            } else {
              mergedMap.set(r.id, r);
            }
          }
        }
      }
      const data = await computeWorldwideRoutes({
        origin: body.origin,
        destination: body.destination,
        mode: body.mode || 'walk',
        nightSafetyMode: Boolean(body.nightSafetyMode),
        preferredCriteria: body.preferredCriteria || 'night_safety',
        reports: Array.from(mergedMap.values()),
      });
      res.json(data);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to compute worldwide routes.',
      });
    }
  });

  // Traceable OpenStreetMap Overpass API lighting corridor for the selected route only
  app.post('/api/lighting/corridor', async (req, res) => {
    const body = req.body as {
      routeId?: string;
      coordinates?: Array<{ lat: number; lng: number }>;
    };
    const routeId = typeof body.routeId === 'string' && body.routeId ? body.routeId : 'selected-route';
    const rawCoords = Array.isArray(body.coordinates) ? body.coordinates : [];
    const validCoords = rawCoords.filter(
      (c) =>
        c &&
        typeof c.lat === 'number' &&
        typeof c.lng === 'number' &&
        Number.isFinite(c.lat) &&
        Number.isFinite(c.lng) &&
        c.lat >= -90 &&
        c.lat <= 90 &&
        c.lng >= -180 &&
        c.lng <= 180
    );

    if (validCoords.length < 2) {
      console.warn(`[API /api/lighting/corridor] Invalid request for routeId=${routeId}: only ${validCoords.length} valid coordinates.`);
      res.status(400).json({ error: 'At least 2 valid route coordinates are required.' });
      return;
    }

    try {
      const lighting = await fetchRouteLightingFromOverpass({
        routeId,
        coordinates: validCoords,
      });
      if (lighting.status === 'unavailable') {
        console.warn(
          `[API /api/lighting/corridor] Overpass unavailable for routeId=${routeId}: ${lighting.error || 'unknown error'}`
        );
      }
      res.json(lighting);
    } catch (err) {
      console.error(`[API /api/lighting/corridor] Unhandled failure for routeId=${routeId}:`, err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to query Overpass lighting data.',
      });
    }
  });

  // Guarantee unmatched /api/* routes return JSON 404 instead of falling through to Vite/SPA HTML
  app.all('/api/*', (req, res) => {
    console.warn(`[API 404] Unmatched API route: ${req.method} ${req.originalUrl}`);
    res.status(404).json({
      error: `API endpoint not found: ${req.method} ${req.originalUrl}`,
    });
  });

  // Express JSON error middleware so malformed JSON or thrown API errors never return HTML
  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (!req.originalUrl.startsWith('/api')) {
        next(err);
        return;
      }
      const statusCode =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : 500;
      const message =
        err instanceof Error ? err.message : 'Internal Express server error.';
      console.error(`[API EXCEPTION] ${req.method} ${req.originalUrl} (${statusCode}):`, err);
      res.status(statusCode).json({ error: message });
    }
  );

  const port = Number(process.env.PORT || 3000);
  const disableHmr = process.env.DISABLE_HMR === 'true' || process.env.DISABLE_HMR === '1';
  const httpServer = http.createServer(app);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: disableHmr ? false : { server: httpServer },
        ws: disableHmr ? false : { server: httpServer },
        watch: disableHmr ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (!fs.existsSync(path.join(distDir, 'index.html'))) {
      console.warn(
        `[Server] dist/index.html not found at ${distDir}. Run "npm run build" before starting in production mode.`
      );
    }
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.on('error', (err) => {
    console.error(`[Server] HTTP server error on port ${port}:`, err);
  });

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(
      `[Server] Street-Smart Express backend (${isProd ? 'production' : 'development + Vite middleware'}) listening on http://0.0.0.0:${port}`
    );
    console.log('[Server] Active JSON endpoints: GET /api/health, POST /api/lighting/corridor');
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('[Server] Unhandled Promise Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Server] Uncaught Exception:', err);
});

startServer().catch((err) => {
  console.error('[Server] Failed to start Express server:', err);
  process.exit(1);
});
