import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  CheckCircle2,
  DatabaseBackup,
  Download,
  Eye,
  EyeOff,
  FolderCheck,
  FolderCog,
  KeyRound,
  Loader2,
  Lock,
  Trash2,
  Upload,
  X,
  Zap
} from 'lucide-react';
import * as FenrirDB from '../services/db';
import {
  applyBackupRestoreFromFile,
  exportLibraryBackupZipBlob,
  exportProgressOnlyBackupBlob,
  inspectBackupFile,
  unlockEncryptedCredentialsEnvelope,
  type BackupStreamProgress,
  type InspectedBackupFile,
  type ProgressRestoreMode
} from '../services/libraryBackup';
import type { Book } from '../types';
import { triggerJsonDownload } from '../utils/chapterEditorUtils';
import {
  isFileSystemBackupSupported,
  pickBackupDirectoryHandle,
  SMART_BACKUP_FILENAME,
  writeVerifiedBackupToDirectory,
  type FileSystemDirectoryHandleLike
} from '../utils/folderBackup';

interface LibraryBackupModalProps {
  open: boolean;
  existingBooks: Book[];
  initialInspectedBackup?: InspectedBackupFile | null;
  onClose: () => void;
  onRestoreCompleted: () => Promise<void>;
  onShowToast: (message: string, isError?: boolean) => void;
}

type ExportMode = 'full_zip' | 'progress_only';

function formatCompactSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString('tr-TR')} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

function formatBackupDateSafe(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
}

