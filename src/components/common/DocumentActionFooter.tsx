import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  FilePlus2,
  Loader2,
  Lock,
  Printer,
  Save,
  Send,
  X,
} from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';

export interface SavedDocumentMeta {
  docNumber: string;
  docTypeLabel?: string;
  statusLabel?: string;
  isDraft?: boolean;
}

export interface DocumentActionFooterProps {
  isSaving?: boolean;
  canSave?: boolean;
  saveDisabled?: boolean;
  saveDisabledReason?: string;
  canPrint?: boolean;
  printDisabledReason?: string;
  savedDoc?: SavedDocumentMeta | null;
  isDirtyAfterSave?: boolean;
  allowSaveWhenSavedDraft?: boolean;
  onSave?: () => void | Promise<void>;
  saveLabel?: string;
  onSaveDraft?: () => void | Promise<void>;
  saveDraftLabel?: string;
  canSaveDraft?: boolean;
  onPrint?: () => void;
  printLabel?: string;
  onNewDocument?: () => void;
  newDocumentLabel?: string;
  onClose?: () => void;
  closeLabel?: string;
  onCancel?: () => void;
  compact?: boolean;
  extraSummary?: React.ReactNode;
}

export const DocumentActionFooter: React.FC<DocumentActionFooterProps> = ({
  isSaving = false,
  canSave = true,
  saveDisabled = false,
  saveDisabledReason,
  canPrint = true,
  printDisabledReason,
  savedDoc = null,
  isDirtyAfterSave = false,
  allowSaveWhenSavedDraft = false,
  onSave,
  saveLabel,
  onSaveDraft,
  saveDraftLabel,
  canSaveDraft = true,
  onPrint,
  printLabel,
  onNewDocument,
  newDocumentLabel,
  onClose,
  closeLabel,
  onCancel,
  compact = false,
  extraSummary,
}) => {
  const { t } = usePreferences();
  const [localSubmitting, setLocalSubmitting] = useState(false);
  const submitLockRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const effectiveSaving = Boolean(isSaving || localSubmitting);

  const alreadySavedLocked = Boolean(
    savedDoc &&
      !isDirtyAfterSave &&
      !(allowSaveWhenSavedDraft && savedDoc.isDraft)
  );

  const isSaveBlocked =
    !onSave ||
    !canSave ||
    Boolean(saveDisabled) ||
    effectiveSaving ||
    alreadySavedLocked;

  const isDraftBlocked =
    !onSaveDraft ||
    !canSaveDraft ||
    Boolean(saveDisabled) ||
    effectiveSaving ||
    alreadySavedLocked;

  const isPrintEnabled = Boolean(
    onPrint &&
      canPrint &&
      savedDoc &&
      !isDirtyAfterSave &&
      !effectiveSaving
  );

  const handleCloseAction = onClose || onCancel;

  const resolvedSaveTitle = !canSave
    ? saveDisabledReason ||
      t('ليس لديك صلاحية تنفيذ هذه العملية', 'You do not have permission to perform this action')
    : alreadySavedLocked
    ? t(
        'تم حفظ المستند بالفعل — يمكنك الطباعة أو إنشاء مستند جديد',
        'Document already saved — print or start a new document'
      )
    : saveDisabled
    ? saveDisabledReason ||
      t('يرجى استكمال البيانات المطلوبة قبل الحفظ', 'Please complete required fields before saving')
    : saveLabel || t('حفظ', 'Save');

  const resolvedPrintTitle = !canPrint
    ? printDisabledReason ||
      t('ليس لديك صلاحية طباعة المستندات', 'You do not have permission to print documents')
    : isDirtyAfterSave
    ? t('تم تعديل البيانات — احفظ المستند أولاً للطباعة', 'Changes detected — save document first to print')
    : !savedDoc
    ? printDisabledReason ||
      t('احفظ المستند أولاً لتفعيل الطباعة', 'Save the document first to enable printing')
    : printLabel || t('طباعة', 'Print');

  const handleTriggerSave = async (action?: () => void | Promise<void>) => {
    if (!action || submitLockRef.current || effectiveSaving) return;
    submitLockRef.current = true;
    setLocalSubmitting(true);
    try {
      await Promise.resolve(action());
    } finally {
      submitLockRef.current = false;
      if (mountedRef.current) {
        setLocalSubmitting(false);
      }
    }
  };

  const btnSizeClass = compact
    ? 'min-h-[34px] px-2.5 py-1.5 text-[11px]'
    : 'min-h-[38px] px-3 py-1.5 text-xs';

  const visiblePermissionWarning =
    (!canSave && saveDisabledReason) ||
    (canSave && saveDisabled && !alreadySavedLocked && saveDisabledReason) ||
    (!canPrint && printDisabledReason) ||
    '';

  return (
    <div className="w-full space-y-1.5">
      {/* Saved confirmation bar or validation/permission notice */}
      {(savedDoc || extraSummary || visiblePermissionWarning) && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            {savedDoc && (
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border font-bold ${
                  savedDoc.isDraft
                    ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700/70 text-amber-900 dark:text-amber-200'
                    : 'bg-[#EEF3FA] dark:bg-[#143682]/60 border-[#C7DAFA] dark:border-[#2B6FE0]/60 text-[#011E58] dark:text-[#DCEBFF]'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[#003589] dark:text-[#85B8FF]" />
                {savedDoc.docTypeLabel && (
                  <span className="font-semibold opacity-90">{savedDoc.docTypeLabel}:</span>
                )}
                <span className="font-mono font-black tabular-nums" dir="ltr">
                  {savedDoc.docNumber}
                </span>
                {savedDoc.statusLabel && (
                  <span className="opacity-85">• {savedDoc.statusLabel}</span>
                )}
                {isDirtyAfterSave && (
                  <span className="text-amber-700 dark:text-amber-300 font-bold">
                    ({t('تعديلات غير محفوظة', 'Unsaved edits')})
                  </span>
                )}
              </span>
            )}

            {!savedDoc && visiblePermissionWarning && (
              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 dark:text-amber-300">
                {!canSave && <Lock className="w-3 h-3 shrink-0" />}
                <span>{visiblePermissionWarning}</span>
              </span>
            )}
          </div>

          {extraSummary && <div className="shrink-0">{extraSummary}</div>}
        </div>
      )}

      {/* Independent Save & Print + Optional Actions */}
      <div className="awlad-action-bar w-full">
        {handleCloseAction && (
          <button
            type="button"
            disabled={effectiveSaving}
            onClick={handleCloseAction}
            className={`${btnSizeClass} inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5] font-bold hover:bg-slate-100 dark:hover:bg-[#1B3461] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            <X className="w-3.5 h-3.5 shrink-0" />
            <span>{closeLabel || t('إغلاق', 'Close')}</span>
          </button>
        )}

        {onNewDocument && savedDoc && (
          <button
            type="button"
            disabled={effectiveSaving}
            onClick={onNewDocument}
            className={`${btnSizeClass} inline-flex items-center justify-center gap-1.5 rounded-md border border-[#B8CEF5] dark:border-[#2B6FE0]/60 bg-[#EEF3FA] dark:bg-[#143682]/50 text-[#011E58] dark:text-[#DCEBFF] font-bold hover:bg-[#DFEAFA] dark:hover:bg-[#19429B]/70 transition-colors cursor-pointer disabled:opacity-50`}
          >
            <FilePlus2 className="w-3.5 h-3.5 shrink-0" />
            <span>{newDocumentLabel || t('مستند جديد', 'New Document')}</span>
          </button>
        )}

        {onPrint && (
          <button
            type="button"
            data-doc-print-btn="true"
            disabled={!isPrintEnabled}
            title={resolvedPrintTitle}
            onClick={() => {
              if (!isPrintEnabled) return;
              onPrint();
            }}
            className={`${btnSizeClass} inline-flex items-center justify-center gap-1.5 rounded-md border font-bold transition-colors ${
              isPrintEnabled
                ? 'border-[#011E58] dark:border-[#3D82F6] bg-white dark:bg-[#10244A] text-[#011E58] dark:text-[#E5F0FF] hover:bg-[#EEF3FA] dark:hover:bg-[#173369] cursor-pointer shadow-xs'
                : 'border-slate-200 dark:border-[#21375C] bg-slate-100 dark:bg-[#0D1A33] text-slate-400 dark:text-slate-500 cursor-not-allowed'
            }`}
          >
            <Printer className="w-3.5 h-3.5 shrink-0" />
            <span>{printLabel || t('طباعة', 'Print')}</span>
          </button>
        )}

        {onSaveDraft && canSave && (
          <button
            type="button"
            data-doc-draft-btn="true"
            disabled={isDraftBlocked}
            title={
              !canSaveDraft
                ? t('تعذر حفظ المسودة في الوضع الحالي', 'Draft save unavailable')
                : saveDraftLabel || t('حفظ كمسودة', 'Save Draft')
            }
            onClick={() => {
              if (isDraftBlocked) return;
              void handleTriggerSave(onSaveDraft);
            }}
            className={`${btnSizeClass} inline-flex items-center justify-center gap-1.5 rounded-md border border-[#003589] dark:border-[#2B6FE0] bg-[#EEF3FA] dark:bg-[#132C5C] text-[#011E58] dark:text-[#DCEBFF] font-bold hover:bg-[#DFEAFA] dark:hover:bg-[#183978] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            {effectiveSaving ? (
              <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{saveDraftLabel || t('حفظ كمسودة', 'Save Draft')}</span>
          </button>
        )}

        {onSave && (
          <button
            type="button"
            data-doc-save-btn="true"
            disabled={isSaveBlocked}
            title={resolvedSaveTitle}
            onClick={() => {
              if (isSaveBlocked) return;
              void handleTriggerSave(onSave);
            }}
            className={`${btnSizeClass} awlad-action-full-xs inline-flex items-center justify-center gap-1.5 rounded-md font-black text-white shadow-sm transition-colors ${
              isSaveBlocked
                ? 'bg-slate-400 dark:bg-slate-700 cursor-not-allowed opacity-75'
                : 'bg-[#003589] hover:bg-[#011E58] dark:bg-[#0E4BB8] dark:hover:bg-[#195FD6] cursor-pointer'
            }`}
          >
            {effectiveSaving ? (
              <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
            ) : !canSave ? (
              <Lock className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Save className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>
              {effectiveSaving
                ? t('جاري الحفظ...', 'Saving...')
                : saveLabel || t('حفظ', 'Save')}
            </span>
          </button>
        )}
      </div>
    </div>
  );
};
