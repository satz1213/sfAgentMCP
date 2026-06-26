export default function LoginScreen({ onLogin, loading, error }) {
  return (
    <div className="login-screen">
      <div className="login-card">
        <span className="logo" style={{ fontSize: '3rem' }}>☁️</span>
        <h1>SF Agent</h1>
        <p>Connect your Salesforce org to get started.</p>
        {error && <p className="login-error">{error}</p>}
        <button className="btn-login" onClick={onLogin} disabled={loading}>
          {loading ? 'Redirecting…' : 'Log in with Salesforce'}
        </button>
      </div>
    </div>
  );
}
