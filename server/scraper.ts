import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import * as cheerio from 'cheerio';

export interface DiscoveredLink {
  url: string;
  title: string;
  isLikelyChapter: boolean;
  chapterNumber: number | null;
  isGeneratedPlaceholder?: boolean;
}

export interface InspectNovelResult {
  sourceUrl: string;
  title: string;
  author: string;
  coverDataUrl: string | null;
  links: DiscoveredLink[];
  suggestedReverse: boolean;
  usedRelay?: boolean;
}

export interface ExtractedChapterResult {
  url: string;
  title: string;
  contentHtml: string;
  wordCount: number;
  usedRelay?: boolean;
}

export class ScraperError extends Error {
  statusCode: number;
  isCloudflareBlocked: boolean;
  constructor(message: string, statusCode = 400, isCloudflareBlocked = false) {
    super(message);
    this.name = 'ScraperError';
    this.statusCode = statusCode;
    this.isCloudflareBlocked = isCloudflareBlocked;
  }
}

const FETCH_TIMEOUT_MS = 12_000;
const RELAY_TIMEOUT_MS = 12_000;
const CLOUDFLARE_RELAY_TIMEOUT_MS = 9_000;
const COVER_TIMEOUT_MS = 4_500;
const MAX_HTML_BYTES = 6 * 1024 * 1024;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 4;

const DESKTOP_CHROME_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
  'Accept-Language': 'tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7',
  'Accept-Encoding': 'gzip, deflate, br',
  'Cache-Control': 'no-cache',
  Pragma: 'no-cache',
  'Upgrade-Insecure-Requests': '1',
  'Sec-Ch-Ua': '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
  'Sec-Ch-Ua-Mobile': '?0',
  'Sec-Ch-Ua-Platform': '"Windows"',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1'
};

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // Link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && parts[2] === 100))) return true;
  if (a === 203 && b === 0 && parts[2] === 113) return true;
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

function parseIpv6Words(ip: string): number[] | null {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!clean || !net.isIPv6(clean)) return null;

  const halves = clean.split('::');
  if (halves.length > 2) return null;

  const parseSegmentGroup = (groupStr: string): number[] | null => {
    if (!groupStr) return [];
    const tokens = groupStr.split(':');
    const words: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.includes('.')) {
        if (i !== tokens.length - 1 || !net.isIPv4(token)) return null;
        const octets = token.split('.').map(Number);
        if (octets.length !== 4 || octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) {
          return null;
        }
        words.push(((octets[0] << 8) | octets[1]) & 0xffff);
        words.push(((octets[2] << 8) | octets[3]) & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        words.push(parseInt(token, 16));
      }
    }
    return words;
  };

  if (halves.length === 1) {
    const words = parseSegmentGroup(halves[0]);
    return words && words.length === 8 ? words : null;
  }

  const left = parseSegmentGroup(halves[0]);
  const right = parseSegmentGroup(halves[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function wordsToIpv4(wHigh: number, wLow: number): string {
  return `${(wHigh >> 8) & 255}.${wHigh & 255}.${(wLow >> 8) & 255}.${wLow & 255}`;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!normalized) return true;

  if (net.isIPv4(normalized)) {
    return isPrivateOrReservedIpv4(normalized);
  }

  const words = parseIpv6Words(normalized);
  if (!words) return true;

  const [w0, w1, w2, w3, w4, w5, w6, w7] = words;

  // ::/128 unspecified & ::1/128 loopback
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && w6 === 0) {
    if (w7 === 0 || w7 === 1) return true;
  }

  // ::ffff:0:0/96 IPv4-mapped IPv6 & ::/96 IPv4-compatible IPv6
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && (w5 === 0xffff || w5 === 0)) {
    return isPrivateOrReservedIpv4(wordsToIpv4(w6, w7));
  }

  // 64:ff9b::/96 (NAT64 well-known prefix) & 64:ff9b:1::/48 (NAT64 local-use prefix)
  if (w0 === 0x0064 && w1 === 0xff9b) {
    if ((w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) || w2 === 0x0001) {
      return true;
    }
  }

  // 2002::/16 (6to4 tunneling)
  if (w0 === 0x2002) return true;

  // 2001::/32 (Teredo) & 2001:db8::/32 (documentation)
  if (w0 === 0x2001 && (w1 === 0x0000 || w1 === 0x0db8)) return true;

  // 100::/64 (discard-only)
  if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) return true;

  // fc00::/7 (Unique Local Addresses)
  if ((w0 & 0xfe00) === 0xfc00) return true;

  // fe80::/10 (Link-local) & fec0::/10 (Deprecated site-local)
  if ((w0 & 0xffc0) === 0xfe80 || (w0 & 0xffc0) === 0xfec0) return true;

  // ff00::/8 (Multicast)
  if ((w0 & 0xff00) === 0xff00) return true;

  return false;
}

interface ResolvedSafeTarget {
  url: URL;
  pinnedAddress: string;
  family: 4 | 6;
  port: number;
}

async function assertAndResolveSafeExternalUrl(rawUrl: string): Promise<ResolvedSafeTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ScraperError('Geçersiz URL biçimi.', 400);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ScraperError('Yalnızca http:// veya https:// adresleri desteklenir.', 400);
  }
  if (parsed.username || parsed.password) {
    throw new ScraperError('URL içinde kullanıcı adı veya şifre bulunamaz.', 400);
  }

  const expectedDefaultPort = parsed.protocol === 'https:' ? 443 : 80;
  if (parsed.port !== '' && Number(parsed.port) !== expectedDefaultPort) {
    throw new ScraperError(
      'Güvenlik nedeniyle standart dışı ağ portlarına erişim engellendi.',
      400
    );
  }

  const rawHostname = parsed.hostname.trim().toLowerCase();
  const hostname = rawHostname.replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new ScraperError('Yerel veya özel ağ adreslerine erişim engellendi.', 400);
  }

  const ipType = net.isIP(hostname);
  if (ipType === 4 || ipType === 6) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new ScraperError('Özel veya yerel IP adreslerine erişim engellendi.', 400);
    }
    return {
      url: parsed,
      pinnedAddress: hostname,
      family: ipType,
      port: expectedDefaultPort
    };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(hostname, { all: true });
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '').toUpperCase()
        : '';
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
      throw new ScraperError('Alan adı çözümlenemedi (DNS bulunamadı).', 404, false);
    }
    throw new ScraperError('Alan adı çözümlenemedi.', 502, false);
  }
  if (!records || records.length === 0) {
    throw new ScraperError('Alan adı çözümlenemedi.', 404, false);
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new ScraperError('Güvenlik nedeniyle bu ağ adresine erişim engellendi.', 400);
    }
  }

  const preferred = records.find((r) => r.family === 4) || records[0];
  return {
    url: parsed,
    pinnedAddress: preferred.address,
    family: preferred.family === 6 ? 6 : 4,
    port: expectedDefaultPort
  };
}

export async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  const resolved = await assertAndResolveSafeExternalUrl(rawUrl);
  return resolved.url;
}

function isChallengeHtml(html: string): boolean {
  const sample = html.slice(0, 6000).toLowerCase();
  return (
    sample.includes('<title>just a moment...</title>') ||
    sample.includes('cf-mitigated') ||
    sample.includes('/cdn-cgi/challenge-platform') ||
    sample.includes('enable javascript and cookies to continue') ||
    sample.includes('attention required! | cloudflare') ||
    sample.includes('checking your browser before accessing') ||
    sample.includes('ddos-guard')
  );
}

interface PinnedHttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  buffer: Buffer;
}

function pinnedHttpGet(
  target: ResolvedSafeTarget,
  headers: Record<string, string>,
  maxBytes: number,
  timeoutMs: number
): Promise<PinnedHttpResponse> {
  return new Promise((resolve, reject) => {
    const isHttps = target.url.protocol === 'https:';
    const rawHostname = target.url.hostname.replace(/^\[|\]$/g, '');
    const pathWithQuery = `${target.url.pathname || '/'}${target.url.search || ''}`;

    const pinnedLookup = (
      _host: string,
      options: unknown,
      callback: (...args: unknown[]) => void
    ) => {
      if (isPrivateOrReservedIp(target.pinnedAddress)) {
        callback(new ScraperError('Güvenlik nedeniyle bu ağ adresine erişim engellendi.', 400));
        return;
      }
      if (
        options &&
        typeof options === 'object' &&
        (options as { all?: boolean }).all === true
      ) {
        callback(null, [{ address: target.pinnedAddress, family: target.family }]);
      } else {
        callback(null, target.pinnedAddress, target.family);
      }
    };

    const abortController = new AbortController();
    const requestOptions: https.RequestOptions = {
      protocol: target.url.protocol,
      hostname: rawHostname,
      port: target.port,
      path: pathWithQuery,
      method: 'GET',
      signal: abortController.signal,
      headers: {
        ...headers,
        Host: target.url.host
      },
      lookup: pinnedLookup as unknown as net.LookupFunction,
      ...(isHttps && !net.isIP(rawHostname) ? { servername: rawHostname } : {})
    };

    let settled = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const clearTimer = () => {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
    };
    const finishError = (err: unknown) => {
      clearTimer();
      if (settled) return;
      settled = true;
      reject(err);
    };
    const finishSuccess = (result: PinnedHttpResponse) => {
      clearTimer();
      if (settled) return;
      settled = true;
      resolve(result);
    };

    timeoutHandle = setTimeout(() => {
      const timeoutErr = new ScraperError('Hedef site zaman aşımına uğradı.', 504);
      abortController.abort(timeoutErr);
      finishError(timeoutErr);
    }, timeoutMs);

    const req = (isHttps ? https.request : http.request)(requestOptions, (res) => {
      const status = res.statusCode || 500;
      const contentLengthHeader = res.headers['content-length'];
      if (contentLengthHeader && Number(contentLengthHeader) > maxBytes) {
        res.resume();
        req.destroy();
        finishError(new ScraperError('Sayfa boyutu izin verilen sınırı aşıyor.', 413));
        return;
      }

      if (status >= 300 && status < 400) {
        res.resume();
        finishSuccess({
          status,
          headers: res.headers,
          buffer: Buffer.alloc(0)
        });
        return;
      }

      const encoding = String(res.headers['content-encoding'] || '')
        .trim()
        .toLowerCase();
      let stream: NodeJS.ReadableStream = res;
      let decompressStream: zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null = null;

      if (encoding === 'gzip' || encoding === 'x-gzip') {
        decompressStream = zlib.createGunzip();
        res.on('error', (err) => decompressStream?.destroy(err));
        stream = res.pipe(decompressStream);
      } else if (encoding === 'deflate') {
        decompressStream = zlib.createInflate();
        res.on('error', (err) => decompressStream?.destroy(err));
        stream = res.pipe(decompressStream);
      } else if (encoding === 'br') {
        decompressStream = zlib.createBrotliDecompress();
        res.on('error', (err) => decompressStream?.destroy(err));
        stream = res.pipe(decompressStream);
      }

      const chunks: Buffer[] = [];
      let total = 0;

      stream.on('data', (chunk: Buffer | Uint8Array | string) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.byteLength;
        if (total > maxBytes) {
          chunks.length = 0;
          if (decompressStream) {
            res.unpipe(decompressStream);
            decompressStream.destroy();
          }
          res.destroy();
          req.destroy();
          finishError(new ScraperError('Sayfa boyutu izin verilen sınırı aşıyor.', 413));
          return;
        }
        chunks.push(buf);
      });

      stream.on('end', () => {
        if (settled) {
          chunks.length = 0;
          return;
        }
        const buffer = Buffer.concat(chunks);
        chunks.length = 0;
        finishSuccess({
          status,
          headers: res.headers,
          buffer
        });
      });

      stream.on('error', (err) => {
        chunks.length = 0;
        finishError(err);
      });
    });

    req.on('socket', (socket) => {
      socket.on('connect', () => {
        if (socket.remoteAddress && isPrivateOrReservedIp(socket.remoteAddress)) {
          req.destroy(
            new ScraperError('Güvenlik nedeniyle bu ağ adresine erişim engellendi.', 400)
          );
        }
      });
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy(new ScraperError('Hedef site zaman aşımına uğradı.', 504));
    });

    req.on('error', (err) => {
      finishError(err);
    });

    req.end();
  });
}

