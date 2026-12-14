/** One published, owner-private frontend may reach this machine's loopback app.
 * This is an origin allowlist, not a public tunnel or browser permission bypass.
 */
export const SITE_ORIGIN = 'https://mathsketch-lite-app-20261208.aurora-ray-3672.chatgpt.site';
export function bridgeTarget(url: URL): boolean {
  return url.protocol === 'http:' && !url.username && !url.password
    && ['127.0.0.1:8001', 'localhost:8001'].includes(url.host);
}
export function bridgeRoute(pathname: string, method: string): boolean {
  return method === 'GET' && pathname === '/api/health'
    || method === 'POST' && (pathname === '/api/generate' || /^\/api\/jobs\/[a-f0-9-]{36}\/feedback$/.test(pathname));
}
export function bridgeHeaders(request: Request): Headers {
  const headers = new Headers({
    'Access-Control-Allow-Origin': SITE_ORIGIN,
    'Vary': 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers, Access-Control-Request-Private-Network',
    'Cache-Control': 'no-store',
  });
  // Compatibility with browsers using the older PNA preflight. Modern LNA
  // still requires the browser's own user permission; this cannot grant it.
  if (request.method === 'OPTIONS') {
    headers.set('Access-Control-Allow-Methods', 'GET, POST');
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Accept');
    if (request.headers.get('Access-Control-Request-Private-Network') === 'true') headers.set('Access-Control-Allow-Private-Network', 'true');
  }
  return headers;
}
