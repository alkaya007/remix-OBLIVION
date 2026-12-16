import { extractParagraphPlainTexts } from './bookSearch';

export type TranslationQualityIssue = 'too_short' | 'english_ratio' | 'empty' | 'ai_chatter';

export interface TranslationQualityReport {
  isHealthy: boolean;
  issues: TranslationQualityIssue[];
  reasonText: string;
  translatedWords: number;
  originalWords: number;
  lengthRatio: number;
  englishWords: number;
  englishRatio: number;
  hasAiChatter: boolean;
}

// High-frequency English words carefully filtered to avoid overlap with Turkish words
const COMMON_ENGLISH_WORDS = new Set<string>([
  'the', 'and', 'that', 'have', 'with', 'this', 'from', 'they', 'would', 'there',
  'their', 'what', 'about', 'which', 'when', 'could', 'them', 'other', 'than',
  'then', 'into', 'your', 'some', 'only', 'over', 'think', 'also', 'after',
  'because', 'these', 'was', 'were', 'been', 'said', 'should', 'might', 'must',
  'you', 'she', 'not', 'but', 'for', 'are', 'will', 'all', 'one', 'out', 'who',
  'get', 'make', 'know', 'take', 'see', 'now', 'come', 'just', 'like', 'time',
  'how', 'our', 'work', 'first', 'well', 'way', 'even', 'new', 'want', 'give',
  'most', 'had', 'did', 'does', 'his', 'him', 'its', 'before', 'while', 'where',
  'through', 'between', 'against', 'without', 'within', 'around', 'under', 'never',
  'always', 'still', 'again', 'very', 'much', 'more', 'many', 'such', 'here',
  'every', 'each', 'both', 'few', 'same', 'another', 'something', 'nothing',
  'everything', 'someone', 'anyone', 'suddenly', 'slowly', 'quickly', 'looked',
  'turned', 'walked', 'stood', 'felt', 'knew', 'thought', 'saw', 'heard', 'told',
  'asked', 'replied', 'smiled', 'nodded', 'frowned', 'chapter', 'being', 'those',
  'having', 'doing', 'going', 'making', 'taking', 'looking', 'trying', 'getting',
  'using', 'finding', 'telling', 'asking', 'seemed', 'started', 'began', 'continued',
  'whispered', 'shouted', 'murmured', 'muttered', 'glanced', 'stared', 'stepped',
  'moved', 'reached', 'opened', 'closed', 'pulled', 'pushed', 'dropped', 'raised',
  'lowered', 'inside', 'outside', 'behind', 'front', 'above', 'below', 'across',
  'toward', 'towards', 'until', 'though', 'although', 'however', 'therefore',
  'anyway', 'already', 'almost', 'really', 'actually', 'probably', 'perhaps',
  'maybe', 'simply', 'quietly', 'softly', 'gently', 'hardly', 'nearly', 'eyes',
  'hand', 'hands', 'head', 'face', 'voice', 'heart', 'mind', 'body', 'world',
  'night', 'morning', 'room', 'door', 'light', 'dark', 'blood', 'sword', 'power',
  'man', 'woman', 'boy', 'girl', 'people', 'father', 'mother', 'brother', 'sister',
  'friend', 'enemy', 'master', 'elder', 'sect', 'young', 'great', 'little', 'small',
  'large', 'long', 'high', 'deep', 'cold', 'warm', 'true', 'right', 'wrong',
  'back', 'away', 'down', 'off', 'too', 'own', 'why', 'any', 'into', 'onto'
]);

