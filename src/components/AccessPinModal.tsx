import { useState, type FormEvent } from 'react';
import { KeyRound, Loader2, ShieldCheck, X } from 'lucide-react';
import { verifyServerPin } from '../utils/apiAuth';

interface AccessPinModalProps {
  open: boolean;
  onSuccess: () => void;
  onCancel: () => void;
}

export function AccessPinModal({ open, onSuccess, onCancel }: AccessPinModalProps) {
  const [pin, setPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    const result = await verifyServerPin(pin);
    setSubmitting(false);

    if (!result.ok) {
      setError(result.error || 'Erişim anahtarı doğrulanamadı.');
      return;
    }
    setPin('');
    onSuccess();
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="access-pin-title"
    >
      <div className="w-full max-w-sm rounded-2xl bg-[#12101E] border border-[#2A2442] shadow-[0_20px_60px_rgba(0,0,0,0.85)] overflow-hidden">
        <div className="px-4 py-3.5 border-b border-[#2A2442] bg-[#0D0B16]/90 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-[#8B5CF6]/20 border border-[#8B5CF6]/45 flex items-center justify-center">
              <KeyRound className="w-4 h-4 text-[#C4B5FD]" aria-hidden="true" />
            </div>
            <h2 id="access-pin-title" className="font-brand-gothic text-sm font-bold text-[#E2E8F0]">
              Sunucu Erişim Anahtarı
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="İptal"
            className="min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-3.5">
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            Bu sunucuda isteğe bağlı erişim koruması etkin. Çeviri, sesli okuma ve web tarama
            özelliklerini kullanmak için PIN veya erişim anahtarını girin.
          </p>

          <input
            type="password"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            placeholder="Erişim anahtarı veya PIN"
            autoFocus
            autoComplete="current-password"
            className="w-full min-h-[42px] px-3.5 rounded-xl bg-[#0D0B16] border border-[#2A2442] focus:border-[#8B5CF6] focus:outline-none text-sm text-[#E2E8F0] placeholder-[#64748B]"
          />

          {error && (
            <div className="px-3 py-2 rounded-xl bg-red-500/15 cream:bg-[#FEE2E2] border border-red-500/40 cream:border-red-400/55 text-xs text-[#FCA5A5] cream:text-[#991B1B]">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="min-h-[40px] px-4 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#CBD5E1]"
            >
              Vazgeç
            </button>
            <button
              type="submit"
              disabled={submitting || !pin.trim()}
              className="min-h-[40px] px-4 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] disabled:opacity-50 text-xs font-semibold text-white inline-flex items-center gap-1.5"
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              <span>Doğrula</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
