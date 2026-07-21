export const PORT = Number(process.env.PORT) || 3001;
export const NODE_ENV = process.env.NODE_ENV || 'development';
export const isProduction = NODE_ENV === 'production';

function parseOrigins(raw) {
  if (!raw?.trim()) return ['http://localhost:3000'];
  return raw.split(',').map((value) => value.trim()).filter(Boolean);
}

export const corsOrigins = parseOrigins(process.env.FRONTEND_ORIGIN);

export function validateProductionEnv() {
  const required = [
  ['GROQ_API_KEY', process.env.GROQ_API_KEY],
  ['SF_MIAW_ORG_ID', process.env.SF_MIAW_ORG_ID],
  ['SF_MIAW_DEVELOPER_NAME', process.env.SF_MIAW_DEVELOPER_NAME],
  ['SF_MIAW_SCRT_URL', process.env.SF_MIAW_SCRT_URL],
  ['FRONTEND_ORIGIN', process.env.FRONTEND_ORIGIN],
  ];

  const missing = required
    .filter(([, value]) => !String(value || '').trim())
    .map(([key]) => key);

  if (missing.length) {
    throw new Error(`Missing required production env: ${missing.join(', ')}`);
  }
}