const AI_CHATTER_PATTERNS: RegExp[] = [
  /^\s*(?:tabii(?:\s+ki)?|elbette|memnuniyetle)[,!.\s]+(?:işte|aşağıda)\s+(?:metnin\s+)?çeviri/i,
  /(?:^|\n)\s*işte\s+(?:istediğiniz\s+|metnin\s+|bölümün\s+)?çeviri(?:si|niz)?\s*[:!]/i,
  /(?:^|\n)\s*aşağıda\s+(?:metnin\s+|bölümün\s+)?türkçe\s+çevirisi/i,
  /(?:^|\n)\s*(?:sure|certainly|of course)?[,!\s]*here(?:'s|\s+is)\s+the\s+(?:turkish\s+)?translation\s*[:!]/i,
  /(?:^|\n)\s*(?:translated\s+text|çevrilmiş\s+metin|türkçe\s+çeviri)\s*:/i,
  /<<<TITLE>>>|<<<BODY>>>|<BOLUM_BASLANGIC|<\/BOLUM_BITIS>/i,
  /(?:as\s+an\s+ai\s+language\s+model|bir\s+yapay\s+zeka\s+dil\s+modeli\s+olarak)/i
];

export function detectAiChatterArtifact(plainText: string): boolean {
  if (!plainText) return false;
  const sampleHead = plainText.slice(0, 600);
  const sampleTail = plainText.length > 600 ? plainText.slice(-400) : '';
  for (const re of AI_CHATTER_PATTERNS) {
    if (re.test(sampleHead) || (sampleTail && re.test(sampleTail))) {
      return true;
    }
  }
  return false;
}

export function countPlainWordsFromHtml(html: string): number {
  const plain = extractParagraphPlainTexts(html || '').join(' ').trim();
  if (!plain) return 0;
  return plain.split(/\s+/).filter(Boolean).length;
}

export function extractPlainLengthFromHtml(html: string): number {
  return extractParagraphPlainTexts(html || '').join('\n').trim().length;
}

export function extractWordsForQualityCheck(text: string): string[] {
  const matches = (text || '').toLowerCase().match(/[a-z\u00c0-\u024f\u011e\u011f\u0130\u0131\u015e\u015f\u00e7\u00f6\u00fc]+/g);
  return matches || [];
}

export function evaluateTranslationQuality(params: {
  translatedHtmlOrText: string;
  originalWordCount?: number | null;
  originalCharCount?: number | null;
  englishRatioThreshold?: number;
}): TranslationQualityReport {
  const plain = params.translatedHtmlOrText.includes('<')
    ? extractParagraphPlainTexts(params.translatedHtmlOrText).join('\n').trim()
    : params.translatedHtmlOrText.trim();

  const words = extractWordsForQualityCheck(plain);
  const translatedWords = words.length;
  const originalWords =
    typeof params.originalWordCount === 'number' && params.originalWordCount > 0
      ? params.originalWordCount
      : 0;
  const originalChars =
    typeof params.originalCharCount === 'number' && params.originalCharCount > 0
      ? params.originalCharCount
      : 0;

  if (translatedWords === 0 || plain.length === 0) {
    return {
      isHealthy: false,
      issues: ['empty'],
      reasonText: 'Çevrilmiş bölüm metni boş.',
      translatedWords: 0,
      originalWords,
      lengthRatio: originalWords > 0 || originalChars > 0 ? 0 : 1,
      englishWords: 0,
      englishRatio: 0,
      hasAiChatter: false
    };
  }

  let englishWords = 0;
  for (const w of words) {
    if (COMMON_ENGLISH_WORDS.has(w)) {
      englishWords++;
    }
  }

  const englishRatio = translatedWords > 0 ? englishWords / translatedWords : 0;
  const wordLengthRatio = originalWords > 0 ? translatedWords / originalWords : 1;
  const charLengthRatio = originalChars > 0 ? plain.length / originalChars : 1;
  const lengthRatio =
    originalChars >= 120 && originalWords >= 20
      ? Math.min(wordLengthRatio, charLengthRatio)
      : originalChars >= 120
      ? charLengthRatio
      : wordLengthRatio;
  const hasAiChatter = detectAiChatterArtifact(plain);

  const issues: TranslationQualityIssue[] = [];
  const reasons: string[] = [];

  if ((originalWords >= 20 || originalChars >= 120) && lengthRatio < 0.45) {
    issues.push('too_short');
    reasons.push(
      `Metin uzunluğu orijinalin %${Math.round(lengthRatio * 100)}'ında kaldı`
    );
  }

  const threshold =
    typeof params.englishRatioThreshold === 'number' ? params.englishRatioThreshold : 0.4;
  if (translatedWords >= 12 && englishRatio > threshold) {
    issues.push('english_ratio');
    reasons.push(
      `İngilizce kelime oranı %${Math.round(englishRatio * 100)} seviyesinde kaldı`
    );
  }

  if (hasAiChatter) {
    issues.push('ai_chatter');
    reasons.push('Yapay zeka sohbet/etiket artığı tespit edildi');
  }

  return {
    isHealthy: issues.length === 0,
    issues,
    reasonText: reasons.join(' · '),
    translatedWords,
    originalWords,
    lengthRatio,
    englishWords,
    englishRatio,
    hasAiChatter
  };
}
