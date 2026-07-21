import { randomUUID } from 'crypto';

const SCRT_URL = (process.env.SF_MIAW_SCRT_URL || '').replace(/\/$/, '');
const ORG_ID = process.env.SF_MIAW_ORG_ID;
const DEVELOPER_NAME = process.env.SF_MIAW_DEVELOPER_NAME;

/** @type {Map<string, AgentSession>} */
const sessions = new Map();

/**
 * @typedef {object} AgentSession
 * @property {string} accessToken
 * @property {string} conversationId
 * @property {string|null} lastEventId
 * @property {boolean} isNewMessagingSession
 * @property {AbortController|null} streamController
 * @property {Set<import('express').Response>} clients
 * @property {boolean} started
 */

function requireConfig() {
  if (!SCRT_URL || !ORG_ID || !DEVELOPER_NAME) {
    throw new Error(
      'MIAW Custom Client is not configured. Set SF_MIAW_SCRT_URL, SF_MIAW_ORG_ID, and SF_MIAW_DEVELOPER_NAME.',
    );
  }
}

function uuid() {
  return randomUUID().toLowerCase();
}

async function scrtJson(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${SCRT_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }

  if (!res.ok) {
    const detail = data?.message || data?.error || data?.raw || text || res.statusText;
    throw new Error(`MIAW ${method} ${path} → HTTP ${res.status}: ${detail}`);
  }
  return data;
}

async function mintAccessToken() {
  requireConfig();
  const data = await scrtJson('/iamessage/api/v2/authorization/unauthenticated/access-token', {
    method: 'POST',
    body: {
      orgId: ORG_ID,
      esDeveloperName: DEVELOPER_NAME,
      capabilitiesVersion: '1',
      platform: 'Web',
    },
  });

  if (!data?.accessToken) throw new Error('MIAW access token response did not include accessToken.');
  return {
    accessToken: data.accessToken,
    lastEventId: data.lastEventId ?? null,
  };
}

async function createConversation(accessToken, conversationId) {
  return scrtJson('/iamessage/api/v2/conversation', {
    method: 'POST',
    token: accessToken,
    body: {
      conversationId,
      esDeveloperName: DEVELOPER_NAME,
    },
  });
}

function writeSse(res, event) {
  if (res.writableEnded) return;
  if (event.id) res.write(`id: ${event.id}\n`);
  if (event.event) res.write(`event: ${event.event}\n`);
  res.write(`data: ${JSON.stringify(event.data)}\n\n`);
}

function broadcast(session, event) {
  for (const client of session.clients) {
    try { writeSse(client, event); }
    catch { session.clients.delete(client); }
  }
}

function parseMaybeJson(value) {
  if (value == null) return null;
  if (typeof value === 'object') return value;
  if (typeof value !== 'string') return null;
  try { return JSON.parse(value); } catch { return null; }
}

function getConversationEntry(payload) {
  if (!payload || typeof payload !== 'object') return null;
  return payload.conversationEntry || payload.conversationEntries?.[0] || payload;
}

function getEntryPayload(entry) {
  if (!entry) return null;
  return parseMaybeJson(entry.entryPayload) || entry.entryPayload || entry;
}

function extractAgentText(payload) {
  const entry = getConversationEntry(payload);
  const entryPayload = getEntryPayload(entry);

  const candidates = [
    entryPayload?.abstractMessage?.staticContent?.text,
    entryPayload?.staticContent?.text,
    entry?.abstractMessage?.staticContent?.text,
    entry?.staticContent?.text,
    payload?.abstractMessage?.staticContent?.text,
    payload?.staticContent?.text,
    payload?.message?.staticContent?.text,
    payload?.text,
  ];

  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}

function senderRole(payload) {
  const entry = getConversationEntry(payload);
  const role = entry?.sender?.role
    || payload?.sender?.role
    || payload?.participant?.role
    || '';
  return String(role).toLowerCase().replace(/[\s_-]+/g, '');
}

function isEndUserRole(role) {
  return role === 'enduser' || role === 'user' || role === 'customer';
}

function isAgentLikeRole(role) {
  return !role
    || role === 'agent'
    || role === 'system'
    || role === 'chatbot'
    || role === 'bot'
    || role === 'router'
    || role === 'automatedprocess';
}

function broadcastStatus(session, eventId, status, data = {}) {
  broadcast(session, {
    id: eventId,
    event: 'agent_status',
    data: { status, ...data },
  });
}

