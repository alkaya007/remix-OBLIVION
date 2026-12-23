import { useSyncExternalStore } from 'react';

export const SYSTEM_BOX_STORAGE_KEY = 'oblivion_reader_system_box_v1';

type SystemBoxListener = () => void;
const systemBoxListeners = new Set<SystemBoxListener>();

function normalizeBooleanSetting(raw: string | null | undefined, fallback: boolean): boolean {
  if (raw === '0' || raw === 'false') return false;
  if (raw === '1' || raw === 'true') return true;
  return fallback;
}

export function loadSystemBoxEnabled(): boolean {
  try {
    if (typeof window === 'undefined') return true;
    return normalizeBooleanSetting(
      window.localStorage.getItem(SYSTEM_BOX_STORAGE_KEY),
      true
    );
  } catch {
    return true;
  }
}

let currentSystemBoxEnabled: boolean = loadSystemBoxEnabled();

export function getSystemBoxSnapshot(): boolean {
  return currentSystemBoxEnabled;
}

export function setSystemBoxEnabled(enabled: boolean): void {
  const next = Boolean(enabled);
  currentSystemBoxEnabled = next;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SYSTEM_BOX_STORAGE_KEY, next ? '1' : '0');
    }
  } catch {
    // Ignore storage errors
  }
  systemBoxListeners.forEach((listener) => listener());
}

export function resetSystemBoxSetting(): void {
  currentSystemBoxEnabled = true;
  systemBoxListeners.forEach((listener) => listener());
}

export function subscribeSystemBox(listener: SystemBoxListener): () => void {
  systemBoxListeners.add(listener);
  return () => {
    systemBoxListeners.delete(listener);
  };
}

export function useSystemBoxEnabled(): boolean {
  return useSyncExternalStore(
    subscribeSystemBox,
    getSystemBoxSnapshot,
    getSystemBoxSnapshot
  );
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === SYSTEM_BOX_STORAGE_KEY) {
      const synced = normalizeBooleanSetting(e.newValue, true);
      if (synced !== currentSystemBoxEnabled) {
        currentSystemBoxEnabled = synced;
        systemBoxListeners.forEach((listener) => listener());
      }
    }
  });
}

// ============================================================================
// LitRPG / System Box Detection & Paragraph-Preserving HTML Decorator
// ============================================================================

const BRACKET_PAIRS: Record<string, string> = {
  '[': ']',
  '【': '】',
  '『': '』',
  '《': '》',
  '〔': '〕'
};

const CLOSING_BRACKETS = new Set(Object.values(BRACKET_PAIRS));

const PURE_FOOTNOTE_REGEX = /^[\[\【『《〔]\s*\d+\s*[\]\】』》〕]$/;