async function safeFetchDirect(
  rawUrl: string,
  maxBytes: number,
  extraHeaders: Record<string, string> = {},
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<{
  finalUrl: string;
  status: number;
  buffer: Buffer;
  contentType: string;
  isBlocked: boolean;
  isCloudflare: boolean;
}> {
  let currentUrl = rawUrl;
  let previousOrigin: string | null = null;
  const cookieJar = new Map<string, Map<string, string>>();

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = await assertAndResolveSafeExternalUrl(currentUrl);
    const validUrl = target.url;
    const headers: Record<string, string> = {
      ...DESKTOP_CHROME_HEADERS,
      ...extraHeaders
    };

    if (previousOrigin) {
      headers.Referer = previousOrigin;
      headers['Sec-Fetch-Site'] =
        previousOrigin === validUrl.origin ? 'same-origin' : 'cross-site';
    } else {
      headers.Referer = `${validUrl.origin}/`;
    }

    const originCookies = cookieJar.get(validUrl.origin);
    if (originCookies && originCookies.size > 0) {
      headers.Cookie = Array.from(originCookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }

    let response: PinnedHttpResponse;
    try {
      response = await pinnedHttpGet(target, headers, maxBytes, timeoutMs);
    } catch (err) {
      if (err instanceof ScraperError && err.statusCode !== 504) {
        throw err;
      }
      const errCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      const causeCode =
        typeof err === 'object' &&
        err !== null &&
        'cause' in err &&
        typeof (err as { cause?: unknown }).cause === 'object' &&
        (err as { cause?: unknown }).cause !== null &&
        'code' in ((err as { cause?: { code?: unknown } }).cause || {})
          ? String((err as { cause?: { code?: unknown } }).cause?.code || '')
          : '';
      const netCode = (errCode || causeCode).toUpperCase();

      if (netCode === 'ENOTFOUND' || netCode === 'EAI_AGAIN') {
        throw new ScraperError('Hedef site adresi bulunamadı (DNS çözümlenemedi).', 404, false);
      }
      if (netCode === 'ECONNREFUSED') {
        throw new ScraperError('Hedef sunucu bağlantıyı reddetti (ECONNREFUSED).', 502, false);
      }
      if (netCode === 'ECONNRESET') {
        throw new ScraperError('Hedef sunucu ile bağlantı kesildi (ECONNRESET).', 502, false);
      }
      return {
        finalUrl: validUrl.toString(),
        status: 504,
        buffer: Buffer.alloc(0),
        contentType: '',
        isBlocked: true,
        isCloudflare: false
      };
    }

    const rawSetCookie = response.headers['set-cookie'];
    const setCookies = Array.isArray(rawSetCookie)
      ? rawSetCookie
      : typeof rawSetCookie === 'string'
      ? [rawSetCookie]
      : [];
    if (setCookies.length > 0) {
      let originCookies = cookieJar.get(validUrl.origin);
      if (!originCookies) {
        originCookies = new Map<string, string>();
        cookieJar.set(validUrl.origin, originCookies);
      }
      for (const rawCookie of setCookies) {
        const pair = rawCookie.split(';')[0]?.trim();
        if (!pair) continue;
        const eqIdx = pair.indexOf('=');
        if (eqIdx > 0) {
          originCookies.set(pair.slice(0, eqIdx).trim(), pair.slice(eqIdx + 1).trim());
        }
      }
    }

    if (response.status >= 300 && response.status < 400) {
      const rawLoc = response.headers.location;
      const location = Array.isArray(rawLoc) ? rawLoc[0] : rawLoc;
      if (!location) {
        throw new ScraperError('Yönlendirme adresi geçersiz.', 400);
      }
      previousOrigin = validUrl.origin;
      currentUrl = new URL(location, validUrl).toString();
      continue;
    }

    const contentType = String(response.headers['content-type'] || '').toLowerCase();
    const cfMitigated = String(response.headers['cf-mitigated'] || '').toLowerCase();
    const serverHeader = String(response.headers['server'] || '').toLowerCase();
    const hasCfHeaders =
      cfMitigated === 'challenge' ||
      serverHeader.includes('cloudflare') ||
      Boolean(response.headers['cf-ray']);

    const previewText =
      response.buffer.length > 0 &&
      (contentType.includes('text') || contentType.includes('html') || !contentType)
        ? response.buffer.toString('utf-8', 0, Math.min(response.buffer.length, 6000))
        : '';
    const hasChallengeBody = Boolean(previewText && isChallengeHtml(previewText));

    if (
      response.status === 403 ||
      response.status === 429 ||
      response.status === 503 ||
      cfMitigated === 'challenge'
    ) {
      const isCloudflare =
        hasCfHeaders ||
        hasChallengeBody ||
        response.status === 403 ||
        response.status === 503;
      return {
        finalUrl: validUrl.toString(),
        status: response.status,
        buffer: Buffer.alloc(0),
        contentType,
        isBlocked: true,
        isCloudflare
      };
    }

    if (response.status < 200 || response.status >= 300) {
      throw new ScraperError(`Sayfa açılamadı (HTTP ${response.status}).`, response.status);
    }

    return {
      finalUrl: validUrl.toString(),
      status: response.status,
      buffer: response.buffer,
      contentType,
      isBlocked: hasChallengeBody,
      isCloudflare: hasChallengeBody
    };
  }

  throw new ScraperError('Çok fazla yönlendirme algılandı.', 400);
}

async function fetchViaBrowserRelay(
  rawUrl: string,
  timeoutMs = RELAY_TIMEOUT_MS
): Promise<{
  finalUrl: string;
  markdown: string;
}> {
  const validUrl = await assertSafeExternalUrl(rawUrl);
  const relayUrl = `https://r.jina.ai/${validUrl.toString()}`;
  const relayTarget = await assertAndResolveSafeExternalUrl(relayUrl);
  const xTimeoutSec = String(Math.max(3, Math.floor(timeoutMs / 1000) - 1));

  const response = await pinnedHttpGet(
    relayTarget,
    {
      'User-Agent': DESKTOP_CHROME_HEADERS['User-Agent'],
      Accept: 'text/plain',
      'Accept-Encoding': 'gzip, deflate, br',
      'X-Timeout': xTimeoutSec,
      'X-No-Cache': 'true'
    },
    MAX_HTML_BYTES,
    timeoutMs
  );

  if (response.status === 429) {
    throw new ScraperError(
      'Korumalı site için istek sınırına ulaşıldı. Kısa süre bekleyip yeniden deneniyor.',
      429,
      false
    );
  }

  if (response.status < 200 || response.status >= 300) {
    const isCfStatus = response.status === 403 || response.status === 503;
    throw new ScraperError(
      `Sayfa koruma duvarını aşamadı (HTTP ${response.status}).`,
      response.status,
      isCfStatus
    );
  }

  const markdown = response.buffer.toString('utf-8');

  const head = markdown.slice(0, 1200).trimStart().toLowerCase();
  if (
    head.includes('title: just a moment') ||
    head.includes('attention required! | cloudflare') ||
    head.startsWith('<html') ||
    head.startsWith('<!doctype html')
  ) {
    throw new ScraperError(
      'Bu site Cloudflare / CAPTCHA doğrulama duvarı kullandığı için otomatik açılamadı.',
      403,
      true
    );
  }

  const sourceMatch = markdown.match(/^URL Source:\s*(.+)$/m);
  let finalUrl = validUrl.toString();
  if (sourceMatch && sourceMatch[1]) {
    try {
      const verified = await assertSafeExternalUrl(sourceMatch[1].trim());
      finalUrl = verified.toString();
    } catch {
      // Keep original validated URL
    }
  }

  return {
    finalUrl,
    markdown
  };
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function cleanText(str: string): string {
  return str.replace(/\s+/g, ' ').trim();
}

function extractChapterNumber(title: string, url: string): number | null {
  const titleMatch =
    title.match(/(?:bölüm|bolum|chapter|ch\.?|part|kısım|kisim|episode|ep\.?)\s*#?\s*(\d+)/i) ||
    title.match(/^(\d+)(?:\s*[:.\-–—]|$)/);
  if (titleMatch) {
    return Number(titleMatch[1]);
  }
  const urlMatch =
    url.match(/(?:bolum|chapter|ch|part|ep|episode)[-_\/]?(\d+)/i) ||
    url.match(/\/(\d+)\/?$/);
  if (urlMatch) {
    return Number(urlMatch[1]);
  }
  return null;
}

const EXCLUDED_URL_HINTS =
  /\/(tag|tags|etiket|category|kategori|genre|genres|tur|author|yazar|login|register|kayit|giris|wp-login|wp-admin|feed|rss|search|ara|contact|iletisim|privacy|gizlilik|about|hakkimizda|comments|yorum|share|history|library|sort|facebook|twitter|instagram|discord|t\.me|whatsapp)\b/i;

const NAV_LINK_TEXT_EXACT =
  /^(?:home|ana sayfa|anasayfa|novel list|your library|latest novels|latest release|most popular|completed novels|login|signup|giriş|kayıt|see all|hide|add to library|chapter list|read first|önceki|sonraki|previous|next|facebook|twitter|whatsapp|pinterest|discord|telegram|reddit)$/i;

function classifyDiscoveredLink(
  resolved: URL,
  baseUrl: URL,
  linkText: string,
  insideNavChrome = false,
  insideChapterList = false
): { keep: boolean; isLikelyChapter: boolean; chapterNumber: number | null } {
  const sameOrigin = resolved.origin === baseUrl.origin;
  const isExcluded = EXCLUDED_URL_HINTS.test(resolved.pathname) || !sameOrigin;
  if (NAV_LINK_TEXT_EXACT.test(linkText)) {
    return { keep: false, isLikelyChapter: false, chapterNumber: null };
  }

  const hasChapterHint =
    /(?:^|\s)(?:bölüm|bolum|chapter|ch\.|cilt|kısım|kisim|part|episode|ep\.)(?:\s|$|\d)/i.test(
      linkText
    ) ||
    /(?:^|[/\-_])(?:bolum|chapter|ch|part|ep|episode)[/\-_]?\d+/i.test(resolved.pathname) ||
    /^\d+(?:\s*[:.\-–—]|\s*$)/.test(linkText);

  const isLikelyChapter = Boolean(
    !insideNavChrome &&
      !isExcluded &&
      (hasChapterHint || (insideChapterList && sameOrigin && linkText.length >= 2))
  );

  if (!sameOrigin && !isLikelyChapter) {
    return { keep: false, isLikelyChapter: false, chapterNumber: null };
  }

  return {
    keep: true,
    isLikelyChapter,
    chapterNumber: extractChapterNumber(linkText, resolved.pathname)
  };
}

function extractUrlChapterNumber(url: string): number | null {
  try {
    const parsed = new URL(url);
    const pathAndQuery = `${parsed.pathname}${parsed.search}`;
    const hinted = pathAndQuery.match(
      /(?:^|[/\-_?&=])(?:bolum|chapter|ch|part|ep|episode|c)[/\-_=?]*(\d+)(?:\.[a-z0-9]+)?\/?$/i
    );
    if (hinted) {
      return Number(hinted[1]);
    }
    const queryNum = parsed.search.match(/[?&](?:chapter|chap|ch|c|part)=(\d+)(?:&|$)/i);
    if (queryNum) {
      return Number(queryNum[1]);
    }
    const trailing = parsed.pathname.match(/\/(\d+)(?:\.[a-z0-9]+)?\/?$/i);
    if (trailing) {
      return Number(trailing[1]);
    }
    return null;
  } catch {
    return null;
  }
}

function splitUrlAroundChapterNumber(
  url: string,
  chapterNum: number
): { prefix: string; suffix: string } | null {
  try {
    const parsed = new URL(url);
    const numStr = String(chapterNum);
    const pathAndSearch = `${parsed.pathname}${parsed.search}`;
    const regex = new RegExp(`(^|[^0-9])${numStr}(?=[^0-9]|$)`, 'g');
    let lastMatchIndex = -1;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(pathAndSearch)) !== null) {
      lastMatchIndex = match.index + match[1].length;
    }
    if (lastMatchIndex < 0) return null;
    const prefix = `${parsed.origin}${pathAndSearch.slice(0, lastMatchIndex)}`;
    const suffix = pathAndSearch.slice(lastMatchIndex + numStr.length);
    return { prefix, suffix };
  } catch {
    return null;
  }
}

function fillMissingSequentialChapterLinks(links: DiscoveredLink[]): DiscoveredLink[] {
  interface GroupEntry {
    prefix: string;
    suffix: string;
    items: Map<number, DiscoveredLink>;
    chapterPrefixCount: number;
    bolumPrefixCount: number;
    offsetCounts: Map<number, number>;
  }

  const groups = new Map<string, GroupEntry>();
  const linkGroupKey = new Map<string, string>();

  for (const link of links) {
    if (!link.isLikelyChapter) continue;

    let urlNum = extractUrlChapterNumber(link.url);
    let split = urlNum !== null ? splitUrlAroundChapterNumber(link.url, urlNum) : null;

    if (!split && link.chapterNumber !== null && Number.isInteger(link.chapterNumber)) {
      urlNum = link.chapterNumber;
      split = splitUrlAroundChapterNumber(link.url, urlNum);
    }

    if (urlNum === null || !Number.isInteger(urlNum) || !split) {
      continue;
    }

    const key = `${split.prefix}###${split.suffix}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        prefix: split.prefix,
        suffix: split.suffix,
        items: new Map(),
        chapterPrefixCount: 0,
        bolumPrefixCount: 0,
        offsetCounts: new Map()
      };
      groups.set(key, group);
    }

    if (!group.items.has(urlNum)) {
      group.items.set(urlNum, link);
    }
    if (link.chapterNumber !== null && Number.isInteger(link.chapterNumber)) {
      const offset = link.chapterNumber - urlNum;
      if (Math.abs(offset) <= 10) {
        group.offsetCounts.set(offset, (group.offsetCounts.get(offset) || 0) + 1);
      }
    }
    if (/^\s*chapter\b/i.test(link.title)) group.chapterPrefixCount++;
    else if (/^\s*b[oö]l[uü]m\b/i.test(link.title)) group.bolumPrefixCount++;

    linkGroupKey.set(link.url, key);
  }

  const expandedGroups = new Map<string, DiscoveredLink[]>();

  for (const [key, group] of groups.entries()) {
    if (group.items.size < 5) continue;

    const sortedNums = Array.from(group.items.keys()).sort((a, b) => a - b);
    let consecutivePairs = 0;
    for (let i = 1; i < sortedNums.length; i++) {
      if (sortedNums[i] - sortedNums[i - 1] === 1) {
        consecutivePairs++;
      }
    }
    if (consecutivePairs < 3) continue;

    const minN = sortedNums[0];
    const maxN = sortedNums[sortedNums.length - 1];
    const span = maxN - minN + 1;
    if (minN < 0 || span <= group.items.size || span > 8000) continue;

    // Detect dominant title-to-URL offset (e.g. -1 when Chapter 0 Prologue is at /chapter-1)
    let titleOffset = 0;
    let bestOffsetCount = 0;
    for (const [offset, count] of group.offsetCounts.entries()) {
      if (count > bestOffsetCount) {
        bestOffsetCount = count;
        titleOffset = offset;
      }
    }

    const labelPrefix =
      group.bolumPrefixCount > group.chapterPrefixCount ? 'Bölüm ' : 'Chapter ';

    const fullList: DiscoveredLink[] = [];
    for (let n = minN; n <= maxN; n++) {
      const existing = group.items.get(n);
      if (existing) {
        fullList.push(existing);
      } else {
        const displayNum = Math.max(0, n + titleOffset);
        fullList.push({
          url: `${group.prefix}${n}${group.suffix}`,
          title: `${labelPrefix}${displayNum}`,
          isLikelyChapter: true,
          chapterNumber: displayNum,
          isGeneratedPlaceholder: true
        });
      }
    }
    expandedGroups.set(key, fullList);
  }

  if (expandedGroups.size === 0) return links;

  const emittedGroups = new Set<string>();
  const result: DiscoveredLink[] = [];

  for (const link of links) {
    const key = linkGroupKey.get(link.url);
    if (key && expandedGroups.has(key)) {
      if (!emittedGroups.has(key)) {
        emittedGroups.add(key);
        result.push(...(expandedGroups.get(key) || []));
      }
      continue;
    }
    result.push(link);
  }

  return result;
}

function reorderIfTopLatestBox(links: DiscoveredLink[]): {
  links: DiscoveredLink[];
  suggestedReverse: boolean;
} {
  // Detect "Latest Chapters" box at the top followed by full Chapter 1..N list
  const chapterIndices: number[] = [];
  links.forEach((l, idx) => {
    if (l.isLikelyChapter && l.chapterNumber !== null) {
      chapterIndices.push(idx);
    }
  });

  if (chapterIndices.length >= 10) {
    const nums = chapterIndices.map((idx) => links[idx].chapterNumber as number);
    let lowestIdx = 0;
    for (let i = 1; i < Math.min(nums.length, 18); i++) {
      if (nums[i] <= 3 && nums[0] > 15) {
        lowestIdx = i;
        break;
      }
    }
    // If there are e.g. 2-12 "latest" chapters before Chapter 1, move those outlier links to the end of chapters
    if (lowestIdx > 0 && lowestIdx <= 12) {
      const topSliceEnd = chapterIndices[lowestIdx];
      const movedOutliers: DiscoveredLink[] = [];
      const remaining: DiscoveredLink[] = [];
      links.forEach((l, idx) => {
        if (idx < topSliceEnd && l.isLikelyChapter && (l.chapterNumber ?? 0) > 10) {
          movedOutliers.push(l);
        } else {
          remaining.push(l);
        }
      });
      if (movedOutliers.length > 0) {
        // Put moved latest chapters after main chapter links in ascending order
        movedOutliers.sort((a, b) => (a.chapterNumber ?? 0) - (b.chapterNumber ?? 0));
        links = [...remaining, ...movedOutliers];
      }
    }
  }

  links = fillMissingSequentialChapterLinks(links);

  const chapterNums = links
    .filter((l) => l.isLikelyChapter && l.chapterNumber !== null)
    .map((l) => l.chapterNumber as number);
  let suggestedReverse = false;
  if (chapterNums.length >= 3) {
    let descCount = 0;
    for (let i = 1; i < chapterNums.length; i++) {
      if (chapterNums[i] < chapterNums[i - 1]) descCount++;
    }
    if (descCount > chapterNums.length * 0.65) {
      suggestedReverse = true;
    }
  }

  return { links, suggestedReverse };
}

async function fetchCoverDataUrlSafely(rawCoverSrc: string, baseUrl: URL): Promise<string | null> {
  if (!rawCoverSrc || rawCoverSrc.startsWith('data:')) return null;
  try {
    const coverUrl = new URL(rawCoverSrc, baseUrl).toString();
    const imgRes = await safeFetchDirect(
      coverUrl,
      MAX_IMAGE_BYTES,
      {
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        'Sec-Fetch-Dest': 'image',
        'Sec-Fetch-Mode': 'no-cors'
      },
      COVER_TIMEOUT_MS
    );
    if (
      !imgRes.isBlocked &&
      imgRes.contentType.startsWith('image/') &&
      !imgRes.contentType.includes('svg') &&
      imgRes.buffer.length > 0
    ) {
      const mime = imgRes.contentType.split(';')[0].trim();
      return `data:${mime};base64,${imgRes.buffer.toString('base64')}`;
    }
  } catch {
    // Cover image is optional
  }
  return null;
}

function extractTocPaginationUrls(
  baseFinalUrl: string,
  allLinks: DiscoveredLink[]
): Array<{ page: number; url: string }> {
  let baseParsed: URL;
  try {
    baseParsed = new URL(baseFinalUrl);
  } catch {
    return [];
  }

  const basePath = baseParsed.pathname.replace(/\/+$/, '');
  const byPage = new Map<number, string>();

  for (const link of allLinks) {
    let u: URL;
    try {
      u = new URL(link.url);
    } catch {
      continue;
    }
    if (u.origin !== baseParsed.origin) continue;
    const candidatePath = u.pathname.replace(/\/+$/, '');

    // Query-style pagination: ?page=2, ?page_num=2, ?pg=2, ?p=2 on same novel page
    const qMatch = u.search.match(/[?&](?:page|page_num|pagenum|pg|p)=(\d+)(?:&|$)/i);
    if (qMatch && (candidatePath === basePath || candidatePath.startsWith(basePath))) {
      const p = Number(qMatch[1]);
      if (p >= 2 && p <= 500 && !byPage.has(p)) {
        byPage.set(p, u.toString());
      }
      continue;
    }

    // Path-style pagination: /novel/slug/page/2 or /novel/slug/2
    const pMatch = candidatePath.match(/\/(?:page|p)\/(\d+)$/i);
    if (pMatch && candidatePath.startsWith(basePath)) {
      const p = Number(pMatch[1]);
      if (p >= 2 && p <= 500 && !byPage.has(p)) {
        byPage.set(p, u.toString());
      }
    }
  }

  return Array.from(byPage.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([page, url]) => ({ page, url }));
}

function mergeChapterLinks(
  baseLinks: DiscoveredLink[],
  extraPageLinksList: DiscoveredLink[][]
): DiscoveredLink[] {
  const seen = new Set<string>(baseLinks.map((l) => l.url));
  const merged = [...baseLinks];

  for (const pageLinks of extraPageLinksList) {
    for (const item of pageLinks) {
      if (!seen.has(item.url)) {
        seen.add(item.url);
        merged.push(item);
      }
    }
  }
  return merged;
}

async function fetchExtraTocPageLinks(
  pageUrl: string,
  preferRelay: boolean
): Promise<DiscoveredLink[]> {
  try {
    if (!preferRelay) {
      const direct = await safeFetchDirect(pageUrl, MAX_HTML_BYTES);
      if (!direct.isBlocked) {
        const html = direct.buffer.toString('utf-8');
        const parsed = await parseInspectFromHtmlRaw(direct.finalUrl, html);
        return parsed.rawLinks;
      }
    }
    const relay = await fetchViaBrowserRelay(pageUrl);
    const parsed = await parseInspectFromMarkdownRaw(relay.finalUrl, relay.markdown);
    return parsed.rawLinks;
  } catch {
    return [];
  }
}

async function parseInspectFromHtmlRaw(
  finalUrl: string,
  html: string
): Promise<{
  title: string;
  author: string;
  rawCoverSrc: string;
  rawLinks: DiscoveredLink[];
}> {
  const $ = cheerio.load(html);
  const baseUrl = new URL(finalUrl);

  const ogTitle = cleanText($('meta[property="og:title"]').attr('content') || '');
  const h1Title = cleanText($('h1').first().text() || '');
  const docTitle = cleanText($('title').text() || '');
  const rawTitle = h1Title || ogTitle || docTitle || baseUrl.hostname;
  const title = rawTitle.replace(/\s*[|\-–—]\s*[^|\-–—]{2,40}$/, '').trim() || rawTitle;

  const author =
    cleanText($('meta[name="author"]').attr('content') || '') ||
    cleanText($('[itemprop="author"]').first().text() || '') ||
    cleanText($('.author-content, .novel-author, .book-author, .author a').first().text() || '') ||
    baseUrl.hostname;

  const rawCoverSrc =
    $('meta[property="og:image"]').attr('content') ||
    $('.summary_image img, .book-cover img, .novel-cover img, .cover img, .thumb img')
      .first()
      .attr('data-src') ||
    $('.summary_image img, .book-cover img, .novel-cover img, .cover img, .thumb img')
      .first()
      .attr('src') ||
    '';

  const seenUrls = new Map<string, number>();
  const rawLinks: DiscoveredLink[] = [];

  $('a[href]').each((_idx, el) => {
    const href = ($(el).attr('href') || '').trim();
    if (
      !href ||
      href.startsWith('#') ||
      href.startsWith('javascript:') ||
      href.startsWith('mailto:') ||
      href.startsWith('tel:')
    ) {
      return;
    }

    let resolved: URL;
    try {
      resolved = new URL(href, baseUrl);
    } catch {
      return;
    }

    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return;
    resolved.hash = '';
    const canonical = resolved.toString();

    if (canonical === finalUrl || seenUrls.has(canonical)) return;

    const linkText = cleanText($(el).text() || $(el).attr('title') || '');
    if (!linkText || linkText.length > 180) return;

    const isInsideNavChrome =
      $(el).closest('nav, footer, .navbar, .menu, .sidebar, .footer, .social, .share-buttons')
        .length > 0;
    const isInsideChapterList =
      $(el).closest(
        '.chapter-list, .list-chapter, .chapters-list, .wp-manga-chapter, #chapterlist, .eplister, .ul-list5, .chapter-item, .l-chapters, main, article, .entry-content, #content'
      ).length > 0;

    const classified = classifyDiscoveredLink(
      resolved,
      baseUrl,
      linkText,
      isInsideNavChrome,
      isInsideChapterList
    );
    if (!classified.keep) return;

    seenUrls.set(canonical, rawLinks.length);
    rawLinks.push({
      url: canonical,
      title: linkText,
      isLikelyChapter: classified.isLikelyChapter,
      chapterNumber: classified.chapterNumber
    });
  });

  // Fallback for Next.js / SPA pages whose chapter list lives inside __NEXT_DATA__
  if (rawLinks.filter((l) => l.isLikelyChapter).length < 3) {
    const nextRaw = $('script#__NEXT_DATA__').first().html() || '';
    if (nextRaw && nextRaw.length < 3_000_000) {
      try {
        const nextJson = JSON.parse(nextRaw) as unknown;
        const baseClean = `${baseUrl.origin}${baseUrl.pathname.replace(/\/+$/, '')}`;
        const queue: Array<{ val: unknown; depth: number }> = [{ val: nextJson, depth: 0 }];
        let visited = 0;

        while (queue.length > 0 && visited < 2500) {
          const current = queue.shift()!;
          visited++;
          if (current.depth > 7 || !current.val || typeof current.val !== 'object') continue;

          if (Array.isArray(current.val)) {
            if (current.val.length >= 2 && current.val.length <= 5000) {
              for (const item of current.val) {
                if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
                const rec = item as Record<string, unknown>;
                const rawHref =
                  (typeof rec.url === 'string' && rec.url) ||
                  (typeof rec.href === 'string' && rec.href) ||
                  (typeof rec.path === 'string' && rec.path) ||
                  (typeof rec.slug === 'string' && rec.slug) ||
                  '';
                const rawItemTitle =
                  (typeof rec.title === 'string' && rec.title) ||
                  (typeof rec.name === 'string' && rec.name) ||
                  (typeof rec.chapterTitle === 'string' && rec.chapterTitle) ||
                  (typeof rec.number === 'number' || typeof rec.chapterNumber === 'number'
                    ? `Bölüm ${rec.chapterNumber ?? rec.number}`
                    : '');

                if (rawHref && rawItemTitle) {
                  let resolved: URL | null = null;
                  try {
                    if (/^https?:\/\//i.test(rawHref) || rawHref.startsWith('/')) {
                      resolved = new URL(rawHref, baseUrl);
                    } else if (!/\s/.test(rawHref)) {
                      resolved = new URL(`${baseClean}/${rawHref.replace(/^\/+/, '')}`);
                    }
                  } catch {
                    resolved = null;
                  }
                  if (resolved && resolved.origin === baseUrl.origin) {
                    resolved.hash = '';
                    const canonical = resolved.toString();
                    if (canonical !== finalUrl && !seenUrls.has(canonical)) {
                      const cleanItemTitle = cleanText(rawItemTitle);
                      const classified = classifyDiscoveredLink(
                        resolved,
                        baseUrl,
                        cleanItemTitle,
                        false,
                        true
                      );
                      if (classified.keep && classified.isLikelyChapter) {
                        seenUrls.set(canonical, rawLinks.length);
                        rawLinks.push({
                          url: canonical,
                          title: cleanItemTitle,
                          isLikelyChapter: true,
                          chapterNumber: classified.chapterNumber
                        });
                      }
                    }
                  }
                }
              }
            }
            for (const item of current.val.slice(0, 60)) {
              if (item && typeof item === 'object') {
                queue.push({ val: item, depth: current.depth + 1 });
              }
            }
          } else {
            for (const val of Object.values(current.val as Record<string, unknown>)) {
              if (val && typeof val === 'object') {
                queue.push({ val, depth: current.depth + 1 });
              }
            }
          }
        }
      } catch {
        // Ignore malformed __NEXT_DATA__
      }
    }
  }

  return { title, author, rawCoverSrc, rawLinks };
}

function stripJinaEnvelope(markdown: string): { metaTitle: string; body: string } {
  const titleMatch = markdown.match(/^Title:\s*(.+)$/m);
  const metaTitle = titleMatch ? cleanText(titleMatch[1]) : '';
  const marker = 'Markdown Content:';
  const idx = markdown.indexOf(marker);
  const body = idx >= 0 ? markdown.slice(idx + marker.length).trim() : markdown.trim();
  return { metaTitle, body };
}

async function parseInspectFromMarkdownRaw(
  finalUrl: string,
  markdown: string
): Promise<{
  title: string;
  author: string;
  rawCoverSrc: string;
  rawLinks: DiscoveredLink[];
}> {
  const baseUrl = new URL(finalUrl);
  const { metaTitle, body } = stripJinaEnvelope(markdown);

  const headingMatch = body.match(/^#{1,3}\s+(.+)$/m);
  const rawTitle = cleanText(headingMatch?.[1] || metaTitle || baseUrl.hostname);
  const title = rawTitle.replace(/\s*[|\-–—]\s*[^|\-–—]{2,40}$/, '').trim() || rawTitle;

  let author = '';
  const authorLinkMatch = body.match(/\[([^\]]{2,60})\]\((https?:\/\/[^)\s]+\/(?:author|yazar)\/[^)\s]+)/i);
  if (authorLinkMatch) {
    author = cleanText(authorLinkMatch[1]);
  }
  if (!author) {
    const authorLabel = body.match(/(?:Author|Yazar)\s*:\s*([^\n|]{2,60})/i);
    if (authorLabel) {
      author = cleanText(authorLabel[1].replace(/[\[\]()]/g, ''));
    }
  }
  if (!author) {
    author = baseUrl.hostname;
  }

  let rawCoverSrc = '';
  const imgRegex = /!\[([^\]]*)\]\((https?:\/\/[^)\s]+)(?:\s+"[^"]*")?\)/g;
  let imgMatch: RegExpExecArray | null;
  while ((imgMatch = imgRegex.exec(body)) !== null) {
    const alt = (imgMatch[1] || '').toLowerCase();
    const imgUrl = imgMatch[2];
    const lowerUrl = imgUrl.toLowerCase();
    if (
      lowerUrl.includes('logo') ||
      lowerUrl.includes('icon') ||
      lowerUrl.includes('avatar') ||
      lowerUrl.includes('favicon') ||
      lowerUrl.endsWith('.svg') ||
      alt.includes('logo')
    ) {
      continue;
    }
    rawCoverSrc = imgUrl;
    break;
  }

  const seenUrls = new Set<string>();
  const rawLinks: DiscoveredLink[] = [];
  const linkRegex = /(?<!!)\[([^\]]+?)\]\((https?:\/\/[^)\s]+)(?:\s+"[^"]*")?\)/g;
  let match: RegExpExecArray | null;

  while ((match = linkRegex.exec(body)) !== null) {
    const rawLinkText = match[1].replace(/!\[[^\]]*\]\([^)]*\)/g, '');
    const linkText = cleanText(rawLinkText);
    const href = match[2].trim();
    if (!linkText || linkText.length > 180) continue;

    let resolved: URL;
    try {
      resolved = new URL(href, baseUrl);
    } catch {
      continue;
    }

    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
    resolved.hash = '';
    const canonical = resolved.toString();
    if (canonical === finalUrl || seenUrls.has(canonical)) continue;

    const classified = classifyDiscoveredLink(resolved, baseUrl, linkText, false, false);
    if (!classified.keep) continue;

    seenUrls.add(canonical);
    rawLinks.push({
      url: canonical,
      title: linkText,
      isLikelyChapter: classified.isLikelyChapter,
      chapterNumber: classified.chapterNumber
    });
  }

  return { title, author, rawCoverSrc, rawLinks };
}

interface WpOriginCacheEntry {
  restBases: string[];
  preferWpFirst: boolean;
  expiresAt: number;
}

const wpChapterOriginCache = new Map<string, WpOriginCacheEntry>();

function getCachedWpOrigin(origin: string): WpOriginCacheEntry | null {
  const cached = wpChapterOriginCache.get(origin);
  if (!cached) return null;
  if (Date.now() > cached.expiresAt) {
    wpChapterOriginCache.delete(origin);
    return null;
  }
  return cached;
}

async function fetchJsonSafely<T>(url: string, timeoutMs = 5000): Promise<T | null> {
  try {
    const res = await safeFetchDirect(
      url,
      MAX_HTML_BYTES,
      { Accept: 'application/json' },
      timeoutMs
    );
    if (res.isBlocked || res.buffer.length === 0) return null;
    return JSON.parse(res.buffer.toString('utf-8')) as T;
  } catch {
    return null;
  }
}

async function discoverWpChapterRestBases(origin: string): Promise<string[]> {
  const cached = getCachedWpOrigin(origin);
  if (cached) return cached.restBases;

  const chapterBases: string[] = [];
  const typesJson = await fetchJsonSafely<Record<string, { rest_base?: string }>>(
    `${origin}/wp-json/wp/v2/types`,
    4000
  );

  if (typesJson && typeof typesJson === 'object') {
    for (const [key, val] of Object.entries(typesJson)) {
      const restBase = val?.rest_base;
      if (!restBase || typeof restBase !== 'string') continue;
      if (/chapter|bolum|fcn_chapter|wp-manga-chapter/i.test(`${key} ${restBase}`)) {
        if (!chapterBases.includes(restBase)) chapterBases.push(restBase);
      }
    }
  }

  if (!chapterBases.includes('posts')) {
    chapterBases.push('posts');
  }

  wpChapterOriginCache.set(origin, {
    restBases: chapterBases,
    preferWpFirst: false,
    expiresAt: Date.now() + 10 * 60_000
  });
  return chapterBases;
}

async function tryWebNovelRestInspect(targetUrl: URL): Promise<InspectNovelResult | null> {
  const origin = targetUrl.origin;
  const cleanPath = targetUrl.pathname.replace(/\/+$/, '');
  const pathSegments = cleanPath.split('/').filter(Boolean);
  if (pathSegments.length === 0) return null;

  const rawNovelSlug =
    pathSegments.length >= 2 && /^(novel|novels|series|manga|kitap)$/i.test(pathSegments[0])
      ? pathSegments[1].toLowerCase()
      : pathSegments[pathSegments.length - 1].toLowerCase();
  let novelSlug = rawNovelSlug;
  try {
    novelSlug = decodeURIComponent(rawNovelSlug).toLowerCase();
  } catch {
    novelSlug = rawNovelSlug;
  }
  const slugWords = novelSlug.replace(/[-_]+/g, ' ').trim();

  let novelId: number | null = null;
  let discoveredTitle = '';
  let discoveredAuthor = '';
  let rawCoverUrl = '';

  const wpNovels = await fetchJsonSafely<
    Array<{ id?: number; slug?: string; title?: { rendered?: string } | string }>
  >(`${origin}/wp-json/wp/v2/novel?slug=${encodeURIComponent(novelSlug)}`, 4500);

  if (Array.isArray(wpNovels) && wpNovels.length > 0 && typeof wpNovels[0]?.id === 'number') {
    novelId = wpNovels[0].id;
    const t = wpNovels[0].title;
    discoveredTitle = cleanText(
      typeof t === 'string'
        ? t
        : typeof t?.rendered === 'string'
          ? cheerio.load(`<span>${t.rendered}</span>`)('span').text()
          : ''
    );
  }

  interface WebNovelSummary {
    id?: number;
    title?: string;
    slug?: string;
    url?: string;
    author?: string;
    cover_url?: string;
  }

  if (novelId === null && slugWords.length >= 2) {
    const searchRes = await fetchJsonSafely<{ items?: WebNovelSummary[] } | WebNovelSummary[]>(
      `${origin}/wp-json/webnovel/v1/novels?search=${encodeURIComponent(slugWords)}&per_page=25`,
      5000
    );
    const candidates = Array.isArray(searchRes)
      ? searchRes
      : Array.isArray(searchRes?.items)
        ? searchRes.items
        : [];
    const matched =
      candidates.find((item) => item.slug?.toLowerCase() === novelSlug) ||
      candidates.find((item) => {
        if (!item.url) return false;
        try {
          const u = new URL(item.url);
          return u.pathname.replace(/\/+$/, '').toLowerCase().endsWith(`/${novelSlug}`);
        } catch {
          return false;
        }
      });
    if (matched && typeof matched.id === 'number') {
      novelId = matched.id;
      discoveredTitle = cleanText(matched.title || discoveredTitle);
      discoveredAuthor = cleanText(matched.author || '');
      rawCoverUrl = matched.cover_url || '';
    }
  }

  if (novelId === null) {
    return null;
  }

  interface WebNovelChapterItem {
    id?: number;
    title?: string;
    chapter_number?: number | null;
    url?: string;
  }
  interface WebNovelChaptersResponse {
    items?: WebNovelChapterItem[];
    total?: number;
    total_pages?: number;
  }

  const [detailMeta, page1] = await Promise.all([
    fetchJsonSafely<WebNovelSummary>(`${origin}/wp-json/webnovel/v1/novels/${novelId}`, 5000),
    fetchJsonSafely<WebNovelChaptersResponse>(
      `${origin}/wp-json/webnovel/v1/novels/${novelId}/chapters?per_page=200&page=1`,
      6500
    )
  ]);

  if (!page1 || !Array.isArray(page1.items) || page1.items.length === 0) {
    return null;
  }

  if (detailMeta) {
    if (detailMeta.title) discoveredTitle = cleanText(detailMeta.title);
    if (detailMeta.author) discoveredAuthor = cleanText(detailMeta.author);
    if (detailMeta.cover_url) rawCoverUrl = detailMeta.cover_url;
  }

  const coverPromise = rawCoverUrl
    ? fetchCoverDataUrlSafely(rawCoverUrl, targetUrl)
    : Promise.resolve(null);

  const allItems: WebNovelChapterItem[] = [...page1.items];
  const totalPages = Math.min(Math.max(1, Number(page1.total_pages) || 1), 100);

  if (totalPages > 1) {
    const remainingPages: number[] = [];
    for (let p = 2; p <= totalPages; p++) {
      remainingPages.push(p);
    }
    for (let i = 0; i < remainingPages.length; i += 6) {
      const batch = remainingPages.slice(i, i + 6);
      const batchResults = await Promise.all(
        batch.map((p) =>
          fetchJsonSafely<WebNovelChaptersResponse>(
            `${origin}/wp-json/webnovel/v1/novels/${novelId}/chapters?per_page=200&page=${p}`,
            6500
          )
        )
      );
      for (const res of batchResults) {
        if (res && Array.isArray(res.items)) {
          allItems.push(...res.items);
        }
      }
    }
  }

  const seenUrls = new Set<string>();
  const links: DiscoveredLink[] = [];
  for (const item of allItems) {
    if (!item?.url) continue;
    let resolved: URL;
    try {
      resolved = new URL(item.url, targetUrl);
    } catch {
      continue;
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
    resolved.hash = '';
    const canonical = resolved.toString();
    if (seenUrls.has(canonical)) continue;
    seenUrls.add(canonical);

    const chNum =
      typeof item.chapter_number === 'number' && Number.isFinite(item.chapter_number)
        ? item.chapter_number
        : extractChapterNumber(item.title || '', resolved.pathname);
    const title =
      cleanText(item.title || '') || (chNum !== null ? `Bölüm ${chNum}` : 'Bölüm');

    links.push({
      url: canonical,
      title,
      isLikelyChapter: true,
      chapterNumber: chNum
    });
  }

  if (links.length === 0) {
    return null;
  }

  const chapterNums = links
    .map((l) => l.chapterNumber)
    .filter((n): n is number => n !== null && Number.isFinite(n));
  let suggestedReverse = false;
  if (chapterNums.length >= 3) {
    let descCount = 0;
    for (let i = 1; i < chapterNums.length; i++) {
      if (chapterNums[i] < chapterNums[i - 1]) descCount++;
    }
    if (descCount > chapterNums.length * 0.65) {
      suggestedReverse = true;
    }
  }

  // Remember this origin supports fast WP REST chapter fetching
  const existingBases = await discoverWpChapterRestBases(origin);
  wpChapterOriginCache.set(origin, {
    restBases: existingBases,
    preferWpFirst: true,
    expiresAt: Date.now() + 10 * 60_000
  });

  const coverDataUrl = await coverPromise;
  const fallbackTitle =
    discoveredTitle ||
    (slugWords ? slugWords.replace(/\b\w/g, (c) => c.toUpperCase()) : targetUrl.hostname);

  return {
    sourceUrl: targetUrl.toString(),
    title: fallbackTitle,
    author: discoveredAuthor || targetUrl.hostname,
    coverDataUrl,
    links,
    suggestedReverse,
    usedRelay: false
  };
}

async function tryWordPressAndFeedInspect(rawUrl: string): Promise<InspectNovelResult | null> {
  let targetUrl: URL;
  try {
    targetUrl = await assertSafeExternalUrl(rawUrl);
  } catch {
    return null;
  }

  const webNovelResult = await tryWebNovelRestInspect(targetUrl);
  if (webNovelResult && webNovelResult.links.length > 0) {
    return webNovelResult;
  }

  const origin = targetUrl.origin;
  const cleanPath = targetUrl.pathname.replace(/\/+$/, '');
  const pathSegments = cleanPath.split('/').filter(Boolean);
  const rawSlug = pathSegments.length > 0 ? pathSegments[pathSegments.length - 1].toLowerCase() : '';
  let slug = rawSlug;
  try {
    slug = decodeURIComponent(rawSlug).toLowerCase();
  } catch {
    slug = rawSlug;
  }
  const slugWords = slug.replace(/[-_]+/g, ' ').trim();

  let discoveredTitle = '';
  const discoveredAuthor = targetUrl.hostname;
  const rawLinks: DiscoveredLink[] = [];
  const seenUrls = new Set<string>();

  const pushCandidateLink = (
    rawHref: string,
    rawLinkTitle: string,
    fromDedicatedChapterSource: boolean
  ) => {
    let resolved: URL;
    try {
      resolved = new URL(rawHref, targetUrl);
    } catch {
      return;
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return;
    resolved.hash = '';
    const canonical = resolved.toString();
    if (canonical === targetUrl.toString() || seenUrls.has(canonical)) return;

    const title = cleanText(rawLinkTitle);
    if (!title || title.length > 180) return;

    const classified = classifyDiscoveredLink(
      resolved,
      targetUrl,
      title,
      false,
      fromDedicatedChapterSource
    );
    if (!classified.keep) return;

    seenUrls.add(canonical);
    rawLinks.push({
      url: canonical,
      title,
      isLikelyChapter: classified.isLikelyChapter,
      chapterNumber: classified.chapterNumber
    });
  };

  // 1. Try novel-specific RSS / Atom feed first (avoid polluting with site-wide blog feed prematurely)
  if (cleanPath && cleanPath !== '/') {
    try {
      const res = await safeFetchDirect(
        `${origin}${cleanPath}/feed/`,
        MAX_HTML_BYTES,
        {
          Accept:
            'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8'
        },
        4500
      );
      if (!res.isBlocked && res.buffer.length > 0) {
        const xml = res.buffer.toString('utf-8');
        if (xml.includes('<rss') || xml.includes('<feed') || xml.includes('<channel')) {
          const $ = cheerio.load(xml, { xmlMode: true });
          const channelTitle = cleanText(
            $('channel > title').first().text() || $('feed > title').first().text() || ''
          );
          if (channelTitle && !discoveredTitle) {
            discoveredTitle = channelTitle;
          }

          $('item, entry').each((_idx, el) => {
            const itemTitle = cleanText($(el).find('title').first().text() || '');
            const linkAttr = $(el).find('link').first().attr('href') || '';
            const linkText = cleanText($(el).find('link').first().text() || '');
            const href = linkAttr || linkText;
            if (href && itemTitle) {
              pushCandidateLink(href, itemTitle, true);
            }
          });
        }
      }
    } catch {
      // Continue to WP REST API
    }
  }

  // 2. Try WordPress REST API (/wp-json), prioritizing dedicated chapter post types before generic posts
  if (rawLinks.length < 3) {
    const restBases = await discoverWpChapterRestBases(origin);
    const dedicatedBases = restBases.filter((b) => b !== 'posts');
    const wpEndpoints: Array<{ url: string; dedicated: boolean }> = [];

    for (const base of dedicatedBases) {
      if (slugWords && slugWords.length >= 3) {
        wpEndpoints.push({
          url: `${origin}/wp-json/wp/v2/${encodeURIComponent(base)}?search=${encodeURIComponent(slugWords)}&per_page=100`,
          dedicated: true
        });
      }
      wpEndpoints.push({
        url: `${origin}/wp-json/wp/v2/${encodeURIComponent(base)}?per_page=100`,
        dedicated: true
      });
    }

    if (slugWords && slugWords.length >= 3) {
      wpEndpoints.push({
        url: `${origin}/wp-json/wp/v2/posts?search=${encodeURIComponent(slugWords)}&per_page=100`,
        dedicated: false
      });
    }
    wpEndpoints.push({
      url: `${origin}/wp-json/wp/v2/posts?per_page=100`,
      dedicated: false
    });

    for (const ep of wpEndpoints.slice(0, 6)) {
      try {
        const json = await fetchJsonSafely<
          Array<{
            link?: string;
            title?: { rendered?: string } | string;
          }>
        >(ep.url, 4500);
        if (!Array.isArray(json)) continue;

        for (const entry of json) {
          if (!entry || typeof entry.link !== 'string') continue;
          const rawEntryTitle =
            typeof entry.title === 'string'
              ? entry.title
              : typeof entry.title?.rendered === 'string'
                ? cheerio.load(`<span>${entry.title.rendered}</span>`)('span').text()
                : '';
          if (rawEntryTitle) {
            pushCandidateLink(entry.link, rawEntryTitle, ep.dedicated);
          }
        }

        const slugMatchCount =
          slug && slug.length >= 3
            ? rawLinks.filter((l) => l.url.toLowerCase().includes(slug)).length
            : 0;
        const chapterHintCount = rawLinks.filter((l) => l.isLikelyChapter).length;
        if (slugMatchCount >= 3 || (ep.dedicated && chapterHintCount >= 3)) {
          break;
        }
      } catch {
        // Continue trying next WP endpoint
      }
    }
  }

  if (rawLinks.length === 0) {
    return null;
  }

  // If inspecting a specific novel slug and site-wide feed/wp-json returned mixed posts,
  // narrow down to links matching the novel slug or likely chapter links.
  let filteredLinks = rawLinks;
  if (slug && slug.length >= 3) {
    const slugMatches = rawLinks.filter((l) => l.url.toLowerCase().includes(slug));
    if (slugMatches.length >= 2) {
      filteredLinks = slugMatches;
    } else if (!rawLinks.some((l) => l.isLikelyChapter)) {
      // Avoid returning unrelated site blog posts as novel chapters
      return null;
    }
  }

  const normalized = reorderIfTopLatestBox(filteredLinks);
  const fallbackTitle =
    discoveredTitle ||
    (slugWords
      ? slugWords.replace(/\b\w/g, (c) => c.toUpperCase())
      : targetUrl.hostname);

  return {
    sourceUrl: targetUrl.toString(),
    title: fallbackTitle,
    author: discoveredAuthor,
    coverDataUrl: null,
    links: normalized.links,
    suggestedReverse: normalized.suggestedReverse,
    usedRelay: false
  };
}

export async function inspectNovelUrl(rawUrl: string): Promise<InspectNovelResult> {
  const direct = await safeFetchDirectWithRetry(rawUrl, MAX_HTML_BYTES, {}, FETCH_TIMEOUT_MS, 2);

  let finalUrl: string;
  let usedRelay = false;
  let parsedRaw: {
    title: string;
    author: string;
    rawCoverSrc: string;
    rawLinks: DiscoveredLink[];
  };

  if (!direct.isBlocked) {
    finalUrl = direct.finalUrl;
    parsedRaw = await parseInspectFromHtmlRaw(finalUrl, direct.buffer.toString('utf-8'));
  } else {
    let triedWpInspect = false;
    if (direct.isCloudflare) {
      triedWpInspect = true;
      try {
        const wpFast = await tryWordPressAndFeedInspect(direct.finalUrl);
        if (wpFast && wpFast.links.length > 0) {
          return wpFast;
        }
      } catch {
        // Fall through to browser relay
      }
    }

    usedRelay = true;
    try {
      const relayTimeout = direct.isCloudflare ? CLOUDFLARE_RELAY_TIMEOUT_MS : RELAY_TIMEOUT_MS;
      const relay = await fetchViaBrowserRelay(direct.finalUrl, relayTimeout);
      finalUrl = relay.finalUrl;
      parsedRaw = await parseInspectFromMarkdownRaw(finalUrl, relay.markdown);

      const likelyChaptersCount = parsedRaw.rawLinks.filter((l) => l.isLikelyChapter).length;
      if ((parsedRaw.rawLinks.length === 0 || likelyChaptersCount === 0) && !triedWpInspect) {
        triedWpInspect = true;
        const wpFallback = await tryWordPressAndFeedInspect(direct.finalUrl);
        if (wpFallback && wpFallback.links.length > 0) {
          return wpFallback;
        }
      }
    } catch (relayErr) {
      if (!triedWpInspect) {
        try {
          const wpFallback = await tryWordPressAndFeedInspect(direct.finalUrl);
          if (wpFallback && wpFallback.links.length > 0) {
            return wpFallback;
          }
        } catch {
          // Ignore WP fallback error
        }
      }
      if (direct.isCloudflare && relayErr instanceof ScraperError) {
        throw new ScraperError(relayErr.message, relayErr.statusCode, true);
      }
      throw relayErr;
    }
  }

  const baseUrl = new URL(finalUrl);
  const coverPromise = fetchCoverDataUrlSafely(parsedRaw.rawCoverSrc, baseUrl);

  let combinedRawLinks = parsedRaw.rawLinks;
  let normalized = reorderIfTopLatestBox(combinedRawLinks);

  // If the page has real multi-page TOC links (e.g. ?page=2..N) and gap filling didn't already expand it,
  // crawl remaining pages (or last page + page 2 for huge TOCs) to capture all chapters.
  const hasPlaceholders = normalized.links.some((l) => l.isGeneratedPlaceholder);
  if (!hasPlaceholders) {
    const tocPages = extractTocPaginationUrls(finalUrl, combinedRawLinks);
    if (tocPages.length > 0) {
      const pagesToFetch =
        tocPages.length <= 6
          ? tocPages
          : [tocPages[0], tocPages[tocPages.length - 1]];
      const extraLists = await Promise.all(
        pagesToFetch.map((p) => fetchExtraTocPageLinks(p.url, usedRelay))
      );
      combinedRawLinks = mergeChapterLinks(combinedRawLinks, extraLists);
      normalized = reorderIfTopLatestBox(combinedRawLinks);
    }
  }

  const coverDataUrl = await coverPromise;

  return {
    sourceUrl: finalUrl,
    title: parsedRaw.title,
    author: parsedRaw.author,
    coverDataUrl,
    links: normalized.links,
    suggestedReverse: normalized.suggestedReverse,
    usedRelay
  };
}

export async function inspectNovelFromHtml(
  rawHtml: string,
  rawBaseUrl?: string
): Promise<InspectNovelResult> {
  const trimmedHtml = typeof rawHtml === 'string' ? rawHtml.trim() : '';
  if (!trimmedHtml || trimmedHtml.length < 20) {
    throw new ScraperError('Lütfen geçerli bir sayfa HTML kaynağı yapıştırın.', 400);
  }
  if (Buffer.byteLength(trimmedHtml, 'utf8') > MAX_HTML_BYTES) {
    throw new ScraperError('Yapıştırılan HTML boyutu izin verilen sınırı aşıyor.', 413);
  }
  if (isChallengeHtml(trimmedHtml)) {
    throw new ScraperError(
      'Yapıştırılan HTML bir Cloudflare / CAPTCHA bekleme sayfasına ait. Lütfen doğrulamayı geçip açılan roman sayfasının HTML kaynağını kopyalayın.',
      400
    );
  }

  const $ = cheerio.load(trimmedHtml);
  let effectiveUrl: string | null = null;

  if (rawBaseUrl && rawBaseUrl.trim()) {
    const candidate = rawBaseUrl.trim();
    const withProto =
      candidate.startsWith('http://') || candidate.startsWith('https://')
        ? candidate
        : `https://${candidate}`;
    effectiveUrl = (await assertSafeExternalUrl(withProto)).toString();
  }

  if (!effectiveUrl) {
    const metaCandidates = [
      $('base[href]').first().attr('href'),
      $('link[rel="canonical"]').first().attr('href'),
      $('meta[property="og:url"]').first().attr('content')
    ];
    for (const candidate of metaCandidates) {
      if (!candidate) continue;
      try {
        const parsed = await assertSafeExternalUrl(candidate.trim());
        effectiveUrl = parsed.toString();
        break;
      } catch {
        // Try next metadata candidate
      }
    }
  }

  if (!effectiveUrl) {
    // Infer dominant origin from absolute <a href> links inside the pasted HTML
    const originCounts = new Map<string, number>();
    $('a[href^="http://"], a[href^="https://"]').each((_idx, el) => {
      const href = $(el).attr('href');
      if (!href) return;
      try {
        const u = new URL(href);
        originCounts.set(u.origin, (originCounts.get(u.origin) || 0) + 1);
      } catch {
        // Ignore malformed href
      }
    });
    const sortedOrigins = Array.from(originCounts.entries()).sort((a, b) => b[1] - a[1]);
    for (const [origin] of sortedOrigins.slice(0, 3)) {
      try {
        effectiveUrl = (await assertSafeExternalUrl(`${origin}/`)).toString();
        break;
      } catch {
        // Skip unsafe/local origins
      }
    }
  }

  const finalUrl = effectiveUrl || 'https://pasted-source.invalid/';
  const parsedRaw = await parseInspectFromHtmlRaw(finalUrl, trimmedHtml);
  const normalized = reorderIfTopLatestBox(parsedRaw.rawLinks);

  let coverDataUrl: string | null = null;
  if (effectiveUrl && parsedRaw.rawCoverSrc) {
    try {
      coverDataUrl = await fetchCoverDataUrlSafely(parsedRaw.rawCoverSrc, new URL(effectiveUrl));
    } catch {
      coverDataUrl = null;
    }
  }

  return {
    sourceUrl: effectiveUrl || '',
    title: parsedRaw.title,
    author: parsedRaw.author,
    coverDataUrl,
    links: normalized.links,
    suggestedReverse: normalized.suggestedReverse,
    usedRelay: false
  };
}

interface DomLikeNode {
  type?: string;
  data?: string;
  tagName?: string;
  children?: DomLikeNode[];
}

function serializeSafeInline(el: DomLikeNode): string {
  if (el.type === 'text') {
    return escapeHtml(el.data || '');
  }
  if (el.type !== 'tag') return '';
  const tag = (el.tagName || '').toLowerCase();
  if (tag === 'br') return '<br />';

  const childrenHtml = (el.children || [])
    .map((child) => serializeSafeInline(child))
    .join('');

  if (tag === 'strong' || tag === 'b') return `<strong>${childrenHtml}</strong>`;
  if (tag === 'em' || tag === 'i') return `<em>${childrenHtml}</em>`;
  return childrenHtml;
}

const NAV_LINE_NOISE =
  /^(?:önceki bölüm|sonraki bölüm|previous chapter|next chapter|içindekiler|ana sayfa|önceki|sonraki|prev|next|chapter list|bölüm listesi|table of contents|yorum yap|yorum yaz|yorumlar|giriş yap|kayıt ol|tüm hakları saklıdır|gizlilik politikası|çerez politikası)$/i;

const NEXT_CONTENT_KEY_SCORE: Record<string, number> = {
  content: 5,
  chaptercontent: 6,
  body: 5,
  html: 4,
  text: 4,
  rendered: 4,
  paragraphs: 5,
  contenthtml: 6,
  contenttext: 5
};

function countWords(plainText: string): number {
  const cleaned = cleanText(plainText);
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).length;
}

