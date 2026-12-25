import React, { useRef, useState } from 'react';
import { Printer } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { useData } from '../../../context/DataContext';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleDate, formatLocaleNumber } from '../../../i18n/translator';
import type { Product } from '../../../types';
import { exportHtmlToPdf } from '../../common/PdfExporter';
import { QuickAddProductModal } from '../../common/QuickAddProductModal';

export interface MobileAddProductModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved?: (productName: string) => void;
  editProduct?: Product | null;
  onProductUpdated?: (product: Product) => void;
}

interface SavedMobileProductSummary {
  id: string;
  name: string;
  code: string;
  barcode: string;
  baseUnit: string;
  sellingPrice: number;
  wholesaleSellingPrice: number;
  retailSellingPrice: number;
  wholesaleVisible: boolean;
  retailVisible: boolean;
}

export const MobileAddProductModal: React.FC<MobileAddProductModalProps> = ({
  isOpen,
  onClose,
  onSaved,
  editProduct = null,
  onProductUpdated,
}) => {
  const { currentUser, hasPermission } = useAuth();
  const { settings } = useData();
  const { t, dir } = usePreferences();
  const canPrintDoc = currentUser?.role === 'admin' || hasPermission('canPrint');
  const idempotencyKeyRef = useRef<string>('');
  const [lastSaved, setLastSaved] = useState<SavedMobileProductSummary | null>(null);

  const captureSummary = (product: Product): SavedMobileProductSummary => {
    idempotencyKeyRef.current = `PRD-MOB-${product.id}-${Date.now().toString(36)}`;
    return {
      id: product.id,
      name: product.name,
      code: product.code || '',
      barcode: product.barcode || '',
      baseUnit: product.baseUnit || 'قطعة',
      sellingPrice: Number(product.sellingPrice || 0),
      wholesaleSellingPrice: Number(product.wholesaleSellingPrice ?? product.sellingPrice ?? 0),
      retailSellingPrice: Number(product.retailSellingPrice ?? product.sellingPrice ?? 0),
      wholesaleVisible: product.wholesaleVisible !== false,
      retailVisible: product.retailVisible !== false,
    };
  };

  const handlePrintSummary = (summary: SavedMobileProductSummary) => {
    if (!canPrintDoc) return;
    exportHtmlToPdf({
      printRole: 'admin',
      docTypeCategory: 'all',
      title: t('بطاقة صنف', 'Product Card'),
      companyName: settings.companyName || 'TEJARTY STORE',
      docNumber: summary.code || summary.id,
      dateRangeText: formatLocaleDate(new Date()),
      tableHeaders: [t('البيان', 'Field'), t('القيمة', 'Value')],
      tableRows: [
        [t('الاسم', 'Name'), summary.name],
        [t('الكود', 'Code'), summary.code],
        [t('الباركود', 'Barcode'), summary.barcode || '—'],
        [t('الوحدة', 'Unit'), summary.baseUnit],
        [
          t('سعر الجملة', 'Wholesale'),
          `${formatLocaleNumber(summary.wholesaleSellingPrice)} (${summary.wholesaleVisible ? t('ظاهر', 'Visible') : t('مخفي', 'Hidden')})`,
        ],
        [
          t('سعر القطاعي', 'Retail'),
          `${formatLocaleNumber(summary.retailSellingPrice)} (${summary.retailVisible ? t('ظاهر', 'Visible') : t('مخفي', 'Hidden')})`,
        ],
      ],
    });
  };

  if (!isOpen && !lastSaved) return null;

  return (
    <>
      <QuickAddProductModal
        isOpen={isOpen}
        onClose={onClose}
        editProduct={editProduct}
        mode="default"
        allowOpeningStock
        onProductCreated={(created) => {
          const summary = captureSummary(created);
          setLastSaved(summary);
          onSaved?.(created.name);
        }}
        onProductUpdated={(updated) => {
          const summary = captureSummary(updated);
          setLastSaved(summary);
          onProductUpdated?.(updated);
          onSaved?.(updated.name);
        }}
      />
      {!isOpen && lastSaved && canPrintDoc && (
        <div
          dir={dir}
          className="fixed bottom-20 inset-x-3 z-[120] rounded-xl bg-[#011E58] text-white px-3 py-2.5 shadow-xl flex items-center justify-between gap-2 text-xs"
        >
          <span className="font-bold truncate">
            {t(`تم حفظ الصنف: ${lastSaved.name}`, `Saved product: ${lastSaved.name}`)}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => handlePrintSummary(lastSaved)}
              className="h-7 px-2.5 rounded-lg bg-white/15 hover:bg-white/25 font-bold flex items-center gap-1 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>{t('طباعة', 'Print')}</span>
            </button>
            <button
              type="button"
              onClick={() => setLastSaved(null)}
              className="h-7 px-2 rounded-lg bg-white/10 hover:bg-white/20 font-bold cursor-pointer"
            >
              {t('إغلاق', 'Close')}
            </button>
          </div>
        </div>
      )}
    </>
  );
};
