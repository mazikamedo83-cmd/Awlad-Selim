import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { usePreferences } from '../../../context/PreferencesContext';
import { MinOrderSettingsPanel } from './marketing/MinOrderSettingsPanel';

export const MinOrderSettingsView: React.FC = () => {
  const { t, dir } = usePreferences();

  return (
    <div dir={dir} className="space-y-3 pb-4">
      <div className="bg-white dark:bg-[#0E1C36] rounded-xl border border-slate-200 dark:border-[#21375C] p-3 sm:p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-[#0B3C91] dark:bg-[#1659C8] text-white flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-base sm:text-lg font-black text-slate-900 dark:text-[#F3F7FC] leading-tight">
              {t('الحد الأدنى للطلب', 'Minimum Order Settings')}
            </h1>
            <p className="text-[11px] sm:text-xs text-slate-500 dark:text-[#9DB4D6] mt-0.5">
              {t(
                'لا يوجد حد عام؛ يتم تحديد حد مستقل لكل عميل عند تفعيله أو تعديل حسابه، مع الحفاظ على العملاء بلا حد.',
                'No global minimum; assign an individual EGP limit when activating or editing each customer, while leaving other customers unrestricted.'
              )}
            </p>
          </div>
        </div>
      </div>

      <MinOrderSettingsPanel />
    </div>
  );
};