function handleScrtEvent(session, eventName, eventId, rawData) {
  if (eventId) session.lastEventId = eventId;

  let payload = parseMaybeJson(rawData) ?? rawData;
  const entry = getConversationEntry(payload);
  const entryType = entry?.entryType || getEntryPayload(entry)?.entryType || '';
  const role = senderRole(payload);
  const text = extractAgentText(payload);

  console.log(
    `[miaw] event=${eventName || '(none)'} entryType=${entryType || '(none)'} role=${role || '(none)'} text=${text ? text.slice(0, 80) : '(none)'}`,
  );

  if (/ParticipantChanged/i.test(entryType) || /PARTICIPANT_CHANGED/i.test(eventName || '')) {
    const changes = Array.isArray(getEntryPayload(entry)?.entries)
      ? getEntryPayload(entry).entries
      : [];

    for (const change of changes) {
      const participantRole = String(change?.participant?.role || '')
        .toLowerCase()
        .replace(/[\s_-]+/g, '');
      if (!['agent', 'chatbot', 'bot'].includes(participantRole)) continue;

      const joined = String(change.operation || '').toLowerCase() === 'add';
      broadcastStatus(session, eventId, joined ? 'agent_joined' : 'agent_left', {
        agentName: change.displayName || (participantRole === 'agent' ? 'Support agent' : 'Support bot'),
        participantRole,
      });
    }
    return;
  }

  if (/RoutingResult/i.test(entryType) || /ROUTING_RESULT/i.test(eventName || '')) {
    const routing = getEntryPayload(entry) || {};
    const errors = Array.isArray(routing.errorMessages) ? routing.errorMessages.filter(Boolean) : [];
    const failed = (routing.failureType && routing.failureType !== 'None')
      || routing.failureReason
      || errors.length;

    if (failed) {
      broadcastStatus(session, eventId, 'routing_failed', {
        reason: routing.failureReason || errors.join(', ') || routing.failureType,
      });
    } else {
      const waitSeconds = routing.estimatedWaitTime?.estimatedWaitTimeInSeconds;
      broadcastStatus(session, eventId, 'waiting_for_agent', {
        estimatedWaitSeconds: Number.isFinite(waitSeconds) && waitSeconds >= 0
          ? waitSeconds
          : null,
      });
    }
    return;
  }

  if (/TypingStartedIndicator/i.test(entryType) && role === 'agent') {
    broadcastStatus(session, eventId, 'agent_typing');
    return;
  }

  if (/TypingStoppedIndicator/i.test(entryType) && role === 'agent') {
    broadcastStatus(session, eventId, 'agent_typing_stopped');
    return;
  }

  if (/SessionStatusChanged/i.test(entryType)) {
    const statusPayload = getEntryPayload(entry) || {};
    const sessionStatus = String(
      statusPayload.status || statusPayload.sessionStatus || statusPayload.messagingSessionStatus || '',
    ).toLowerCase();
    if (['ended', 'closed', 'inactive'].includes(sessionStatus)) {
      broadcastStatus(session, eventId, 'ended');
      return;
    }
  }

  // Agent/bot/system text messages → chat bubbles
  if (text && isAgentLikeRole(role) && !isEndUserRole(role)) {
    broadcast(session, {
      id: eventId,
      event: 'agent_message',
      data: {
        text,
        role: role || 'agent',
        rawEvent: eventName || null,
        entryType: entryType || null,
        displayName: entry?.senderDisplayName || null,
      },
    });
    return;
  }

  // Fallback: CONVERSATION_MESSAGE with extractable text and not from end user
  if (
    text
    && !isEndUserRole(role)
    && (/message/i.test(eventName || '') || /message/i.test(entryType || ''))
  ) {
    broadcast(session, {
      id: eventId,
      event: 'agent_message',
      data: {
        text,
        role: role || 'agent',
        rawEvent: eventName || null,
        entryType: entryType || null,
      },
    });
    return;
  }

  if (/routing|participant|session|typing|conversation|wait/i.test(`${eventName || ''} ${entryType || ''}`)) {
    broadcast(session, {
      id: eventId,
      event: 'agent_status',
      data: {
        status: eventName || entryType || 'update',
        text: text || null,
        role: role || null,
      },
    });
  }
}

