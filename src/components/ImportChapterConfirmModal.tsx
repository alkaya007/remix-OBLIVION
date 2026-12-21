import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  BookPlus,
  Check,
  FileText,
  Loader2,
  Pencil,
  Sparkles,
  X
} from 'lucide-react';
import {
  findBestMatchingBook,
  type StagedImportPackage
} from '../services/packageImporter';
import { useBackHistory } from '../utils/backHistory';
import type { Book } from '../types';

interface ImportChapterConfirmModalProps {
  open: boolean;
  staged: StagedImportPackage | null;
  existingBooks: Book[];
  saving?: boolean;
  onConfirm: (decision: {
    targetBookId: string | null;
    bookTitle: string;
    singleChapterTitle?: string;
    renameExistingBook: boolean;
  }) => void;
  onCancel: () => void;
}

const CREATE_NEW_BOOK_VALUE = '__CREATE_NEW_BOOK__';

function formatCount(n: number): string {
  return Math.max(0, Math.round(n)).toLocaleString('tr-TR');
}

export function ImportChapterConfirmModal({
  open,
  staged,
  existingBooks,
  saving = false,
  onConfirm,
  onCancel
}: ImportChapterConfirmModalProps) {
  useBackHistory('import-chapter-confirm', open, () => {
    if (!saving) onCancel();
  });

  const autoMatch = useMemo(() => {
    if (!staged) return null;
    return findBestMatchingBook(existingBooks, staged);
  }, [existingBooks, staged]);

  const sortedBooks = useMemo(() => {
    const list = [...existingBooks].sort((a, b) => {
      if (autoMatch && a.id === autoMatch.book.id) return -1;
      if (autoMatch && b.id === autoMatch.book.id) return 1;
      return (b.lastActivityAt || b.lastReadTime || 0) - (a.lastActivityAt || a.lastReadTime || 0);
    });
    return list;
  }, [autoMatch, existingBooks]);

  const [selectedTarget, setSelectedTarget] = useState<string>(CREATE_NEW_BOOK_VALUE);
  const [bookTitleInput, setBookTitleInput] = useState('');
  const [renameExisting, setRenameExisting] = useState(false);
  const [singleChapterTitleInput, setSingleChapterTitleInput] = useState('');

  useEffect(() => {
    if (!open || !staged) return;
    if (autoMatch) {
      setSelectedTarget(autoMatch.book.id);
      setBookTitleInput(autoMatch.book.title);
      setRenameExisting(false);
    } else {
      setSelectedTarget(CREATE_NEW_BOOK_VALUE);
      setBookTitleInput(staged.bookTitle || 'Web Romanı');
      setRenameExisting(false);
    }
    setSingleChapterTitleInput(staged.chapters[0]?.title || 'Bölüm 1');
  }, [autoMatch, open, staged]);

  if (!open || !staged) return null;

  const isCreatingNew = selectedTarget === CREATE_NEW_BOOK_VALUE;
  const selectedExistingBook = isCreatingNew
    ? null
    : existingBooks.find((b) => b.id === selectedTarget) || null;
  const isSingleChapter = staged.chapters.length === 1;
  const firstChapter = staged.chapters[0];

  const handleTargetChange = (nextValue: string) => {
    setSelectedTarget(nextValue);
    if (nextValue === CREATE_NEW_BOOK_VALUE) {
      setBookTitleInput(staged.bookTitle || 'Web Romanı');
      setRenameExisting(false);
    } else {
      const found = existingBooks.find((b) => b.id === nextValue);
      setBookTitleInput(found?.title || staged.bookTitle || 'Web Romanı');
      setRenameExisting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    onConfirm({
      targetBookId: isCreatingNew ? null : selectedTarget,
      bookTitle: bookTitleInput.trim() || staged.bookTitle || 'Web Romanı',
      singleChapterTitle: isSingleChapter ? singleChapterTitleInput.trim() : undefined,
      renameExistingBook: !isCreatingNew && renameExisting
    });
  };

  const sourceHeading =
    staged.sourceLabel === 'bookmarklet'
      ? 'Yer İminden Bölüm Aktarımı'
      : staged.sourceLabel === 'html_paste'
        ? 'HTML Kaynağından Bölüm Aktarımı'
        : 'Bölüm Paketini İçe Aktar';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 cream:bg-[#241E1A]/45 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={sourceHeading}
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) {
          onCancel();
        }
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg bg-[#12101E]/96 cream:bg-[#FBF7F0] neon-green:bg-[#0B120F] backdrop-blur-xl border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/28 rounded-2xl overflow-hidden shadow-[0_16px_48px_rgba(0,0,0,0.75)] cream:shadow-[0_18px_48px_rgba(36,30,26,0.18)] neon-green:shadow-[0_18px_52px_rgba(0,0,0,0.85)] flex flex-col max-h-[90dvh]"
      >
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <BookPlus
              className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
              aria-hidden="true"
            />
            <h2 className="font-brand-gothic text-sm sm:text-base font-bold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate">
              {sourceHeading}
            </h2>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={onCancel}
            aria-label="Kapat"
            className="w-10 h-10 rounded-full hover:bg-[#1A172B] cream:hover:bg-[#EFE7D9] neon-green:hover:bg-[#13201A] disabled:opacity-40 text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#6B6056] cream:hover:text-[#241E1A] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC] flex items-center justify-center shrink-0 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          {/* Extracted Content Summary & Preview */}
          <div className="p-3.5 rounded-xl bg-[#0D0B16]/90 cream:bg-[#F3EDE2] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/22 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="inline-flex items-center gap-1.5 font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                <FileText
                  className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                  aria-hidden="true"
                />
                <span className="tabular-nums">
                  {staged.chapters.length} bölüm · ~{formatCount(staged.totalWordCount)} kelime
                </span>
              </div>
              <span className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] tabular-nums">
                {formatCount(staged.totalCharCount)} karakter
              </span>
            </div>

            {firstChapter?.plainTextPreview && (
              <p className="text-[11.5px] leading-relaxed text-[#CBD5E1]/90 cream:text-[#4A4038] neon-green:text-[#C5E0CF] line-clamp-2 border-t border-[#2A2442]/60 cream:border-[#E2D8C8] neon-green:border-[#00E676]/15 pt-2">
                {firstChapter.plainTextPreview}
                {firstChapter.charCount > 260 ? '…' : ''}
              </p>
            )}

            {staged.shortChapterCount > 0 && (
              <div className="flex items-start gap-2 rounded-lg bg-amber-500/12 cream:bg-[#FEF3C7] border border-amber-500/35 px-2.5 py-2 text-[11px] text-amber-200 cream:text-[#92400E] neon-green:text-amber-300">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  {staged.shortChapterCount === staged.chapters.length
                    ? 'Uyarı: Çekilen bölüm metni çok kısa (100 karakterin altında). Sayfa tam yüklenmemiş olabilir.'
                    : `Uyarı: ${staged.shortChapterCount} bölüm 100 karakterden kısa görünüyor.`}
                </span>
              </div>
            )}
          </div>

          {/* Target Book Selection */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="import-target-book-select"
                className="text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]"
              >
                Hedef Kitap
              </label>
              {autoMatch && selectedTarget === autoMatch.book.id && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400 cream:text-[#15803D] neon-green:text-[#00E676]">
                  <Sparkles className="w-3 h-3" aria-hidden="true" />
                  <span>
                    {autoMatch.reason === 'url'
                      ? 'Kaynak URL ile otomatik eşleşti'
                      : 'Kitap adıyla otomatik eşleşti'}
                  </span>
                </span>
              )}
            </div>

            <select
              id="import-target-book-select"
              value={selectedTarget}
              disabled={saving}
              onChange={(e) => handleTargetChange(e.target.value)}
              className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#09080E] cream:bg-[#FFFFFF] neon-green:bg-[#070C0A] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/28 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] text-sm text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] outline-none"
            >
              {sortedBooks.length > 0 && (
                <optgroup label="Mevcut Kitaba Ekle (Sona Eklenir)">
                  {sortedBooks.map((book) => (
                    <option key={book.id} value={book.id}>
                      {autoMatch?.book.id === book.id ? '★ ' : ''}
                      {book.title} ({book.totalChapters} bölüm)
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Yeni Kitap">
                <option value={CREATE_NEW_BOOK_VALUE}>+ Yeni Kitap Olarak Oluştur</option>
              </optgroup>
            </select>

            {selectedExistingBook ? (
              <div className="flex items-center justify-between gap-2 text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                <span>
                  Bölümler mevcut {selectedExistingBook.totalChapters} bölümün sonuna eklenir;
                  boş/yarım bölümler onarılır, mükerrerler atlanır.
                </span>
              </div>
            ) : (
              <p className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                Kütüphanede yeni bir kitap oluşturulacaktır.
              </p>
            )}
          </div>

          {/* Editable Book Title */}
          {isCreatingNew ? (
            <div className="space-y-1.5">
              <label
                htmlFor="import-book-title-input"
                className="text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]"
              >
                Kitap Adı
              </label>
              <input
                id="import-book-title-input"
                type="text"
                required
                disabled={saving}
                value={bookTitleInput}
                onChange={(e) => setBookTitleInput(e.target.value)}
                placeholder="Kitap adını girin..."
                className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#09080E] cream:bg-[#FFFFFF] neon-green:bg-[#070C0A] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/28 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] text-sm text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] outline-none"
              />
            </div>
          ) : (
            <div className="space-y-2">
              <label className="inline-flex items-center gap-2 text-xs text-[#CBD5E1] cream:text-[#4A4038] neon-green:text-[#C5E0CF] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={renameExisting}
                  disabled={saving}
                  onChange={(e) => {
                    setRenameExisting(e.target.checked);
                    if (e.target.checked && selectedExistingBook) {
                      setBookTitleInput(selectedExistingBook.title);
                    }
                  }}
                  className="w-4 h-4 rounded accent-[#8B5CF6] cream:accent-[#7C3AED] neon-green:accent-[#00E676]"
                />
                <Pencil className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" aria-hidden="true" />
                <span>Mevcut kitabın adını da düzenle</span>
              </label>

              {renameExisting && (
                <input
                  type="text"
                  required
                  disabled={saving}
                  value={bookTitleInput}
                  onChange={(e) => setBookTitleInput(e.target.value)}
                  aria-label="Yeni kitap adı"
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#09080E] cream:bg-[#FFFFFF] neon-green:bg-[#070C0A] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/28 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] text-sm text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] outline-none"
                />
              )}
            </div>
          )}

          {/* Editable Single Chapter Title */}
          {isSingleChapter && (
            <div className="space-y-1.5">
              <label
                htmlFor="import-chapter-title-input"
                className="text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]"
              >
                Bölüm Başlığı
              </label>
              <input
                id="import-chapter-title-input"
                type="text"
                disabled={saving}
                value={singleChapterTitleInput}
                onChange={(e) => setSingleChapterTitleInput(e.target.value)}
                placeholder="Bölüm başlığı..."
                className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#09080E] cream:bg-[#FFFFFF] neon-green:bg-[#070C0A] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/28 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] text-sm text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] outline-none"
              />
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-4 py-3.5 border-t border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 bg-[#0D0B16]/85 cream:bg-[#F3EDE2] neon-green:bg-[#08100C] flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={saving}
            onClick={onCancel}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] cream:bg-[#FFFFFF] cream:hover:bg-[#EFE7D9] neon-green:bg-[#13201A] neon-green:hover:bg-[#1A2B23] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 disabled:opacity-45 text-xs sm:text-sm font-medium text-[#CBD5E1] cream:text-[#4A4038] neon-green:text-[#C5E0CF] transition-colors"
          >
            İptal
          </button>

          <button
            type="submit"
            disabled={saving}
            className="min-h-[44px] px-5 py-2 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] cream:from-[#7C3AED] cream:to-[#8B5CF6] cream:hover:from-[#6D28D9] cream:hover:to-[#7C3AED] neon-green:from-[#00E676] neon-green:to-[#2DD4BF] neon-green:hover:from-[#2DD4BF] neon-green:hover:to-[#00E676] disabled:opacity-50 text-white neon-green:text-[#04130B] text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[0_0_16px_rgba(139,92,246,0.32)] transition-all"
          >
            {saving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>Kaydediliyor...</span>
              </>
            ) : isCreatingNew ? (
              <>
                <BookOpen className="w-4 h-4" aria-hidden="true" />
                <span>Yeni Kitap Oluştur</span>
              </>
            ) : (
              <>
                <Check className="w-4 h-4" aria-hidden="true" />
                <span>Seçili Kitaba Ekle</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
