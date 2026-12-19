import { BookOpen, Globe } from 'lucide-react';

export type MainTab = 'library' | 'scraper';

interface MainTabBarProps {
  activeTab: MainTab;
  onChangeTab: (tab: MainTab) => void;
  isDownloading?: boolean;
  downloadLabel?: string;
}

export function MobileBottomTabBar({
  activeTab,
  onChangeTab,
  isDownloading = false
}: MainTabBarProps) {
  return (
    <nav
      aria-label="Ana Bölümler"
      className="md:hidden fixed bottom-0 left-0 right-0 z-30 h-[calc(58px+var(--safe-bottom))] pb-[var(--safe-bottom)] bg-[#09080E]/92 cream:bg-[#FBF7F0]/95 backdrop-blur-xl border-t border-[#2A2442] cream:border-[#E2D8C8] grid grid-cols-2"
    >
      <button
        type="button"
        onClick={() => onChangeTab('library')}
        aria-current={activeTab === 'library' ? 'page' : undefined}
        className={`relative flex flex-col items-center justify-center gap-0.5 transition-colors ${
          activeTab === 'library'
            ? 'text-[#A855F7] cream:text-[#6D28D9] font-semibold'
            : 'text-[#94A3B8] cream:text-[#6B6056] hover:text-[#E2E8F0] cream:hover:text-[#241E1A]'
        }`}
      >
        {activeTab === 'library' && (
          <span
            className="absolute top-0 w-10 h-0.5 rounded-full bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] shadow-[0_0_10px_rgba(168,85,247,0.8)]"
            aria-hidden="true"
          />
        )}
        <BookOpen className="w-5 h-5" aria-hidden="true" />
        <span className="text-[11px] tracking-tight">Kütüphane</span>
      </button>

      <button
        type="button"
        onClick={() => onChangeTab('scraper')}
        aria-current={activeTab === 'scraper' ? 'page' : undefined}
        className={`relative flex flex-col items-center justify-center gap-0.5 transition-colors ${
          activeTab === 'scraper'
            ? 'text-[#A855F7] cream:text-[#6D28D9] font-semibold'
            : 'text-[#94A3B8] cream:text-[#6B6056] hover:text-[#E2E8F0] cream:hover:text-[#241E1A]'
        }`}
      >
        {activeTab === 'scraper' && (
          <span
            className="absolute top-0 w-10 h-0.5 rounded-full bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] shadow-[0_0_10px_rgba(168,85,247,0.8)]"
            aria-hidden="true"
          />
        )}
        <span className="relative inline-flex">
          <Globe className="w-5 h-5" aria-hidden="true" />
          {isDownloading && (
            <span
              className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-[#A855F7] animate-pulse shadow-[0_0_8px_rgba(168,85,247,0.9)]"
              aria-hidden="true"
            />
          )}
        </span>
        <span className="text-[11px] tracking-tight">Web'den Ekle</span>
      </button>
    </nav>
  );
}

export function DesktopTopTabs({
  activeTab,
  onChangeTab,
  isDownloading = false,
  downloadLabel
}: MainTabBarProps) {
  return (
    <nav
      aria-label="Ana Bölümler"
      className="hidden md:flex items-center gap-1 p-1 rounded-xl bg-[#12101E]/85 cream:bg-[#EFE7D9] backdrop-blur-md border border-[#2A2442] cream:border-[#E2D8C8]"
    >
      <button
        type="button"
        onClick={() => onChangeTab('library')}
        aria-current={activeTab === 'library' ? 'page' : undefined}
        className={`min-h-[36px] px-3.5 py-1.5 rounded-lg text-sm font-medium inline-flex items-center gap-2 transition-all whitespace-nowrap shrink-0 ${
          activeTab === 'library'
            ? 'bg-gradient-to-r from-[#8B5CF6]/25 to-[#A855F7]/20 cream:bg-[#FFFFFF] border border-[#8B5CF6]/50 cream:border-[#7C3AED]/40 text-[#E2E8F0] cream:text-[#241E1A] shadow-[0_0_14px_rgba(139,92,246,0.22)] cream:shadow-xs'
            : 'border border-transparent text-[#94A3B8] cream:text-[#6B6056] hover:text-[#E2E8F0] cream:hover:text-[#241E1A]'
        }`}
      >
        <BookOpen className={`w-4 h-4 ${activeTab === 'library' ? 'text-[#A855F7] cream:text-[#6D28D9]' : ''}`} aria-hidden="true" />
        <span>Kütüphane</span>
      </button>

      <button
        type="button"
        onClick={() => onChangeTab('scraper')}
        aria-current={activeTab === 'scraper' ? 'page' : undefined}
        className={`min-h-[36px] px-3.5 py-1.5 rounded-lg text-sm font-medium inline-flex items-center gap-2 transition-all whitespace-nowrap shrink-0 ${
          activeTab === 'scraper'
            ? 'bg-gradient-to-r from-[#8B5CF6]/25 to-[#A855F7]/20 cream:bg-[#FFFFFF] border border-[#8B5CF6]/50 cream:border-[#7C3AED]/40 text-[#E2E8F0] cream:text-[#241E1A] shadow-[0_0_14px_rgba(139,92,246,0.22)] cream:shadow-xs'
            : 'border border-transparent text-[#94A3B8] cream:text-[#6B6056] hover:text-[#E2E8F0] cream:hover:text-[#241E1A]'
        }`}
      >
        <Globe className={`w-4 h-4 ${activeTab === 'scraper' ? 'text-[#A855F7] cream:text-[#6D28D9]' : ''}`} aria-hidden="true" />
        <span>Web'den Ekle</span>
        {isDownloading && (
          <span className="inline-flex items-center gap-1 text-[11px] text-[#C4B5FD] cream:text-[#6D28D9] tabular-nums">
            <span className="w-1.5 h-1.5 rounded-full bg-[#A855F7] cream:bg-[#7C3AED] animate-pulse" />
            {downloadLabel || ''}
          </span>
        )}
      </button>
    </nav>
  );
}
