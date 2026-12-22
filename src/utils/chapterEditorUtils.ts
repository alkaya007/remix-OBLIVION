import type { BookTermRule } from '../types';

export interface EditableChapter {
  id: string;
  title: string;
  content: string;
  previousIndex?: number;
  sourceUrl?: string;
}

export interface TermReplaceOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildTermRegex(
  find: string,
  options: TermReplaceOptions
): RegExp | null {
  const trimmed = find;
  if (!trimmed) return null;
  const escaped = escapeRegExp(trimmed);
  const flags = options.caseSensitive ? 'gu' : 'giu';
  if (options.wholeWord) {
    return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, flags);
  }
  return new RegExp(escaped, flags);
}

function escapeHtmlText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function extractChapterPlainText(html: string): string {
  if (!html) return '';
  if (typeof DOMParser === 'undefined') {
    return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const blocks: string[] = [];
  const blockNodes = doc.body.querySelectorAll('p, h1, h2, h3, h4, blockquote, li');
  if (blockNodes.length > 0) {
    blockNodes.forEach((node) => {
      if (node.tagName.toLowerCase() === 'p' && node.closest('blockquote, li')) {
        return;
      }
      const txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt) blocks.push(txt);
    });
  }
  if (blocks.length === 0) {
    const raw = (doc.body.textContent || '').trim();
    return raw;
  }
  return blocks.join('\n\n');
}

