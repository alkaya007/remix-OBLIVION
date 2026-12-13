export interface ShareTargetResolution {
  sharedUrl: string | null;
  hadShareParams: boolean;
  rejectedInvalidShare: boolean;
}

const SHARE_PARAM_KEYS = ['share-url', 'share-text', 'share-title'] as const;

export function validateShareHttpUrl(rawCandidate: string): string | null {
  const trimmed = rawCandidate.trim();
  if (!trimmed || trimmed.length > 2048) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password || !parsed.hostname) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function extractHttpUrlFromText(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s<>"']+/i);
  if (!match?.[0]) return null;
  // Trim trailing punctuation commonly attached when sharing text snippets
  const cleaned = match[0].replace(/[),.;!?]+$/, '');
  return validateShareHttpUrl(cleaned);
}

export function consumeShareTargetFromLocation(): ShareTargetResolution {
  if (typeof window === 'undefined') {
    return { sharedUrl: null, hadShareParams: false, rejectedInvalidShare: false };
  }

  const currentUrl = new URL(window.location.href);
  const hasAnyParam = SHARE_PARAM_KEYS.some((key) => currentUrl.searchParams.has(key));
  if (!hasAnyParam) {
    return { sharedUrl: null, hadShareParams: false, rejectedInvalidShare: false };
  }

  const rawUrl = currentUrl.searchParams.get('share-url') || '';
  const rawText = currentUrl.searchParams.get('share-text') || '';
  const rawTitle = currentUrl.searchParams.get('share-title') || '';

  for (const key of SHARE_PARAM_KEYS) {
    currentUrl.searchParams.delete(key);
  }

  const cleanRelativeUrl = `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}` || '/';
  try {
    window.history.replaceState(window.history.state, '', cleanRelativeUrl);
  } catch {
    // Ignore history replace failures in restricted contexts
  }

  const validatedDirect = validateShareHttpUrl(rawUrl);
  const validated =
    validatedDirect ||
    extractHttpUrlFromText(rawText) ||
    extractHttpUrlFromText(rawTitle);

  return {
    sharedUrl: validated,
    hadShareParams: true,
    rejectedInvalidShare: !validated
  };
}