function convertHtmlOrPlainStringToSafeBlocks(rawValue: string): {
  blocks: string[];
  wordCount: number;
} {
  const trimmed = rawValue.trim();
  if (!trimmed) return { blocks: [], wordCount: 0 };

  const blocks: string[] = [];
  let wordCount = 0;

  if (/<(?:p|div|br|h[1-4]|blockquote)\b/i.test(trimmed)) {
    const frag = cheerio.load(`<div id="__obl_frag">${trimmed}</div>`);
    frag('script, style, noscript, iframe, nav, footer, aside').remove();
    const nodes = frag('#__obl_frag').find('p, h1, h2, h3, h4, blockquote, hr');
    if (nodes.length > 0) {
      nodes.each((_idx, node) => {
        const domNode = node as unknown as DomLikeNode;
        const tag = (domNode.tagName || '').toLowerCase();
        if (tag === 'hr') {
          blocks.push('<hr />');
          return;
        }
        const plain = cleanText(frag(node).text());
        if (!plain || NAV_LINE_NOISE.test(plain)) return;
        const safeInner = (domNode.children || [])
          .map((child) => serializeSafeInline(child))
          .join('')
          .trim();
        if (!safeInner) return;
        if (tag === 'h1' || tag === 'h2') blocks.push(`<h2>${safeInner}</h2>`);
        else if (tag === 'h3' || tag === 'h4') blocks.push(`<h3>${safeInner}</h3>`);
        else if (tag === 'blockquote') blocks.push(`<blockquote><p>${safeInner}</p></blockquote>`);
        else blocks.push(`<p>${safeInner}</p>`);
        wordCount += countWords(plain);
      });
    }
    if (blocks.length === 0) {
      const withNewlines = trimmed
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li|h[1-6])>/gi, '\n');
      const stripped = cheerio.load(`<div>${withNewlines}</div>`)('div').text();
      stripped
        .split(/\n+/)
        .map((line) => cleanText(line))
        .filter((line) => line.length > 0 && !NAV_LINE_NOISE.test(line))
        .forEach((line) => {
          blocks.push(`<p>${escapeHtml(line)}</p>`);
          wordCount += countWords(line);
        });
    }
  } else {
    const splitRegex = /\r?\n\s*\r?\n/.test(trimmed) ? /\r?\n\s*\r?\n/ : /\r?\n+/;
    trimmed
      .split(splitRegex)
      .map((line) => cleanText(line))
      .filter((line) => line.length > 0 && !NAV_LINE_NOISE.test(line))
      .forEach((line) => {
        blocks.push(`<p>${escapeHtml(line)}</p>`);
        wordCount += countWords(line);
      });
  }

  return { blocks, wordCount };
}

