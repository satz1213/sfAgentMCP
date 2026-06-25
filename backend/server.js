import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { randomBytes, createHash } from 'crypto';
import { chat, clearSession } from './services/claude.js';

const app = express();
const PORT = process.env.PORT || 3001;

const {
  SF_LOGIN_URL    = 'https://login.salesforce.com',
  SF_CLIENT_ID,
  SF_CLIENT_SECRET,
  SF_REDIRECT_URI = 'http://localhost:3001/auth/callback',
  FRONTEND_ORIGIN = 'http://localhost:5173',
} = process.env;

app.use(cors({ origin: FRONTEND_ORIGIN }));
app.use(express.json());

// ── In-memory stores (swap for Redis/DB in production) ─────────────────────
// pkceStore: state → { codeVerifier, expiresAt }
const pkceStore = new Map();
// sessionStore: authToken → { accessToken, instanceUrl, expiresAt }
const sessionStore = new Map();

function cleanupExpired(store) {
  const now = Date.now();
  for (const [key, val] of store) {
    if (val.expiresAt < now) store.delete(key);
  }
}

// ── Auth middleware for /api/* routes ─────────────────────────────────────
function requireAuth(req, res, next) {
  const authToken = req.headers['x-auth-token'] || req.body?.authToken;
  if (!authToken) return res.status(401).json({ error: 'Not authenticated. Please log in.' });

  cleanupExpired(sessionStore);
  const session = sessionStore.get(authToken);
  if (!session || Date.now() > session.expiresAt) {
    sessionStore.delete(authToken);
    return res.status(401).json({ error: 'Session expired. Please log in again.' });
  }

  req.sfAuth = { accessToken: session.accessToken, instanceUrl: session.instanceUrl };
  req.authToken = authToken;
  next();
}

// ── Health ─────────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// ── OAuth: start login (returns SF authorization URL) ─────────────────────
app.get('/auth/login', (_req, res) => {
  const state        = randomBytes(16).toString('hex');
  const codeVerifier = randomBytes(64).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');

  pkceStore.set(state, { codeVerifier, expiresAt: Date.now() + 10 * 60 * 1000 });

  const params = new URLSearchParams({
    response_type:         'code',
    client_id:             SF_CLIENT_ID,
    redirect_uri:          SF_REDIRECT_URI,
    scope:                 'api refresh_token',
    code_challenge:        codeChallenge,
    code_challenge_method: 'S256',
    state,
  });

  res.json({ authUrl: `${SF_LOGIN_URL}/services/oauth2/authorize?${params}` });
});

// ── OAuth: callback from Salesforce ───────────────────────────────────────
app.get('/auth/callback', async (req, res) => {
  const { code, state, error, error_description } = req.query;
  console.log('[auth/callback] received', { code: !!code, state, error });

  if (error) {
    console.error('[auth/callback] SF returned error:', error, error_description);
    return res.redirect(`${FRONTEND_ORIGIN}?auth_error=${encodeURIComponent(error_description || error)}`);
  }

  cleanupExpired(pkceStore);
  const pkce = pkceStore.get(state);
  console.log('[auth/callback] pkce lookup:', pkce ? 'found' : 'NOT FOUND', '| store size:', pkceStore.size);

  if (!pkce || Date.now() > pkce.expiresAt) {
    console.error('[auth/callback] invalid/expired state:', state);
    return res.redirect(`${FRONTEND_ORIGIN}?auth_error=${encodeURIComponent('Invalid or expired login attempt. Please try again.')}`);
  }
  pkceStore.delete(state);

  try {
    const tokenRes = await fetch(`${SF_LOGIN_URL}/services/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type:    'authorization_code',
        code,
        client_id:     SF_CLIENT_ID,
        client_secret: SF_CLIENT_SECRET,
        redirect_uri:  SF_REDIRECT_URI,
        code_verifier: pkce.codeVerifier,
      }),
    });

    const tokens = await tokenRes.json();
    console.log('[auth/callback] token exchange status:', tokenRes.status, '| has access_token:', !!tokens.access_token, '| error:', tokens.error);

    if (!tokenRes.ok || !tokens.access_token) {
      const msg = tokens.error_description || tokens.error || 'Token exchange failed';
      console.error('[auth/callback] token exchange failed:', msg);
      return res.redirect(`${FRONTEND_ORIGIN}?auth_error=${encodeURIComponent(msg)}`);
    }

    const authToken = randomBytes(32).toString('hex');
    console.log('[auth/callback] success — redirecting to frontend');
    sessionStore.set(authToken, {
      accessToken:  tokens.access_token,
      instanceUrl:  tokens.instance_url,
      expiresAt:    Date.now() + 2 * 60 * 60 * 1000, // 2 hours
    });

    res.redirect(`${FRONTEND_ORIGIN}?auth=${authToken}`);
  } catch (err) {
    console.error('[auth/callback error]', err);
    res.redirect(`${FRONTEND_ORIGIN}?auth_error=${encodeURIComponent('Login failed. Please try again.')}`);
  }
});

// ── Auth status ────────────────────────────────────────────────────────────
app.get('/auth/status', (req, res) => {
  const authToken = req.headers['x-auth-token'];
  const session = authToken && sessionStore.get(authToken);
  res.json({ authenticated: !!(session && Date.now() < session.expiresAt) });
});

// ── Auth logout ────────────────────────────────────────────────────────────
app.post('/auth/logout', (req, res) => {
  const authToken = req.headers['x-auth-token'];
  if (authToken) sessionStore.delete(authToken);
  res.json({ ok: true });
});

// ── Chat ───────────────────────────────────────────────────────────────────
app.post('/api/chat', requireAuth, async (req, res) => {
  const { sessionId, message } = req.body;

  if (!message?.trim()) return res.status(400).json({ error: 'message is required.' });
  if (!sessionId)        return res.status(400).json({ error: 'sessionId is required.' });

  try {
    const reply = await chat(sessionId, message.trim(), req.sfAuth);
    res.json({ reply });
  } catch (err) {
    console.error('[chat error]', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ── Clear conversation ─────────────────────────────────────────────────────
app.delete('/api/session/:sessionId', requireAuth, (req, res) => {
  clearSession(req.params.sessionId);
  res.json({ cleared: true });
});

app.listen(PORT, () => {
  console.log(`SFAgent backend → http://localhost:${PORT}`);
  console.log(`Login URL        → http://localhost:${PORT}/auth/login`);
});
