/**
 * Validates and extracts a strict http/https origin using the URL parser.
 */
function resolveSafeHttpOrigin(candidate?: string): string {
  if (typeof candidate !== 'string') return '';
  const trimmed = candidate.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    const host = parsed.hostname;
    if (!/^(?:[a-z0-9.-]+|\[[0-9a-f:]+\])$/i.test(host)) {
      return '';
    }
    return parsed.origin;
  } catch {
    return '';
  }
}

/**
 * Builds the ultra-compact (< 250 chars) Chrome bookmarklet mini-loader
 * that dynamically injects `${origin}/bookmarklet.js?t=<timestamp>`.
 */
export function buildBookmarkletMiniLoader(explicitOrigin?: string): string {
  const safeOrigin =
    resolveSafeHttpOrigin(explicitOrigin) ||
    (typeof window !== 'undefined' ? resolveSafeHttpOrigin(window.location.origin) : '');

  const scriptUrlPrefix = JSON.stringify(`${safeOrigin}/bookmarklet.js?t=`);

  return `javascript:(()=>{var d=document,s=d.createElement('script');s.src=${scriptUrlPrefix}+Date.now();s.onerror=()=>alert('CSP engeli: HTML yapıştırın.');(d.head||d.documentElement).appendChild(s)})();`;
}
