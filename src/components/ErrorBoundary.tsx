import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Home, RefreshCw, RotateCcw } from 'lucide-react';
import { resetAllAppSettings } from '../utils/resetSettings';

export interface ErrorBoundaryProps {
  children: ReactNode;
  variant?: 'fullscreen' | 'modal';
  title?: string;
  description?: string;
  resetKey?: string | number | boolean;
  onReturnToLibrary?: () => void;
  onResetSettings?: () => void;
  onCloseBackdrop?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  errorName: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    errorName: ''
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorName: error?.name || 'RenderError',
      errorMessage:
        error?.message || 'Görünüm yüklenirken beklenmeyen bir hata oluştu.'
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info?.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({
        hasError: false,
        errorMessage: '',
        errorName: ''
      });
    }
  }

  private handleRetry = (): void => {
    this.setState(
      {
        hasError: false,
        errorMessage: '',
        errorName: ''
      },
      () => {
        if (this.props.onReturnToLibrary) {
          this.props.onReturnToLibrary();
        } else if (typeof window !== 'undefined') {
          window.location.reload();
        }
      }
    );
  };

  private handleReturnToLibrary = (): void => {
    this.setState(
      {
        hasError: false,
        errorMessage: '',
        errorName: ''
      },
      () => {
        this.props.onReturnToLibrary?.();
      }
    );
  };

  private handleResetSettings = (): void => {
    resetAllAppSettings({ clearApiKeys: false });
    this.props.onResetSettings?.();
    this.setState({
      hasError: false,
      errorMessage: '',
      errorName: ''
    });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const {
      variant = 'fullscreen',
      title = 'Bir Görünüm Hatası Oluştu',
      description = 'Arayüz oluşturulurken beklenmeyen bir hata yakalandı. Kitaplarınız ve okuma ilerlemeniz güvendedir.',
      onCloseBackdrop
    } = this.props;

    const card = (
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="error-boundary-title"
        className="relative z-10 w-full max-w-md rounded-2xl bg-[#12101E] cream:bg-[#FBF7F0] neon-green:bg-[#0E1713] border border-red-500/45 cream:border-red-300 shadow-[0_18px_50px_rgba(0,0,0,0.8)] cream:shadow-xl p-5 space-y-4 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] pointer-events-auto"
      >
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-red-500/15 cream:bg-[#FEE2E2] border border-red-500/40 cream:border-red-300 flex items-center justify-center shrink-0">
            <AlertTriangle className="w-5 h-5 text-red-400 cream:text-[#B91C1C]" aria-hidden="true" />
          </div>
          <div className="space-y-1 min-w-0">
            <h2
              id="error-boundary-title"
              className="font-brand-gothic text-base font-bold text-[#F8FAFC] cream:text-[#1A1512] neon-green:text-[#F4FBF6]"
            >
              {title}
            </h2>
            <p className="text-xs text-[#94A3B8] cream:text-[#5C5147] neon-green:text-[#8AA696] leading-relaxed">{description}</p>
          </div>
        </div>

        <div className="rounded-xl bg-[#09080E] cream:bg-[#FEE2E2] neon-green:bg-[#070C0A] border border-[#2A2442] cream:border-red-300 neon-green:border-red-500/35 px-3 py-2.5 text-xs font-mono text-[#FCA5A5] cream:text-[#991B1B] break-words max-h-36 overflow-y-auto">
          {this.state.errorName ? `${this.state.errorName}: ` : ''}
          {this.state.errorMessage || 'Bilinmeyen hata'}
        </div>

        <div className="space-y-2 pt-1">
          <button
            type="button"
            onClick={this.handleRetry}
            className="min-h-[44px] w-full px-4 py-2 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 shadow-[0_0_16px_rgba(139,92,246,0.3)] transition-all"
          >
            <RefreshCw className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Yeniden Dene</span>
          </button>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={this.handleReturnToLibrary}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] cream:bg-[#FFFFFF] cream:hover:bg-[#EFE7D9] neon-green:bg-[#13201A] neon-green:hover:bg-[#192B23] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
            >
              <Home className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Kütüphaneye Dön</span>
            </button>

            <button
              type="button"
              onClick={this.handleResetSettings}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] cream:bg-[#FFFFFF] cream:hover:bg-[#EFE7D9] neon-green:bg-[#13201A] neon-green:hover:bg-[#192B23] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
            >
              <RotateCcw className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0" aria-hidden="true" />
              <span>Ayarları Sıfırla</span>
            </button>
          </div>
        </div>
      </div>
    );

    if (variant === 'modal') {
      return (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
          <div
            className="fixed inset-0 z-0 bg-black/80 backdrop-blur-sm"
            aria-hidden="true"
            onClick={onCloseBackdrop || this.handleReturnToLibrary}
          />
          {card}
        </div>
      );
    }

    return (
      <div className="min-h-dvh w-full bg-[#09080E] cream:bg-[#FBF7F0] neon-green:bg-[#070C0A] text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] flex items-center justify-center p-4">
        {card}
      </div>
    );
  }
}
