import Groq from 'groq-sdk';

const client = new Groq({ apiKey: process.env.GROQ_API_KEY });
const MODEL  = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';

const SF_MCP_URL = process.env.SF_MCP_SERVER_URL;

// ── MCP Streamable-HTTP client ─────────────────────────────────────────────
//
// SF MCP uses the async Streamable-HTTP pattern:
//  POST requests return HTTP 200 with empty body.
//  Actual JSON-RPC responses arrive on a persistent GET SSE stream (Mcp-Session-Id).
//  Only `initialize` responds synchronously (body in POST response).

function parseSseLine(line) {
  if (!line.startsWith('data: ')) return null;
  try { return JSON.parse(line.slice(6)); } catch { return null; }
}

async function mcpPost(method, params, sfAccessToken, sessionId) {
  const id = Date.now() + Math.floor(Math.random() * 10000);
  const headers = {
    'Authorization': `Bearer ${sfAccessToken}`,
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;

  const isNotification = params === undefined;
  const body = isNotification
    ? JSON.stringify({ jsonrpc: '2.0', method })
    : JSON.stringify({ jsonrpc: '2.0', id, method, params });

  const res = await fetch(SF_MCP_URL, { method: 'POST', headers, body });
  const text = await res.text();
  const sid  = res.headers.get('mcp-session-id');
  console.log(`[mcp] POST ${method} → HTTP ${res.status} | sid: ${sid} | body: ${text.slice(0, 120)}`);
  if (!res.ok) throw new Error(`MCP ${method} HTTP ${res.status}: ${text.slice(0, 200)}`);
  if (!text.trim()) return { id, result: null, sessionId: sid };
  let data;
  try { data = JSON.parse(text); } catch { data = parseSseLine(text.split('\n').find(l => l.startsWith('data: ')) ?? ''); }
  if (data?.error) throw new Error(`MCP ${method} error: ${JSON.stringify(data.error)}`);
  return { id, result: data?.result ?? null, sessionId: sid };
}

async function* openSseStream(sfAccessToken, sessionId) {
  const res = await fetch(SF_MCP_URL, {
    method: 'GET',
    headers: { 'Authorization': `Bearer ${sfAccessToken}`, 'Accept': 'text/event-stream', 'Mcp-Session-Id': sessionId },
  });
  console.log(`[mcp] GET SSE → HTTP ${res.status}`);
  if (!res.ok || !res.body) throw new Error(`MCP SSE open failed: HTTP ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const msg = parseSseLine(line.trim());
        if (msg) yield msg;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

async function mcpRequest(method, params, sfAccessToken, sessionId, sseIter) {
  const { id, result: inlineResult, sessionId: sid } = await mcpPost(method, params, sfAccessToken, sessionId);
  if (inlineResult !== null) return { result: inlineResult, sessionId: sid };
  const deadline = Date.now() + 30_000;
  for await (const msg of sseIter) {
    if (msg.id === id) {
      if (msg.error) throw new Error(`MCP ${method} error: ${JSON.stringify(msg.error)}`);
      return { result: msg.result ?? null, sessionId: sid };
    }
    if (Date.now() > deadline) throw new Error(`MCP ${method} timed out`);
  }
  throw new Error(`MCP ${method} SSE stream ended before response`);
}

let _cachedToolDefs = null;

async function getMcpSession(sfAccessToken) {
  const { sessionId } = await mcpPost('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'sfagent', version: '1.0' },
  }, sfAccessToken, null);
  console.log(`[mcp] session: ${sessionId}`);
  const sseIter = openSseStream(sfAccessToken, sessionId);
  await mcpPost('notifications/initialized', undefined, sfAccessToken, sessionId);
  if (!_cachedToolDefs) {
    const { result } = await mcpRequest('tools/list', {}, sfAccessToken, sessionId, sseIter);
    _cachedToolDefs = result?.tools ?? [];
    console.log(`[mcp] cached ${_cachedToolDefs.length} tools: ${_cachedToolDefs.map(t => t.name).join(', ')}`);
  }
  return { tools: _cachedToolDefs, sessionId, sseIter };
}

async function runToolCall(name, args, sfAccessToken, sessionId, sseIter) {
  const { result } = await mcpRequest('tools/call', { name, arguments: args }, sfAccessToken, sessionId, sseIter);
  if (result?.content) return result.content.map(c => c.text ?? JSON.stringify(c)).join('\n');
  return JSON.stringify(result ?? {});
}

// ── JSON-mode tool loop ────────────────────────────────────────────────────
//
// Groq's native function-calling API fails with llama models because they
// generate <function=...> tokens that Groq's parser can't always handle.
// Instead we use JSON mode: the system prompt describes all tools and asks
// the model to respond with {"action":"tool_call",...} or {"action":"final_answer",...}.
// We parse this ourselves, execute tool calls against MCP, and loop.

function buildToolsSystemPrompt(sfUserId, mcpTools) {
  const toolDocs = mcpTools.map(t => {
    const props = t.inputSchema?.properties ?? {};
    const params = Object.entries(props)
      .map(([k, v]) => `  - ${k} (${v.type ?? 'string'}): ${v.description ?? ''}`)
      .join('\n');
    return `### ${t.name}\n${t.description ?? ''}\nParameters:\n${params || '  (none)'}`;
  }).join('\n\n');

  const identityGuidance = sfUserId
    ? `Authenticated Salesforce User ID: ${sfUserId}
- When the user says "my cases" or "assigned to me", filter by OwnerId = '${sfUserId}' in SOQL.`
    : 'No authenticated Salesforce user is available.';

  return `You are a helpful customer support assistant embedded in a website chat widget.
You can answer general questions and look up Salesforce case/account data via the tools below.

${identityGuidance}

Guidelines:
- Always use a tool to fetch real Salesforce data — never invent record details.
- Format responses clearly using markdown: bold labels, bullet points, tables where appropriate.
- Keep responses conversational, concise, and customer-friendly.
- If the customer asks about a case/order/account and you lack identifiers, ask one clarifying question before offering handoff.

## Available Tools
${toolDocs}

## Response Format (STRICT — no other format allowed)
You MUST respond with exactly ONE of these three JSON objects:

To call a tool:
{"action":"tool_call","tool":"<tool_name>","arguments":{<key>:<value>,...}}

To give a final answer (after you have all the data you need):
{"action":"final_answer","text":"<your markdown response>"}

When the available tools cannot find the requested information, a tool fails repeatedly,
or the request needs a human support representative:
{"action":"handoff_offer","text":"<brief explanation and a question asking whether the user wants a live agent>","reason":"<short internal reason>"}

Important:
- NEVER include any text outside the JSON object.
- After receiving a tool result, call another tool OR give your final_answer.
- Use handoff_offer only after making a reasonable attempt with the available tools. Do not invent an answer.
- Keep handoff_offer text concise and do not claim that a transfer has already started.
- Use soqlQuery with parameter "q" for SOQL queries.`;
}

