import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookA,
  Check,
  CheckSquare,
  Edit3,
  Loader2,
  Lock,
  Plus,
  Search,
  Sparkles,
  Square,
  SquareStop,
  Trash2,
  X
} from 'lucide-react';
import {
  deleteGlossaryEntry,
  extractGlossaryFromChapter,
  getBookGlossary,
  GLOSSARY_CATEGORY_LABELS,
  saveBookGlossary,
  subscribeBookGlossary,
  updateGlossaryEntry,
  upsertGlossaryEntries,
  type BookGlossary,
  type ExtractedGlossaryCandidate,
  type GlossaryCategory,
  type GlossaryEntry
} from '../services/autoGlossary';
import * as FenrirDB from '../services/db';
import type { ChapterMeta } from '../types';

type ScanScope = 'first3' | 'last5Translated' | 'custom';
type CategoryFilter = 'all' | GlossaryCategory;

interface PreviewCandidate extends ExtractedGlossaryCandidate {
  key: string;
  selected: boolean;
}

interface AutoGlossaryModalProps {
  open: boolean;
  bookId: string;
  bookTitle: string;
  chapters: ChapterMeta[];
  onClose: () => void;
  onShowToast?: (message: string) => void;
}

const CATEGORY_ORDER: GlossaryCategory[] = ['character', 'skill', 'title', 'place', 'other'];

const FILTER_TABS: Array<{ id: CategoryFilter; label: string }> = [
  { id: 'all', label: 'Tümü' },
  { id: 'character', label: 'Karakter' },
  { id: 'skill', label: 'Yetenek' },
  { id: 'title', label: 'Unvan' },
  { id: 'place', label: 'Mekân' },
  { id: 'other', label: 'Diğer' }
];

function getCategoryBadgeClasses(cat: GlossaryCategory): string {
  switch (cat) {
    case 'character':
      return 'bg-[#8B5CF6]/18 text-[#DDD6FE] border-[#8B5CF6]/35 cream:bg-[#7C3AED]/12 cream:text-[#6D28D9] cream:border-[#7C3AED]/30 neon-green:bg-[#00E676]/14 neon-green:text-[#69F0AE] neon-green:border-[#00E676]/35';
    case 'skill':
      return 'bg-sky-500/15 text-sky-200 border-sky-400/35 cream:bg-sky-600/10 cream:text-sky-800 cream:border-sky-600/25 neon-green:bg-teal-400/15 neon-green:text-teal-200 neon-green:border-teal-400/35';
    case 'title':
      return 'bg-amber-500/15 text-amber-200 border-amber-400/35 cream:bg-amber-600/10 cream:text-amber-800 cream:border-amber-600/25 neon-green:bg-emerald-400/15 neon-green:text-emerald-200 neon-green:border-emerald-400/35';
    case 'place':
      return 'bg-emerald-500/15 text-emerald-200 border-emerald-400/35 cream:bg-emerald-700/10 cream:text-emerald-800 cream:border-emerald-700/25 neon-green:bg-cyan-400/15 neon-green:text-cyan-200 neon-green:border-cyan-400/35';
    default:
      return 'bg-slate-500/15 text-slate-200 border-slate-400/30 cream:bg-[#E2D8C8]/70 cream:text-[#4A3F35] cream:border-[#CBBCA6] neon-green:bg-[#13241D] neon-green:text-[#A7F3D0] neon-green:border-[#00E676]/25';
  }
}

