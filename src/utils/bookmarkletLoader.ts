/**
 * Builds the ultra-compact (< 250 chars) Chrome bookmarklet mini-loader
 * that dynamically injects `${origin}/bookmarklet.js?t=<timestamp>`.
 */
export function buildBookmarkletMiniLoader(explicitOrigin?: string): string {
  const rawOrigin =
    typeof explicitOrigin === 'string' && /^https?:\/\//i.test(explicitOrigin.trim())
      ? explicitOrigin.trim().replace(/\/+$/, '')
      : typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin)
        ? window.location.origin.replace(/\/+$/, '')
        : '';

  return `javascript:(()=>{var d=document,s=d.createElement('script');s.src='${rawOrigin}/bookmarklet.js?t='+Date.now();s.onerror=()=>alert('CSP engeli: HTML yapıştırın.');d.head.append(s)})();`;
}
