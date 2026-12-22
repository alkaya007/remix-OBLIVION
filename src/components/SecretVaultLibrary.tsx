import { useMemo, useRef, useState } from 'react';
import { BookOpen, Globe, Info, Plus, Trash2, Upload } from 'lucide-react';
import type { BackgroundDownloadJob } from '../services/backgroundScraper';
import { generateAutoCoverDataUrl } from '../services/coverGenerator';
import type { TranslationJob } from '../services/translationEngine';
import type { Book, DownloadJobRecord } from '../types';
import {
  useBookCoverPalette,
  useDynamicAtmosphereEnabled
} from '../utils/bookPalette';
import { useAppTheme, type AppTheme } from '../utils/theme';
import { useBookCoverState } from '../utils/useBookCoverUrl';
import { BackgroundDownloadBanner } from './BackgroundDownloadBanner';
import { TranslationBanner } from './TranslationBanner';

interface SecretVaultLibraryProps {
  books: Book[];
  ttsMiniVisible?: boolean;
  backgroundJobs?: BackgroundDownloadJob[];
  interruptedJobs?: DownloadJobRecord[];
  translationJob?: TranslationJob | null;
  onOpenWebScraper: () => void;
  onBeginFilePicker: () => void;
  onImportFiles: (files: FileList | File[]) => void;
  onOpenBookInReader: (bookId: string) => void;
  onSelectBook: (bookId: string) => void;
  onDeleteBook: (book: Book) => void;
  onStopBackgroundDownload?: () => void;
  onDismissBackgroundJob?: () => void;
  onStopDownloadJob?: (jobId: string) => void;
  onDismissDownloadJob?: (jobId: string) => void;
  onResumeInterruptedJob?: (jobId: string) => void;
  onDismissInterruptedJob?: (jobId: string) => void;
  onPauseTranslation?: () => void;
  onResumeTranslation?: (bookId: string) => void;
  onDismissTranslation?: () => void;
  onShowToast?: (message: string, isError?: boolean) => void;
}

function getBookSortTimestamp(book: Book): number {
  return book.lastActivityAt || book.lastReadAt || book.lastReadTime || book.addedAt || 0;
}

function getBookProgressMetrics(book: Book) {
  const total = Math.max(1, book.totalChapters || 1);
  const current = Math.min(total, (book.currentChapterIndex || 0) + 1);
  const pct = Math.min(
    100,
    Math.max(
      0,
      Math.round((((book.currentChapterIndex || 0) + (book.scrollProgress || 0)) / total) * 100)
    )
  );
  return { current, total, pct };
}

function VaultSealEmblem({ className = 'w-5 h-5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 2.75 4.75 5.8v5.55c0 4.82 3.07 9.16 7.25 10.4 4.18-1.24 7.25-5.58 7.25-10.4V5.8L12 2.75Z" />
      <circle cx="12" cy="10.75" r="2.1" />
      <path d="M12 12.85v2.9" />
    </svg>
  );
}

function SecretBookCover({ book }: { book: Book }) {
  const { coverUrl, isLoading, handleImageError } = useBookCoverState(book);
  const fallbackCanvasCover = useMemo(() => {
    if (coverUrl || isLoading) return null;
    return generateAutoCoverDataUrl(book.title, book.author || 'Bilinmeyen Yazar');
  }, [book.author, book.title, coverUrl, isLoading]);

  const coverSrc = coverUrl || fallbackCanvasCover;

  if (coverSrc) {
    return (
      <img
        src={coverSrc}
        alt={book.title}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => {
          handleImageError();
        }}
        className="w-full h-full object-cover"
      />
    );
  }

  return (
    <div className="w-full h-full p-4 flex flex-col justify-between bg-gradient-to-br from-[#1C1630] via-[#12101E] to-[#07050E]">
      <div className="font-brand-gothic text-sm font-semibold leading-snug text-[#E2E8F0] line-clamp-4">
        {book.title}
      </div>
      <div className="text-xs text-[#94A3B8] truncate">
        {book.author || 'Bilinmeyen Yazar'}
      </div>
    </div>
  );
}

