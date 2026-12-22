import {
  applyServerKeyEvents,
  getReadyLocalKeysForRequest,
  hasConfiguredLocalKeys,
  type ServerKeyEvent
} from '../services/localKeyPool';

let inMemoryAccessPin = '';
let cachedPinRequired: boolean | null = null;

type PinPromptListener = (open: boolean) => void;
const listeners = new Set<PinPromptListener>();
let pendingResolvers: Array<(granted: boolean) => void> = [];
let promptActive = false;

export function getSessionAccessPin(): string {
  return inMemoryAccessPin;
}

export function setSessionAccessPin(pin: string): void {
  inMemoryAccessPin = pin.trim();
}

export function subscribeAccessPinPrompt(listener: PinPromptListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emitPrompt(open: boolean): void {
  promptActive = open;
  listeners.forEach((fn) => {
    try {
      fn(open);
    } catch {
      // Ignore subscriber error
    }
  });
}

export function resolveAccessPinPrompt(granted: boolean): void {
  emitPrompt(false);
  const waiters = pendingResolvers;
  pendingResolvers = [];
  waiters.forEach((resolve) => resolve(granted));
}

export function requestAccessPinPrompt(): Promise<boolean> {
  if (!promptActive) {
    emitPrompt(true);
  }
  return new Promise((resolve) => {
    pendingResolvers.push(resolve);
  });
}

function isGeminiAiEndpoint(input?: RequestInfo | URL | string): boolean {
  if (!input) return false;
  const rawUrl =
    typeof input === 'string'
      ? input
      : input instanceof URL
      ? input.pathname
      : input.url;
  if (
    rawUrl.includes('/api/tts/free') ||
    rawUrl.includes('/api/v2/translate/instant') ||
    rawUrl.includes('/api/summary/status')
  ) {
    return false;
  }
  return (
    rawUrl.includes('/api/v2/translate/') ||
    rawUrl.includes('/api/summary/') ||
    rawUrl.includes('/api/tts')
  );
}

export function buildApiHeaders(
  extra?: HeadersInit,
  requestTarget?: RequestInfo | URL | string
): Headers {
  const headers = new Headers(extra);
  if (inMemoryAccessPin) {
    headers.set('X-Oblivion-Pin', inMemoryAccessPin);
  }
  if (isGeminiAiEndpoint(requestTarget)) {
    const readyKeys = getReadyLocalKeysForRequest();
    if (readyKeys.length > 0 && !headers.has('X-Gemini-Api-Keys')) {
      headers.set('X-Gemini-Api-Keys', readyKeys.join(','));
    }
    if (hasConfiguredLocalKeys()) {
      headers.set('X-Oblivion-Has-Local-Keys', '1');
    }
  }
  return headers;
}

export async function checkServerPinStatus(): Promise<{
  pinRequired: boolean;
  authorized: boolean;
}> {
  try {
    const res = await fetch('/api/auth/status', {
      headers: buildApiHeaders()
    });
    if (!res.ok) return { pinRequired: false, authorized: true };
    const data = (await res.json()) as { pinRequired?: boolean; authorized?: boolean };
    cachedPinRequired = Boolean(data.pinRequired);
    return {
      pinRequired: Boolean(data.pinRequired),
      authorized: data.authorized !== false
    };
  } catch {
    return { pinRequired: false, authorized: true };
  }
}

export function isServerPinKnownRequired(): boolean {
  return Boolean(cachedPinRequired);
}

export async function verifyServerPin(pin: string): Promise<{
  ok: boolean;
  error?: string;
}> {
  const trimmed = pin.trim();
  if (!trimmed) {
    return { ok: false, error: 'Lütfen erişim anahtarını veya PIN kodunu girin.' };
  }
  try {
    const res = await fetch('/api/auth/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: trimmed })
    });
    const data = (await res.json().catch(() => ({}))) as {
      authorized?: boolean;
      error?: string;
    };
    if (!res.ok || !data.authorized) {
      return { ok: false, error: data.error || 'Erişim anahtarı veya PIN geçersiz.' };
    }
    setSessionAccessPin(trimmed);
    cachedPinRequired = true;
    return { ok: true };
  } catch {
    return { ok: false, error: 'Sunucuyla bağlantı kurulamadı.' };
  }
}

function processServerKeyEventsHeader(sentKeys: string[], res: Response): void {
  if (!sentKeys.length) return;
  const rawEvents = res.headers.get('x-oblivion-key-events');
  if (!rawEvents) return;
  try {
    const parsed = JSON.parse(rawEvents) as unknown;
    if (Array.isArray(parsed)) {
      applyServerKeyEvents(sentKeys, parsed as ServerKeyEvent[]);
    }
  } catch {
    // Ignore malformed telemetry header
  }
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const aiRoute = isGeminiAiEndpoint(input);
  const firstHeaders = new Headers(init?.headers);
  const hasCustomKeysHeader = firstHeaders.has('X-Gemini-Api-Keys');
  const firstSentKeys = aiRoute && !hasCustomKeysHeader ? getReadyLocalKeysForRequest() : [];
  if (inMemoryAccessPin) {
    firstHeaders.set('X-Oblivion-Pin', inMemoryAccessPin);
  }
  if (aiRoute && !hasCustomKeysHeader) {
    if (firstSentKeys.length > 0) {
      firstHeaders.set('X-Gemini-Api-Keys', firstSentKeys.join(','));
    }
    if (hasConfiguredLocalKeys()) {
      firstHeaders.set('X-Oblivion-Has-Local-Keys', '1');
    }
  }

  const res = await fetch(input, { ...init, headers: firstHeaders });
  if (aiRoute && !hasCustomKeysHeader) {
    processServerKeyEventsHeader(firstSentKeys, res);
  }
  if (res.status !== 401) {
    return res;
  }

  let isPinRequired = false;
  try {
    const cloned = res.clone();
    const body = (await cloned.json()) as { code?: string };
    if (body?.code === 'ACCESS_PIN_REQUIRED' || body?.code === 'ACCESS_PIN_INVALID') {
      isPinRequired = true;
      cachedPinRequired = true;
    }
  } catch {
    // Ignore parse error
  }

  if (!isPinRequired || init?.signal?.aborted) {
    return res;
  }

  const granted = await requestAccessPinPrompt();
  if (!granted || init?.signal?.aborted) {
    return res;
  }

  const retryHeaders = new Headers(init?.headers);
  const retryHasCustomKeysHeader = retryHeaders.has('X-Gemini-Api-Keys');
  const retrySentKeys =
    aiRoute && !retryHasCustomKeysHeader ? getReadyLocalKeysForRequest() : [];
  if (inMemoryAccessPin) {
    retryHeaders.set('X-Oblivion-Pin', inMemoryAccessPin);
  }
  if (aiRoute && !retryHasCustomKeysHeader) {
    if (retrySentKeys.length > 0) {
      retryHeaders.set('X-Gemini-Api-Keys', retrySentKeys.join(','));
    }
    if (hasConfiguredLocalKeys()) {
      retryHeaders.set('X-Oblivion-Has-Local-Keys', '1');
    }
  }

  const retryRes = await fetch(input, { ...init, headers: retryHeaders });
  if (aiRoute && !retryHasCustomKeysHeader) {
    processServerKeyEventsHeader(retrySentKeys, retryRes);
  }
  return retryRes;
}