export function AutoGlossaryModal({
  open,
  bookId,
  bookTitle,
  chapters,
  onClose,
  onShowToast
}: AutoGlossaryModalProps) {
  const [glossary, setGlossary] = useState<BookGlossary>(() => getBookGlossary(bookId));
  const [scanScope, setScanScope] = useState<ScanScope>('first3');
  const [customStart, setCustomStart] = useState('1');
  const [customEnd, setCustomEnd] = useState('5');
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<{ current: number; total: number; label: string } | null>(
    null
  );
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [previewTerms, setPreviewTerms] = useState<PreviewCandidate[]>([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editOriginal, setEditOriginal] = useState('');
  const [editTranslated, setEditTranslated] = useState('');
  const [editCategory, setEditCategory] = useState<GlossaryCategory>('character');

  const [manualOriginal, setManualOriginal] = useState('');
  const [manualTranslated, setManualTranslated] = useState('');
  const [manualCategory, setManualCategory] = useState<GlossaryCategory>('character');

  const scanAbortRef = useRef<AbortController | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const totalChapters = chapters.length;

  // Subscribe to background glossary updates while modal is open
  useEffect(() => {
    if (!open) return;
    setGlossary(getBookGlossary(bookId));
    return subscribeBookGlossary((changedBookId) => {
      if (!changedBookId || changedBookId === bookId) {
        setGlossary(getBookGlossary(bookId));
      }
    });
  }, [open, bookId]);

  // Reset book-scoped inputs & staged preview terms whenever switching books
  useEffect(() => {
    setGlossary(getBookGlossary(bookId));
    setPreviewTerms([]);
    setSearchQuery('');
    setCategoryFilter('all');
    setManualOriginal('');
    setManualTranslated('');
    setManualCategory('character');
    setEditingId(null);
    setEditOriginal('');
    setEditTranslated('');
    setEditCategory('character');
    setScanError(null);
    setScanNote(null);
    setCustomStart('1');
  }, [bookId]);

  // Clear transient notices and active edit when opening the modal (independent of totalChapters)
  useEffect(() => {
    if (!open) return;
    setScanError(null);
    setScanNote(null);
    setEditingId(null);
  }, [open, bookId]);

  // Keep customEnd clamped to totalChapters without ever disturbing editingId or active edits
  useEffect(() => {
    if (!open || totalChapters <= 0) return;
    setCustomEnd((prev) => {
      const parsed = Number.parseInt(prev, 10);
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > totalChapters) {
        return String(Math.min(5, totalChapters));
      }
      return prev;
    });
  }, [open, totalChapters]);

  // Abort active scan ONLY when modal closes, bookId changes, or component unmounts
  useEffect(() => {
    if (!open) {
      scanAbortRef.current?.abort();
      scanAbortRef.current = null;
      setScanning(false);
      setScanProgress(null);
      return;
    }

    return () => {
      scanAbortRef.current?.abort();
      scanAbortRef.current = null;
      setScanning(false);
      setScanProgress(null);
    };
  }, [open, bookId]);

  // Escape key handler using stable onCloseRef (never tears down scan on parent re-renders)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleToggleEnabled = () => {
    const fresh = getBookGlossary(bookId);
    const next: BookGlossary = { ...fresh, enabled: !fresh.enabled };
    saveBookGlossary(bookId, next);
    setGlossary(next);
  };

  const handleToggleAutoExtract = () => {
    const fresh = getBookGlossary(bookId);
    const next: BookGlossary = {
      ...fresh,
      autoExtractAfterTranslate: !fresh.autoExtractAfterTranslate
    };
    saveBookGlossary(bookId, next);
    setGlossary(next);
  };

  const resolveScanChapterIndices = useCallback((): number[] => {
    if (chapters.length === 0) return [];
    const sorted = [...chapters].sort((a, b) => a.index - b.index);

    if (scanScope === 'first3') {
      return sorted.slice(0, 3).map((c) => c.index);
    }

    if (scanScope === 'last5Translated') {
      const translated = sorted.filter(
        (c) => c.isTranslated || c.translationStatus === 'translated' || c.status === 'translated'
      );
      return translated.slice(-5).map((c) => c.index);
    }

    const startNum = Math.max(1, Math.min(sorted.length, Number.parseInt(customStart, 10) || 1));
    const endNum = Math.max(
      startNum,
      Math.min(sorted.length, Number.parseInt(customEnd, 10) || startNum)
    );
    // Cap single custom scan at 15 chapters to prevent runaway API quota usage
    const cappedEnd = Math.min(endNum, startNum + 14);
    return sorted.slice(startNum - 1, cappedEnd).map((c) => c.index);
  }, [chapters, scanScope, customStart, customEnd]);

  const handleStopScan = () => {
    scanAbortRef.current?.abort();
    scanAbortRef.current = null;
    setScanning(false);
    setScanProgress(null);
    setScanNote('Tarama durduruldu.');
  };

  const handleStartScan = async () => {
    if (scanning) return;
    setScanError(null);
    setScanNote(null);

    const targetIndices = resolveScanChapterIndices();
    if (targetIndices.length === 0) {
      setScanError(
        scanScope === 'last5Translated'
          ? 'Henüz çevrilmiş bölüm bulunamadı. "İlk 3 Bölüm" veya "Özel Aralık" seçebilirsiniz.'
          : 'Taranacak bölüm bulunamadı.'
      );
      return;
    }

    const controller = new AbortController();
    scanAbortRef.current = controller;
    setScanning(true);

    const freshGlossary = getBookGlossary(bookId);
    const existingKeys = new Set(freshGlossary.entries.map((e) => e.original.toLowerCase()));
    const discoveredMap = new Map<string, PreviewCandidate>();
    // Preserve any already-staged preview terms not yet added
    previewTerms.forEach((t) => discoveredMap.set(t.key, t));

    let failedChapters = 0;
    let lastErr = '';

    try {
      for (let i = 0; i < targetIndices.length; i++) {
        if (controller.signal.aborted) break;
        const chapterIdx = targetIndices[i];
        setScanProgress({
          current: i + 1,
          total: targetIndices.length,
          label: `Bölüm ${chapterIdx + 1} taranıyor (${i + 1}/${targetIndices.length})...`
        });

        const [chapter, originalRecord] = await Promise.all([
          FenrirDB.getChapter(bookId, chapterIdx),
          FenrirDB.getChapterOriginal(bookId, chapterIdx)
        ]);
        if (controller.signal.aborted) break;
        if (!chapter) continue;

        const hasOriginal = Boolean(originalRecord?.originalContent?.trim());
        const originalContent = hasOriginal
          ? originalRecord!.originalContent
          : chapter.content || '';
        const translatedContent =
          hasOriginal && (chapter.isTranslated || chapter.translationStatus === 'translated')
            ? chapter.content || ''
            : undefined;

        if (!originalContent.trim()) continue;

        try {
          const found = await extractGlossaryFromChapter({
            originalContent,
            translatedContent,
            existingEntries: freshGlossary.entries,
            signal: controller.signal,
            throwOnError: true
          });

          for (const item of found) {
            const key = item.original.toLowerCase();
            if (existingKeys.has(key) || discoveredMap.has(key)) continue;
            discoveredMap.set(key, {
              ...item,
              key,
              selected: true
            });
          }
          setPreviewTerms(Array.from(discoveredMap.values()));
        } catch (err) {
          if (controller.signal.aborted) break;
          failedChapters += 1;
          lastErr = err instanceof Error ? err.message : 'Bölüm taranırken hata oluştu.';
          // Stop immediately if no API key or auth error
          if (
            lastErr.includes('API anahtarı') ||
            lastErr.includes('geçersiz') ||
            lastErr.includes('İnternet')
          ) {
            setScanError(lastErr);
            break;
          }
        }
      }

      if (!controller.signal.aborted) {
        const finalCount = discoveredMap.size;
        if (finalCount === 0 && !lastErr) {
          setScanNote('Taranan bölümlerde sözlüğe eklenecek yeni özel terim bulunamadı.');
        } else if (finalCount > 0) {
          setScanNote(
            `${finalCount} aday terim bulundu. İnceleyip "Seçilenleri Sözlüğe Ekle" ile kaydedebilirsiniz.`
          );
        } else if (failedChapters > 0 && lastErr) {
          setScanError(lastErr);
        }
      }
    } finally {
      if (scanAbortRef.current === controller) {
        scanAbortRef.current = null;
      }
      setScanning(false);
      setScanProgress(null);
    }
  };

  const selectedPreviewCount = useMemo(
    () => previewTerms.filter((t) => t.selected).length,
    [previewTerms]
  );

  const handleTogglePreviewItem = (key: string) => {
    setPreviewTerms((prev) =>
      prev.map((item) => (item.key === key ? { ...item, selected: !item.selected } : item))
    );
  };

  const handleToggleAllPreview = () => {
    const allSelected = previewTerms.every((t) => t.selected);
    setPreviewTerms((prev) => prev.map((t) => ({ ...t, selected: !allSelected })));
  };

  const handleCommitPreviewTerms = () => {
    const chosen = previewTerms.filter((t) => t.selected);
    if (chosen.length === 0) return;

    const result = upsertGlossaryEntries(
      bookId,
      chosen.map((c) => ({
        original: c.original,
        translated: c.translated,
        category: c.category
      }))
    );
    setGlossary(result.glossary);
    setPreviewTerms((prev) => prev.filter((t) => !t.selected));
    setScanNote(null);
    onShowToast?.(`${result.added} yeni terim sözlüğe eklendi.`);
  };

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return glossary.entries.filter((entry) => {
      if (categoryFilter !== 'all' && entry.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        entry.original.toLowerCase().includes(q) || entry.translated.toLowerCase().includes(q)
      );
    });
  }, [glossary.entries, searchQuery, categoryFilter]);

  const handleStartEdit = (entry: GlossaryEntry) => {
    setEditingId(entry.id);
    setEditOriginal(entry.original);
    setEditTranslated(entry.translated);
    setEditCategory(entry.category);
  };

  const handleSaveEdit = () => {
    if (!editingId) return;
    const orig = editOriginal.trim();
    const tr = editTranslated.trim();
    if (!orig || !tr) return;
    const updated = updateGlossaryEntry(bookId, editingId, {
      original: orig,
      translated: tr,
      category: editCategory,
      locked: true
    });
    setGlossary(updated);
    setEditingId(null);
  };

  const handleDeleteEntry = (entryId: string) => {
    const updated = deleteGlossaryEntry(bookId, entryId);
    setGlossary(updated);
    if (editingId === entryId) {
      setEditingId(null);
    }
  };

  const handleAddManual = () => {
    const orig = manualOriginal.trim();
    const tr = manualTranslated.trim();
    if (!orig || !tr) return;

    const res = upsertGlossaryEntries(
      bookId,
      [{ original: orig, translated: tr, category: manualCategory, locked: true }],
      { overwriteUnlocked: true }
    );
    setGlossary(res.glossary);
    setManualOriginal('');
    setManualTranslated('');
    if (res.added > 0 || res.updated > 0) {
      onShowToast?.(`"${orig} → ${tr}" sözlüğe eklendi.`);
    } else {
      onShowToast?.('Bu terim zaten kilitli olarak kayıtlı.');
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/70 cream:bg-[#241E1A]/45 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Otomatik Terim Sözlüğü"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-2xl max-h-[92dvh] sm:max-h-[88dvh] flex flex-col rounded-t-3xl sm:rounded-2xl overflow-hidden bg-[var(--oblivion-bg)] border border-[var(--oblivion-border)] shadow-[0_24px_64px_rgba(0,0,0,0.6)] cream:shadow-[0_20px_50px_rgba(36,30,26,0.22)] neon-green:shadow-[0_0_40px_rgba(0,230,118,0.12)] text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#ECFDF5]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 px-4 sm:px-5 py-3.5 border-b border-[var(--oblivion-border)] bg-[var(--oblivion-surface)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#8B5CF6]/18 cream:bg-[#7C3AED]/12 neon-green:bg-[#00E676]/14 border border-[#8B5CF6]/35 cream:border-[#7C3AED]/25 neon-green:border-[#00E676]/35 flex items-center justify-center shrink-0">
              <BookA
                className="w-4.5 h-4.5 text-[#C4B5FD] cream:text-[#7C3AED] neon-green:text-[#00E676]"
                aria-hidden="true"
              />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="font-brand-gothic text-base font-bold truncate">
                  Otomatik Terim Sözlüğü
                </h2>
                <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold tabular-nums bg-[#8B5CF6]/18 text-[#DDD6FE] cream:bg-[#7C3AED]/12 cream:text-[#6D28D9] neon-green:bg-[#00E676]/14 neon-green:text-[#00E676] shrink-0">
                  {glossary.entries.length} terim
                </span>
              </div>
              <p className="text-[11px] text-[#94A3B8] cream:text-[#6B5D50] neon-green:text-[#86EFAC]/75 truncate">
                {bookTitle}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Kapat"
            className="w-9 h-9 rounded-xl flex items-center justify-center bg-[#1A162D] hover:bg-[#252040] cream:bg-[#E8DFD0] cream:hover:bg-[#DDD1BE] neon-green:bg-[#13241D] neon-green:hover:bg-[#1B3329] text-[#CBD5E1] cream:text-[#241E1A] neon-green:text-[#A7F3D0] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
          {/* 1. Top Toggles */}
          <div className="rounded-2xl p-3.5 space-y-3 bg-[var(--oblivion-surface)] border border-[var(--oblivion-border)]">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-semibold">Çevirilerde Otomatik Uygula</div>
                <p className="text-xs text-[#94A3B8] cream:text-[#6B5D50] neon-green:text-[#9CA3AF] mt-0.5 leading-relaxed">
                  Çeviri sırasında tüm sözlük yerine yalnızca o bölümde geçen terimler (en fazla 40)
                  kural olarak gönderilir.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={glossary.enabled}
                onClick={handleToggleEnabled}
                className={`relative shrink-0 w-11 h-6 rounded-full transition-colors mt-0.5 ${
                  glossary.enabled
                    ? 'bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]'
                    : 'bg-[#2A2442] cream:bg-[#D6C9B4] neon-green:bg-[#1E332A]'
                }`}
              >
                <span
                  className={`block w-4.5 h-4.5 rounded-full bg-white neon-green:bg-[#04130B] shadow transition-transform translate-y-0.5 ${
                    glossary.enabled ? 'translate-x-[22px]' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="h-px bg-[var(--oblivion-border)]" />

            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-semibold">Yeni Çevirilerden Otomatik Terim Yakala</div>
                <p className="text-xs text-[#94A3B8] cream:text-[#6B5D50] neon-green:text-[#9CA3AF] mt-0.5 leading-relaxed">
                  Çevrilen her bölümden sonra arka planda yeni özel isim ve terimleri sessizce sözlüğe
                  ekler (isteğe bağlı, varsayılan kapalı).
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={glossary.autoExtractAfterTranslate}
                onClick={handleToggleAutoExtract}
                className={`relative shrink-0 w-11 h-6 rounded-full transition-colors mt-0.5 ${
                  glossary.autoExtractAfterTranslate
                    ? 'bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]'
                    : 'bg-[#2A2442] cream:bg-[#D6C9B4] neon-green:bg-[#1E332A]'
                }`}
              >
                <span
                  className={`block w-4.5 h-4.5 rounded-full bg-white neon-green:bg-[#04130B] shadow transition-transform translate-y-0.5 ${
                    glossary.autoExtractAfterTranslate ? 'translate-x-[22px]' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          </div>

          {/* 2. Chapter Scan (Preview & Confirm) */}
          <div className="rounded-2xl p-3.5 space-y-3 bg-[var(--oblivion-surface)] border border-[var(--oblivion-border)]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles
                  className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]"
                  aria-hidden="true"
                />
                <h3 className="text-sm font-bold">Bölümlerden Terim Tara</h3>
              </div>
              <span className="text-[11px] text-[#94A3B8] cream:text-[#6B5D50] neon-green:text-[#86EFAC]/75 tabular-nums">
                Toplam {totalChapters} bölüm
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(
                [
                  { id: 'first3', label: 'İlk 3 Bölüm' },
                  { id: 'last5Translated', label: 'Son 5 Çevrilen Bölüm' },
                  { id: 'custom', label: 'Özel Aralık' }
                ] as const
              ).map((opt) => {
                const active = scanScope === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={scanning}
                    onClick={() => setScanScope(opt.id)}
                    className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                      active
                        ? 'bg-[#8B5CF6]/22 border-[#8B5CF6] text-[#F3E8FF] cream:bg-[#7C3AED] cream:border-[#7C3AED] cream:text-white neon-green:bg-[#00E676]/18 neon-green:border-[#00E676] neon-green:text-[#00E676]'
                        : 'bg-[var(--oblivion-bg)] border-[var(--oblivion-border)] text-[#CBD5E1] hover:border-[#8B5CF6]/50 cream:text-[#3A3028] cream:hover:border-[#7C3AED]/50 neon-green:text-[#A7F3D0]/80 neon-green:hover:border-[#00E676]/50'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {scanScope === 'custom' && (
              <div className="flex items-center gap-2 text-xs">
                <label className="text-[#94A3B8] cream:text-[#6B5D50] neon-green:text-[#86EFAC]/80 shrink-0">
                  Aralık:
                </label>
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, totalChapters)}
                  value={customStart}
                  disabled={scanning}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="w-20 px-2.5 py-1.5 rounded-lg bg-[var(--oblivion-bg)] border border-[var(--oblivion-border)] text-center tabular-nums focus:outline-none focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676]"
                />
                <span className="text-[#94A3B8] cream:text-[#6B5D50]">—</span>
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, totalChapters)}
                  value={customEnd}
                  disabled={scanning}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="w-20 px-2.5 py-1.5 rounded-lg bg-[var(--oblivion-bg)] border border-[var(--oblivion-border)] text-center tabular-nums focus:outline-none focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676]"
                />
                <span className="text-[11px] text-[#94A3B8] cream:text-[#6B5D50] neon-green:text-[#86EFAC]/70">
                  (en fazla 15 bölüm)
                </span>
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={scanning || totalChapters === 0}
                onClick={() => void handleStartScan()}
                className="flex-1 min-h-[40px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-all bg-[#8B5CF6] hover:bg-[#7C3AED] disabled:opacity-50 text-white cream:bg-[#7C3AED] cream:hover:bg-[#6D28D9] cream:text-white neon-green:bg-[#00E676] neon-green:hover:bg-[#00C853] neon-green:text-[#04130B]"
              >
                {scanning ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Taranıyor...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>Terimleri Tara</span>
                  </>
                )}
              </button>

              {scanning && (
                <button
                  type="button"
                  onClick={handleStopScan}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 bg-rose-500/18 hover:bg-rose-500/28 border border-rose-500/40 text-rose-200 cream:bg-rose-600/12 cream:hover:bg-rose-600/20 cream:text-rose-700 cream:border-rose-600/35 neon-green:bg-rose-500/18 neon-green:text-rose-200 transition-colors"
                >
                  <SquareStop className="w-4 h-4" />
                  <span>Durdur</span>
                </button>
              )}
            </div>

            {scanProgress && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-[#CBD5E1] cream:text-[#4A3F35] neon-green:text-[#A7F3D0]">
                  <span>{scanProgress.label}</span>
                  <span className="tabular-nums">
                    %{Math.round((scanProgress.current / Math.max(1, scanProgress.total)) * 100)}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full overflow-hidden bg-[var(--oblivion-bg)]">
                  <div
                    className="h-full rounded-full transition-all duration-300 bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]"
                    style={{
                      width: `${Math.round((scanProgress.current / Math.max(1, scanProgress.total)) * 100)}%`
                    }}
                  />
                </div>
              </div>
            )}

            {scanError && (
              <div className="flex items-start gap-2 rounded-xl p-2.5 text-xs bg-rose-500/12 border border-rose-500/35 text-rose-200 cream:bg-rose-50 cream:border-rose-300 cream:text-rose-800 neon-green:bg-rose-950/50 neon-green:border-rose-500/40 neon-green:text-rose-200">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{scanError}</span>
              </div>
            )}

            {scanNote && !scanError && (
              <div className="rounded-xl p-2.5 text-xs bg-[#8B5CF6]/12 border border-[#8B5CF6]/30 text-[#DDD6FE] cream:bg-[#7C3AED]/8 cream:border-[#7C3AED]/25 cream:text-[#4C1D95] neon-green:bg-[#00E676]/10 neon-green:border-[#00E676]/30 neon-green:text-[#A7F3D0]">
                {scanNote}
              </div>
            )}

            {/* Preview & Confirm List */}
            {previewTerms.length > 0 && (
              <div className="pt-2 space-y-2.5 border-t border-[var(--oblivion-border)]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold">
                    Önizleme ({selectedPreviewCount}/{previewTerms.length} seçili)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleToggleAllPreview}
                      className="text-[11px] font-semibold text-[#C4B5FD] hover:underline cream:text-[#7C3AED] neon-green:text-[#2DD4BF]"
                    >
                      {previewTerms.every((t) => t.selected) ? 'Seçimi Temizle' : 'Tümünü Seç'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewTerms([])}
                      className="text-[11px] font-medium text-[#94A3B8] hover:text-rose-300 cream:text-[#6B5D50] cream:hover:text-rose-700"
                    >
                      Vazgeç
                    </button>
                  </div>
                </div>

                <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
                  {previewTerms.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => handleTogglePreviewItem(item.key)}
                      className={`w-full text-left px-3 py-2 rounded-xl border flex items-center justify-between gap-2 transition-colors ${
                        item.selected
                          ? 'bg-[#8B5CF6]/14 border-[#8B5CF6]/45 cream:bg-[#7C3AED]/10 cream:border-[#7C3AED]/40 neon-green:bg-[#00E676]/12 neon-green:border-[#00E676]/45'
                          : 'bg-[var(--oblivion-bg)] border-[var(--oblivion-border)] opacity-65'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {item.selected ? (
                          <CheckSquare className="w-4 h-4 shrink-0 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" />
                        ) : (
                          <Square className="w-4 h-4 shrink-0 text-[#64748B] cream:text-[#8B7D70]" />
                        )}
                        <div className="min-w-0 text-xs">
                          <span className="font-semibold break-words">{item.original}</span>
                          <span className="mx-1.5 text-[#94A3B8] cream:text-[#786A5C]">→</span>
                          <span className="text-[#DDD6FE] cream:text-[#5B21B6] neon-green:text-[#69F0AE] font-medium break-words">
                            {item.translated}
                          </span>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 px-2 py-0.5 rounded-md text-[10px] font-semibold border ${getCategoryBadgeClasses(
                          item.category
                        )}`}
                      >
                        {GLOSSARY_CATEGORY_LABELS[item.category]}
                      </span>
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={selectedPreviewCount === 0}
                  onClick={handleCommitPreviewTerms}
                  className="w-full min-h-[40px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white cream:bg-emerald-700 cream:hover:bg-emerald-800 neon-green:bg-[#00E676] neon-green:hover:bg-[#00C853] neon-green:text-[#04130B] transition-colors"
                >
                  <Check className="w-4 h-4" />
                  <span>Seçilenleri Sözlüğe Ekle ({selectedPreviewCount})</span>
                </button>
              </div>
            )}
          </div>

          {/* 3. Saved Glossary Management */}
          <div className="rounded-2xl p-3.5 space-y-3 bg-[var(--oblivion-surface)] border border-[var(--oblivion-border)]">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className="text-sm font-bold">Kayıtlı Terimler ({glossary.entries.length})</h3>
              <div className="relative flex-1 sm:max-w-[230px]">
                <Search
                  className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[#94A3B8] cream:text-[#6B5D50] neon-green:text-[#86EFAC]/70"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Terim ara..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-xl text-xs bg-[var(--oblivion-bg)] border border-[var(--oblivion-border)] placeholder:text-[#64748B] cream:placeholder:text-[#8C7E70] focus:outline-none focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676]"
                />
              </div>
            </div>

            {/* Category Filter Row */}
            <div className="flex flex-wrap gap-1.5">
              {FILTER_TABS.map((tab) => {
                const active = categoryFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCategoryFilter(tab.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                      active
                        ? 'bg-[#8B5CF6] border-[#8B5CF6] text-white cream:bg-[#7C3AED] cream:border-[#7C3AED] cream:text-white neon-green:bg-[#00E676] neon-green:border-[#00E676] neon-green:text-[#04130B]'
                        : 'bg-[var(--oblivion-bg)] border-[var(--oblivion-border)] text-[#CBD5E1] hover:border-[#8B5CF6]/45 cream:text-[#4A3F35] cream:hover:border-[#7C3AED]/45 neon-green:text-[#A7F3D0]/80 neon-green:hover:border-[#00E676]/45'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Saved Entries List */}
            {filteredEntries.length === 0 ? (
              <div className="py-6 text-center text-xs text-[#94A3B8] cream:text-[#6B5D50] neon-green:text-[#86EFAC]/70">
                {glossary.entries.length === 0
                  ? 'Henüz kayıtlı terim yok. Yukarıdan bölümleri tarayabilir veya aşağıdan elle terim ekleyebilirsiniz.'
                  : 'Arama veya kategori filtresine uyan terim bulunamadı.'}
              </div>
            ) : (
              <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
                {filteredEntries.map((entry) => {
                  const isEditing = editingId === entry.id;
                  if (isEditing) {
                    return (
                      <div
                        key={entry.id}
                        className="p-2.5 rounded-xl bg-[var(--oblivion-bg)] border border-[#8B5CF6] cream:border-[#7C3AED] neon-green:border-[#00E676] space-y-2"
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={editOriginal}
                            onChange={(e) => setEditOriginal(e.target.value)}
                            placeholder="Orijinal terim"
                            className="px-2.5 py-1.5 rounded-lg text-xs bg-[var(--oblivion-surface)] border border-[var(--oblivion-border)] focus:outline-none focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676]"
                          />
                          <input
                            type="text"
                            value={editTranslated}
                            onChange={(e) => setEditTranslated(e.target.value)}
                            placeholder="Türkçe karşılık"
                            className="px-2.5 py-1.5 rounded-lg text-xs bg-[var(--oblivion-surface)] border border-[var(--oblivion-border)] focus:outline-none focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676]"
                          />
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <select
                            value={editCategory}
                            onChange={(e) => setEditCategory(e.target.value as GlossaryCategory)}
                            className="px-2.5 py-1.5 rounded-lg text-xs bg-[var(--oblivion-surface)] border border-[var(--oblivion-border)] focus:outline-none"
                          >
                            {CATEGORY_ORDER.map((cat) => (
                              <option key={cat} value={cat}>
                                {GLOSSARY_CATEGORY_LABELS[cat]}
                              </option>
                            ))}
                          </select>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--oblivion-surface)] border border-[var(--oblivion-border)]"
                            >
                              İptal
                            </button>
                            <button
                              type="button"
                              onClick={handleSaveEdit}
                              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#8B5CF6] text-white cream:bg-[#7C3AED] neon-green:bg-[#00E676] neon-green:text-[#04130B] inline-flex items-center gap-1"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Kaydet</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={entry.id}
                      className="px-3 py-2 rounded-xl bg-[var(--oblivion-bg)] border border-[var(--oblivion-border)] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-xs flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className="font-semibold break-words">{entry.original}</span>
                          <span className="text-[#94A3B8] cream:text-[#786A5C]">→</span>
                          <span className="font-medium text-[#DDD6FE] cream:text-[#6D28D9] neon-green:text-[#69F0AE] break-words">
                            {entry.translated}
                          </span>
                          {entry.locked && (
                            <span
                              title="Kilitli (otomatik tarama üzerine yazmaz)"
                              className="inline-flex items-center text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#2DD4BF]"
                            >
                              <Lock className="w-3 h-3" aria-label="Kilitli terim" />
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`hidden sm:inline-flex px-2 py-0.5 rounded-md text-[10px] font-semibold border ${getCategoryBadgeClasses(
                            entry.category
                          )}`}
                        >
                          {GLOSSARY_CATEGORY_LABELS[entry.category]}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleStartEdit(entry)}
                          aria-label={`${entry.original} terimini düzenle`}
                          className="w-7 h-7 rounded-lg flex items-center justify-center bg-[var(--oblivion-surface)] hover:bg-[#8B5CF6]/20 cream:hover:bg-[#7C3AED]/15 neon-green:hover:bg-[#00E676]/15 text-[#CBD5E1] cream:text-[#4A3F35] neon-green:text-[#A7F3D0] transition-colors"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteEntry(entry.id)}
                          aria-label={`${entry.original} terimini sil`}
                          className="w-7 h-7 rounded-lg flex items-center justify-center bg-[var(--oblivion-surface)] hover:bg-rose-500/20 text-[#94A3B8] hover:text-rose-300 cream:text-[#6B5D50] cream:hover:text-rose-700 neon-green:hover:text-rose-300 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* 4. Bottom Manual Add Row */}
        <div className="shrink-0 px-4 sm:px-5 py-3 border-t border-[var(--oblivion-border)] bg-[var(--oblivion-surface)]">
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto_auto] gap-2">
            <input
              type="text"
              value={manualOriginal}
              onChange={(e) => setManualOriginal(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleAddManual();
              }}
              placeholder="Orijinal (örn. Spirit Master)"
              className="px-3 py-2 rounded-xl text-xs bg-[var(--oblivion-bg)] border border-[var(--oblivion-border)] placeholder:text-[#64748B] cream:placeholder:text-[#8C7E70] focus:outline-none focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676]"
            />
            <input
              type="text"
              value={manualTranslated}
              onChange={(e) => setManualTranslated(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleAddManual();
              }}
              placeholder="Türkçe (örn. Ruh Ustası)"
              className="px-3 py-2 rounded-xl text-xs bg-[var(--oblivion-bg)] border border-[var(--oblivion-border)] placeholder:text-[#64748B] cream:placeholder:text-[#8C7E70] focus:outline-none focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676]"
            />
            <select
              value={manualCategory}
              onChange={(e) => setManualCategory(e.target.value as GlossaryCategory)}
              aria-label="Kategori"
              className="px-2.5 py-2 rounded-xl text-xs bg-[var(--oblivion-bg)] border border-[var(--oblivion-border)] focus:outline-none focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676]"
            >
              {CATEGORY_ORDER.map((cat) => (
                <option key={cat} value={cat}>
                  {GLOSSARY_CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!manualOriginal.trim() || !manualTranslated.trim()}
              onClick={handleAddManual}
              className="min-h-[36px] px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 bg-[#8B5CF6] hover:bg-[#7C3AED] disabled:opacity-45 text-white cream:bg-[#7C3AED] cream:hover:bg-[#6D28D9] neon-green:bg-[#00E676] neon-green:hover:bg-[#00C853] neon-green:text-[#04130B] transition-colors shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Ekle</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
