import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  Check,
  Pencil,
  Search,
  Trash2,
  X
} from 'lucide-react';
import { useBackHistory } from '../utils/backHistory';
import {
  countWordsFromHtml,
  extractChapterNumberFromTitle,
  extractChapterPlainText,
  findDuplicateChapterIds,
  plainTextToChapterHtml,
  type EditableChapter
} from '../utils/chapterEditorUtils';

interface ChapterListEditorProps {
  chapters: EditableChapter[];
  onChangeChapters: (next: EditableChapter[]) => void;
  onShowToast?: (message: string, isError?: boolean) => void;
}

export function ChapterListEditor({
  chapters,
  onChangeChapters,
  onShowToast
}: ChapterListEditorProps) {
  const [search, setSearch] = useState('');
  const [displayLimit, setDisplayLimit] = useState(100);

  // Modal/inline edit state for a single chapter
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editPlainBody, setEditPlainBody] = useState('');
  const [editPosition, setEditPosition] = useState('1');

  useBackHistory('editor-chapter-modal', Boolean(editingId), () => setEditingId(null));

  const duplicateIds = useMemo(() => findDuplicateChapterIds(chapters), [chapters]);

  const wordCountByChapterId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ch of chapters) {
      counts.set(ch.id, countWordsFromHtml(ch.content));
    }
    return counts;
  }, [chapters]);

  const filteredChapters = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) {
      return chapters.map((ch, idx) => ({ ch, realIndex: idx }));
    }
    return chapters
      .map((ch, idx) => ({ ch, realIndex: idx }))
      .filter(({ ch }) => ch.title.toLowerCase().includes(q));
  }, [chapters, search]);

  const handleRemoveDuplicates = () => {
    if (duplicateIds.size === 0) return;
    const next = chapters.filter((ch) => !duplicateIds.has(ch.id));
    if (next.length === 0) {
      onShowToast?.('En az bir bölüm kalmalıdır.', true);
      return;
    }
    onChangeChapters(next);
    onShowToast?.(`${duplicateIds.size} tekrar eden bölüm silindi.`);
  };

  const handleDeleteChapter = (realIndex: number) => {
    if (chapters.length <= 1) {
      onShowToast?.('Kitapta en az bir bölüm kalmalıdır.', true);
      return;
    }
    const target = chapters[realIndex];
    const next = chapters.filter((_, idx) => idx !== realIndex);
    onChangeChapters(next);
    if (editingId === target.id) setEditingId(null);
  };

  const handleMove = (fromIndex: number, toIndex: number) => {
    if (toIndex < 0 || toIndex >= chapters.length || fromIndex === toIndex) return;
    const next = [...chapters];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    onChangeChapters(next);
  };

  const handleReverseAll = () => {
    onChangeChapters([...chapters].reverse());
    onShowToast?.('Bölüm sırası ters çevrildi.');
  };

  const handleSortByNumber = () => {
    const sorted = [...chapters].sort((a, b) => {
      const na = extractChapterNumberFromTitle(a.title);
      const nb = extractChapterNumberFromTitle(b.title);
      if (na !== null && nb !== null) return na - nb;
      if (na !== null) return -1;
      if (nb !== null) return 1;
      return 0;
    });
    onChangeChapters(sorted);
    onShowToast?.('Bölümler numaraya göre sıralandı.');
  };

  const openEditorForChapter = (ch: EditableChapter, realIndex: number) => {
    setEditingId(ch.id);
    setEditTitle(ch.title);
    setEditPlainBody(extractChapterPlainText(ch.content));
    setEditPosition(String(realIndex + 1));
  };

  const saveChapterEdit = () => {
    if (!editingId) return;
    const currentIdx = chapters.findIndex((c) => c.id === editingId);
    if (currentIdx === -1) {
      setEditingId(null);
      return;
    }

    const updatedChapter: EditableChapter = {
      ...chapters[currentIdx],
      title: editTitle.trim() || chapters[currentIdx].title,
      content: plainTextToChapterHtml(editPlainBody)
    };

    const next = [...chapters];
    next[currentIdx] = updatedChapter;

    const targetPos = Math.max(
      1,
      Math.min(next.length, parseInt(editPosition, 10) || currentIdx + 1)
    ) - 1;

    if (targetPos !== currentIdx) {
      const [moved] = next.splice(currentIdx, 1);
      next.splice(targetPos, 0, moved);
    }

    onChangeChapters(next);
    setEditingId(null);
    onShowToast?.('Bölüm düzenlemesi uygulandı.');
  };

  return (
    <div className="space-y-4">
      {/* Duplicate Warning Banner */}
      {duplicateIds.size > 0 && (
        <div className="bg-amber-500/12 backdrop-blur-md border border-amber-500/35 rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-100 leading-relaxed">
              <strong>{duplicateIds.size} adet</strong> aynı/tekrar eden bölüm tespit edildi
              (aynı adres, başlık veya içerik).
            </div>
          </div>

          <button
            type="button"
            onClick={handleRemoveDuplicates}
            className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#09080E] text-xs font-bold whitespace-nowrap shrink-0"
          >
            Tekrarları Sil ({duplicateIds.size})
          </button>
        </div>
      )}

      {/* Controls */}
      <div className="bg-[#12101E]/80 backdrop-blur-md border border-[#2A2442] rounded-2xl overflow-hidden">
        <div className="p-3.5 border-b border-[#2A2442] flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[170px]">
            <Search
              className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Bölüm ara..."
              className="w-full min-h-[38px] bg-[#09080E] text-[#E2E8F0] placeholder:text-[#64748B] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl pl-8 pr-3 py-1.5 text-xs outline-none"
            />
          </div>

          <button
            type="button"
            onClick={handleSortByNumber}
            className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#E2E8F0]"
          >
            1→N Sırala
          </button>

          <button
            type="button"
            onClick={handleReverseAll}
            className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#E2E8F0] inline-flex items-center gap-1.5"
          >
            <ArrowDownUp className="w-3.5 h-3.5 text-[#A855F7]" />
            <span>Ters Çevir</span>
          </button>

          <span className="text-xs text-[#94A3B8] tabular-nums ml-auto">
            Toplam {chapters.length} bölüm
          </span>
        </div>

        <ul className="max-h-[420px] overflow-y-auto divide-y divide-[#2A2442]/60">
          {filteredChapters.length === 0 ? (
            <li className="py-10 text-center text-sm text-[#94A3B8]">
              Eşleşen bölüm bulunamadı.
            </li>
          ) : (
            <>
              {filteredChapters.slice(0, displayLimit).map(({ ch, realIndex }) => {
                const isDup = duplicateIds.has(ch.id);
                const wordCount = wordCountByChapterId.get(ch.id) ?? 0;
                return (
                  <li
                    key={ch.id}
                    className={`px-3.5 py-2.5 flex items-center gap-2.5 ${
                      isDup ? 'bg-amber-500/5' : 'hover:bg-[#1A172B]/70'
                    } transition-colors`}
                  >
                    <span className="text-xs font-semibold text-[#94A3B8] min-w-[30px] tabular-nums shrink-0">
                      {realIndex + 1}
                    </span>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm text-[#E2E8F0] truncate">{ch.title}</span>
                        {isDup && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-semibold shrink-0">
                            Tekrar
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[#64748B] tabular-nums">
                        {wordCount} kelime
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={realIndex === 0}
                        onClick={() => handleMove(realIndex, realIndex - 1)}
                        aria-label={`${ch.title} yukarı taşı`}
                        title="Yukarı taşı"
                        className="w-9 h-9 rounded-lg bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442]/70 disabled:opacity-30 text-[#CBD5E1] flex items-center justify-center"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        disabled={realIndex === chapters.length - 1}
                        onClick={() => handleMove(realIndex, realIndex + 1)}
                        aria-label={`${ch.title} aşağı taşı`}
                        title="Aşağı taşı"
                        className="w-9 h-9 rounded-lg bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442]/70 disabled:opacity-30 text-[#CBD5E1] flex items-center justify-center"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => openEditorForChapter(ch, realIndex)}
                        aria-label={`${ch.title} düzenle`}
                        title="Başlık, sıra ve metni düzenle"
                        className="w-9 h-9 rounded-lg bg-[#1A172B] hover:bg-[#8B5CF6]/25 border border-[#2A2442]/70 text-[#C4B5FD] flex items-center justify-center"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        disabled={chapters.length <= 1}
                        onClick={() => handleDeleteChapter(realIndex)}
                        aria-label={`${ch.title} sil`}
                        title="Bölümü sil"
                        className="w-9 h-9 rounded-lg bg-[#1A172B] hover:bg-red-600/30 border border-[#2A2442]/70 disabled:opacity-30 text-red-400 flex items-center justify-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </li>
                );
              })}

              {filteredChapters.length > displayLimit && (
                <li className="p-3 bg-[#09080E]/60 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setDisplayLimit((prev) => prev + 200)}
                    className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#E2E8F0]"
                  >
                    Daha Fazla Göster ({filteredChapters.length - displayLimit} kalan)
                  </button>
                  <button
                    type="button"
                    onClick={() => setDisplayLimit(filteredChapters.length)}
                    className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#94A3B8]"
                  >
                    Tümünü Listele
                  </button>
                </li>
              )}
            </>
          )}
        </ul>
      </div>

      {/* Single Chapter Edit Modal */}
      {editingId && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Bölümü Düzenle"
        >
          <div className="w-full max-w-2xl bg-[#12101E]/95 backdrop-blur-xl border border-[#2A2442] rounded-2xl overflow-hidden shadow-[0_16px_48px_rgba(0,0,0,0.75)] flex flex-col max-h-[90dvh]">
            <div className="px-4 py-3 border-b border-[#2A2442] flex items-center justify-between gap-2">
              <h3 className="font-brand-gothic text-sm sm:text-base font-bold text-[#E2E8F0]">
                Bölümü Düzenle
              </h3>
              <button
                type="button"
                onClick={() => setEditingId(null)}
                aria-label="Kapat"
                className="w-9 h-9 rounded-full hover:bg-[#1A172B] text-[#94A3B8] hover:text-[#E2E8F0] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3.5 overflow-y-auto flex-1">
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_110px] gap-3">
                <div className="space-y-1">
                  <label htmlFor="chapter-edit-title" className="text-xs font-semibold text-[#94A3B8]">
                    Bölüm Başlığı
                  </label>
                  <input
                    id="chapter-edit-title"
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="w-full min-h-[42px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-2 text-sm outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="chapter-edit-pos" className="text-xs font-semibold text-[#94A3B8]">
                    Sıra (1-{chapters.length})
                  </label>
                  <input
                    id="chapter-edit-pos"
                    type="number"
                    min={1}
                    max={chapters.length}
                    value={editPosition}
                    onChange={(e) => setEditPosition(e.target.value)}
                    className="w-full min-h-[42px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-2 text-sm tabular-nums outline-none"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="chapter-edit-body" className="text-xs font-semibold text-[#94A3B8]">
                  Bölüm Metni
                </label>
                <textarea
                  id="chapter-edit-body"
                  rows={12}
                  value={editPlainBody}
                  onChange={(e) => setEditPlainBody(e.target.value)}
                  className="w-full bg-[#09080E] text-[#CBD5E1] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed outline-none resize-y min-h-[240px]"
                />
              </div>
            </div>

            <div className="px-4 py-3 border-t border-[#2A2442] bg-[#0D0B16]/90 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingId(null)}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs sm:text-sm font-medium text-[#E2E8F0]"
              >
                İptal
              </button>
              <button
                type="button"
                onClick={saveChapterEdit}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-xs sm:text-sm font-semibold text-white inline-flex items-center gap-1.5 shadow-[0_0_14px_rgba(139,92,246,0.35)]"
              >
                <Check className="w-4 h-4" />
                <span>Uygula</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
