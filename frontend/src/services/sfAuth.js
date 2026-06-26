// Salesforce: PKCE in auth request + client secret in token exchange
const SF_LOGIN_URL    = import.meta.env.VITE_SF_LOGIN_URL  || 'https://login.salesforce.com';
const SF_CLIENT_ID    = import.meta.env.VITE_SF_CLIENT_ID;
const SF_REDIRECT_URI = import.meta.env.VITE_SF_REDIRECT_URI || window.location.origin;

function generateVerifier() {
  const arr = new Uint8Array(64);
  crypto.getRandomValues(arr);
  return btoa(String.fromCharCode(...arr))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

async function generateChallenge(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

export async function startLogin() {
  const verifier = generateVerifier();
  const state    = generateVerifier().slice(0, 16);
  sessionStorage.setItem('sf_verifier', verifier);
  sessionStorage.setItem('sf_state',    state);

  const params = new URLSearchParams({
    response_type:         'code',
    client_id:             SF_CLIENT_ID,
    redirect_uri:          SF_REDIRECT_URI,
    scope:                 'api sfap_api mcp_api refresh_token',
    code_challenge:        await generateChallenge(verifier),
    code_challenge_method: 'S256',
    state,
  });

  window.location.href = `${SF_LOGIN_URL}/services/oauth2/authorize?${params}`;
}

export async function exchangeCode(code, state) {
  const storedState = sessionStorage.getItem('sf_state');
  const verifier    = sessionStorage.getItem('sf_verifier');
  sessionStorage.removeItem('sf_state');
  sessionStorage.removeItem('sf_verifier');

  if (state !== storedState) throw new Error('State mismatch — possible CSRF attempt.');

  const API_BASE = import.meta.env.VITE_API_URL || '';
  const res = await fetch(`${API_BASE}/api/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type:    'authorization_code',
      code,
      redirect_uri:  SF_REDIRECT_URI,
      code_verifier: verifier,
    }),
  });

  const data = await res.json();
  if (!res.ok) throw new Error(data.error_description || data.error || 'Token exchange failed');

  // SF identity URL: https://login.salesforce.com/id/{orgId}/{userId}
  const sfUserId = data.id?.split('/').pop() ?? null;

  return { accessToken: data.access_token, instanceUrl: data.instance_url, sfUserId };
}

export function saveAuth({ accessToken, instanceUrl, sfUserId }) {
  sessionStorage.setItem('sf_access_token', accessToken);
  if (instanceUrl) sessionStorage.setItem('sf_instance_url', instanceUrl);
  if (sfUserId)    sessionStorage.setItem('sf_user_id', sfUserId);
}

export function loadAuth() {
  const accessToken = sessionStorage.getItem('sf_access_token');
  const instanceUrl = sessionStorage.getItem('sf_instance_url');
  const sfUserId    = sessionStorage.getItem('sf_user_id');
  return accessToken ? { accessToken, instanceUrl, sfUserId } : null;
}

export function clearAuth() {
  sessionStorage.removeItem('sf_access_token');
  sessionStorage.removeItem('sf_instance_url');
  sessionStorage.removeItem('sf_user_id');
}
