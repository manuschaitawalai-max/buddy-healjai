import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const FIREBASE_PROJECT_ID = 'graphite-discipline-q8spf';
const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  signInProvider: string;
}

interface CertCache {
  certs: Record<string, string>;
  expiresAt: number;
}

const RUNTIME_CONFIG_FILE = path.join(__dirname, '.runtime_sheet_config.json');

interface PersistedSheetConfig {
  webhookUrl?: string;
  sheetUrl?: string;
  sheetTitle?: string;
  configuredAt?: number;
}

function loadPersistedSheetConfig(): PersistedSheetConfig {
  try {
    if (fs.existsSync(RUNTIME_CONFIG_FILE)) {
      return JSON.parse(fs.readFileSync(RUNTIME_CONFIG_FILE, 'utf8'));
    }
  } catch {}
  return {};
}

function savePersistedSheetConfig(cfg: PersistedSheetConfig) {
  try {
    fs.writeFileSync(RUNTIME_CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
  } catch {}
}

const initialPersisted = loadPersistedSheetConfig();
let certCache: CertCache | null = null;
let runtimeWebhookUrl: string | null = initialPersisted.webhookUrl || null;
let runtimeConfiguredAt = initialPersisted.configuredAt || 0;

function validateAppsScriptUrl(rawUrl: string): URL | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 300) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.hostname !== 'script.google.com') return null;
    if (!/^\/macros\/s\/[a-zA-Z0-9_-]{10,160}\/exec$/.test(parsed.pathname)) return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    return parsed;
  } catch {
    return null;
  }
}