function extractChapterFromNextData(
  nextDataRaw: string,
  fallbackTitle: string
): { title: string; blocks: string[]; wordCount: number } | null {
  if (!nextDataRaw || nextDataRaw.length > 4_000_000) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(nextDataRaw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const rootObj =
    (parsed as { props?: { pageProps?: unknown } }).props?.pageProps ?? parsed;

  let discoveredTitle = '';
  let bestCandidate: { blocks: string[]; wordCount: number; score: number } | null = null;

  const queue: Array<{ key: string; val: unknown; depth: number; inChapterHint: boolean }> = [
    { key: 'pageProps', val: rootObj, depth: 0, inChapterHint: false }
  ];
  let visited = 0;

  while (queue.length > 0 && visited < 2500) {
    const { key, val, depth, inChapterHint } = queue.shift()!;
    visited++;
    if (depth > 8 || val === null || val === undefined) continue;

    const lowerKey = key.toLowerCase();
    const isChapterContext =
      inChapterHint || /chapter|bolum|episode|article|post|story/.test(lowerKey);

    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (
        !discoveredTitle &&
        isChapterContext &&
        /^(?:chapter_?title|title|name|heading|chaptername|bolumadi|baslik)$/.test(lowerKey) &&
        trimmed.length >= 2 &&
        trimmed.length <= 180
      ) {
        discoveredTitle = cleanText(trimmed);
      }

      const keyBonus = NEXT_CONTENT_KEY_SCORE[lowerKey] || 0;
      if (
        trimmed.length >= 160 &&
        !/^https?:\/\//i.test(trimmed) &&
        !/^\s*[\[{]/.test(trimmed) &&
        (keyBonus > 0 || trimmed.includes('\n') || /<p[\s>]/i.test(trimmed))
      ) {
        const converted = convertHtmlOrPlainStringToSafeBlocks(trimmed);
        if (converted.wordCount >= 25 && converted.blocks.length >= 1) {
          const score =
            converted.wordCount +
            converted.blocks.length * 12 +
            keyBonus * 40 +
            (isChapterContext ? 60 : 0);
          if (!bestCandidate || score > bestCandidate.score) {
            bestCandidate = { ...converted, score };
          }
        }
      }
      continue;
    }

    if (Array.isArray(val)) {
      if (val.length >= 2 && val.length <= 2000) {
        const stringParts: string[] = [];
        for (const el of val) {
          if (typeof el === 'string' && cleanText(el).length > 0) {
            stringParts.push(cleanText(el));
          } else if (el && typeof el === 'object' && !Array.isArray(el)) {
            const rec = el as Record<string, unknown>;
            const innerText =
              (typeof rec.text === 'string' && rec.text) ||
              (typeof rec.content === 'string' && rec.content) ||
              (typeof rec.value === 'string' && rec.value) ||
              '';
            if (cleanText(innerText).length > 0) {
              stringParts.push(cleanText(innerText));
            }
          }
        }
        if (stringParts.length >= Math.max(2, Math.floor(val.length * 0.5))) {
          const joined = stringParts.join('\n\n');
          if (joined.length >= 160) {
            const converted = convertHtmlOrPlainStringToSafeBlocks(joined);
            if (converted.wordCount >= 25) {
              const keyBonus = NEXT_CONTENT_KEY_SCORE[lowerKey] || 2;
              const score =
                converted.wordCount +
                converted.blocks.length * 15 +
                keyBonus * 40 +
                (isChapterContext ? 60 : 0);
              if (!bestCandidate || score > bestCandidate.score) {
                bestCandidate = { ...converted, score };
              }
            }
          }
        }
      }
      for (const item of val.slice(0, 40)) {
        if (item && typeof item === 'object') {
          queue.push({ key, val: item, depth: depth + 1, inChapterHint: isChapterContext });
        }
      }
      continue;
    }

    if (typeof val === 'object') {
      for (const [childKey, childVal] of Object.entries(val as Record<string, unknown>)) {
        queue.push({
          key: childKey,
          val: childVal,
          depth: depth + 1,
          inChapterHint: isChapterContext
        });
      }
    }
  }

  if (!bestCandidate) return null;
  return {
    title: discoveredTitle || fallbackTitle,
    blocks: bestCandidate.blocks,
    wordCount: bestCandidate.wordCount
  };
}

function isLikelyUiNoiseNode($: cheerio.CheerioAPI, node: Parameters<cheerio.CheerioAPI>[0]): boolean {
  const el = $(node);
  if (
    el.closest(
      '[class*="comment"], [id*="comment"], [class*="disqus"], [id*="disqus"], [class*="cookie"], [id*="cookie"], [class*="sidebar"], [id*="sidebar"], [class*="navbar"], [class*="footer"], [id*="footer"], [class*="header"], [id*="header"], [class*="share"], [class*="social"], [class*="related"]'
    ).length > 0
  ) {
    return true;
  }
  const plain = cleanText(el.text());
  if (!plain || NAV_LINE_NOISE.test(plain)) return true;
  const linkTextLen = cleanText(el.find('a').text()).length;
  if (linkTextLen > 0 && linkTextLen >= plain.length * 0.6) {
    return true;
  }
  return false;
}

function extractMeaningfulParagraphFallback($: cheerio.CheerioAPI): {
  blocks: string[];
  wordCount: number;
} {
  const scopeSelectors = ['main p', 'article p', 'body p'];
  let bestBlocks: string[] = [];
  let bestWords = 0;

  for (const sel of scopeSelectors) {
    const blocks: string[] = [];
    let words = 0;
    $(sel).each((_idx, node) => {
      if (isLikelyUiNoiseNode($, node)) return;
      const domNode = node as unknown as DomLikeNode;
      const plain = cleanText($(node).text());
      if (plain.length < 18) return;
      const safeInner = (domNode.children || [])
        .map((child) => serializeSafeInline(child))
        .join('')
        .trim();
      if (!safeInner) return;
      blocks.push(`<p>${safeInner}</p>`);
      words += plain.split(/\s+/).filter(Boolean).length;
    });
    if (words > bestWords) {
      bestWords = words;
      bestBlocks = blocks;
    }
    if (bestWords >= 60) break;
  }

  return { blocks: bestBlocks, wordCount: bestWords };
}

function extractChapterFromHtml(finalUrl: string, html: string): ExtractedChapterResult {
  const $ = cheerio.load(html);
  const nextDataRaw = $('script#__NEXT_DATA__').first().html() || '';

  const title =
    cleanText(
      $(
        '.chapter-title, .chr-title, .entry-title, h1.tit, article h1, main h1, h1'
      )
        .first()
        .text() || ''
    ) ||
    cleanText($('h2').first().text() || '') ||
    cleanText($('title').text() || '') ||
    'Bölüm';

  $(
    'script, style, noscript, iframe, object, embed, form, button, input, select, textarea, nav, header, footer, aside, svg, link, meta, .comments, #comments, .comment-respond, .comments-area, .comment-list, .comment-box, .comment-section, #respond, #disqus_thread, .ads, .advertisement, .adsbygoogle, .share, .sharedaddy, .social, .chapter-nav, .nav-links, .navigation, .breadcrumb, .wp-post-navigation, .next-prev, .prev-next, .menu, .navbar, .nav-menu, .site-header, .site-footer, .cookie-banner, .cookie-notice, .related-posts, .similar-posts, [role="navigation"], [role="banner"], [role="contentinfo"]'
  ).remove();

  const candidateSelectors = [
    '#chapter-content',
    '.chapter-content',
    '.reading-content',
    '#chr-content',
    '.chr-c',
    '.epcontent',
    '.entry-content',
    '.post-content',
    '#content .text-left',
    'article',
    'main',
    '#content'
  ];

  let bestNode: Parameters<typeof $>[0] = $('body').get(0) ?? 'body';
  let bestScore = -1;

  for (const selector of candidateSelectors) {
    $(selector).each((_idx, node) => {
      const pCount = $(node).find('p').length;
      const textLen = cleanText($(node).text()).length;
      const score = textLen + pCount * 120;
      if (textLen > 120 && score > bestScore) {
        bestScore = score;
        bestNode = node;
      }
    });
  }

  if (bestScore < 120) {
    $('div, section').each((_idx, node) => {
      if (isLikelyUiNoiseNode($, node)) return;
      const validPs = $(node)
        .children('p')
        .filter((_pIdx, pEl) => !isLikelyUiNoiseNode($, pEl));
      const pCount = validPs.length;
      const textLen = cleanText(validPs.text()).length;
      const score = textLen + pCount * 150;
      if (score > bestScore) {
        bestScore = score;
        bestNode = node;
      }
    });
  }

  const bestContainer = $(bestNode);
  const blocks: string[] = [];
  let wordCount = 0;
  const blockNodes = bestContainer.find('p, h1, h2, h3, h4, blockquote, li, hr');

  if (blockNodes.length > 0) {
    blockNodes.each((_idx, node) => {
      const domNode = node as unknown as DomLikeNode;
      const tag = (domNode.tagName || '').toLowerCase();
      if (tag === 'hr') {
        blocks.push('<hr />');
        return;
      }
      if ($(node).parent().closest('blockquote, li').length > 0 && tag === 'p') {
        return;
      }

      if (isLikelyUiNoiseNode($, node)) return;

      const plain = cleanText($(node).text());
      if (!plain || NAV_LINE_NOISE.test(plain)) return;

      const safeInner = (domNode.children || [])
        .map((child) => serializeSafeInline(child))
        .join('')
        .trim();

      if (!safeInner) return;

      if (tag === 'h1' || tag === 'h2') {
        blocks.push(`<h2>${safeInner}</h2>`);
      } else if (tag === 'h3' || tag === 'h4') {
        blocks.push(`<h3>${safeInner}</h3>`);
      } else if (tag === 'blockquote') {
        blocks.push(`<blockquote><p>${safeInner}</p></blockquote>`);
      } else {
        blocks.push(`<p>${safeInner}</p>`);
      }
      wordCount += countWords(plain);
    });
  }

  if (blocks.length === 0 && bestScore >= 120) {
    const rawHtml = bestContainer.html() || '';
    const textWithBreaks = rawHtml
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:div|p|li)>/gi, '\n');
    const stripped = cheerio.load(`<div>${textWithBreaks}</div>`)('div').text();
    stripped
      .split(/\n+/)
      .map((line) => cleanText(line))
      .filter((line) => line.length > 0 && !NAV_LINE_NOISE.test(line))
      .forEach((line) => {
        blocks.push(`<p>${escapeHtml(line)}</p>`);
        wordCount += countWords(line);
      });
  }

  let finalTitle = title;
  let finalBlocks = blocks;

  // Next.js (__NEXT_DATA__) fallback when standard selectors miss or contain only SPA shell text
  if (nextDataRaw && (bestScore < 120 || wordCount < 35)) {
    const nextExtracted = extractChapterFromNextData(nextDataRaw, title);
    if (
      nextExtracted &&
      nextExtracted.wordCount > Math.max(25, Math.floor(wordCount * 1.4))
    ) {
      finalTitle = nextExtracted.title || title;
      finalBlocks = nextExtracted.blocks;
      wordCount = nextExtracted.wordCount;
    }
  } else if (nextDataRaw && wordCount < 120) {
    const nextExtracted = extractChapterFromNextData(nextDataRaw, title);
    if (nextExtracted && nextExtracted.wordCount > wordCount * 2) {
      finalTitle = nextExtracted.title || title;
      finalBlocks = nextExtracted.blocks;
      wordCount = nextExtracted.wordCount;
    }
  }

  // Meaningful <p> fallback across document when standard containers & __NEXT_DATA__ didn't deliver prose
  if (finalBlocks.length === 0 || wordCount < 25) {
    const pFallback = extractMeaningfulParagraphFallback($);
    if (pFallback.wordCount > wordCount && pFallback.blocks.length > 0) {
      finalBlocks = pFallback.blocks;
      wordCount = pFallback.wordCount;
    }
  }

  const contentHtml = finalBlocks.join('\n');

  return {
    url: finalUrl,
    title: finalTitle,
    contentHtml: contentHtml || '<p>(Bu bölümde okunabilir metin bulunamadı.)</p>',
    wordCount,
    usedRelay: false
  };
}