export function plainTextToChapterHtml(plainText: string): string {
  const paragraphs = plainText
    .split(/\r?\n\s*\r?\n|\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (paragraphs.length === 0) {
    return '<p></p>';
  }
  return paragraphs.map((p) => `<p>${escapeHtmlText(p)}</p>`).join('\n');
}

export function countWordsFromHtml(html: string): number {
  const text = extractChapterPlainText(html);
  if (!text) return 0;
  return text.split(/\s+/).filter(Boolean).length;
}

export function replaceTermInPlainText(
  text: string,
  find: string,
  replaceWith: string,
  options: TermReplaceOptions
): { text: string; count: number } {
  const regex = buildTermRegex(find, options);
  if (!regex || !text) return { text, count: 0 };

  let count = 0;
  const safeReplacement = replaceWith.replace(/\$/g, '$$$$');
  const next = text.replace(regex, () => {
    count++;
    return safeReplacement;
  });
  return { text: next, count };
}

export function replaceTermInHtml(
  html: string,
  find: string,
  replaceWith: string,
  options: TermReplaceOptions
): { html: string; count: number } {
  const regex = buildTermRegex(find, options);
  if (!regex || !html) return { html, count: 0 };

  if (typeof DOMParser === 'undefined') {
    let count = 0;
    const safeReplacement = replaceWith.replace(/\$/g, '$$$$');
    const next = html.replace(regex, () => {
      count++;
      return safeReplacement;
    });
    return { html: next, count };
  }

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let current: Node | null;
  while ((current = walker.nextNode())) {
    textNodes.push(current as Text);
  }

  let totalCount = 0;
  const safeReplacement = replaceWith.replace(/\$/g, '$$$$');

  for (const node of textNodes) {
    const original = node.nodeValue || '';
    if (!original) continue;
    regex.lastIndex = 0;
    if (!regex.test(original)) continue;
    regex.lastIndex = 0;
    node.nodeValue = original.replace(regex, () => {
      totalCount++;
      return safeReplacement;
    });
  }

  return {
    html: doc.body.innerHTML,
    count: totalCount
  };
}

export interface TermMatchSummary {
  totalMatches: number;
  matchedChapterCount: number;
  sampleSentences: string[];
}

export function scanTermMatchesInChapters(
  chapters: EditableChapter[],
  find: string,
  options: TermReplaceOptions
): TermMatchSummary {
  const regex = buildTermRegex(find, options);
  if (!regex) {
    return { totalMatches: 0, matchedChapterCount: 0, sampleSentences: [] };
  }

  let totalMatches = 0;
  let matchedChapterCount = 0;
  const sampleSentences: string[] = [];

  for (const ch of chapters) {
    const titleMatches = ch.title.match(regex)?.length ?? 0;
    const plain = extractChapterPlainText(ch.content);
    const bodyMatches = plain.match(regex)?.length ?? 0;
    const chapterTotal = titleMatches + bodyMatches;

    if (chapterTotal > 0) {
      totalMatches += chapterTotal;
      matchedChapterCount++;

      if (sampleSentences.length < 4 && bodyMatches > 0) {
        regex.lastIndex = 0;
        const m = regex.exec(plain);
        if (m) {
          const hitIdx = m.index;
          // Extract surrounding sentence / clause up to ~150 chars
          const leftStart = Math.max(0, hitIdx - 90);
          const rightEnd = Math.min(plain.length, hitIdx + m[0].length + 90);
          let snippet = plain.slice(leftStart, rightEnd).replace(/\s+/g, ' ').trim();
          const sentenceParts = snippet.split(/(?<=[.!?])\s+/);
          const matchingPart = sentenceParts.find((part) => {
            regex.lastIndex = 0;
            return regex.test(part);
          });
          if (matchingPart && matchingPart.length >= 12) {
            snippet = matchingPart.trim();
          } else {
            if (leftStart > 0) snippet = `...${snippet}`;
            if (rightEnd < plain.length) snippet = `${snippet}...`;
          }
          if (!sampleSentences.includes(snippet)) {
            sampleSentences.push(snippet);
          }
        }
      }
    }
  }

  return { totalMatches, matchedChapterCount, sampleSentences };
}

export function extractChapterNumberFromTitle(title: string): number | null {
  const m =
    title.match(/(?:bölüm|bolum|chapter|ch\.?|part|kısım|kisim|episode|ep\.?)\s*#?\s*(\d+)/i) ||
    title.match(/^(\d+)(?:\s*[:.\-–—]|$)/);
  return m ? Number(m[1]) : null;
}

export function findDuplicateChapterIds(chapters: EditableChapter[]): Set<string> {
  const duplicateIds = new Set<string>();
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const seenContentFingerprints = new Set<string>();

  for (const ch of chapters) {
    let isDup = false;

    if (ch.sourceUrl) {
      const normUrl = ch.sourceUrl.trim();
      if (seenUrls.has(normUrl)) {
        isDup = true;
      } else {
        seenUrls.add(normUrl);
      }
    }

    const normTitle = ch.title.trim().toLowerCase().replace(/\s+/g, ' ');
    if (normTitle && normTitle !== 'bölüm' && normTitle !== 'chapter') {
      if (seenTitles.has(normTitle)) {
        isDup = true;
      } else {
        seenTitles.add(normTitle);
      }
    }

    const compactText = extractChapterPlainText(ch.content)
      .toLowerCase()
      .replace(/\s+/g, '');
    if (compactText.length >= 80) {
      const fingerprint =
        compactText.length <= 500
          ? compactText
          : `${compactText.slice(0, 250)}|${compactText.length}|${compactText.slice(-250)}`;
      if (seenContentFingerprints.has(fingerprint)) {
        isDup = true;
      } else {
        seenContentFingerprints.add(fingerprint);
      }
    }

    if (isDup) {
      duplicateIds.add(ch.id);
    }
  }

  return duplicateIds;
}

function getTermRuleKey(rule: Pick<BookTermRule, 'find' | 'caseSensitive' | 'wholeWord'>): string {
  return `${rule.caseSensitive ? 'cs' : 'ci'}|${rule.wholeWord ? 'ww' : 'sub'}|${rule.find}`;
}

export function mergeTermRules(
  existing: BookTermRule[],
  incoming: BookTermRule[]
): BookTermRule[] {
  const map = new Map<string, BookTermRule>();
  for (const r of existing) {
    if (!r.find) continue;
    map.set(getTermRuleKey(r), r);
  }
  for (const r of incoming) {
    if (!r.find) continue;
    const key = getTermRuleKey(r);
    const prev = map.get(key);
    map.set(key, {
      id: prev?.id || r.id || `term_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      find: r.find,
      replaceWith: r.replaceWith,
      caseSensitive: Boolean(r.caseSensitive),
      wholeWord: r.wholeWord !== false,
      createdAt: prev?.createdAt || r.createdAt || Date.now()
    });
  }
  return Array.from(map.values());
}

export function applyTermDictionaryToChapter(
  title: string,
  contentHtml: string,
  rules: BookTermRule[]
): { title: string; content: string; replacementCount: number } {
  if (!rules || rules.length === 0) {
    return { title, content: contentHtml, replacementCount: 0 };
  }
  let nextTitle = title;
  let nextContent = contentHtml;
  let replacementCount = 0;

  for (const rule of rules) {
    if (!rule.find) continue;
    const options: TermReplaceOptions = {
      caseSensitive: Boolean(rule.caseSensitive),
      wholeWord: rule.wholeWord !== false
    };
    const titleRes = replaceTermInPlainText(nextTitle, rule.find, rule.replaceWith, options);
    const bodyRes = replaceTermInHtml(nextContent, rule.find, rule.replaceWith, options);
    if (titleRes.count > 0 || bodyRes.count > 0) {
      nextTitle = titleRes.text;
      nextContent = bodyRes.html;
      replacementCount += titleRes.count + bodyRes.count;
    }
  }

  return { title: nextTitle, content: nextContent, replacementCount };
}

export function applyTermDictionaryToChapters(
  chapters: EditableChapter[],
  rules: BookTermRule[]
): { chapters: EditableChapter[]; totalReplaced: number; changedChapters: number } {
  let totalReplaced = 0;
  let changedChapters = 0;

  const updated = chapters.map((ch) => {
    const res = applyTermDictionaryToChapter(ch.title, ch.content, rules);
    if (res.replacementCount > 0) {
      totalReplaced += res.replacementCount;
      changedChapters++;
      return {
        ...ch,
        title: res.title,
        content: res.content
      };
    }
    return ch;
  });

  return { chapters: updated, totalReplaced, changedChapters };
}

export function buildTermDictionaryJson(bookTitle: string, rules: BookTermRule[]): string {
  return JSON.stringify(
    {
      type: 'fenrir-term-dictionary',
      version: 1,
      bookTitle,
      exportedAt: new Date().toISOString(),
      rules: rules.map((r) => ({
        id: r.id,
        find: r.find,
        replaceWith: r.replaceWith,
        caseSensitive: Boolean(r.caseSensitive),
        wholeWord: r.wholeWord !== false
      }))
    },
    null,
    2
  );
}

export function parseTermDictionaryJson(rawJson: string): BookTermRule[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Geçersiz JSON dosyası.');
  }

  let rawList: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as { type?: unknown; rules?: unknown };
    if (obj.type && obj.type !== 'fenrir-term-dictionary') {
      throw new Error('Bu dosya bir Terim Sözlüğü (.json) dosyası değil.');
    }
    if (Array.isArray(obj.rules)) {
      rawList = obj.rules;
    }
  }

  if (!rawList) {
    throw new Error('Sözlük dosyasında kurallar listesi bulunamadı.');
  }

  const normalized: BookTermRule[] = [];
  rawList.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object') return;
    const item = entry as Record<string, unknown>;
    const findVal =
      typeof item.find === 'string'
        ? item.find
        : typeof item.old === 'string'
        ? item.old
        : '';
    const replaceVal =
      typeof item.replaceWith === 'string'
        ? item.replaceWith
        : typeof item.replace === 'string'
        ? item.replace
        : typeof item.new === 'string'
        ? item.new
        : '';

    if (!findVal) return;

    normalized.push({
      id:
        typeof item.id === 'string' && item.id
          ? item.id
          : `imported_${Date.now()}_${idx}`,
      find: findVal,
      replaceWith: replaceVal,
      caseSensitive: Boolean(item.caseSensitive),
      wholeWord: item.wholeWord !== false,
      createdAt: Date.now()
    });
  });

  if (normalized.length === 0) {
    throw new Error('Dosyada içe aktarılacak geçerli terim kuralı bulunamadı.');
  }

  return normalized;
}

export function sanitizeJsonFilename(base: string, suffix: string): string {
  const cleaned = (base || 'oblivion')
    .trim()
    .toLowerCase()
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '')
    .replace(/\s+/g, '-')
    .slice(0, 80);
  return `${cleaned || 'oblivion'}-${suffix}.json`;
}

export function triggerJsonDownload(payload: string | Blob, filename: string): void {
  const blob =
    payload instanceof Blob
      ? payload
      : new Blob([payload], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}
