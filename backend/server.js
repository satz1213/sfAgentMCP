import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { chat, clearSession } from './services/groq.js';
import {
  startAgentSession,
  sendAgentMessage,
  attachAgentEventClient,
  endAgentSession,
} from './services/miaw.js';
import {
  PORT,
  corsOrigins,
  isProduction,
  validateProductionEnv,
} from './lib/config.js';

if (isProduction) validateProductionEnv();

const app = express();

app.set('trust proxy', 1);
app.use(cors({
  origin(origin, callback) {
    if (!origin || corsOrigins.includes(origin)) {
      callback(null, true);
      return;
    }
    callback(new Error(`CORS blocked for origin: ${origin}`));
  },
}));
app.use(express.json({ limit: '1mb' }));

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'sfagent-backend',
    uptime: Math.floor(process.uptime()),
  });
});

// ── SF Token Exchange Proxy ────────────────────────────────────────────────
// Uses client credentials on the backend — Authorization Code + Credentials flow.
app.post('/api/auth/token', async (req, res) => {
  const SF_LOGIN_URL    = process.env.SF_LOGIN_URL;
  const SF_CLIENT_ID    = process.env.SF_CLIENT_ID;
  const SF_CLIENT_SECRET = process.env.SF_CLIENT_SECRET;

  if (!SF_LOGIN_URL)     return res.status(500).json({ error: 'SF_LOGIN_URL not configured.' });
  if (!SF_CLIENT_ID)     return res.status(500).json({ error: 'SF_CLIENT_ID not configured.' });
  if (!SF_CLIENT_SECRET) return res.status(500).json({ error: 'SF_CLIENT_SECRET not configured.' });

  try {
    const sfRes = await fetch(`${SF_LOGIN_URL}/services/oauth2/token`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body:    new URLSearchParams({
        ...req.body,
        client_id:     SF_CLIENT_ID,
        client_secret: SF_CLIENT_SECRET,
      }),
    });
    const data = await sfRes.json();
    res.status(sfRes.status).json(data);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// ── Chat ───────────────────────────────────────────────────────────────────
// Anonymous end users get generic AI answers only. Case-related requests are
// handed to live Salesforce support; no integration-user data lookup occurs.
// Optional browser tokens remain supported for the legacy employee flow.
app.post('/api/chat', async (req, res) => {
  const { sessionId, message, sfAccessToken, sfInstanceUrl, sfUserId } = req.body;

  if (!message?.trim())  return res.status(400).json({ error: 'message is required.' });
  if (!sessionId)        return res.status(400).json({ error: 'sessionId is required.' });

  try {
    console.log('[chat] mode:', sfAccessToken ? 'authenticated-user' : 'anonymous-generic');
    const response = await chat(
      sessionId,
      message.trim(),
      sfAccessToken || null,
      sfInstanceUrl || null,
      sfUserId || null,
    );
    res.json({
      reply: response.text,
      responseType: response.type,
      handoffReason: response.reason,
    });
  } catch (err) {
    console.error('[chat error]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Debug: probe the MCP server directly (disabled in production) ────────
if (!isProduction) {
  app.post('/api/debug/mcp-probe', async (req, res) => {
    const { sfAccessToken } = req.body;
    const url = process.env.SF_MCP_SERVER_URL || 'https://api.salesforce.com/platform/mcp/v1/platform/sobject-all';
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sfAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'test', version: '1' },
          },
        }),
      });
      const text = await r.text();
      res.json({ status: r.status, headers: Object.fromEntries(r.headers), body: text });
    } catch (err) {
      res.json({ error: err.message });
    }
  });
}

app.delete('/api/session/:sessionId', async (req, res) => {
  clearSession(req.params.sessionId);
  await endAgentSession(req.params.sessionId);
  res.json({ cleared: true });
});

// ── In-UI Salesforce agent (MIAW Custom Client) ────────────────────────────
app.post('/api/agent/start', async (req, res) => {
  const { sessionId } = req.body;
  if (!sessionId) return res.status(400).json({ error: 'sessionId is required.' });

  try {
    const result = await startAgentSession(sessionId);
    res.json({
      ok: true,
      conversationId: result.conversationId,
      message: 'Connected to Salesforce support. An agent will join this conversation shortly.',
    });
  } catch (err) {
    console.error('[agent start]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/agent/message', async (req, res) => {
  const { sessionId, message } = req.body;
  if (!sessionId) return res.status(400).json({ error: 'sessionId is required.' });
  if (!message?.trim()) return res.status(400).json({ error: 'message is required.' });

  try {
    const result = await sendAgentMessage(sessionId, message.trim());
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error('[agent message]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/agent/events/:sessionId', (req, res) => {
  try {
    attachAgentEventClient(req.params.sessionId, res);
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.delete('/api/agent/:sessionId', async (req, res) => {
  await endAgentSession(req.params.sessionId);
  res.json({ ended: true });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`SFAgent backend → http://localhost:${PORT}`);
  console.log(`[config] env=${process.env.NODE_ENV || 'development'} cors=${corsOrigins.join(', ')}`);
});
