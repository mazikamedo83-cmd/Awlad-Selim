import React from 'react';
import { usePreferences } from '../../context/PreferencesContext';

interface FontSizeControlsProps {
  className?: string;
}

export const FontSizeControls: React.FC<FontSizeControlsProps> = ({ className = '' }) => {
  const {
    fontScalePercent,
    canDecreaseFontScale,
    canIncreaseFontScale,
    decreaseFontScale,
    increaseFontScale,
    t,
  } = usePreferences();

  return (
    <div
      data-testid="home-font-size-controls"
      className={`flex items-center justify-end no-print ${className}`.trim()}
    >
      <div
        dir="ltr"
        role="group"
        aria-label={t('التحكم في حجم الخط', 'Font size controls')}
        className="inline-flex items-center gap-1"
      >
        <button
          type="button"
          data-testid="font-scale-decrease"
          onClick={decreaseFontScale}
          disabled={!canDecreaseFontScale}
          aria-label={t('تصغير حجم الخط', 'Decrease font size')}
          title={`${t('تصغير حجم الخط', 'Decrease font size')} (${fontScalePercent}%)`}
          className="awlad-font-ctl-btn h-7 min-w-[30px] px-1.5 rounded-md border border-[#002070] dark:border-[#3B82F6]/45 bg-[#002888] hover:bg-[#0038A0] active:bg-[#001868] dark:bg-[#0E4BB8] dark:hover:bg-[#195FD6] text-white font-black inline-flex items-center justify-center shadow-2xs transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed select-none"
        >
          <span>T−</span>
        </button>
        <button
          type="button"
          data-testid="font-scale-increase"
          onClick={increaseFontScale}
          disabled={!canIncreaseFontScale}
          aria-label={t('تكبير حجم الخط', 'Increase font size')}
          title={`${t('تكبير حجم الخط', 'Increase font size')} (${fontScalePercent}%)`}
          className="awlad-font-ctl-btn h-7 min-w-[30px] px-1.5 rounded-md border border-[#002070] dark:border-[#3B82F6]/45 bg-[#002888] hover:bg-[#0038A0] active:bg-[#001868] dark:bg-[#0E4BB8] dark:hover:bg-[#195FD6] text-white font-black inline-flex items-center justify-center shadow-2xs transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed select-none"
        >
          <span>T+</span>
        </button>
      </div>
    </div>
  );
};
