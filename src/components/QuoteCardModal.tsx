import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Loader2, Quote, Share2, X } from 'lucide-react';
import {
  buildQuoteCardFilename,
  drawQuoteCardOnCanvas,
  loadCoverImageSafely,
  QUOTE_CARD_DIMENSIONS,
  renderQuoteCardToBlob,
  type QuoteCardAspect,
  type QuoteCardTheme
} from '../utils/quoteCardCanvas';
import { useAppTheme } from '../utils/theme';

interface QuoteCardModalProps {
  open: boolean;
  initialQuote: string;
  bookTitle: string;
  bookAuthor?: string;
  chapterTitle?: string;
  coverUrl?: string | null;
  onClose: () => void;
  onShowToast: (message: string, isError?: boolean) => void;
}

const THEME_CHOICES: Array<{
  id: QuoteCardTheme;
  label: string;
  dotColor: string;
}> = [
  { id: 'oblivion', label: 'Mor', dotColor: '#8B5CF6' },
  { id: 'oled', label: 'OLED', dotColor: '#000000' },
  { id: 'cream', label: 'Krem', dotColor: '#F3EDE2' },
  { id: 'neon-green', label: 'Neon Yeşil', dotColor: '#00E676' }
];

const ASPECT_CHOICES: QuoteCardAspect[] = ['4:5', '1:1', '9:16'];

function checkNativeFileShareSupport(): boolean {
  try {
    if (typeof navigator === 'undefined') return false;
    if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
      return false;
    }
    const probeFile = new File([''], 'probe.png', { type: 'image/png' });
    return navigator.canShare({ files: [probeFile] });
  } catch {
    return false;
  }
}

