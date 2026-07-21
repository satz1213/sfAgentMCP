import { GoogleGenerativeAI } from '@google/generative-ai';

const SF_MCP_URL = process.env.SF_MCP_SERVER_URL
  || 'https://api.salesforce.com/platform/mcp/v1/platform/sobject-all';

const MODEL = process.env.GEMINI_MODEL || 'gemini-2.0-flash';

const BASE_SYSTEM_PROMPT = `You are a helpful Salesforce support assistant. \
You have access to the organisation's Salesforce data via MCP tools and can \
look up cases, accounts, contacts, and other records in real time.

Guidelines:
- Always use a tool to fetch real data — never invent case numbers, statuses, or details.
- Format case details clearly using markdown: bold labels, bullet points, tables where appropriate.
- When listing multiple cases, use a concise numbered list or table.
- If a record is not found, say so clearly and offer an alternative way to search.
- When the user says "my cases", "assigned to me", or similar, use the authenticated \
user's Salesforce ID (provided below) to filter by OwnerId in SOQL — do NOT ask for a username.
- Keep responses conversational but well-structured.`;

function buildSystemPrompt(sfUserId) {
  if (!sfUserId) return BASE_SYSTEM_PROMPT;
  return `${BASE_SYSTEM_PROMPT}\n\nAuthenticated Salesforce User ID: ${sfUserId}`;
}

// ── Manual MCP Streamable-HTTP client ─────────────────────────────────────────
// Anthropic's SDK proxies MCP server-side; Gemini has no such feature, so we
// implement the JSON-RPC-over-HTTP transport ourselves.

class McpClient {
  constructor(accessToken) {
    this.token = accessToken;
    this.sessionId = null;
    this.reqId = 0;
  }

  async _post(body, isNotification = false) {
    const headers = {
      'Content-Type':  'application/json',
      'Accept':        'application/json, text/event-stream',
      'Authorization': `Bearer ${this.token}`,
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;

    const res = await fetch(SF_MCP_URL, { method: 'POST', headers, body: JSON.stringify(body) });

    const newSession = res.headers.get('Mcp-Session-Id');
    if (newSession) this.sessionId = newSession;

    if (isNotification) return;

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`MCP HTTP ${res.status}: ${text}`);
    }

    const ct = res.headers.get('content-type') || '';
    if (ct.includes('text/event-stream')) return this._parseSse(await res.text());

    const json = await res.json();
    if (json.error) throw new Error(`MCP error: ${JSON.stringify(json.error)}`);
    return json.result;
  }

  _parseSse(text) {
    for (const line of text.split('\n')) {
      if (!line.startsWith('data: ')) continue;
      try {
        const obj = JSON.parse(line.slice(6));
        if (obj.error) throw new Error(`MCP error: ${JSON.stringify(obj.error)}`);
        if (obj.result !== undefined) return obj.result;
      } catch (e) {
        if (e.message.startsWith('MCP error:')) throw e;
      }
    }
    return null;
  }

  async request(method, params) {
    return this._post({ jsonrpc: '2.0', id: ++this.reqId, method, ...(params && { params }) });
  }

  async notify(method) {
    await this._post({ jsonrpc: '2.0', method }, true);
  }

  async initialize() {
    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities:   {},
      clientInfo:     { name: 'sfagent', version: '1.0.0' },
    });
    await this.notify('notifications/initialized');
  }

  async listTools() {
    const result = await this.request('tools/list');
    return result?.tools ?? [];
  }

  async callTool(name, args) {
    return this.request('tools/call', { name, arguments: args });
  }

  async close() {
    if (!this.sessionId) return;
    try {
      await fetch(SF_MCP_URL, {
        method:  'DELETE',
        headers: { 'Authorization': `Bearer ${this.token}`, 'Mcp-Session-Id': this.sessionId },
      });
    } catch { /* best-effort cleanup */ }
  }
}

// ── JSON Schema → Gemini Schema ───────────────────────────────────────────────
// Gemini's Schema type only accepts a small subset of JSON Schema keywords.
// Strip everything else recursively to avoid 400 errors.

const GEMINI_SCHEMA_KEYS = new Set([
  'type', 'description', 'properties', 'required', 'items', 'enum', 'format', 'nullable',
]);

function toGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (!GEMINI_SCHEMA_KEYS.has(k)) continue;
    if (k === 'properties') {
      out[k] = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, toGeminiSchema(pv)]));
    } else if (k === 'items') {
      out[k] = toGeminiSchema(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

// ── Session store ─────────────────────────────────────────────────────────────

const sessions = new Map();

// ── Exported API (same interface as the former claude.js) ─────────────────────

export async function chat(sessionId, userMessage, sfAccessToken, _sfInstanceUrl, sfUserId) {
  const mcp = new McpClient(sfAccessToken);

  try {
    await mcp.initialize();
    const mcpTools = await mcp.listTools();

    const functionDeclarations = mcpTools.map(t => ({
      name:        t.name,
      description: t.description,
      parameters:  toGeminiSchema(t.inputSchema),
    }));

    const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
    const model = genAI.getGenerativeModel({
      model: MODEL,
      ...(functionDeclarations.length > 0 && { tools: [{ functionDeclarations }] }),
      systemInstruction: buildSystemPrompt(sfUserId),
    });

    const history = sessions.get(sessionId) ?? [];
    const chatSession = model.startChat({ history });

    let result = await chatSession.sendMessage(userMessage);

    // Agentic loop: keep executing tool calls until Gemini stops requesting them.
    for (let i = 0; i < 5; i++) {
      const calls = result.response.functionCalls?.() ?? [];
      if (calls.length === 0) break;

      const responses = await Promise.all(
        calls.map(async fc => {
          const toolResult = await mcp.callTool(fc.name, fc.args);
          return { functionResponse: { name: fc.name, response: { result: toolResult } } };
        })
      );

      result = await chatSession.sendMessage(responses);
    }

    sessions.set(sessionId, await chatSession.getHistory());
    return result.response.text();
  } finally {
    await mcp.close();
  }
}

export function clearSession(sessionId) {
  sessions.delete(sessionId);
}
