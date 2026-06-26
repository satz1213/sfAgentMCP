import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { chat, clearSession } from './services/claude.js';

const app  = express();
const PORT = process.env.PORT || 3001;

app.use(cors({ origin: process.env.FRONTEND_ORIGIN || 'http://localhost:5173' }));
app.use(express.json());

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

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
// SF token from browser PKCE auth is forwarded to the Salesforce MCP server.
app.post('/api/chat', async (req, res) => {
  const { sessionId, message, sfAccessToken, sfInstanceUrl, sfUserId } = req.body;

  if (!message?.trim())  return res.status(400).json({ error: 'message is required.' });
  if (!sessionId)        return res.status(400).json({ error: 'sessionId is required.' });
  if (!sfAccessToken)    return res.status(401).json({ error: 'Salesforce token required.' });

  console.log('[token] starts with:', sfAccessToken?.slice(0, 20));
  console.log('[token] is JWT?', sfAccessToken?.startsWith('ey'));
  console.log('[instanceUrl]', sfInstanceUrl);
  console.log('[sfUserId]', sfUserId);
  try {
    const reply = await chat(sessionId, message.trim(), sfAccessToken, sfInstanceUrl, sfUserId);
    res.json({ reply });
  } catch (err) {
    console.error('[chat error]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Debug: probe the MCP server directly ──────────────────────────────────
app.post('/api/debug/mcp-probe', async (req, res) => {
  const { sfAccessToken } = req.body;
  const url = process.env.SF_MCP_SERVER_URL || 'https://api.salesforce.com/platform/mcp/v1/platform/sobject-all';
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${sfAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }),
    });
    const text = await r.text();
    res.json({ status: r.status, headers: Object.fromEntries(r.headers), body: text });
  } catch (err) {
    res.json({ error: err.message });
  }
});

app.delete('/api/session/:sessionId', (req, res) => {
  clearSession(req.params.sessionId);
  res.json({ cleared: true });
});

app.listen(PORT, () => console.log(`SFAgent backend → http://localhost:${PORT}`));