interface VaultThemeStyles {
  rootBg: string;
  rootText: string;
  headerBg: string;
  headerBorder: string;
  sealWrap: string;
  titleColor: string;
  mutedColor: string;
  accentText: string;
  primaryBtn: string;
  secondaryBtn: string;
  deleteBtn: string;
  cardBg: string;
  cardBorder: string;
  cardShadow: string;
  coverFrameBorder: string;
  progressTrack: string;
  progressFill: string;
  dividerBorder: string;
  emptyEmblemBox: string;
  dropOverlayBg: string;
  dropOverlayCard: string;
}

function getVaultThemeStyles(theme: AppTheme): VaultThemeStyles {
  switch (theme) {
    case 'oled':
      return {
        rootBg: 'bg-[#000000]',
        rootText: 'text-[#F8FAFC]',
        headerBg: 'bg-[#000000]/88',
        headerBorder: 'border-[#1E1A2D]',
        sealWrap: 'text-[#C4B5FD] bg-[#0B0A12] border-[#1E1A2D]',
        titleColor: 'text-[#F8FAFC]',
        mutedColor: 'text-[#94A3B8]',
        accentText: 'text-[#C4B5FD]',
        primaryBtn:
          'bg-[#8B5CF6] hover:bg-[#7C3AED] text-white shadow-[0_0_20px_rgba(139,92,246,0.32)]',
        secondaryBtn:
          'bg-[#0B0A12] hover:bg-[#141222] text-[#E2E8F0] border border-[#1E1A2D]',
        deleteBtn:
          'bg-[#0B0A12]/90 hover:bg-red-500/18 text-[#94A3B8] hover:text-red-300 border border-[#1E1A2D]',
        cardBg: 'bg-[#09080F]',
        cardBorder: 'border-[#1E1A2D]',
        cardShadow: 'shadow-[0_14px_34px_rgba(0,0,0,0.65)]',
        coverFrameBorder: 'border-[#1E1A2D]',
        progressTrack: 'bg-[#1A1728]',
        progressFill: 'bg-gradient-to-r from-[#8B5CF6] to-[#C4B5FD]',
        dividerBorder: 'border-[#1E1A2D]',
        emptyEmblemBox: 'bg-[#0B0A12] border-[#1E1A2D] text-[#C4B5FD]',
        dropOverlayBg: 'bg-[#000000]/88',
        dropOverlayCard: 'bg-[#0B0A12] border-[#8B5CF6]/55 text-[#F8FAFC]'
      };
    case 'cream':
      return {
        rootBg: 'bg-[#F6F0E4]',
        rootText: 'text-[#241E1A]',
        headerBg: 'bg-[#F6F0E4]/90',
        headerBorder: 'border-[#DDD2BF]',
        sealWrap: 'text-[#6D28D9] bg-[#EFE7D8] border-[#D8CCB8]',
        titleColor: 'text-[#241E1A]',
        mutedColor: 'text-[#6B6056]',
        accentText: 'text-[#6D28D9]',
        primaryBtn:
          'bg-[#6D28D9] hover:bg-[#5B21B6] text-white shadow-[0_8px_20px_rgba(109,40,217,0.22)]',
        secondaryBtn:
          'bg-[#FBF7F0] hover:bg-[#EFE7D8] text-[#241E1A] border border-[#D8CCB8]',
        deleteBtn:
          'bg-[#FBF7F0]/92 hover:bg-[#FEE2E2] text-[#6B6056] hover:text-[#991B1B] border border-[#D8CCB8]',
        cardBg: 'bg-[#EFE7D8]/90',
        cardBorder: 'border-[#D8CCB8]',
        cardShadow: 'shadow-[0_10px_28px_rgba(68,53,36,0.08)]',
        coverFrameBorder: 'border-[#D8CCB8]',
        progressTrack: 'bg-[#DDD2BF]',
        progressFill: 'bg-gradient-to-r from-[#6D28D9] to-[#8B5CF6]',
        dividerBorder: 'border-[#DDD2BF]',
        emptyEmblemBox: 'bg-[#EFE7D8] border-[#D8CCB8] text-[#6D28D9]',
        dropOverlayBg: 'bg-[#F6F0E4]/90',
        dropOverlayCard: 'bg-[#FBF7F0] border-[#6D28D9]/45 text-[#241E1A]'
      };
    case 'neon-green':
      return {
        rootBg: 'bg-[#050A08]',
        rootText: 'text-[#E8F3EC]',
        headerBg: 'bg-[#050A08]/88',
        headerBorder: 'border-[#00E676]/22',
        sealWrap: 'text-[#00E676] bg-[#0B1410] border-[#00E676]/30',
        titleColor: 'text-[#F4FBF6]',
        mutedColor: 'text-[#8AA696]',
        accentText: 'text-[#00E676]',
        primaryBtn:
          'bg-gradient-to-r from-[#00E676] to-[#2DD4BF] hover:from-[#2DD4BF] hover:to-[#00E676] text-[#04130B] shadow-[0_0_22px_rgba(0,230,118,0.28)]',
        secondaryBtn:
          'bg-[#0B1410] hover:bg-[#12201A] text-[#E8F3EC] border border-[#00E676]/24',
        deleteBtn:
          'bg-[#0B1410]/90 hover:bg-red-500/18 text-[#8AA696] hover:text-red-300 border border-[#00E676]/22',
        cardBg: 'bg-[#0B1410]/92',
        cardBorder: 'border-[#00E676]/26',
        cardShadow: 'shadow-[0_14px_34px_rgba(0,0,0,0.52)]',
        coverFrameBorder: 'border-[#00E676]/24',
        progressTrack: 'bg-[#13221B]',
        progressFill: 'bg-gradient-to-r from-[#00E676] to-[#2DD4BF]',
        dividerBorder: 'border-[#00E676]/18',
        emptyEmblemBox: 'bg-[#0B1410] border-[#00E676]/30 text-[#00E676]',
        dropOverlayBg: 'bg-[#050A08]/90',
        dropOverlayCard: 'bg-[#0B1410] border-[#00E676]/55 text-[#E8F3EC]'
      };
    case 'oblivion':
    default:
      return {
        rootBg: 'bg-[#07050E]',
        rootText: 'text-[#E2E8F0]',
        headerBg: 'bg-[#07050E]/86',
        headerBorder: 'border-[#8B5CF6]/25',
        sealWrap: 'text-[#C4B5FD] bg-[#120E20] border-[#8B5CF6]/32',
        titleColor: 'text-[#F3F0FF]',
        mutedColor: 'text-[#94A3B8]',
        accentText: 'text-[#C4B5FD]',
        primaryBtn:
          'bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white shadow-[0_0_22px_rgba(139,92,246,0.36)]',
        secondaryBtn:
          'bg-[#120E20] hover:bg-[#1B1530] text-[#E2E8F0] border border-[#8B5CF6]/28',
        deleteBtn:
          'bg-[#120E20]/88 hover:bg-red-500/18 text-[#94A3B8] hover:text-red-300 border border-[#8B5CF6]/26',
        cardBg: 'bg-[#110D1E]/85',
        cardBorder: 'border-[#8B5CF6]/30',
        cardShadow: 'shadow-[0_14px_36px_rgba(0,0,0,0.48)]',
        coverFrameBorder: 'border-[#8B5CF6]/28',
        progressTrack: 'bg-[#221B3A]',
        progressFill: 'bg-gradient-to-r from-[#8B5CF6] to-[#C084FC]',
        dividerBorder: 'border-[#8B5CF6]/20',
        emptyEmblemBox: 'bg-[#120E20] border-[#8B5CF6]/32 text-[#C4B5FD]',
        dropOverlayBg: 'bg-[#07050E]/90',
        dropOverlayCard: 'bg-[#120E20] border-[#8B5CF6]/55 text-[#F3F0FF]'
      };
  }
}

