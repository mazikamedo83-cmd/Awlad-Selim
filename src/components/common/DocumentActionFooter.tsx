import React from 'react';
import { CheckCircle2, FileText, Loader2, PlusCircle, Printer, Save, ShieldAlert } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';

export interface SavedDocumentMeta {
  docNumber: string;
  docTypeLabel?: string;
  statusLabel?: string;
  isDraft?: boolean;
}

export interface DocumentActionFooterProps {
  /** Whether a save/submit mutation is currently in progress (prevents duplicate saves). */
  isSaving?: boolean;
  /** Whether the user has RBAC permission + valid pre-conditions to save. */
  canSave?: boolean;
  /** Optional explicit save disable flag (e.g. missing required fields). */
  saveDisabled?: boolean;
  /** Clear user-facing explanation when saving is disabled (e.g. missing permission). */
  saveDisabledReason?: string;
  /** Whether the user has RBAC permission to print this document type. */
  canPrint?: boolean;
  /** Clear user-facing explanation when printing is disabled due to missing permission. */
  printDisabledReason?: string;
  /** Snapshot metadata returned after successful DB save. Print is ONLY enabled when this exists. */
  savedDoc?: SavedDocumentMeta | null;
  /** Marks form dirty after a previous save so stale unsaved edits cannot be printed as saved. */
  isDirtyAfterSave?: boolean;
  /** Allow clicking the final Save button even when savedDoc is an unapproved draft (Confirm action). */
  allowSaveWhenSavedDraft?: boolean;
  /** Primary Save handler — executes DB persistence only. Never opens print automatically. */
  onSave?: () => void;
  saveLabel?: string;
  /** Optional Draft Save handler. */
  onSaveDraft?: () => void;
  saveDraftLabel?: string;
  canSaveDraft?: boolean;
  /** Independent Print handler — executes ONLY against an already-saved record. */
  onPrint?: () => void;
  printLabel?: string;
  /** Optional New Document reset action after saving. */
  onNewDocument?: () => void;
  newDocumentLabel?: string;
  /** Optional Cancel / Close action. */
  onClose?: () => void;
  /** Alias for onClose. */
  onCancel?: () => void;
  closeLabel?: string;
  /** Optional extra content shown on the start side on desktop (e.g. total readout). */
  extraSummary?: React.ReactNode;
  compact?: boolean;
  className?: string;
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
  onCancel,
  closeLabel,
  extraSummary,
  compact = false,
  className = '',
}) => {
  const { t, dir } = usePreferences();

  const closeAction = onClose || onCancel;
  const hasSavedCleanDoc = Boolean(savedDoc && !isDirtyAfterSave);
  const blockRepeatSave = hasSavedCleanDoc && !(allowSaveWhenSavedDraft && savedDoc?.isDraft);
  const saveBlocked = isSaving || !canSave || saveDisabled || blockRepeatSave;
  const draftBlocked = isSaving || !canSave || !canSaveDraft || hasSavedCleanDoc;
  const printBlocked = isSaving || !hasSavedCleanDoc || !canPrint;

  const printTitle = !canPrint
    ? printDisabledReason || t('ليس لديك صلاحية طباعة هذا المستند', 'You do not have permission to print this document')
    : !hasSavedCleanDoc
    ? t('احفظ المستند أولاً لتفعيل الطباعة', 'Save the document first to enable printing')
    : t('طباعة المستند المحفوظ', 'Print saved document');

  const saveTitle = !canSave || saveDisabled
    ? saveDisabledReason || t('ليس لديك صلاحية الحفظ لهذه العملية', 'You do not have permission to save')
    : blockRepeatSave
    ? t('تم حفظ المستند بالفعل — يمكنك طباعته أو إنشاء مستند جديد', 'Document is already saved — you can print it or start a new document')
    : '';

  const btnPadding = compact ? 'px-2.5 py-1.5 text-[11px] min-h-[34px]' : 'px-3 py-1.5 text-xs min-h-[38px] sm:min-h-[34px]';

  return (
    <div dir={dir} className={`space-y-1.5 w-full ${className}`} data-document-action-footer="true">
      {/* Saved Document Confirmation Banner */}
      {savedDoc && !isDirtyAfterSave && (
        <div
          data-saved-doc-banner="true"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 dark:border-emerald-700/40 bg-emerald-50 dark:bg-emerald-950/30 px-2.5 py-1.5 text-[11px] font-bold text-emerald-900 dark:text-emerald-200"
        >
          <span className="inline-flex items-center gap-1.5 min-w-0">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="truncate">
              {savedDoc.docTypeLabel ? `${savedDoc.docTypeLabel} — ` : ''}
              {t('تم الحفظ بنجاح', 'Saved successfully')} — {t('رقم المستند:', 'Document No:')}{' '}
              <span className="font-mono font-black">{savedDoc.docNumber}</span>
            </span>
          </span>
          {savedDoc.statusLabel && (
            <span
              className={`px-2 py-0.5 rounded text-[10px] font-black shrink-0 ${
                savedDoc.isDraft
                  ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200 border border-amber-300/70'
                  : 'bg-[#003589] text-white'
              }`}
            >
              {savedDoc.statusLabel}
            </span>
          )}
        </div>
      )}

      {/* Permission / Unsaved Hint */}
      {!canSave && saveDisabledReason && (
        <div className="flex items-center gap-1.5 rounded-md border border-amber-200 dark:border-amber-700/40 bg-amber-50 dark:bg-amber-950/30 px-2.5 py-1 text-[11px] font-semibold text-amber-900 dark:text-amber-200">
          <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>{saveDisabledReason}</span>
        </div>
      )}

      {/* Footer Layout */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        {extraSummary ? <div className="min-w-0">{extraSummary}</div> : <div className="hidden sm:block" />}

        <div className="awlad-action-bar w-full sm:w-auto">
          {closeAction && (
            <button
              type="button"
              onClick={closeAction}
              disabled={isSaving}
              className={`${btnPadding} rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] text-slate-700 dark:text-[#CBD9EE] hover:bg-slate-100 dark:hover:bg-[#1A3461] font-bold transition-colors disabled:opacity-50 cursor-pointer flex items-center justify-center gap-1.5`}
            >
              <span>{closeLabel || (hasSavedCleanDoc ? t('إغلاق', 'Close') : t('إلغاء', 'Cancel'))}</span>
            </button>
          )}

          {hasSavedCleanDoc && onNewDocument && (
            <button
              type="button"
              onClick={onNewDocument}
              disabled={isSaving}
              className={`${btnPadding} rounded-md border border-[#003589]/40 dark:border-blue-500/40 bg-[#EEF3FA] dark:bg-[#16366B] text-[#011E58] dark:text-[#85B8FF] hover:bg-[#DCE6F5] font-bold transition-colors disabled:opacity-50 cursor-pointer flex items-center justify-center gap-1.5`}
            >
              <PlusCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{newDocumentLabel || t('مستند جديد', 'New Document')}</span>
            </button>
          )}

          {onSaveDraft && (
            <button
              type="button"
              data-doc-save-draft-btn="true"
              onClick={() => {
                if (!draftBlocked) onSaveDraft();
              }}
              disabled={draftBlocked}
              title={!canSave ? saveDisabledReason : undefined}
              className={`${btnPadding} rounded-md border border-[#003589] dark:border-blue-400 bg-white dark:bg-[#0E1C36] text-[#003589] dark:text-[#85B8FF] hover:bg-[#EEF3FA] dark:hover:bg-[#16366B] font-bold transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center gap-1.5`}
            >
              {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <FileText className="w-3.5 h-3.5 shrink-0" />}
              <span>{saveDraftLabel || t('حفظ كمسودة', 'Save Draft')}</span>
            </button>
          )}

          {onSave && (
            <button
              type="button"
              data-doc-save-btn="true"
              onClick={() => {
                if (!saveBlocked) onSave();
              }}
              disabled={saveBlocked}
              title={saveTitle || undefined}
              className={`${btnPadding} rounded-md bg-[#003589] hover:bg-[#0049B0] text-white font-bold shadow-xs transition-all active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center gap-1.5`}
            >
              {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Save className="w-3.5 h-3.5 shrink-0" />}
              <span>{isSaving ? t('جارٍ الحفظ...', 'Saving...') : saveLabel || t('حفظ', 'Save')}</span>
            </button>
          )}

          {onPrint && (
            <button
              type="button"
              data-doc-print-btn="true"
              onClick={() => {
                if (!printBlocked) onPrint();
              }}
              disabled={printBlocked}
              title={printTitle}
              className={`${btnPadding} awlad-action-full-xs rounded-md font-bold transition-all flex items-center justify-center gap-1.5 ${
                printBlocked
                  ? 'bg-slate-200 dark:bg-[#132544] text-slate-500 dark:text-[#7C92B5] border border-slate-300 dark:border-[#21375C] cursor-not-allowed'
                  : 'bg-[#011E58] hover:bg-[#003589] text-white border border-[#003589] shadow-xs active:scale-[0.98] cursor-pointer'
              }`}
            >
              <Printer className="w-3.5 h-3.5 shrink-0" />
              <span>{printLabel || t('طباعة', 'Print')}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default DocumentActionFooter;
