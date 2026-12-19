import { useState } from 'react';
import { Download, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../utils/pwa';

interface PWAInstallButtonProps {
  variant?: 'header' | 'card';
}

export function PWAInstallButton({ variant = 'header' }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (!isInstallable && !isIOS) {
    return null;
  }

  const handleClick = () => {
    if (isInstallable) {
      void install();
    } else if (isIOS) {
      setShowIOSGuide(true);
    }
  };

  return (
    <>
      {variant === 'card' ? (
        <div className="rounded-xl bg-[#0D0B16]/85 border border-[#2A2442] p-3.5 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#E2E8F0]">
            <Smartphone className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
            <span>Uygulamayı Cihaza Kur</span>
          </div>
          <p className="text-[11px] text-[#94A3B8] leading-snug">
            OBLIVION&apos;ı ana ekrana kurarak çevrimdışı tam ekran okuyucu olarak kullanabilir ve
            diğer tarayıcılardan doğrudan bölüm linki paylaşabilirsiniz.
          </p>
          <button
            type="button"
            onClick={handleClick}
            className="min-h-[38px] w-full px-3 py-2 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-[0_0_16px_rgba(139,92,246,0.3)] transition-all"
          >
            {isIOS ? <Share className="w-3.5 h-3.5" /> : <Download className="w-3.5 h-3.5" />}
            <span>{isIOS ? 'iPhone / iPad Ana Ekrana Ekle' : 'Uygulamayı Yükle'}</span>
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={handleClick}
          aria-label="Uygulamayı Cihaza Yükle"
          title="OBLIVION'ı cihazına PWA olarak yükle"
          className="min-h-[40px] min-w-[40px] sm:min-h-[42px] sm:px-3 rounded-xl bg-[#8B5CF6]/18 hover:bg-[#8B5CF6]/28 border border-[#8B5CF6]/45 text-[#E2E8F0] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
        >
          <Smartphone className="w-4 h-4 text-[#C4B5FD]" aria-hidden="true" />
          <span className="hidden lg:inline">Yükle</span>
        </button>
      )}

      {showIOSGuide && (
        <div
          className="fixed inset-0 z-[80] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Ana Ekrana Ekleme Rehberi"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowIOSGuide(false);
          }}
        >
          <div className="w-full max-w-sm rounded-2xl bg-[#12101E] border border-[#2A2442] shadow-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[#2A2442] flex items-center justify-between">
              <h3 className="font-brand-gothic text-sm font-bold text-[#E2E8F0]">
                iOS Ana Ekrana Ekleme
              </h3>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                aria-label="Kapat"
                className="w-8 h-8 rounded-full hover:bg-[#1A172B] text-[#94A3B8] hover:text-[#E2E8F0] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs text-[#CBD5E1] leading-relaxed">
              <p>
                1. Safari araç çubuğundaki <strong className="text-[#E2E8F0]">Paylaş</strong>{' '}
                simgesine dokunun.
              </p>
              <p>
                2. Aşağı kaydırıp{' '}
                <strong className="text-[#E2E8F0]">Ana Ekrana Ekle</strong> seçeneğine dokunun.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="min-h-[40px] w-full rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] text-white font-semibold"
              >
                Anladım
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-[calc(70px+var(--safe-bottom))] md:bottom-4 left-3 z-30 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#12101E]/95 cream:bg-[#FEF3C7]/96 neon-green:bg-[#0E1713]/95 border border-amber-500/45 cream:border-amber-500/50 neon-green:border-amber-400/45 text-[#FDE68A] cream:text-[#78350F] text-[11px] font-medium shadow-lg backdrop-blur-md pointer-events-none"
    >
      <WifiOff className="w-3.5 h-3.5 text-amber-400 cream:text-[#B45309] shrink-0" aria-hidden="true" />
      <span>Çevrimdışı Mod — Önbellek kullanılıyor</span>
    </div>
  );
}
