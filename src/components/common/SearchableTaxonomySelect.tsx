import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import { ChevronDown, Check, Plus, Pencil, Search, X } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';
import { normalizeArabicSearchText } from './SearchableFilterSelect';

export interface TaxonomyOptionItem {
  id: string;
  name: string;
  subtitle?: string;
  status?: 'active' | 'suspended';
}

interface SearchableTaxonomySelectProps {
  label?: string;
  required?: boolean;
  items: TaxonomyOptionItem[];
  valueId?: string;
  valueText?: string;
  onChange: (next: { id?: string; name: string }) => void;
  onCreate?: (name: string) => Promise<{ success: boolean; item?: TaxonomyOptionItem; error?: string }>;
  onRename?: (id: string, newName: string) => Promise<{ success: boolean; error?: string }>;
  allowManualText?: boolean;
  allowClear?: boolean;
  emptyDisplayText?: string;
  clearLabel?: string;
  createLabel?: string;
  searchPlaceholder?: string;
  disabled?: boolean;
  compact?: boolean;
  triggerClassName?: string;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  onAfterSelect?: (next: { id?: string; name: string }) => void;
}

export const SearchableTaxonomySelect: React.FC<SearchableTaxonomySelectProps> = ({
  label,
  required = false,
  items,
  valueId = '',
  valueText = '',
  onChange,
  onCreate,
  onRename,
  allowManualText = false,
  allowClear = false,
  emptyDisplayText = '—',
  clearLabel = 'بدون',
  createLabel = 'إضافة جديد',
  searchPlaceholder = 'بحث بالاسم أو جزء منه...',
  disabled = false,
  compact = false,
  triggerClassName = '',
  triggerRef: externalTriggerRef,
  onAfterSelect,
}) => {
  const { dir } = usePreferences();
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [coords, setCoords] = useState({ top: 0, left: 0, width: 260, maxHeight: 320 });
  const [isCreating, setIsCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');

  const containerRef = useRef<HTMLDivElement>(null);
  const internalTriggerRef = useRef<HTMLButtonElement>(null);
  const triggerRef = externalTriggerRef || internalTriggerRef;
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selectedItem = useMemo(() => {
    if (valueId) {
      const byId = items.find((it) => it.id === valueId);
      if (byId) return byId;
    }
    if (valueText.trim()) {
      const normVal = normalizeArabicSearchText(valueText);
      return items.find((it) => normalizeArabicSearchText(it.name) === normVal) || null;
    }
    return null;
  }, [items, valueId, valueText]);

  const displayValue = selectedItem?.name || valueText.trim() || '';

  const filteredItems = useMemo(() => {
    const q = normalizeArabicSearchText(search);
    if (!q) return items;
    const tokens: string[] = q.split(' ').filter(Boolean);
    return items.filter((it) => {
      const hay = normalizeArabicSearchText(`${it.name} ${it.subtitle || ''}`);
      return tokens.every((tok: string) => hay.includes(tok));
    });
  }, [items, search]);

  const exactMatchExists = useMemo(() => {
    const q = normalizeArabicSearchText(search);
    if (!q) return false;
    return items.some((it) => normalizeArabicSearchText(it.name) === q);
  }, [items, search]);

  const updatePosition = () => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const minWidth = Math.max(rect.width, 240);
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUp = spaceBelow < 220 && spaceAbove > spaceBelow;
    const maxHeight = Math.min(340, Math.max(180, openUp ? spaceAbove : spaceBelow));
    const clampedLeft = Math.min(
      Math.max(8, rect.left),
      Math.max(8, window.innerWidth - minWidth - 8)
    );
    setCoords({
      top: openUp ? Math.max(8, rect.top - maxHeight - 4) : rect.bottom + 4,
      left: clampedLeft,
      width: minWidth,
      maxHeight,
    });
  };

  useEffect(() => {
    if (!isOpen) return;
    updatePosition();
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 10);

    const handleReposition = () => updatePosition();
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        dropdownRef.current &&
        !dropdownRef.current.contains(target)
      ) {
        setIsOpen(false);
      }
    };
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    document.addEventListener('mousedown', handleOutside);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
      document.removeEventListener('mousedown', handleOutside);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      setSearch('');
      setIsCreating(false);
      setNewName('');
      setEditingId(null);
      setEditingName('');
      setActionError('');
      setHighlightedIdx(0);
    } else {
      const selIdx = filteredItems.findIndex((it) => (valueId && it.id === valueId) || (valueText && normalizeArabicSearchText(it.name) === normalizeArabicSearchText(valueText)));
      setHighlightedIdx(selIdx >= 0 ? selIdx : 0);
    }
  }, [isOpen]);

  useEffect(() => {
    setHighlightedIdx(0);
  }, [search]);

  useEffect(() => {
    if (!isOpen || !dropdownRef.current) return;
    const itemEl = dropdownRef.current.querySelector<HTMLElement>(`[data-tax-idx="${highlightedIdx}"]`);
    if (itemEl) {
      itemEl.scrollIntoView({ block: 'nearest' });
    }
  }, [highlightedIdx, isOpen]);

  const handleSelectItem = (item: TaxonomyOptionItem) => {
    const next = { id: item.id, name: item.name };
    onChange(next);
    setIsOpen(false);
    if (onAfterSelect) {
      window.setTimeout(() => onAfterSelect(next), 20);
    }
  };

  const handleCreateSubmit = async (candidateRaw?: string) => {
    const cleanName = String(candidateRaw ?? newName).trim();
    if (!cleanName || busy) return;
    setActionError('');
    if (!onCreate) {
      if (allowManualText) {
        onChange({ id: undefined, name: cleanName });
        setIsOpen(false);
      }
      return;
    }
    setBusy(true);
    try {
      const res = await onCreate(cleanName);
      if (res.success && res.item) {
        onChange({ id: res.item.id, name: res.item.name });
        setIsOpen(false);
      } else {
        setActionError(res.error || 'تعذر الإضافة');
      }
    } catch (err: any) {
      setActionError(err?.message || 'تعذر الإضافة');
    } finally {
      setBusy(false);
    }
  };

  const handleRenameSubmit = async () => {
    if (!editingId || !onRename || busy) return;
    const cleanName = editingName.trim();
    if (!cleanName) {
      setActionError('الاسم مطلوب');
      return;
    }
    setBusy(true);
    setActionError('');
    try {
      const res = await onRename(editingId, cleanName);
      if (res.success) {
        if (selectedItem?.id === editingId || valueId === editingId) {
          onChange({ id: editingId, name: cleanName });
        }
        setEditingId(null);
        setEditingName('');
      } else {
        setActionError(res.error || 'تعذر التعديل');
      }
    } catch (err: any) {
      setActionError(err?.message || 'تعذر التعديل');
    } finally {
      setBusy(false);
    }
  };

  const trimmedSearch = search.trim();

  return (
    <div ref={containerRef} className="relative w-full">
      {label && (
        <label className="block text-xs font-semibold text-gray-700 dark:text-[#CBD9EE] mb-1">
          {label} {required ? <span className="text-red-500">*</span> : null}
        </label>
      )}
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            setIsOpen(true);
          } else if (e.key === 'Enter' && !isOpen) {
            e.preventDefault();
            e.stopPropagation();
            setIsOpen(true);
          }
        }}
        onClick={() => !disabled && setIsOpen((v) => !v)}
        className={`w-full flex items-center justify-between gap-2 text-right border border-gray-300 dark:border-[#2A436E] rounded-lg bg-white dark:bg-[#10203D] text-gray-900 dark:text-white transition-colors ${
          compact ? 'px-2.5 py-1.5 text-xs min-h-[32px]' : 'px-3 py-2 text-sm min-h-[38px]'
        } ${disabled ? 'bg-gray-100 dark:bg-[#0B172C] text-gray-400 dark:text-slate-500 cursor-not-allowed' : 'hover:border-[#003589] dark:hover:border-[#3B82F6] focus:outline-none focus:ring-2 focus:ring-[#003589]/25'} ${triggerClassName}`}
      >
        <span className={`truncate ${displayValue ? 'font-medium text-gray-900 dark:text-white' : 'text-gray-400 dark:text-slate-400'}`}>
          {displayValue || emptyDisplayText}
        </span>
        <span className="flex items-center gap-1 shrink-0">
          {allowManualText && !selectedItem && valueText.trim() && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 dark:bg-[#16366B] text-[#003589] dark:text-[#85B8FF] font-semibold">
              يدوي
            </span>
          )}
          <ChevronDown className={`w-4 h-4 text-gray-500 dark:text-[#97AECE] transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </span>
      </button>

      {isOpen &&
        typeof document !== 'undefined' &&
        ReactDOM.createPortal(
          <div
            ref={dropdownRef}
            data-escape-layer="true"
            dir={dir}
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: coords.width,
              maxHeight: coords.maxHeight,
              zIndex: 99999,
            }}
            className="bg-white dark:bg-[#0E1C36] border border-gray-200 dark:border-[#2A436E] rounded-xl shadow-2xl flex flex-col overflow-hidden"
          >
            {/* Instant Search Bar */}
            <div className="p-2 border-b border-gray-100 dark:border-[#21375C] bg-gray-50 dark:bg-[#10203D]">
              <div className="relative flex items-center">
                <Search className="w-3.5 h-3.5 text-gray-400 dark:text-slate-400 absolute start-2.5 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      setIsOpen(false);
                      triggerRef.current?.focus();
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      if (filteredItems.length > 0) {
                        setHighlightedIdx((prev) => (prev + 1) % filteredItems.length);
                      }
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      if (filteredItems.length > 0) {
                        setHighlightedIdx((prev) => (prev - 1 + filteredItems.length) % filteredItems.length);
                      }
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!editingId && !isCreating) {
                        const target = filteredItems[Math.min(highlightedIdx, Math.max(0, filteredItems.length - 1))];
                        if (target) {
                          handleSelectItem(target);
                          return;
                        }
                        if (trimmedSearch && !exactMatchExists && allowManualText && !onCreate) {
                          const next = { id: undefined, name: trimmedSearch };
                          onChange(next);
                          setIsOpen(false);
                          if (onAfterSelect) {
                            window.setTimeout(() => onAfterSelect(next), 20);
                          }
                        }
                      }
                    }
                  }}
                  placeholder={searchPlaceholder}
                  className="w-full ps-8 pe-7 py-1.5 text-xs border border-gray-200 dark:border-[#2A436E] rounded-lg bg-white dark:bg-[#0B172C] text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-[#003589] dark:focus:ring-[#3B82F6]"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="absolute end-2 text-gray-400 hover:text-gray-600 dark:hover:text-white"
                    title="مسح البحث"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {actionError && (
              <div className="px-2.5 py-1.5 bg-red-50 dark:bg-red-900/30 border-b border-red-200 dark:border-red-700/50 text-red-700 dark:text-red-200 text-[11px] font-medium">
                {actionError}
              </div>
            )}

            {/* Quick Use / Create Typed Value */}
            {trimmedSearch && !exactMatchExists && (allowManualText || onCreate) && (
              <div className="p-1.5 border-b border-blue-100 dark:border-[#21375C] bg-blue-50/70 dark:bg-[#132544] flex flex-wrap gap-1.5">
                {allowManualText && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      onChange({ id: undefined, name: trimmedSearch });
                      setIsOpen(false);
                    }}
                    className="flex-1 text-right px-2 py-1 rounded-md text-xs font-medium bg-white dark:bg-[#10203D] border border-blue-200 dark:border-[#2A436E] text-[#003589] dark:text-[#85B8FF] hover:bg-blue-100/60 dark:hover:bg-[#172E56]"
                  >
                    استخدام &quot;{trimmedSearch}&quot;
                  </button>
                )}
                {onCreate && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleCreateSubmit(trimmedSearch)}
                    className="flex-1 text-right px-2 py-1 rounded-md text-xs font-semibold bg-[#003589] text-white hover:bg-[#011E58] flex items-center justify-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">إضافة &quot;{trimmedSearch}&quot;</span>
                  </button>
                )}
              </div>
            )}

            {/* Items List */}
            <div className="flex-1 overflow-y-auto divide-y divide-gray-50 dark:divide-[#1B2F52]">
              {allowClear && (
                <button
                  type="button"
                  onClick={() => {
                    onChange({ id: undefined, name: '' });
                    setIsOpen(false);
                  }}
                  className={`w-full text-right px-3 py-2 text-xs hover:bg-gray-50 dark:hover:bg-[#172E56] flex items-center justify-between ${
                    !displayValue ? 'bg-blue-50/60 dark:bg-[#16366B] font-semibold text-[#003589] dark:text-[#85B8FF]' : 'text-gray-600 dark:text-[#A9BCD9]'
                  }`}
                >
                  <span>{clearLabel}</span>
                  {!displayValue && <Check className="w-3.5 h-3.5 text-[#003589] dark:text-[#85B8FF]" />}
                </button>
              )}

              {filteredItems.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-gray-500 dark:text-[#97AECE]">
                  {items.length === 0 ? 'لا توجد عناصر مسجلة بعد' : 'لا توجد نتائج مطابقة'}
                </div>
              ) : (
                filteredItems.map((item, idx) => {
                  const isSelected =
                    (valueId && item.id === valueId) ||
                    (!valueId && valueText.trim() && normalizeArabicSearchText(item.name) === normalizeArabicSearchText(valueText));
                  const isHighlighted = idx === highlightedIdx;

                  if (editingId === item.id) {
                    return (
                      <div key={item.id} className="p-2 bg-amber-50/70 dark:bg-amber-950/30 flex items-center gap-1.5">
                        <input
                          type="text"
                          autoFocus
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleRenameSubmit();
                            } else if (e.key === 'Escape') {
                              e.stopPropagation();
                              setEditingId(null);
                            }
                          }}
                          className="flex-1 px-2 py-1 text-xs border border-amber-300 dark:border-amber-600 rounded bg-white dark:bg-[#10203D] text-gray-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-[#003589]"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRenameSubmit()}
                          className="px-2 py-1 rounded bg-[#003589] text-white text-[11px] font-semibold hover:bg-[#011E58]"
                        >
                          حفظ
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="px-1.5 py-1 rounded border border-gray-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-[11px] text-gray-600 dark:text-[#CBD9EE]"
                        >
                          إلغاء
                        </button>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={item.id}
                      data-tax-idx={idx}
                      onMouseEnter={() => setHighlightedIdx(idx)}
                      className={`flex items-center justify-between gap-1.5 px-2.5 py-1.5 text-xs transition-colors ${
                        isSelected
                          ? 'bg-blue-50 dark:bg-[#16366B] text-[#003589] dark:text-[#85B8FF] font-semibold'
                          : isHighlighted
                          ? 'bg-slate-100 dark:bg-[#132544] text-slate-900 dark:text-white font-medium'
                          : 'text-gray-800 dark:text-[#DCE6F5] hover:bg-gray-50 dark:hover:bg-[#172E56]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectItem(item)}
                        className="flex-1 text-right py-0.5 flex items-center gap-1.5 min-w-0"
                      >
                        {isSelected && <Check className="w-3.5 h-3.5 text-[#003589] dark:text-[#85B8FF] shrink-0" />}
                        <span className="truncate">{item.name}</span>
                        {item.subtitle && (
                          <span className="text-[10px] text-gray-400 dark:text-[#849BBF] truncate">({item.subtitle})</span>
                        )}
                        {item.status === 'suspended' && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 shrink-0">
                            موقوف
                          </span>
                        )}
                      </button>
                      {onRename && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingId(item.id);
                            setEditingName(item.name);
                            setActionError('');
                          }}
                          className="p-1 text-gray-400 dark:text-[#849BBF] hover:text-[#003589] dark:hover:text-[#85B8FF] rounded hover:bg-blue-50 dark:hover:bg-[#16366B] shrink-0"
                          title="تعديل الاسم"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Bottom Add New Inline Box */}
            {onCreate && (
              <div className="p-2 border-t border-gray-100 dark:border-[#21375C] bg-gray-50 dark:bg-[#10203D]">
                {!isCreating ? (
                  <button
                    type="button"
                    onClick={() => {
                      setIsCreating(true);
                      setNewName(trimmedSearch || '');
                      setActionError('');
                    }}
                    className="w-full py-1.5 px-2 rounded-lg border border-dashed border-[#003589]/50 dark:border-[#3B82F6]/60 text-[#003589] dark:text-[#85B8FF] hover:bg-blue-50 dark:hover:bg-[#16366B] text-xs font-semibold flex items-center justify-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{createLabel}</span>
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      autoFocus
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleCreateSubmit();
                        } else if (e.key === 'Escape') {
                          setIsCreating(false);
                        }
                      }}
                      className="flex-1 px-2 py-1 text-xs border border-gray-300 dark:border-[#2A436E] rounded bg-white dark:bg-[#0B172C] text-gray-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-[#003589]"
                    />
                    <button
                      type="button"
                      disabled={busy || !newName.trim()}
                      onClick={() => void handleCreateSubmit()}
                      className="px-2.5 py-1 rounded bg-[#003589] text-white text-[11px] font-semibold hover:bg-[#011E58] disabled:opacity-50"
                    >
                      حفظ
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsCreating(false)}
                      className="px-1.5 py-1 rounded border border-gray-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-[11px] text-gray-600 dark:text-[#CBD9EE]"
                    >
                      إلغاء
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  );
};
