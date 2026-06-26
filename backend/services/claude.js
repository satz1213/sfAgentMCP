import Anthropic from '@anthropic-ai/sdk';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const MODEL  = process.env.CLAUDE_MODEL || 'claude-sonnet-4-6';

const SF_MCP_URL = process.env.SF_MCP_SERVER_URL
  || 'https://api.salesforce.com/platform/mcp/v1/platform/sobject-all';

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

const sessions = new Map();

async function probeMcpServer(sfAccessToken) {
  try {
    const r = await fetch(SF_MCP_URL, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${sfAccessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'sfagent', version: '1' } } }),
    });
    const text = await r.text();
    console.log('[mcp-probe] status:', r.status, 'body:', text.slice(0, 500));
  } catch (err) {
    console.log('[mcp-probe] error:', err.message);
  }
}

export async function chat(sessionId, userMessage, sfAccessToken, _sfInstanceUrl, sfUserId) {
  if (!sessions.has(sessionId)) sessions.set(sessionId, []);
  const messages = sessions.get(sessionId);

  await probeMcpServer(sfAccessToken);
  messages.push({ role: 'user', content: userMessage });

  const requestBase = {
    model:      MODEL,
    max_tokens: 4096,
    system:     buildSystemPrompt(sfUserId),
    mcp_servers: [{
      type:                'url',
      url:                 SF_MCP_URL,
      name:                'salesforce',
      authorization_token: sfAccessToken,
    }],
    tools: [{ type: 'mcp_toolset', mcp_server_name: 'salesforce' }],
    betas: ['mcp-client-2025-11-20'],
  };

  let response;
  // Anthropic runs tool calls server-side; loop only on pause_turn (server limit reached mid-run).
  for (let i = 0; i < 5; i++) {
    response = await client.beta.messages.create({ ...requestBase, messages });
    messages.push({ role: 'assistant', content: response.content });
    if (response.stop_reason !== 'pause_turn') break;
  }

  return response.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

export function clearSession(sessionId) {
  sessions.delete(sessionId);
}
