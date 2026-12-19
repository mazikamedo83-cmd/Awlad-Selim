import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  bodyClassName?: string;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '6xl' | '7xl';
}

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  children,
  footer,
  bodyClassName = '',
  maxWidth = '2xl',
}) => {
  const { dir, t } = usePreferences();
  const dialogRef = React.useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // Do not close the modal if an inner dropdown, context menu, or row-edit layer is active
      if (document.querySelector('[data-escape-layer="true"]')) return;
      // Only close the topmost open modal when modals are stacked
      const dialogs = Array.from(document.querySelectorAll('[data-modal-dialog="true"]'));
      if (dialogs.length > 0 && dialogs[dialogs.length - 1] !== dialogRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    if (isOpen) {
      document.body.style.overflow = 'hidden';
      window.addEventListener('keydown', handleKeyDown, false);
    }
    return () => {
      document.body.style.overflow = 'unset';
      window.removeEventListener('keydown', handleKeyDown, false);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const maxWidthClass = {
    sm: 'sm:max-w-sm',
    md: 'sm:max-w-md',
    lg: 'sm:max-w-lg',
    xl: 'sm:max-w-xl',
    '2xl': 'sm:max-w-2xl',
    '3xl': 'sm:max-w-3xl',
    '4xl': 'sm:max-w-4xl',
    '6xl': 'sm:max-w-6xl',
    '7xl': 'sm:max-w-[96vw] xl:max-w-7xl',
  }[maxWidth];

  return (
    <div dir={dir} className="fixed inset-0 z-50 overflow-y-auto no-print">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/60 dark:bg-[#040B17]/75 backdrop-blur-xs transition-opacity"
        onClick={onClose}
      />

      <div className="flex min-h-full items-center justify-center p-1.5 sm:p-2 text-start">
        <div
          ref={dialogRef}
          data-modal-dialog="true"
          role="dialog"
          aria-modal="true"
          className={`relative w-full max-w-[calc(100vw-0.75rem)] ${maxWidthClass} max-h-[92dvh] flex flex-col transform rounded-lg bg-white dark:bg-[#0E1C36] shadow-2xl transition-all border border-slate-200 dark:border-[#21375C] overflow-hidden`}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Sticky Header */}
          <div className="shrink-0 flex items-center justify-between border-b border-[var(--tejarty-royal-700)]/20 dark:border-[#2A4D86] bg-[var(--tejarty-navy-900)] dark:bg-[#132952] text-white px-2.5 sm:px-3 py-2 gap-2">
            <div className="min-w-0">
              <h3 className="text-xs sm:text-sm font-black text-white truncate">{title}</h3>
              {subtitle && <p className="text-[11px] text-blue-100 mt-0.5 line-clamp-1">{subtitle}</p>}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 min-w-[30px] min-h-[30px] flex items-center justify-center text-white/80 hover:bg-white/15 hover:text-white transition-colors shrink-0 cursor-pointer"
              aria-label={t('إغلاق', 'Close')}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Scrollable Content */}
          <div className={`flex-1 min-h-0 overflow-y-auto overscroll-contain p-2.5 sm:p-3 ${bodyClassName}`}>
            {children}
          </div>

          {/* Optional Sticky Footer */}
          {footer && (
            <div className="shrink-0 border-t border-slate-200 dark:border-[#21375C] bg-slate-50/95 dark:bg-[#10203D] px-2.5 sm:px-3 py-2 pb-[calc(0.5rem+var(--tejarty-safe-bottom))]">
              {footer}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