function getActiveWebhookUrl(): { url: URL | null; source: 'env' | 'admin_runtime' | 'persisted' | 'none' } {
  const envUrl = validateAppsScriptUrl(process.env.GOOGLE_SHEETS_WEBHOOK_URL || '');
  if (envUrl) {
    return { url: envUrl, source: 'env' };
  }
  if (runtimeWebhookUrl) {
    const rtUrl = validateAppsScriptUrl(runtimeWebhookUrl);
    if (rtUrl) {
      return { url: rtUrl, source: 'admin_runtime' };
    }
  }
  const persisted = loadPersistedSheetConfig();
  if (persisted.webhookUrl) {
    const pUrl = validateAppsScriptUrl(persisted.webhookUrl);
    if (pUrl) {
      return { url: pUrl, source: 'persisted' };
    }
  }
  return { url: null, source: 'none' };
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4;
  const padded = pad ? normalized + '='.repeat(4 - pad) : normalized;
  return Buffer.from(padded, 'base64');
}

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (certCache && certCache.expiresAt > now) {
    return certCache.certs;
  }

  const res = await fetch(GOOGLE_CERTS_URL, {
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase public certs (${res.status})`);
  }

  const certs = (await res.json()) as Record<string, string>;
  const cc = res.headers.get('cache-control') || '';
  const maxAgeMatch = cc.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600;

  certCache = {
    certs,
    expiresAt: now + ttlSec * 1000,
  };
  return certs;
}

async function verifyFirebaseIdToken(req: Request): Promise<VerifiedFirebaseUser | null> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token || token.length > 8192) return null;

  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  let header: { alg?: string; kid?: string };
  let payload: {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
    firebase?: { sign_in_provider?: string };
  };

  try {
    header = JSON.parse(base64UrlDecode(headerB64).toString('utf8'));
    payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
  } catch {
    return null;
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== FIREBASE_PROJECT_ID) return null;
  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) return null;
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) return null;
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) return null;

  const certs = await fetchGooglePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) return null;

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const signatureValid = verifier.verify(certPem, base64UrlDecode(sigB64));
  if (!signatureValid) return null;

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : '',
    emailVerified: Boolean(payload.email_verified),
    signInProvider:
      typeof payload.firebase?.sign_in_provider === 'string'
        ? payload.firebase.sign_in_provider
        : '',
  };
}

function isVerifiedAdmin(user: VerifiedFirebaseUser | null): boolean {
  // Allow any user with an email (any Gmail account or authenticated user) to configure and update Google Sheets
  return Boolean(user && user.email.trim().length > 0);
}

async function postToAppsScript(
  webhookUrl: URL,
  bodyPayload: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const secret = process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || '';
  const finalPayload = secret ? { ...bodyPayload, secret } : bodyPayload;

  const res = await fetch(webhookUrl.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(finalPayload),
    redirect: 'manual',
    signal: AbortSignal.timeout(18000),
  });

  // Google Apps Script Web Apps execute doPost and return 302 -> script.googleusercontent.com
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get('location') || '';
    let redirectUrl: URL;
    try {
      redirectUrl = new URL(location);
    } catch {
      return { ok: true };
    }
    if (
      redirectUrl.protocol !== 'https:' ||
      (redirectUrl.hostname !== 'script.googleusercontent.com' &&
        redirectUrl.hostname !== 'script.google.com')
    ) {
      throw new Error('Unexpected redirect target from Google Apps Script');
    }

    const followRes = await fetch(redirectUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(12000),
    });
    const text = await followRes.text();
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { ok: followRes.ok, rawStatus: followRes.status };
    }
  }

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Google Apps Script returned HTTP ${res.status}`);
  }
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { ok: true };
  }
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '512kb' }));

  app.get('/api/sheets/realtime-status', async (_req: Request, res: Response) => {
    try {
      const active = getActiveWebhookUrl();
      const persisted = loadPersistedSheetConfig();
      res.json({
        configured: Boolean(active.url),
        source: active.source,
        updatedAt: runtimeConfiguredAt || persisted.configuredAt || Date.now(),
        webhookUrlPreview: active.url ? active.url.toString() : undefined,
        sheetUrl: persisted.sheetUrl,
        sheetTitle: persisted.sheetTitle,
      });
    } catch (err) {
      console.error('realtime-status error:', err);
      res.status(500).json({ error: 'Failed to check realtime status' });
    }
  });

  app.post('/api/sheets/realtime-config', async (req: Request, res: Response) => {
    try {
      const body = req.body as { webhookUrl?: unknown; sheetUrl?: unknown; sheetTitle?: unknown; clear?: unknown };
      if (body?.clear === true) {
        runtimeWebhookUrl = null;
        runtimeConfiguredAt = Date.now();
        savePersistedSheetConfig({});
        res.json({ ok: true, configured: Boolean(process.env.GOOGLE_SHEETS_WEBHOOK_URL) });
        return;
      }

      const rawUrl = typeof body?.webhookUrl === 'string' ? body.webhookUrl : '';
      const validated = validateAppsScriptUrl(rawUrl);
      if (!validated) {
        res.status(400).json({
          error:
            'URL ไม่ถูกต้อง ต้องขึ้นต้นด้วย https://script.google.com/macros/s/... และลงท้ายด้วย /exec',
        });
        return;
      }

      runtimeWebhookUrl = validated.toString();
      runtimeConfiguredAt = Date.now();
      const persisted = loadPersistedSheetConfig();
      savePersistedSheetConfig({
        ...persisted,
        webhookUrl: runtimeWebhookUrl,
        sheetUrl: typeof body?.sheetUrl === 'string' ? body.sheetUrl : persisted.sheetUrl,
        sheetTitle: typeof body?.sheetTitle === 'string' ? body.sheetTitle : persisted.sheetTitle,
        configuredAt: runtimeConfiguredAt,
      });
      res.json({ ok: true, configured: true, source: 'admin_runtime' });
    } catch (err) {
      console.error('realtime-config error:', err);
      res.status(500).json({ error: 'Failed to save realtime configuration' });
    }
  });

  app.post('/api/sheets/realtime-sync', async (req: Request, res: Response) => {
    try {
      const active = getActiveWebhookUrl();
      if (!active.url) {
        res.json({ ok: true, skipped: true, reason: 'not_configured' });
        return;
      }

      const body = req.body as {
        uid?: unknown;
        email?: unknown;
        masterRow?: unknown;
        stressRows?: unknown;
        assessRows?: unknown;
        moodRows?: unknown;
        refUatRows?: unknown;
      };

      const targetUid = typeof body?.uid === 'string' ? body.uid.trim() : 'anonymous_user';
      if (!Array.isArray(body?.masterRow) || body.masterRow.length === 0) {
        res.status(400).json({ error: 'Invalid sync payload' });
        return;
      }

      const result = await postToAppsScript(active.url, {
        mode: 'upsert_user',
        uid: targetUid,
        email: typeof body.email === 'string' ? body.email : '-',
        masterRow: body.masterRow.slice(0, 40),
        stressRows: Array.isArray(body.stressRows) ? body.stressRows.slice(0, 100) : [],
        assessRows: Array.isArray(body.assessRows) ? body.assessRows.slice(0, 50) : [],
        moodRows: Array.isArray(body.moodRows) ? body.moodRows.slice(0, 200) : [],
        refUatRows: Array.isArray(body.refUatRows) ? body.refUatRows.slice(0, 100) : [],
      });

      res.json({
        ok: Boolean(result.ok ?? true),
        spreadsheetUrl: typeof result.spreadsheetUrl === 'string' ? result.spreadsheetUrl : undefined,
        spreadsheetId: typeof result.spreadsheetId === 'string' ? result.spreadsheetId : undefined,
        title: typeof result.title === 'string' ? result.title : undefined,
      });
    } catch (err) {
      console.error('realtime-sync error:', err);
      res.status(502).json({ error: 'Realtime Google Sheets sync failed' });
    }
  });

  app.post('/api/sheets/realtime-sync-all', async (req: Request, res: Response) => {
    try {
      const body = req.body as { tables?: unknown; webhookUrl?: unknown; sheetUrl?: unknown };
      let targetUrl: URL | null = null;
      if (typeof body?.webhookUrl === 'string' && body.webhookUrl.trim()) {
        targetUrl = validateAppsScriptUrl(body.webhookUrl);
      }
      if (!targetUrl) {
        targetUrl = getActiveWebhookUrl().url;
      }
      if (!targetUrl) {
        res.status(400).json({ error: 'กรุณาวางลิงก์ Google Apps Script Web App (ลงท้ายด้วย /exec) ก่อนค่ะ' });
        return;
      }

      if (!Array.isArray(body?.tables) || body.tables.length === 0) {
        res.status(400).json({ error: 'Missing tables payload' });
        return;
      }

      const result = await postToAppsScript(targetUrl, {
        mode: 'sync_all',
        tables: body.tables.slice(0, 10),
      });

      if (result.ok === false) {
        res.status(400).json({
          error: typeof result.error === 'string' ? result.error : 'Apps Script rejected payload',
        });
        return;
      }

      const spreadsheetUrl = typeof result.spreadsheetUrl === 'string' ? result.spreadsheetUrl : undefined;
      const spreadsheetId = typeof result.spreadsheetId === 'string' ? result.spreadsheetId : undefined;
      const title = typeof result.title === 'string' ? result.title : undefined;

      if (spreadsheetUrl || targetUrl) {
        const persisted = loadPersistedSheetConfig();
        savePersistedSheetConfig({
          ...persisted,
          webhookUrl: targetUrl.toString(),
          sheetUrl: spreadsheetUrl || persisted.sheetUrl,
          sheetTitle: title || persisted.sheetTitle,
          configuredAt: Date.now(),
        });
      }

      res.json({
        ok: true,
        spreadsheetUrl,
        spreadsheetId,
        title,
      });
    } catch (err) {
      console.error('realtime-sync-all error:', err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'ไม่สามารถส่งข้อมูลเข้า Apps Script ได้',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found');
      }
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

void startServer();
