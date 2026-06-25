export default function LoginScreen({ error, onLogin, loading }) {
  return (
    <div className="login-screen">
      <div className="login-card">
        <span className="login-logo">☁️</span>
        <h1 className="login-title">SF Agent</h1>
        <p className="login-subtitle">
          Your Salesforce case assistant. Ask about cases, accounts, and more in plain English.
        </p>

        {error && (
          <div className="login-error">
            {error}
          </div>
        )}

        <button className="btn-login" onClick={onLogin} disabled={loading}>
          {loading ? (
            <span className="send-spinner" style={{ width: 18, height: 18 }} />
          ) : (
            <>
              <svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18">
                <path d="M12 2C6.477 2 2 6.477 2 12s4.477 10 10 10 10-4.477 10-10S17.523 2 12 2zm0 18a8 8 0 110-16 8 8 0 010 16zm-1-11h2v6h-2zm0-4h2v2h-2z"/>
              </svg>
              Connect with Salesforce
            </>
          )}
        </button>

        <p className="login-hint">
          You'll be redirected to your Salesforce org to log in securely.
        </p>
      </div>
    </div>
  );
}
