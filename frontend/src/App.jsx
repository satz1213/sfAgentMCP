import { useState, useCallback, useEffect, useRef } from 'react';
import ChatWindow from './components/ChatWindow.jsx';
import InputBar from './components/InputBar.jsx';
import LoginScreen from './components/LoginScreen.jsx';
import { startLogin, exchangeCode, saveAuth, loadAuth, clearAuth } from './services/sfAuth.js';

const API_BASE   = import.meta.env.VITE_API_URL || '';
const SESSION_ID = `session_${Date.now()}_${Math.random().toString(36).slice(2)}`;

const WELCOME = {
  id: 'welcome',
  role: 'assistant',
  text: "Hi! I'm your Salesforce assistant. Ask me anything about your cases — for example:\n\n- *Show me case 00001234*\n- *What are the open cases for Acme Corp?*\n- *List all high-priority escalated cases*",
  ts: Date.now(),
};

export default function App() {
  const [sfAuth, setSfAuth]           = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [loginLoading, setLoginLoading] = useState(false);
  const [authError, setAuthError]     = useState(null);
  const [messages, setMessages]       = useState([WELCOME]);
  const [chatLoading, setChatLoading] = useState(false);
  const abortRef = useRef(null);

  useEffect(() => {
    const params    = new URLSearchParams(window.location.search);
    const code      = params.get('code');
    const state     = params.get('state');
    const errorParam = params.get('error');
    const errorDesc  = params.get('error_description');

    if (errorParam) {
      setAuthError(decodeURIComponent(errorDesc || errorParam));
      window.history.replaceState({}, '', '/');
      setAuthLoading(false);
      return;
    }

    if (code && state) {
      window.history.replaceState({}, '', '/');
      exchangeCode(code, state)
        .then((auth) => { saveAuth(auth); setSfAuth(auth); })
        .catch((err)  => setAuthError(err.message))
        .finally(()   => setAuthLoading(false));
      return;
    }

    const stored = loadAuth();
    if (stored) setSfAuth(stored);
    setAuthLoading(false);
  }, []);

  const handleLogin = async () => {
    setLoginLoading(true);
    setAuthError(null);
    try { await startLogin(); }
    catch (err) { setAuthError(err.message); setLoginLoading(false); }
  };

  const handleLogout = () => { clearAuth(); setSfAuth(null); setMessages([WELCOME]); };
  const handleClear  = () => setMessages([WELCOME]);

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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId:     SESSION_ID,
          message:       text,
          sfAccessToken: sfAuth.accessToken,
          sfInstanceUrl: sfAuth.instanceUrl,
          sfUserId:      sfAuth.sfUserId,
        }),
        signal: controller.signal,
      });

      const data = await res.json();

      const reply = res.ok ? data.reply : (data.error || 'An error occurred.');
      setMessages((prev) => [
        ...prev,
        { id: `a_${Date.now()}`, role: 'assistant', text: reply, ts: Date.now() },
      ]);
    } catch (err) {
      if (err.name !== 'AbortError') {
        setMessages((prev) => [
          ...prev,
          { id: `err_${Date.now()}`, role: 'assistant', text: 'Connection error. Please check your network.', ts: Date.now(), isError: true },
        ]);
      }
    } finally {
      setChatLoading(false);
      abortRef.current = null;
    }
  }, [sfAuth]);

  if (authLoading) {
    return (
      <div className="app" style={{ justifyContent: 'center', alignItems: 'center' }}>
        <span className="send-spinner" style={{ width: 32, height: 32, borderWidth: 3 }} />
      </div>
    );
  }

  if (!sfAuth) {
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
          <button className="btn-clear" onClick={handleLogout} style={{ marginLeft: '.5rem', opacity: .8 }}>Log out</button>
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