// ── Conversation session store ─────────────────────────────────────────────

const sessions = new Map();

const GENERIC_SYSTEM_PROMPT = `You are a helpful general-purpose support assistant in a website chat widget.

Use the full conversation context to decide whether to answer or transfer.

ANSWER normally when the user asks:
- Any general knowledge or product question.
- A conceptual or how-to question about Salesforce, cases, tickets, CRM, or customer support.
- A question that merely contains words such as "case", "ticket", or "Salesforce" but does not require access to a real customer record.

TRANSFER only when the user needs a human to access or act on their actual Salesforce data, such as:
- The status, owner, details, history, or resolution of their specific case or ticket.
- A supplied Salesforce case/ticket number.
- A follow-up whose earlier conversation context clearly established that they mean their own Salesforce case.

The user must be asking a question or requesting an action that requires record access. A statement that they opened or have a case is not enough by itself; acknowledge it and wait for their question.

Do not transfer merely because Salesforce is mentioned. For example:
- "What is a Salesforce case?" -> answer.
- "How do I create a case in Salesforce?" -> answer.
- "What does case status mean?" -> answer.
- "I opened a Salesforce case yesterday." -> answer with a brief acknowledgement; do not transfer yet.
- "What is the status of my case?" -> transfer.
- "Check Salesforce case 00012345" -> transfer.

You have no access to Salesforce or customer records. For a transfer request, do not request identifiers and do not invent details; state that you are connecting the user with a live Salesforce support agent.

Respond with exactly one JSON object:
{"action":"final_answer","text":"<answer>"}
or
{"action":"handoff_offer","text":"<brief explanation that a live agent connection is starting>","reason":"Case-related information requires a Salesforce agent"}

Never include text outside the JSON object.`;

