const STATS_STORAGE_KEY = 'oblivion_reading_stats_v1';
const SEEN_CHAPTERS_STORAGE_KEY = 'oblivion_reading_stats_seen_v1';

export interface DailyActivity {
  date: string; // "YYYY-MM-DD" (local timezone)
  chaptersRead: number;
  readingSeconds: number;
  listeningSeconds: number;
}

export interface ReadingStatsStore {
  version: 1;
  days: Record<string, DailyActivity>;
}

export interface ActivityTotals {
  chaptersRead: number;
  readingSeconds: number;
  listeningSeconds: number;
}

export interface HeatmapDayCell {
  date: string;
  dayOfWeek: number; // 0 = Pzt ... 6 = Paz
  isFuture: boolean;
  chaptersRead: number;
  readingSeconds: number;
  listeningSeconds: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface HeatmapMonthLabel {
  weekIndex: number;
  label: string;
}

export interface ReadingStatsSummary {
  currentStreak: number;
  longestStreak: number;
  today: ActivityTotals;
  thisWeek: ActivityTotals;
  totals: ActivityTotals & { activeDays: number };
  todayKey: string;
  weeks: HeatmapDayCell[][];
  monthLabels: HeatmapMonthLabel[];
}

const TURKISH_MONTHS_SHORT = [
  'Oca',
  'Şub',
  'Mar',
  'Nis',
  'May',
  'Haz',
  'Tem',
  'Ağu',
  'Eyl',
  'Eki',
  'Kas',
  'Ara'
] as const;

const listeners = new Set<() => void>();
let inMemorySeenDate = '';
let inMemorySeenKeys = new Set<string>();

function emitStatsChanged(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore subscriber errors
    }
  });
}

export function subscribeReadingStats(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseLocalDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map((n) => Number(n));
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

function addDaysLocal(base: Date, deltaDays: number): Date {
  const next = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 12, 0, 0, 0);
  next.setDate(next.getDate() + deltaDays);
  return next;
}

function createEmptyStore(): ReadingStatsStore {
  return { version: 1, days: {} };
}

function sanitizeDailyActivity(dateKey: string, raw: unknown): DailyActivity | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const chaptersRead =
    typeof obj.chaptersRead === 'number' && Number.isFinite(obj.chaptersRead)
      ? Math.max(0, Math.floor(obj.chaptersRead))
      : 0;
  const readingSeconds =
    typeof obj.readingSeconds === 'number' && Number.isFinite(obj.readingSeconds)
      ? Math.max(0, Math.floor(obj.readingSeconds))
      : 0;
  const listeningSeconds =
    typeof obj.listeningSeconds === 'number' && Number.isFinite(obj.listeningSeconds)
      ? Math.max(0, Math.floor(obj.listeningSeconds))
      : 0;
  return {
    date: dateKey,
    chaptersRead,
    readingSeconds,
    listeningSeconds
  };
}

export function loadReadingStatsStore(): ReadingStatsStore {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return createEmptyStore();
    }
    const raw = window.localStorage.getItem(STATS_STORAGE_KEY);
    if (!raw) return createEmptyStore();
    const parsed = JSON.parse(raw) as Partial<ReadingStatsStore> | null;
    if (!parsed || typeof parsed !== 'object' || !parsed.days || typeof parsed.days !== 'object') {
      return createEmptyStore();
    }
    const days: Record<string, DailyActivity> = {};
    for (const [key, val] of Object.entries(parsed.days)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
      const clean = sanitizeDailyActivity(key, val);
      if (clean) days[key] = clean;
    }
    return { version: 1, days };
  } catch {
    return createEmptyStore();
  }
}

function saveReadingStatsStore(store: ReadingStatsStore): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(STATS_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Quota fallback: prune entries older than 400 days and retry once silently
    try {
      const cutoff = getLocalDateKey(addDaysLocal(new Date(), -400));
      const trimmed: Record<string, DailyActivity> = {};
      for (const [key, val] of Object.entries(store.days)) {
        if (key >= cutoff) trimmed[key] = val;
      }
      window.localStorage.setItem(
        STATS_STORAGE_KEY,
        JSON.stringify({ version: 1, days: trimmed } satisfies ReadingStatsStore)
      );
    } catch {
      // Never crash the app on storage errors
    }
  }
}

function getOrCreateDay(store: ReadingStatsStore, dateKey: string): DailyActivity {
  const existing = store.days[dateKey];
  if (existing) return existing;
  const created: DailyActivity = {
    date: dateKey,
    chaptersRead: 0,
    readingSeconds: 0,
    listeningSeconds: 0
  };
  store.days[dateKey] = created;
  return created;
}