const TRANSLATOR_NOTE_INNER_REGEX =
  /^(?:ç\.?\s*n\.?(?=[\s:.\-–—]|$)|çevirmen(?:in)?\s*notu?|t\s*\/\s*n(?=[\s:.\-–—]|$)|t\.?\s*l\.?(?=[\s:.\-–—]|$)|e\.?\s*d\.?(?=[\s:.\-–—]|$)|p\.?\s*r\.?\s*:|not\s*:|yazar(?:ın)?(?:\s+notu)?(?=[\s:.\-–—]|$)|note\s*:|translator(?:'s)?\s*note|translator\s*:|editor(?:'s)?\s*note|author(?:'s)?\s*note)/i;

// Multi-word clear system headers (safe standalone even without decorative borders)
const EXPLICIT_MULTI_WORD_HEADERS = new Set([
  'durum penceresi',
  'durum ekrani',
  'durum ekranı',
  'durum paneli',
  'sistem bildirimi',
  'sistem mesaji',
  'sistem mesajı',
  'sistem uyarisi',
  'sistem uyarısı',
  'statu penceresi',
  'statü penceresi',
  'karakter durumu',
  'karakter bilgileri',
  'yetenek kazanildi',
  'yetenek kazanıldı',
  'yeni yetenek',
  'seviye atladiniz',
  'seviye atladınız',
  'seviye atlandi',
  'seviye atlandı',
  'gorev guncellendi',
  'görev güncellendi',
  'gorev tamamlandi',
  'görev tamamlandı',
  'yeni gorev',
  'yeni görev',
  'gorev bildirimi',
  'görev bildirimi',
  'unvan kazanildi',
  'unvan kazanıldı',
  'ünvan kazanıldı',
  'basarim kazanildi',
  'başarım kazanıldı',
  'odul kazanildi',
  'ödül kazanıldı',
  'status window',
  'status screen',
  'status panel',
  'system notification',
  'system message',
  'system alert',
  'system warning',
  'character status',
  'character sheet',
  'skill acquired',
  'new skill',
  'level up',
  'quest updated',
  'quest completed',
  'new quest',
  'quest notification',
  'title acquired',
  'achievement unlocked',
  'reward received',
  'runes'
]);

// Bare single-word headers (only promoted when decorated or immediately followed by KV lines)
const BARE_SINGLE_WORD_HEADERS = new Set([
  'durum',
  'statu',
  'statü',
  'sistem',
  'status',
  'system',
  'stats',
  'gorev',
  'görev',
  'quest',
  'yetenekler',
  'skills',
  'ozellikler',
  'özellikler',
  'attributes'
]);

// Curated Turkish + English RPG/Status key allowlist
const STATUS_KEY_ALLOWLIST = new Set([
  // Turkish
  'isim',
  'ad',
  'adı',
  'adi',
  'gerçek ad',
  'gercek ad',
  'gerçek isim',
  'gercek isim',
  'seviye',
  'rütbe',
  'rutbe',
  'sınıf',
  'sinif',
  'alt sınıf',
  'alt sinif',
  'meslek',
  'unvan',
  'ünvan',
  'unvanlar',
  'ünvanlar',
  'can',
  'can puanı',
  'can puani',
  'sağlık',
  'saglik',
  'mana',
  'enerji',
  'dayanıklılık',
  'dayaniklilik',
  'güç',
  'guc',
  'kuvvet',
  'çeviklik',
  'ceviklik',
  'hız',
  'hiz',
  'zeka',
  'zekâ',
  'bilgelik',
  'karizma',
  'şans',
  'sans',
  'algı',
  'algi',
  'irade',
  'ruh',
  'ruh özü',
  'ruh ozu',
  'ruh çekirdeği',
  'ruh cekirdegi',
  'çekirdek',
  'cekirdek',
  'yetenek',
  'yetenekler',
  'yetenek adı',
  'yetenek adi',
  'beceri',
  'beceriler',
  'özellik',
  'ozellik',
  'özellikler',
  'ozellikler',
  'nitelik',
  'nitelikler',
  'veçhe',
  'veche',
  'veçhe rütbesi',
  'veche rutbesi',
  'kusur',
  'zayıflık',
  'zayiflik',
  'anı',
  'ani',
  'anılar',
  'anilar',
  'yankı',
  'yanki',
  'yankılar',
  'yankilar',
  'gölge',
  'golge',
  'gölgeler',
  'golgeler',
  'gölge parçaları',
  'golge parcalari',
  'puan',
  'deneyim',
  'deneyim puanı',
  'deneyim puani',
  'statü puanı',
  'statu puani',
  'serbest puan',
  'kalan puan',
  'ödül',
  'odul',
  'ödüller',
  'oduller',
  'ceza',
  'görev',
  'gorev',
  'hedef',
  'koşul',
  'kosul',
  'şart',
  'sart',
  'süre',
  'sure',
  'zaman sınırı',
  'zaman siniri',
  'durum',
  'etki',
  'açıklama',
  'aciklama',
  'derece',
  'kademe',
  'aşama',
  'asama',
  'tür',
  'tur',
  'tip',
  'hasar',
  'savunma',
  'zırh',
  'zirh',
  'saldırı',
  'saldiri',
  'büyü',
  'buyu',
  'büyü gücü',
  'buyu gucu',
  'uyum',
  'yol',
  'element',
  'soy',
  'ırk',
  'irk',
  'lonca',
  'ekipman',
  'eşya',
  'esya',
  'silah',
  'yaş',
  'yas',
  'cinsiyet',
  // English & universal RPG terms
  'name',
  'true name',
  'level',
  'lvl',
  'lv',
  'rank',
  'grade',
  'tier',
  'stage',
  'class',
  'subclass',
  'job',
  'title',
  'titles',
  'hp',
  'mp',
  'sp',
  'xp',
  'exp',
  'ap',
  'ep',
  'dp',
  'cp',
  'health',
  'stamina',
  'vitality',
  'vit',
  'strength',
  'str',
  'agility',
  'agi',
  'dexterity',
  'dex',
  'endurance',
  'end',
  'constitution',
  'con',
  'intelligence',
  'int',
  'wisdom',
  'wis',
  'charisma',
  'cha',
  'luck',
  'luk',
  'perception',
  'per',
  'willpower',
  'spirit',
  'soul',
  'soul core',
  'soul essence',
  'core',
  'essence',
  'mana core',
  'skill',
  'skills',
  'ability',
  'abilities',
  'attribute',
  'attributes',
  'aspect',
  'aspect rank',
  'aspect legacy',
  'flaw',
  'memory',
  'memories',
  'echo',
  'echoes',
  'shadow',
  'shadows',
  'shadow fragments',
  'fragments',
  'points',
  'stat points',
  'free points',
  'reward',
  'rewards',
  'penalty',
  'quest',
  'objective',
  'condition',
  'duration',
  'time limit',
  'status',
  'effect',
  'description',
  'type',
  'damage',
  'defense',
  'armor',
  'attack',
  'magic',
  'affinity',
  'path',
  'element',
  'race',
  'species',
  'guild',
  'equipment',
  'item',
  'weapon',
  'stats',
  'power',
  'age'
]);

const DECORATIVE_HEADER_REGEX =
  /^(?:[=\-*~─━═—–_+<>«»〈〉◈◆◇★☆•·]{2,}\s*[^=\-*~─━═—–_+<>«»〈〉]+?\s*[=\-*~─━═—–_+<>«»〈〉◈◆◇★☆•·]{2,}|<{1,2}\s*[^<>]{2,64}\s*>{1,2}|«\s*[^«»]{2,64}\s*»|〈\s*[^〈〉]{2,64}\s*〉)$/;

const KV_LINE_REGEX = /^([^:\n]{1,32}?)\s*:\s*(.+)$/;

function normalizeTrLower(input: string): string {
  return input
    .trim()
    .toLocaleLowerCase('tr-TR')
    .replace(/\s+/g, ' ');
}

function isBalancedFullBracketed(text: string): boolean {
  if (text.length < 4) return false;
  const firstChar = text[0];
  if (!BRACKET_PAIRS[firstChar]) return false;
  if (!CLOSING_BRACKETS.has(text[text.length - 1])) return false;

  const stack: string[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    if (BRACKET_PAIRS[ch]) {
      stack.push(BRACKET_PAIRS[ch]);
      i += 1;
      continue;
    }

    if (CLOSING_BRACKETS.has(ch)) {
      if (stack.length === 0 || stack[stack.length - 1] !== ch) {
        return false;
      }
      stack.pop();
      i += 1;

      // If stack emptied before the end, allow ONLY whitespace followed by another bracketed block
      // e.g. "[Sistem] [Seviye Atladınız!]" -> valid; "[A] normal prose [B]" -> rejected.
      if (stack.length === 0 && i < text.length) {
        while (i < text.length && /\s/.test(text[i])) {
          i += 1;
        }
        if (i < text.length && !BRACKET_PAIRS[text[i]]) {
          return false;
        }
      }
      continue;
    }

    if (stack.length === 0) {
      return false;
    }
    i += 1;
  }

  return stack.length === 0;
}

function isFullBracketedSystemLine(trimmed: string): boolean {
  if (trimmed.length < 4) return false;
  if (!isBalancedFullBracketed(trimmed)) return false;

  // Exclude pure footnote numbers like [1], [12]
  if (PURE_FOOTNOTE_REGEX.test(trimmed)) return false;

  // Exclude translator / editor / author notes
  const innerStart = trimmed.slice(1).trimStart();
  if (TRANSLATOR_NOTE_INNER_REGEX.test(innerStart)) return false;

  // Exclude very long plain narrative paragraphs without key-value or line breaks
  if (trimmed.length > 420 && !trimmed.includes(':') && !trimmed.includes('\n')) {
    return false;
  }

  return true;
}

function stripHeaderDecorations(trimmed: string): string {
  return trimmed
    .replace(/^[=\-*~─━═—–_+<>«»〈〉[\]【】『』《》〔〕◈◆◇★☆•·\s]+/, '')
    .replace(/[=\-*~─━═—–_+<>«»〈〉[\]【】『』《》〔〕◈◆◇★☆•·:!\s]+$/, '')
    .trim();
}

function classifyHeaderLine(trimmed: string): 'strong' | 'bare' | null {
  if (trimmed.length < 3 || trimmed.length > 96) return null;
  if (trimmed.includes('\n')) return null;

  // Avoid matching narrative sentences ending in period/question mark
  if (/[.?]$/.test(trimmed)) return null;

  const isDecorated = DECORATIVE_HEADER_REGEX.test(trimmed);
  const core = normalizeTrLower(stripHeaderDecorations(trimmed));
  if (!core || core.length < 2) return null;

  if (EXPLICIT_MULTI_WORD_HEADERS.has(core)) {
    return 'strong';
  }

  if (isDecorated) {
    // Reject pure dividers like "=== ===" or "*** ***" with no letters
    if (!/[a-zA-ZçğıöşüÇĞİÖŞÜ]/.test(core)) return null;
    // Decorative header like "=== DURUM PENCERESİ ===" or "<< Yetenek Kazanıldı >>"
    if (core.length <= 56) return 'strong';
  }

  if (BARE_SINGLE_WORD_HEADERS.has(core)) {
    // Bare "Durum" / "Status" / "Sistem" is promoted if followed by KV lines (or ends with ':')
    return trimmed.endsWith(':') ? 'strong' : 'bare';
  }

  return null;
}

function looksLikeStatValue(value: string): boolean {
  const v = value.trim();
  if (!v || v.length > 140) return false;
  // Reject dialogue quotes
  if (/^["“”«»'‘’—–-]/.test(v)) return false;

  // Numeric / fraction / percentage / +/- modifier / rank code / bracketed tag
  if (
    /^[+-]?\d+(?:[.,]\d+)?(?:\s*\/\s*\d+(?:[.,]\d+)?)?(?:\s*%|(?:\s*\([^)]{1,24}\))?)?$/.test(v) ||
    /^%\s*\d+(?:[.,]\d+)?$/.test(v) ||
    /^(?:SSS|SS|EX|S|A|B|C|D|E|F)[+-]?(?:\s*\([^)]{1,24}\))?$/.test(v) ||
    /^[\[\【『《〔][^\]\】』》〕]{1,36}[\]\】』》〕]/.test(v) ||
    /\d+\s*\/\s*\d+/.test(v) ||
    /(?:^|\s)[+-]\d+(?:\s*%|\b)/.test(v)
  ) {
    return true;
  }

  return false;
}

function isStatusKeyValueLine(trimmed: string): boolean {
  if (trimmed.length < 4 || trimmed.length > 240) return false;
  if (trimmed.includes('\n')) return false;
  // Reject dialogue lines starting with quotes or dashes
  if (/^["“”«»'‘’—–]/.test(trimmed)) return false;

  const match = trimmed.match(KV_LINE_REGEX);
  if (!match) return false;

  const rawKey = match[1].trim();
  const rawVal = match[2].trim();
  if (!rawKey || rawKey.length > 30 || !rawVal) return false;

  // Key must not contain sentence punctuation or dialogue quotes
  if (/[.!?""“”«»()[\]]/.test(rawKey)) return false;

  // Value starting with dialogue quotation marks is almost certainly speaker dialogue ("Ahmet: \"Selam\"")
  if (/^["“”«»'‘’]/.test(rawVal)) return false;

  const normalizedKey = normalizeTrLower(rawKey);
  if (STATUS_KEY_ALLOWLIST.has(normalizedKey)) {
    return true;
  }

  return looksLikeStatValue(rawVal);
}

function isBracketedHeaderCandidate(trimmed: string, isFirstInMultiGroup: boolean): boolean {
  const core = normalizeTrLower(stripHeaderDecorations(trimmed));
  if (EXPLICIT_MULTI_WORD_HEADERS.has(core) || BARE_SINGLE_WORD_HEADERS.has(core)) {
    return true;
  }
  if (isFirstInMultiGroup && trimmed.length <= 48 && !trimmed.includes(':')) {
    return true;
  }
  return false;
}

function wrapKvKeyInPureTextParagraph(doc: Document, p: HTMLElement): void {
  // Never disturb paragraphs that contain child HTML elements (highlights, links, em, strong, etc.)
  if (p.children.length > 0) return;

  const rawText = p.textContent || '';
  const match = rawText.match(/^(\s*[^:\n]{1,32}?:)(\s*[\s\S]+)$/);
  if (!match) return;

  const keyWithColon = match[1];
  const rest = match[2];
  const trimmedKey = keyWithColon.slice(0, -1).trim();
  if (!trimmedKey || trimmedKey.length > 30) return;
  if (/[.!?""“”«»()[\]]/.test(trimmedKey)) return;

  const span = doc.createElement('span');
  span.className = 'sys-kv-key';
  span.textContent = keyWithColon;

  p.textContent = '';
  p.appendChild(span);
  p.appendChild(doc.createTextNode(rest));
}

type CandidateKind = 'bracket' | 'header-strong' | 'header-bare' | 'kv' | 'none';

interface ParagraphMeta {
  el: HTMLElement;
  trimmed: string;
  kind: CandidateKind;
  eligible: boolean;
}

/**
 * Pure, read-only HTML decorator that marks LitRPG / System Box paragraphs with
 * `data-sys-box` and `data-sys-role` attributes without ever adding, removing,
 * splitting, merging, or wrapping `<p>` elements.
 */
export function decorateSystemBoxesInHtml(html: string): string {
  if (!html || typeof DOMParser === 'undefined') return html;

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    const body = doc.body;
    if (!body) return html;

    const allParagraphs = Array.from(body.querySelectorAll<HTMLElement>('p'));
    if (allParagraphs.length === 0) return html;

    const metas: ParagraphMeta[] = allParagraphs.map((el) => {
      if (
        el.hasAttribute('data-oblivion-parallel-original') ||
        el.closest('[data-oblivion-parallel-original]') ||
        el.querySelector('img, svg, video, audio')
      ) {
        return { el, trimmed: '', kind: 'none', eligible: false };
      }

      const trimmed = (el.textContent || '').trim();
      if (trimmed.length < 3) {
        return { el, trimmed, kind: 'none', eligible: false };
      }

      if (isFullBracketedSystemLine(trimmed)) {
        return { el, trimmed, kind: 'bracket', eligible: true };
      }

      const headerKind = classifyHeaderLine(trimmed);
      if (headerKind === 'strong') {
        return { el, trimmed, kind: 'header-strong', eligible: true };
      }
      if (headerKind === 'bare') {
        return { el, trimmed, kind: 'header-bare', eligible: true };
      }

      if (isStatusKeyValueLine(trimmed)) {
        return { el, trimmed, kind: 'kv', eligible: true };
      }

      return { el, trimmed, kind: 'none', eligible: false };
    });

    // Helper to check if metas[i] and metas[i+1] are strictly adjacent DOM siblings
    const areDirectSiblings = (a: ParagraphMeta, b: ParagraphMeta): boolean =>
      Boolean(a.el.parentElement && a.el.parentElement === b.el.parentElement && a.el.nextElementSibling === b.el);

    // Determine which paragraphs qualify as System Boxes
    const isSystem: boolean[] = new Array(metas.length).fill(false);

    for (let i = 0; i < metas.length; i += 1) {
      const m = metas[i];
      if (!m.eligible) continue;

      if (m.kind === 'bracket' || m.kind === 'header-strong') {
        isSystem[i] = true;
        continue;
      }

      if (m.kind === 'header-bare') {
        // Only promote bare single-word headers ("Durum", "Status", "Sistem") when immediately followed by a KV or bracket line
        const next = metas[i + 1];
        if (
          next &&
          areDirectSiblings(m, next) &&
          (next.kind === 'kv' || next.kind === 'bracket')
        ) {
          isSystem[i] = true;
        }
        continue;
      }

      if (m.kind === 'kv') {
        // Promote KV line if:
        // 1) Immediately preceded by an already-active system paragraph (header, bracket, or prior KV), OR
        // 2) Immediately followed by another adjacent KV line (creating a >=2 consecutive KV block)
        const prev = i > 0 ? metas[i - 1] : null;
        const next = i + 1 < metas.length ? metas[i + 1] : null;

        const precededBySystem = Boolean(prev && isSystem[i - 1] && areDirectSiblings(prev, m));
        const followedByKv = Boolean(next && next.kind === 'kv' && areDirectSiblings(m, next));

        if (precededBySystem || followedByKv) {
          isSystem[i] = true;
        }
      }
    }

    let anyDecorated = false;

    // Group consecutive active sibling system paragraphs into single / start / mid / end
    let i = 0;
    while (i < metas.length) {
      if (!isSystem[i]) {
        i += 1;
        continue;
      }

      const groupIndices: number[] = [i];
      let cursor = i;
      while (
        cursor + 1 < metas.length &&
        isSystem[cursor + 1] &&
        areDirectSiblings(metas[cursor], metas[cursor + 1])
      ) {
        cursor += 1;
        groupIndices.push(cursor);
      }

      anyDecorated = true;
      const groupLen = groupIndices.length;

      for (let pos = 0; pos < groupLen; pos += 1) {
        const idx = groupIndices[pos];
        const meta = metas[idx];
        const { el, trimmed, kind } = meta;

        if (groupLen === 1) {
          el.setAttribute('data-sys-box', 'single');
        } else if (pos === 0) {
          el.setAttribute('data-sys-box', 'start');
        } else if (pos === groupLen - 1) {
          el.setAttribute('data-sys-box', 'end');
        } else {
          el.setAttribute('data-sys-box', 'mid');
        }

        const isHeaderRole =
          kind === 'header-strong' ||
          kind === 'header-bare' ||
          (kind === 'bracket' &&
            pos === 0 &&
            isBracketedHeaderCandidate(trimmed, groupLen > 1));

        if (isHeaderRole) {
          el.setAttribute('data-sys-role', 'header');
        }

        if (kind === 'kv') {
          wrapKvKeyInPureTextParagraph(doc, el);
        }
      }

      i = cursor + 1;
    }

    return anyDecorated ? body.innerHTML : html;
  } catch {
    return html;
  }
}
