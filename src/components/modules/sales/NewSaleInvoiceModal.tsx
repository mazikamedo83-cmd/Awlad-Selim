import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import {
  AlertTriangle,
  Barcode,
  Building2,
  Plus,
} from 'lucide-react';
import { useData } from '../../../context/DataContext';
import { useAuth } from '../../../context/AuthContext';
import { useShortcuts } from '../../../context/ShortcutsContext';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleNumber, translateSystemEntityName } from '../../../i18n/translator';
import { CustomerItemOrderRequest, CustomerPriceHistoryEntry, Invoice, MinOrderPolicy, SaleChannel } from '../../../types';
import { fetchMyMinOrderApi } from '../../../services/api';
import { Modal } from '../../common/Modal';
import { DocumentActionFooter, SavedDocumentMeta } from '../../common/DocumentActionFooter';
import { DualInvoicePrintModal } from '../../common/DualInvoicePrintModal';
import { SearchableFilterSelect } from '../../common/SearchableFilterSelect';
import { ProductSearchSelect } from '../../common/ProductSearchSelect';
import {
  filterProductsByGroupCategory,
  LinkedGroupCategoryFilter,
  resolveGroupCategoryCascade,
} from '../../common/LinkedGroupCategoryFilter';
import { EditableItemGrid } from '../../common/EditableItemGrid';
import { QuantityInput } from '../../common/QuantityInput';
import { CustomerLastPricesBar } from '../../common/CustomerLastPricesBar';
import { QuickAddProductModal } from '../../common/QuickAddProductModal';
import { computeLineTotal, roundCurrency } from '../../../utils/quantity';
import { computeInvoiceTotalPieces, formatTotalPiecesValue } from '../../../utils/dualInvoicePrint';
import {
  computeCanAddProductPermission,
  computeProductPurchaseCostVisibility,
} from '../../../utils/productCode';
import { formatCustomerPriceHistoryForDisplay } from '../../../utils/customerPriceHistory';
import { handleDocumentKeyDown } from '../../../utils/keyboardForm';
import {
  computeProductSellableQtyClient,
  isProductAvailableForStorefront,
} from '../../../utils/storefront';

const UNAVAILABLE_SALE_ITEM_MESSAGE =
  'هذا الصنف غير متوفر حاليًا، يمكنك استخدام اطلب نوفرهالك من متجر العملاء';

const resolveChannelSellingPrice = (
  prod: any,
  unit: { name: string; sellingPrice?: number; wholesaleSellingPrice?: number; retailSellingPrice?: number } | undefined,
  channel: SaleChannel
): number => {
  if (unit && unit.name !== prod?.baseUnit) {
    if (channel === 'wholesale' && Number(unit.wholesaleSellingPrice || 0) > 0) {
      return Number(unit.wholesaleSellingPrice);
    }
    if (channel === 'retail' && Number(unit.retailSellingPrice || 0) > 0) {
      return Number(unit.retailSellingPrice);
    }
    if (Number(unit.sellingPrice || 0) > 0) {
      return Number(unit.sellingPrice);
    }
  }
  if (channel === 'wholesale' && Number(prod?.wholesaleSellingPrice || 0) > 0) {
    return Number(prod.wholesaleSellingPrice);
  }
  if (channel === 'retail' && Number(prod?.retailSellingPrice || 0) > 0) {
    return Number(prod.retailSellingPrice);
  }
  return Number(prod?.sellingPrice || 0);
};

const isProductVisibleInChannel = (prod: any, channel: SaleChannel): boolean => {
  if (!prod) return false;
  if (channel === 'wholesale') return prod.wholesaleVisible !== false;
  return prod.retailVisible !== false;
};

interface NewSaleInvoiceModalProps {
  isOpen: boolean;
  onClose: () => void;
  onInvoiceCreated?: (invoice: any, shouldPrint?: boolean) => void;
  sourceOrder?: CustomerItemOrderRequest | null;
}

interface DraftSaleRow {
  productId: string;
  productName: string;
  productCode?: string;
  barcode: string;
  groupId?: string;
  groupName?: string;
  categoryId?: string;
  categoryName?: string;
  unit: string;
  unitFactor: number;
  quantity: number;
  unitPrice: number;
  sellingPrice?: number;
  purchasePriceAtTime: number;
  discount: number;
  total: number;
}

