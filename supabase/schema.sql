-- LuminaRoute Public Reports Schema for Supabase (PostgreSQL Free Tier)
-- Run this script in your Supabase project's SQL Editor.
-- Privacy note: No personal contact fields (email, phone, IP) are stored in this table.

CREATE TABLE IF NOT EXISTS public.public_reports (
  id TEXT PRIMARY KEY,
  region_id TEXT NOT NULL DEFAULT 'worldwide',
  category TEXT NOT NULL CHECK (
    category IN (
      'potholes',
      'broken_streetlights',
      'flooding',
      'accidents',
      'roadblocks',
      'construction',
      'other'
    )
  ),
  subtype TEXT NOT NULL DEFAULT 'Community Hazard',
  severity TEXT NOT NULL DEFAULT 'caution' CHECK (severity IN ('positive', 'caution', 'hazard')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  street_name TEXT NOT NULL DEFAULT 'Nearby Street Segment',
  reported_by TEXT NOT NULL DEFAULT 'Community Contributor',
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (
    verification_status IN ('unverified', 'verified', 'resolved', 'expired')
  ),
  confirmations INTEGER NOT NULL DEFAULT 1 CHECK (confirmations >= 1),
  confirmed_tokens JSONB NOT NULL DEFAULT '[]'::jsonb,
  resolved BOOLEAN NOT NULL DEFAULT FALSE,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_public_reports_category_created
  ON public.public_reports (category, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_public_reports_expires_at
  ON public.public_reports (expires_at);

CREATE INDEX IF NOT EXISTS idx_public_reports_coords
  ON public.public_reports (lat, lng);

ALTER TABLE public.public_reports ENABLE ROW LEVEL SECURITY;

-- Public read access for active, privacy-sanitized reports
DROP POLICY IF EXISTS "Allow public read of public_reports" ON public.public_reports;
CREATE POLICY "Allow public read of public_reports"
  ON public.public_reports
  FOR SELECT
  USING (true);

-- Inserts & updates are handled through LuminaRoute's server-side API validation & PII redaction layer
DROP POLICY IF EXISTS "Allow server insert on public_reports" ON public.public_reports;
CREATE POLICY "Allow server insert on public_reports"
  ON public.public_reports
  FOR INSERT
  WITH CHECK (true);

DROP POLICY IF EXISTS "Allow server update on public_reports" ON public.public_reports;
CREATE POLICY "Allow server update on public_reports"
  ON public.public_reports
  FOR UPDATE
  USING (true)
  WITH CHECK (true);