function getAmbientGlowStyle(theme: AppTheme): React.CSSProperties | undefined {
  if (theme === 'oblivion') {
    return {
      backgroundImage:
        'radial-gradient(ellipse 75% 42% at 50% -12%, rgba(139, 92, 246, 0.2), transparent 68%), radial-gradient(ellipse 45% 32% at 88% 12%, rgba(168, 85, 247, 0.1), transparent 62%)'
    };
  }
  if (theme === 'cream') {
    return {
      backgroundImage:
        'radial-gradient(ellipse 75% 42% at 50% -12%, rgba(109, 40, 217, 0.065), transparent 68%), radial-gradient(ellipse 55% 36% at 85% 10%, rgba(180, 145, 98, 0.14), transparent 62%)'
    };
  }
  if (theme === 'neon-green') {
    return {
      backgroundImage:
        'radial-gradient(ellipse 75% 42% at 50% -12%, rgba(0, 230, 118, 0.12), transparent 68%), radial-gradient(ellipse 45% 32% at 85% 12%, rgba(45, 212, 191, 0.07), transparent 62%)'
    };
  }
  return undefined;
}

interface SecretSpotlightCardProps {
  book: Book;
  appTheme: AppTheme;
  styles: VaultThemeStyles;
  dynamicAtmosphereEnabled: boolean;
  onOpenBookInReader: (bookId: string) => void;
  onSelectBook: (bookId: string) => void;
  onDeleteBook: (book: Book) => void;
}

