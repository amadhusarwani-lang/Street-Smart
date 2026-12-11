export interface ApiJsonSuccess<T> {
  ok: true;
  status: number;
  data: T;
}

export interface ApiJsonFailure<T = unknown> {
  ok: false;
  status: number;
  error: string;
  isHtmlFallback: boolean;
  data?: T;
}

export type ApiJsonResult<T> = ApiJsonSuccess<T> | ApiJsonFailure<T>;

const RETRY_DELAYS_MS = [1500, 2500, 4000];

function waitWithSignal(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Fetches JSON from an Express /api/* endpoint.
 * Automatically retries with short backoff if a proxy/reverse-proxy returns
 * a temporary HTML interstitial (such as "Starting Server..." while Express boots).
 */
export async function fetchApiJson<T>(
  url: string,
  init: RequestInit = {},
  maxRetries = RETRY_DELAYS_MS.length
): Promise<ApiJsonResult<T>> {
  const headers = new Headers(init.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetch(url, { ...init, headers });
    const contentType = (res.headers.get('content-type') || '').toLowerCase();

    if (contentType.includes('application/json')) {
      const data = (await res.json()) as T;
      if (res.ok) {
        return { ok: true, status: res.status, data };
      }
      const errMsg =
        typeof (data as { error?: unknown })?.error === 'string'
          ? (data as { error: string }).error
          : `Request failed (HTTP ${res.status}).`;
      return { ok: false, status: res.status, error: errMsg, isHtmlFallback: false, data };
    }

    // Non-JSON response (e.g., nginx "Starting Server..." HTML during container warm-up/restart)
    const bodyText = await res.text();
    const isStartingServer =
      bodyText.includes('Starting Server') ||
      res.status === 502 ||
      res.status === 503 ||
      res.status === 504;

    if (attempt < maxRetries) {
      const delayMs = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
      await waitWithSignal(delayMs, init.signal);
      continue;
    }

    return {
      ok: false,
      status: res.status,
      isHtmlFallback: true,
      error: isStartingServer
        ? 'Express backend is still starting up. Please retry in a moment.'
        : `Backend endpoint ${url} returned non-JSON (${contentType || `HTTP ${res.status}`}).`,
    };
  }

  return {
    ok: false,
    status: 503,
    isHtmlFallback: true,
    error: 'Backend endpoint temporarily unavailable. Please retry.',
  };
}