export function LibraryBackupModal({
  open,
  existingBooks,
  initialInspectedBackup = null,
  onClose,
  onRestoreCompleted,
  onShowToast
}: LibraryBackupModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Export mode selector (Full .oblivion.zip vs Lightweight Progress & Settings .json)
  const [exportMode, setExportMode] = useState<ExportMode>('full_zip');
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<BackupStreamProgress | null>(null);

  // Smart folder backup state (File System Access API + IndexedDB saved handle)
  const fsSupported = useMemo(() => isFileSystemBackupSupported(), []);
  const [savedFolder, setSavedFolder] = useState<{
    handle: FileSystemDirectoryHandleLike;
    folderName: string;
  } | null>(null);
  const [folderRuntimeUnsupported, setFolderRuntimeUnsupported] = useState(false);

  // Encrypted API keys option (default OFF)
  const [includeEncryptedKeys, setIncludeEncryptedKeys] = useState(false);
  const [encryptionPassword, setEncryptionPassword] = useState('');
  const [encryptionPasswordConfirm, setEncryptionPasswordConfirm] = useState('');
  const [showEncryptionPassword, setShowEncryptionPassword] = useState(false);

  // Restore state
  const [parsingFile, setParsingFile] = useState(false);
  const [parseLabel, setParseLabel] = useState('');
  const [inspectedBackup, setInspectedBackup] = useState<InspectedBackupFile | null>(null);
  const [conflictStrategy, setConflictStrategy] = useState<'skip' | 'update'>('skip');
  const [progressRestoreMode, setProgressRestoreMode] =
    useState<ProgressRestoreMode>('merge_furthest');
  const [restoreKeyPassword, setRestoreKeyPassword] = useState('');
  const [showRestoreKeyPassword, setShowRestoreKeyPassword] = useState(false);
  const [unlockedKeyNotice, setUnlockedKeyNotice] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreProgress, setRestoreProgress] = useState<BackupStreamProgress | null>(null);

  const isBusy = exporting || parsingFile || restoring;

  useEffect(() => {
    if (!open) {
      setExportMode('full_zip');
      setInspectedBackup(null);
      setParsingFile(false);
      setParseLabel('');
      setConflictStrategy('skip');
      setProgressRestoreMode('merge_furthest');
      setExportProgress(null);
      setRestoreProgress(null);
      setIncludeEncryptedKeys(false);
      setEncryptionPassword('');
      setEncryptionPasswordConfirm('');
      setShowEncryptionPassword(false);
      setRestoreKeyPassword('');
      setShowRestoreKeyPassword(false);
      setUnlockedKeyNotice(null);
      return;
    }

    if (initialInspectedBackup) {
      setInspectedBackup(initialInspectedBackup);
      setConflictStrategy('skip');
      setProgressRestoreMode('merge_furthest');
      setRestoreKeyPassword('');
      setUnlockedKeyNotice(null);
    }

    if (fsSupported) {
      void FenrirDB.getBackupDirectoryHandle()
        .then((record) => {
          if (record?.handle) {
            setSavedFolder({
              handle: record.handle,
              folderName: record.folderName || record.handle.name || 'Yedek Klasörü'
            });
          } else {
            setSavedFolder(null);
          }
        })
        .catch(() => {
          setSavedFolder(null);
        });
    }
  }, [fsSupported, initialInspectedBackup, open]);

  // Escape key closes the modal when not busy
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, isBusy, onClose]);

  if (!open) return null;

  const validateEncryptionOptions = (): boolean => {
    if (!includeEncryptedKeys) return true;
    if (encryptionPassword.length < 6) {
      onShowToast('Şifreli anahtar bölümü için en az 6 karakterlik bir parola girin.', true);
      return false;
    }
    if (encryptionPassword !== encryptionPasswordConfirm) {
      onShowToast('Girilen yedekleme parolaları eşleşmiyor.', true);
      return false;
    }
    return true;
  };

  const handleSelectBackupFolder = async (): Promise<{
    handle: FileSystemDirectoryHandleLike | null;
    fallbackToDownload: boolean;
  }> => {
    try {
      const handle = await pickBackupDirectoryHandle();
      const folderName = handle.name || 'Yedek Klasörü';
      await FenrirDB.saveBackupDirectoryHandle(handle, folderName);
      setSavedFolder({ handle, folderName });
      setFolderRuntimeUnsupported(false);
      return { handle, fallbackToDownload: false };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { handle: null, fallbackToDownload: false };
      }
      if (err instanceof DOMException && err.name === 'SecurityError') {
        setFolderRuntimeUnsupported(true);
        onShowToast(
          'Tarayıcı güvenlik kısıtlaması nedeniyle klasör seçici kullanılamadı; klasik indirme modu etkinleştirildi.',
          true
        );
        return { handle: null, fallbackToDownload: true };
      }
      onShowToast(
        err instanceof Error ? err.message : 'Yedekleme klasörü seçilemedi.',
        true
      );
      return { handle: null, fallbackToDownload: false };
    }
  };

  const handleClearSavedFolder = async () => {
    try {
      await FenrirDB.clearBackupDirectoryHandle();
      setSavedFolder(null);
      onShowToast('Kayıtlı yedekleme klasörü bağlantısı kaldırıldı.');
    } catch {
      onShowToast('Klasör bağlantısı kaldırılamadı.', true);
    }
  };

  const handleProgressOnlyExport = async () => {
    if (isBusy) return;
    if (!validateEncryptionOptions()) return;

    setExporting(true);
    setExportProgress({
      done: 50,
      total: 100,
      chaptersDone: 0,
      chaptersTotal: 0,
      booksDone: existingBooks.length,
      booksTotal: existingBooks.length,
      label: 'İlerleme ve ayarlar yedeği hazırlanıyor...'
    });
    try {
      const result = await exportProgressOnlyBackupBlob({
        includeEncryptedKeys,
        encryptionPassword
      });
      triggerJsonDownload(result.blob, result.filename);
      onShowToast(
        `İlerleme ve ayarlar yedeği indirildi (${result.bookCount} kitap · ${formatCompactSize(result.blob.size)}).`
      );
    } catch (err) {
      onShowToast(
        err instanceof Error ? err.message : 'İlerleme yedeği oluşturulamadı.',
        true
      );
    } finally {
      setExporting(false);
      setExportProgress(null);
    }
  };

  const handleSmartFolderZipBackup = async () => {
    if (isBusy) return;
    if (existingBooks.length === 0) {
      onShowToast('Yedeklenecek kitap bulunamadı.', true);
      return;
    }
    if (!validateEncryptionOptions()) return;

    let targetHandle = savedFolder?.handle || null;
    let shouldFallbackToDownload = !fsSupported || folderRuntimeUnsupported;
    if (!targetHandle && fsSupported && !folderRuntimeUnsupported) {
      const selection = await handleSelectBackupFolder();
      targetHandle = selection.handle;
      if (!targetHandle) {
        if (!selection.fallbackToDownload) return;
        shouldFallbackToDownload = true;
      }
    }

    const writeToFolder = Boolean(targetHandle && fsSupported && !shouldFallbackToDownload);

    setExporting(true);
    setExportProgress({
      done: 0,
      total: Math.max(1, existingBooks.length),
      chaptersDone: 0,
      chaptersTotal: 0,
      booksDone: 0,
      booksTotal: existingBooks.length,
      label: 'Kütüphane ZIP yedeği hazırlanıyor...'
    });
    try {
      const result = await exportLibraryBackupZipBlob(
        (_done, _total, detail) => {
          if (detail) setExportProgress(detail);
        },
        {
          includeEncryptedKeys,
          encryptionPassword,
          filenameOverride: writeToFolder ? SMART_BACKUP_FILENAME : undefined
        }
      );

      if (writeToFolder && targetHandle) {
        await writeVerifiedBackupToDirectory(targetHandle, result.blob, SMART_BACKUP_FILENAME);
        onShowToast(
          `${result.bookCount} kitap (${result.chapterCount.toLocaleString('tr-TR')} bölüm · ${formatCompactSize(result.blob.size)}) "${savedFolder?.folderName || targetHandle.name}/${SMART_BACKUP_FILENAME}" üzerine yazıldı.`
        );
      } else {
        triggerJsonDownload(result.blob, result.filename);
        onShowToast(
          `${result.bookCount} kitap (${result.chapterCount.toLocaleString('tr-TR')} bölüm · ${formatCompactSize(result.blob.size)}) .oblivion.zip yedeği olarak indirildi.`
        );
      }
    } catch (err) {
      onShowToast(
        err instanceof Error ? err.message : 'Klasör yedeklemesi tamamlanamadı.',
        true
      );
    } finally {
      setExporting(false);
      setExportProgress(null);
    }
  };

  const handleDownloadZipExport = async () => {
    if (isBusy) return;
    if (existingBooks.length === 0) {
      onShowToast('Yedeklenecek kitap bulunamadı.', true);
      return;
    }
    if (!validateEncryptionOptions()) return;

    setExporting(true);
    setExportProgress({
      done: 0,
      total: Math.max(1, existingBooks.length),
      chaptersDone: 0,
      chaptersTotal: 0,
      booksDone: 0,
      booksTotal: existingBooks.length,
      label: 'Kütüphane ZIP yedeği hazırlanıyor...'
    });
    try {
      const result = await exportLibraryBackupZipBlob(
        (_done, _total, detail) => {
          if (detail) setExportProgress(detail);
        },
        {
          includeEncryptedKeys,
          encryptionPassword
        }
      );
      triggerJsonDownload(result.blob, result.filename);
      onShowToast(
        `${result.bookCount} kitap (${result.chapterCount.toLocaleString('tr-TR')} bölüm · ${formatCompactSize(result.blob.size)}) .oblivion.zip yedeği olarak indirildi.`
      );
    } catch (err) {
      onShowToast(
        err instanceof Error ? err.message : 'ZIP yedek dosyası oluşturulamadı.',
        true
      );
    } finally {
      setExporting(false);
      setExportProgress(null);
    }
  };

  const handleFileSelected = async (file: File) => {
    setParsingFile(true);
    setParseLabel('Yedek dosyası inceleniyor...');
    setInspectedBackup(null);
    try {
      const inspected = await inspectBackupFile(file, existingBooks, (label) => {
        setParseLabel(label);
      });
      setInspectedBackup(inspected);
      setConflictStrategy('skip');
      setProgressRestoreMode('merge_furthest');
      setRestoreKeyPassword('');
      setUnlockedKeyNotice(null);
    } catch (err) {
      onShowToast(
        err instanceof Error ? err.message : 'Yedek dosyası okunamadı.',
        true
      );
    } finally {
      setParsingFile(false);
      setParseLabel('');
    }
  };

  const handleUnlockCredentials = async () => {
    if (!inspectedBackup?.encryptedCredentials) return;
    try {
      const unlocked = await unlockEncryptedCredentialsEnvelope(
        inspectedBackup.encryptedCredentials,
        restoreKeyPassword
      );
      const summaryParts: string[] = [];
      if (unlocked.restoredPin) summaryParts.push('erişim anahtarı oturuma yüklendi');
      if (unlocked.restoredKeyCount > 0) {
        summaryParts.push(`${unlocked.restoredKeyCount} anahtar doğrulandı`);
      }
      if (unlocked.poolLabelCount > 0) {
        summaryParts.push(`${unlocked.poolLabelCount} havuz kaydı doğrulandı`);
      }
      setUnlockedKeyNotice(
        summaryParts.length > 0
          ? `Şifreli bölüm açıldı: ${summaryParts.join(', ')}.`
          : 'Şifreli anahtar bölümü doğrulandı.'
      );
    } catch (err) {
      onShowToast(
        err instanceof Error ? err.message : 'Şifreli anahtar bölümü açılamadı.',
        true
      );
    }
  };

  const handleStartRestore = async () => {
    if (!inspectedBackup || restoring) return;

    if (inspectedBackup.encryptedCredentials && restoreKeyPassword.trim() && !unlockedKeyNotice) {
      try {
        await unlockEncryptedCredentialsEnvelope(
          inspectedBackup.encryptedCredentials,
          restoreKeyPassword
        );
      } catch (err) {
        onShowToast(
          err instanceof Error ? err.message : 'Şifreli anahtar parolası doğrulanamadı.',
          true
        );
        return;
      }
    }

    setRestoring(true);
    setRestoreProgress({
      done: 0,
      total: Math.max(1, inspectedBackup.totalChapters || inspectedBackup.totalBooks || 1),
      chaptersDone: 0,
      chaptersTotal: inspectedBackup.totalChapters,
      booksDone: 0,
      booksTotal: inspectedBackup.totalBooks,
      label:
        inspectedBackup.kind === 'quick-progress'
          ? 'İlerleme ve ayarlar geri yükleniyor...'
          : inspectedBackup.kind === 'oblivion-zip'
          ? 'ZIP yedeği kitap kitap geri yükleniyor...'
          : 'Yedek geri yükleniyor...'
    });
    try {
      const summary = await applyBackupRestoreFromFile(
        inspectedBackup,
        existingBooks,
        conflictStrategy,
        (prog) => setRestoreProgress(prog),
        progressRestoreMode
      );
      await onRestoreCompleted();

      const parts: string[] = [];
      if (summary.kind === 'quick-progress') {
        if (summary.updatedCount > 0) {
          parts.push(`${summary.updatedCount} kitabın okuma ilerlemesi güncellendi`);
        }
        if (summary.skippedCount > 0) {
          parts.push(`${summary.skippedCount} kitap bu cihazda bulunamadığı için atlandı`);
        }
      } else {
        if (summary.addedCount > 0) parts.push(`${summary.addedCount} yeni kitap eklendi`);
        if (summary.updatedCount > 0) parts.push(`${summary.updatedCount} kitap güncellendi`);
        if (summary.skippedCount > 0) parts.push(`${summary.skippedCount} mevcut kitap korundu`);
        if (summary.restoredChaptersCount > 0) {
          parts.push(`${summary.restoredChaptersCount.toLocaleString('tr-TR')} bölüm yazıldı`);
        }
      }
      if (summary.restoredStatsDays > 0) {
        parts.push(`${summary.restoredStatsDays} günlük okuma istatistiği geri yüklendi`);
      }
      if (summary.restoredGlossaryBooks > 0) {
        parts.push(`${summary.restoredGlossaryBooks} terim sözlüğü geri yüklendi`);
      }
      if (summary.restoredSettings) {
        parts.push('uygulama ayarları uygulandı');
      }

      onShowToast(parts.join(', ') || 'Geri yükleme tamamlandı.');
      setInspectedBackup(null);
      onClose();
    } catch (err) {
      onShowToast(
        err instanceof Error ? err.message : 'Yedek geri yüklenemedi.',
        true
      );
    } finally {
      setRestoring(false);
      setRestoreProgress(null);
    }
  };

  const canUseFolderOverwrite = fsSupported && !folderRuntimeUnsupported;

  const exportPct =
    exportProgress && exportProgress.total > 0
      ? Math.min(100, Math.round((exportProgress.done / exportProgress.total) * 100))
      : 0;
  const restorePct =
    restoreProgress && restoreProgress.total > 0
      ? Math.min(100, Math.round((restoreProgress.done / restoreProgress.total) * 100))
      : 0;

  const formattedBackupDate = formatBackupDateSafe(inspectedBackup?.exportedAt);
  const matchedQuickCount = inspectedBackup?.matchedQuickBookCount ?? 0;
  const unmatchedQuickCount =
    inspectedBackup?.unmatchedQuickBookCount ??
    Math.max(0, (inspectedBackup?.totalBooks ?? 0) - matchedQuickCount);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 cream:bg-[#241E1A]/45 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Kütüphane Yedekleme ve Geri Yükleme"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isBusy) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-lg bg-[#12101E]/96 cream:bg-[#FBF7F0] neon-green:bg-[#0B120F] backdrop-blur-xl border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 rounded-2xl overflow-hidden shadow-[0_16px_48px_rgba(0,0,0,0.7)] cream:shadow-[0_18px_48px_rgba(36,30,26,0.18)] neon-green:shadow-[0_18px_52px_rgba(0,0,0,0.82)] flex flex-col max-h-[90dvh]">
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <DatabaseBackup
              className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
              aria-hidden="true"
            />
            <h2 className="font-brand-gothic text-sm sm:text-base font-bold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate">
              Yedekle / Geri Yükle
            </h2>
          </div>

          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            aria-label="Kapat"
            className="w-9 h-9 rounded-full hover:bg-[#1A172B] cream:hover:bg-[#EFE7D9] neon-green:hover:bg-[#13201A] disabled:opacity-40 text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#6B6056] cream:hover:text-[#241E1A] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC] flex items-center justify-center shrink-0 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          {/* EXPORT SECTION — 2-Option Mode Selector */}
          <div className="p-4 rounded-xl bg-[#0D0B16]/90 cream:bg-[#F3EDE2] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/22 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                Yedek Oluştur
              </h3>
              <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded bg-[#8B5CF6]/15 cream:bg-[#7C3AED]/12 neon-green:bg-[#00E676]/15 border border-[#8B5CF6]/35 cream:border-[#7C3AED]/30 neon-green:border-[#00E676]/30 text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676] shrink-0">
                {exportMode === 'full_zip' ? '.oblivion.zip' : '.json (<200 KB)'}
              </span>
            </div>

            {/* Mode Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5" role="radiogroup" aria-label="Yedekleme türü">
              <button
                type="button"
                role="radio"
                aria-checked={exportMode === 'full_zip'}
                disabled={isBusy}
                onClick={() => setExportMode('full_zip')}
                className={`text-left p-3 rounded-xl border transition-all disabled:opacity-50 ${
                  exportMode === 'full_zip'
                    ? 'bg-[#8B5CF6]/15 cream:bg-[#7C3AED]/10 neon-green:bg-[#00E676]/14 border-[#8B5CF6] cream:border-[#7C3AED] neon-green:border-[#00E676] shadow-[0_0_16px_rgba(139,92,246,0.2)] cream:shadow-none neon-green:shadow-[0_0_14px_rgba(0,230,118,0.18)]'
                    : 'bg-[#12101E] hover:bg-[#181528] cream:bg-[#FDFBF7] cream:hover:bg-[#EFE7D9]/70 neon-green:bg-[#0A110E] neon-green:hover:bg-[#111E18] border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                  <Archive
                    className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                    aria-hidden="true"
                  />
                  <span>Tam Kütüphane (.oblivion.zip)</span>
                </div>
                <p className="mt-1 text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] leading-snug">
                  Tüm kitaplar, bölümler, görseller, orijinaller, ilerleme ve ayarlar (sıkıştırılmış,
                  düşük RAM)
                </p>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={exportMode === 'progress_only'}
                disabled={isBusy}
                onClick={() => setExportMode('progress_only')}
                className={`text-left p-3 rounded-xl border transition-all disabled:opacity-50 ${
                  exportMode === 'progress_only'
                    ? 'bg-[#8B5CF6]/15 cream:bg-[#7C3AED]/10 neon-green:bg-[#00E676]/14 border-[#8B5CF6] cream:border-[#7C3AED] neon-green:border-[#00E676] shadow-[0_0_16px_rgba(139,92,246,0.2)] cream:shadow-none neon-green:shadow-[0_0_14px_rgba(0,230,118,0.18)]'
                    : 'bg-[#12101E] hover:bg-[#181528] cream:bg-[#FDFBF7] cream:hover:bg-[#EFE7D9]/70 neon-green:bg-[#0A110E] neon-green:hover:bg-[#111E18] border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                  <Zap
                    className="w-3.5 h-3.5 text-amber-400 cream:text-amber-600 neon-green:text-[#00E676] shrink-0"
                    aria-hidden="true"
                  />
                  <span>Sadece İlerleme &amp; Ayarlar (.json)</span>
                </div>
                <p className="mt-1 text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] leading-snug">
                  Çok hafif (&lt;200 KB) · Okuma yerleri, yer imleri, notlar, puanlar, istatistikler
                  ve ayarlar
                </p>
              </button>
            </div>

            {/* Smart Folder Status Card (only shown in Full Library .oblivion.zip mode) */}
            {exportMode === 'full_zip' &&
              (canUseFolderOverwrite ? (
                <div className="p-3 rounded-xl bg-[#12101E] cream:bg-[#FDFBF7] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <FolderCheck
                        className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate">
                          {savedFolder
                            ? `Hedef Klasör: ${savedFolder.folderName}`
                            : 'Akıllı Klasör Yedekleme (Tek Dosya Üzerine Yaz)'}
                        </div>
                        <div className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] truncate">
                          {savedFolder
                            ? `Her yedekte "${SMART_BACKUP_FILENAME}" doğrulanarak güncellenir`
                            : `İlk seçimden sonra "${SMART_BACKUP_FILENAME}" dosyası üzerine yazar`}
                        </div>
                      </div>
                    </div>

                    {savedFolder && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleSelectBackupFolder()}
                          title="Klasörü Değiştir"
                          aria-label="Klasörü Değiştir"
                          className="w-8 h-8 rounded-lg bg-[#1A172B] hover:bg-[#231F3A] cream:bg-[#FFFFFF] cream:hover:bg-[#EFE7D9] neon-green:bg-[#13201A] neon-green:hover:bg-[#1A2B23] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 text-[#CBD5E1] cream:text-[#241E1A] neon-green:text-[#E8F3EC] flex items-center justify-center transition-colors"
                        >
                          <FolderCog className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleClearSavedFolder()}
                          title="Klasör Bağlantısını Kaldır"
                          aria-label="Klasör Bağlantısını Kaldır"
                          className="w-8 h-8 rounded-lg bg-[#1A172B] hover:bg-red-500/20 cream:bg-[#FFFFFF] cream:hover:bg-red-500/12 neon-green:bg-[#13201A] neon-green:hover:bg-red-500/20 border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 text-[#94A3B8] hover:text-red-300 cream:text-[#6B6056] cream:hover:text-red-600 neon-green:text-[#8AA696] neon-green:hover:text-red-300 flex items-center justify-center transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="px-3 py-2 rounded-xl bg-[#12101E] cream:bg-[#FDFBF7] neon-green:bg-[#0A110E] border border-[#2A2442]/80 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                  Bu cihaz/tarayıcı doğrudan klasör üzerine yazmayı desteklemiyor; yedekler klasik
                  indirme yöntemiyle kaydedilir.
                </div>
              ))}

            {/* Encrypted API Keys Toggle (Default OFF — works for both modes) */}
            <div className="p-3 rounded-xl bg-[#12101E] cream:bg-[#FDFBF7] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 space-y-2.5">
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeEncryptedKeys}
                  disabled={isBusy}
                  onChange={(e) => {
                    setIncludeEncryptedKeys(e.target.checked);
                    if (!e.target.checked) {
                      setEncryptionPassword('');
                      setEncryptionPasswordConfirm('');
                    }
                  }}
                  className="mt-0.5 w-4 h-4 accent-[#8B5CF6] cream:accent-[#7C3AED] neon-green:accent-[#00E676] rounded shrink-0"
                />
                <div className="space-y-0.5 text-xs">
                  <div className="font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] inline-flex items-center gap-1.5">
                    <KeyRound
                      className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                      aria-hidden="true"
                    />
                    <span>API anahtarlarını şifreli olarak dahil et (PBKDF2 + AES-GCM parola korumalı)</span>
                  </div>
                  <p className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] leading-snug">
                    Varsayılan olarak kapalıdır. Açıldığında yalnızca belirlediğiniz parola ile
                    şifrelenmiş oturum erişim anahtarı ve kasa bilgileri yedeğe eklenir.
                  </p>
                </div>
              </label>

              {includeEncryptedKeys && (
                <div className="space-y-2 pt-1">
                  <div className="relative">
                    <input
                      type={showEncryptionPassword ? 'text' : 'password'}
                      value={encryptionPassword}
                      onChange={(e) => setEncryptionPassword(e.target.value)}
                      placeholder="Şifreleme parolası (en az 6 karakter)"
                      autoComplete="new-password"
                      className="w-full min-h-[38px] pl-3 pr-9 rounded-lg bg-[#09080E] cream:bg-[#FFFFFF] neon-green:bg-[#070C0A] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] focus:outline-none text-xs text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] placeholder-[#64748B] cream:placeholder-[#9A8D7E] neon-green:placeholder-[#5D7A6B]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowEncryptionPassword((v) => !v)}
                      aria-label={showEncryptionPassword ? 'Parolayı Gizle' : 'Parolayı Göster'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#6B6056] cream:hover:text-[#241E1A] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC]"
                    >
                      {showEncryptionPassword ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>

                  <input
                    type={showEncryptionPassword ? 'text' : 'password'}
                    value={encryptionPasswordConfirm}
                    onChange={(e) => setEncryptionPasswordConfirm(e.target.value)}
                    placeholder="Parolayı tekrar girin"
                    autoComplete="new-password"
                    className="w-full min-h-[38px] px-3 rounded-lg bg-[#09080E] cream:bg-[#FFFFFF] neon-green:bg-[#070C0A] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] focus:outline-none text-xs text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] placeholder-[#64748B] cream:placeholder-[#9A8D7E] neon-green:placeholder-[#5D7A6B]"
                  />
                </div>
              )}
            </div>

            {/* Export Progress Bar */}
            {exporting && exportProgress && (
              <div className="p-2.5 rounded-xl bg-[#12101E] cream:bg-[#FDFBF7] neon-green:bg-[#0A110E] border border-[#8B5CF6]/35 cream:border-[#7C3AED]/30 neon-green:border-[#00E676]/30 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] tabular-nums">
                  <span className="truncate">{exportProgress.label}</span>
                  <span className="text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676] shrink-0">
                    %{exportPct}
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-[#09080E] cream:bg-[#E7DEC8] neon-green:bg-[#070C0A] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] neon-green:from-[#00E676] neon-green:to-[#2DD4BF] transition-all duration-150"
                    style={{ width: `${Math.max(4, exportPct)}%` }}
                  />
                </div>
              </div>
            )}

            {/* Export Action Buttons */}
            {exportMode === 'progress_only' ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleProgressOnlyExport()}
                className="min-h-[44px] w-full px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] cream:from-[#7C3AED] cream:to-[#8B5CF6] cream:hover:from-[#6D28D9] cream:hover:to-[#7C3AED] neon-green:from-[#00E676] neon-green:to-[#2DD4BF] neon-green:hover:from-[#2DD4BF] neon-green:hover:to-[#00E676] disabled:opacity-45 text-white neon-green:text-[#04130B] text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[0_0_18px_rgba(139,92,246,0.35)] cream:shadow-[0_4px_14px_rgba(124,58,237,0.25)] neon-green:shadow-[0_0_18px_rgba(0,230,118,0.32)] transition-all"
              >
                {exporting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    <span>Hazırlanıyor...</span>
                  </>
                ) : (
                  <>
                    <Zap className="w-4 h-4 shrink-0" />
                    <span>İlerleme &amp; Ayarları İndir ({existingBooks.length} kitap · .json)</span>
                  </>
                )}
              </button>
            ) : canUseFolderOverwrite ? (
              <div className="flex flex-col sm:flex-row gap-2">
                <button
                  type="button"
                  disabled={isBusy || existingBooks.length === 0}
                  onClick={() => void handleSmartFolderZipBackup()}
                  className="min-h-[44px] flex-1 px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] cream:from-[#7C3AED] cream:to-[#8B5CF6] cream:hover:from-[#6D28D9] cream:hover:to-[#7C3AED] neon-green:from-[#00E676] neon-green:to-[#2DD4BF] neon-green:hover:from-[#2DD4BF] neon-green:hover:to-[#00E676] disabled:opacity-45 text-white neon-green:text-[#04130B] text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[0_0_18px_rgba(139,92,246,0.35)] cream:shadow-[0_4px_14px_rgba(124,58,237,0.25)] neon-green:shadow-[0_0_18px_rgba(0,230,118,0.32)] transition-all"
                >
                  {exporting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                      <span className="truncate">
                        {exportProgress?.label || 'Yedekleniyor...'}
                      </span>
                    </>
                  ) : (
                    <>
                      <FolderCheck className="w-4 h-4 shrink-0" />
                      <span>
                        {savedFolder
                          ? `Klasöre Yaz (${existingBooks.length} kitap)`
                          : 'Klasör Seç ve Yedekle'}
                      </span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={isBusy || existingBooks.length === 0}
                  onClick={() => void handleDownloadZipExport()}
                  className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] cream:bg-[#FFFFFF] cream:hover:bg-[#EFE7D9] neon-green:bg-[#13201A] neon-green:hover:bg-[#1A2B23] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 disabled:opacity-45 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors shrink-0"
                >
                  <Download className="w-4 h-4 text-[#C4B5FD] cream:text-[#7C3AED] neon-green:text-[#00E676]" />
                  <span>İndir (.oblivion.zip)</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={isBusy || existingBooks.length === 0}
                onClick={() => void handleDownloadZipExport()}
                className="min-h-[44px] w-full px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] cream:from-[#7C3AED] cream:to-[#8B5CF6] cream:hover:from-[#6D28D9] cream:hover:to-[#7C3AED] neon-green:from-[#00E676] neon-green:to-[#2DD4BF] neon-green:hover:from-[#2DD4BF] neon-green:hover:to-[#00E676] disabled:opacity-45 text-white neon-green:text-[#04130B] text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[0_0_18px_rgba(139,92,246,0.35)] cream:shadow-[0_4px_14px_rgba(124,58,237,0.25)] neon-green:shadow-[0_0_18px_rgba(0,230,118,0.32)] transition-all"
              >
                {exporting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    <span className="truncate">
                      {exportProgress?.label || 'Hazırlanıyor...'}
                    </span>
                  </>
                ) : (
                  <>
                    <Download className="w-4 h-4 shrink-0" />
                    <span>
                      Tam Yedeği İndir ({existingBooks.length} kitap · .oblivion.zip)
                    </span>
                  </>
                )}
              </button>
            )}
          </div>

          {/* RESTORE SECTION */}
          <div className="p-4 rounded-xl bg-[#0D0B16]/90 cream:bg-[#F3EDE2] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/22 space-y-3">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                Yedekten Geri Yükle
              </h3>
              <p className="text-xs text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] leading-relaxed">
                Yeni{' '}
                <span className="font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                  .oblivion.zip
                </span>{' '}
                arşivlerini,{' '}
                <span className="font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                  İlerleme &amp; Ayarlar (.json)
                </span>{' '}
                yedeklerini ve eski{' '}
                <span className="font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                  .json / .gz
                </span>{' '}
                yedeklerini otomatik tanır ve geri yükler.
              </p>
            </div>

            {parsingFile ? (
              <div className="p-3.5 rounded-xl bg-[#12101E] cream:bg-[#FDFBF7] neon-green:bg-[#0A110E] border border-[#8B5CF6]/35 cream:border-[#7C3AED]/30 neon-green:border-[#00E676]/30 flex items-center gap-2.5 text-xs text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                <Loader2 className="w-4 h-4 animate-spin text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0" />
                <span className="truncate">{parseLabel || 'Yedek dosyası inceleniyor...'}</span>
              </div>
            ) : !inspectedBackup ? (
              <>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[44px] w-full px-4 py-2.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] cream:bg-[#FFFFFF] cream:hover:bg-[#EFE7D9] neon-green:bg-[#13201A] neon-green:hover:bg-[#1A2B23] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 disabled:opacity-45 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <Upload className="w-4 h-4 text-emerald-400 cream:text-[#7C3AED] neon-green:text-[#00E676]" />
                  <span>Yedek Dosyası Seç (.oblivion.zip / .json)</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".zip,.json,.gz,.ndjson,.jsonl,application/zip,application/json,application/gzip,application/x-gzip"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleFileSelected(file);
                    e.target.value = '';
                  }}
                />
              </>
            ) : (
              <div className="space-y-3 pt-1">
                {/* Adaptive Preview Card */}
                <div className="p-3 rounded-xl bg-[#12101E] cream:bg-[#FDFBF7] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    {inspectedBackup.kind === 'quick-progress' ? (
                      <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-amber-500/15 cream:bg-amber-600/12 neon-green:bg-[#00E676]/15 border border-amber-400/35 cream:border-amber-600/30 neon-green:border-[#00E676]/35 font-semibold text-amber-300 cream:text-amber-800 neon-green:text-[#00E676]">
                        <Zap className="w-3.5 h-3.5 shrink-0" />
                        <span>Hafif İlerleme &amp; Ayarlar Yedeği</span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 font-semibold text-emerald-300 cream:text-emerald-700 neon-green:text-[#00E676]">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>
                          {inspectedBackup.kind === 'oblivion-zip'
                            ? inspectedBackup.isSingleBookZip
                              ? 'Tek Kitap Yedeği (.oblivion-book.zip)'
                              : 'Tam Kütüphane ZIP Yedeği (.oblivion.zip)'
                            : inspectedBackup.kind === 'ndjson-stream'
                            ? inspectedBackup.isGzip
                              ? 'Akışlı Gzip Yedek (.oblivion.gz)'
                              : 'Akışlı NDJSON Yedek'
                            : 'Klasik JSON Kütüphane Yedeği'}
                        </span>
                      </div>
                    )}
                    <span className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] tabular-nums shrink-0">
                      {formatCompactSize(inspectedBackup.fileSizeBytes)}
                      {formattedBackupDate ? ` · ${formattedBackupDate}` : ''}
                    </span>
                  </div>

                  {inspectedBackup.kind === 'quick-progress' ? (
                    <>
                      <div className="text-[#CBD5E1] cream:text-[#241E1A] neon-green:text-[#E8F3EC] tabular-nums font-medium">
                        {matchedQuickCount} kitap kütüphanenizle eşleşti · {unmatchedQuickCount}{' '}
                        kitap bu cihazda bulunamadı (atlanacak)
                      </div>
                      <div className="text-[11px] text-emerald-300/90 cream:text-emerald-700 neon-green:text-[#2DD4BF]">
                        Hiçbir kitabınız silinmez ve bölüm metinlerine kesinlikle dokunulmaz.
                      </div>
                    </>
                  ) : inspectedBackup.largeLegacyJsonWarning ? (
                    <div className="p-2.5 rounded-lg bg-amber-500/12 border border-amber-500/35 text-amber-200 cream:text-amber-800 neon-green:text-amber-200 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                      <div className="space-y-1 text-[11px] leading-snug">
                        <div className="font-semibold">
                          Büyük Eski Tip JSON Yedeği ({formatCompactSize(inspectedBackup.fileSizeBytes)})
                        </div>
                        <p>
                          Bu eski tek parça .json yedeği 60 MB&apos;tan büyük olduğu için mobil
                          cihazlarda geçici olarak yüksek RAM kullanabilir. Geri yükleme bölümleri
                          küçük parçalar halinde yazacaktır; işlem sonrası yeni{' '}
                          <strong>.oblivion.zip</strong> biçiminde yedek almanız önerilir.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <>
                      {inspectedBackup.isSingleBookZip && inspectedBackup.singleBookTitle && (
                        <div className="font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate">
                          {inspectedBackup.singleBookTitle}
                        </div>
                      )}
                      <div className="text-[#CBD5E1] cream:text-[#241E1A] neon-green:text-[#E8F3EC] tabular-nums">
                        Toplam {inspectedBackup.totalBooks} kitap ·{' '}
                        {inspectedBackup.totalChapters.toLocaleString('tr-TR')} bölüm
                      </div>
                      <div className="text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] tabular-nums">
                        {inspectedBackup.newBookCount} yeni kitap ·{' '}
                        {inspectedBackup.conflictBookCount} mevcut kitapla eşleşiyor
                      </div>
                    </>
                  )}

                  {(inspectedBackup.statsDaysCount > 0 ||
                    inspectedBackup.glossaryBookCount > 0 ||
                    inspectedBackup.hasUiSettings) && (
                    <div className="text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#2DD4BF] tabular-nums">
                      {[
                        inspectedBackup.statsDaysCount > 0
                          ? `Okuma istatistikleri: ${inspectedBackup.statsDaysCount} gün`
                          : null,
                        inspectedBackup.glossaryBookCount > 0
                          ? `Otomatik sözlük: ${inspectedBackup.glossaryBookCount} kitap`
                          : null,
                        inspectedBackup.hasUiSettings ? 'Tema & tipografi ayarları dahil' : null
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  )}
                </div>

                {/* Encrypted Credentials Unlock Section */}
                {inspectedBackup.encryptedCredentials && (
                  <div className="p-3 rounded-xl bg-[#12101E] cream:bg-[#FDFBF7] neon-green:bg-[#0A110E] border border-[#8B5CF6]/40 cream:border-[#7C3AED]/35 neon-green:border-[#00E676]/35 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676]">
                      <Lock className="w-3.5 h-3.5 shrink-0" />
                      <span>Şifreli Anahtar Bölümü Bulundu (PBKDF2 + AES-GCM)</span>
                    </div>
                    {unlockedKeyNotice ? (
                      <div className="text-[11px] text-emerald-300 cream:text-emerald-700 neon-green:text-[#00E676]">
                        {unlockedKeyNotice}
                      </div>
                    ) : (
                      <>
                        <p className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                          Anahtarları da geri yüklemek için yedekleme parolasını girin (yalnızca
                          verileri yüklemek için boş bırakabilirsiniz).
                        </p>
                        <div className="flex items-center gap-2">
                          <div className="relative flex-1">
                            <input
                              type={showRestoreKeyPassword ? 'text' : 'password'}
                              value={restoreKeyPassword}
                              onChange={(e) => setRestoreKeyPassword(e.target.value)}
                              placeholder="Yedek parolası"
                              autoComplete="current-password"
                              className="w-full min-h-[36px] pl-3 pr-8 rounded-lg bg-[#09080E] cream:bg-[#FFFFFF] neon-green:bg-[#070C0A] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] focus:outline-none text-xs text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] placeholder-[#64748B] cream:placeholder-[#9A8D7E] neon-green:placeholder-[#5D7A6B]"
                            />
                            <button
                              type="button"
                              onClick={() => setShowRestoreKeyPassword((v) => !v)}
                              aria-label={
                                showRestoreKeyPassword ? 'Parolayı Gizle' : 'Parolayı Göster'
                              }
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#6B6056] cream:hover:text-[#241E1A] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC]"
                            >
                              {showRestoreKeyPassword ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                          <button
                            type="button"
                            disabled={!restoreKeyPassword.trim()}
                            onClick={() => void handleUnlockCredentials()}
                            className="min-h-[36px] px-3 rounded-lg bg-[#8B5CF6]/20 hover:bg-[#8B5CF6]/30 cream:bg-[#7C3AED]/14 cream:hover:bg-[#7C3AED]/22 neon-green:bg-[#00E676]/16 neon-green:hover:bg-[#00E676]/24 border border-[#8B5CF6]/45 cream:border-[#7C3AED]/40 neon-green:border-[#00E676]/40 disabled:opacity-45 text-xs font-semibold text-[#E2E8F0] cream:text-[#5B21B6] neon-green:text-[#00E676]"
                          >
                            Kilidi Aç
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* Progress-Only Restore Mode Selector */}
                {inspectedBackup.kind === 'quick-progress' && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                      Eşleşen kitaplar nasıl güncellensin?
                    </div>

                    <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#12101E] cream:bg-[#FDFBF7] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 cursor-pointer">
                      <input
                        type="radio"
                        name="progress-restore-mode"
                        checked={progressRestoreMode === 'merge_furthest'}
                        onChange={() => setProgressRestoreMode('merge_furthest')}
                        className="mt-0.5 accent-[#8B5CF6] cream:accent-[#7C3AED] neon-green:accent-[#00E676]"
                      />
                      <div className="text-xs space-y-0.5">
                        <div className="font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] flex items-center gap-1.5 flex-wrap">
                          <span>Akıllı Birleştir — Daha ileri konumu koru</span>
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/15 cream:bg-emerald-600/12 neon-green:bg-[#00E676]/15 text-emerald-300 cream:text-emerald-700 neon-green:text-[#00E676]">
                            Önerilen
                          </span>
                        </div>
                        <div className="text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                          Hangi cihazda daha ilerideyseniz o konum korunur; okundu listesi, yer
                          imleri ve terim sözlükleri birleştirilir, boş not ve puanlar doldurulur.
                        </div>
                      </div>
                    </label>

                    <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#12101E] cream:bg-[#FDFBF7] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 cursor-pointer">
                      <input
                        type="radio"
                        name="progress-restore-mode"
                        checked={progressRestoreMode === 'overwrite_matched'}
                        onChange={() => setProgressRestoreMode('overwrite_matched')}
                        className="mt-0.5 accent-[#8B5CF6] cream:accent-[#7C3AED] neon-green:accent-[#00E676]"
                      />
                      <div className="text-xs space-y-0.5">
                        <div className="font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                          Yedekteki konum ve notları uygula
                        </div>
                        <div className="text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                          Eşleşen kitapların okuma konumu, not, puan, raf durumu, yer imleri ve
                          sözlüğü yedektekiyle değiştirilir.
                        </div>
                      </div>
                    </label>
                  </div>
                )}

                {/* Full Backup Conflict Strategy Selector */}
                {inspectedBackup.kind !== 'quick-progress' &&
                  (inspectedBackup.conflictBookCount > 0 ||
                    inspectedBackup.largeLegacyJsonWarning) && (
                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300 cream:text-amber-700 neon-green:text-amber-300">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {inspectedBackup.conflictBookCount > 0
                            ? `Aynı kitap kütüphanede zaten var (${inspectedBackup.conflictBookCount} kitap):`
                            : 'Mevcut kitaplarla çakışma durumunda ne yapılsın?'}
                        </span>
                      </div>

                      <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#12101E] cream:bg-[#FDFBF7] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 cursor-pointer">
                        <input
                          type="radio"
                          name="backup-conflict"
                          checked={conflictStrategy === 'skip'}
                          onChange={() => setConflictStrategy('skip')}
                          className="mt-0.5 accent-[#8B5CF6] cream:accent-[#7C3AED] neon-green:accent-[#00E676]"
                        />
                        <div className="text-xs space-y-0.5">
                          <div className="font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                            Mevcut kitapları koru, sadece yenileri ekle
                          </div>
                          <div className="text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                            Şu an kütüphanede olan kitaplara dokunulmaz, sadece eksik kitaplar geri
                            yüklenir.
                          </div>
                        </div>
                      </label>

                      <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#12101E] cream:bg-[#FDFBF7] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 cursor-pointer">
                        <input
                          type="radio"
                          name="backup-conflict"
                          checked={conflictStrategy === 'update'}
                          onChange={() => setConflictStrategy('update')}
                          className="mt-0.5 accent-[#8B5CF6] cream:accent-[#7C3AED] neon-green:accent-[#00E676]"
                        />
                        <div className="text-xs space-y-0.5">
                          <div className="font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                            Aynı kitapları yedektekiyle güncelle
                          </div>
                          <div className="text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                            Eşleşen kitapların bölümleri ve notları yedektekiyle güncellenir; mevcut
                            okuma ilerlemeniz korunur.
                          </div>
                        </div>
                      </label>
                    </div>
                  )}

                {/* Restore Progress Bar */}
                {restoring && restoreProgress && (
                  <div className="p-2.5 rounded-xl bg-[#12101E] cream:bg-[#FDFBF7] neon-green:bg-[#0A110E] border border-emerald-500/35 neon-green:border-[#00E676]/35 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] tabular-nums">
                      <span className="truncate">{restoreProgress.label}</span>
                      <span className="text-emerald-300 cream:text-emerald-700 neon-green:text-[#00E676] shrink-0">
                        %{restorePct}
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-[#09080E] cream:bg-[#E7DEC8] neon-green:bg-[#070C0A] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-emerald-500 neon-green:bg-[#00E676] transition-all duration-150"
                        style={{ width: `${Math.max(4, restorePct)}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* Restore Action Buttons */}
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={restoring}
                    onClick={() => setInspectedBackup(null)}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] cream:bg-[#FFFFFF] cream:hover:bg-[#EFE7D9] neon-green:bg-[#13201A] neon-green:hover:bg-[#1A2B23] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 text-xs sm:text-sm font-medium text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] transition-colors"
                  >
                    İptal
                  </button>
                  <button
                    type="button"
                    disabled={restoring}
                    onClick={() => void handleStartRestore()}
                    className="min-h-[42px] flex-1 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 neon-green:bg-[#00E676] neon-green:hover:bg-[#2DD4BF] disabled:opacity-50 text-white neon-green:text-[#04130B] text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                  >
                    {restoring ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                        <span className="truncate">
                          {restoreProgress?.label || 'Geri yükleniyor...'}
                        </span>
                      </>
                    ) : (
                      <span>
                        {inspectedBackup.kind === 'quick-progress'
                          ? 'İlerleme ve Ayarları Geri Yükle'
                          : 'Yedekten Geri Yüklemeyi Başlat'}
                      </span>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
