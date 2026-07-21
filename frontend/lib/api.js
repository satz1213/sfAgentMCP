/** Public API base URL. Empty string uses same-origin /api rewrites. */
export function getApiBase() {
  return process.env.NEXT_PUBLIC_API_URL || '';
}