function formatMarkdownInlineToSafeHtml(rawLine: string): string {
  // Strip markdown link syntax keeping visible text, strip image syntax
  const withoutImages = rawLine.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  const withLinkLabels = withoutImages.replace(
    /\[([^\]]+)\]\((?:https?:\/\/|\/|#)[^)]*\)/g,
    '$1'
  );
  let escaped = escapeHtml(withLinkLabels);
  escaped = escaped.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  escaped = escaped.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  escaped = escaped.replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,!?;:]|$)/g, '$1<em>$2</em>');
  return escaped.trim();
}

const MD_FOOTER_STOP =
  /^(?:#{1,6}\s*)?(?:comments|yorumlar|leave a reply|bir yanıt bırakın|related posts|benzer yazılar|copyright\s*©|©\s*\d{4})/i;

function extractChapterFromMarkdown(finalUrl: string, markdown: string): ExtractedChapterResult {
  const { metaTitle, body } = stripJinaEnvelope(markdown);
  const rawParagraphs = body.split(/\r?\n\s*\r?\n/);

  let title = metaTitle || 'Bölüm';
  const blocks: string[] = [];
  let startedStory = false;
  let totalWords = 0;

  for (const rawBlock of rawParagraphs) {
    const trimmed = rawBlock.trim();
    if (!trimmed) continue;

    // Skip image-only lines
    if (/^\[?!\[[^\]]*\]\([^)]*\)\]?(?:\([^)]*\))?$/.test(trimmed)) {
      continue;
    }

    // Strip markdown links to evaluate plain readability
    const plain = cleanText(
      trimmed
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/^#{1,6}\s+/, '')
    );

    if (!plain || NAV_LINE_NOISE.test(plain)) continue;
    if (startedStory && MD_FOOTER_STOP.test(plain)) break;

    // Detect lines that are purely navigation link bars (e.g. * [Home](...) [Prev](...) [Next](...))
    const linkMatches = trimmed.match(/\[[^\]]+\]\([^)]+\)/g) || [];
    const nonLinkTextLen = cleanText(
      trimmed.replace(/\[[^\]]+\]\([^)]+\)/g, '').replace(/[*•|\-_/]/g, '')
    ).length;
    if (linkMatches.length >= 2 && nonLinkTextLen < 20) {
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingText = cleanText(headingMatch[2]);
      if (!startedStory && title === (metaTitle || 'Bölüm')) {
        title = headingText;
      }
      startedStory = true;
      const safe = formatMarkdownInlineToSafeHtml(headingText);
      if (safe) {
        blocks.push(level <= 2 ? `<h2>${safe}</h2>` : `<h3>${safe}</h3>`);
        totalWords += plain.split(/\s+/).filter(Boolean).length;
      }
      continue;
    }

    if (/^(?:---|\*\*\*|___)$/.test(trimmed)) {
      if (startedStory) blocks.push('<hr />');
      continue;
    }

    // Handle single-line breaks inside a paragraph block
    const subLines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    for (const line of subLines) {
      const linePlain = cleanText(line.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'));
      if (!linePlain || NAV_LINE_NOISE.test(linePlain)) continue;
      if (!startedStory && linePlain.length < 35 && /^\[.+\]\(.+\)$/.test(line)) {
        continue;
      }

      if (line.startsWith('>')) {
        startedStory = true;
        const safeQuote = formatMarkdownInlineToSafeHtml(line.replace(/^>\s*/, ''));
        if (safeQuote) {
          blocks.push(`<blockquote><p>${safeQuote}</p></blockquote>`);
          totalWords += linePlain.split(/\s+/).filter(Boolean).length;
        }
        continue;
      }

      startedStory = true;
      const safeLine = formatMarkdownInlineToSafeHtml(line);
      if (safeLine) {
        blocks.push(`<p>${safeLine}</p>`);
        totalWords += linePlain.split(/\s+/).filter(Boolean).length;
      }
    }
  }

  return {
    url: finalUrl,
    title: title.replace(/\s*[|\-–—]\s*[^|\-–—]{2,40}$/, '').trim() || title,
    contentHtml:
      blocks.length > 0
        ? blocks.join('\n')
        : '<p>(Bu bölümde okunabilir metin bulunamadı.)</p>',
    wordCount: totalWords,
    usedRelay: true
  };
}

