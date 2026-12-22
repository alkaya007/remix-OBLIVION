import type { BackgroundDownloadJob } from './backgroundScraper';

const DOWNLOAD_NOTIFICATION_KEY = 'oblivion_download_notifications';
export const DOWNLOAD_NOTIFICATION_TAG = 'oblivion-download-progress';

export function isDownloadNotificationSupported(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      'Notification' in window &&
      'serviceWorker' in navigator
    );
  } catch {
    return false;
  }
}

export function getDownloadNotificationPermission(): NotificationPermission | 'unsupported' {
  if (!isDownloadNotificationSupported()) return 'unsupported';
  try {
    return Notification.permission;
  } catch {
    return 'unsupported';
  }
}

export function isDownloadNotificationsEnabled(): boolean {
  if (!isDownloadNotificationSupported()) return false;
  try {
    const saved = localStorage.getItem(DOWNLOAD_NOTIFICATION_KEY);
    return saved === 'true' && Notification.permission === 'granted';
  } catch {
    return false;
  }
}

export function setDownloadNotificationsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(DOWNLOAD_NOTIFICATION_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
  if (!enabled) {
    void closeDownloadNotification();
  }
}

export async function requestDownloadNotificationsEnable(): Promise<{
  enabled: boolean;
  permission: NotificationPermission | 'unsupported';
}> {
  if (!isDownloadNotificationSupported()) {
    return { enabled: false, permission: 'unsupported' };
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission();
    } catch {
      permission = Notification.permission;
    }
  }

  if (permission === 'granted') {
    setDownloadNotificationsEnabled(true);
    return { enabled: true, permission };
  }

  setDownloadNotificationsEnabled(false);
  return { enabled: false, permission };
}

let hadActiveDownloadNotification = false;
let lastProgressSignature = '';
let lastProgressSentAt = 0;
let lastTerminalJobSignature = '';

export async function syncDownloadNotifications(
  jobs: BackgroundDownloadJob[]
): Promise<void> {
  if (!isDownloadNotificationSupported()) return;
  if (!isDownloadNotificationsEnabled()) return;
  if (Notification.permission !== 'granted') return;

  const publicJobs = jobs.filter((j) => !j.isHidden);
  const activeJobs = publicJobs.filter(
    (j) => j.status === 'running' || j.status === 'queued'
  );

  if (activeJobs.length > 0) {
    hadActiveDownloadNotification = true;
    const runningJobs = activeJobs.filter((j) => j.status === 'running');
    const queuedJobs = activeJobs.filter((j) => j.status === 'queued');

    const totalAll = activeJobs.reduce((sum, j) => sum + Math.max(0, j.total), 0);
    const doneAll = activeJobs.reduce((sum, j) => sum + Math.max(0, j.done), 0);
    const pct = totalAll > 0 ? Math.min(100, Math.round((doneAll / totalAll) * 100)) : 0;

    let title: string;
    let body: string;

    if (activeJobs.length === 1) {
      const single = activeJobs[0];
      title = `${single.bookTitle} · %${pct}`;
      const statusText =
        single.status === 'queued'
          ? single.queueReason === 'same_host'
            ? 'Site sırasında bekliyor'
            : 'İndirme sırasında bekliyor'
          : `${single.done}/${single.total} bölüm${
              single.savedCount > 0 ? ` (${single.savedCount} kaydedildi)` : ''
            }${single.currentTitle ? ` · ${single.currentTitle}` : ''}`;
      body = statusText;
    } else {
      title = `${runningJobs.length} aktif${
        queuedJobs.length > 0 ? `, ${queuedJobs.length} sırada` : ''
      } · %${pct}`;
      body = activeJobs
        .slice(0, 3)
        .map((j) => `${j.bookTitle} (${j.done}/${j.total})`)
        .join(' · ');
    }

    const signature = `${activeJobs.length}|${runningJobs.length}|${queuedJobs.length}|${pct}|${activeJobs
      .map((j) => `${j.id}:${j.status}`)
      .join(',')}`;
    const now = Date.now();
    const samePercentAndCount = signature === lastProgressSignature;
    if (samePercentAndCount && now - lastProgressSentAt < 2500) {
      return;
    }
    if (now - lastProgressSentAt < 1100 && Math.floor(pct / 2) === Math.floor(lastPctFromSig(lastProgressSignature) / 2) && runningJobs.length === activeJobs.length) {
      return;
    }

    lastProgressSignature = signature;
    lastProgressSentAt = now;
    lastTerminalJobSignature = '';

    try {
      const registration = await navigator.serviceWorker.ready;
      if (!registration || typeof registration.showNotification !== 'function') return;
      await registration.showNotification(title, {
        body,
        tag: DOWNLOAD_NOTIFICATION_TAG,
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        silent: true
      });
    } catch {
      // Ignore notification display failures
    }
    return;
  }

  if (!hadActiveDownloadNotification) {
    return;
  }

  hadActiveDownloadNotification = false;
  lastProgressSignature = '';

  const finishedCandidates = publicJobs
    .filter(
      (j) =>
        j.status === 'completed' ||
        j.status === 'stopped' ||
        j.status === 'error' ||
        j.status === 'paused'
    )
    .sort((a, b) => (b.finishedAt || b.startedAt) - (a.finishedAt || a.startedAt));

  const latest = finishedCandidates[0];
  if (!latest) return;

  const terminalSig = `${latest.id}:${latest.status}:${latest.savedCount}:${latest.failedCount}`;
  if (terminalSig === lastTerminalJobSignature) return;
  lastTerminalJobSignature = terminalSig;

  let title = 'İndirme Tamamlandı';
  let body = `${latest.bookTitle} (${latest.savedCount} bölüm eklendi)`;

  if (latest.status === 'completed') {
    title = 'İndirme Tamamlandı · %100';
    body = `${latest.bookTitle} · ${latest.savedCount} bölüm kaydedildi${
      latest.failedCount > 0 ? ` (${latest.failedCount} eksik)` : ''
    }`;
  } else if (latest.status === 'stopped') {
    title = 'İndirme Durduruldu';
    body = `${latest.bookTitle} · ${latest.savedCount} bölüm korundu`;
  } else if (latest.status === 'paused') {
    title = 'İndirme Duraklatıldı';
    body = `${latest.bookTitle} · Bağlantı kesildi (${latest.done}/${latest.total})`;
  } else if (latest.status === 'error') {
    title = 'İndirme Tamamlanamadı';
    body = `${latest.bookTitle} · ${latest.errorMessage || 'Hata oluştu'}`;
  }

  try {
    const registration = await navigator.serviceWorker.ready;
    if (!registration || typeof registration.showNotification !== 'function') return;
    await registration.showNotification(title, {
      body,
      tag: DOWNLOAD_NOTIFICATION_TAG,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      silent: true
    });
  } catch {
    // Ignore notification display failures
  }
}

function lastPctFromSig(sig: string): number {
  const parts = sig.split('|');
  const parsed = Number.parseInt(parts[3] || '0', 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function closeDownloadNotification(): Promise<void> {
  hadActiveDownloadNotification = false;
  lastProgressSignature = '';
  if (!isDownloadNotificationSupported()) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration || typeof registration.getNotifications !== 'function') return;
    const list = await registration.getNotifications({ tag: DOWNLOAD_NOTIFICATION_TAG });
    for (const notif of list) {
      notif.close();
    }
  } catch {
    // Ignore cleanup errors
  }
}