function SecretSpotlightCard({
  book,
  appTheme,
  styles,
  dynamicAtmosphereEnabled,
  onOpenBookInReader,
  onSelectBook,
  onDeleteBook
}: SecretSpotlightCardProps) {
  const { current, total, pct } = getBookProgressMetrics(book);
  const { coverUrl, isLoading, handleImageError } = useBookCoverState(book);
  const fallbackCanvasCover = useMemo(() => {
    if (coverUrl || isLoading) return null;
    return generateAutoCoverDataUrl(book.title, book.author || 'Bilinmeyen Yazar');
  }, [book.author, book.title, coverUrl, isLoading]);

  const coverSrc = coverUrl || fallbackCanvasCover;
  const coverPalette = useBookCoverPalette(coverSrc, appTheme, {
    enabled: dynamicAtmosphereEnabled,
    seedTitle: book.title
  });

  const spotlightHaloOpacities = useMemo(() => {
    switch (appTheme) {
      case 'oled':
        return { primary: 0.16, secondary: 0.09 };
      case 'cream':
        return { primary: 0.12, secondary: 0.08 };
      case 'neon-green':
        return { primary: 0.17, secondary: 0.10 };
      case 'oblivion':
      default:
        return { primary: 0.22, secondary: 0.14 };
    }
  }, [appTheme]);

  return (
    <section
      aria-label="Son Okunan Eser"
      className={`secret-vault-rise relative overflow-hidden rounded-2xl border p-4 sm:p-6 ${styles.cardBg} ${styles.cardBorder} ${styles.cardShadow}`}
      style={
        coverPalette
          ? {
              borderColor: `rgba(${coverPalette.primaryRgb}, ${
                appTheme === 'cream' ? 0.30 : 0.36
              })`
            }
          : undefined
      }
    >
      {/* Contained Dynamic Cover Aura (privacy-safe in-memory palette) */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 z-0 overflow-hidden transition-opacity duration-500 ease-out motion-reduce:transition-none ${
          coverPalette ? 'opacity-100' : 'opacity-0'
        }`}
        style={
          coverPalette
            ? {
                backgroundImage: `radial-gradient(ellipse 68% 78% at 14% 24%, rgba(${coverPalette.primaryRgb}, ${spotlightHaloOpacities.primary}), transparent 70%), radial-gradient(ellipse 56% 64% at 88% 82%, rgba(${coverPalette.secondaryRgb}, ${spotlightHaloOpacities.secondary}), transparent 72%)`
              }
            : undefined
        }
      />

      <div className="relative z-10 flex flex-col sm:flex-row items-start sm:items-stretch gap-5 sm:gap-7">
        {/* Sharp 2:3 Cover */}
        <button
          type="button"
          onClick={() => onOpenBookInReader(book.id)}
          aria-label={`${book.title} okumaya devam et`}
          className={`group relative w-[128px] sm:w-[152px] md:w-[168px] aspect-[2/3] rounded-xl overflow-hidden border shrink-0 self-center sm:self-start shadow-[0_14px_30px_rgba(0,0,0,0.42)] transition-transform duration-200 hover:scale-[1.015] active:scale-[0.99] ${styles.coverFrameBorder}`}
          style={
            coverPalette
              ? {
                  borderColor: `rgba(${coverPalette.primaryRgb}, ${
                    appTheme === 'cream' ? 0.34 : 0.44
                  })`,
                  boxShadow:
                    appTheme === 'cream'
                      ? `0 14px 28px -6px rgba(${coverPalette.primaryRgb}, 0.34), 0 4px 10px rgba(36, 30, 26, 0.14)`
                      : `0 16px 34px -6px rgba(${coverPalette.primaryRgb}, 0.46), 0 6px 16px rgba(0, 0, 0, 0.48)`
                }
              : undefined
          }
        >
          {coverSrc ? (
            <img
              src={coverSrc}
              alt={book.title}
              referrerPolicy="no-referrer"
              loading="lazy"
              onError={() => {
                handleImageError();
              }}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full p-4 flex flex-col justify-between bg-gradient-to-br from-[#1C1630] via-[#12101E] to-[#07050E]">
              <div className="font-brand-gothic text-sm font-semibold leading-snug text-[#E2E8F0] line-clamp-4">
                {book.title}
              </div>
              <div className="text-xs text-[#94A3B8] truncate">
                {book.author || 'Bilinmeyen Yazar'}
              </div>
            </div>
          )}
        </button>

        {/* Spotlight Metadata & Actions */}
        <div className="flex-1 min-w-0 w-full flex flex-col justify-between gap-4">
          <div className="space-y-2 min-w-0">
            <div
              className={`text-[11px] font-semibold uppercase tracking-[0.14em] ${styles.accentText}`}
              style={coverPalette ? { color: coverPalette.softTextHex } : undefined}
            >
              SON OKUNAN
            </div>

            <h2
              className={`font-brand-gothic text-lg sm:text-2xl font-bold leading-snug line-clamp-2 [text-wrap:balance] ${styles.titleColor}`}
            >
              {book.title}
            </h2>

            {book.author && (
              <p className={`text-xs sm:text-sm truncate ${styles.mutedColor}`}>
                {book.author}
              </p>
            )}
          </div>

          <div className="space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3 text-xs font-medium tabular-nums">
                <span className={styles.mutedColor}>
                  Bölüm {current} / {total}
                </span>
                <span
                  className={styles.accentText}
                  style={coverPalette ? { color: coverPalette.softTextHex } : undefined}
                >
                  %{pct}
                </span>
              </div>
              <div
                className={`w-full h-1.5 rounded-full overflow-hidden ${styles.progressTrack}`}
              >
                <div
                  className={`h-full rounded-full transition-all duration-300 ${styles.progressFill}`}
                  style={{
                    width: `${Math.max(pct, pct > 0 ? 3 : 0)}%`,
                    ...(coverPalette
                      ? {
                          backgroundImage: `linear-gradient(90deg, ${coverPalette.accentHex}, ${coverPalette.secondaryHex})`
                        }
                      : {})
                  }}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
              <button
                type="button"
                onClick={() => onOpenBookInReader(book.id)}
                style={
                  coverPalette
                    ? {
                        boxShadow: `0 8px 22px -4px rgba(${coverPalette.primaryRgb}, ${
                          appTheme === 'cream' ? 0.30 : 0.42
                        })`
                      }
                    : undefined
                }
                className={`flex-1 sm:flex-none min-h-[44px] px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all active:scale-[0.98] whitespace-nowrap ${styles.primaryBtn}`}
              >
                <BookOpen className="w-4 h-4" aria-hidden="true" />
                <span>Okumaya Devam Et</span>
              </button>

              <button
                type="button"
                onClick={() => onSelectBook(book.id)}
                className={`min-h-[44px] px-4 py-2.5 rounded-xl text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${styles.secondaryBtn}`}
              >
                <Info className="w-4 h-4" aria-hidden="true" />
                <span>Detaylar</span>
              </button>

              <button
                type="button"
                onClick={() => onDeleteBook(book)}
                aria-label={`${book.title} kitabını sil`}
                title="Kitabı sil"
                className={`min-h-[44px] min-w-[44px] rounded-xl inline-flex items-center justify-center transition-colors shrink-0 ${styles.deleteBtn}`}
              >
                <Trash2 className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function SecretVaultLibrary({
  books,
  ttsMiniVisible = false,
  backgroundJobs = [],
  interruptedJobs = [],
  translationJob = null,
  onOpenWebScraper,
  onBeginFilePicker,
  onImportFiles,
  onOpenBookInReader,
  onSelectBook,
  onDeleteBook,
  onStopBackgroundDownload,
  onDismissBackgroundJob,
  onStopDownloadJob,
  onDismissDownloadJob,
  onResumeInterruptedJob,
  onDismissInterruptedJob,
  onPauseTranslation,
  onResumeTranslation,
  onDismissTranslation,
  onShowToast
}: SecretVaultLibraryProps) {
  const [appTheme] = useAppTheme();
  const dynamicAtmosphereEnabled = useDynamicAtmosphereEnabled();
  const styles = getVaultThemeStyles(appTheme);
  const ambientGlow = getAmbientGlowStyle(appTheme);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);

  // Defense-in-depth: strictly display only hidden-shelf jobs
  const secretJobs = useMemo(
    () => backgroundJobs.filter((j) => Boolean(j.isHidden)),
    [backgroundJobs]
  );
  const secretInterruptedJobs = useMemo(
    () => interruptedJobs.filter((j) => Boolean(j.isHidden)),
    [interruptedJobs]
  );
  const secretTranslationJob =
    translationJob && translationJob.isHidden ? translationJob : null;

  const activeSecretJobs = useMemo(
    () => secretJobs.filter((j) => j.status === 'running' || j.status === 'queued'),
    [secretJobs]
  );
  const runningSecretJobs = useMemo(
    () => activeSecretJobs.filter((j) => j.status === 'running'),
    [activeSecretJobs]
  );
  const webDownloadBadgeLabel = useMemo(() => {
    if (runningSecretJobs.length > 1) return `${runningSecretJobs.length} kitap`;
    if (runningSecretJobs[0]) {
      return `${runningSecretJobs[0].done}/${runningSecretJobs[0].total}`;
    }
    if (activeSecretJobs.length > 0) return 'Sırada';
    return null;
  }, [activeSecretJobs.length, runningSecretJobs]);

  const hasLiveSecretBanners =
    secretJobs.length > 0 ||
    secretInterruptedJobs.length > 0 ||
    Boolean(secretTranslationJob);

  const sortedBooks = useMemo(() => {
    return [...books].sort((a, b) => getBookSortTimestamp(b) - getBookSortTimestamp(a));
  }, [books]);

  const spotlightBook = sortedBooks.length > 0 ? sortedBooks[0] : null;
  const galleryBooks = sortedBooks.length > 1 ? sortedBooks.slice(1) : [];

  const handleOpenFilePicker = () => {
    onBeginFilePicker();
    fileInputRef.current?.click();
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    const droppedFiles = e.dataTransfer?.files;
    if (droppedFiles && droppedFiles.length > 0) {
      onImportFiles(droppedFiles);
    }
  };

  return (
    <div
      className={`min-h-dvh w-full ${styles.rootBg} ${styles.rootText} transition-colors duration-200 relative`}
      style={ambientGlow}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Hidden File Input for Secret Vault Books */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".epub,.txt,.json,.zip"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onImportFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />

      {/* Minimalist Boutique Header */}
      <header
        className={`sticky top-0 z-20 h-[calc(58px+var(--safe-top))] pt-[var(--safe-top)] ${styles.headerBg} backdrop-blur-xl border-b ${styles.headerBorder}`}
      >
        <div className="h-full w-full max-w-5xl mx-auto px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 ${styles.sealWrap}`}
            >
              <VaultSealEmblem className="w-4 h-4" />
            </div>
            <div className="flex items-baseline gap-2 min-w-0">
              <h1
                className={`font-brand-gothic text-base sm:text-lg font-bold tracking-wide truncate ${styles.titleColor}`}
              >
                Özel Raf
              </h1>
              <span className={`text-xs font-medium tabular-nums whitespace-nowrap shrink-0 ${styles.mutedColor}`}>
                {sortedBooks.length} eser
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenWebScraper}
              className={`min-h-[40px] px-3 sm:px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-all active:scale-[0.98] whitespace-nowrap shrink-0 ${styles.secondaryBtn}`}
            >
              <Globe className={`w-4 h-4 shrink-0 ${styles.accentText}`} aria-hidden="true" />
              <span className="hidden sm:inline">Web&apos;den Ekle</span>
              <span className="sm:hidden">Web</span>
              {webDownloadBadgeLabel && (
                <span
                  className={`ml-0.5 inline-flex items-center gap-1 text-[11px] font-bold tabular-nums ${styles.accentText}`}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-current animate-pulse shrink-0"
                    aria-hidden="true"
                  />
                  <span>{webDownloadBadgeLabel}</span>
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={handleOpenFilePicker}
              className={`min-h-[40px] px-3.5 sm:px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-all active:scale-[0.98] whitespace-nowrap shrink-0 ${styles.primaryBtn}`}
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Kitap Ekle</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Boutique Gallery Content */}
      <main
        className={`w-full max-w-5xl mx-auto px-4 sm:px-6 pt-6 sm:pt-8 ${
          ttsMiniVisible
            ? 'pb-[calc(184px+var(--safe-bottom))]'
            : 'pb-[calc(116px+var(--safe-bottom))]'
        }`}
      >
        {/* Live Secret Downloads & Translation Progress Banners */}
        {hasLiveSecretBanners && (
          <div className="space-y-3 mb-6">
            <BackgroundDownloadBanner
              job={secretJobs[0] ?? null}
              jobs={secretJobs}
              interruptedJobs={secretInterruptedJobs}
              onOpenBook={onOpenBookInReader}
              onOpenScraper={onOpenWebScraper}
              onStop={onStopBackgroundDownload || (() => {})}
              onDismiss={onDismissBackgroundJob || (() => {})}
              onStopJob={onStopDownloadJob}
              onDismissJob={onDismissDownloadJob}
              onResumeInterrupted={onResumeInterruptedJob}
              onDismissInterrupted={onDismissInterruptedJob}
              onShowToast={onShowToast}
            />
            {secretTranslationJob && (
              <TranslationBanner
                job={secretTranslationJob}
                onOpenBook={onOpenBookInReader}
                onPause={onPauseTranslation || (() => {})}
                onResume={onResumeTranslation || (() => {})}
                onDismiss={onDismissTranslation || (() => {})}
              />
            )}
          </div>
        )}

        {!spotlightBook ? (
          /* Refined Empty State */
          <section
            aria-label="Özel Raf Boş"
            className="secret-vault-rise min-h-[62dvh] flex flex-col items-center justify-center text-center px-4"
          >
            <div
              className={`w-20 h-20 rounded-3xl border backdrop-blur-xl flex items-center justify-center mb-6 ${styles.emptyEmblemBox} ${styles.cardShadow}`}
            >
              <VaultSealEmblem className="w-9 h-9" />
            </div>
            <h2
              className={`font-brand-gothic text-xl sm:text-2xl font-bold tracking-wide mb-3 [text-wrap:balance] ${styles.titleColor}`}
            >
              Özel Rafınız Boş
            </h2>
            <p className={`text-sm leading-relaxed max-w-md mb-7 ${styles.mutedColor}`}>
              Buraya eklediğiniz kitaplar yalnızca bu alanda görünür, istatistiklere işlenmez ve
              yedeklerde sessizce saklanır.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={handleOpenFilePicker}
                className={`min-h-[46px] px-6 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-2 transition-all active:scale-[0.98] whitespace-nowrap ${styles.primaryBtn}`}
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>İlk Kitabı Ekle</span>
              </button>
              <button
                type="button"
                onClick={onOpenWebScraper}
                className={`min-h-[46px] px-5 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center gap-2 transition-all active:scale-[0.98] whitespace-nowrap ${styles.secondaryBtn}`}
              >
                <Globe className={`w-4 h-4 ${styles.accentText}`} aria-hidden="true" />
                <span>Web&apos;den Ekle</span>
              </button>
            </div>
          </section>
        ) : (
          <div className="space-y-8 sm:space-y-10">
            {/* 1. Featured "Son Okunan" Spotlight Showcase */}
            <SecretSpotlightCard
              book={spotlightBook}
              appTheme={appTheme}
              styles={styles}
              dynamicAtmosphereEnabled={dynamicAtmosphereEnabled}
              onOpenBookInReader={onOpenBookInReader}
              onSelectBook={onSelectBook}
              onDeleteBook={onDeleteBook}
            />

            {/* 2. Remaining Hidden Books Boutique Gallery */}
            {galleryBooks.length > 0 && (
              <section aria-label="Özel Koleksiyon" className="space-y-4">
                <div
                  className={`flex items-baseline justify-between gap-4 pb-2.5 border-b ${styles.dividerBorder}`}
                >
                  <h3
                    className={`font-brand-gothic text-sm sm:text-base font-bold tracking-wide ${styles.titleColor}`}
                  >
                    Koleksiyon
                  </h3>
                  <span className={`text-xs tabular-nums ${styles.mutedColor}`}>
                    {galleryBooks.length} eser
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 sm:gap-5">
                  {galleryBooks.map((book, idx) => {
                    const { current, total, pct } = getBookProgressMetrics(book);
                    const staggerMs = Math.min(320, 65 + idx * 45);
                    return (
                      <article
                        key={book.id}
                        className="secret-vault-rise group flex flex-col gap-2.5 min-w-0"
                        style={{ animationDelay: `${staggerMs}ms` }}
                      >
                        <div className="relative aspect-[2/3] w-full">
                          <button
                            type="button"
                            onClick={() => onSelectBook(book.id)}
                            aria-label={`${book.title} detaylarını aç`}
                            className={`relative w-full h-full rounded-xl overflow-hidden border block text-left transition-transform duration-200 group-hover:-translate-y-0.5 active:scale-[0.985] ${styles.coverFrameBorder} ${styles.cardShadow}`}
                          >
                            <SecretBookCover book={book} />

                            {/* Subtle bottom contrast veil for the 3px progress rail */}
                            <div
                              className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-black/55 to-transparent pointer-events-none"
                              aria-hidden="true"
                            />

                            {/* 3px thin progress bar along bottom edge of cover */}
                            <div
                              className="absolute inset-x-0 bottom-0 h-[3px] bg-black/45 pointer-events-none"
                              aria-hidden="true"
                            >
                              <div
                                className={`h-full ${styles.progressFill}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </button>

                          {/* Subtle Corner Delete Button */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteBook(book);
                            }}
                            aria-label={`${book.title} kitabını sil`}
                            title="Kitabı sil"
                            className="absolute top-2 right-2 w-8 h-8 rounded-lg bg-black/58 hover:bg-red-600/90 text-white/85 hover:text-white backdrop-blur-md flex items-center justify-center transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => onSelectBook(book.id)}
                          className="text-left min-w-0 space-y-0.5 px-0.5"
                        >
                          <h4
                            className={`font-brand-gothic text-sm font-semibold leading-snug line-clamp-2 ${styles.titleColor}`}
                          >
                            {book.title}
                          </h4>
                          <div className={`text-xs tabular-nums truncate ${styles.mutedColor}`}>
                            Bölüm {current}/{total} · %{pct}
                          </div>
                        </button>
                      </article>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        )}
      </main>

      {/* Full-Screen Drag & Drop Overlay */}
      {isDragging && (
        <div
          className={`fixed inset-0 z-50 ${styles.dropOverlayBg} backdrop-blur-md flex items-center justify-center p-6 pointer-events-none`}
        >
          <div
            className={`max-w-sm w-full rounded-2xl border-2 border-dashed p-8 text-center space-y-3 ${styles.dropOverlayCard}`}
          >
            <div className="mx-auto w-12 h-12 rounded-2xl flex items-center justify-center bg-current/10">
              <Upload className={`w-6 h-6 ${styles.accentText}`} aria-hidden="true" />
            </div>
            <div className="font-brand-gothic text-base font-bold">
              Özel Rafa Bırakın
            </div>
            <p className={`text-xs ${styles.mutedColor}`}>
              EPUB, TXT, JSON veya yedek dosyası doğrudan Özel Rafa eklenecek.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
