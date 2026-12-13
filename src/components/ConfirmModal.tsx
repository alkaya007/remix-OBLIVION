import { useEffect } from 'react';
import { X } from 'lucide-react';

interface ConfirmModalProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onDismiss?: () => void;
}

export function ConfirmModal({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Vazgeç',
  destructive = false,
  onConfirm,
  onCancel,
  onDismiss
}: ConfirmModalProps) {
  const handleDismiss = onDismiss || onCancel;

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleDismiss();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, handleDismiss]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleDismiss();
      }}
    >
      <div className="w-full max-w-md rounded-2xl bg-[#12101E]/95 backdrop-blur-xl border border-[#2A2442] p-5 shadow-[0_16px_48px_rgba(0,0,0,0.7)]">
        <div className="flex items-start justify-between gap-3 mb-3">
          <h3 id="confirm-modal-title" className="font-brand-gothic text-base font-bold text-[#E2E8F0]">
            {title}
          </h3>
          <button
            type="button"
            onClick={handleDismiss}
            className="min-h-[40px] min-w-[40px] -mt-2 -mr-2 rounded-full flex items-center justify-center text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] transition-colors"
            aria-label="Kapat"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-sm text-[#94A3B8] whitespace-pre-line leading-relaxed mb-5">
          {description}
        </p>

        <div className="flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-sm font-medium text-[#E2E8F0] transition-colors whitespace-nowrap"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold text-white transition-all whitespace-nowrap ${
              destructive
                ? 'bg-red-600 hover:bg-red-500'
                : 'bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] shadow-[0_0_16px_rgba(139,92,246,0.38)]'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
