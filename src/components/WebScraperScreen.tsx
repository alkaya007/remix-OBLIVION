import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  Code2,
  Copy,
  Download,
  FileCode2,
  FolderUp,
  Globe,
  Link2,
  ListOrdered,
  Loader2,
  Play,
  Search,
  SlidersHorizontal,
  Terminal,
  X
} from 'lucide-react';
import {
  buildAndDownloadBookEpub,
  getInspectorDraft,
  getSecretInspectorDraft,
  startBackgroundNovelDownload,
  updateInspectorDraft,
  updateSecretInspectorDraft,
  type BackgroundDownloadJob
} from '../services/backgroundScraper';
import type { TranslationJob } from '../services/translationEngine';
import { extractSingleChapterFromHtml } from '../services/bookmarkletGenerator';
import { buildBookmarkletMiniLoader } from '../utils/bookmarkletLoader';
import {
  buildStagedImportFromExtractedChapter,
  importBookOrPackageFile,
  parseFileToStagedImport,
  type ImportedPackageResult,
  type StagedImportPackage
} from '../services/packageImporter';
import {
  fetchRawHtmlSource,
  InspectApiError,
  inspectNovelHtml,
  inspectNovelUrl,
  type DiscoveredLink,
  type InspectResult
} from '../services/webScraper';
import {
  getTranslationStyleProfile,
  TRANSLATION_STYLE_PROFILES
} from '../services/translationStyles';
import type { DownloadJobRecord, TranslationStyleId } from '../types';
import { useBackHistory } from '../utils/backHistory';
import { BackgroundDownloadBanner } from './BackgroundDownloadBanner';
import { DesktopTopTabs, type MainTab } from './MainTabBar';
import { TranslationBanner } from './TranslationBanner';

interface WebScraperScreenProps {
  activeTab: MainTab;
  onChangeTab: (tab: MainTab) => void;
  backgroundJob: BackgroundDownloadJob | null;
  backgroundJobs?: BackgroundDownloadJob[];
  interruptedJobs?: DownloadJobRecord[];
  translationJob: TranslationJob | null;
  onStopBackgroundDownload: () => void;
  onDismissBackgroundJob: () => void;
  onStopDownloadJob?: (jobId: string) => void;
  onDismissDownloadJob?: (jobId: string) => void;
  onResumeInterruptedJob?: (jobId: string) => void;
  onDismissInterruptedJob?: (jobId: string) => void;
  onStartBookTranslation: (
    bookId: string,
    translationStyle?: TranslationStyleId,
    options?: { autoDownloadTranslatedEpub?: boolean }
  ) => void;
  onPauseTranslation: () => void;
  onResumeTranslation: (bookId: string) => void;
  onDismissTranslation: () => void;
  onOpenBookInLibrary: (bookId: string) => void;
  onOpenBookEditor: (bookId: string) => void;
  onLibraryRefresh: () => void;
  onShowToast: (message: string, isError?: boolean) => void;
  onStageImportPackage?: (
    staged: StagedImportPackage,
    options?: {
      autoTranslate?: boolean;
      translationStyle?: TranslationStyleId;
      autoDownloadTranslatedEpub?: boolean;
      isHidden?: boolean;
      onCommitted?: (result: ImportedPackageResult) => void;
    }
  ) => void;
  sharedTarget?: { url: string; nonce: number } | null;
  isSecretMode?: boolean;
  onBeforeFilePicker?: () => void;
}

