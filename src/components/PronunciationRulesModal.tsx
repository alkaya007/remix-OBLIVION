import { useEffect, useMemo, useState } from 'react';
import { AudioLines, Plus, Square, Trash2, Volume2, X } from 'lucide-react';
import {
  applyPronunciationRules,
  loadPronunciationRules,
  loadRomanNumeralsEnabled,
  savePronunciationRules,
  saveRomanNumeralsEnabled,
  type PronunciationRule
} from '../services/pronunciation';
import { FenrirTTS } from '../services/tts';

interface PronunciationRulesModalProps {
  open: boolean;
  bookId: string;
  bookTitle: string;
  onClose: () => void;
  onShowToast: (message: string, isError?: boolean) => void;
}

const PRESET_EXAMPLES = [
  { pattern: 'SSS', spokenAs: 'Üç Es', wholeWord: true, matchCase: true },
  { pattern: 'HP', spokenAs: 'Can Puanı', wholeWord: true, matchCase: true },
  { pattern: 'MP', spokenAs: 'Mana Puanı', wholeWord: true, matchCase: true },
  { pattern: 'Lv.', spokenAs: 'Seviye', wholeWord: false, matchCase: false }
];

export function PronunciationRulesModal({
  open,
  bookId,
  bookTitle,
  onClose,
  onShowToast
}: PronunciationRulesModalProps) {
  const [rules, setRules] = useState<PronunciationRule[]>(() => loadPronunciationRules());
  const [romanEnabled, setRomanEnabled] = useState<boolean>(() => loadRomanNumeralsEnabled());

  const [pattern, setPattern] = useState('');
  const [spokenAs, setSpokenAs] = useState('');
  const [wholeWord, setWholeWord] = useState(true);
  const [matchCase, setMatchCase] = useState(true);
  const [scope, setScope] = useState<'global' | 'book'>('global');
  const [testInput, setTestInput] = useState('Bölüm IV: SSS seviye uyanış');
  const [testingAudio, setTestingAudio] = useState(false);

  useEffect(() => {
    if (!open) {
      FenrirTTS.stopPreview();
      setTestingAudio(false);
      return;
    }
    setRules(loadPronunciationRules());
    setRomanEnabled(loadRomanNumeralsEnabled());
  }, [open]);

  useEffect(() => {
    return () => {
      FenrirTTS.stopPreview();
    };
  }, []);

  const applicableRules = useMemo(
    () => rules.filter((r) => !r.bookId || r.bookId === bookId),
    [bookId, rules]
  );

  const previewTransformed = useMemo(
    () => applyPronunciationRules(testInput, bookId, rules, romanEnabled),
    [bookId, romanEnabled, rules, testInput]
  );

  if (!open) return null;

  const updateRules = (next: PronunciationRule[]) => {
    setRules(next);
    savePronunciationRules(next);
  };

  const handleToggleRoman = (checked: boolean) => {
    setRomanEnabled(checked);
    saveRomanNumeralsEnabled(checked);
  };

  const handleAddRule = (e: React.FormEvent) => {
    e.preventDefault();
    const p = pattern.trim();
    const s = spokenAs.trim();
    if (!p || !s) {
      onShowToast('Ekrandaki yazımı ve okunuşunu girin.', true);
      return;
    }

    const newRule: PronunciationRule = {
      id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      pattern: p,
      spokenAs: s,
      wholeWord,
      matchCase,
      enabled: true,
      bookId: scope === 'book' ? bookId : null
    };

    updateRules([newRule, ...rules]);
    setPattern('');
    setSpokenAs('');
    onShowToast(`"${p}" → "${s}" okunuş kuralı eklendi.`);
  };

  const handleAddPreset = (preset: (typeof PRESET_EXAMPLES)[number]) => {
    const exists = rules.some(
      (r) => r.pattern === preset.pattern && (!r.bookId || r.bookId === bookId)
    );
    if (exists) {
      onShowToast(`"${preset.pattern}" kuralı zaten ekli.`);
      return;
    }
    const newRule: PronunciationRule = {
      id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      pattern: preset.pattern,
      spokenAs: preset.spokenAs,
      wholeWord: preset.wholeWord,
      matchCase: preset.matchCase,
      enabled: true,
      bookId: null
    };
    updateRules([newRule, ...rules]);
    onShowToast(`"${preset.pattern}" → "${preset.spokenAs}" eklendi.`);
  };

  const handleToggleRule = (id: string) => {
    updateRules(
      rules.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r))
    );
  };

  const handleDeleteRule = (id: string) => {
    updateRules(rules.filter((r) => r.id !== id));
  };

  const handleTestListen = () => {
    if (testingAudio) {
      FenrirTTS.stopPreview();
      setTestingAudio(false);
      return;
    }
    if (!testInput.trim()) return;
    setTestingAudio(true);
    FenrirTTS.speakPreview(testInput.trim(), bookId, () => {
      setTestingAudio(false);
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Telaffuz ve Okunuş Kuralları"
    >
      <div className="w-full max-w-xl bg-[#12101E]/95 backdrop-blur-xl border border-[#2A2442] rounded-2xl overflow-hidden shadow-[0_16px_48px_rgba(0,0,0,0.75)] flex flex-col max-h-[90dvh]">
        <div className="px-4 py-3.5 border-b border-[#2A2442] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <AudioLines className="w-4 h-4 text-[#A855F7] shrink-0" />
            <h2 className="font-brand-gothic text-sm sm:text-base font-bold text-[#E2E8F0] truncate">
              Telaffuz / Okunuş Kuralları (Sadece Sese Özel)
            </h2>
          </div>

          <button
            type="button"
            onClick={() => {
              FenrirTTS.stopPreview();
              setTestingAudio(false);
              onClose();
            }}
            aria-label="Kapat"
            className="w-9 h-9 rounded-full hover:bg-[#1A172B] text-[#94A3B8] hover:text-[#E2E8F0] flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            Buradaki kurallar sayfadaki yazıyı <strong>hiç değiştirmez</strong>; yalnızca sesli okuma
            sırasında seslendiricinin nasıl telaffuz edeceğini belirler.
          </p>

          {/* Roman Numeral Built-in Rule */}
          <label className="flex items-start gap-3 p-3 rounded-xl bg-[#09080E]/85 border border-[#2A2442] cursor-pointer">
            <input
              type="checkbox"
              checked={romanEnabled}
              onChange={(e) => handleToggleRoman(e.target.checked)}
              className="w-4 h-4 rounded accent-[#8B5CF6] mt-0.5 shrink-0"
            />
            <div className="space-y-0.5">
              <div className="text-xs sm:text-sm font-semibold text-[#E2E8F0]">
                Roma rakamlarını düzgün telaffuz et
              </div>
              <div className="text-[11px] text-[#94A3B8]">
                Örn: &ldquo;Bölüm IV&rdquo; → &ldquo;Bölüm 4&rdquo;, &ldquo;II.&rdquo; → &ldquo;2.&rdquo;, &ldquo;XII&rdquo; → &ldquo;12&rdquo;
              </div>
            </div>
          </label>

          {/* Add New Rule Form */}
          <form
            onSubmit={handleAddRule}
            className="p-3.5 rounded-xl bg-[#09080E]/85 border border-[#2A2442] space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label htmlFor="rule-pattern" className="text-[11px] font-semibold text-[#94A3B8]">
                  Ekranda Yazan
                </label>
                <input
                  id="rule-pattern"
                  type="text"
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  placeholder="Örn: SSS"
                  className="w-full min-h-[40px] bg-[#12101E] text-[#E2E8F0] placeholder:text-[#64748B] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-1.5 text-sm outline-none"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="rule-spoken" className="text-[11px] font-semibold text-[#94A3B8]">
                  Seslendiricinin Okuyacağı
                </label>
                <input
                  id="rule-spoken"
                  type="text"
                  value={spokenAs}
                  onChange={(e) => setSpokenAs(e.target.value)}
                  placeholder="Örn: Üç Es"
                  className="w-full min-h-[40px] bg-[#12101E] text-[#E2E8F0] placeholder:text-[#64748B] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-1.5 text-sm outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-[#CBD5E1]">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={wholeWord}
                  onChange={(e) => setWholeWord(e.target.checked)}
                  className="w-3.5 h-3.5 rounded accent-[#8B5CF6]"
                />
                <span>Tam kelime</span>
              </label>

              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={matchCase}
                  onChange={(e) => setMatchCase(e.target.checked)}
                  className="w-3.5 h-3.5 rounded accent-[#8B5CF6]"
                />
                <span>Harf duyarlı</span>
              </label>

              <select
                value={scope}
                onChange={(e) => setScope(e.target.value as 'global' | 'book')}
                aria-label="Kural kapsamı"
                className="min-h-[34px] bg-[#12101E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-lg px-2 py-1 text-xs outline-none ml-auto"
              >
                <option value="global">Tüm Kitaplar</option>
                <option value="book">Sadece: {bookTitle.slice(0, 22)}</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {PRESET_EXAMPLES.map((preset) => (
                  <button
                    key={preset.pattern}
                    type="button"
                    onClick={() => handleAddPreset(preset)}
                    className="px-2 py-1 rounded-lg bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442]/70 text-[11px] text-[#CBD5E1]"
                  >
                    + {preset.pattern} → {preset.spokenAs}
                  </button>
                ))}
              </div>

              <button
                type="submit"
                className="min-h-[38px] px-4 py-1.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-[0_0_14px_rgba(139,92,246,0.35)] shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Kural Ekle</span>
              </button>
            </div>
          </form>

          {/* Active Rules List */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[#94A3B8]">
              Tanımlı Kurallar ({applicableRules.length})
            </div>

            {applicableRules.length === 0 ? (
              <div className="text-xs text-[#64748B] py-3 text-center rounded-xl border border-dashed border-[#2A2442]">
                Henüz özel kural eklenmedi. Yukarıdan hızlı örneklerden birini veya kendi kuralınızı ekleyebilirsiniz.
              </div>
            ) : (
              <ul className="divide-y divide-[#2A2442]/60 rounded-xl border border-[#2A2442] bg-[#09080E]/85 overflow-hidden">
                {applicableRules.map((rule) => (
                  <li
                    key={rule.id}
                    className="px-3 py-2 flex items-center justify-between gap-2.5"
                  >
                    <label className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={rule.enabled}
                        onChange={() => handleToggleRule(rule.id)}
                        className="w-4 h-4 rounded accent-[#8B5CF6] shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs sm:text-sm text-[#E2E8F0] truncate">
                          <span className="font-semibold">{rule.pattern}</span>
                          <span className="text-[#64748B] mx-1.5">→</span>
                          <span className="text-emerald-300">{rule.spokenAs}</span>
                        </div>
                        <div className="text-[10px] text-[#64748B]">
                          {rule.bookId ? 'Bu kitap' : 'Tüm kitaplar'}
                          {rule.wholeWord ? ' · Tam kelime' : ''}
                          {rule.matchCase ? ' · Harf duyarlı' : ''}
                        </div>
                      </div>
                    </label>

                    <button
                      type="button"
                      onClick={() => handleDeleteRule(rule.id)}
                      aria-label={`${rule.pattern} kuralını sil`}
                      className="w-8 h-8 rounded-lg hover:bg-red-500/15 text-red-400 flex items-center justify-center shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Live Test & Listen */}
          <div className="p-3.5 rounded-xl bg-[#09080E]/85 border border-[#2A2442] space-y-2.5">
            <div className="text-xs font-semibold text-[#94A3B8]">Anlık Sesli Test</div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={testInput}
                onChange={(e) => setTestInput(e.target.value)}
                aria-label="Test cümlesi"
                className="flex-1 min-h-[38px] bg-[#12101E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-1.5 text-xs sm:text-sm outline-none"
              />
              <button
                type="button"
                onClick={handleTestListen}
                className={`min-h-[38px] px-4 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 ${
                  testingAudio
                    ? 'bg-red-600/25 border border-red-500/40 text-red-200'
                    : 'bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white shadow-[0_0_14px_rgba(139,92,246,0.35)]'
                }`}
              >
                {testingAudio ? (
                  <>
                    <Square className="w-3.5 h-3.5 fill-current" />
                    <span>Durdur</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="w-4 h-4" />
                    <span>Dinle</span>
                  </>
                )}
              </button>
            </div>
            <div className="text-[11px] text-[#94A3B8]">
              Seslendiriciye giden:{' '}
              <span className="text-emerald-300 font-medium">{previewTransformed}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