export const NewSaleInvoiceModal: React.FC<NewSaleInvoiceModalProps> = ({
  isOpen,
  onClose,
  onInvoiceCreated,
  sourceOrder = null,
}) => {
  const {
    products,
    productGroups,
    categories,
    customers,
    warehouses,
    representatives,
    cashboxes,
    settings,
    createSalesInvoice,
    confirmDraftInvoice,
    convertOrderToInvoice,
    createRepItemTransfer,
    getCustomerPriceHistory,
  } = useData();
  const { currentUser, hasPermission } = useAuth();
  const { registerHandler } = useShortcuts();
  const { t, language } = usePreferences();
  const groupTriggerRef = useRef<HTMLButtonElement | null>(null);
  const categoryTriggerRef = useRef<HTMLButtonElement | null>(null);
  const productSearchRef = useRef<HTMLInputElement | null>(null);
  const qtyInputRef = useRef<HTMLInputElement | null>(null);
  const unitPriceInputRef = useRef<HTMLInputElement | null>(null);
  const [gridNotice, setGridNotice] = useState<{ text: string; type: 'success' | 'info' | 'warning' | 'error' } | null>(null);

  // Header & Payment states (zero unintended defaults)
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>('');
  const [selectedRepId, setSelectedRepId] = useState<string>('');
  const [selectedCashboxId, setSelectedCashboxId] = useState<string>('');
  const [invoiceDate, setInvoiceDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [paymentType, setPaymentType] = useState<'cash' | 'credit' | 'partial'>('cash');
  const [saleChannel, setSaleChannel] = useState<SaleChannel>('wholesale');
  const [invoiceStatusMode, setInvoiceStatusMode] = useState<'confirmed' | 'draft'>('confirmed');
  const [paidAmount, setPaidAmount] = useState<number | ''>('');
  const [discountTotal, setDiscountTotal] = useState<number | ''>('');
  const [notes, setNotes] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedInvoiceSnapshot, setSavedInvoiceSnapshot] = useState<Invoice | null>(null);
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);

  const canCreateSale = currentUser?.role === 'admin' || hasPermission('canManageSales');
  const canPrintDoc = currentUser?.role === 'admin' || hasPermission('canPrint');
  const canEditSalePrice =
    currentUser?.role === 'admin' ||
    (currentUser?.permissions?.canEditSalePrice !== false &&
      (hasPermission('canEditSalePrice') || canCreateSale));
  const canApplyDiscount =
    currentUser?.role === 'admin' ||
    (currentUser?.permissions?.canApplyDiscount !== false &&
      (hasPermission('canApplyDiscount') || canCreateSale));
  // Historical selling prices are editor-only and controlled by the dedicated permission for every staff role.
  // Admin is always allowed; no generic "view" permission grants access.
  const canViewPriceHistory =
    currentUser?.role === 'admin' ||
    currentUser?.permissions?.canViewCustomerPriceHistory === true ||
    hasPermission('canViewCustomerPriceHistory');
  const canAddProduct = computeCanAddProductPermission(currentUser, hasPermission);
  const canViewPurchaseCost = computeProductPurchaseCostVisibility(currentUser, hasPermission);

  // Added Invoice Items
  const [items, setItems] = useState<DraftSaleRow[]>([]);
  const [focusedGridRowIndex, setFocusedGridRowIndex] = useState<number | null>(null);
  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const [quickAddInitialName, setQuickAddInitialName] = useState('');
  const [isCompanyPricingOpen, setIsCompanyPricingOpen] = useState(false);
  const [companyPriceDrafts, setCompanyPriceDrafts] = useState<Record<string, string>>({});

  // Distinct (company, unit) groups inside the current draft invoice for optional per-company price override
  const invoiceCompanyGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        companyName: string;
        unit: string;
        itemsCount: number;
        totalQty: number;
        totalGross: number;
        avgPrice: number;
        rowIndices: number[];
      }
    >();
    items.forEach((row, idx) => {
      const prod = products.find((p) => p.id === row.productId);
      const companyName = (prod?.brand || '').trim() || t('غير محددة الشركة', 'Unspecified Company');
      const unitKey = String(row.unit || '').trim();
      const key = `${companyName.toLowerCase()}::${unitKey}`;
      const existing = map.get(key);
      const lineGross = Number(row.quantity || 0) * Number(row.unitPrice || 0);
      if (existing) {
        existing.itemsCount += 1;
        existing.totalQty = Math.round((existing.totalQty + Number(row.quantity || 0)) * 1000) / 1000;
        existing.totalGross = Math.round((existing.totalGross + lineGross) * 100) / 100;
        existing.avgPrice = existing.totalQty > 0 ? Math.round((existing.totalGross / existing.totalQty) * 100) / 100 : 0;
        existing.rowIndices.push(idx);
      } else {
        map.set(key, {
          key,
          companyName,
          unit: unitKey,
          itemsCount: 1,
          totalQty: Number(row.quantity || 0),
          totalGross: Math.round(lineGross * 100) / 100,
          avgPrice: Number(row.unitPrice || 0),
          rowIndices: [idx],
        });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.companyName.localeCompare(b.companyName, 'ar'));
  }, [items, products, t]);

  const handleApplyCompanyUnitPrice = (groupKey: string, rowIndices: number[], companyName: string, unit: string) => {
    if (!canEditSalePrice) return;
    const raw = (companyPriceDrafts[groupKey] ?? '').trim();
    const parsed = Number(raw);
    if (!raw || !Number.isFinite(parsed) || parsed < 0) {
      setError(t('يرجى إدخال سعر صحيح أكبر من أو يساوي صفر.', 'Please enter a valid price (>= 0).'));
      return;
    }
    const targetIndices = new Set(rowIndices);
    const nextPrice = roundCurrency(parsed);
    setItems((prev) =>
      prev.map((row, idx) =>
        targetIndices.has(idx)
          ? {
              ...row,
              unitPrice: nextPrice,
              total: computeLineTotal(row.quantity, nextPrice, row.discount || 0),
            }
          : row
      )
    );
    setError(null);
    const noticeText = t(
      `تم تطبيق السعر (${nextPrice}) لشركة «${companyName}» (${unit}) داخل هذه الفاتورة فقط دون تغيير أسعار الأصناف الأساسية.`,
      `Applied (${nextPrice}) for "${companyName}" (${unit}) inside this invoice only; base product prices remain unchanged.`
    );
    setGridNotice({ text: noticeText, type: 'success' });
    window.setTimeout(() => {
      setGridNotice((cur) => (cur?.text === noticeText ? null : cur));
    }, 3500);
  };

  // Classic Item Entry states
  const [itemGroupFilter, setItemGroupFilter] = useState('');
  const [itemCategoryFilter, setItemCategoryFilter] = useState('');
  const [barcodeInput, setBarcodeInput] = useState('');
  const [selectedProductId, setSelectedProductId] = useState<string>('');
  const [selectedUnitName, setSelectedUnitName] = useState<string>('');
  const [inputQuantity, setInputQuantity] = useState<number | ''>('');
  const [inputUnitPrice, setInputUnitPrice] = useState<number | ''>('');

  const scopedSaleProducts = useMemo(
    () =>
      filterProductsByGroupCategory(
        products,
        productGroups,
        categories,
        itemGroupFilter,
        itemCategoryFilter
      ).filter((p) => isProductVisibleInChannel(p, saleChannel)),
    [products, productGroups, categories, itemGroupFilter, itemCategoryFilter, saleChannel]
  );

  const hydratedSourceOrderRef = useRef<CustomerItemOrderRequest | null>(sourceOrder);
  hydratedSourceOrderRef.current = sourceOrder;

  const resetFormForNewInvoice = useCallback(() => {
    setError(null);
    setGridNotice(null);
    setSavedInvoiceSnapshot(null);
    setIsPrintModalOpen(false);
    setInvoiceStatusMode('confirmed');
    setItemGroupFilter('');
    setItemCategoryFilter('');
    setBarcodeInput('');
    setSelectedProductId('');
    setSelectedUnitName('');
    setInputQuantity('');
    setInputUnitPrice('');
    setSelectedCustomerId('');
    setSelectedWarehouseId('');
    setSelectedRepId('');
    setSelectedCashboxId('');
    setInvoiceDate(new Date().toISOString().split('T')[0]);
    setPaymentType('cash');
    setSaleChannel('wholesale');
    setPaidAmount('');
    setDiscountTotal('');
    setNotes('');
    setItems([]);
    setFocusedGridRowIndex(null);
  }, []);

  // Hydrate when opening or sourceOrder changes
  useEffect(() => {
    if (!isOpen) return;
    const order = hydratedSourceOrderRef.current;
    setError(null);
    setGridNotice(null);
    setSavedInvoiceSnapshot(null);
    setIsPrintModalOpen(false);
    setInvoiceStatusMode('confirmed');
    setItemGroupFilter('');
    setItemCategoryFilter('');
    setBarcodeInput('');
    setSelectedProductId('');
    setSelectedUnitName('');
    setInputQuantity('');
    setInputUnitPrice('');
    setSelectedWarehouseId('');
    setSelectedCashboxId('');
    setFocusedGridRowIndex(null);

    if (order) {
      const orderAdvance = Math.max(0, Number(order.advancePaidAmount || 0));
      setSelectedCustomerId(order.customerId || '');
      setSelectedRepId(order.deliveryRepId || order.representativeId || '');
      setPaymentType(orderAdvance > 0 ? 'partial' : 'credit');
      setSaleChannel('wholesale');
      setPaidAmount('');
      setDiscountTotal('');
      setNotes(
        `${t('تحويل طلب عميل رقم', 'Converted customer order #')} ${order.requestNumber}${order.notes ? ` — ${order.notes}` : ''}`
      );
      const hydrated: DraftSaleRow[] = (order.items || []).map((oi) => {
        const prod = products.find((p) => p.id === oi.productId);
        const unitName = oi.unit || prod?.baseUnit || 'قطعة';
        const matchedUnit = prod?.units?.find((u) => u.name === unitName);
        const unitFactor = oi.unitFactor || matchedUnit?.conversionFactor || 1;
        const unitPrice =
          matchedUnit?.sellingPrice ??
          (prod && prod.sellingPrice > 0 ? prod.sellingPrice : oi.unitPrice || 0);
        const purchasePriceAtTime =
          matchedUnit?.purchasePrice ?? (prod?.purchasePrice || 0) * unitFactor;
        return {
          productId: oi.productId,
          productName: prod?.name || oi.productName,
          productCode: prod?.code || oi.productCode || '',
          barcode: prod?.barcode || oi.productCode || '',
          groupId: prod?.groupId,
          groupName: prod?.groupName,
          categoryId: prod?.categoryId,
          categoryName: prod?.category,
          unit: unitName,
          unitFactor,
          quantity: oi.quantity,
          unitPrice,
          sellingPrice: unitPrice,
          purchasePriceAtTime,
          discount: 0,
          total: computeLineTotal(oi.quantity, unitPrice, 0),
        };
      });
      setItems(hydrated);
    } else {
      setSelectedCustomerId('');
      setSelectedRepId('');
      setPaymentType('cash');
      setSaleChannel('wholesale');
      setPaidAmount('');
      setDiscountTotal('');
      setNotes('');
      setItems([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, sourceOrder?.id]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId),
    [customers, selectedCustomerId]
  );

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === selectedProductId),
    [products, selectedProductId]
  );

  const [priceHistoryState, setPriceHistoryState] = useState<{
    customerId: string;
    map: Record<string, Array<CustomerPriceHistoryEntry | number>>;
  }>({ customerId: '', map: {} });
  const [isLoadingPriceHistory, setIsLoadingPriceHistory] = useState(false);
  const [customerMinOrderPolicy, setCustomerMinOrderPolicy] = useState<{
    customerId: string;
    policy: MinOrderPolicy | null;
  }>({ customerId: '', policy: null });

  useEffect(() => {
    let cancelled = false;
    if (!isOpen || !selectedCustomerId) {
      setCustomerMinOrderPolicy({ customerId: '', policy: null });
      return;
    }
    const targetCid = selectedCustomerId;
    fetchMyMinOrderApi(targetCid)
      .then((res) => {
        if (!cancelled) {
          setCustomerMinOrderPolicy({ customerId: targetCid, policy: res?.policy || null });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCustomerMinOrderPolicy({ customerId: targetCid, policy: null });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, selectedCustomerId]);

  useEffect(() => {
    let cancelled = false;
    if (!isOpen || !selectedCustomerId) {
      setPriceHistoryState({ customerId: '', map: {} });
      setIsLoadingPriceHistory(false);
      return;
    }
    const targetCustomerId = selectedCustomerId;
    setPriceHistoryState((prev) =>
      prev.customerId === targetCustomerId ? prev : { customerId: '', map: {} }
    );
    setIsLoadingPriceHistory(true);
    getCustomerPriceHistory(targetCustomerId)
      .then((hist) => {
        if (!cancelled) {
          setPriceHistoryState({ customerId: targetCustomerId, map: hist || {} });
          setIsLoadingPriceHistory(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPriceHistoryState({ customerId: targetCustomerId, map: {} });
          setIsLoadingPriceHistory(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, selectedCustomerId, getCustomerPriceHistory]);

  const productUnitOptions = useMemo(() => {
    if (!selectedProduct) return [];
    return [
      {
        name: selectedProduct.baseUnit,
        conversionFactor: 1,
        sellingPrice: resolveChannelSellingPrice(selectedProduct, undefined, saleChannel),
        purchasePrice: selectedProduct.purchasePrice,
      },
      ...(selectedProduct.units || []).map((u) => ({
        name: u.name,
        conversionFactor: u.conversionFactor || 1,
        sellingPrice: resolveChannelSellingPrice(selectedProduct, u, saleChannel),
        purchasePrice: u.purchasePrice,
      })),
    ];
  }, [selectedProduct, saleChannel]);

  const customerProductHistoryEntries = useMemo(() => {
    if (!selectedCustomerId || !selectedProduct) return [];
    const activeMap =
      priceHistoryState.customerId === selectedCustomerId
        ? priceHistoryState.map
        : {};
    const raw =
      activeMap[selectedProduct.id] ||
      (priceHistoryState.customerId !== selectedCustomerId && !isLoadingPriceHistory
        ? selectedCustomer?.priceHistory?.[selectedProduct.id]
        : undefined) ||
      [];
    return formatCustomerPriceHistoryForDisplay({
      entries: raw,
      product: selectedProduct,
      selectedUnitName,
      sortMode: 'newest',
    });
  }, [
    selectedCustomerId,
    selectedCustomer,
    selectedProduct,
    priceHistoryState,
    isLoadingPriceHistory,
    selectedUnitName,
  ]);

  const handleProductSelect = (prodId: string, productOverride?: any) => {
    const prod = productOverride || products.find((p) => p.id === prodId);
    if (!prod) {
      setSelectedProductId(prodId);
      return;
    }
    if (!isProductAvailableForStorefront(prod, warehouses)) {
      setSelectedProductId('');
      setSelectedUnitName('');
      setInputQuantity('');
      setInputUnitPrice('');
      setError(UNAVAILABLE_SALE_ITEM_MESSAGE);
      return;
    }
    if (!isProductVisibleInChannel(prod, saleChannel)) {
      setSelectedProductId('');
      setSelectedUnitName('');
      setInputQuantity('');
      setInputUnitPrice('');
      setError(
        saleChannel === 'wholesale'
          ? t('هذا الصنف مخفي من قناة الجملة.', 'This item is hidden from the wholesale channel.')
          : t('هذا الصنف مخفي من قناة التجزئة.', 'This item is hidden from the retail channel.')
      );
      return;
    }
    setSelectedProductId(prod.id);
    const opts = [
      {
        name: prod.baseUnit,
        conversionFactor: 1,
        sellingPrice: resolveChannelSellingPrice(prod, undefined, saleChannel),
      },
      ...(prod.units || []).map((u: any) => ({
        name: u.name,
        conversionFactor: u.conversionFactor || 1,
        sellingPrice: resolveChannelSellingPrice(prod, u, saleChannel),
      })),
    ];
    const initialUnit = prod.units && prod.units.length > 0 ? opts[1] || opts[0] : opts[0];
    setSelectedUnitName(initialUnit.name);
    setInputQuantity('');
    setInputUnitPrice(initialUnit.sellingPrice > 0 ? initialUnit.sellingPrice : '');
    setError(null);
    window.setTimeout(() => {
      qtyInputRef.current?.focus();
    }, 30);
  };

  const handleUnitChange = (unitName: string) => {
    setSelectedUnitName(unitName);
    const matched = productUnitOptions.find((u) => u.name === unitName);
    if (matched) {
      setInputUnitPrice(matched.sellingPrice > 0 ? matched.sellingPrice : '');
    }
  };

  const handleBarcodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!barcodeInput.trim()) return;

    const barcode = barcodeInput.trim();
    const prod = products.find(
      (p) =>
        p.barcode === barcode ||
        p.code === barcode ||
        p.units.some((u) => u.barcode === barcode)
    );

    if (prod) {
      if (!isProductAvailableForStorefront(prod, warehouses)) {
        setSelectedProductId('');
        setSelectedUnitName('');
        setInputQuantity('');
        setInputUnitPrice('');
        setBarcodeInput('');
        setError(UNAVAILABLE_SALE_ITEM_MESSAGE);
        return;
      }
      if (!isProductVisibleInChannel(prod, saleChannel)) {
        setSelectedProductId('');
        setSelectedUnitName('');
        setInputQuantity('');
        setInputUnitPrice('');
        setBarcodeInput('');
        setError(
          saleChannel === 'wholesale'
            ? t('هذا الصنف مخفي من قناة الجملة.', 'This item is hidden from the wholesale channel.')
            : t('هذا الصنف مخفي من قناة التجزئة.', 'This item is hidden from the retail channel.')
        );
        return;
      }
      const matchedUnit = prod.units.find((u) => u.barcode === barcode);
      setSelectedProductId(prod.id);
      if (matchedUnit) {
        const channelPrice = resolveChannelSellingPrice(prod, matchedUnit, saleChannel);
        setSelectedUnitName(matchedUnit.name);
        setInputUnitPrice(channelPrice > 0 ? channelPrice : '');
      } else {
        const channelPrice = resolveChannelSellingPrice(prod, undefined, saleChannel);
        setSelectedUnitName(prod.baseUnit);
        setInputUnitPrice(channelPrice > 0 ? channelPrice : '');
      }
      setInputQuantity('');
      setBarcodeInput('');
      setError(null);
      window.setTimeout(() => qtyInputRef.current?.focus(), 30);
    } else {
      setError(
        t(
          `لم يتم العثور على صنف بالباركود أو الكود: ${barcode}`,
          `No item found with barcode or code: ${barcode}`
        )
      );
    }
  };

  const handleAddItem = () => {
    if (!selectedProduct) {
      setError(t('يرجى اختيار صنف أولاً', 'Please select an item first'));
      return;
    }
    const qtyVal = Number(inputQuantity || 0);
    const priceVal = Number(inputUnitPrice || 0);
    if (qtyVal <= 0) {
      setError(
        t(
          'يرجى إدخال كمية صحيحة أكبر من صفر',
          'Please enter a valid quantity greater than zero'
        )
      );
      return;
    }
    if (priceVal < 0) {
      setError(t('سعر البيع لا يمكن أن يكون سالباً', 'Selling price cannot be negative'));
      return;
    }

    let unitFactor = 1;
    let purchasePriceAtTime = selectedProduct.purchasePrice;
    const effectiveUnit = selectedUnitName || selectedProduct.baseUnit;

    if (effectiveUnit !== selectedProduct.baseUnit) {
      const u = selectedProduct.units.find((un) => un.name === effectiveUnit);
      if (u) {
        unitFactor = u.conversionFactor;
        purchasePriceAtTime = u.purchasePrice || selectedProduct.purchasePrice * unitFactor;
      }
    }

    if (!isProductAvailableForStorefront(selectedProduct, warehouses)) {
      setError(UNAVAILABLE_SALE_ITEM_MESSAGE);
      return;
    }

    const availInWh = selectedWarehouseId ? (selectedProduct.stockPerWarehouse[selectedWarehouseId] || 0) : 0;
    const sellableQty = computeProductSellableQtyClient(selectedProduct, warehouses);
    const reqBase = qtyVal * unitFactor;
    const existingBaseForProduct = items
      .filter((it) => it.productId === selectedProduct.id)
      .reduce((sum, it) => sum + it.quantity * (it.unitFactor || 1), 0);
    const isRepInvoice = Boolean(selectedRepId || currentUser?.role === 'representative');

    if (existingBaseForProduct + reqBase > sellableQty + 0.0001 && !isRepInvoice) {
      setError(
        t(
          `الكمية المتاحة للبيع من (${selectedProduct.name}) هي ${sellableQty} ${selectedProduct.baseUnit} فقط، ولا تكفي لإجمالي الكمية المطلوبة (${existingBaseForProduct + reqBase}).`,
          `Total sellable quantity for (${selectedProduct.name}) is ${sellableQty} ${t(selectedProduct.baseUnit)}, which is insufficient for requested (${existingBaseForProduct + reqBase}).`
        )
      );
      return;
    }

    if (
      invoiceStatusMode === 'confirmed' &&
      availInWh < existingBaseForProduct + reqBase &&
      !settings.allowNegativeStock &&
      !isRepInvoice
    ) {
      setError(
        t(
          `الكمية المتاحة بالمستودع من (${selectedProduct.name}) هي ${availInWh} ${selectedProduct.baseUnit}، وهي غير كافية لإجمالي الكمية المطلوبة (${existingBaseForProduct + reqBase}).`,
          `Available warehouse stock for (${selectedProduct.name}) is ${availInWh} ${t(selectedProduct.baseUnit)}, which is insufficient for total requested quantity (${existingBaseForProduct + reqBase}).`
        )
      );
      return;
    }

    const itemTotal = computeLineTotal(qtyVal, priceVal, 0);

    setItems((prev) => {
      const existingIdx = prev.findIndex(
        (it) => it.productId === selectedProduct.id && it.unit === effectiveUnit
      );
      if (existingIdx >= 0) {
        return prev.map((it, idx) => {
          if (idx !== existingIdx) return it;
          const nextQty = Number((it.quantity + qtyVal).toFixed(4));
          return {
            ...it,
            quantity: nextQty,
            unitPrice: priceVal,
            purchasePriceAtTime,
            total: computeLineTotal(nextQty, priceVal, it.discount || 0),
          };
        });
      }
      return [
        ...prev,
        {
          productId: selectedProduct.id,
          productName: selectedProduct.name,
          productCode: selectedProduct.code,
          barcode: selectedProduct.barcode,
          groupId: selectedProduct.groupId,
          groupName: selectedProduct.groupName,
          categoryId: selectedProduct.categoryId,
          categoryName: selectedProduct.category,
          unit: effectiveUnit,
          unitFactor,
          quantity: qtyVal,
          unitPrice: priceVal,
          sellingPrice: priceVal,
          purchasePriceAtTime,
          discount: 0,
          total: itemTotal,
        },
      ];
    });

    setSelectedProductId('');
    setSelectedUnitName('');
    setInputQuantity('');
    setInputUnitPrice('');
    setError(null);
    window.setTimeout(() => {
      productSearchRef.current?.focus();
    }, 30);
  };

  const handleRemoveItem = (index: number) => {
    setItems((prev) => prev.filter((_, i) => i !== index));
  };

  // Accounting Summary Totals
  const grossSubtotal = useMemo(
    () => roundCurrency(items.reduce((acc, it) => acc + it.quantity * it.unitPrice, 0)),
    [items]
  );

  const itemDiscountsTotal = useMemo(
    () => roundCurrency(items.reduce((acc, it) => acc + (it.discount || 0), 0)),
    [items]
  );

  const generalDiscountNum = useMemo(
    () => Math.max(0, roundCurrency(Number(discountTotal || 0))),
    [discountTotal]
  );

  const totalDiscount = useMemo(
    () => roundCurrency(itemDiscountsTotal + generalDiscountNum),
    [itemDiscountsTotal, generalDiscountNum]
  );

  const grandTotal = useMemo(
    () => Math.max(0, roundCurrency(grossSubtotal - totalDiscount)),
    [grossSubtotal, totalDiscount]
  );

  const totalPiecesCount = useMemo(
    () => computeInvoiceTotalPieces(items),
    [items]
  );

  // الحد الأدنى الإلزامي لقيمة فاتورة العميل (صافي الفاتورة = إجمالي الأصناف − الخصم اليدوي، بدون الرصيد السابق)
  const activeCustomerMinOrder = useMemo(() => {
    const pol =
      selectedCustomerId && customerMinOrderPolicy.customerId === selectedCustomerId
        ? customerMinOrderPolicy.policy
        : null;
    if (
      !pol ||
      pol.isEnabled === false ||
      pol.applies !== true ||
      pol.source !== 'customer_override' ||
      !(Number(pol.effectiveMinAmount || 0) > 0)
    ) {
      return null;
    }
    const minAmount = roundCurrency(Number(pol.effectiveMinAmount));
    const netAmount = grandTotal;
    const met = netAmount + 1e-9 >= minAmount;
    const shortfall = met ? 0 : roundCurrency(Math.max(0, minAmount - netAmount));
    return { minAmount, netAmount, met, shortfall };
  }, [selectedCustomerId, customerMinOrderPolicy, grandTotal]);

  const appliedAdvance = useMemo(() => {
    if (!sourceOrder) return 0;
    return Math.min(grandTotal, Math.max(0, Number(sourceOrder.advancePaidAmount || 0)));
  }, [sourceOrder, grandTotal]);

  const maxCashAtInvoice = useMemo(
    () => Math.max(0, roundCurrency(grandTotal - appliedAdvance)),
    [grandTotal, appliedAdvance]
  );

  const effectivePaidAtInvoice = useMemo(() => {
    if (paymentType === 'cash') return maxCashAtInvoice;
    if (paymentType === 'credit') return 0;
    return Math.min(maxCashAtInvoice, Math.max(0, Number(paidAmount) || 0));
  }, [paymentType, maxCashAtInvoice, paidAmount]);

  const remainingAmount = useMemo(
    () => Math.max(0, roundCurrency(grandTotal - appliedAdvance - effectivePaidAtInvoice)),
    [grandTotal, appliedAdvance, effectivePaidAtInvoice]
  );

  const previousBalance = selectedCustomer ? Number(selectedCustomer.currentBalance || 0) : null;
  const currentBalanceAfter =
    previousBalance !== null ? roundCurrency(previousBalance + remainingAmount) : null;

  const shortageItems = useMemo(() => {
    const list: Array<{
      productId: string;
      productName: string;
      unit: string;
      requestedQty: number;
      availableInVanQty: number;
      shortageQty: number;
    }> = [];

    items.forEach((it) => {
      const prod = products.find((p) => p.id === it.productId);
      if (prod) {
        const avail = prod.stockPerWarehouse[selectedWarehouseId] || 0;
        const reqBase = it.quantity * (it.unitFactor || 1);
        if (avail < reqBase) {
          list.push({
            productId: it.productId,
            productName: it.productName,
            unit: it.unit,
            requestedQty: reqBase,
            availableInVanQty: avail,
            shortageQty: reqBase - avail,
          });
        }
      }
    });

    return list;
  }, [items, products, selectedWarehouseId]);

  useEffect(() => {
    if (paymentType === 'cash') {
      setPaidAmount(maxCashAtInvoice > 0 ? maxCashAtInvoice : '');
    } else if (paymentType === 'credit') {
      setPaidAmount('');
    } else {
      setPaidAmount((prev) => {
        if (prev === '' || prev === undefined) return '';
        const n = Number(prev);
        if (!Number.isFinite(n) || n < 0) return '';
        return n > maxCashAtInvoice ? maxCashAtInvoice : prev;
      });
    }
  }, [paymentType, maxCashAtInvoice]);

  const handleSubmitInvoice = useCallback(
    async (modeOverride?: 'confirmed' | 'draft') => {
      if (isSubmitting) return;
      if (!canCreateSale) {
        setError(t('ليس لديك صلاحية إنشاء أو حفظ فواتير المبيعات', 'You do not have permission to save sales invoices'));
        return;
      }

      const targetMode = modeOverride ?? invoiceStatusMode;
      setInvoiceStatusMode(targetMode);

      // Prevent repeat duplicate creation when invoice is already saved
      if (savedInvoiceSnapshot) {
        if (savedInvoiceSnapshot.status === 'confirmed') return;
        if (savedInvoiceSnapshot.status === 'draft') {
          if (targetMode === 'draft') return;
          setError(null);
          setIsSubmitting(true);
          try {
            const confirmRes = await confirmDraftInvoice(savedInvoiceSnapshot.id);
            if (confirmRes.success && confirmRes.invoice) {
              setSavedInvoiceSnapshot(confirmRes.invoice);
              if (onInvoiceCreated) {
                onInvoiceCreated(confirmRes.invoice, false);
              }
            } else {
              setError(
                confirmRes.error
                  ? t(confirmRes.error)
                  : t('تعذر اعتماد المسودة المحفوظة', 'Unable to approve the saved draft')
              );
            }
          } finally {
            setIsSubmitting(false);
          }
        }
        return;
      }

      if (items.length === 0) {
        setError(t('يرجى إضافة صنف واحد على الأقل للفاتورة', 'Please add at least one item to the invoice'));
        return;
      }
      if (!selectedWarehouseId) {
        setError(t('يرجى اختيار المستودع المصروف منه', 'Please select the issue warehouse'));
        return;
      }
      if (paymentType !== 'credit' && effectivePaidAtInvoice > 0 && !selectedCashboxId) {
        setError(t('يرجى اختيار الخزينة المستلمة للتحصيل', 'Please select the receiving cashbox'));
        return;
      }
      const wh = warehouses.find((w) => w.id === selectedWarehouseId);
      const canNegative =
        Boolean(settings.allowNegativeStock) &&
        (currentUser?.role === 'admin' || Boolean(currentUser?.permissions?.canAllowNegativeInventory));
      const isRepInvoice = Boolean(selectedRepId || currentUser?.role === 'representative');

      const requestedByProd = new Map<string, number>();
      for (const it of items) {
        requestedByProd.set(
          it.productId,
          (requestedByProd.get(it.productId) || 0) + it.quantity * (it.unitFactor || 1)
        );
      }

      for (const [pid, reqBase] of requestedByProd.entries()) {
        const prod = products.find((p) => p.id === pid);
        if (!prod || !isProductAvailableForStorefront(prod, warehouses)) {
          setError(UNAVAILABLE_SALE_ITEM_MESSAGE);
          return;
        }
        const sellableQty = computeProductSellableQtyClient(prod, warehouses);
        if (!canNegative && !isRepInvoice && reqBase > sellableQty + 0.0001) {
          setError(
            t(
              `الكمية المتاحة للبيع من (${prod.name}) هي ${sellableQty} ${prod.baseUnit} فقط، ولا تكفي لإجمالي الكمية المطلوبة (${reqBase}).`,
              `Sellable stock for (${prod.name}) is only ${sellableQty} ${t(prod.baseUnit)}, insufficient for requested (${reqBase}).`
            )
          );
          return;
        }
      }

      if (targetMode === 'confirmed' && shortageItems.length > 0 && !canNegative) {
        const names = shortageItems
          .map((s) => `${s.productName} (${t('متاح', 'avail.')} ${s.availableInVanQty})`)
          .join(language === 'en' ? ', ' : '، ');
        setError(
          t(
            `لا يمكن اعتماد الفاتورة لعدم كفاية الرصيد في (${wh?.name || 'المستودع المحدد'}): ${names}. يمكنك الحفظ كمسودة أو تنفيذ تحويل مخزني أولاً.`,
            `Cannot confirm invoice due to insufficient stock in (${wh?.name ? translateSystemEntityName(wh.name) : t('المستودع المحدد', 'Selected Warehouse')}): ${names}. You can save as draft or make a stock transfer first.`
          )
        );
        return;
      }

      if (targetMode === 'confirmed' && activeCustomerMinOrder && !activeCustomerMinOrder.met) {
        setError(
          t(
            `لا يمكن اعتماد فاتورة البيع: صافي الفاتورة بعد الخصم اليدوي (${formatLocaleNumber(activeCustomerMinOrder.netAmount)} ${currencyLabel}) أقل من الحد الأدنى المطلوب للعميل (${formatLocaleNumber(activeCustomerMinOrder.minAmount)} ${currencyLabel}). قيمة النقص: ${formatLocaleNumber(activeCustomerMinOrder.shortfall)} ${currencyLabel}.`,
            `Cannot confirm sales invoice: net total after manual discount (${formatLocaleNumber(activeCustomerMinOrder.netAmount)} ${currencyLabel}) is below customer minimum (${formatLocaleNumber(activeCustomerMinOrder.minAmount)} ${currencyLabel}). Shortfall: ${formatLocaleNumber(activeCustomerMinOrder.shortfall)} ${currencyLabel}.`
          )
        );
        return;
      }

      const isCreditSale = paymentType === 'credit' || remainingAmount > 0.009;
      if (targetMode === 'confirmed' && selectedCustomer && isCreditSale) {
        if (selectedCustomer.allowCredit === false) {
          setError(
            t(
              `البيع الآجل موقوف للعميل (${selectedCustomer.name}) — يرجى التحصيل نقدياً بالكامل أو تعديل صلاحية الائتمان للعميل.`,
              `Credit sales are disabled for (${selectedCustomer.name}) — please collect in cash or enable customer credit.`
            )
          );
          return;
        }
        if (
          typeof selectedCustomer.creditLimit === 'number' &&
          Number.isFinite(selectedCustomer.creditLimit) &&
          currentBalanceAfter !== null &&
          currentBalanceAfter > selectedCustomer.creditLimit + 0.009
        ) {
          setError(
            t(
              `تجاوز الحد الائتماني للعميل (${selectedCustomer.name}): الرصيد بعد الفاتورة (${formatLocaleNumber(currentBalanceAfter)}) يتخطى الحد الأقصى (${formatLocaleNumber(selectedCustomer.creditLimit)}).`,
              `Customer credit limit exceeded for (${selectedCustomer.name}): projected balance (${formatLocaleNumber(currentBalanceAfter)}) exceeds limit (${formatLocaleNumber(selectedCustomer.creditLimit)}).`
            )
          );
          return;
        }
      }

      setError(null);
      setIsSubmitting(true);

      try {
        const rep =
          representatives.find((r) => r.id === selectedRepId) ||
          representatives.find((r) => r.userId && r.userId === currentUser?.id) ||
          (currentUser?.role !== 'representative'
            ? representatives.find(
                (r) => !r.userId && r.name.toLowerCase() === currentUser?.fullName?.toLowerCase()
              )
            : undefined);

        let linkedTransferId: string | undefined;
        let linkedTransferNumber: string | undefined;

        if (targetMode === 'confirmed' && shortageItems.length > 0 && rep && canNegative) {
          const mainWh = warehouses.find((w) => w.isDefault) || warehouses[0];
          if (mainWh) {
            const transferRes = await createRepItemTransfer({
              date: invoiceDate,
              representativeId: rep.id,
              representativeName: rep.name,
              sourceWarehouseId: mainWh.id,
              sourceWarehouseName: mainWh.name,
              targetWarehouseId: selectedWarehouseId,
              targetWarehouseName: wh?.name || `سيارة المندوب (${rep.name})`,
              items: shortageItems,
              notes: t(
                'طلب تحويل عهدة آلي مرتبط بالفاتورة',
                'Auto-generated custody transfer request linked to invoice'
              ),
            });
            if (transferRes.success && transferRes.request) {
              linkedTransferId = transferRes.request.id;
              linkedTransferNumber = transferRes.request.requestNumber;
            }
          }
        }

        const totalPaidOnInvoice = Math.min(grandTotal, appliedAdvance + effectivePaidAtInvoice);

        const payload = {
          date: invoiceDate,
          customerId: selectedCustomerId || undefined,
          customerName: selectedCustomer?.name || sourceOrder?.customerName || 'عميل نقدي / عام',
          representativeId: selectedRepId || rep?.id,
          representativeName: rep?.name,
          warehouseId: selectedWarehouseId,
          warehouseName: wh?.name || 'المستودع الرئيسي',
          items,
          subtotal: grossSubtotal,
          discountTotal: totalDiscount,
          taxTotal: 0,
          grandTotal,
          paidAmount: totalPaidOnInvoice,
          appliedAdvanceAmount: appliedAdvance,
          paidAtInvoice: effectivePaidAtInvoice,
          remainingAmount: Math.max(0, roundCurrency(grandTotal - totalPaidOnInvoice)),
          paymentType,
          saleChannel,
          paymentMethod: 'cash' as const,
          cashboxId: paymentType === 'credit' || effectivePaidAtInvoice <= 0 ? '' : selectedCashboxId,
          status: targetMode,
          notes: notes.trim(),
          linkedRepTransferId: linkedTransferId,
          linkedRepTransferNumber: linkedTransferNumber,
        };

        const res = sourceOrder
          ? await convertOrderToInvoice(sourceOrder.id, payload)
          : await createSalesInvoice(payload);

        if (res.success && res.invoice) {
          setSavedInvoiceSnapshot(res.invoice);
          if (onInvoiceCreated) {
            onInvoiceCreated(res.invoice, false);
          }
        } else {
          setError(
            res.error ? t(res.error) : t('حدث خطأ أثناء حفظ الفاتورة', 'An error occurred while saving the invoice')
          );
        }
      } finally {
        setIsSubmitting(false);
      }
    },
    [
      isSubmitting,
      canCreateSale,
      savedInvoiceSnapshot,
      confirmDraftInvoice,
      items,
      products,
      warehouses,
      selectedWarehouseId,
      representatives,
      selectedRepId,
      currentUser,
      settings.allowNegativeStock,
      invoiceStatusMode,
      shortageItems,
      createRepItemTransfer,
      invoiceDate,
      selectedCustomerId,
      selectedCustomer,
      sourceOrder,
      grossSubtotal,
      totalDiscount,
      grandTotal,
      appliedAdvance,
      effectivePaidAtInvoice,
      remainingAmount,
      currentBalanceAfter,
      paymentType,
      saleChannel,
      selectedCashboxId,
      notes,
      convertOrderToInvoice,
      createSalesInvoice,
      onInvoiceCreated,
      language,
      t,
    ]
  );

  const handlePrintSavedInvoice = useCallback(() => {
    if (!savedInvoiceSnapshot || !canPrintDoc) return;
    setIsPrintModalOpen(true);
  }, [savedInvoiceSnapshot, canPrintDoc]);

  const submitRef = useRef(handleSubmitInvoice);
  submitRef.current = handleSubmitInvoice;

  useEffect(() => {
    if (!isOpen) return;
    const u1 = registerHandler('action:save_invoice', () => submitRef.current());
    const u2 = registerHandler('action:focus_product_search', () => productSearchRef.current?.focus());
    return () => {
      u1();
      u2();
    };
  }, [isOpen, registerHandler]);

  const currencyLabel = t(settings.currency);
  const inlinePreviewTotal =
    inputQuantity !== '' && inputUnitPrice !== ''
      ? computeLineTotal(Number(inputQuantity), Number(inputUnitPrice), 0)
      : 0;

  const savedDocMeta: SavedDocumentMeta | null = savedInvoiceSnapshot
    ? {
        docNumber: savedInvoiceSnapshot.invoiceNumber,
        statusLabel:
          savedInvoiceSnapshot.syncStatus === 'pending' || Boolean(savedInvoiceSnapshot.localId)
            ? t('تم حفظ الفاتورة محليًا وتنتظر المزامنة', 'Invoice saved locally and waiting to sync')
            : savedInvoiceSnapshot.status === 'draft'
            ? t('مسودة', 'Draft')
            : t('مؤكدة ومعتمدة', 'Confirmed & Approved'),
        isDraft: savedInvoiceSnapshot.status === 'draft',
      }
    : null;

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        title={
          sourceOrder
            ? t(
                `تحويل طلب العميل (${sourceOrder.requestNumber}) إلى فاتورة بيع`,
                `Convert Customer Order (${sourceOrder.requestNumber}) to Sales Invoice`
              )
            : t('إنشاء فاتورة مبيعات جديدة', 'Create New Sales Invoice')
        }
        subtitle={
          sourceOrder
            ? t(
                `العميل: ${sourceOrder.customerName} — راجع الأسعار والكميات واختر الاعتماد أو الحفظ كمسودة`,
                `Customer: ${sourceOrder.customerName} — Review prices and quantities and choose confirm or save as draft`
              )
            : t(
                'إصدار فاتورة بيع وتحديث المخازن وحسابات العملاء والخزينة آلياً',
                'Issue a sales invoice and automatically update warehouses, customer balances, and cashbox'
              )
        }
        maxWidth="4xl"
        footer={
          <DocumentActionFooter
            isSaving={isSubmitting}
            canSave={canCreateSale}
            saveDisabledReason={
              !canCreateSale
                ? t('ليس لديك صلاحية إنشاء أو حفظ فواتير المبيعات', 'You do not have permission to save sales invoices')
                : undefined
            }
            canPrint={canPrintDoc}
            printDisabledReason={
              !canPrintDoc
                ? t('ليس لديك صلاحية طباعة الفواتير', 'You do not have permission to print invoices')
                : undefined
            }
            savedDoc={savedDocMeta}
            allowSaveWhenSavedDraft
            onSave={() => handleSubmitInvoice('confirmed')}
            saveLabel={
              savedInvoiceSnapshot?.status === 'draft'
                ? t('اعتماد الفاتورة', 'Confirm Invoice')
                : t('حفظ', 'Save')
            }
            onSaveDraft={() => handleSubmitInvoice('draft')}
            saveDraftLabel={t('حفظ كمسودة', 'Save Draft')}
            canSaveDraft={!savedInvoiceSnapshot}
            onPrint={handlePrintSavedInvoice}
            printLabel={t('طباعة الفاتورة', 'Print Invoice')}
            onNewDocument={!sourceOrder ? resetFormForNewInvoice : undefined}
            onClose={onClose}
            extraSummary={
              <div className="flex flex-wrap items-center gap-3 text-xs font-black tabular-nums">
                <span className="text-slate-700 dark:text-[#CBD9EE]" data-testid="composer-total-pieces">
                  {t('إجمالي عدد القطع:', 'Total Pieces:')} {formatTotalPiecesValue(totalPiecesCount)} {t('قطعة', 'pcs')}
                </span>
                <span className="text-[#011E58] dark:text-[#85B8FF]">
                  {t('صافي الفاتورة:', 'Net Total:')} {formatLocaleNumber(grandTotal)} {currencyLabel}
                </span>
              </div>
            }
          />
        }
      >
        <div
          data-document-hotkey-scope="true"
          onKeyDown={(e) =>
            handleDocumentKeyDown(e, {
              onSave: () => {
                if (!isSubmitting && items.length > 0 && canCreateSale) {
                  handleSubmitInvoice();
                }
              },
              onFocusProductSearch: () => productSearchRef.current?.focus(),
              onFocusPartySelect: () => {
                const btn = e.currentTarget.querySelector<HTMLElement>('[data-doc-party-select="true"]');
                btn?.focus();
              },
            })
          }
          className="space-y-2.5 text-xs"
        >
        {error && (
          <div className="p-2 bg-red-50 border border-red-200 text-red-700 rounded-md font-bold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Header Row */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 bg-slate-50 p-2.5 rounded-lg border border-slate-200">
          <div>
            <SearchableFilterSelect
              id="sale-modal-customer"
              isDocPartySelect
              label={t('العميل', 'Customer')}
              disabled={Boolean(sourceOrder)}
              value={selectedCustomerId}
              onChange={setSelectedCustomerId}
              options={customers.map((c) => ({
                value: c.id,
                label: c.shopName ? `${c.shopName} (${c.name})` : c.name,
                subtitle: c.phone || undefined,
                badge:
                  c.currentBalance > 0
                    ? `${t('عليه:', 'Owes:')} ${formatLocaleNumber(c.currentBalance)}`
                    : `${t('رصيد:', 'Bal:')} ${formatLocaleNumber(c.currentBalance)}`,
                searchText: `${c.name} ${c.shopName || ''} ${c.phone || ''} ${c.code || ''}`,
              }))}
              includeAllOption={false}
              placeholder={t('-- عميل نقدي / ابحث عن عميل --', '-- Cash Walk-in / Search Customer --')}
              minSearchChars={1}
              searchPlaceholder={t(
                'اكتب حرفاً واحداً على الأقل باسم العميل أو الهاتف...',
                'Type at least 1 char by customer, shop, or phone...'
              )}
              allowClear={!sourceOrder}
              minPanelWidth={260}
              buttonClassName="rounded-md h-8"
              onAfterSelect={() => {
                window.setTimeout(() => groupTriggerRef.current?.focus(), 20);
              }}
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
              {t('المستودع المصروف منه:', 'Issue Warehouse:')}
            </label>
            <select
              value={selectedWarehouseId}
              onChange={(e) => setSelectedWarehouseId(e.target.value)}
              className="w-full h-8 bg-white border border-slate-300 rounded-md px-2 text-xs font-bold text-slate-800"
            >
              <option value="">{t('-- اختيار المستودع --', '-- Select Warehouse --')}</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {t(w.name)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <SearchableFilterSelect
              id="sale-modal-rep"
              label={t('المندوب', 'Rep')}
              value={selectedRepId}
              onChange={setSelectedRepId}
              options={representatives.map((r) => ({
                value: r.id,
                label: r.name,
                subtitle: r.phone || undefined,
                searchText: `${r.name} ${r.phone || ''}`,
              }))}
              includeAllOption={false}
              placeholder={t('-- اختيار المندوب (أو بيع مباشر) --', '-- Select Rep (or Direct Sale) --')}
              minSearchChars={1}
              searchPlaceholder={t('اكتب حرفاً واحداً على الأقل باسم المندوب...', 'Type at least 1 char by rep name...')}
              allowClear
              buttonClassName="rounded-md h-8"
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
              {t('تاريخ الفاتورة:', 'Invoice Date:')}
            </label>
            <input
              type="date"
              value={invoiceDate}
              onChange={(e) => setInvoiceDate(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  groupTriggerRef.current?.focus();
                }
              }}
              className="w-full h-8 bg-white border border-slate-300 rounded-md px-2 font-mono text-xs font-bold"
            />
          </div>
          <div className="sm:col-span-4 flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200">
            <span className="text-[11px] font-bold text-slate-700">
              {t('قناة البيع (فصل الجملة والتجزئة):', 'Sale Channel (Wholesale / Retail):')}
            </span>
            <div className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white p-0.5">
              <button
                type="button"
                onClick={() => {
                  setSaleChannel('wholesale');
                  if (selectedProduct) {
                    const matched = selectedProduct.units?.find((u) => u.name === selectedUnitName);
                    const nextPrice = resolveChannelSellingPrice(selectedProduct, matched, 'wholesale');
                    setInputUnitPrice(nextPrice > 0 ? nextPrice : '');
                  }
                }}
                className={`px-3 h-7 rounded text-[11px] font-black cursor-pointer transition-colors ${
                  saleChannel === 'wholesale'
                    ? 'bg-[#003589] text-white'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                {t('جملة', 'Wholesale')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSaleChannel('retail');
                  if (selectedProduct) {
                    const matched = selectedProduct.units?.find((u) => u.name === selectedUnitName);
                    const nextPrice = resolveChannelSellingPrice(selectedProduct, matched, 'retail');
                    setInputUnitPrice(nextPrice > 0 ? nextPrice : '');
                  }
                }}
                className={`px-3 h-7 rounded text-[11px] font-black cursor-pointer transition-colors ${
                  saleChannel === 'retail'
                    ? 'bg-emerald-700 text-white'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                {t('تجزئة', 'Retail')}
              </button>
            </div>
          </div>
        </div>

        {/* Classic Inline Item Add Bar */}
        <div className="bg-blue-50/60 p-2.5 rounded-lg border border-blue-200 space-y-2">
          <LinkedGroupCategoryFilter
            productGroups={productGroups}
            categories={categories}
            selectedGroupId={itemGroupFilter}
            selectedCategoryId={itemCategoryFilter}
            groupTriggerRef={groupTriggerRef}
            categoryTriggerRef={categoryTriggerRef}
            allowAll={false}
            minSearchChars={1}
            autoAdvanceOnSelect
            onCategoryAfterSelect={() => {
              window.setTimeout(() => productSearchRef.current?.focus(), 20);
            }}
            onFilterChange={(nextGroupId, nextCategoryId) => {
              setItemGroupFilter(nextGroupId);
              setItemCategoryFilter(nextCategoryId);
              const { clearSelectedProduct } = resolveGroupCategoryCascade(
                products,
                productGroups,
                categories,
                nextGroupId,
                nextCategoryId,
                selectedProductId
              );
              if (clearSelectedProduct) {
                setSelectedProductId('');
                setSelectedUnitName('');
                setInputQuantity('');
                setInputUnitPrice('');
              }
            }}
          />
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
            <form onSubmit={handleBarcodeSubmit} className="sm:col-span-4">
              <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                {t('قراءة باركود سريع:', 'Quick Barcode Scan:')}
              </label>
              <div className="relative flex items-center">
                <Barcode className="w-3.5 h-3.5 text-slate-400 absolute start-2 pointer-events-none" />
                <input
                  type="text"
                  value={barcodeInput}
                  onChange={(e) => setBarcodeInput(e.target.value)}
                  placeholder={t('امسح الباركود واضغط Enter...', 'Scan barcode & press Enter...')}
                  className="w-full h-8 ps-7 pe-2 bg-white border border-slate-300 rounded-md text-xs font-mono"
                />
              </div>
            </form>
            <div className="sm:col-span-8">
              <div className="flex items-center justify-between gap-2 mb-0.5">
                <label className="block text-[11px] font-bold text-slate-700">
                  {t('اختيار الصنف:', 'Select Item:')}
                </label>
                {canAddProduct && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuickAddInitialName('');
                      setIsQuickAddOpen(true);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-[#003589] hover:text-[#0049B0] cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{t('إضافة صنف جديد', 'Add New Product')}</span>
                  </button>
                )}
              </div>
              <ProductSearchSelect
                inputRef={productSearchRef}
                products={scopedSaleProducts}
                warehouses={warehouses}
                warehouseId={selectedWarehouseId}
                selectedProductId={selectedProductId}
                priceMode="selling"
                currency={settings.currency}
                minSearchChars={1}
                canQuickAddProduct={canAddProduct}
                onQuickAddProduct={(q) => {
                  setQuickAddInitialName(q || '');
                  setIsQuickAddOpen(true);
                }}
                placeholder={t('اكتب حرفاً واحداً على الأقل باسم الصنف أو الكود أو الباركود...', 'Type at least 1 char for item...')}
                onSelect={(prod) => handleProductSelect(prod.id, prod)}
                onAfterSelect={() => {
                  window.setTimeout(() => qtyInputRef.current?.focus(), 20);
                }}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-12 gap-2 items-end">
            <div className="sm:col-span-3">
              <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                {t('الوحدة:', 'Unit:')}
              </label>
              <select
                disabled={!selectedProduct}
                value={selectedUnitName}
                onChange={(e) => handleUnitChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    qtyInputRef.current?.focus();
                    qtyInputRef.current?.select();
                  }
                }}
                className="w-full h-8 bg-white border border-slate-300 rounded-md px-2 text-xs font-bold disabled:bg-slate-100"
              >
                {productUnitOptions.length === 0 ? (
                  <option value="">{t('-- الوحدة --', '-- Unit --')}</option>
                ) : (
                  productUnitOptions.map((u) => (
                    <option key={u.name} value={u.name}>
                      {t(u.name)}
                    </option>
                  ))
                )}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                {t('الكمية:', 'Qty:')}
              </label>
              <QuantityInput
                inputRef={qtyInputRef}
                allowDecimals
                min={0.001}
                disabled={!selectedProduct}
                value={inputQuantity}
                onChange={(val) => setInputQuantity(val)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    window.setTimeout(() => {
                      unitPriceInputRef.current?.focus();
                      unitPriceInputRef.current?.select();
                    }, 10);
                  }
                }}
                placeholder=""
                ariaLabel={t('الكمية', 'Quantity')}
                inputClassName="w-full h-8 bg-white border border-slate-300 rounded-md px-2 text-center font-mono font-bold text-xs disabled:bg-slate-100"
              />
            </div>
            <div className="sm:col-span-3">
              <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                {t('سعر الوحدة', 'Unit Price')} ({currencyLabel}):
              </label>
              <input
                ref={unitPriceInputRef}
                type="number"
                min={0}
                step="0.5"
                disabled={!selectedProduct || !canEditSalePrice}
                value={inputUnitPrice}
                onChange={(e) => setInputUnitPrice(e.target.value === '' ? '' : Math.max(0, Number(e.target.value)))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    handleAddItem();
                  }
                }}
                className="w-full h-8 bg-white border border-slate-300 rounded-md px-2 text-center font-mono font-bold text-xs disabled:bg-slate-100"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                {t('القيمة:', 'Line Total:')}
              </label>
              <div className="w-full h-8 bg-slate-100 border border-slate-200 rounded-md px-2 flex items-center justify-center font-mono font-black text-blue-950">
                {formatLocaleNumber(inlinePreviewTotal)}
              </div>
            </div>
            <div className="col-span-2 sm:col-span-2">
              <button
                type="button"
                disabled={!selectedProduct}
                onClick={handleAddItem}
                className="w-full h-8 flex items-center justify-center gap-1 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white font-bold text-xs disabled:opacity-50 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('إضافة', 'Add')}</span>
              </button>
            </div>
          </div>

          {canViewPriceHistory && selectedCustomerId && selectedProduct && (
            <CustomerLastPricesBar
              entries={customerProductHistoryEntries}
              currencyLabel={currencyLabel}
              loading={isLoadingPriceHistory && priceHistoryState.customerId !== selectedCustomerId}
              allowSelect={Boolean(selectedProduct) && canEditSalePrice}
              onSelectPrice={(unitPrice) => {
                setInputUnitPrice(unitPrice);
                window.setTimeout(() => unitPriceInputRef.current?.focus(), 15);
              }}
              compact
            />
          )}
        </div>

        {gridNotice && (
          <div
            className={`px-2.5 py-1.5 rounded-md border text-[11px] font-bold flex items-center justify-between gap-2 ${
              gridNotice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : gridNotice.type === 'warning'
                ? 'bg-amber-50 border-amber-200 text-amber-800'
                : gridNotice.type === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-blue-50 border-blue-200 text-blue-900'
            }`}
          >
            <span>{gridNotice.text}</span>
            <button
              type="button"
              onClick={() => setGridNotice(null)}
              className="text-[10px] underline cursor-pointer"
            >
              {t('إغلاق', 'Close')}
            </button>
          </div>
        )}

        <EditableItemGrid
          rows={items.map((item, idx) => {
            const prod = products.find((p) => p.id === item.productId);
            return {
              ...item,
              productCode: item.productCode || prod?.code,
              groupName: item.groupName || prod?.groupName,
              categoryName: item.categoryName || prod?.category,
              sellingPrice: item.sellingPrice ?? item.unitPrice,
              rowKey: `${item.productId}-${item.unit}-${idx}`,
            };
          })}
          products={products}
          warehouses={warehouses}
          currency={settings.currency}
          priceMode="selling"
          showPriceColumns
          showDiscountColumn
          allowUnitEdit
          allowQtyEdit
          allowPriceEdit={canEditSalePrice}
          allowDiscountEdit={canApplyDiscount}
          canDelete
          canDuplicate
          canAddNew
          hideCostInfo={!canViewPurchaseCost}
          canViewPurchasePrice={canViewPurchaseCost}
          recalcPriceOnUnitChange
          maxHeightClass="max-h-60"
          onFocusedRowChange={(_row, idx) => {
            setFocusedGridRowIndex(typeof idx === 'number' && idx >= 0 ? idx : null);
          }}
          onUpdateRow={(idx, patch) => {
            const targetRow = items[idx];
            if (!targetRow) return;
            const prod = products.find((p) => p.id === targetRow.productId);
            const nextUnit = patch.unit ?? targetRow.unit;
            const nextFactor = patch.unitFactor ?? targetRow.unitFactor;
            const nextQty = patch.quantity !== undefined ? Math.max(0.001, patch.quantity) : targetRow.quantity;
            if (!prod || !isProductAvailableForStorefront(prod, warehouses)) {
              setError(UNAVAILABLE_SALE_ITEM_MESSAGE);
              return;
            }
            const totalForProd = items.reduce(
              (sum, r, i) =>
                r.productId !== targetRow.productId
                  ? sum
                  : sum + (i === idx ? nextQty * (nextFactor || 1) : r.quantity * (r.unitFactor || 1)),
              0
            );
            const sellableQty = computeProductSellableQtyClient(prod, warehouses);
            if (totalForProd > sellableQty + 0.0001 && !selectedRepId && currentUser?.role !== 'representative') {
              setError(
                t(
                  `الكمية المتاحة للبيع من (${prod.name}) هي ${sellableQty} ${prod.baseUnit} فقط.`,
                  `Sellable stock for (${prod.name}) is only ${sellableQty} ${t(prod.baseUnit)}.`
                )
              );
              return;
            }
            setError(null);
            setItems((prev) =>
              prev.map((row, i) => {
                if (i !== idx) return row;
                const nextPrice = patch.unitPrice !== undefined ? Math.max(0, patch.unitPrice) : row.unitPrice;
                const nextDisc = patch.discount !== undefined ? Math.max(0, patch.discount) : (row.discount || 0);
                return {
                  ...row,
                  unit: nextUnit,
                  unitFactor: nextFactor,
                  quantity: nextQty,
                  unitPrice: nextPrice,
                  purchasePriceAtTime: patch.purchasePriceAtTime ?? row.purchasePriceAtTime,
                  discount: nextDisc,
                  total: patch.total ?? computeLineTotal(nextQty, nextPrice, nextDisc),
                };
              })
            );
          }}
          onDeleteRow={handleRemoveItem}
          onDuplicateRow={(idx) => {
            const target = items[idx];
            if (!target) return;
            const prod = products.find((p) => p.id === target.productId);
            if (!prod || !isProductAvailableForStorefront(prod, warehouses)) {
              setError(UNAVAILABLE_SALE_ITEM_MESSAGE);
              return;
            }
            const totalAfterDup =
              items
                .filter((r) => r.productId === target.productId)
                .reduce((sum, r) => sum + r.quantity * (r.unitFactor || 1), 0) +
              target.quantity * (target.unitFactor || 1);
            const sellableQty = computeProductSellableQtyClient(prod, warehouses);
            if (totalAfterDup > sellableQty + 0.0001 && !selectedRepId && currentUser?.role !== 'representative') {
              setError(
                t(
                  `الكمية المتاحة للبيع من (${prod.name}) هي ${sellableQty} ${prod.baseUnit} فقط.`,
                  `Sellable stock for (${prod.name}) is only ${sellableQty} ${t(prod.baseUnit)}.`
                )
              );
              return;
            }
            setItems((prev) => {
              const row = prev[idx];
              if (!row) return prev;
              const copy = { ...row };
              return [...prev.slice(0, idx + 1), copy, ...prev.slice(idx + 1)];
            });
          }}
          onAddNewItem={() => window.setTimeout(() => productSearchRef.current?.focus(), 20)}
          onGridAdvanceOut={() => window.setTimeout(() => productSearchRef.current?.focus(), 20)}
          onNotify={(text, type = 'info') => {
            setGridNotice({ text, type });
            window.setTimeout(() => {
              setGridNotice((cur) => (cur?.text === text ? null : cur));
            }, 2500);
          }}
          emptyStateText={t(
            'لم يتم إضافة أي أصناف بعد — ابحث عن الصنف أو امسح الباركود للإضافة',
            'No items added yet — search an item or scan barcode to add'
          )}
        />

        {selectedCustomerId &&
          !selectedProduct &&
          focusedGridRowIndex !== null &&
          items[focusedGridRowIndex] &&
          (() => {
            const focusedRow = items[focusedGridRowIndex];
            const focusedProd = products.find((p) => p.id === focusedRow.productId) || null;
            if (!focusedProd) return null;
            const activeMap =
              priceHistoryState.customerId === selectedCustomerId ? priceHistoryState.map : {};
            const raw =
              activeMap[focusedProd.id] ||
              (priceHistoryState.customerId !== selectedCustomerId && !isLoadingPriceHistory
                ? selectedCustomer?.priceHistory?.[focusedProd.id]
                : undefined) ||
              [];
            const rowEntries = formatCustomerPriceHistoryForDisplay({
              entries: raw,
              product: focusedProd,
              selectedUnitName: focusedRow.unit,
              sortMode: 'newest',
            });
            return canViewPriceHistory ? (
              <CustomerLastPricesBar
                entries={rowEntries}
                currencyLabel={currencyLabel}
                loading={isLoadingPriceHistory && priceHistoryState.customerId !== selectedCustomerId}
                allowSelect={canEditSalePrice}
                onSelectPrice={(unitPrice) => {
                  setItems((prev) =>
                    prev.map((row, i) =>
                      i === focusedGridRowIndex
                        ? {
                            ...row,
                            unitPrice,
                            total: computeLineTotal(row.quantity, unitPrice, row.discount || 0),
                          }
                        : row
                    )
                  );
                }}
                compact
              />
            ) : null;
          })()}

        {/* Compact Collapsible Per-Company Price Override Bar (Invoice-Only — Never Changes DB Product Prices) */}
        {canEditSalePrice && invoiceCompanyGroups.length > 0 && (
          <div className="rounded-lg border border-slate-200 dark:border-[#21375C] bg-[#F6F9FE] dark:bg-[#10203D] overflow-hidden">
            <button
              type="button"
              data-testid="toggle-company-pricing-btn"
              onClick={() => setIsCompanyPricingOpen((v) => !v)}
              className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] font-bold text-[#011E58] dark:text-[#85B8FF] hover:bg-[#EEF3FA] dark:hover:bg-[#162C52] transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {t(
                    `أسعار الشركات داخل الفاتورة (${invoiceCompanyGroups.length})`,
                    `Company Pricing Inside Invoice (${invoiceCompanyGroups.length})`
                  )}
                </span>
              </span>
              <span className="text-[10px] font-semibold text-slate-500 dark:text-[#97AECE]">
                {isCompanyPricingOpen ? t('إخفاء', 'Hide') : t('تعديل سعر شركة', 'Override price')}
              </span>
            </button>

            {isCompanyPricingOpen && (
              <div
                data-testid="company-pricing-panel"
                className="p-2 border-t border-slate-200 dark:border-[#21375C] space-y-1.5 text-[11px]"
              >
                <p className="text-[10px] text-slate-500 dark:text-[#97AECE]">
                  {t(
                    'تعديل السعر هنا يُطبّق على هذه الفاتورة فقط (فاتورة التحضير وفاتورة العميل معًا) ولا يغيّر أسعار الأصناف الأساسية في قاعدة البيانات.',
                    'Overrides here apply to this invoice only (both prep and customer copies) and never change base product prices in the database.'
                  )}
                </p>
                <div className="space-y-1">
                  {invoiceCompanyGroups.map((grp) => (
                    <div
                      key={grp.key}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 dark:border-[#2A436E] bg-white dark:bg-[#0D1A33] px-2 py-1"
                    >
                      <div className="min-w-0">
                        <strong className="text-slate-900 dark:text-[#EEF4FC]">{grp.companyName}</strong>
                        <span className="text-slate-500 dark:text-[#97AECE] ms-1.5 font-mono">
                          ({formatLocaleNumber(grp.totalQty)} {t(grp.unit)} · {grp.itemsCount} {t('صنف', 'items')})
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={companyPriceDrafts[grp.key] ?? String(grp.avgPrice)}
                          onChange={(e) =>
                            setCompanyPriceDrafts((prev) => ({ ...prev, [grp.key]: e.target.value }))
                          }
                          aria-label={`${t('سعر وحدة', 'Unit price')} ${grp.companyName}`}
                          className="w-20 h-7 px-1.5 rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] font-mono text-[11px] font-bold text-slate-900 dark:text-white"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            handleApplyCompanyUnitPrice(grp.key, grp.rowIndices, grp.companyName, grp.unit)
                          }
                          className="h-7 px-2.5 rounded bg-[#003589] hover:bg-[#011E58] text-white font-bold text-[10.5px] cursor-pointer"
                        >
                          {t('تطبيق', 'Apply')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Shortage Warning */}
        {shortageItems.length > 0 && invoiceStatusMode === 'confirmed' && (
          <div className="p-2 bg-amber-50 border border-amber-200 rounded-lg text-xs space-y-1">
            <div className="flex items-center gap-1.5 font-black text-amber-900">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              <span>
                {t(
                  `تنبيه المخزون: عجز في (${shortageItems.length}) أصناف`,
                  `Inventory Alert: Shortage in (${shortageItems.length}) items`
                )}
              </span>
            </div>
            <div className="flex flex-wrap gap-1 pt-0.5">
              {shortageItems.map((sh, i) => (
                <span
                  key={i}
                  className="inline-flex items-center gap-1 px-2 py-0.5 bg-white border border-amber-300 rounded text-[10px] font-bold text-amber-900"
                >
                  <span>{sh.productName}:</span>
                  <span className="text-red-600 font-mono">
                    {t('عجز', 'Shortage')} {sh.shortageQty} {t(sh.unit)}
                  </span>
                  <span className="text-slate-400 font-mono">
                    ({t('المتاح:', 'Avail:')} {sh.availableInVanQty})
                  </span>
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Payment & Totals Summary Section */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
          <div className="space-y-2 bg-slate-50 p-2.5 rounded-lg border border-slate-200">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                  {t('نظام الدفع:', 'Payment Mode:')}
                </label>
                <div className="grid grid-cols-3 gap-1 font-bold text-[11px]">
                  <button
                    type="button"
                    onClick={() => setPaymentType('cash')}
                    className={`h-8 rounded border cursor-pointer ${
                      paymentType === 'cash'
                        ? 'bg-[#003589] text-white border-[#003589]'
                        : 'bg-white text-slate-700 border-slate-300'
                    }`}
                  >
                    {t('نقدي', 'Cash')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (paymentType === 'cash') setPaidAmount('');
                      setPaymentType('partial');
                    }}
                    className={`h-8 rounded border cursor-pointer ${
                      paymentType === 'partial'
                        ? 'bg-[#003589] text-white border-[#003589]'
                        : 'bg-white text-slate-700 border-slate-300'
                    }`}
                  >
                    {t('جزئي', 'Partial')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentType('credit')}
                    className={`h-8 rounded border cursor-pointer ${
                      paymentType === 'credit'
                        ? 'bg-[#003589] text-white border-[#003589]'
                        : 'bg-white text-slate-700 border-slate-300'
                    }`}
                  >
                    {t('آجل', 'Credit')}
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                  {t('وضع الحفظ:', 'Save Mode:')}
                </label>
                <div className="grid grid-cols-2 gap-1 font-bold text-[11px]">
                  <button
                    type="button"
                    onClick={() => setInvoiceStatusMode('confirmed')}
                    className={`h-8 px-1.5 rounded border cursor-pointer ${
                      invoiceStatusMode === 'confirmed'
                        ? 'bg-[#011E58] text-white border-[#011E58]'
                        : 'bg-white text-slate-700 border-slate-300'
                    }`}
                  >
                    {t('اعتماد وإصدار', 'Confirm & Issue')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setInvoiceStatusMode('draft')}
                    className={`h-8 px-1.5 rounded border cursor-pointer ${
                      invoiceStatusMode === 'draft'
                        ? 'bg-amber-600 text-white border-amber-600'
                        : 'bg-white text-slate-700 border-slate-300'
                    }`}
                  >
                    {t('مسودة', 'Draft')}
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                  {t('الخزينة:', 'Cashbox:')}
                </label>
                <select
                  value={selectedCashboxId}
                  disabled={paymentType === 'credit' || maxCashAtInvoice <= 0}
                  onChange={(e) => setSelectedCashboxId(e.target.value)}
                  className="w-full h-8 bg-white border border-slate-300 rounded-md px-2 text-xs font-bold disabled:bg-slate-100 disabled:text-slate-400"
                >
                  <option value="">{t('-- اختيار الخزينة --', '-- Select Cashbox --')}</option>
                  {cashboxes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {t(c.name)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                  {t('الخصم العام', 'Discount')} ({currencyLabel}):
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.5"
                  disabled={!canApplyDiscount}
                  value={discountTotal}
                  onChange={(e) => setDiscountTotal(e.target.value === '' ? '' : Math.max(0, Number(e.target.value)))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const formRoot = e.currentTarget.closest('.space-y-2\\.5');
                      const nextEl = formRoot?.querySelector<HTMLElement>('[data-sale-footer="paid"], [data-sale-footer="notes"]');
                      nextEl?.focus();
                    }
                  }}
                  className="w-full h-8 bg-white border border-slate-300 rounded-md px-2 text-center font-mono font-bold disabled:bg-slate-100 disabled:text-slate-400"
                />
              </div>
            </div>

            {paymentType === 'partial' && (
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                  {t('المبلغ المدفوع الآن', 'Amount Paid Now')} ({currencyLabel}):
                </label>
                <input
                  data-sale-footer="paid"
                  type="number"
                  min={0}
                  max={maxCashAtInvoice}
                  step="0.5"
                  value={paidAmount}
                  onChange={(e) => setPaidAmount(e.target.value === '' ? '' : Math.max(0, Number(e.target.value)))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const formRoot = e.currentTarget.closest('.space-y-2\\.5');
                      const nextEl = formRoot?.querySelector<HTMLElement>('[data-sale-footer="notes"]');
                      nextEl?.focus();
                    }
                  }}
                  className="w-full h-8 bg-white border border-blue-400 rounded-md px-2 text-center font-mono font-black text-blue-950"
                />
              </div>
            )}

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                {t('ملاحظات:', 'Notes:')}
              </label>
              <input
                data-sale-footer="notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (items.length > 0 && !isSubmitting && canCreateSale && !savedInvoiceSnapshot) {
                      handleSubmitInvoice();
                    }
                  }
                }}
                className="w-full h-8 bg-white border border-slate-300 rounded-md px-2 text-xs"
              />
            </div>
          </div>

          <div className="bg-blue-50/50 p-2.5 rounded-lg border border-blue-200 flex flex-col justify-between space-y-1.5">
            <div className="space-y-1 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-600 font-semibold">{t('إجمالي عدد القطع:', 'Total Pieces:')}</span>
                <span className="font-mono font-bold text-[#011E58]">{formatTotalPiecesValue(totalPiecesCount)} {t('قطعة', 'pcs')}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600 font-semibold">{t('الإجمالي قبل الخصم:', 'Subtotal:')}</span>
                <span className="font-mono font-bold text-slate-800">{formatLocaleNumber(grossSubtotal)} {currencyLabel}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600 font-semibold">{t('الخصم:', 'Discount:')}</span>
                <span className="font-mono font-bold text-rose-700">{formatLocaleNumber(totalDiscount)} {currencyLabel}</span>
              </div>
              {appliedAdvance > 0 && (
                <div className="flex justify-between text-emerald-800 font-bold">
                  <span>{t('الدفعة المقدمة المخصومة:', 'Applied Advance:')}</span>
                  <span className="font-mono">{formatLocaleNumber(appliedAdvance)} {currencyLabel}</span>
                </div>
              )}
              <div className="flex justify-between pt-1.5 border-t border-blue-200 text-sm font-black text-[#011E58]">
                <span>{t('صافي الفاتورة:', 'Net Total:')}</span>
                <span className="font-mono">{formatLocaleNumber(grandTotal)} {currencyLabel}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600 font-semibold">{t('المدفوع:', 'Paid:')}</span>
                <span className="font-mono font-bold text-emerald-700">{formatLocaleNumber(effectivePaidAtInvoice)} {currencyLabel}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600 font-semibold">{t('المتبقي (آجل):', 'Remaining:')}</span>
                <span className="font-mono font-black text-red-700">{formatLocaleNumber(remainingAmount)} {currencyLabel}</span>
              </div>
              {previousBalance !== null && currentBalanceAfter !== null && (
                <div className="flex justify-between pt-1 border-t border-blue-200 text-[11px] text-slate-600">
                  <span>{t('رصيد العميل (سابق / بعد):', 'Customer Balance (Prev / After):')}</span>
                  <span className="font-mono font-bold">
                    {formatLocaleNumber(previousBalance)} → {formatLocaleNumber(currentBalanceAfter)} {currencyLabel}
                  </span>
                </div>
              )}
              {selectedCustomer && typeof selectedCustomer.creditLimit === 'number' && (
                <div className="flex justify-between text-[11px] text-indigo-800 font-bold">
                  <span>{t('الحد الائتماني المسموح:', 'Credit Limit:')}</span>
                  <span className="font-mono">
                    {formatLocaleNumber(selectedCustomer.creditLimit)} {currencyLabel}
                  </span>
                </div>
              )}
              {activeCustomerMinOrder && (
                <div className="flex justify-between text-[11px] text-[#003589] font-bold">
                  <span>{t('الحد الأدنى لفاتورة العميل:', 'Customer Min Invoice:')}</span>
                  <span className="font-mono">
                    {formatLocaleNumber(activeCustomerMinOrder.minAmount)} {currencyLabel}
                  </span>
                </div>
              )}
            </div>

            {activeCustomerMinOrder && (
              <div
                data-testid="sale-min-order-status"
                className={`p-1.5 rounded border text-[11px] font-bold ${
                  activeCustomerMinOrder.met
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                    : 'bg-rose-50 border-rose-300 text-rose-800'
                }`}
              >
                {activeCustomerMinOrder.met
                  ? t(
                      `الفاتورة مستوفية للحد الأدنى للعميل (${formatLocaleNumber(activeCustomerMinOrder.minAmount)} ${currencyLabel}).`,
                      `Invoice meets customer minimum (${formatLocaleNumber(activeCustomerMinOrder.minAmount)} ${currencyLabel}).`
                    )
                  : t(
                      `غير مستوفية للحد الأدنى (${formatLocaleNumber(activeCustomerMinOrder.minAmount)} ${currencyLabel}) — قيمة النقص: ${formatLocaleNumber(activeCustomerMinOrder.shortfall)} ${currencyLabel}.`,
                      `Below minimum (${formatLocaleNumber(activeCustomerMinOrder.minAmount)} ${currencyLabel}) — Shortfall: ${formatLocaleNumber(activeCustomerMinOrder.shortfall)} ${currencyLabel}.`
                    )}
              </div>
            )}

            {selectedCustomer &&
              invoiceStatusMode === 'confirmed' &&
              (paymentType === 'credit' || remainingAmount > 0.009) &&
              (selectedCustomer.allowCredit === false ||
                (typeof selectedCustomer.creditLimit === 'number' &&
                  currentBalanceAfter !== null &&
                  currentBalanceAfter > selectedCustomer.creditLimit + 0.009)) && (
                <div className="p-1.5 rounded bg-rose-50 border border-rose-300 text-[11px] font-bold text-rose-800">
                  {selectedCustomer.allowCredit === false
                    ? t('البيع الآجل موقوف لهذا العميل — التحصيل نقدي بالكامل مطلوب.', 'Credit sales are disabled for this customer — full cash collection required.')
                    : t('تنبيه: الرصيد المتوقع بعد الفاتورة يتجاوز الحد الائتماني المسموح للعميل.', 'Warning: Projected balance exceeds customer credit limit.')}
                </div>
              )}

            {appliedAdvance > 0 && (
              <div className="p-1.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-bold text-emerald-900">
                {t(
                  'تم خصم الدفعة المقدمة تلقائياً — يُودع بالخزينة فقط المبلغ المحصل الآن.',
                  'Advance payment applied automatically — only cash collected now goes to cashbox.'
                )}
              </div>
            )}
          </div>
        </div>
        </div>
      </Modal>
      <DualInvoicePrintModal
        isOpen={isPrintModalOpen}
        onClose={() => setIsPrintModalOpen(false)}
        invoice={savedInvoiceSnapshot}
      />
      {canAddProduct && (
        <QuickAddProductModal
          isOpen={isQuickAddOpen}
          onClose={() => setIsQuickAddOpen(false)}
          initialName={quickAddInitialName}
          defaultWarehouseId={selectedWarehouseId}
          allowOpeningStock={false}
          mode="sale"
          onProductCreated={(createdProd) => {
            setItemGroupFilter('');
            setItemCategoryFilter('');
            handleProductSelect(createdProd.id, createdProd);
          }}
          onSelectExistingProduct={(existingProd) => {
            setItemGroupFilter('');
            setItemCategoryFilter('');
            handleProductSelect(existingProd.id, existingProd);
          }}
        />
      )}
    </>
  );
};