function isClearlySpecificCaseRequest(message) {
  const text = String(message).toLowerCase();
  return /\b(my|our)\s+(salesforce\s+)?(case|ticket)\b/.test(text)
    || /\b(status|update|details?|owner|history|resolution)\s+(of|for|on)\s+(my|our)\s+(case|ticket)\b/.test(text)
    || /\b(case|ticket)(?:\s*(?:number|id))?\s*[:#-]?\s*\d{4,}\b/.test(text);
}

// ── Main export ────────────────────────────────────────────────────────────

export async function chat(sessionId, userMessage, sfAccessToken, _sfInstanceUrl, sfUserId) {
  if (!sessions.has(sessionId)) sessions.set(sessionId, []);
  const history = sessions.get(sessionId);
  history.push({ role: 'user', content: userMessage });

  // Anonymous visitors use the LLM only for generic questions. Specific case
  // requests never reach Salesforce through the integration user; they are
  // routed to the existing live-agent handoff flow.
  if (!sfAccessToken) {
    // Only bypass the contextual model for unmistakably record-specific text.
    // Ambiguous uses of "case", "ticket", or "Salesforce" are classified by
    // the model using the complete conversation history below.
    if (isClearlySpecificCaseRequest(userMessage)) {
      const result = {
        type: 'handoff_offer',
        text: 'Case information is handled securely by Salesforce support. I’m connecting you with a live agent in this chat.',
        reason: 'Case-related information requires a Salesforce agent',
      };
      history.push({ role: 'assistant', content: JSON.stringify({
        action: 'handoff_offer',
        text: result.text,
        reason: result.reason,
      }) });
      return result;
    }

    const response = await client.chat.completions.create({
      model: MODEL,
      max_tokens: 2048,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: GENERIC_SYSTEM_PROMPT },
        ...history,
      ],
    });
    const raw = response.choices[0].message.content ?? '{}';
    let parsed;
    try { parsed = JSON.parse(raw); } catch {
      history.push({ role: 'assistant', content: raw });
      return { type: 'answer', text: raw.trim() };
    }
    history.push({ role: 'assistant', content: raw });
    if (parsed.action === 'handoff_offer') {
      return {
        type: 'handoff_offer',
        text: (parsed.text ?? 'Would you like to talk to a live support agent?').trim(),
        reason: (parsed.reason ?? 'Case-related request').trim(),
      };
    }
    return { type: 'answer', text: (parsed.text ?? raw).trim() };
  }

  const { tools: mcpTools, sessionId: mcpSid, sseIter } = await getMcpSession(sfAccessToken);
  const systemContent = buildToolsSystemPrompt(sfUserId, mcpTools);

  for (let i = 0; i < 10; i++) {
    const response = await client.chat.completions.create({
      model: MODEL,
      max_tokens: 4096,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemContent },
        ...history,
      ],
    });

    const raw = response.choices[0].message.content ?? '{}';
    console.log(`[groq] turn ${i} raw: ${raw.slice(0, 200)}`);

    let parsed;
    try { parsed = JSON.parse(raw); } catch {
      // Model returned non-JSON despite json_object mode — treat as final answer.
      history.push({ role: 'assistant', content: raw });
      return { type: 'answer', text: raw.trim() };
    }

    if (parsed.action === 'final_answer') {
      history.push({ role: 'assistant', content: raw });
      return { type: 'answer', text: (parsed.text ?? raw).trim() };
    }

    if (parsed.action === 'handoff_offer') {
      history.push({ role: 'assistant', content: raw });
      return {
        type: 'handoff_offer',
        text: (parsed.text ?? 'I could not find a reliable answer. Would you like to talk to a support agent?').trim(),
        reason: (parsed.reason ?? 'Unable to answer with available Salesforce data').trim(),
      };
    }

    if (parsed.action === 'tool_call' && parsed.tool) {
      const toolName = parsed.tool;
      const toolArgs = parsed.arguments ?? {};
      console.log(`[groq] calling tool: ${toolName}`, JSON.stringify(toolArgs));

      let toolResult;
      try {
        toolResult = await runToolCall(toolName, toolArgs, sfAccessToken, mcpSid, sseIter);
      } catch (err) {
        toolResult = `Error calling ${toolName}: ${err.message}`;
      }
      console.log(`[groq] tool result: ${toolResult.slice(0, 200)}`);

      // Feed tool result back as a user message so the model can continue.
      history.push({ role: 'assistant', content: raw });
      history.push({ role: 'user', content: `Tool result for ${toolName}:\n${toolResult}` });
      continue;
    }

    // Unexpected format — return whatever we got.
    history.push({ role: 'assistant', content: raw });
    return { type: 'answer', text: (parsed.text ?? raw).trim() };
  }

  return {
    type: 'handoff_offer',
    text: 'I could not complete that request with the available Salesforce data. Would you like to talk to a support agent?',
    reason: 'Maximum tool iterations reached',
  };
}

export function clearSession(sessionId) {
  sessions.delete(sessionId);
}