async function openScrtStream(session) {
  if (session.streamController) {
    session.streamController.abort();
    session.streamController = null;
  }

  const controller = new AbortController();
  session.streamController = controller;

  const headers = {
    Authorization: `Bearer ${session.accessToken}`,
    'X-Org-Id': ORG_ID,
    Accept: 'text/event-stream, */*',
  };
  if (session.lastEventId) headers['Last-Event-ID'] = session.lastEventId;

  const res = await fetch(`${SCRT_URL}/eventrouter/v1/sse`, {
    method: 'GET',
    headers,
    signal: controller.signal,
  });

  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => '');
    throw new Error(`MIAW SSE open failed: HTTP ${res.status} ${body.slice(0, 200)}`);
  }

  console.log(`[miaw] SSE connected for conversation ${session.conversationId}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let eventName = null;
  let eventId = null;
  let dataLines = [];

  const flush = () => {
    if (!dataLines.length) {
      eventName = null;
      eventId = null;
      return;
    }
    handleScrtEvent(session, eventName, eventId, dataLines.join('\n'));
    eventName = null;
    eventId = null;
    dataLines = [];
  };

  (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? '';

        for (const line of lines) {
          if (!line) { flush(); continue; }
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('id:')) eventId = line.slice(3).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('[miaw] SSE error', err.message);
        broadcast(session, {
          event: 'agent_error',
          data: { error: err.message },
        });
      }
    } finally {
      flush();
      if (session.streamController === controller) session.streamController = null;
    }
  })();
}

export async function startAgentSession(sessionId) {
  requireConfig();
  await endAgentSession(sessionId);

  const { accessToken, lastEventId } = await mintAccessToken();
  const conversationId = uuid();
  await createConversation(accessToken, conversationId);

  /** @type {AgentSession} */
  const session = {
    accessToken,
    conversationId,
    lastEventId,
    isNewMessagingSession: true,
    streamController: null,
    clients: new Set(),
    started: true,
  };
  sessions.set(sessionId, session);

  // Open SCRT stream early so first agent/bot replies are not missed.
  openScrtStream(session).catch((err) => {
    console.error('[miaw] failed to open SSE', err.message);
  });

  return { conversationId };
}

export function attachAgentEventClient(sessionId, res) {
  const session = sessions.get(sessionId);
  if (!session) throw new Error('No active agent session. Start handoff first.');

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  writeSse(res, {
    event: 'agent_status',
    data: { status: 'connected', conversationId: session.conversationId },
  });

  session.clients.add(res);

  if (!session.streamController) {
    openScrtStream(session).catch((err) => {
      writeSse(res, { event: 'agent_error', data: { error: err.message } });
    });
  }

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n');
  }, 15000);

  reqOnClose(res, () => {
    clearInterval(heartbeat);
    session.clients.delete(res);
  });
}

function reqOnClose(res, cb) {
  res.on('close', cb);
  res.on('error', cb);
}

export async function sendAgentMessage(sessionId, text) {
  const session = sessions.get(sessionId);
  if (!session) throw new Error('No active agent session. Start handoff first.');

  const messageId = uuid();
  const isNew = session.isNewMessagingSession;

  await scrtJson(`/iamessage/api/v2/conversation/${session.conversationId}/message`, {
    method: 'POST',
    token: session.accessToken,
    body: {
      message: {
        inReplyToMessageId: '',
        id: messageId,
        messageType: 'StaticContentMessage',
        staticContent: {
          formatType: 'Text',
          text,
        },
      },
      esDeveloperName: DEVELOPER_NAME,
      isNewMessagingSession: isNew,
      routingAttributes: {},
      language: 'en',
    },
  });

  session.isNewMessagingSession = false;
  return { messageId, conversationId: session.conversationId };
}

export async function endAgentSession(sessionId) {
  const session = sessions.get(sessionId);
  if (!session) return;

  session.streamController?.abort();
  for (const client of session.clients) {
    try {
      writeSse(client, { event: 'agent_status', data: { status: 'ended' } });
      client.end();
    } catch { /* ignore */ }
  }
  sessions.delete(sessionId);

  try {
    await scrtJson(`/iamessage/api/v2/conversation/${session.conversationId}?esDeveloperName=${encodeURIComponent(DEVELOPER_NAME)}`, {
      method: 'DELETE',
      token: session.accessToken,
    });
  } catch (err) {
    console.warn('[miaw] conversation close warning:', err.message);
  }
}

export function hasAgentSession(sessionId) {
  return sessions.has(sessionId);
}