async function tryWordPressAndFeedChapter(rawUrl: string): Promise<ExtractedChapterResult | null> {
  let targetUrl: URL;
  try {
    targetUrl = await assertSafeExternalUrl(rawUrl);
  } catch {
    return null;
  }

  const origin = targetUrl.origin;
  const cleanPath = targetUrl.pathname.replace(/\/+$/, '');
  const segments = cleanPath.split('/').filter(Boolean);
  const rawSlug = segments.length > 0 ? segments[segments.length - 1] : '';
  let slug = rawSlug;
  try {
    slug = decodeURIComponent(rawSlug);
  } catch {
    slug = rawSlug;
  }

  // 1. Try WordPress REST API by slug across chapter post types first, then posts
  if (slug) {
    const restBases = await discoverWpChapterRestBases(origin);
    const orderedBases = [...restBases];
    if (/\/(chapter|bolum)\//i.test(cleanPath) && !orderedBases.includes('chapter')) {
      orderedBases.unshift('chapter');
    }

    for (const restBase of orderedBases) {
      try {
        const wpRes = await safeFetchDirect(
          `${origin}/wp-json/wp/v2/${encodeURIComponent(restBase)}?slug=${encodeURIComponent(slug)}`,
          MAX_HTML_BYTES,
          { Accept: 'application/json' },
          4500
        );
        if (!wpRes.isBlocked && wpRes.buffer.length > 0) {
          const posts = JSON.parse(wpRes.buffer.toString('utf-8')) as Array<{
            title?: { rendered?: string };
            content?: { rendered?: string };
          }>;
          const first = Array.isArray(posts) ? posts[0] : undefined;
          const contentHtml = first?.content?.rendered || '';
          const postTitle = first?.title?.rendered || '';
          if (contentHtml.trim().length > 80) {
            const wrapped = `<html><body><h1>${postTitle || 'Bölüm'}</h1><article>${contentHtml}</article></body></html>`;
            const extracted = extractChapterFromHtml(targetUrl.toString(), wrapped);
            if (extracted.wordCount > 20) {
              wpChapterOriginCache.set(origin, {
                restBases: orderedBases,
                preferWpFirst: true,
                expiresAt: Date.now() + 10 * 60_000
              });
              return { ...extracted, usedRelay: false };
            }
          }
        }
      } catch {
        // Try next WP post type
      }
    }
  }

  // 2. Fallback to single-post RSS feed
  if (cleanPath && cleanPath !== '/') {
    try {
      const feedRes = await safeFetchDirect(
        `${origin}${cleanPath}/feed/`,
        MAX_HTML_BYTES,
        { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9' },
        4500
      );
      if (!feedRes.isBlocked && feedRes.buffer.length > 0) {
        const xml = feedRes.buffer.toString('utf-8');
        const $ = cheerio.load(xml, { xmlMode: true });
        const item = $('item, entry').first();
        const itemTitle = cleanText(item.find('title').first().text() || '');
        const encoded =
          item.find('content\\:encoded').first().text() ||
          item.find('content').first().text() ||
          item.find('description').first().text() ||
          '';
        if (encoded.trim().length > 80) {
          const wrapped = `<html><body><h1>${escapeHtml(itemTitle || 'Bölüm')}</h1><article>${encoded}</article></body></html>`;
          const extracted = extractChapterFromHtml(targetUrl.toString(), wrapped);
          if (extracted.wordCount > 20) {
            return { ...extracted, usedRelay: false };
          }
        }
      }
    } catch {
      // Ignore fallback error
    }
  }

  return null;
}

async function safeFetchDirectWithRetry(
  rawUrl: string,
  maxBytes: number,
  extraHeaders: Record<string, string> = {},
  timeoutMs = FETCH_TIMEOUT_MS,
  maxRetries = 2
) {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await safeFetchDirect(rawUrl, maxBytes, extraHeaders, timeoutMs);
      const isTransientStatus = res.status === 429 || res.status === 504;
      if (isTransientStatus && !res.isCloudflare && attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      const status = err instanceof ScraperError ? err.statusCode : 500;
      const isNonRetryable =
        err instanceof ScraperError &&
        (err.isCloudflareBlocked || (status >= 400 && status < 500 && status !== 429 && status !== 408));
      if (isNonRetryable || attempt >= maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw lastErr instanceof Error ? lastErr : new ScraperError('Sayfa alınamadı.', 504);
}

export async function fetchChapterContent(
  rawUrl: string,
  options?: { maxRetries?: number }
): Promise<ExtractedChapterResult> {
  const maxRetries = typeof options?.maxRetries === 'number' ? Math.max(0, options.maxRetries) : 2;
  const direct = await safeFetchDirectWithRetry(
    rawUrl,
    MAX_HTML_BYTES,
    {},
    FETCH_TIMEOUT_MS,
    maxRetries
  );

  if (!direct.isBlocked) {
    const html = direct.buffer.toString('utf-8');
    return extractChapterFromHtml(direct.finalUrl, html);
  }

  let triedWpChapter = false;
  try {
    const origin = new URL(direct.finalUrl).origin;
    if (getCachedWpOrigin(origin)?.preferWpFirst) {
      triedWpChapter = true;
      const wpFast = await tryWordPressAndFeedChapter(direct.finalUrl);
      if (wpFast) return wpFast;
    }
  } catch {
    // Ignore URL parse error
  }

  try {
    const relayTimeout = direct.isCloudflare ? CLOUDFLARE_RELAY_TIMEOUT_MS : RELAY_TIMEOUT_MS;
    const relay = await fetchViaBrowserRelay(direct.finalUrl, relayTimeout);
    return extractChapterFromMarkdown(relay.finalUrl, relay.markdown);
  } catch (relayErr) {
    if (!triedWpChapter) {
      try {
        const wpFallback = await tryWordPressAndFeedChapter(direct.finalUrl);
        if (wpFallback) {
          return wpFallback;
        }
      } catch {
        // Ignore WP fallback error
      }
    }
    if (direct.isCloudflare) {
      const status =
        direct.status === 403 || direct.status === 503
          ? direct.status
          : relayErr instanceof ScraperError
            ? relayErr.statusCode
            : 403;
      throw new ScraperError(
        `Cloudflare (${status}) koruması algılandı. İndirme otomatik duraklatıldı; Tarayıcı Yer İmi (Bookmarklet) ile indirebilirsiniz.`,
        status,
        true
      );
    }
    throw relayErr;
  }
}

export async function fetchRawHtmlSource(rawUrl: string): Promise<{
  finalUrl: string;
  html: string;
}> {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) {
    throw new ScraperError('Lütfen geçerli bir sayfa adresi (URL) girin.', 400);
  }
  const normalizedUrl =
    trimmed.startsWith('http://') || trimmed.startsWith('https://')
      ? trimmed
      : `https://${trimmed}`;

  const direct = await safeFetchDirect(normalizedUrl, MAX_HTML_BYTES, {}, 10_000);
  const html = direct.buffer.toString('utf-8');
  const blocked =
    direct.isBlocked ||
    direct.isCloudflare ||
    direct.status === 403 ||
    direct.status === 429 ||
    direct.status === 503 ||
    isChallengeHtml(html);

  if (blocked) {
    const blockedStatus =
      direct.status === 403 || direct.status === 429 || direct.status === 503
        ? direct.status
        : 403;
    throw new ScraperError(
      'Bu site otomatik HTML çekmeyi engelliyor (Cloudflare). Aşağıdaki Tarayıcı İçi İndirici (Yer İmi) kodunu kullanın.',
      blockedStatus,
      true
    );
  }

  if (!html.trim()) {
    throw new ScraperError('Sayfadan boş HTML yanıtı döndü.', 502);
  }

  return {
    finalUrl: direct.finalUrl,
    html
  };
}

