import { useEffect, useId, useRef, useState } from 'react';
import { Star } from 'lucide-react';

export function clampRatingValue(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.max(0, Math.min(10, value));
  return Math.round(clamped * 10) / 10;
}

export function formatRatingScore(value: number): string {
  const safe = clampRatingValue(value);
  if (safe <= 0) return '';
  if (Number.isInteger(safe)) return String(safe);
  return safe.toFixed(1).replace('.', ',');
}

export function parseRatingText(raw: string): { isEmpty: boolean; value: number | null } {
  const cleaned = raw.trim().replace(/\s+/g, '');
  if (!cleaned) {
    return { isEmpty: true, value: null };
  }
  const normalized = cleaned.replace(/,/g, '.');
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) {
    return { isEmpty: false, value: null };
  }
  return { isEmpty: false, value: clampRatingValue(parsed) };
}

interface FullWidthThemeRatingBarProps {
  rating: number;
  onCommitRating: (nextRating: number) => void;
}

export function FullWidthThemeRatingBar({
  rating,
  onCommitRating
}: FullWidthThemeRatingBarProps) {
  const inputId = useId();
  const [draft, setDraft] = useState<string>(() => (rating > 0 ? formatRatingScore(rating) : ''));
  const [focused, setFocused] = useState(false);
  const saveTimerRef = useRef<number | null>(null);
  const lastCommittedRef = useRef<number>(clampRatingValue(rating));

  useEffect(() => {
    const normalized = clampRatingValue(rating);
    lastCommittedRef.current = normalized;
    if (!focused) {
      setDraft(normalized > 0 ? formatRatingScore(normalized) : '');
    }
  }, [rating, focused]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const commitValue = (nextVal: number) => {
    const safe = clampRatingValue(nextVal);
    if (safe !== lastCommittedRef.current) {
      lastCommittedRef.current = safe;
      onCommitRating(safe);
    }
  };

  const handleChange = (rawInput: string) => {
    // Allow digits plus at most one dot or comma separator and at most 1 decimal digit
    const filtered = rawInput.replace(/[^0-9.,]/g, '');
    const sepMatch = filtered.match(/[.,]/);
    let sanitized = filtered;

    if (sepMatch && sepMatch.index !== undefined) {
      const before = filtered.slice(0, sepMatch.index).slice(0, 2);
      const sep = sepMatch[0];
      const after = filtered
        .slice(sepMatch.index + 1)
        .replace(/[.,]/g, '')
        .slice(0, 1);
      sanitized = `${before}${sep}${after}`;
    } else {
      sanitized = filtered.slice(0, 2);
    }

    const testNum = Number(sanitized.replace(',', '.'));
    if (sanitized && Number.isFinite(testNum) && testNum > 10) {
      sanitized = '10';
    }

    setDraft(sanitized);

    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    const parsed = parseRatingText(sanitized);
    if (parsed.isEmpty) {
      saveTimerRef.current = window.setTimeout(() => {
        commitValue(0);
      }, 280);
      return;
    }

    if (parsed.value !== null && !/[.,]$/.test(sanitized)) {
      const val = parsed.value;
      saveTimerRef.current = window.setTimeout(() => {
        commitValue(val);
      }, 320);
    }
  };

  const handleBlur = () => {
    setFocused(false);
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const parsed = parseRatingText(draft);
    if (parsed.isEmpty || parsed.value === null || parsed.value <= 0) {
      setDraft('');
      commitValue(0);
      return;
    }
    const safe = clampRatingValue(parsed.value);
    setDraft(formatRatingScore(safe));
    commitValue(safe);
  };

  return (
    <label
      htmlFor={inputId}
      title="Kitap Puanı (0–10 arası, örn: 8,5)"
      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-[var(--rating-bar-border)] bg-[var(--rating-bar-bg)] flex items-center justify-start gap-2.5 cursor-text transition-colors focus-within:border-[var(--oblivion-accent)]"
    >
      <span
        aria-hidden="true"
        className="w-7 h-7 rounded-full bg-[var(--rating-badge-bg)] text-[var(--rating-badge-fg)] inline-flex items-center justify-center shrink-0 shadow-xs"
      >
        <Star className="w-3.5 h-3.5 fill-current" />
      </span>

      <div className="inline-flex items-baseline gap-1">
        <input
          id={inputId}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={draft}
          onFocus={(e) => {
            setFocused(true);
            e.currentTarget.select();
          }}
          onBlur={handleBlur}
          onChange={(e) => handleChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur();
            }
          }}
          placeholder="0–10"
          aria-label="Kitap puanı (0 ile 10 arası)"
          className="w-[46px] bg-transparent text-sm font-bold tabular-nums text-[#E2E8F0] cream:text-[#241E1A] placeholder:text-[#64748B] cream:placeholder:text-[#8C7F73] placeholder:font-medium placeholder:text-xs outline-none text-left"
        />
        <span className="text-xs font-semibold text-[#94A3B8] cream:text-[#6B6056] tabular-nums select-none">
          /10
        </span>
      </div>
    </label>
  );
}

interface LibraryThemeRatingBadgeProps {
  rating: number;
}

export function LibraryThemeRatingBadge({ rating }: LibraryThemeRatingBadgeProps) {
  if (!Number.isFinite(rating) || rating <= 0) return null;
  const safe = clampRatingValue(rating);

  return (
    <span
      title={`Puan: ${formatRatingScore(safe)} / 10`}
      className="inline-flex items-center gap-0.5 font-semibold tabular-nums shrink-0 text-[var(--rating-accent-text)]"
    >
      <Star className="w-3 h-3 fill-current shrink-0" aria-hidden="true" />
      <span>{formatRatingScore(safe)}</span>
    </span>
  );
}