export function QuoteCardModal({
  open,
  initialQuote,
  bookTitle,
  bookAuthor,
  chapterTitle,
  coverUrl,
  onClose,
  onShowToast
}: QuoteCardModalProps) {
  const [activeAppTheme] = useAppTheme();
  const [quoteText, setQuoteText] = useState(initialQuote);
  const [debouncedQuote, setDebouncedQuote] = useState(initialQuote);
  const [selectedTheme, setSelectedTheme] = useState<QuoteCardTheme>(activeAppTheme);
  const [selectedAspect, setSelectedAspect] = useState<QuoteCardAspect>('4:5');
  const [exporting, setExporting] = useState(false);
  const [sharing, setSharing] = useState(false);

  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const loadedCoverRef = useRef<{ url: string | null; img: HTMLImageElement | null }>({
    url: null,
    img: null
  });
  const [coverTick, setCoverTick] = useState(0);

  const canShareFiles = useMemo(() => checkNativeFileShareSupport(), []);

  // Initialize fresh state whenever modal opens
  useEffect(() => {
    if (!open) return;
    const cleaned = (initialQuote || '').trim();
    setQuoteText(cleaned);
    setDebouncedQuote(cleaned);
    setSelectedTheme(activeAppTheme);
    setSelectedAspect('4:5');
  }, [activeAppTheme, initialQuote, open]);

  // Light debounce for live quote editing so typing stays silky-smooth
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      setDebouncedQuote(quoteText);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [open, quoteText]);

  // Preload cover image safely once per coverUrl
  useEffect(() => {
    if (!open) return;
    const targetUrl = coverUrl || null;
    if (loadedCoverRef.current.url === targetUrl && loadedCoverRef.current.img) {
      return;
    }
    let cancelled = false;
    void loadCoverImageSafely(targetUrl, 2500).then((img) => {
      if (cancelled) return;
      loadedCoverRef.current = { url: targetUrl, img };
      setCoverTick((t) => t + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [coverUrl, open]);

  // Render live Canvas preview
  useEffect(() => {
    if (!open) return;
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const coverImg =
      loadedCoverRef.current.url === (coverUrl || null) ? loadedCoverRef.current.img : null;

    drawQuoteCardOnCanvas(
      canvas,
      {
        quote: debouncedQuote,
        bookTitle,
        bookAuthor,
        chapterTitle,
        coverUrl,
        theme: selectedTheme,
        aspect: selectedAspect
      },
      coverImg
    );
  }, [
    bookAuthor,
    bookTitle,
    chapterTitle,
    coverTick,
    coverUrl,
    debouncedQuote,
    open,
    selectedAspect,
    selectedTheme
  ]);

  // Escape key closes modal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  const currentOptions = {
    quote: quoteText.trim() || initialQuote,
    bookTitle,
    bookAuthor,
    chapterTitle,
    coverUrl,
    theme: selectedTheme,
    aspect: selectedAspect
  };

  const handleDownloadPng = async () => {
    if (exporting || sharing) return;
    setExporting(true);
    try {
      const blob = await renderQuoteCardToBlob(currentOptions);
      const filename = buildQuoteCardFilename(bookTitle);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      onShowToast('Alıntı kartı PNG olarak indirildi.');
    } catch {
      onShowToast('Alıntı kartı oluşturulamadı.', true);
    } finally {
      setExporting(false);
    }
  };

  const handleSharePng = async () => {
    if (exporting || sharing) return;
    setSharing(true);
    try {
      const blob = await renderQuoteCardToBlob(currentOptions);
      const filename = buildQuoteCardFilename(bookTitle);
      const file = new File([blob], filename, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: bookTitle || 'OBLIVION Alıntı'
        });
      } else {
        // Fallback to download if runtime rejects file sharing
        await handleDownloadPng();
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      onShowToast('Paylaşım başlatılamadı; PNG olarak indirebilirsiniz.', true);
    } finally {
      setSharing(false);
    }
  };

  const dims = QUOTE_CARD_DIMENSIONS[selectedAspect];

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="quote-card-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-lg max-h-[92dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-[#12101E] cream:bg-[#FBF7F0] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 shadow-[0_20px_60px_rgba(0,0,0,0.75)] overflow-hidden pb-[var(--safe-bottom)]">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3 border-b border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 bg-[#0D0B16]/90 cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Quote
              className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
              aria-hidden="true"
            />
            <h2
              id="quote-card-modal-title"
              className="font-brand-gothic text-sm sm:text-base font-bold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate"
            >
              Alıntı Kartı Oluştur
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Kapat"
            className="min-h-[38px] min-w-[38px] rounded-full flex items-center justify-center text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696] hover:text-[#E2E8F0] cream:hover:text-[#241E1A] neon-green:hover:text-[#E8F3EC] hover:bg-[#1A172B] cream:hover:bg-[#E7DEC9] neon-green:hover:bg-[#13201A] transition-colors shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3.5">
          {/* Live Canvas Preview */}
          <div className="rounded-2xl bg-[#09080E]/85 cream:bg-[#EFE7D9] neon-green:bg-[#070C0A] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 p-3 flex items-center justify-center">
            <canvas
              ref={previewCanvasRef}
              width={dims.width}
              height={dims.height}
              aria-label="Alıntı kartı canlı önizlemesi"
              className="max-h-[38vh] sm:max-h-[42vh] max-w-full w-auto h-auto rounded-xl shadow-[0_10px_30px_rgba(0,0,0,0.45)]"
            />
          </div>

          {/* Editable Quote Text */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label
                htmlFor="quote-card-textarea"
                className="font-semibold text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696]"
              >
                Alıntı Metni
              </label>
              <span className="text-[11px] text-[#64748B] cream:text-[#8C7F73] neon-green:text-[#6B8878] tabular-nums">
                {quoteText.trim().length} karakter
              </span>
            </div>
            <textarea
              id="quote-card-textarea"
              rows={3}
              value={quoteText}
              onChange={(e) => setQuoteText(e.target.value)}
              placeholder="Alıntıyı kısaltabilir veya düzenleyebilirsiniz..."
              className="w-full rounded-xl bg-[#0D0B16] cream:bg-[#FFFFFF] neon-green:bg-[#0A110E] text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] placeholder:text-[#64748B] cream:placeholder:text-[#8C7F73] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] px-3 py-2 text-xs sm:text-sm leading-relaxed outline-none resize-none transition-colors"
            />
          </div>

          {/* Theme & Aspect Ratio Selectors */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* 4 Theme Pills */}
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696]">
                Kart Teması
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {THEME_CHOICES.map((t) => {
                  const active = selectedTheme === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSelectedTheme(t.id)}
                      className={`min-h-[36px] px-2.5 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-all ${
                        active
                          ? 'bg-[#8B5CF6]/20 cream:bg-[#7C3AED]/15 neon-green:bg-[#00E676]/18 border-[#8B5CF6] cream:border-[#7C3AED] neon-green:border-[#00E676] text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]'
                          : 'bg-[#0D0B16] cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696] hover:text-[#E2E8F0] cream:hover:text-[#241E1A]'
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full border border-white/25 shrink-0"
                        style={{ backgroundColor: t.dotColor }}
                        aria-hidden="true"
                      />
                      <span className="truncate">{t.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3 Aspect Ratio Buttons */}
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696]">
                Boyut
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {ASPECT_CHOICES.map((ratio) => {
                  const active = selectedAspect === ratio;
                  const meta = QUOTE_CARD_DIMENSIONS[ratio];
                  return (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => setSelectedAspect(ratio)}
                      className={`min-h-[36px] px-2 py-1.5 rounded-xl border text-xs font-semibold inline-flex flex-col items-center justify-center transition-all ${
                        active
                          ? 'bg-[#8B5CF6]/20 cream:bg-[#7C3AED]/15 neon-green:bg-[#00E676]/18 border-[#8B5CF6] cream:border-[#7C3AED] neon-green:border-[#00E676] text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]'
                          : 'bg-[#0D0B16] cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696] hover:text-[#E2E8F0] cream:hover:text-[#241E1A]'
                      }`}
                    >
                      <span>{meta.shortLabel}</span>
                    </button>
                  );
                })}
              </div>
              <div className="text-[10px] text-[#64748B] cream:text-[#8C7F73] neon-green:text-[#6B8878] text-right tabular-nums">
                {dims.width} × {dims.height} px · PNG
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center gap-2 pt-1">
            {canShareFiles && (
              <button
                type="button"
                disabled={exporting || sharing}
                onClick={() => void handleSharePng()}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0D0B16] cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] hover:bg-[#1A172B] cream:hover:bg-[#E7DEC9] neon-green:hover:bg-[#13201A] disabled:opacity-60 border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/30 text-xs sm:text-sm font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] inline-flex items-center justify-center gap-2 transition-colors"
              >
                {sharing ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Share2
                    className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]"
                    aria-hidden="true"
                  />
                )}
                <span>Paylaş</span>
              </button>
            )}

            <button
              type="button"
              disabled={exporting || sharing}
              onClick={() => void handleDownloadPng()}
              className="min-h-[44px] flex-1 px-4 py-2 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] disabled:opacity-60 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[0_0_18px_rgba(139,92,246,0.35)] transition-all"
            >
              {exporting ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="w-4 h-4" aria-hidden="true" />
              )}
              <span>PNG İndir</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
