import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from '../components/common/ConfirmDialog';
import { usePreferences } from './PreferencesContext';

interface DirtyScopeEntry {
  isDirty: boolean;
  label?: string;
}

interface UnsavedChangesContextValue {
  hasAnyUnsavedChanges: boolean;
  setScopeDirty: (scopeId: string, isDirty: boolean, label?: string) => void;
  confirmNavigation: (onProceed: () => void) => void;
}

const UnsavedChangesContext = createContext<UnsavedChangesContextValue>({
  hasAnyUnsavedChanges: false,
  setScopeDirty: () => {},
  confirmNavigation: (onProceed) => onProceed(),
});

export const UnsavedChangesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { t } = usePreferences();
  const scopesRef = useRef<Map<string, DirtyScopeEntry>>(new Map());
  const [hasAnyUnsavedChanges, setHasAnyUnsavedChanges] = useState(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);

  const recompute = useCallback(() => {
    let dirty = false;
    for (const entry of scopesRef.current.values()) {
      if (entry.isDirty) {
        dirty = true;
        break;
      }
    }
    setHasAnyUnsavedChanges(dirty);
  }, []);

  const setScopeDirty = useCallback(
    (scopeId: string, isDirty: boolean, label?: string) => {
      if (!scopeId) return;
      if (isDirty) {
        scopesRef.current.set(scopeId, { isDirty: true, label });
      } else {
        scopesRef.current.delete(scopeId);
      }
      recompute();
    },
    [recompute]
  );

  const confirmNavigation = useCallback((onProceed: () => void) => {
    let dirty = false;
    for (const entry of scopesRef.current.values()) {
      if (entry.isDirty) {
        dirty = true;
        break;
      }
    }
    if (!dirty) {
      onProceed();
      return;
    }
    setPendingAction(() => onProceed);
  }, []);

  useEffect(() => {
    if (!hasAnyUnsavedChanges || typeof window === 'undefined') return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasAnyUnsavedChanges]);

  const contextValue = useMemo(
    () => ({
      hasAnyUnsavedChanges,
      setScopeDirty,
      confirmNavigation,
    }),
    [hasAnyUnsavedChanges, setScopeDirty, confirmNavigation]
  );

  return (
    <UnsavedChangesContext.Provider value={contextValue}>
      {children}
      <ConfirmDialog
        isOpen={Boolean(pendingAction)}
        onClose={() => setPendingAction(null)}
        onConfirm={() => {
          const fn = pendingAction;
          scopesRef.current.clear();
          setHasAnyUnsavedChanges(false);
          setPendingAction(null);
          fn?.();
        }}
        variant="warning"
        title={t('تغييرات غير محفوظة')}
        message={t('لديك تعديلات لم يتم حفظها بعد في الشاشة الحالية. هل تريد تجاهلها والانتقال إلى الشاشة التالية؟')}
        confirmLabel={t('تجاهل والانتقال')}
        cancelLabel={t('البقاء وحفظ التعديلات')}
      />
    </UnsavedChangesContext.Provider>
  );
};

export function useUnsavedChanges() {
  return useContext(UnsavedChangesContext);
}

export function useRegisterUnsavedChanges(scopeId: string, isDirty: boolean, label?: string) {
  const { setScopeDirty } = useUnsavedChanges();
  useEffect(() => {
    setScopeDirty(scopeId, isDirty, label);
    return () => {
      setScopeDirty(scopeId, false);
    };
  }, [scopeId, isDirty, label, setScopeDirty]);
}
