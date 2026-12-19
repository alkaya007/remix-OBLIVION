import { useEffect, useRef, useState } from 'react';
import {
  BookMarked,
  ChevronLeft,
  Download,
  ListOrdered,
  Replace,
  Save,
  Trash2,
  Upload
} from 'lucide-react';
import * as FenrirDB from '../services/db';
import { clearStaleDownloadJobsForBook } from '../services/backgroundScraper';
import { clearBookPendingUpdates } from '../services/updateRadar';
import type { Book, BookTermRule } from '../types';
import {
  applyTermDictionaryToChapters,
  buildTermDictionaryJson,
  mergeTermRules,
  parseTermDictionaryJson,
  replaceTermInHtml,
  replaceTermInPlainText,
  sanitizeJsonFilename,
  triggerJsonDownload,
  type EditableChapter,
  type TermReplaceOptions
} from '../utils/chapterEditorUtils';
import { useBackHistory } from '../utils/backHistory';
import { ChapterListEditor } from './ChapterListEditor';
import { ConfirmModal } from './ConfirmModal';
import { TermReplacerPanel } from './TermReplacerPanel';

interface BookEditorScreenProps {
  book: Book;
  initialTab?: 'terms' | 'chapters';
  isDownloadingBook?: boolean;
  onStopBackgroundDownload?: () => void;
  onBack: () => void;
  onBookUpdated: (updatedBook: Book) => void;
  onShowToast: (message: string, isError?: boolean) => void;
}

