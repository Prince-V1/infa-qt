/**
 * Returns the full API endpoint URL.
 * - On Vercel with BACKEND_API_URL rewrite proxy configured (recommended): uses same-origin `/api/...`.
 * - If NEXT_PUBLIC_API_URL is explicitly set for direct browser calls: uses `<origin>/api/...`.
 */
export function apiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const base = process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, '');
  if (!base) return normalized;
  return `${base}${normalized}`;
}
