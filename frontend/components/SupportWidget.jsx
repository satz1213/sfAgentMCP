'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import ChatWindow from '@/components/ChatWindow';
import InputBar from '@/components/InputBar';
import { getApiBase } from '@/lib/api';

const SUGGESTED_QUESTIONS = [];

function agentStatusLabel(status) {
  const labels = {
    connected: 'Connecting to support…',
    waiting_for_agent: 'Waiting for an available agent…',
    agent_joined: 'Agent connected',
    agent_typing: 'Agent is typing…',
    agent_typing_stopped: 'Agent connected',
    agent_left: 'Agent left — finding another agent…',
    routing_failed: 'Unable to route to an agent',
    reconnecting: 'Reconnecting…',
    ended: 'Conversation ended',
  };
  return labels[status] || 'Live support session';
}

export default function SupportWidget() {
  const apiBase = getApiBase();
  const [sessionId] = useState(
    () => `session_${Date.now()}_${Math.random().toString(36).slice(2)}`,
  );
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState(() => [{
    id: 'welcome',
    role: 'assistant',
    text: "Hi! I'm your support assistant. Ask me any general question.",
    ts: Date.now(),
  }]);
  const [chatLoading, setChatLoading] = useState(false);
  const [handoffLoading, setHandoffLoading] = useState(false);
  const [agentMode, setAgentMode] = useState(false);
  const [agentStatus, setAgentStatus] = useState('');
  const [agentTyping, setAgentTyping] = useState(false);
  const abortRef = useRef(null);
  const eventSourceRef = useRef(null);

  const stopAgentStream = useCallback(() => {
    eventSourceRef.current?.close();
    eventSourceRef.current = null;
  }, []);

  const startAgentStream = useCallback(() => {
    stopAgentStream();
    const es = new EventSource(`${apiBase}/api/agent/events/${sessionId}`);
    eventSourceRef.current = es;

    es.addEventListener('agent_message', (evt) => {
      try {
        const data = JSON.parse(evt.data);
        if (!data?.text) return;
        setAgentStatus('agent_joined');
        setAgentTyping(false);
        setMessages((prev) => [
          ...prev,
          {
            id: `agent_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            role: 'agent',
            text: data.text,
            ts: Date.now(),
          },
        ]);
        setChatLoading(false);
      } catch { /* ignore malformed */ }
    });

    es.addEventListener('agent_status', (evt) => {
      try {
        const data = JSON.parse(evt.data);
        const status = String(data?.status || '');
        if (!status) return;
        setAgentStatus(status);

        if (status === 'agent_typing') {
          setAgentTyping(true);
          return;
        }
        if (status === 'agent_typing_stopped') {
          setAgentTyping(false);
          return;
        }

        let notice = '';
        let isError = false;
        let statusKey = status;

        if (status === 'agent_joined') {
          const name = data.agentName || 'A support agent';
          notice = `✓ **${name} has joined the conversation.** You can continue chatting here.`;
          statusKey = `${status}:${name}`;
        } else if (status === 'agent_left') {
          notice = `${data.agentName || 'The support agent'} left the conversation. Salesforce is looking for another available agent.`;
        } else if (status === 'waiting_for_agent' && Number.isFinite(data.estimatedWaitSeconds)) {
          const minutes = Math.max(1, Math.ceil(data.estimatedWaitSeconds / 60));
          notice = `You are in the support queue. Estimated wait: about ${minutes} minute${minutes === 1 ? '' : 's'}.`;
          statusKey = `${status}:${minutes}`;
        } else if (status === 'routing_failed') {
          notice = `Could not route this conversation to an agent${data.reason ? `: ${data.reason}` : '.'}`;
          isError = true;
        } else if (status === 'ended') {
          notice = 'The live support conversation has ended. You can keep chatting with the AI assistant.';
        }

        if (notice) {
          setMessages((prev) => {
            if (prev.some((message) => message.statusKey === statusKey)) return prev;
            return [
              ...prev,
              {
                id: `agent_status_${Date.now()}`,
                role: 'status',
                type: 'status',
                statusKey,
                text: notice,
                ts: Date.now(),
                isError,
              },
            ];
          });
        }

        if (status === 'ended') {
          setAgentMode(false);
          setAgentTyping(false);
        }
      } catch { /* ignore */ }
    });

    es.addEventListener('agent_error', (evt) => {
      try {
        const data = JSON.parse(evt.data);
        setMessages((prev) => [
          ...prev,
          {
            id: `agent_err_${Date.now()}`,
            role: 'assistant',
            text: `Agent connection issue: ${data.error || 'unknown error'}`,
            ts: Date.now(),
            isError: true,
          },
        ]);
      } catch { /* ignore */ }
      setChatLoading(false);
    });

    es.onerror = () => {
      setAgentStatus('reconnecting');
      setAgentTyping(false);
    };
  }, [apiBase, sessionId, stopAgentStream]);

  useEffect(() => () => {
    stopAgentStream();
    abortRef.current?.abort();
  }, [stopAgentStream]);

  const welcomeMessage = {
    id: 'welcome',
    role: 'assistant',
    text: "Hi! I'm your support assistant. Ask me any general question.",
    ts: Date.now(),
  };

  const handleClear = () => {
    abortRef.current?.abort();
    stopAgentStream();
    setAgentMode(false);
    setAgentStatus('');
    setAgentTyping(false);
    setMessages([welcomeMessage]);
    fetch(`${apiBase}/api/session/${sessionId}`, { method: 'DELETE' }).catch(() => {});
  };

  const sendToAgent = useCallback(async (text) => {
    setChatLoading(true);
    try {
      const res = await fetch(`${apiBase}/api/agent/message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, message: text }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to send message to agent.');
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `agent_send_err_${Date.now()}`,
          role: 'assistant',
          text: `Could not reach the support agent: ${err.message}`,
          ts: Date.now(),
          isError: true,
        },
      ]);
    } finally {
      setChatLoading(false);
    }
  }, [apiBase, sessionId]);

  const handleHandoff = useCallback(async () => {
    setHandoffLoading(true);
    try {
      const res = await fetch(`${apiBase}/api/agent/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to start agent session.');

      setAgentMode(true);
      setAgentStatus('waiting_for_agent');
      startAgentStream();

      setMessages((prev) => [
        ...prev,
        {
          id: `handoff_${Date.now()}`,
          role: 'status',
          type: 'status',
          statusKey: 'waiting_initial',
          text: 'Looking for an available support agent. We’ll notify you here as soon as someone joins.',
          ts: Date.now(),
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `handoff_error_${Date.now()}`,
          role: 'assistant',
          text: `I couldn't connect to live support: ${err.message}`,
          ts: Date.now(),
          isError: true,
        },
      ]);
    } finally {
      setHandoffLoading(false);
    }
  }, [apiBase, sessionId, startAgentStream]);

  const sendToAi = useCallback(async (text) => {
    setChatLoading(true);
    try {
      const controller = new AbortController();
      abortRef.current = controller;

      const res = await fetch(`${apiBase}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, message: text }),
        signal: controller.signal,
      });

      const data = await res.json();
      const reply = res.ok ? data.reply : (data.error || 'The assistant is unavailable.');
      setMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: res.ok
            ? reply
            : `${reply}\n\nWould you like me to connect you with a live support agent?`,
          type: res.ok
            ? (data.responseType === 'handoff_offer' ? 'handoff_started' : data.responseType)
            : 'handoff_offer',
          ts: Date.now(),
          isError: !res.ok,
        },
      ]);
      if (res.ok && data.responseType === 'handoff_offer') {
        await handleHandoff();
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        setMessages((prev) => [
          ...prev,
          {
            id: `err_${Date.now()}`,
            role: 'assistant',
            text: 'I could not reach the assistant. Would you like to try connecting with a live support agent?',
            type: 'handoff_offer',
            ts: Date.now(),
            isError: true,
          },
        ]);
      }
    } finally {
      setChatLoading(false);
      abortRef.current = null;
    }
  }, [apiBase, sessionId, handleHandoff]);

  const sendMessage = useCallback(async (text) => {
    const wantsHuman = /talk to (a )?(support |live )?agent|speak to (a )?human|live agent/i.test(text);

    setMessages((prev) => [
      ...prev,
      { id: `u_${Date.now()}`, role: 'user', text, ts: Date.now() },
    ]);

    if (agentMode) return sendToAgent(text);

    if (wantsHuman && !agentMode) {
      setMessages((prev) => [
        ...prev,
        {
          id: `handoff_prompt_${Date.now()}`,
          role: 'assistant',
          text: 'I can connect you with a live Salesforce support agent in this same chat. Would you like to continue?',
          type: 'handoff_offer',
          ts: Date.now(),
        },
      ]);
      return;
    }

    return sendToAi(text);
  }, [agentMode, sendToAgent, sendToAi]);

  return (
    <div className="app-shell">
      <div className="demo-page">
        <header className="demo-nav">
          <span className="demo-logo">Acme Cloud</span>
          <nav>
            <a href="#features">Features</a>
            <a href="#pricing">Pricing</a>
            <a href="#help">Help</a>
          </nav>
        </header>
        <section className="demo-hero">
          <p className="demo-eyebrow">YOUR APPLICATION</p>
          <h1>Welcome to your product experience</h1>
          <p>
            This page represents your website or app. The support assistant lives in the corner —
            customers can open it anytime without logging into Salesforce.
          </p>
        </section>
      </div>

      <div className={`chat-launcher ${open ? 'open' : ''}`}>
        {!open && (
          <button
            type="button"
            className="chat-fab"
            onClick={() => setOpen(true)}
            aria-label="Open support chat"
          >
            <span className="chat-fab-icon">AI</span>
            <span className="chat-fab-label">Need help?</span>
          </button>
        )}

        {open && (
          <section className="chat-widget" role="dialog" aria-label="Support assistant">
            <header className="widget-header">
              <div className="assistant-identity">
                <span className={`assistant-avatar ${agentMode ? 'agent' : ''}`}>
                  {agentMode ? 'AG' : 'AI'}
                </span>
                <div>
                  <strong>{agentMode ? 'Live Support' : 'Support Assistant'}</strong>
                  <small>
                    <i /> {agentMode ? agentStatusLabel(agentStatus) : 'Online · no login needed'}
                  </small>
                </div>
              </div>
              <div className="widget-actions">
                <button type="button" className="widget-icon-btn" onClick={handleClear} title="New chat">
                  New
                </button>
                <button type="button" className="widget-icon-btn" onClick={() => setOpen(false)} title="Minimize">
                  −
                </button>
              </div>
            </header>

            {!agentMode && messages.length <= 2 && SUGGESTED_QUESTIONS.length > 0 && (
              <div className="widget-suggestions">
                {SUGGESTED_QUESTIONS.map((question) => (
                  <button
                    key={question}
                    type="button"
                    onClick={() => sendMessage(question)}
                    disabled={chatLoading || handoffLoading}
                  >
                    {question}
                  </button>
                ))}
              </div>
            )}

            <div className="widget-body">
              <ChatWindow
                messages={messages}
                loading={chatLoading || agentTyping}
                loadingRole={agentTyping ? 'agent' : 'assistant'}
                onHandoff={handleHandoff}
                handoffLoading={handoffLoading}
              />
            </div>

            <footer className="widget-footer">
              <InputBar
                onSend={sendMessage}
                disabled={(chatLoading && !agentMode) || handoffLoading}
                placeholder={agentMode
                  ? 'Message the support agent…'
                  : 'Ask a question…'}
              />
            </footer>
          </section>
        )}
      </div>
    </div>
  );
}