function loadDailySeenSet(todayKey: string): Set<string> {
  if (inMemorySeenDate === todayKey) {
    return inMemorySeenKeys;
  }
  inMemorySeenDate = todayKey;
  inMemorySeenKeys = new Set<string>();
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(SEEN_CHAPTERS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { date?: string; keys?: unknown };
        if (parsed?.date === todayKey && Array.isArray(parsed.keys)) {
          for (const item of parsed.keys) {
            if (typeof item === 'string' && item) inMemorySeenKeys.add(item);
          }
        }
      }
    }
  } catch {
    // Ignore storage read error
  }
  return inMemorySeenKeys;
}

function persistDailySeenSet(todayKey: string, keys: Set<string>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const capped = Array.from(keys).slice(-500);
    window.localStorage.setItem(
      SEEN_CHAPTERS_STORAGE_KEY,
      JSON.stringify({ date: todayKey, keys: capped })
    );
  } catch {
    // Ignore quota errors
  }
}

export function recordChapterRead(bookId: string, chapterId: string | number): boolean {
  if (!bookId) return false;
  const todayKey = getLocalDateKey();
  const dedupeKey = `${bookId}::${String(chapterId)}`;
  const seen = loadDailySeenSet(todayKey);
  if (seen.has(dedupeKey)) {
    return false;
  }

  seen.add(dedupeKey);
  persistDailySeenSet(todayKey, seen);

  const store = loadReadingStatsStore();
  const day = getOrCreateDay(store, todayKey);
  day.chaptersRead += 1;
  saveReadingStatsStore(store);
  emitStatsChanged();
  return true;
}

export function addReadingSeconds(seconds: number): void {
  const safeSec = Math.floor(seconds);
  if (!Number.isFinite(safeSec) || safeSec <= 0) return;
  const clamped = Math.min(safeSec, 600);
  const todayKey = getLocalDateKey();
  const store = loadReadingStatsStore();
  const day = getOrCreateDay(store, todayKey);
  day.readingSeconds += clamped;
  saveReadingStatsStore(store);
  emitStatsChanged();
}

export function addListeningSeconds(seconds: number): void {
  const safeSec = Math.floor(seconds);
  if (!Number.isFinite(safeSec) || safeSec <= 0) return;
  const clamped = Math.min(safeSec, 600);
  const todayKey = getLocalDateKey();
  const store = loadReadingStatsStore();
  const day = getOrCreateDay(store, todayKey);
  day.listeningSeconds += clamped;
  saveReadingStatsStore(store);
  emitStatsChanged();
}

