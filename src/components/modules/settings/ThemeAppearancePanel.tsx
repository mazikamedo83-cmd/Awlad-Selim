import React from 'react';
import { CalendarDays, Sparkles, MoonStar, PartyPopper, Sun, Snowflake, Flag, RotateCcw, WandSparkles } from 'lucide-react';
import { usePreferences, SeasonalThemePreference } from '../../../context/PreferencesContext';

const THEMES: Array<{ id: SeasonalThemePreference; title: string; subtitle: string; icon: React.ElementType; colors: string[] }> = [
  { id: 'auto', title: 'تلقائي حسب المناسبة', subtitle: 'يتبدل حسب التقويم والموسم', icon: CalendarDays, colors: ['#10285D', '#D7A94B', '#F5EBD3'] },
  { id: 'classic', title: 'الهوية الأصلية', subtitle: 'كحلي وذهبي تجارتي ستور', icon: Sparkles, colors: ['#001868', '#0038A0', '#FFB800'] },
  { id: 'ramadan', title: 'رمضان', subtitle: 'ليلي، هلال وفوانيس بلمسة ذهبية', icon: MoonStar, colors: ['#102044', '#C99A3B', '#EAD9A5'] },
  { id: 'eid', title: 'الأعياد', subtitle: 'زمردي وذهبي واحتفالي', icon: PartyPopper, colors: ['#075B4B', '#D9B45B', '#F4E8C8'] },
  { id: 'summer', title: 'الصيف', subtitle: 'تركواز وأزرق منعش', icon: Sun, colors: ['#087E8B', '#39B9C5', '#F4D58D'] },
  { id: 'winter', title: 'الشتاء', subtitle: 'أزرق عميق وفضي هادئ', icon: Snowflake, colors: ['#142B50', '#7FABC8', '#DCE8F2'] },
  { id: 'national', title: 'المناسبات الوطنية', subtitle: 'لمسات مستوحاة من ألوان مصر', icon: Flag, colors: ['#B51F2B', '#F4F1E8', '#202A36'] },
];

export const ThemeAppearancePanel: React.FC = () => {
  const { seasonalThemePreference, activeSeasonalTheme, setSeasonalThemePreference, t } = usePreferences();
  const active = THEMES.find((item) => item.id === seasonalThemePreference) || THEMES[0];
  return (
    <section className="tejarty-theme-panel rounded-2xl border border-slate-200 dark:border-[#29436B] bg-white dark:bg-[#0E1C36] p-3 sm:p-5 space-y-4" data-testid="tejarty-theme-appearance-panel">
      <header className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-xl flex items-center justify-center bg-[var(--tejarty-theme-accent-soft)] text-[var(--tejarty-theme-accent)]"><WandSparkles className="w-5 h-5" /></div>
          <div>
            <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white">{t('مظهر وهوية تجارتي ستور', 'TEJARTY STORE Appearance')}</h3>
            <p className="text-xs text-slate-500 dark:text-slate-300 mt-1">{t('اختار شكل البرنامج أو اتركه يتجدد تلقائيًا حسب المواسم والمناسبات.', 'Choose a look or let the app adapt automatically to seasons and occasions.')}</p>
          </div>
        </div>
        <span className="text-[10px] px-2 py-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold">{t('الثيم النشط', 'Active theme')}: {THEMES.find((x) => x.id === activeSeasonalTheme)?.title}</span>
      </header>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
        {THEMES.map((theme) => {
          const Icon = theme.icon;
          const selected = seasonalThemePreference === theme.id;
          return (
            <button key={theme.id} type="button" onClick={() => setSeasonalThemePreference(theme.id)} aria-pressed={selected}
              className={`text-right rounded-xl border-2 p-3 transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${selected ? 'border-[var(--tejarty-theme-accent)] bg-[var(--tejarty-theme-accent-soft)] shadow-sm' : 'border-slate-200 dark:border-[#29436B] hover:border-slate-400 dark:hover:border-[#5477A8]'}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 font-black text-sm text-slate-900 dark:text-white"><Icon className="w-4 h-4" />{theme.title}</span>
                {selected && <span className="text-[10px] font-black text-[var(--tejarty-theme-accent)]">✓ {t('محدد', 'Selected')}</span>}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-300 mt-1.5">{theme.subtitle}</p>
              <div className="flex gap-1.5 mt-3" aria-hidden="true">{theme.colors.map((color) => <span key={color} className="h-2.5 flex-1 rounded-full" style={{ backgroundColor: color }} />)}</div>
            </button>
          );
        })}
      </div>
      <div className="rounded-xl p-3 border border-[var(--tejarty-theme-border)] bg-[var(--tejarty-theme-accent-soft)] flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs">
          <div className="font-black text-slate-900 dark:text-white">{t('المعاينة والتطبيق', 'Preview & apply')}</div>
          <div className="text-slate-600 dark:text-slate-300 mt-1">{seasonalThemePreference === 'auto' ? t('يتم اختيار رمضان والعيد بالتقويم الهجري، وباقي المواسم والمناسبات بالتقويم الميلادي.', 'Ramadan and Eid follow the Hijri calendar; other seasons and national occasions follow the Gregorian calendar.') : t('تم تطبيق الاختيار على واجهة البرنامج الحالية.', 'The selected theme is applied to the current app interface.')}</div>
        </div>
        {seasonalThemePreference !== 'auto' && <button type="button" onClick={() => setSeasonalThemePreference('auto')} className="px-3 py-2 rounded-lg bg-white dark:bg-[#12294A] border border-[var(--tejarty-theme-border)] text-xs font-black text-slate-800 dark:text-white inline-flex items-center gap-1.5"><RotateCcw className="w-3.5 h-3.5" />{t('العودة للتلقائي', 'Back to automatic')}</button>}
      </div>
      <p className="text-[10px] text-slate-500 dark:text-slate-400">{t('الثيمات تغيّر الألوان واللمسات البصرية فقط؛ ولا تغيّر بيانات أو صلاحيات أو فواتير أو إعدادات الطباعة.', 'Themes only change visual styling; they do not affect data, permissions, invoices, or print settings.')}</p>
    </section>
  );
};