export function WebScraperScreen({
  activeTab,
  onChangeTab,
  backgroundJob,
  backgroundJobs,
  interruptedJobs = [],
  translationJob,
  onStopBackgroundDownload,
  onDismissBackgroundJob,
  onStopDownloadJob,
  onDismissDownloadJob,
  onResumeInterruptedJob,
  onDismissInterruptedJob,
  onStartBookTranslation,
  onPauseTranslation,
  onResumeTranslation,
  onDismissTranslation,
  onOpenBookInLibrary,
  onOpenBookEditor,
  onLibraryRefresh,
  onShowToast,
  onStageImportPackage,
  sharedTarget,
  isSecretMode = false,
  onBeforeFilePicker
}: WebScraperScreenProps) {
  const initialDraft = useMemo(
    () => (isSecretMode ? getSecretInspectorDraft() : getInspectorDraft()),
    [isSecretMode]
  );

  const [inputMode, setInputMode] = useState<'url' | 'pattern' | 'html'>(initialDraft.inputMode);
  const [urlInput, setUrlInput] = useState(initialDraft.urlInput);
  const [patternSuffix, setPatternSuffix] = useState(initialDraft.patternSuffix || 'bolum-{n}');
  const [patternStart, setPatternStart] = useState(initialDraft.patternStart || '1');
  const [patternEnd, setPatternEnd] = useState(initialDraft.patternEnd || '100');
  const [patternBookTitle, setPatternBookTitle] = useState(initialDraft.patternBookTitle || '');
  const [htmlInput, setHtmlInput] = useState(initialDraft.htmlInput);
  const [fetchingRawHtml, setFetchingRawHtml] = useState(false);
  const [htmlFetchBlockedWarning, setHtmlFetchBlockedWarning] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [blockedPromptError, setBlockedPromptError] = useState<string | null>(null);
  const [inspectResult, setInspectResult] = useState<InspectResult | null>(
    initialDraft.inspectResult
  );

  const [bookTitle, setBookTitle] = useState(initialDraft.bookTitle);
  const [bookAuthor, setBookAuthor] = useState(initialDraft.bookAuthor);
  const [linksList, setLinksList] = useState<DiscoveredLink[]>(initialDraft.linksList);
  const [selectedUrls, setSelectedUrls] = useState<Set<string>>(initialDraft.selectedUrls);
  const [linkScope, setLinkScope] = useState<'chapters' | 'all'>(initialDraft.linkScope);
  const [linkSearch, setLinkSearch] = useState(initialDraft.linkSearch);
  const [rangeStart, setRangeStart] = useState(initialDraft.rangeStart);
  const [rangeEnd, setRangeEnd] = useState(initialDraft.rangeEnd);
  const [displayLimit, setDisplayLimit] = useState(initialDraft.displayLimit);
  const [alsoDownloadEpub, setAlsoDownloadEpub] = useState(initialDraft.alsoDownloadEpub);
  const [autoTranslate, setAutoTranslate] = useState(initialDraft.autoTranslate);
  const [autoDownloadTranslatedEpub, setAutoDownloadTranslatedEpub] = useState(
    initialDraft.autoDownloadTranslatedEpub
  );
  const [translationStyle, setTranslationStyle] = useState<TranslationStyleId>(
    initialDraft.translationStyle
  );
  const [exportingEpub, setExportingEpub] = useState(false);

  // Bookmarklet & Package Importer state
  const [bookmarkletOpen, setBookmarkletOpen] = useState(false);
  const [copiedBm, setCopiedBm] = useState(false);
  const [importingPackage, setImportingPackage] = useState(false);
  const [importedPackageResult, setImportedPackageResult] = useState<ImportedPackageResult | null>(
    null
  );

  const htmlTextareaRef = useRef<HTMLTextAreaElement>(null);
  const htmlGutterRef = useRef<HTMLDivElement>(null);
  const packageInputRef = useRef<HTMLInputElement>(null);
  const bookmarkletSectionRef = useRef<HTMLDivElement>(null);
  const desktopBookmarkletLinkRef = useRef<HTMLAnchorElement>(null);
  const bmTextareaRef = useRef<HTMLTextAreaElement>(null);

  useBackHistory('scraper-bookmarklet', bookmarkletOpen, () => setBookmarkletOpen(false));

  const bookmarkletCode = useMemo(
    () =>
      buildBookmarkletMiniLoader(
        typeof window !== 'undefined' ? window.location.origin : ''
      ),
    []
  );

  const handleTestBookmarklet = () => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const prev = document.getElementById('oblivion-bm-test-script');
    if (prev && prev.parentNode) {
      prev.parentNode.removeChild(prev);
    }
    const script = document.createElement('script');
    script.id = 'oblivion-bm-test-script';
    script.src = `${window.location.origin}/bookmarklet.js?t=${Date.now()}`;
    script.async = true;
    script.onerror = () => {
      onShowToast('Yer imi betiği (/bookmarklet.js) yüklenemedi.', true);
    };
    (document.head || document.documentElement).appendChild(script);
  };

  const lastHandledShareNonceRef = useRef<number | null>(null);

  useEffect(() => {
    if (desktopBookmarkletLinkRef.current) {
      desktopBookmarkletLinkRef.current.setAttribute('href', bookmarkletCode);
    }
  }, [bookmarkletCode, bookmarkletOpen]);

  useEffect(() => {
    if (!sharedTarget?.url) return;
    if (lastHandledShareNonceRef.current === sharedTarget.nonce) return;
    lastHandledShareNonceRef.current = sharedTarget.nonce;

    setInputMode('url');
    setUrlInput(sharedTarget.url);
    setBlockedPromptError(null);
    setInspectResult(null);
    setLinksList([]);
    setSelectedUrls(new Set());
    onShowToast('Paylaşılan bağlantı açıldı, bölümler taranıyor...');

    setInspecting(true);
    void inspectNovelUrl(sharedTarget.url)
      .then((data) => {
        applyInspectResult(data);
      })
      .catch((err) => {
        const message =
          err instanceof Error ? err.message : 'Sayfa taranırken hata oluştu.';
        if (err instanceof InspectApiError && err.isBlocked) {
          setBlockedPromptError(message);
        }
        onShowToast(message, true);
      })
      .finally(() => {
        setInspecting(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedTarget]);

  // Persist draft across tab/screen navigation so scanned links never disappear
  // Secret Mode uses a completely separate in-memory draft cleared upon leaving Secret Mode
  useEffect(() => {
    const saveDraft = isSecretMode ? updateSecretInspectorDraft : updateInspectorDraft;
    saveDraft({
      inputMode,
      urlInput,
      patternSuffix,
      patternStart,
      patternEnd,
      patternBookTitle,
      htmlInput,
      inspectResult,
      bookTitle,
      bookAuthor,
      linksList,
      selectedUrls,
      linkScope,
      linkSearch,
      rangeStart,
      rangeEnd,
      displayLimit,
      alsoDownloadEpub,
      autoTranslate,
      autoDownloadTranslatedEpub,
      translationStyle
    });
  }, [
    alsoDownloadEpub,
    autoDownloadTranslatedEpub,
    autoTranslate,
    bookAuthor,
    bookTitle,
    displayLimit,
    htmlInput,
    inputMode,
    inspectResult,
    isSecretMode,
    linkScope,
    linkSearch,
    linksList,
    patternBookTitle,
    patternEnd,
    patternStart,
    patternSuffix,
    rangeEnd,
    rangeStart,
    selectedUrls,
    translationStyle,
    urlInput
  ]);

  const visibleLinks = useMemo(() => {
    const base =
      linkScope === 'chapters'
        ? linksList.filter((l) => l.isLikelyChapter)
        : linksList;
    const q = linkSearch.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (l) => l.title.toLowerCase().includes(q) || l.url.toLowerCase().includes(q)
    );
  }, [linkScope, linkSearch, linksList]);

  const likelyCount = useMemo(
    () => linksList.filter((l) => l.isLikelyChapter).length,
    [linksList]
  );

  const rawJobs =
    backgroundJobs && backgroundJobs.length > 0
      ? backgroundJobs
      : backgroundJob
      ? [backgroundJob]
      : [];
  const allJobs = rawJobs.filter((j) => Boolean(j.isHidden) === isSecretMode);
  const scopedPrimaryJob =
    backgroundJob && Boolean(backgroundJob.isHidden) === isSecretMode
      ? backgroundJob
      : allJobs[0] ?? null;
  const scopedInterruptedJobs = interruptedJobs.filter(
    (j) => Boolean(j.isHidden) === isSecretMode
  );
  const scopedTranslationJob =
    translationJob && Boolean(translationJob.isHidden) === isSecretMode
      ? translationJob
      : null;

  const activeParallelJobs = allJobs.filter(
    (j) => j.status === 'running' || j.status === 'queued'
  );
  const runningJobs = activeParallelJobs.filter((j) => j.status === 'running');
  const completedNewJobs = allJobs.filter(
    (j) =>
      j.mode === 'new' &&
      Boolean(j.bookId) &&
      j.savedCount > 0 &&
      (j.status === 'completed' || j.status === 'stopped')
  );

  const applyInspectResult = (data: InspectResult) => {
    const orderedLinks = data.suggestedReverse
      ? [...data.links].reverse()
      : data.links;

    const likely = orderedLinks.filter((l) => l.isLikelyChapter);
    const initialScope = likely.length > 0 ? 'chapters' : 'all';
    const initialSelected = new Set(
      (likely.length > 0 ? likely : orderedLinks).map((l) => l.url)
    );

    setInspectResult(data);
    setBookTitle(data.title || 'Web Romanı');
    setBookAuthor(data.author || 'Web Kaynağı');
    setLinksList(orderedLinks);
    setLinkScope(initialScope);
    setSelectedUrls(initialSelected);
    setLinkSearch('');
    setDisplayLimit(150);
    setRangeStart('1');
    setRangeEnd(String((likely.length > 0 ? likely : orderedLinks).length));

    onShowToast(
      likely.length > 0
        ? `${likely.length} bölüm bağlantısı bulundu.`
        : `${orderedLinks.length} bağlantı bulundu.`
    );
  };

  const handleInspect = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) {
      onShowToast('Lütfen bir roman sayfası adresi (URL) girin.', true);
      return;
    }

    setInspecting(true);
    setBlockedPromptError(null);
    try {
      const data = await inspectNovelUrl(trimmed);
      applyInspectResult(data);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Sayfa taranırken hata oluştu.';
      if (err instanceof InspectApiError && err.isBlocked) {
        setBlockedPromptError(message);
      }
      onShowToast(message, true);
    } finally {
      setInspecting(false);
    }
  };

  const deriveBookTitleFromUrl = (rawUrl: string): string => {
    try {
      const parsed = new URL(rawUrl);
      const cleanSegments = parsed.pathname
        .replace(/\{n\}/gi, '')
        .split('/')
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !/^(novel|novels|roman|series|kitap|bolum|chapter)$/i.test(s));
      const slug = cleanSegments[cleanSegments.length - 1] || parsed.hostname;
      return decodeURIComponent(slug)
        .replace(/[-_]+/g, ' ')
        .trim()
        .replace(/\b\w/g, (c) => c.toUpperCase());
    } catch {
      return 'Web Romanı';
    }
  };

  const buildPatternSampleUrl = (baseRaw: string, suffixRaw: string, n: number): string | null => {
    const trimmedBase = baseRaw.trim();
    if (!trimmedBase) return null;
    const withProto =
      trimmedBase.startsWith('http://') || trimmedBase.startsWith('https://')
        ? trimmedBase
        : `https://${trimmedBase}`;
    try {
      let built: string;
      if (/\{n\}/i.test(withProto)) {
        built = withProto.replace(/\{n\}/gi, String(n));
      } else {
        const cleanBase = withProto.replace(/\/+$/, '');
        const cleanSuffix = (suffixRaw || '{n}').trim().replace(/^\/+/, '');
        const resolvedSuffix = /\{n\}/i.test(cleanSuffix)
          ? cleanSuffix.replace(/\{n\}/gi, String(n))
          : `${cleanSuffix}${n}`;
        built = `${cleanBase}/${resolvedSuffix}`;
      }
      const parsed = new URL(built);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      return parsed.toString();
    } catch {
      return null;
    }
  };

  const patternPreview = useMemo(() => {
    const startNum = Math.max(0, parseInt(patternStart, 10) || 1);
    const endNum = Math.max(startNum, parseInt(patternEnd, 10) || startNum);
    const firstUrl = buildPatternSampleUrl(urlInput, patternSuffix, startNum);
    const lastUrl = buildPatternSampleUrl(urlInput, patternSuffix, endNum);
    const count = firstUrl && lastUrl ? endNum - startNum + 1 : 0;
    return { startNum, endNum, firstUrl, lastUrl, count };
  }, [patternEnd, patternStart, patternSuffix, urlInput]);

  const buildSequentialPatternPayload = () => {
    const trimmedBase = urlInput.trim();
    if (!trimmedBase) {
      throw new Error('Lütfen romanın taban URL adresini girin.');
    }

    const startNum = parseInt(patternStart, 10);
    const endNum = parseInt(patternEnd, 10);
    if (!Number.isFinite(startNum) || startNum < 0) {
      throw new Error('Başlangıç bölüm numarası geçersiz.');
    }
    if (!Number.isFinite(endNum) || endNum < startNum) {
      throw new Error('Bitiş bölümü başlangıçtan küçük olamaz.');
    }
    const count = endNum - startNum + 1;
    if (count > 4000) {
      throw new Error('Tek seferde en fazla 4000 sıralı bölüm kuyruğa alınabilir.');
    }

    const links: DiscoveredLink[] = [];
    for (let n = startNum; n <= endNum; n++) {
      const url = buildPatternSampleUrl(trimmedBase, patternSuffix, n);
      if (!url) {
        throw new Error('Geçersiz taban URL veya bölüm şablonu.');
      }
      links.push({
        url,
        title: `Bölüm ${n}`,
        isLikelyChapter: true,
        chapterNumber: n,
        isGeneratedPlaceholder: true
      });
    }

    const normalizedBase =
      trimmedBase.startsWith('http://') || trimmedBase.startsWith('https://')
        ? trimmedBase
        : `https://${trimmedBase}`;
    const parsedHost = new URL(links[0].url).hostname;
    const resolvedTitle = patternBookTitle.trim() || deriveBookTitleFromUrl(normalizedBase);

    const syntheticInspect: InspectResult = {
      sourceUrl: normalizedBase.replace(/\{n\}/gi, String(startNum)),
      title: resolvedTitle,
      author: parsedHost,
      coverDataUrl: null,
      links,
      suggestedReverse: false,
      usedRelay: false
    };

    return { syntheticInspect, links, resolvedTitle, parsedHost, startNum, endNum };
  };

  const handleGeneratePatternAndQueue = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    try {
      const { syntheticInspect, links, resolvedTitle, parsedHost } =
        buildSequentialPatternPayload();

      setInspectResult(syntheticInspect);
      setBookTitle(resolvedTitle);
      setBookAuthor(parsedHost);
      setLinksList(links);
      setLinkScope('chapters');
      setSelectedUrls(new Set(links.map((l) => l.url)));
      setLinkSearch('');
      setDisplayLimit(150);
      setRangeStart('1');
      setRangeEnd(String(links.length));
      setBlockedPromptError(null);

      onShowToast(
        `${links.length} sıralı bölüm linki oluşturuldu ve indirme kuyruğuna eklendi.`
      );

      void startBackgroundNovelDownload({
        targets: links,
        bookTitle: resolvedTitle,
        bookAuthor: parsedHost,
        sourceUrl: syntheticInspect.sourceUrl,
        coverDataUrl: null,
        initialUsedRelay: false,
        alsoDownloadEpub,
        autoTranslate,
        autoDownloadTranslatedEpub: autoTranslate && autoDownloadTranslatedEpub,
        translationStyle,
        isHidden: isSecretMode
      }).catch((err) => {
        onShowToast(
          err instanceof Error ? err.message : 'İndirme kuyruğa eklenemedi.',
          true
        );
      });
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : 'Linkler oluşturulamadı.', true);
    }
  };

  const handlePreviewPatternLinks = () => {
    try {
      const { syntheticInspect } = buildSequentialPatternPayload();
      applyInspectResult(syntheticInspect);
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : 'Linkler oluşturulamadı.', true);
    }
  };

  const htmlStats = useMemo(() => {
    if (!htmlInput) {
      return { lineCount: 0, gutterText: '1', hasClosingHtml: false };
    }
    const lineCount = htmlInput.split(/\r\n|\r|\n/).length;
    const nums: string[] = [];
    for (let i = 1; i <= lineCount; i++) {
      nums.push(String(i));
    }
    return {
      lineCount,
      gutterText: nums.join('\n'),
      hasClosingHtml: /<\/html\s*>/i.test(htmlInput)
    };
  }, [htmlInput]);

  const handleHtmlScroll = () => {
    if (htmlTextareaRef.current && htmlGutterRef.current) {
      htmlGutterRef.current.scrollTop = htmlTextareaRef.current.scrollTop;
    }
  };

  const handleFetchRawHtml = async () => {
    const trimmed = urlInput.trim();
    if (!trimmed) {
      onShowToast('Lütfen önce yukarıdaki Sayfa Adresi (URL) alanını doldurun.', true);
      return;
    }

    setFetchingRawHtml(true);
    setHtmlFetchBlockedWarning(null);
    try {
      const data = await fetchRawHtmlSource(trimmed);
      setUrlInput(data.finalUrl);
      setHtmlInput(data.html);
      if (htmlGutterRef.current && htmlTextareaRef.current) {
        htmlTextareaRef.current.scrollTop = 0;
        htmlGutterRef.current.scrollTop = 0;
      }
      onShowToast('Sayfa HTML kaynağı başarıyla getirildi.');
    } catch (err) {
      const isBlocked = err instanceof InspectApiError && err.isBlocked;
      const blockedMsg =
        'Bu site otomatik HTML çekmeyi engelliyor (Cloudflare). Aşağıdaki Tarayıcı İçi İndirici (Yer İmi) kodunu kullanın.';
      if (isBlocked) {
        setHtmlFetchBlockedWarning(blockedMsg);
        onShowToast(blockedMsg, true);
      } else {
        onShowToast(
          err instanceof Error ? err.message : 'Sayfa HTML kaynağı getirilemedi.',
          true
        );
      }
    } finally {
      setFetchingRawHtml(false);
    }
  };

  const handleInspectHtml = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!htmlInput.trim()) {
      onShowToast('Lütfen sayfanın HTML kaynağını yapıştırın.', true);
      return;
    }

    setInspecting(true);
    setBlockedPromptError(null);
    try {
      const data = await inspectNovelHtml(htmlInput, urlInput);
      applyInspectResult(data);
    } catch (err) {
      if (onStageImportPackage) {
        const extracted = extractSingleChapterFromHtml(htmlInput, urlInput);
        if (extracted.charCount >= 100) {
          onStageImportPackage(buildStagedImportFromExtractedChapter(extracted), {
            autoTranslate,
            translationStyle,
            autoDownloadTranslatedEpub,
            isHidden: isSecretMode,
            onCommitted: (result) => setImportedPackageResult(result)
          });
          return;
        }
      }
      onShowToast(
        err instanceof Error ? err.message : 'HTML kaynağı ayrıştırılırken hata oluştu.',
        true
      );
    } finally {
      setInspecting(false);
    }
  };

  const switchToHtmlPasteFallback = () => {
    setInputMode('html');
    setBlockedPromptError(null);
    window.setTimeout(() => {
      htmlTextareaRef.current?.focus();
    }, 60);
  };

  const openBookmarkletPanel = () => {
    setBookmarkletOpen(true);
    window.setTimeout(() => {
      bookmarkletSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  };

  const handleCopyBookmarklet = async () => {
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(bookmarkletCode);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied && bmTextareaRef.current) {
      try {
        const el = bmTextareaRef.current;
        el.focus();
        el.select();
        el.setSelectionRange(0, bookmarkletCode.length);
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
    }

    if (copied) {
      setCopiedBm(true);
      onShowToast('Yer imi indirici kodu panoya kopyalandı.');
      window.setTimeout(() => setCopiedBm(false), 2400);
    } else {
      openBookmarkletPanel();
      onShowToast('Otomatik kopyalanamadı. Aşağıdaki kutudan kodu seçip kopyalayın.', true);
    }
  };

  const handleImportPackageFile = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;

    setImportingPackage(true);
    try {
      if (onStageImportPackage) {
        const staged = await parseFileToStagedImport(file);
        onStageImportPackage(staged, {
          autoTranslate,
          translationStyle,
          autoDownloadTranslatedEpub,
          isHidden: isSecretMode,
          onCommitted: (result) => setImportedPackageResult(result)
        });
      } else {
        const result = await importBookOrPackageFile(file, { isHidden: isSecretMode });
        setImportedPackageResult(result);
        onLibraryRefresh();
        onShowToast(
          isSecretMode
            ? `"${result.title}" (${result.chapterCount} bölüm) Özel Rafa aktarıldı.`
            : `"${result.title}" (${result.chapterCount} bölüm) kütüphaneye aktarıldı.`
        );
        if (autoTranslate) {
          onStartBookTranslation(result.bookId, translationStyle, {
            autoDownloadTranslatedEpub
          });
        }
      }
    } catch (err) {
      onShowToast(
        err instanceof Error ? err.message : 'Paket dosyası içe aktarılamadı.',
        true
      );
    } finally {
      setImportingPackage(false);
    }
  };

  const toggleSelectUrl = (url: string) => {
    setSelectedUrls((prev) => {
      const next = new Set(prev);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  };

  const selectAllVisible = () => {
    setSelectedUrls((prev) => {
      const next = new Set(prev);
      visibleLinks.forEach((l) => next.add(l.url));
      return next;
    });
  };

  const clearAllVisible = () => {
    setSelectedUrls((prev) => {
      const next = new Set(prev);
      visibleLinks.forEach((l) => next.delete(l.url));
      return next;
    });
  };

  const reverseOrder = () => {
    setLinksList((prev) => [...prev].reverse());
  };

  const sortByChapterNumber = () => {
    setLinksList((prev) =>
      [...prev].sort((a, b) => {
        if (a.chapterNumber !== null && b.chapterNumber !== null) {
          return a.chapterNumber - b.chapterNumber;
        }
        if (a.chapterNumber !== null) return -1;
        if (b.chapterNumber !== null) return 1;
        return 0;
      })
    );
  };

  const applyRangeSelection = () => {
    const startNum = Math.max(1, parseInt(rangeStart, 10) || 1);
    const endNum = Math.max(startNum, parseInt(rangeEnd, 10) || visibleLinks.length);
    const next = new Set<string>();
    visibleLinks.forEach((link, idx) => {
      const oneBased = idx + 1;
      if (oneBased >= startNum && oneBased <= endNum) {
        next.add(link.url);
      }
    });
    setSelectedUrls(next);
  };

  const handleStartScrape = () => {
    const targets = linksList.filter((l) => selectedUrls.has(l.url));
    if (targets.length === 0) {
      onShowToast('Lütfen en az bir bölüm bağlantısı seçin.', true);
      return;
    }

    onShowToast(
      runningJobs.length > 0
        ? 'İndirme kuyruğa eklendi. Farklı sitelerden aynı anda en fazla 3 kitap paralel indirilir.'
        : isSecretMode
        ? 'Arka planda gizli indirme başlatıldı. Bölümler doğrudan Özel Rafa kaydedilecek.'
        : 'Arka planda indirme başlatıldı. Her bölüm indikçe otomatik olarak kütüphaneye eklenecek.'
    );

    void startBackgroundNovelDownload({
      targets,
      bookTitle,
      bookAuthor,
      sourceUrl: inspectResult?.sourceUrl || null,
      coverDataUrl: inspectResult?.coverDataUrl || null,
      initialUsedRelay: Boolean(inspectResult?.usedRelay),
      alsoDownloadEpub,
      autoTranslate,
      autoDownloadTranslatedEpub: autoTranslate && autoDownloadTranslatedEpub,
      translationStyle,
      isHidden: isSecretMode
    }).catch((err) => {
      onShowToast(
        err instanceof Error ? err.message : 'İndirme başlatılamadı.',
        true
      );
    });
  };

  const handleDownloadSavedEpub = async (bookId: string) => {
    if (exportingEpub) return;
    setExportingEpub(true);
    try {
      await buildAndDownloadBookEpub(bookId);
      onShowToast('EPUB dosyası cihazınıza indirildi.');
    } catch (err) {
      onShowToast(
        err instanceof Error ? err.message : 'EPUB oluşturulamadı.',
        true
      );
    } finally {
      setExportingEpub(false);
    }
  };

  return (
    <section
      className={`min-h-dvh w-full max-w-full overflow-x-clip flex flex-col oblivion-backdrop ${
        isSecretMode
          ? 'pb-[calc(112px+var(--safe-bottom))]'
          : 'pb-[calc(82px+var(--safe-bottom))] md:pb-10'
      }`}
      aria-label={isSecretMode ? "Web'den Ekle (Özel)" : "Web'den Ekle"}
    >
      {isSecretMode ? (
        <header className="sticky top-0 z-20 w-full h-[calc(58px+var(--safe-top))] pt-[var(--safe-top)] bg-[#09080E]/88 oled:bg-[#000000]/90 cream:bg-[#F6F0E4]/92 neon-green:bg-[#050A08]/90 backdrop-blur-xl border-b border-[#2A2442] oled:border-[#1E1A2D] cream:border-[#DDD2BF] neon-green:border-[#00E676]/22 px-3 sm:px-6 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onChangeTab('library')}
            className="min-h-[40px] px-3 py-2 rounded-xl bg-[#120E20] hover:bg-[#1B1530] oled:bg-[#0B0A12] oled:hover:bg-[#141222] cream:bg-[#FBF7F0] cream:hover:bg-[#EFE7D8] neon-green:bg-[#0B1410] neon-green:hover:bg-[#12201A] border border-[#8B5CF6]/28 oled:border-[#1E1A2D] cream:border-[#D8CCB8] neon-green:border-[#00E676]/24 text-xs sm:text-sm font-medium text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <ChevronLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Özel Rafa Dön</span>
          </button>

          <div className="flex items-center gap-2 min-w-0">
            <Globe
              className="w-4 h-4 text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676] shrink-0 hidden sm:block"
              aria-hidden="true"
            />
            <span className="font-brand-gothic text-sm sm:text-base font-bold tracking-wide text-[#F3F0FF] cream:text-[#241E1A] neon-green:text-[#F4FBF6] truncate">
              Web&apos;den Ekle (Özel)
            </span>
          </div>

          <div className="flex items-center justify-end shrink-0 min-w-[40px]">
            {activeParallelJobs.length > 0 && (
              <span className="px-2.5 py-1 rounded-lg text-[11px] font-semibold tabular-nums bg-[#8B5CF6]/20 cream:bg-[#6D28D9]/12 neon-green:bg-[#00E676]/14 border border-[#8B5CF6]/40 cream:border-[#6D28D9]/30 neon-green:border-[#00E676]/35 text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676] whitespace-nowrap">
                {runningJobs.length > 1
                  ? `${runningJobs.length} kitap`
                  : runningJobs[0]
                  ? `${runningJobs[0].done}/${runningJobs[0].total}`
                  : 'Sırada'}
              </span>
            )}
          </div>
        </header>
      ) : (
        <header className="sticky top-0 z-20 w-full h-[calc(56px+var(--safe-top))] pt-[var(--safe-top)] bg-[#09080E]/88 backdrop-blur-xl border-b border-[#2A2442] px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 whitespace-nowrap shrink-0">
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl overflow-hidden border border-[#2A2442] shadow-[0_0_14px_rgba(139,92,246,0.4)] bg-[#12101E] shrink-0">
              <img
                src="/icon-192.png"
                alt="OBLIVION"
                className="w-full h-full object-cover"
              />
            </div>
            <span className="font-brand-gothic text-base sm:text-lg font-bold tracking-[0.1em] sm:tracking-[0.12em] text-[#E2E8F0]">
              OBLIVION
            </span>
          </div>

          <DesktopTopTabs
            activeTab={activeTab}
            onChangeTab={onChangeTab}
            isDownloading={activeParallelJobs.length > 0}
            downloadLabel={
              runningJobs.length > 1
                ? `${runningJobs.length} kitap`
                : runningJobs[0]
                ? `${runningJobs[0].done}/${runningJobs[0].total}`
                : activeParallelJobs.length > 0
                ? 'Sırada'
                : undefined
            }
          />

          <button
            type="button"
            onClick={() => onChangeTab('library')}
            className="min-h-[40px] px-2.5 sm:px-3.5 py-2 rounded-xl bg-[#12101E]/85 hover:bg-[#1A172B] border border-[#2A2442] text-xs sm:text-sm font-medium text-[#E2E8F0] transition-colors whitespace-nowrap shrink-0"
          >
            Kütüphaneye Geç
          </button>
        </header>
      )}

      <main className="flex-1 w-full max-w-4xl mx-auto px-3 sm:px-6 py-5 sm:py-6 space-y-5 sm:space-y-6">
        <div className="space-y-1.5">
          <h1 className="font-brand-gothic text-lg sm:text-xl font-bold tracking-wide text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#F4FBF6]">
            {isSecretMode ? "Özel Raf İçin Web'den Kitap Ekle" : 'Web Sayfasından EPUB Oluştur'}
          </h1>
          <p className="text-sm text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] leading-relaxed">
            {isSecretMode
              ? 'Buradan taradığınız, sıralı oluşturduğunuz veya HTML / Yer İmi ile aktardığınız tüm kitaplar yalnızca Özel Rafa kaydedilir ve normal kütüphanede görünmez.'
              : 'Bir romanın bölüm listesi adresini (URL) girin veya korumalı siteler için sayfa HTML kaynağını / tarayıcı içi indiriciyi kullanın.'}
          </p>
        </div>

        <TranslationBanner
          job={scopedTranslationJob}
          onOpenBook={onOpenBookInLibrary}
          onPause={onPauseTranslation}
          onResume={onResumeTranslation}
          onDismiss={onDismissTranslation}
        />

        {/* Source Input Card with Mode Tabs */}
        <div className="bg-[#12101E]/80 backdrop-blur-md border border-[#2A2442] rounded-2xl p-4 space-y-4 shadow-[0_8px_32px_rgba(0,0,0,0.35)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="grid grid-cols-1 sm:inline-flex w-full sm:w-auto items-center gap-1 p-1 bg-[#09080E] rounded-xl border border-[#2A2442]">
              <button
                type="button"
                onClick={() => setInputMode('url')}
                className={`min-h-[38px] px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-all ${
                  inputMode === 'url'
                    ? 'bg-gradient-to-r from-[#8B5CF6]/30 to-[#A855F7]/25 border border-[#8B5CF6]/50 text-[#E2E8F0] shadow-[0_0_12px_rgba(139,92,246,0.2)]'
                    : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                <Globe className={`w-3.5 h-3.5 shrink-0 ${inputMode === 'url' ? 'text-[#A855F7]' : ''}`} aria-hidden="true" />
                <span className="truncate">URL ile Tara</span>
              </button>
              <button
                type="button"
                onClick={() => setInputMode('pattern')}
                className={`min-h-[38px] px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-all ${
                  inputMode === 'pattern'
                    ? 'bg-gradient-to-r from-[#8B5CF6]/30 to-[#A855F7]/25 border border-[#8B5CF6]/50 text-[#E2E8F0] shadow-[0_0_12px_rgba(139,92,246,0.2)]'
                    : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                <ListOrdered className={`w-3.5 h-3.5 shrink-0 ${inputMode === 'pattern' ? 'text-[#A855F7]' : ''}`} aria-hidden="true" />
                <span className="truncate">Sıralı Bölüm Linki Oluştur</span>
              </button>
              <button
                type="button"
                onClick={() => setInputMode('html')}
                className={`min-h-[38px] px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-all ${
                  inputMode === 'html'
                    ? 'bg-gradient-to-r from-[#8B5CF6]/30 to-[#A855F7]/25 border border-[#8B5CF6]/50 text-[#E2E8F0] shadow-[0_0_12px_rgba(139,92,246,0.2)]'
                    : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                <Code2 className={`w-3.5 h-3.5 shrink-0 ${inputMode === 'html' ? 'text-[#A855F7]' : ''}`} aria-hidden="true" />
                <span className="truncate">HTML Kaynağından Çek</span>
              </button>
            </div>
          </div>

          {inputMode === 'url' ? (
            <form onSubmit={(e) => void handleInspect(e)} className="space-y-3">
              <label htmlFor="novel-url-input" className="block text-xs font-semibold text-[#94A3B8]">
                Roman / İçindekiler Sayfası URL'si
              </label>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <Globe
                    className="w-4 h-4 text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    id="novel-url-input"
                    type="url"
                    inputMode="url"
                    value={urlInput}
                    onChange={(e) => {
                      setUrlInput(e.target.value);
                      if (blockedPromptError) setBlockedPromptError(null);
                    }}
                    placeholder="https://ornek-site.com/roman/bolumler"
                    disabled={inspecting}
                    className="w-full min-h-[44px] bg-[#09080E] text-[#E2E8F0] placeholder:text-[#64748B] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl pl-10 pr-3.5 py-2.5 text-sm outline-none transition-colors"
                  />
                </div>

                <button
                  type="submit"
                  disabled={inspecting}
                  className="min-h-[44px] px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[0_0_18px_rgba(139,92,246,0.35)] transition-all whitespace-nowrap shrink-0"
                >
                  {inspecting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Taranıyor...</span>
                    </>
                  ) : (
                    <>
                      <Link2 className="w-4 h-4" />
                      <span>Linkleri Tara</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          ) : inputMode === 'pattern' ? (
            <form onSubmit={handleGeneratePatternAndQueue} className="space-y-3.5">
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                Site içindekiler sayfası taranmadan doğrudan bölüm aralığı üretin ve indirme
                kuyruğuna ekleyin. Adres içinde{' '}
                <code className="text-[#C4B5FD]">{'{n}'}</code> kullanabilir veya aşağıdaki bölüm
                eki şablonunu seçebilirsiniz.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2 space-y-1.5">
                  <label
                    htmlFor="pattern-base-url"
                    className="block text-xs font-semibold text-[#94A3B8]"
                  >
                    Taban URL
                  </label>
                  <input
                    id="pattern-base-url"
                    type="text"
                    inputMode="url"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="https://www.novelgecesi.com/classroom-of-the-elite/"
                    className="w-full min-h-[44px] bg-[#09080E] text-[#E2E8F0] placeholder:text-[#64748B] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3.5 py-2 text-sm outline-none transition-colors"
                  />
                </div>

                {!/\{n\}/i.test(urlInput) && (
                  <div className="sm:col-span-2 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label
                        htmlFor="pattern-suffix-input"
                        className="block text-xs font-semibold text-[#94A3B8]"
                      >
                        Bölüm Yolu Şablonu
                      </label>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(['bolum-{n}', 'chapter-{n}', '{n}', 'bolum-{n}/'] as const).map(
                          (preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setPatternSuffix(preset)}
                              className={`px-2 py-0.5 rounded-md text-[11px] font-mono border transition-colors ${
                                patternSuffix === preset
                                  ? 'bg-[#8B5CF6]/25 border-[#8B5CF6]/60 text-[#E2E8F0]'
                                  : 'bg-[#09080E] border-[#2A2442] text-[#94A3B8] hover:text-[#E2E8F0]'
                              }`}
                            >
                              {preset}
                            </button>
                          )
                        )}
                      </div>
                    </div>
                    <input
                      id="pattern-suffix-input"
                      type="text"
                      value={patternSuffix}
                      onChange={(e) => setPatternSuffix(e.target.value)}
                      placeholder="bolum-{n}"
                      className="w-full min-h-[42px] bg-[#09080E] text-[#E2E8F0] placeholder:text-[#64748B] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3.5 py-2 text-sm font-mono outline-none transition-colors"
                    />
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="pattern-start"
                      className="block text-xs font-semibold text-[#94A3B8]"
                    >
                      Başlangıç
                    </label>
                    <input
                      id="pattern-start"
                      type="number"
                      min={0}
                      value={patternStart}
                      onChange={(e) => setPatternStart(e.target.value)}
                      className="w-full min-h-[42px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-2 text-sm tabular-nums outline-none"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="pattern-end"
                      className="block text-xs font-semibold text-[#94A3B8]"
                    >
                      Bitiş
                    </label>
                    <input
                      id="pattern-end"
                      type="number"
                      min={1}
                      value={patternEnd}
                      onChange={(e) => setPatternEnd(e.target.value)}
                      className="w-full min-h-[42px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-2 text-sm tabular-nums outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="pattern-book-title"
                    className="block text-xs font-semibold text-[#94A3B8]"
                  >
                    Kitap Adı (Boş bırakılırsa URL'den alınır)
                  </label>
                  <input
                    id="pattern-book-title"
                    type="text"
                    value={patternBookTitle}
                    onChange={(e) => setPatternBookTitle(e.target.value)}
                    placeholder={urlInput ? deriveBookTitleFromUrl(urlInput) : 'Örn: Classroom Of The Elite'}
                    className="w-full min-h-[42px] bg-[#09080E] text-[#E2E8F0] placeholder:text-[#64748B] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3.5 py-2 text-sm outline-none transition-colors"
                  />
                </div>
              </div>

              {patternPreview.firstUrl && patternPreview.lastUrl && (
                <div className="rounded-xl bg-[#09080E]/85 border border-[#2A2442] p-3 space-y-1 text-[11px] font-mono text-[#94A3B8]">
                  <div className="flex items-center justify-between gap-2 font-sans text-xs font-semibold text-[#CBD5E1]">
                    <span>Üretilecek Link Önizlemesi</span>
                    <span className="text-[#C4B5FD] tabular-nums">
                      {patternPreview.count} bölüm
                    </span>
                  </div>
                  <div className="truncate text-[#E2E8F0]">1: {patternPreview.firstUrl}</div>
                  {patternPreview.count > 1 && (
                    <div className="truncate text-[#94A3B8]">
                      {patternPreview.endNum}: {patternPreview.lastUrl}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={handlePreviewPatternLinks}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-[#E2E8F0] text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
                >
                  <ListOrdered className="w-4 h-4 text-[#A855F7]" />
                  <span>Listeyi Önizle</span>
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[0_0_18px_rgba(139,92,246,0.35)] transition-all whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  <span>Linkleri Oluştur ve Kuyruğa Ekle</span>
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={(e) => void handleInspectHtml(e)} className="space-y-3">
              <div className="rounded-xl bg-[#09080E]/80 border border-[#2A2442] p-3 text-xs text-[#94A3B8] leading-relaxed space-y-1">
                <p className="font-semibold text-[#E2E8F0]">
                  Chrome'dan HTML Kaynağı Nasıl Alınır?
                </p>
                <p>
                  Telefonunuzda veya bilgisayarda romanın içindekiler sayfasını açın. Adres
                  çubuğunun en başına <code className="text-[#C4B5FD]">view-source:</code>{' '}
                  ekleyip açın (veya bilgisayarda Ctrl+U), tüm kodu kopyalayıp aşağıya yapıştırın.
                </p>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="html-base-url-input"
                  className="block text-xs font-semibold text-[#94A3B8]"
                >
                  Sayfa Adresi (Otomatik HTML Getirmek veya Göreceli Linkleri Tamamlamak İçin)
                </label>
                <input
                  id="html-base-url-input"
                  type="url"
                  inputMode="url"
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    if (htmlFetchBlockedWarning) setHtmlFetchBlockedWarning(null);
                  }}
                  placeholder="https://ornek-site.com/roman/bolumler"
                  disabled={inspecting || fetchingRawHtml}
                  className="w-full min-h-[42px] bg-[#09080E] text-[#E2E8F0] placeholder:text-[#64748B] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3.5 py-2 text-sm outline-none transition-colors"
                />
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={inspecting || fetchingRawHtml}
                    onClick={() => void handleFetchRawHtml()}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] disabled:opacity-50 border border-[#8B5CF6]/45 text-xs sm:text-sm font-semibold text-[#E2E8F0] inline-flex items-center gap-2 transition-colors whitespace-nowrap"
                  >
                    {fetchingRawHtml ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-[#A855F7]" />
                        <span>HTML Kaynağı Getiriliyor...</span>
                      </>
                    ) : (
                      <>
                        <Globe className="w-4 h-4 text-[#A855F7]" />
                        <span>Sayfa HTML Kaynağını Otomatik Getir</span>
                      </>
                    )}
                  </button>

                  <span className="text-xs text-[#94A3B8] tabular-nums">
                    Toplam Satır: {htmlStats.lineCount}
                  </span>
                </div>

                {htmlFetchBlockedWarning && (
                  <div className="rounded-xl bg-amber-500/12 cream:bg-[#FEF3C7] neon-green:bg-amber-500/10 border border-amber-500/40 cream:border-amber-500/45 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="flex items-start gap-2 text-xs text-[#FDE68A] cream:text-[#78350F] leading-relaxed">
                      <AlertTriangle className="w-4 h-4 text-amber-400 cream:text-[#B45309] shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{htmlFetchBlockedWarning}</span>
                    </div>
                    <button
                      type="button"
                      onClick={openBookmarkletPanel}
                      className="min-h-[34px] px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#09080E] cream:bg-[#D97706] cream:hover:bg-[#B45309] cream:text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start sm:self-center"
                    >
                      <Terminal className="w-3.5 h-3.5" />
                      <span>Yer İmine Git</span>
                    </button>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="novel-html-textarea"
                    className="block text-xs font-semibold text-[#94A3B8]"
                  >
                    Sayfa HTML Kaynağı
                  </label>
                  {htmlInput && (
                    <button
                      type="button"
                      onClick={() => setHtmlInput('')}
                      className="text-xs text-[#94A3B8] hover:text-[#E2E8F0]"
                    >
                      Temizle
                    </button>
                  )}
                </div>

                <div className="flex h-[280px] sm:h-[320px] rounded-xl border border-[#2A2442] focus-within:border-[#8B5CF6] bg-[#09080E] overflow-hidden transition-colors">
                  <div
                    ref={htmlGutterRef}
                    aria-hidden="true"
                    className="shrink-0 h-full overflow-hidden bg-[#0D0B16] border-r border-[#2A2442] py-3 pb-7 px-2.5 text-right text-xs font-mono leading-[20px] text-[#64748B] select-none min-w-[3rem]"
                  >
                    <pre className="m-0 font-mono text-xs leading-[20px] whitespace-pre">
                      {htmlStats.gutterText}
                    </pre>
                  </div>
                  <textarea
                    ref={htmlTextareaRef}
                    id="novel-html-textarea"
                    wrap="off"
                    value={htmlInput}
                    onScroll={handleHtmlScroll}
                    onChange={(e) => setHtmlInput(e.target.value)}
                    placeholder="<!DOCTYPE html><html>...</html>"
                    disabled={inspecting || fetchingRawHtml}
                    className="flex-1 min-w-0 h-full bg-transparent text-[#E2E8F0] placeholder:text-[#64748B] px-3 py-3 text-xs font-mono leading-[20px] outline-none resize-none whitespace-pre overflow-x-auto overflow-y-auto"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <span className="text-[11px] font-mono text-[#94A3B8] tabular-nums">
                    Toplam Satır: {htmlStats.lineCount}
                  </span>

                  {htmlInput.trim().length > 0 &&
                    (htmlStats.hasClosingHtml ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-xs font-medium tabular-nums">
                        ✓ HTML kaynağı tam ({htmlStats.lineCount} satır)
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs font-medium tabular-nums">
                        ⚠️ Uyarı: HTML kodu yarım kalmış olabilir ({htmlStats.lineCount} satır)
                      </span>
                    ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="submit"
                  disabled={inspecting || fetchingRawHtml || !htmlInput.trim()}
                  className="min-h-[44px] px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[0_0_18px_rgba(139,92,246,0.35)] transition-all whitespace-nowrap"
                >
                  {inspecting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Ayrıştırılıyor...</span>
                    </>
                  ) : (
                    <>
                      <FileCode2 className="w-4 h-4" />
                      <span>HTML'den Linkleri Ayrıştır</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* CAPTCHA / 403 Blocked Fallback Prompt */}
        {blockedPromptError && (
          <div className="bg-amber-500/12 cream:bg-[#FEF3C7] neon-green:bg-amber-500/10 backdrop-blur-md border border-amber-500/40 cream:border-amber-500/45 rounded-2xl p-4 space-y-3 shadow-sm">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-400 cream:text-[#B45309] shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-[#FDE68A] cream:text-[#78350F]">
                  Site CAPTCHA veya Cloudflare Engeli (403/503) Uyguluyor
                </h2>
                <p className="text-xs text-[#FDE68A]/85 cream:text-[#92400E] leading-relaxed">
                  {blockedPromptError} Engeli aşmak için tarayıcınızdan kopyaladığınız sayfa
                  HTML'ini yapıştırabilir veya doğrudan Chrome oturumunuzla çeken Yer İmi
                  (Bookmarklet) kodunu kopyalayabilirsiniz.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 sm:pl-8">
              <button
                type="button"
                onClick={() => void handleCopyBookmarklet()}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 shadow-[0_0_14px_rgba(139,92,246,0.35)] transition-all whitespace-nowrap"
              >
                {copiedBm ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                <span>{copiedBm ? 'Yer İmi Kopyalandı' : 'Yer İmi (Bookmarklet) Kopyala'}</span>
              </button>

              <button
                type="button"
                onClick={switchToHtmlPasteFallback}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#09080E] cream:bg-[#D97706] cream:hover:bg-[#B45309] cream:text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                <Code2 className="w-4 h-4" />
                <span>Sayfa HTML'ini Yapıştır</span>
              </button>

              <button
                type="button"
                onClick={openBookmarkletPanel}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] cream:bg-white cream:hover:bg-[#EFE7D9] border border-[#2A2442] cream:border-amber-500/40 text-[#E2E8F0] cream:text-[#78350F] text-xs sm:text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                <Terminal className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED]" />
                <span>Kullanım Rehberini Aç</span>
              </button>
            </div>
          </div>
        )}

        {/* Collapsible In-Browser Bookmarklet Generator & Package Importer */}
        <div
          ref={bookmarkletSectionRef}
          className="bg-[#12101E]/80 backdrop-blur-md border border-[#2A2442] rounded-2xl overflow-hidden"
        >
          <button
            type="button"
            aria-expanded={bookmarkletOpen}
            onClick={() => setBookmarkletOpen((prev) => !prev)}
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#1A172B]/70 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <Terminal className="w-4 h-4 text-[#A855F7] shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[#E2E8F0]">
                  Tarayıcı İçi İndirici Kodu (CAPTCHA Aşma)
                </div>
                <div className="text-xs text-[#94A3B8] truncate">
                  Chrome oturumunuz ve çerezlerinizle doğrudan bölüm paketi indirin ve tek tuşla
                  aktarın
                </div>
              </div>
            </div>
            <ChevronDown
              className={`w-4 h-4 text-[#94A3B8] shrink-0 transition-transform duration-200 ${
                bookmarkletOpen ? 'rotate-180' : ''
              }`}
              aria-hidden="true"
            />
          </button>

          {bookmarkletOpen && (
            <div className="p-4 pt-3 border-t border-[#2A2442] space-y-4">
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                Cloudflare veya CAPTCHA korumasını aşmak için romanın içindekiler sayfasını
                telefonunuzda Chrome ile açın ve aşağıdaki tek satırlık yer imi kodunu çalıştırın.
                Kod kendi Chrome çerezleriniz üzerinden seçtiğiniz bölüm aralığını sırayla çekip
                tek bir <code className="text-[#E2E8F0]">.fenrir.json</code> paketi olarak
                cihazınıza indirir.
              </p>

              {/* Generated Single-Line Bookmarklet Box */}
              <div className="space-y-2.5">
                <div className="rounded-xl bg-[#8B5CF6]/12 cream:bg-[#EDE9FE] neon-green:bg-[#00E676]/10 border border-[#8B5CF6]/35 cream:border-[#C4B5FD] neon-green:border-[#00E676]/30 px-3 py-2 text-xs font-medium text-[#DDD6FE] cream:text-[#5B21B6] neon-green:text-[#A7F3D0]">
                  Yer imi güncellendi — eski yer iminizi silip yenisini kaydedin
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-[#CBD5E1]">
                      Tek Satırlık Chrome Yer İmi (Bookmarklet) Kodu
                    </span>
                    <span className="text-[11px] font-mono text-[#64748B]">
                      ({bookmarkletCode.length} karakter)
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      ref={desktopBookmarkletLinkRef}
                      onClick={(e) => {
                        e.preventDefault();
                        void handleCopyBookmarklet();
                      }}
                      className="hidden sm:inline-flex min-h-[36px] px-3 py-1.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#C4B5FD] items-center gap-1.5 cursor-grab"
                      title="Masaüstü Chrome yer imleri çubuğuna sürükleyin"
                    >
                      <span>OBLIVION İndirici (Sürükle)</span>
                    </a>

                    <button
                      type="button"
                      onClick={handleTestBookmarklet}
                      className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#C4B5FD] inline-flex items-center gap-1.5 transition-colors"
                      title="Güncel /bookmarklet.js indirici penceresini test edin"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>Test Et</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleCopyBookmarklet()}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-[0_0_14px_rgba(139,92,246,0.35)] transition-all"
                    >
                      {copiedBm ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Kopyalandı</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Kodu Kopyala</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                <textarea
                  ref={bmTextareaRef}
                  readOnly
                  rows={3}
                  aria-label="Chrome yer imi kodu"
                  value={bookmarkletCode}
                  onFocus={(e) => e.currentTarget.select()}
                  className="w-full bg-[#09080E] text-[#94A3B8] border border-[#2A2442] rounded-xl p-3 text-[11px] font-mono outline-none select-all"
                />

                <ol className="text-xs text-[#94A3B8] space-y-1.5 pl-4 list-decimal leading-relaxed">
                  <li>
                    <span className="text-[#E2E8F0]">Kodu Kopyala</span> butonuna dokunun ve
                    kopyalanan metnin <code className="text-[#C4B5FD]">javascript:</code> ile
                    başladığından emin olun.
                  </li>
                  <li>
                    Chrome&apos;da herhangi bir sayfayı yıldız (★) ile yer imine ekleyin,{' '}
                    <strong className="text-[#E2E8F0]">Düzenle</strong> deyip adını{' '}
                    <strong className="text-[#E2E8F0]">OBLIVION</strong> yapın, URL kutusunu
                    tamamen temizleyip kodu yapıştırın.
                  </li>
                  <li>
                    Romanın içindekiler sayfasındayken{' '}
                    <strong className="text-[#E2E8F0]">adres çubuğuna dokunun</strong>,{' '}
                    <strong className="text-[#E2E8F0]">OBLIVION</strong> yazın ve çıkan ★ yer imi
                    önerisine dokunun (Yer İşaretleri klasör menüsünden değil).
                  </li>
                  <li>
                    Açılan <strong className="text-[#E2E8F0]">OBLIVION İndirici</strong>{' '}
                    penceresinden bölümleri indirip aşağıdan tek tuşla kütüphaneye aktarın.
                  </li>
                </ol>

                <div className="pt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
                  <span>
                    Not: Bazı siteler güvenlik politikası gereği yer imi kodlarını engelleyebilir.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setBookmarkletOpen(false);
                      switchToHtmlPasteFallback();
                    }}
                    className="text-[#C4B5FD] hover:text-white underline underline-offset-2 font-medium"
                  >
                    Alternatif: HTML Kaynağından Çek
                  </button>
                </div>
              </div>

              {/* Single-Tap Import Section */}
              <div className="pt-3 border-t border-[#2A2442] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="text-sm font-semibold text-[#E2E8F0]">
                    İndirilen Paketi Uygulamaya Aktar
                  </div>
                  <div className="text-xs text-[#94A3B8]">
                    Tarayıcıdan indirdiğiniz <code className="text-[#CBD5E1]">.fenrir.json</code>{' '}
                    veya <code className="text-[#CBD5E1]">.epub</code> dosyasını seçin.
                  </div>
                  {isSecretMode && (
                    <div className="rounded-xl px-3 py-2 text-xs leading-relaxed bg-[#8B5CF6]/12 cream:bg-[#6D28D9]/10 neon-green:bg-[#00E676]/10 border border-[#8B5CF6]/30 cream:border-[#6D28D9]/25 neon-green:border-[#00E676]/28 text-[#DDD6FE] cream:text-[#4C1D95] neon-green:text-[#BBF7D0]">
                      İpucu: Yer iminden indirdiğiniz <code>.fenrir.json</code> paketini bu alandaki
                      &apos;Paketi İçe Aktar&apos; düğmesiyle seçtiğinizde kitap doğrudan Özel Rafa
                      eklenir.
                    </div>
                  )}
                  <div className="flex flex-col gap-2 pt-0.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <label className="inline-flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={autoTranslate}
                          onChange={(e) => setAutoTranslate(e.target.checked)}
                          className="w-4 h-4 rounded accent-[#8B5CF6]"
                        />
                        <span>Yükleme bitince paketli çeviriyi otomatik başlat</span>
                      </label>

                      {autoTranslate && (
                        <select
                          value={translationStyle}
                          onChange={(e) => setTranslationStyle(e.target.value as TranslationStyleId)}
                          aria-label="Çeviri üslubu"
                          className="min-h-[34px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-lg px-2.5 py-1 text-xs outline-none"
                        >
                          {TRANSLATION_STYLE_PROFILES.map((profile) => (
                            <option key={profile.id} value={profile.id}>
                              Üslup: {profile.shortLabel}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    {autoTranslate && (
                      <label className="pl-6 inline-flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={autoDownloadTranslatedEpub}
                          onChange={(e) => setAutoDownloadTranslatedEpub(e.target.checked)}
                          className="w-4 h-4 rounded accent-[#8B5CF6]"
                        />
                        <span>Çeviri tamamen bitince Türkçe EPUB indir</span>
                      </label>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={importingPackage}
                  onClick={() => {
                    onBeforeFilePicker?.();
                    packageInputRef.current?.click();
                  }}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0"
                >
                  {importingPackage ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Aktarılıyor...</span>
                    </>
                  ) : (
                    <>
                      <FolderUp className="w-4 h-4" />
                      <span>Paketi İçe Aktar (.json / .epub)</span>
                    </>
                  )}
                </button>

                <input
                  ref={packageInputRef}
                  type="file"
                  accept=".json,.epub,.txt"
                  hidden
                  onChange={(e) => {
                    void handleImportPackageFile(e.target.files);
                    e.target.value = '';
                  }}
                />
              </div>

              {importedPackageResult && (
                <div className="bg-emerald-500/12 cream:bg-[#DCFCE7] border border-emerald-500/35 cream:border-emerald-500/45 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 cream:text-[#15803D] neon-green:text-[#00E676] shrink-0" />
                    <span className="text-xs sm:text-sm font-medium text-[#86EFAC] cream:text-[#166534] break-words">
                      {importedPackageResult.title} ({importedPackageResult.chapterCount} bölüm){' '}
                      {isSecretMode ? 'Özel Rafa eklendi' : 'kütüphaneye eklendi'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenBookInLibrary(importedPackageResult.bookId)}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 cream:bg-[#15803D] cream:hover:bg-[#166534] neon-green:bg-[#00E676] neon-green:hover:bg-[#2DD4BF] text-white neon-green:text-[#04130B] text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>Hemen Oku</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Live Host-Aware Parallel & Persistent Download Queue */}
        <BackgroundDownloadBanner
          job={scopedPrimaryJob}
          jobs={allJobs.filter(
            (j) =>
              j.status === 'running' ||
              j.status === 'queued' ||
              j.status === 'error' ||
              j.mode !== 'new'
          )}
          interruptedJobs={scopedInterruptedJobs}
          onOpenBook={onOpenBookInLibrary}
          onOpenScraper={openBookmarkletPanel}
          onStop={onStopBackgroundDownload}
          onDismiss={onDismissBackgroundJob}
          onStopJob={onStopDownloadJob}
          onDismissJob={onDismissDownloadJob}
          onResumeInterrupted={onResumeInterruptedJob}
          onDismissInterrupted={onDismissInterruptedJob}
          onShowToast={onShowToast}
        />

        {/* Completion Cards for New Scraped Books */}
        {completedNewJobs.map((finishedJob) => (
          <div
            key={`completed_${finishedJob.id}`}
            className="bg-emerald-500/12 cream:bg-[#DCFCE7] neon-green:bg-emerald-500/12 backdrop-blur-md border border-emerald-500/35 cream:border-emerald-500/45 neon-green:border-[#00E676]/40 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm"
          >
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-400 cream:text-[#15803D] neon-green:text-[#00E676] shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-[#86EFAC] cream:text-[#166534]">
                  {finishedJob.bookTitle}{' '}
                  {finishedJob.status === 'stopped'
                    ? isSecretMode
                      ? 'kısmen Özel Rafa kaydedildi'
                      : 'kısmen kütüphaneye kaydedildi'
                    : isSecretMode
                    ? 'Özel Rafa eklendi'
                    : 'kütüphaneye eklendi'}
                </div>
                <div className="text-xs text-[#86EFAC]/85 cream:text-[#166534]/90 tabular-nums">
                  {finishedJob.savedCount} bölüm {isSecretMode ? 'Özel Rafta hazır' : 'kütüphanede hazır'}
                  {finishedJob.failedCount > 0
                    ? ` · ${finishedJob.failedCount} eksik bölüm (kitap detayından yeniden denenebilir)`
                    : ''}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={exportingEpub}
                onClick={() => void handleDownloadSavedEpub(finishedJob.bookId!)}
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] disabled:opacity-50 border border-[#2A2442] text-xs font-semibold text-[#E2E8F0] inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{exportingEpub ? 'Hazırlanıyor...' : '.epub İndir'}</span>
              </button>

              <button
                type="button"
                onClick={() => onOpenBookEditor(finishedJob.bookId!)}
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-semibold text-[#E2E8F0] inline-flex items-center gap-1.5"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-[#A855F7]" />
                <span>Bölüm & Terim Editörü</span>
              </button>

              <button
                type="button"
                onClick={() => onOpenBookInLibrary(finishedJob.bookId!)}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1.5"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Okumaya Başla</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  onDismissDownloadJob
                    ? onDismissDownloadJob(finishedJob.id)
                    : onDismissBackgroundJob()
                }
                aria-label="Bildirimi kapat"
                className="min-h-[40px] min-w-[40px] rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-[#94A3B8] hover:text-[#E2E8F0] inline-flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        ))}

        {/* Discovered Novel & Links Editor */}
        {inspectResult && (
          <div className="space-y-5">
            {/* Metadata Preview & Edit */}
            <div className="bg-[#12101E]/80 backdrop-blur-md border border-[#2A2442] rounded-2xl p-4 flex flex-col sm:flex-row gap-4">
              {inspectResult.coverDataUrl && (
                <div className="w-24 aspect-[2/3] rounded-xl overflow-hidden bg-[#0D0B16] border border-[#2A2442] shrink-0 self-center sm:self-start">
                  <img
                    src={inspectResult.coverDataUrl}
                    alt={bookTitle}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
              )}

              <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label htmlFor="scrape-book-title" className="text-xs font-semibold text-[#94A3B8]">
                    Kitap Adı
                  </label>
                  <input
                    id="scrape-book-title"
                    type="text"
                    value={bookTitle}
                    onChange={(e) => setBookTitle(e.target.value)}
                    className="w-full min-h-[42px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-2 text-sm outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="scrape-book-author" className="text-xs font-semibold text-[#94A3B8]">
                    Yazar / Kaynak
                  </label>
                  <input
                    id="scrape-book-author"
                    type="text"
                    value={bookAuthor}
                    onChange={(e) => setBookAuthor(e.target.value)}
                    className="w-full min-h-[42px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-2 text-sm outline-none"
                  />
                </div>

                <div className="sm:col-span-2 flex flex-col gap-2 pt-1">
                  <label className="flex items-center gap-2.5 text-xs sm:text-sm text-[#CBD5E1] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={alsoDownloadEpub}
                      onChange={(e) => setAlsoDownloadEpub(e.target.checked)}
                      className="w-4 h-4 rounded accent-[#8B5CF6]"
                    />
                    <span>Tüm bölümler tamamlandığında .epub dosyasını cihaza da indir</span>
                  </label>

                  <label className="flex items-center gap-2.5 text-xs sm:text-sm text-[#CBD5E1] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoTranslate}
                      onChange={(e) => setAutoTranslate(e.target.checked)}
                      className="w-4 h-4 rounded accent-[#8B5CF6]"
                    />
                    <span>İndirme bitince paketli çeviriyi otomatik başlat</span>
                  </label>

                  {autoTranslate && (
                    <div className="pl-6 space-y-2">
                      <label className="flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={autoDownloadTranslatedEpub}
                          onChange={(e) => setAutoDownloadTranslatedEpub(e.target.checked)}
                          className="w-4 h-4 rounded accent-[#8B5CF6]"
                        />
                        <span>Çeviri tamamen bitince Türkçe EPUB indir</span>
                      </label>

                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <label
                            htmlFor="scrape-translation-style"
                            className="text-xs font-semibold text-[#94A3B8]"
                          >
                            Çeviri Üslubu:
                          </label>
                          <select
                            id="scrape-translation-style"
                            value={translationStyle}
                            onChange={(e) =>
                              setTranslationStyle(e.target.value as TranslationStyleId)
                            }
                            className="min-h-[36px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-1 text-xs outline-none"
                          >
                            {TRANSLATION_STYLE_PROFILES.map((profile) => (
                              <option key={profile.id} value={profile.id}>
                                {profile.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <p className="text-[11px] text-[#94A3B8] leading-snug">
                          {getTranslationStyleProfile(translationStyle).description}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Links Selection Panel */}
            <div className="bg-[#12101E]/80 backdrop-blur-md border border-[#2A2442] rounded-2xl overflow-hidden">
              <div className="p-4 border-b border-[#2A2442] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1 p-1 bg-[#09080E] border border-[#2A2442]/70 rounded-xl">
                    <button
                      type="button"
                      onClick={() => setLinkScope('chapters')}
                      className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                        linkScope === 'chapters'
                          ? 'bg-[#8B5CF6]/25 text-[#E2E8F0] border border-[#8B5CF6]/40'
                          : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
                      }`}
                    >
                      Bölüm Linkleri ({likelyCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setLinkScope('all')}
                      className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                        linkScope === 'all'
                          ? 'bg-[#8B5CF6]/25 text-[#E2E8F0] border border-[#8B5CF6]/40'
                          : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
                      }`}
                    >
                      Sayfadaki Tüm Linkler ({linksList.length})
                    </button>
                  </div>

                  <span className="text-xs text-[#94A3B8] tabular-nums">
                    {selectedUrls.size} link seçili
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[180px]">
                    <Search
                      className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={linkSearch}
                      onChange={(e) => setLinkSearch(e.target.value)}
                      placeholder="Link veya bölüm adı ara..."
                      className="w-full min-h-[38px] bg-[#09080E] text-[#E2E8F0] placeholder:text-[#64748B] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl pl-8 pr-3 py-1.5 text-xs outline-none"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={selectAllVisible}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#E2E8F0]"
                  >
                    Tümünü Seç
                  </button>

                  <button
                    type="button"
                    onClick={clearAllVisible}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#94A3B8]"
                  >
                    Temizle
                  </button>

                  <button
                    type="button"
                    onClick={reverseOrder}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#E2E8F0] inline-flex items-center gap-1.5"
                  >
                    <ArrowDownUp className="w-3.5 h-3.5 text-[#A855F7]" />
                    <span>Ters Çevir</span>
                  </button>

                  <button
                    type="button"
                    onClick={sortByChapterNumber}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#E2E8F0]"
                  >
                    1→N Sırala
                  </button>
                </div>

                {/* Quick range selection */}
                <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8]">
                  <span>Aralık seç:</span>
                  <input
                    type="number"
                    min={1}
                    value={rangeStart}
                    onChange={(e) => setRangeStart(e.target.value)}
                    aria-label="Başlangıç sırası"
                    className="w-20 min-h-[34px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-lg px-2 py-1 text-xs tabular-nums outline-none"
                  />
                  <span>-</span>
                  <input
                    type="number"
                    min={1}
                    value={rangeEnd}
                    onChange={(e) => setRangeEnd(e.target.value)}
                    aria-label="Bitiş sırası"
                    className="w-20 min-h-[34px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-lg px-2 py-1 text-xs tabular-nums outline-none"
                  />
                  <button
                    type="button"
                    onClick={applyRangeSelection}
                    className="min-h-[34px] px-3 py-1 rounded-lg bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#E2E8F0]"
                  >
                    Uygula
                  </button>
                </div>
              </div>

              <ul className="max-h-[360px] overflow-y-auto divide-y divide-[#2A2442]/60">
                {visibleLinks.length === 0 ? (
                  <li className="py-10 text-center text-sm text-[#94A3B8]">
                    Bu filtreyle eşleşen bağlantı bulunamadı.
                  </li>
                ) : (
                  <>
                    {visibleLinks.slice(0, displayLimit).map((link, idx) => {
                      const checked = selectedUrls.has(link.url);
                      return (
                        <li key={link.url}>
                          <label className="min-h-[48px] px-4 py-2.5 flex items-center gap-3 cursor-pointer hover:bg-[#1A172B]/70 transition-colors">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleSelectUrl(link.url)}
                              className="w-4 h-4 rounded accent-[#8B5CF6] shrink-0"
                            />
                            <span className="text-xs text-[#94A3B8] min-w-[34px] tabular-nums">
                              {idx + 1}
                            </span>
                            <div className="flex-1 min-w-0">
                              <div className="text-sm text-[#E2E8F0] truncate">{link.title}</div>
                              <div className="text-[11px] text-[#64748B] truncate">{link.url}</div>
                            </div>
                          </label>
                        </li>
                      );
                    })}
                    {visibleLinks.length > displayLimit && (
                      <li className="p-3 bg-[#09080E]/60 flex flex-wrap items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => setDisplayLimit((prev) => prev + 250)}
                          className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#E2E8F0]"
                        >
                          Daha Fazla Göster ({visibleLinks.length - displayLimit} kalan)
                        </button>
                        <button
                          type="button"
                          onClick={() => setDisplayLimit(visibleLinks.length)}
                          className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#94A3B8]"
                        >
                          Tümünü Listele
                        </button>
                      </li>
                    )}
                  </>
                )}
              </ul>

              <div className="p-4 border-t border-[#2A2442] bg-[#0D0B16]/90 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <span className="block text-xs text-[#94A3B8] tabular-nums">
                    Seçilen {selectedUrls.size} bağlantı arka planda indirilecek ve her bölüm
                    indikçe kütüphaneye eklenecek.
                  </span>
                  {inspectResult.usedRelay && selectedUrls.size > 40 && (
                    <span className="block text-[11px] text-[#94A3B8]">
                      Korumalı sitede dakikada ~19 bölüm hızında indirilir; siz kütüphaneden
                      inenleri okurken kalanlar arka planda yüklenmeye devam eder.
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  disabled={selectedUrls.size === 0}
                  onClick={handleStartScrape}
                  className="min-h-[44px] px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] disabled:opacity-45 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[0_0_18px_rgba(139,92,246,0.38)] transition-all whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  <span>
                    {runningJobs.length > 0
                      ? 'Sıraya / Paralel İndirmeye Ekle'
                      : 'İndirmeyi Başlat ve Kütüphaneye Ekle'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </section>
  );
}
