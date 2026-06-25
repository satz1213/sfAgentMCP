import { useState, useCallback, useEffect, useRef } from 'react';
import ChatWindow from './components/ChatWindow.jsx';
import InputBar from './components/InputBar.jsx';
import LoginScreen from './components/LoginScreen.jsx';

// In dev, Vite proxy forwards to localhost:3001. In production, set VITE_API_URL to the backend URL.
const API_BASE = import.meta.env.VITE_API_URL || '';

const SESSION_ID = `session_${Date.now()}_${Math.random().toString(36).slice(2)}`;

const WELCOME = {
  id: 'welcome',
  role: 'assistant',
  text: "Hi! I'm your Salesforce assistant. Ask me anything about your cases — for example:\n\n- *Show me case 00001234*\n- *What are the open cases for Acme Corp?*\n- *List all high-priority escalated cases*",
  ts: Date.now(),
};

export default function App() {
  const [authToken, setAuthToken] = useState(null);
  const [authLoading, setAuthLoading] = useState(true); // true while checking stored token
  const [loginLoading, setLoginLoading] = useState(false);
  const [authError, setAuthError] = useState(null);

  const [messages, setMessages] = useState([WELCOME]);
  const [chatLoading, setChatLoading] = useState(false);
  const abortRef = useRef(null);

  // ── On mount: handle OAuth callback params or restore saved token ─────────
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const tokenFromUrl = params.get('auth');
    const errorFromUrl = params.get('auth_error');

    if (tokenFromUrl) {
      localStorage.setItem('sf_auth_token', tokenFromUrl);
      setAuthToken(tokenFromUrl);
      window.history.replaceState({}, '', '/');
      setAuthLoading(false);
      return;
    }

    if (errorFromUrl) {
      setAuthError(decodeURIComponent(errorFromUrl));
      window.history.replaceState({}, '', '/');
      setAuthLoading(false);
      return;
    }

    // Restore from localStorage and verify it's still valid
    const stored = localStorage.getItem('sf_auth_token');
    if (stored) {
      fetch(`${API_BASE}/auth/status`, { headers: { 'x-auth-token': stored } })
        .then((r) => r.json())
        .then(({ authenticated }) => {
          if (authenticated) {
            setAuthToken(stored);
          } else {
            localStorage.removeItem('sf_auth_token');
          }
        })
        .catch(() => {})
        .finally(() => setAuthLoading(false));
    } else {
      setAuthLoading(false);
    }
  }, []);

  // ── Login: redirect to Salesforce ─────────────────────────────────────────
  const handleLogin = async () => {
    setLoginLoading(true);
    setAuthError(null);
    try {
      const res = await fetch(`${API_BASE}/auth/login`);
      const { authUrl } = await res.json();
      window.location.href = authUrl;
    } catch {
      setAuthError('Could not reach the server. Is the backend running?');
      setLoginLoading(false);
    }
  };

  // ── Logout ────────────────────────────────────────────────────────────────
  const handleLogout = async () => {
    await fetch(`${API_BASE}/auth/logout`, {
      method: 'POST',
      headers: { 'x-auth-token': authToken },
    }).catch(() => {});
    localStorage.removeItem('sf_auth_token');
    setAuthToken(null);
    setMessages([WELCOME]);
  };

  // ── Clear conversation ────────────────────────────────────────────────────
  const handleClear = async () => {
    await fetch(`${API_BASE}/api/session/${SESSION_ID}`, {
      method: 'DELETE',
      headers: { 'x-auth-token': authToken },
    }).catch(() => {});
    setMessages([WELCOME]);
  };

  // ── Send message ──────────────────────────────────────────────────────────
  const sendMessage = useCallback(async (text) => {
    setMessages((prev) => [
      ...prev,
      { id: `u_${Date.now()}`, role: 'user', text, ts: Date.now() },
    ]);
    setChatLoading(true);

    try {
      const controller = new AbortController();
      abortRef.current = controller;

      const res = await fetch(`${API_BASE}/api/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-auth-token': authToken,
        },
        body: JSON.stringify({ sessionId: SESSION_ID, message: text }),
        signal: controller.signal,
      });

      const data = await res.json();

      if (res.status === 401) {
        // Session expired — force re-login
        localStorage.removeItem('sf_auth_token');
        setAuthToken(null);
        return;
      }

      const reply = res.ok ? data.reply : (data.error || 'An error occurred.');
      setMessages((prev) => [
        ...prev,
        { id: `a_${Date.now()}`, role: 'assistant', text: reply, ts: Date.now() },
      ]);
    } catch (err) {
      if (err.name !== 'AbortError') {
        setMessages((prev) => [
          ...prev,
          {
            id: `err_${Date.now()}`,
            role: 'assistant',
            text: 'Connection error. Please check the server is running.',
            ts: Date.now(),
            isError: true,
          },
        ]);
      }
    } finally {
      setChatLoading(false);
      abortRef.current = null;
    }
  }, [authToken]);

  // ── Render ────────────────────────────────────────────────────────────────
  if (authLoading) {
    return (
      <div className="app" style={{ justifyContent: 'center', alignItems: 'center' }}>
        <span className="send-spinner" style={{ width: 32, height: 32, borderWidth: 3 }} />
      </div>
    );
  }

  if (!authToken) {
    return <LoginScreen error={authError} onLogin={handleLogin} loading={loginLoading} />;
  }

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-header-left">
          <span className="logo">☁️</span>
          <h1>SF Agent</h1>
        </div>
        <div className="app-header-right">
          <button className="btn-clear" onClick={handleClear}>New chat</button>
          <button className="btn-clear" onClick={handleLogout} style={{ marginLeft: '.5rem', opacity: .8 }}>
            Log out
          </button>
        </div>
      </header>

      <main className="app-main">
        <ChatWindow messages={messages} loading={chatLoading} />
      </main>

      <footer className="app-footer">
        <InputBar onSend={sendMessage} disabled={chatLoading} />
      </footer>
    </div>
  );
}
