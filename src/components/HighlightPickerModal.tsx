import { useEffect, useState } from 'react';
import { Bookmark, Headphones, Quote, Trash2, X } from 'lucide-react';
import type { BookHighlight, HighlightColor } from '../types';

export const HIGHLIGHT_COLORS: Array<{
  id: HighlightColor;
  label: string;
  dotClass: string;
  activeRingClass: string;
}> = [
  {
    id: 'purple',
    label: 'Mor',
    dotClass: 'bg-[#8B5CF6]',
    activeRingClass: 'ring-2 ring-[#C4B5FD] border-[#8B5CF6] bg-[#8B5CF6]/20'
  },
  {
    id: 'amber',
    label: 'Altın',
    dotClass: 'bg-amber-500',
    activeRingClass: 'ring-2 ring-amber-300 border-amber-500 bg-amber-500/20'
  },
  {
    id: 'crimson',
    label: 'Kızıl',
    dotClass: 'bg-red-500',
    activeRingClass: 'ring-2 ring-red-300 border-red-500 bg-red-500/20'
  },
  {
    id: 'emerald',
    label: 'Zümrüt',
    dotClass: 'bg-emerald-500',
    activeRingClass: 'ring-2 ring-emerald-300 border-emerald-500 bg-emerald-500/20'
  }
];

interface HighlightPickerModalProps {
  open: boolean;
  paragraphText: string;
  existingHighlight: BookHighlight | null;
  onSave: (color: HighlightColor, note: string) => void;
  onRemove: () => void;
  onPlayFromHere: () => void;
  onCreateQuoteCard?: () => void;
  onClose: () => void;
}

export function HighlightPickerModal({
  open,
  paragraphText,
  existingHighlight,
  onSave,
  onRemove,
  onPlayFromHere,
  onCreateQuoteCard,
  onClose
}: HighlightPickerModalProps) {
  const [selectedColor, setSelectedColor] = useState<HighlightColor>('purple');
  const [note, setNote] = useState('');

  useEffect(() => {
    if (!open) return;
    setSelectedColor(existingHighlight?.color || 'purple');
    setNote(existingHighlight?.note || '');
  }, [existingHighlight, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="highlight-picker-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-[#12101E]/98 border border-[#2A2442] shadow-[0_16px_48px_rgba(0,0,0,0.75)] overflow-hidden pb-[var(--safe-bottom)]">
        <div className="px-4 sm:px-5 py-3.5 border-b border-[#2A2442] bg-[#0D0B16]/85 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bookmark className="w-4 h-4 text-[#A855F7]" aria-hidden="true" />
            <h2
              id="highlight-picker-title"
              className="font-brand-gothic text-sm sm:text-base font-bold text-[#E2E8F0]"
            >
              {existingHighlight ? 'Yer İmini Düzenle' : 'Paragraf Yer İmi Ekle'}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Kapat"
            className="min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-4">
          <blockquote className="rounded-xl bg-[#09080E]/85 border border-[#2A2442] px-3.5 py-2.5 text-xs text-[#CBD5E1] leading-relaxed line-clamp-3 italic">
            “{paragraphText}”
          </blockquote>

          <div className="space-y-2">
            <div className="text-xs font-semibold text-[#94A3B8]">Renk Seçimi</div>
            <div className="grid grid-cols-4 gap-2">
              {HIGHLIGHT_COLORS.map((c) => {
                const active = selectedColor === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setSelectedColor(c.id)}
                    className={`min-h-[42px] px-2 py-1.5 rounded-xl border text-xs font-medium flex flex-col items-center justify-center gap-1 transition-all ${
                      active
                        ? `${c.activeRingClass} text-[#E2E8F0]`
                        : 'bg-[#0D0B16]/80 border-[#2A2442] text-[#94A3B8] hover:text-[#E2E8F0]'
                    }`}
                  >
                    <span className={`w-3.5 h-3.5 rounded-full ${c.dotClass}`} aria-hidden="true" />
                    <span>{c.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="highlight-note-input" className="text-xs font-semibold text-[#94A3B8]">
              Sahne Notu (İsteğe Bağlı)
            </label>
            <input
              id="highlight-note-input"
              type="text"
              maxLength={200}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Örn: Büyük düello başlangıcı..."
              className="w-full min-h-[42px] bg-[#0D0B16] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-2 text-xs sm:text-sm outline-none transition-colors"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {existingHighlight && (
              <button
                type="button"
                onClick={onRemove}
                aria-label="Yer imini kaldır"
                className="min-h-[42px] px-3 py-2 rounded-xl bg-red-500/12 hover:bg-red-500/20 border border-red-500/35 text-xs font-semibold text-red-300 inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Kaldır</span>
              </button>
            )}

            <button
              type="button"
              onClick={onPlayFromHere}
              className="min-h-[42px] px-3 py-2 rounded-xl bg-[#0D0B16] cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] hover:bg-[#1A172B] cream:hover:bg-[#E7DEC9] neon-green:hover:bg-[#13201A] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-xs font-medium text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] inline-flex items-center gap-1.5 transition-colors"
            >
              <Headphones className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" aria-hidden="true" />
              <span>Buradan Dinle</span>
            </button>

            {onCreateQuoteCard && (
              <button
                type="button"
                onClick={onCreateQuoteCard}
                className="min-h-[42px] px-3 py-2 rounded-xl bg-[#0D0B16] cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] hover:bg-[#1A172B] cream:hover:bg-[#E7DEC9] neon-green:hover:bg-[#13201A] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-xs font-medium text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] inline-flex items-center gap-1.5 transition-colors"
              >
                <Quote className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" aria-hidden="true" />
                <span>Alıntı Kartı Oluştur</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => onSave(selectedColor, note.trim())}
              className="min-h-[42px] flex-1 px-4 py-2 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white text-xs sm:text-sm font-semibold shadow-[0_0_16px_rgba(139,92,246,0.35)] transition-all"
            >
              {existingHighlight ? 'Güncelle' : 'Yer İmi Ekle'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
