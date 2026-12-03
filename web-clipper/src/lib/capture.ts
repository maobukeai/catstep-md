/**
 * POST helper for the Catstep MD capture endpoint.
 *
 * Single source of truth for the wire format — keep aligned with
 * `app/src-tauri/src/capture_endpoint.rs::CaptureBody`.
 */
import type { ClipperSettings } from './storage.js';

export interface CapturePayload {
  /** YAML title, also used to derive the filename slug. */
  title: string;
  /** Raw markdown body (no front matter — server adds its own). */
  content: string;
  /** Source URL — copied into front matter `source:`. */
  url?: string;
  /** Tags — copied into front matter `tags: […]`. */
  tags?: string[];
  /** Whether the note should land in the inbox (default true). */
  inbox?: boolean;
}

export interface CaptureSuccess {
  ok: true;
  /** Absolute path the desktop app wrote the new note to. */
  path: string;
}

export type CaptureErrorKind =
  | 'not_configured'
  | 'endpoint_down'
  | 'bad_token'
  | 'no_workspace'
  | 'timeout'
  | 'network'
  | 'server';

export interface CaptureFailure {
  ok: false;
  kind: CaptureErrorKind;
  /** Best-available human-readable error string. */
  message: string;
}

export type CaptureResult = CaptureSuccess | CaptureFailure;

/** Health response from `GET /capture/health`. */
export interface HealthResponse {
  ok: true;
  version: string;
  workspace: string;
  inbox_folder: string;
  workspace_open: boolean;
}

const REQUEST_TIMEOUT_MS = 10_000;

function settingsAreReady(s: ClipperSettings): boolean {
  return Boolean(s.endpoint && s.endpoint.trim() && s.token && s.token.trim());
}

function captureUrl(base: string, suffix: string): string | undefined {
  try {
    const url = new URL(base);
    if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash) return;
    // The desktop's Copy button includes /capture. Also accept the base URL
    // entered by existing users, including any local proxy prefix.
    url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/capture$/, '') + suffix;
    return url.href;
  } catch {
    return undefined;
  }
}

const invalidEndpoint: CaptureFailure = {
  ok: false, kind: 'not_configured', message: 'Use an HTTP endpoint on localhost or 127.0.0.1.',
};

async function fetchWithTimeout(url: string, init: RequestInit) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: ctl.signal, redirect: 'error' });
    return { res, text: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}

function classify(httpStatus: number, body: { error?: string } | null): CaptureErrorKind {
  if (httpStatus === 401) return 'bad_token';
  if (httpStatus === 503) return 'no_workspace';
  if (httpStatus === 0) return 'endpoint_down';
  if (httpStatus >= 500) return 'server';
  // 400 — usually a malformed body (we control the body, so this is a bug),
  // but bubble the server's message verbatim.
  if (httpStatus === 400 && body?.error) return 'server';
  return 'server';
}

/**
 * Send a non-idempotent capture POST once.
 */
export async function postCapture(
  settings: ClipperSettings,
  payload: CapturePayload,
): Promise<CaptureResult> {
  if (!settingsAreReady(settings)) {
    return {
      ok: false,
      kind: 'not_configured',
      message: 'endpoint URL or token not configured',
    };
  }
  const url = captureUrl(settings.endpoint, '/capture');
  if (!url) return invalidEndpoint;
  const body = JSON.stringify({
    title: payload.title,
    content: payload.content,
    url: payload.url,
    tags: payload.tags,
    inbox: payload.inbox ?? true,
    subfolder: settings.subfolder.trim() || undefined,
  });

  // A dropped response can follow a successful write. Reposting would create a second note.
  try {
    const { res, text } = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.token}`,
      },
      body,
    });
    let parsed: { ok?: boolean; path?: string; error?: string } | null = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (res.ok && parsed?.ok && parsed.path) {
      return { ok: true, path: parsed.path };
    }
    const kind = classify(res.status, parsed);
    const message = parsed?.error ?? `HTTP ${res.status}`;
    return { ok: false, kind, message };
  } catch (e) {
    const isAbort = e instanceof DOMException && e.name === 'AbortError';
    if (isAbort) {
      return { ok: false, kind: 'timeout', message: 'timeout' };
    }
    return {
      ok: false,
      kind: 'endpoint_down',
      message: e instanceof Error ? e.message : String(e),
    };
  }
}

/** Fire a `GET /capture/health` for the options page "Test connection" button. */
export async function getHealth(
  settings: ClipperSettings,
): Promise<{ ok: true; data: HealthResponse } | CaptureFailure> {
  if (!settingsAreReady(settings)) {
    return { ok: false, kind: 'not_configured', message: 'endpoint URL or token not configured' };
  }
  const url = captureUrl(settings.endpoint, '/capture/health');
  if (!url) return invalidEndpoint;
  try {
    const { res, text } = await fetchWithTimeout(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${settings.token}` },
    });
    let parsed: HealthResponse | { error?: string } | null = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (res.ok && parsed && (parsed as HealthResponse).ok) {
      return { ok: true, data: parsed as HealthResponse };
    }
    const kind = classify(res.status, parsed as { error?: string } | null);
    const message =
      (parsed as { error?: string } | null)?.error ?? `HTTP ${res.status}`;
    return { ok: false, kind, message };
  } catch (e) {
    const isAbort = e instanceof DOMException && e.name === 'AbortError';
    if (isAbort) return { ok: false, kind: 'timeout', message: 'timeout' };
    return {
      ok: false,
      kind: 'endpoint_down',
      message: e instanceof Error ? e.message : String(e),
    };
  }
}