export function resetReadingStats(): void {
  inMemorySeenDate = '';
  inMemorySeenKeys = new Set<string>();
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(STATS_STORAGE_KEY);
      window.localStorage.removeItem(SEEN_CHAPTERS_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
  emitStatsChanged();
}

function isDayActive(day: DailyActivity | undefined): boolean {
  if (!day) return false;
  return day.chaptersRead > 0 || day.readingSeconds >= 30 || day.listeningSeconds >= 30;
}

function computeActivityLevel(day: DailyActivity | undefined): 0 | 1 | 2 | 3 | 4 {
  if (!day || !isDayActive(day)) return 0;
  const totalMinutes = (day.readingSeconds + day.listeningSeconds) / 60;
  const score = day.chaptersRead * 12 + totalMinutes;
  if (score >= 70) return 4;
  if (score >= 35) return 3;
  if (score >= 15) return 2;
  return 1;
}

export function formatDurationTr(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  if (safe === 0) return '0 dk';
  if (safe < 60) return '< 1 dk';
  const totalMinutes = Math.floor(safe / 60);
  if (totalMinutes < 60) return `${totalMinutes} dk`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours} sa ${mins} dk` : `${hours} sa`;
}

export function formatTurkishDateLabel(dateKey: string): string {
  const dt = parseLocalDateKey(dateKey);
  const day = dt.getDate();
  const month = TURKISH_MONTHS_SHORT[dt.getMonth()] || '';
  const year = dt.getFullYear();
  return `${day} ${month} ${year}`;
}

export function getStatsSummary(weeksCount = 16): ReadingStatsSummary {
  const store = loadReadingStatsStore();
  const now = new Date();
  const todayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
  const todayKey = getLocalDateKey(todayDate);

  // Totals across all recorded days
  let totalChapters = 0;
  let totalReadingSec = 0;
  let totalListeningSec = 0;
  const activeDateKeys: string[] = [];

  for (const [key, day] of Object.entries(store.days)) {
    totalChapters += day.chaptersRead;
    totalReadingSec += day.readingSeconds;
    totalListeningSec += day.listeningSeconds;
    if (isDayActive(day)) {
      activeDateKeys.push(key);
    }
  }

  activeDateKeys.sort();

  // Today totals
  const todayRec = store.days[todayKey];
  const today: ActivityTotals = {
    chaptersRead: todayRec?.chaptersRead || 0,
    readingSeconds: todayRec?.readingSeconds || 0,
    listeningSeconds: todayRec?.listeningSeconds || 0
  };

  // Rolling 7-day totals (including today)
  const thisWeek: ActivityTotals = {
    chaptersRead: 0,
    readingSeconds: 0,
    listeningSeconds: 0
  };
  for (let i = 0; i < 7; i++) {
    const k = getLocalDateKey(addDaysLocal(todayDate, -i));
    const rec = store.days[k];
    if (rec) {
      thisWeek.chaptersRead += rec.chaptersRead;
      thisWeek.readingSeconds += rec.readingSeconds;
      thisWeek.listeningSeconds += rec.listeningSeconds;
    }
  }

  // Current streak (consecutive active days ending today or yesterday)
  let currentStreak = 0;
  const yesterdayDate = addDaysLocal(todayDate, -1);
  const yesterdayKey = getLocalDateKey(yesterdayDate);
  let cursorDate: Date | null = isDayActive(store.days[todayKey])
    ? todayDate
    : isDayActive(store.days[yesterdayKey])
    ? yesterdayDate
    : null;

  while (cursorDate) {
    const k = getLocalDateKey(cursorDate);
    if (!isDayActive(store.days[k])) break;
    currentStreak++;
    cursorDate = addDaysLocal(cursorDate, -1);
  }

  // Longest streak across all recorded active dates
  let longestStreak = 0;
  let running = 0;
  let prevDate: Date | null = null;
  for (const key of activeDateKeys) {
    const dt = parseLocalDateKey(key);
    if (prevDate) {
      const diffDays = Math.round((dt.getTime() - prevDate.getTime()) / (24 * 60 * 60 * 1000));
      if (diffDays === 1) {
        running += 1;
      } else if (diffDays > 1) {
        running = 1;
      }
    } else {
      running = 1;
    }
    if (running > longestStreak) longestStreak = running;
    prevDate = dt;
  }

  // Build Monday-aligned heatmap grid for the last `weeksCount` weeks
  // Convert JS getDay() (0=Sun..6=Sat) -> Monday-based (0=Mon..6=Sun)
  const todayMonIdx = (todayDate.getDay() + 6) % 7;
  const currentWeekMonday = addDaysLocal(todayDate, -todayMonIdx);
  const startMonday = addDaysLocal(currentWeekMonday, -(weeksCount - 1) * 7);

  const weeks: HeatmapDayCell[][] = [];
  const monthLabels: HeatmapMonthLabel[] = [];
  let lastMonthLabeled = -1;
  let lastLabelWeekIdx = -3;

  for (let w = 0; w < weeksCount; w++) {
    const weekCol: HeatmapDayCell[] = [];
    for (let d = 0; d < 7; d++) {
      const cellDate = addDaysLocal(startMonday, w * 7 + d);
      const dateKey = getLocalDateKey(cellDate);
      const isFuture = dateKey > todayKey;
      const rec = isFuture ? undefined : store.days[dateKey];

      if (d === 0 && !isFuture) {
        const m = cellDate.getMonth();
        if (m !== lastMonthLabeled && w - lastLabelWeekIdx >= 2) {
          monthLabels.push({
            weekIndex: w,
            label: TURKISH_MONTHS_SHORT[m]
          });
          lastMonthLabeled = m;
          lastLabelWeekIdx = w;
        }
      }

      weekCol.push({
        date: dateKey,
        dayOfWeek: d,
        isFuture,
        chaptersRead: rec?.chaptersRead || 0,
        readingSeconds: rec?.readingSeconds || 0,
        listeningSeconds: rec?.listeningSeconds || 0,
        level: isFuture ? 0 : computeActivityLevel(rec)
      });
    }
    weeks.push(weekCol);
  }

  return {
    currentStreak,
    longestStreak,
    today,
    thisWeek,
    totals: {
      chaptersRead: totalChapters,
      readingSeconds: totalReadingSec,
      listeningSeconds: totalListeningSec,
      activeDays: activeDateKeys.length
    },
    todayKey,
    weeks,
    monthLabels
  };
}

export interface ReadingStatsBackupPayload {
  version: 1;
  days: Record<string, DailyActivity>;
  seen?: {
    date: string;
    keys: string[];
  } | null;
}

export function exportReadingStatsBackup(): ReadingStatsBackupPayload {
  const store = loadReadingStatsStore();
  const daysCopy: Record<string, DailyActivity> = {};
  for (const [dateKey, rec] of Object.entries(store.days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) continue;
    daysCopy[dateKey] = {
      date: dateKey,
      chaptersRead: Math.max(0, Math.floor(rec.chaptersRead || 0)),
      readingSeconds: Math.max(0, Math.floor(rec.readingSeconds || 0)),
      listeningSeconds: Math.max(0, Math.floor(rec.listeningSeconds || 0))
    };
  }

  let seenPayload: { date: string; keys: string[] } | null = null;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const rawSeen = window.localStorage.getItem(SEEN_CHAPTERS_STORAGE_KEY);
      if (rawSeen) {
        const parsed = JSON.parse(rawSeen) as { date?: unknown; keys?: unknown };
        if (
          typeof parsed?.date === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(parsed.date) &&
          Array.isArray(parsed.keys)
        ) {
          seenPayload = {
            date: parsed.date,
            keys: parsed.keys
              .filter((k): k is string => typeof k === 'string' && k.length > 0)
              .slice(-500)
          };
        }
      }
    }
  } catch {
    // Ignore seen storage read error
  }

  return {
    version: 1,
    days: daysCopy,
    seen: seenPayload
  };
}

export function importReadingStatsBackup(raw: unknown): {
  restoredDays: number;
  totalDays: number;
} {
  if (!raw || typeof raw !== 'object') {
    return { restoredDays: 0, totalDays: Object.keys(loadReadingStatsStore().days).length };
  }

  const obj = raw as Record<string, unknown>;
  const rawDays =
    obj.days && typeof obj.days === 'object' && !Array.isArray(obj.days)
      ? (obj.days as Record<string, unknown>)
      : !Array.isArray(raw)
        ? obj
        : null;

  const existingStore = loadReadingStatsStore();
  let restoredDays = 0;

  if (rawDays) {
    for (const [dateKey, val] of Object.entries(rawDays)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) continue;
      const incoming = sanitizeDailyActivity(dateKey, val);
      if (!incoming) continue;
      if (
        incoming.chaptersRead === 0 &&
        incoming.readingSeconds === 0 &&
        incoming.listeningSeconds === 0
      ) {
        continue;
      }

      const prev = existingStore.days[dateKey];
      if (!prev) {
        existingStore.days[dateKey] = incoming;
        restoredDays++;
      } else {
        const merged: DailyActivity = {
          date: dateKey,
          chaptersRead: Math.max(prev.chaptersRead || 0, incoming.chaptersRead),
          readingSeconds: Math.max(prev.readingSeconds || 0, incoming.readingSeconds),
          listeningSeconds: Math.max(prev.listeningSeconds || 0, incoming.listeningSeconds)
        };
        if (
          merged.chaptersRead !== prev.chaptersRead ||
          merged.readingSeconds !== prev.readingSeconds ||
          merged.listeningSeconds !== prev.listeningSeconds
        ) {
          existingStore.days[dateKey] = merged;
          restoredDays++;
        }
      }
    }
  }

  if (restoredDays > 0) {
    saveReadingStatsStore(existingStore);
  }

  // Restore today's seen deduplication keys if present
  const rawSeen = obj.seen as { date?: unknown; keys?: unknown } | null | undefined;
  if (
    rawSeen &&
    typeof rawSeen === 'object' &&
    typeof rawSeen.date === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(rawSeen.date) &&
    Array.isArray(rawSeen.keys)
  ) {
    const todayKey = getLocalDateKey();
    if (rawSeen.date === todayKey) {
      const seenSet = loadDailySeenSet(todayKey);
      let addedSeen = false;
      for (const item of rawSeen.keys) {
        if (typeof item === 'string' && item && !seenSet.has(item)) {
          seenSet.add(item);
          addedSeen = true;
        }
      }
      if (addedSeen) {
        persistDailySeenSet(todayKey, seenSet);
      }
    }
  }

  emitStatsChanged();
  return {
    restoredDays,
    totalDays: Object.keys(existingStore.days).length
  };
}