export function BookEditorScreen({
  book,
  initialTab = 'terms',
  isDownloadingBook = false,
  onStopBackgroundDownload,
  onBack,
  onBookUpdated,
  onShowToast
}: BookEditorScreenProps) {
  const [activeTab, setActiveTab] = useState<'terms' | 'chapters'>(initialTab);
  const [chapters, setChapters] = useState<EditableChapter[]>([]);
  const [termRules, setTermRules] = useState<BookTermRule[]>(book.termDictionary || []);
  const [pendingImportedRules, setPendingImportedRules] = useState<{
    importedCount: number;
    mergedRules: BookTermRule[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [hasUnsavedChapterChanges, setHasUnsavedChapterChanges] = useState(false);
  const dictFileInputRef = useRef<HTMLInputElement>(null);

  useBackHistory('editor-import-confirm', Boolean(pendingImportedRules), () =>
    setPendingImportedRules(null)
  );

  useEffect(() => {
    setTermRules(book.termDictionary || []);
  }, [book.id, book.termDictionary]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    FenrirDB.getAllBookChapters(book.id)
      .then((list) => {
        if (cancelled) return;
        setChapters(
          list.map((ch) => ({
            id: ch.id || `${book.id}_${ch.index}`,
            title: ch.title,
            content: ch.content,
            previousIndex: ch.index
          }))
        );
        setHasUnsavedChapterChanges(false);
      })
      .catch(() => {
        if (!cancelled) onShowToast('Bölümler yüklenemedi.', true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [book.id, onShowToast]);

  const persistChapters = async (nextChapters: EditableChapter[], successMessage: string) => {
    if (isDownloadingBook) {
      onShowToast('Bu kitap şu anda arka planda indiriliyor. Düzenlemeyi kaydetmek için önce indirmeyi durdurun veya tamamlanmasını bekleyin.', true);
      return;
    }
    if (nextChapters.length === 0) {
      onShowToast('Kitapta en az bir bölüm kalmalıdır.', true);
      return;
    }
    setSaving(true);
    try {
      const updated = await FenrirDB.replaceBookChapters(
        book.id,
        nextChapters.map((ch) => ({
          title: ch.title,
          content: ch.content,
          previousIndex: ch.previousIndex
        }))
      );
      if (updated) {
        await clearStaleDownloadJobsForBook(book.id).catch(() => {});
        await clearBookPendingUpdates(book.id).catch(() => {});
        setChapters(
          nextChapters.map((ch, idx) => ({
            ...ch,
            id: `${book.id}_${idx}`,
            previousIndex: idx
          }))
        );
        setHasUnsavedChapterChanges(false);
        onBookUpdated({ ...updated, pendingNewCount: 0 });
        onShowToast(successMessage);
      }
    } catch (err) {
      onShowToast(
        err instanceof Error ? err.message : 'Değişiklikler kaydedilemedi.',
        true
      );
    } finally {
      setSaving(false);
    }
  };

  const saveDictionaryRules = async (nextRules: BookTermRule[]) => {
    setTermRules(nextRules);
    const updatedBook = await FenrirDB.updateBookDetails(book.id, {
      termDictionary: nextRules
    });
    if (updatedBook) {
      onBookUpdated(updatedBook);
    }
  };

  const handleApplyTermReplacement = async (
    find: string,
    replaceWith: string,
    options: TermReplaceOptions
  ) => {
    let totalReplaced = 0;
    let changedChapters = 0;

    const updatedChapters = chapters.map((ch) => {
      const titleRes = replaceTermInPlainText(ch.title, find, replaceWith, options);
      const bodyRes = replaceTermInHtml(ch.content, find, replaceWith, options);
      const count = titleRes.count + bodyRes.count;
      if (count > 0) {
        totalReplaced += count;
        changedChapters++;
        return {
          ...ch,
          title: titleRes.text,
          content: bodyRes.html
        };
      }
      return ch;
    });

    if (totalReplaced === 0) {
      onShowToast('Kitapta değiştirilecek eşleşme bulunamadı.', true);
      return;
    }

    const nextRules = mergeTermRules(termRules, [
      {
        id: `term_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        find,
        replaceWith,
        caseSensitive: options.caseSensitive,
        wholeWord: options.wholeWord,
        createdAt: Date.now()
      }
    ]);

    await saveDictionaryRules(nextRules);
    await persistChapters(
      updatedChapters,
      `${changedChapters} bölümde toplam ${totalReplaced} terim güncellendi ve sözlüğe kaydedildi.`
    );
  };

  const handleExportDictionary = () => {
    if (termRules.length === 0) {
      onShowToast('Bu kitap için dışa aktarılacak terim kuralı henüz yok.', true);
      return;
    }
    const json = buildTermDictionaryJson(book.title, termRules);
    const filename = sanitizeJsonFilename(book.title, 'terim-sozlugu');
    triggerJsonDownload(json, filename);
    onShowToast(`${termRules.length} terim kuralı dışa aktarıldı.`);
  };

  const handleImportDictionaryFile = async (file: File) => {
    try {
      const raw = await file.text();
      const imported = parseTermDictionaryJson(raw);
      const merged = mergeTermRules(termRules, imported);
      await saveDictionaryRules(merged);
      setPendingImportedRules({
        importedCount: imported.length,
        mergedRules: merged
      });
    } catch (err) {
      onShowToast(
        err instanceof Error ? err.message : 'Sözlük dosyası okunamadı.',
        true
      );
    }
  };

  const handleApplyRulesListToBook = async (rulesToApply: BookTermRule[]) => {
    if (rulesToApply.length === 0) {
      onShowToast('Uygulanacak terim kuralı yok.', true);
      return;
    }
    const res = applyTermDictionaryToChapters(chapters, rulesToApply);
    if (res.totalReplaced === 0) {
      onShowToast('Mevcut bölümlerde sözlükle eşleşen yeni terim bulunamadı.');
      return;
    }
    await persistChapters(
      res.chapters,
      `${res.changedChapters} bölümde toplam ${res.totalReplaced} terim güncellendi.`
    );
  };

  const handleDeleteRule = async (ruleId: string) => {
    const next = termRules.filter((r) => r.id !== ruleId);
    await saveDictionaryRules(next);
    onShowToast('Terim kuralı sözlükten kaldırıldı.');
  };

  return (
    <section
      className="min-h-dvh flex flex-col oblivion-backdrop pb-[calc(88px+var(--safe-bottom))]"
      aria-label="Kitap Bölüm ve Terim Editörü"
    >
      <header className="sticky top-0 z-20 h-[calc(56px+var(--safe-top))] pt-[var(--safe-top)] bg-[#09080E]/88 backdrop-blur-xl border-b border-[#2A2442] px-3 sm:px-6 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          aria-label="Geri dön"
          className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[#E2E8F0] hover:bg-[#1A172B] transition-colors shrink-0"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>

        <div className="flex-1 min-w-0">
          <div className="text-[11px] text-[#94A3B8] truncate">{book.title}</div>
          <div className="font-brand-gothic text-sm sm:text-base font-bold text-[#E2E8F0] truncate">
            Bölüm ve Terim Editörü
          </div>
        </div>

        {hasUnsavedChapterChanges && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void persistChapters(chapters, 'Bölüm düzenlemeleri kaydedildi.')}
            className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 shadow-[0_0_16px_rgba(139,92,246,0.38)] shrink-0"
          >
            <Save className="w-4 h-4" />
            <span>Kaydet</span>
          </button>
        )}
      </header>

      <main className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 py-5 space-y-5">
        {isDownloadingBook && (
          <div className="bg-amber-500/12 cream:bg-[#FEF3C7] neon-green:bg-amber-500/10 backdrop-blur-md border border-amber-500/40 cream:border-amber-500/45 rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm">
            <p className="text-xs sm:text-sm text-[#FDE68A] cream:text-[#78350F] leading-snug">
              Bu kitabın yeni bölümleri şu anda arka planda indiriliyor. Bölüm düzenlemelerini kaydetmek için önce indirmeyi durdurun veya tamamlanmasını bekleyin.
            </p>
            {onStopBackgroundDownload && (
              <button
                type="button"
                onClick={onStopBackgroundDownload}
                className="min-h-[36px] self-start sm:self-auto px-3 py-1.5 rounded-xl bg-red-600/20 hover:bg-red-600/30 cream:bg-[#FEE2E2] cream:hover:bg-[#FECACA] border border-red-500/40 cream:border-red-400/60 text-[#FCA5A5] cream:text-[#991B1B] text-xs font-semibold shrink-0"
              >
                İndirmeyi Durdur
              </button>
            )}
          </div>
        )}

        {/* Tabs */}
        <div className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-[#12101E]/85 backdrop-blur-md border border-[#2A2442]">
          <button
            type="button"
            onClick={() => setActiveTab('terms')}
            className={`min-h-[42px] px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all ${
              activeTab === 'terms'
                ? 'bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] text-white shadow-[0_0_16px_rgba(139,92,246,0.35)]'
                : 'text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            <Replace className="w-4 h-4" />
            <span>Terim Değiştir & Dinle</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('chapters')}
            className={`min-h-[42px] px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all ${
              activeTab === 'chapters'
                ? 'bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] text-white shadow-[0_0_16px_rgba(139,92,246,0.35)]'
                : 'text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            <ListOrdered className="w-4 h-4" />
            <span>Bölümleri Düzenle ({chapters.length})</span>
          </button>
        </div>

        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center gap-3 text-sm text-[#94A3B8]">
            <div className="w-8 h-8 rounded-full border-2 border-[#2A2442] border-t-[#A855F7] animate-spin" />
            <span>Kitap bölümleri yükleniyor...</span>
          </div>
        ) : activeTab === 'terms' ? (
          <div className="space-y-5">
            {/* Dictionary Import / Export Bar */}
            <div className="bg-[#12101E]/80 backdrop-blur-md border border-[#2A2442] rounded-2xl p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#E2E8F0]">
                    <BookMarked className="w-4 h-4 text-[#A855F7]" aria-hidden="true" />
                    <span>Kitap Terim Sözlüğü ({termRules.length} kural)</span>
                  </div>
                  <p className="text-xs text-[#94A3B8]">
                    Yeni bölüm eklendiğinde bu kurallar otomatik uygulanır; .json olarak yedekleyip başka kitaplara aktarabilirsiniz.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleExportDictionary}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#E2E8F0] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
                    <span>Sözlüğü Dışa Aktar (.json)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => dictFileInputRef.current?.click()}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#E2E8F0] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <Upload className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                    <span>Sözlük İçe Aktar (.json)</span>
                  </button>

                  <input
                    ref={dictFileInputRef}
                    type="file"
                    accept=".json,application/json"
                    hidden
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleImportDictionaryFile(file);
                      e.target.value = '';
                    }}
                  />
                </div>
              </div>

              {termRules.length > 0 && (
                <div className="pt-2 border-t border-[#2A2442]/70 space-y-2.5">
                  <ul className="max-h-44 overflow-y-auto divide-y divide-[#2A2442]/60 rounded-xl bg-[#09080E]/85 border border-[#2A2442]">
                    {termRules.map((rule) => (
                      <li
                        key={rule.id}
                        className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 flex-1 truncate">
                          <span className="font-semibold text-[#E2E8F0]">{rule.find}</span>
                          <span className="text-[#64748B] mx-1.5">→</span>
                          <span className="text-emerald-300">{rule.replaceWith}</span>
                          <span className="text-[#64748B] ml-2">
                            {rule.wholeWord ? 'Tam kelime' : 'Parça'}
                            {rule.caseSensitive ? ' · Harf duyarlı' : ''}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteRule(rule.id)}
                          aria-label={`${rule.find} kuralını sil`}
                          className="w-8 h-8 rounded-lg hover:bg-red-500/15 text-red-400 flex items-center justify-center shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleApplyRulesListToBook(termRules)}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#8B5CF6]/20 hover:bg-[#8B5CF6]/30 border border-[#8B5CF6]/45 text-xs font-semibold text-[#E2E8F0] inline-flex items-center gap-1.5 transition-colors"
                    >
                      <Replace className="w-3.5 h-3.5 text-[#A855F7]" />
                      <span>Kayıtlı Sözlüğü Tüm Bölümlere Uygula</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            <TermReplacerPanel
              chapters={chapters}
              applyButtonLabel="Tüm Kitapta Değiştir ve Kaydet"
              onApplyReplacement={handleApplyTermReplacement}
              onShowToast={onShowToast}
            />
          </div>
        ) : (
          <ChapterListEditor
            chapters={chapters}
            onChangeChapters={(next) => {
              setChapters(next);
              setHasUnsavedChapterChanges(true);
            }}
            onShowToast={onShowToast}
          />
        )}
      </main>

      {/* Sticky Save Bar when chapter order/content has unsaved changes */}
      {hasUnsavedChapterChanges && activeTab === 'chapters' && (
        <div className="fixed bottom-0 left-0 right-0 z-30 bg-[#09080E]/92 backdrop-blur-xl border-t border-[#2A2442] px-4 py-3 pb-[calc(12px+var(--safe-bottom))]">
          <div className="max-w-4xl mx-auto flex items-center justify-between gap-3">
            <span className="text-xs sm:text-sm text-amber-300 font-medium">
              Kaydedilmemiş bölüm değişiklikleri var
            </span>
            <button
              type="button"
              disabled={saving}
              onClick={() => void persistChapters(chapters, 'Bölüm düzenlemeleri kaydedildi.')}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-2 shadow-[0_0_18px_rgba(139,92,246,0.38)] shrink-0"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? 'Kaydediliyor...' : 'Değişiklikleri Kaydet'}</span>
            </button>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(pendingImportedRules)}
        title="Sözlük İçe Aktarıldı"
        description={
          pendingImportedRules
            ? `${pendingImportedRules.importedCount} terim kuralı kitabın sözlüğüne eklendi (toplam ${pendingImportedRules.mergedRules.length} kural).\n\nEklenen kuralları kitabın tüm bölümlerine hemen uygulamak ister misiniz?`
            : ''
        }
        confirmLabel="Tüm Bölümlere Hemen Uygula"
        cancelLabel="Sadece Sözlüğe Kaydet"
        onConfirm={() => {
          if (!pendingImportedRules) return;
          const rules = pendingImportedRules.mergedRules;
          setPendingImportedRules(null);
          void handleApplyRulesListToBook(rules);
        }}
        onCancel={() => {
          setPendingImportedRules(null);
          onShowToast('Sözlük kuralları kitaba kaydedildi.');
        }}
      />
    </section>
  );
}
