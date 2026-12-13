import type { TtsStatus } from '../types';

const NOTIFICATION_PANEL_KEY = 'oblivion_tts_notification_panel';
const PANEL_NOTIFICATION_TAG = 'oblivion-tts-panel';
const BROADCAST_CHANNEL_NAME = 'oblivion-tts-controls';

export type NotificationPanelCommand =
  | 'prev'
  | 'toggle'
  | 'next'
  | 'stop'
  | 'continue_wake_check'
  | 'focus';

export interface NotificationPanelPayload {
  bookTitle: string;
  chapterTitle: string;
  status: TtsStatus;
  sentenceIndex: number;
  totalSentences: number;
  rate: number;
  wakeCheckActive?: boolean;
  wakeCheckRemainingSec?: number;
  wakeCheckNextChapterTitle?: string | null;
}

interface ExtendedNotificationAction {
  action: string;
  title: string;
}

interface ExtendedNotificationOptions extends NotificationOptions {
  actions?: ExtendedNotificationAction[];
  renotify?: boolean;
}

export function isNotificationApiSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator
  );
}

export function getNotificationPermissionState(): NotificationPermission | 'unsupported' {
  if (!isNotificationApiSupported()) return 'unsupported';
  return Notification.permission;
}

export function isNotificationPanelEnabled(): boolean {
  if (!isNotificationApiSupported()) return false;
  try {
    const saved = localStorage.getItem(NOTIFICATION_PANEL_KEY);
    if (saved === 'false') return false;
    if (saved === 'true') return Notification.permission === 'granted';
  } catch {
    // Ignore storage errors
  }
  return Notification.permission === 'granted';
}

export function setNotificationPanelEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(NOTIFICATION_PANEL_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

export async function requestNotificationPanelEnable(): Promise<{
  enabled: boolean;
  permission: NotificationPermission | 'unsupported';
}> {
  if (!isNotificationApiSupported()) {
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
    setNotificationPanelEnabled(true);
    return { enabled: true, permission };
  }

  setNotificationPanelEnabled(false);
  return { enabled: false, permission };
}

let lastSignature = '';
let pendingSignature = '';
const handledCommandIds = new Set<string>();
const handledCommandOrder: string[] = [];

function markCommandHandled(commandId: string): boolean {
  if (handledCommandIds.has(commandId)) return false;
  handledCommandIds.add(commandId);
  handledCommandOrder.push(commandId);
  if (handledCommandOrder.length > 64) {
    const oldest = handledCommandOrder.shift();
    if (oldest) handledCommandIds.delete(oldest);
  }
  return true;
}

export async function syncNotificationPanel(
  payload: NotificationPanelPayload
): Promise<void> {
  if (!isNotificationApiSupported()) return;
  if (!isNotificationPanelEnabled()) return;
  if (Notification.permission !== 'granted') return;

  if (payload.status === 'stopped' && !payload.wakeCheckActive) {
    await closeNotificationPanel();
    return;
  }

  const isWakeCheck = Boolean(payload.wakeCheckActive);
  const wakeSec = Math.max(1, Math.ceil(payload.wakeCheckRemainingSec || 20));
  const wakeBucket = Math.ceil(wakeSec / 5);

  const progressText =
    payload.totalSentences > 0
      ? `Cümle ${Math.min(payload.totalSentences, payload.sentenceIndex + 1)}/${payload.totalSentences} · ${payload.rate}x`
      : `${payload.rate}x`;

  const stateLabel = payload.status === 'playing' ? 'Sesli Okunuyor' : 'Duraklatıldı';
  const title = isWakeCheck
    ? 'Bölüm Tamamlandı — Uyanık mısınız?'
    : payload.chapterTitle || payload.bookTitle || 'OBLIVION Sesli Okuma';
  const body = isWakeCheck
    ? `${payload.bookTitle} · Sonraki: ${payload.wakeCheckNextChapterTitle || 'Sonraki Bölüm'} (${wakeSec} sn)`
    : `${payload.bookTitle} · ${stateLabel} (${progressText})`;

  const signature = isWakeCheck
    ? `wake|${payload.bookTitle}|${payload.wakeCheckNextChapterTitle || ''}|${wakeBucket}`
    : `${payload.status}|${title}|${payload.bookTitle}|${payload.rate}|${payload.sentenceIndex}`;
  if (signature === lastSignature || signature === pendingSignature) return;
  pendingSignature = signature;

  try {
    const registration = await navigator.serviceWorker.ready;
    if (!registration || typeof registration.showNotification !== 'function') {
      if (pendingSignature === signature) pendingSignature = '';
      return;
    }

    const options: ExtendedNotificationOptions = isWakeCheck
      ? {
          body,
          tag: PANEL_NOTIFICATION_TAG,
          icon: '/icon-192.png',
          badge: '/icon-192.png',
          silent: true,
          renotify: false,
          requireInteraction: true,
          actions: [
            { action: 'continue_wake_check', title: '▶ Devam Et' },
            { action: 'stop', title: '⏹ Durdur' }
          ]
        }
      : {
          body,
          tag: PANEL_NOTIFICATION_TAG,
          icon: '/icon-192.png',
          badge: '/icon-192.png',
          silent: true,
          renotify: false,
          requireInteraction: payload.status === 'playing',
          actions: [
            { action: 'prev', title: '⏪ Geri (~12 klm)' },
            {
              action: 'toggle',
              title: payload.status === 'playing' ? '⏸ Duraklat' : '▶ Devam Et'
            },
            { action: 'next', title: '⏩ İleri (~12 klm)' }
          ]
        };

    await registration.showNotification(title, options as NotificationOptions);
    lastSignature = signature;
    if (pendingSignature === signature) pendingSignature = '';
  } catch {
    if (pendingSignature === signature) pendingSignature = '';
    // Ignore environments where SW notification actions aren't allowed
  }
}

export async function closeNotificationPanel(): Promise<void> {
  lastSignature = '';
  pendingSignature = '';
  if (!isNotificationApiSupported()) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration || typeof registration.getNotifications !== 'function') return;
    const notifications = await registration.getNotifications({ tag: PANEL_NOTIFICATION_TAG });
    for (const notif of notifications) {
      notif.close();
    }
  } catch {
    // Ignore cleanup errors
  }
}

export function subscribeNotificationPanelCommands(
  onCommand: (cmd: NotificationPanelCommand) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  const handleMessage = (data: unknown) => {
    if (!data || typeof data !== 'object') return;
    const msg = data as { type?: string; command?: string; commandId?: string };
    if (msg.type !== 'OBLIVION_TTS_COMMAND') return;
    if (typeof msg.commandId === 'string' && msg.commandId.length > 0) {
      if (!markCommandHandled(msg.commandId)) return;
    }
    if (
      msg.command === 'prev' ||
      msg.command === 'toggle' ||
      msg.command === 'next' ||
      msg.command === 'stop' ||
      msg.command === 'continue_wake_check' ||
      msg.command === 'focus'
    ) {
      // Force the next syncNotificationPanel call to refresh the notification shade card
      lastSignature = '';
      pendingSignature = '';
      onCommand(msg.command);
    }
  };

  const onSwMessage = (event: MessageEvent) => {
    handleMessage(event.data);
  };

  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      channel.onmessage = (event) => handleMessage(event.data);
    } catch {
      channel = null;
    }
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', onSwMessage);
  }

  return () => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
    }
    if (channel) {
      try {
        channel.close();
      } catch {
        // Ignore
      }
    }
  };
}
