import { apiRequest } from './api';

export type TreasuryAccountSubtype =
  | 'main_cashbox'
  | 'sub_cashbox'
  | 'branch_cashbox'
  | 'rep_cashbox'
  | 'employee_cashbox'
  | 'bank'
  | 'ewallet'
  | 'in_transit';

export interface TreasuryAccount {
  id: string;
  name: string;
  type: 'cashbox' | 'bank';
  accountCode: string;
  subtype: TreasuryAccountSubtype;
  accountNumber: string;
  branchId: string | null;
  representativeId: string | null;
  employeeId?: string | null;
  responsibleUserId: string | null;
  responsibleUserName: string;
  status: 'active' | 'suspended';
  allowedUserIds: string[];
  notes: string;
  isSystem: boolean;
  isDefault: boolean;
  isPrimary?: boolean;
  isArchived?: boolean;
  archivedAt?: string | null;
  openingBalance: number;
  currentBalance: number;
  createdAt: string;
  updatedAt: string;
}

export type TreasuryTransferType =
  | 'cashbox_to_cashbox'
  | 'cashbox_to_bank'
  | 'bank_to_cashbox'
  | 'custody_handover'
  | 'custody_return'
  | 'rep_to_rep'
  | 'branch_to_branch';

export type TreasuryTransferStatus =
  | 'draft'
  | 'pending_send'
  | 'sent'
  | 'pending_receipt'
  | 'completed'
  | 'rejected'
  | 'cancelled';

export interface TreasuryTransferAuditItem {
  action: string;
  byUserId: string | null;
  byName: string;
  at: string;
  note: string;
}

export interface TreasuryTransfer {
  id: string;
  transferNumber: string;
  clientUuid: string | null;
  transferType: TreasuryTransferType;
  transferTypeLabel: string;
  sourceCashboxId: string;
  sourceCashboxName: string;
  targetCashboxId: string;
  targetCashboxName: string;
  sourceRepId: string | null;
  sourceRepName: string;
  targetRepId: string | null;
  targetRepName: string;
  amount: number;
  feeAmount: number;
  inTransitAmount: number;
  transferDate: string;
  status: TreasuryTransferStatus;
  executedByName: string;
  receiverName: string;
  approvedByName: string;
  sentAt: string | null;
  approvedAt: string | null;
  receivedAt: string | null;
  rejectionReason: string;
  cancelReason: string;
  isReversal: boolean;
  affectsPnl: boolean;
  notes: string;
  attachmentName: string;
  attachmentDataRef: string;
  auditTrail: TreasuryTransferAuditItem[];
  linkedRepTransferId?: string | null;
  linkedRepTransferNumber?: string;
  relatedDocType?: string;
  relatedDocId?: string;
  relatedDocNumber?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RepCustodyLedgerEntry {
  id: string;
  entryNumber: string;
  representativeId: string;
  representativeName: string;
  custodyCashboxId: string;
  entryType: string;
  direction: 'in' | 'out';
  amount: number;
  balanceAfter: number;
  runningBalance?: number;
  status: string;
  affectsPnl: boolean;
  relatedTransferNumber: string;
  relatedInvoiceNumber: string;
  relatedCustomerName: string;
  relatedDocType?: string;
  relatedDocId?: string;
  relatedDocNumber?: string;
  linkedRepTransferId?: string | null;
  linkedRepTransferNumber?: string;
  entryDate: string;
  notes: string;
  createdByName: string;
  createdAt: string;
}

export interface RepCustodyStatement {
  representative: { id: string; name: string };
  custodyCashbox: TreasuryAccount | null;
  currentCashboxBalance: number;
  summary: {
    openingBalance: number;
    handoversIn: number;
    collectionsIn: number;
    transfersIn: number;
    settlementsIn: number;
    depositsOut: number;
    transfersOut: number;
    expensesOut: number;
    settlementsAndReturnsOut: number;
    reversalsNet: number;
    closingBalance: number;
  };
  entries: RepCustodyLedgerEntry[];
}

export interface RepCustodyExpense {
  id: string;
  expenseNumber: string;
  representativeId: string;
  representativeName: string;
  category: string;
  amount: number;
  expenseDate: string;
  description: string;
  relatedDocType?: string;
  relatedDocId?: string;
  relatedDocNumber?: string;
  attachmentName: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  linkedExpenseIncomeId: string | null;
  requestedByName: string;
  reviewedByName: string;
  reviewedAt: string | null;
  rejectionReason: string;
  linkedRepTransferId?: string | null;
  linkedRepTransferNumber?: string;
  createdAt: string;
}

export interface RepCustodySettlement {
  id: string;
  settlementNumber: string;
  representativeId: string;
  representativeName: string;
  counterpartyCashboxId: string | null;
  settlementType: 'return_to_cashbox' | 'adjustment_in' | 'adjustment_out' | 'shortage_settlement';
  amount: number;
  settlementDate: string;
  relatedDocNumber: string;
  relatedDocType?: string;
  relatedDocId?: string;
  reason: string;
  notes: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  requestedByName: string;
  reviewedByName: string;
  rejectionReason: string;
  linkedRepTransferId?: string | null;
  linkedRepTransferNumber?: string;
  createdAt: string;
}

export interface TreasuryLedgerMovement {
  id: string;
  entryNumber: string;
  journalGroupId: string;
  cashboxId: string;
  cashboxName: string;
  debit: number;
  credit: number;
  balanceAfter: number;
  entryType: string;
  affectsPnl: boolean;
  relatedDocType: string;
  relatedDocId?: string;
  relatedDocNumber: string;
  representativeId: string | null;
  isReversal: boolean;
  description: string;
  createdByName: string;
  entryDate: string;
  createdAt: string;
}

export interface TreasuryReconciliation {
  id: string;
  reconciliationNumber: string;
  cashboxId: string;
  cashboxName: string;
  bookBalance: number;
  physicalBalance: number;
  varianceAmount: number;
  varianceType: 'matched' | 'surplus' | 'shortage';
  reconciliationDate: string;
  status: 'recorded' | 'reviewed' | 'resolved';
  notes: string;
  countedByName: string;
  reviewedByName: string;
  createdAt: string;
}

export interface TreasuryReportsData {
  generatedAt: string;
  primaryCashboxId?: string | null;
  primaryCashboxName?: string | null;
  allCashboxesBalances: TreasuryAccount[];
  totalFundsBreakdown: {
    companyCashBalance: number;
    bankAndWalletBalance: number;
    repCustodyBalance: number;
    employeeCashboxBalance?: number;
    inTransitBalance: number;
    totalCompanyFunds: number;
  };
  cashboxTransfers: TreasuryTransfer[];
  openRepCustody: Array<{
    representativeId: string | null;
    name: string;
    accountCode: string;
    currentBalance: number;
    status: string;
  }>;
  employeeCashboxes?: Array<{
    employeeId: string | null;
    name: string;
    accountCode: string;
    currentBalance: number;
    status: string;
  }>;
  repCustodyMovement: RepCustodyLedgerEntry[];
  dailyDeposits: TreasuryTransfer[];
  bankOperations: TreasuryTransfer[];
  pendingInTransit: TreasuryTransfer[];
  legacyInTransitReview?: {
    exists: boolean;
    retired: boolean;
    currentBalance: number;
    hasHistoricalEntries: boolean;
    pendingLegacyTransfers: TreasuryTransfer[];
    historicalEntries: Array<{
      id: string;
      entryNumber: string;
      debit: number;
      credit: number;
      balanceAfter: number;
      entryType: string;
      relatedDocNumber: string;
      description: string;
      entryDate: string;
      createdAt: string;
    }>;
  };
  reconciliationVariances: TreasuryReconciliation[];
  auditLogs: Array<{
    id: string;
    userName: string;
    action: string;
    details: string;
    timestamp: string;
  }>;
}

export function generateClientUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function buildQuery(params: Record<string, string | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v && v.trim()) qs.set(k, v.trim());
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}

export const treasuryApi = {
  listAccounts: (includeSystem = false, includeArchived = true) =>
    apiRequest<{ ok: boolean; accounts: TreasuryAccount[] }>(
      `/api/treasury/accounts${buildQuery({ includeSystem: String(includeSystem), includeArchived: String(includeArchived) })}`
    ),
  getLegacyInTransitReview: () =>
    apiRequest<{ ok: boolean; review: NonNullable<TreasuryReportsData['legacyInTransitReview']> }>(
      '/api/treasury/legacy-in-transit'
    ),
  settleLegacyInTransit: (payload: { targetCashboxId: string; amount: number; reason?: string }) => {
    const key = generateClientUuid();
    return apiRequest<{
      ok: boolean;
      settledAmount: number;
      remainingLegacyBalance: number;
      targetCashboxId: string;
      targetCashboxBalance: number;
      referenceNumber: string;
    }>('/api/treasury/legacy-in-transit/settle', {
      method: 'POST',
      body: payload,
      idempotencyKey: key,
    });
  },
  createAccount: (payload: Record<string, any>) =>
    apiRequest<{ ok: boolean; account: TreasuryAccount }>('/api/treasury/accounts', {
      method: 'POST',
      body: payload,
    }),
  updateAccount: (id: string, payload: Record<string, any>) =>
    apiRequest<{ ok: boolean; account: TreasuryAccount }>(`/api/treasury/accounts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: payload,
    }),
  setAccountStatus: (id: string, status: 'active' | 'suspended') =>
    apiRequest<{ ok: boolean; account: TreasuryAccount }>(`/api/treasury/accounts/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: { status },
    }),
  setPrimaryAccount: (id: string) =>
    apiRequest<{ ok: boolean; account: TreasuryAccount }>(`/api/treasury/accounts/${encodeURIComponent(id)}/set-primary`, {
      method: 'POST',
    }),
  archiveAccount: (id: string, reason = '') =>
    apiRequest<{ ok: boolean; account: TreasuryAccount }>(`/api/treasury/accounts/${encodeURIComponent(id)}/archive`, {
      method: 'POST',
      body: { reason },
    }),
  deleteAccount: (id: string) =>
    apiRequest<{ ok: boolean; mode: 'deleted' | 'archived'; deleted?: boolean; archived?: boolean; referenceCount?: number; message?: string; account?: TreasuryAccount }>(
      `/api/treasury/accounts/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  listTransfers: (filters: Record<string, string | undefined> = {}) =>
    apiRequest<{ ok: boolean; transfers: TreasuryTransfer[] }>(`/api/treasury/transfers${buildQuery(filters)}`),
  createTransfer: (payload: Record<string, any>, idemKey?: string) => {
    const key = idemKey || generateClientUuid();
    return apiRequest<{ ok: boolean; transfer: TreasuryTransfer }>('/api/treasury/transfers', {
      method: 'POST',
      body: { ...payload, clientUuid: payload.clientUuid || key },
      idempotencyKey: key,
    });
  },
  sendTransfer: (id: string, note = '') =>
    apiRequest<{ ok: boolean; transfer: TreasuryTransfer }>(`/api/treasury/transfers/${encodeURIComponent(id)}/send`, {
      method: 'POST',
      body: { note },
    }),
  approveTransfer: (id: string, note = '') =>
    apiRequest<{ ok: boolean; transfer: TreasuryTransfer }>(`/api/treasury/transfers/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: { note },
    }),
  confirmReceipt: (id: string, note = '') =>
    apiRequest<{ ok: boolean; transfer: TreasuryTransfer }>(`/api/treasury/transfers/${encodeURIComponent(id)}/confirm-receipt`, {
      method: 'POST',
      body: { note },
    }),
  rejectTransfer: (id: string, reason = '') =>
    apiRequest<{ ok: boolean; transfer: TreasuryTransfer }>(`/api/treasury/transfers/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: { reason },
    }),
  cancelTransfer: (id: string, reason = '') =>
    apiRequest<{ ok: boolean; transfer: TreasuryTransfer }>(`/api/treasury/transfers/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: { reason },
    }),

  handoverCustody: (payload: Record<string, any>) => {
    const key = payload.clientUuid || generateClientUuid();
    return apiRequest<{ ok: boolean; transfer: TreasuryTransfer }>('/api/treasury/custody/handovers', {
      method: 'POST',
      body: { ...payload, clientUuid: key },
      idempotencyKey: key,
    });
  },
  depositCustody: (payload: Record<string, any>) => {
    const key = payload.clientUuid || generateClientUuid();
    return apiRequest<{ ok: boolean; transfer: TreasuryTransfer }>('/api/treasury/custody/deposits', {
      method: 'POST',
      body: { ...payload, clientUuid: key },
      idempotencyKey: key,
    });
  },
  recordCollection: (payload: Record<string, any>) => {
    const key = payload.clientUuid || generateClientUuid();
    return apiRequest<{ ok: boolean; entry: RepCustodyLedgerEntry; customerBalanceAfter: number; custodyBalanceAfter: number }>(
      '/api/treasury/custody/collections',
      {
        method: 'POST',
        body: { ...payload, clientUuid: key },
        idempotencyKey: key,
      }
    );
  },

  listExpenses: (filters: Record<string, string | undefined> = {}) =>
    apiRequest<{ ok: boolean; expenses: RepCustodyExpense[] }>(`/api/treasury/custody/expenses${buildQuery(filters)}`),
  createExpense: (payload: Record<string, any>) => {
    const key = payload.clientUuid || generateClientUuid();
    return apiRequest<{ ok: boolean; expense: RepCustodyExpense }>('/api/treasury/custody/expenses', {
      method: 'POST',
      body: { ...payload, clientUuid: key },
      idempotencyKey: key,
    });
  },
  approveExpense: (id: string) =>
    apiRequest<{ ok: boolean; expense: RepCustodyExpense }>(`/api/treasury/custody/expenses/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
    }),
  rejectExpense: (id: string, reason = '') =>
    apiRequest<{ ok: boolean; expense: RepCustodyExpense }>(`/api/treasury/custody/expenses/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: { reason },
    }),

  listSettlements: (filters: Record<string, string | undefined> = {}) =>
    apiRequest<{ ok: boolean; settlements: RepCustodySettlement[] }>(`/api/treasury/custody/settlements${buildQuery(filters)}`),
  createSettlement: (payload: Record<string, any>) =>
    apiRequest<{ ok: boolean; settlement: RepCustodySettlement }>('/api/treasury/custody/settlements', {
      method: 'POST',
      body: payload,
    }),
  approveSettlement: (id: string) =>
    apiRequest<{ ok: boolean; settlement: RepCustodySettlement }>(`/api/treasury/custody/settlements/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
    }),
  rejectSettlement: (id: string, reason = '') =>
    apiRequest<{ ok: boolean; settlement: RepCustodySettlement }>(`/api/treasury/custody/settlements/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: { reason },
    }),

  getCustodyStatement: (filters: Record<string, string | undefined> = {}) =>
    apiRequest<{ ok: boolean; statement: RepCustodyStatement }>(`/api/treasury/custody/statement${buildQuery(filters)}`),

  listMovements: (filters: Record<string, string | undefined> = {}) =>
    apiRequest<{ ok: boolean; movements: TreasuryLedgerMovement[] }>(`/api/treasury/movements${buildQuery(filters)}`),

  listReconciliations: (cashboxId?: string) =>
    apiRequest<{ ok: boolean; reconciliations: TreasuryReconciliation[] }>(
      `/api/treasury/reconciliations${buildQuery({ cashboxId })}`
    ),
  createReconciliation: (payload: Record<string, any>) =>
    apiRequest<{ ok: boolean; reconciliation: TreasuryReconciliation }>('/api/treasury/reconciliations', {
      method: 'POST',
      body: payload,
    }),
  reviewReconciliation: (id: string, status: 'reviewed' | 'resolved' = 'reviewed') =>
    apiRequest<{ ok: boolean; reconciliation: TreasuryReconciliation }>(
      `/api/treasury/reconciliations/${encodeURIComponent(id)}/review`,
      { method: 'PATCH', body: { status } }
    ),

  getReports: (filters: Record<string, string | undefined> = {}) =>
    apiRequest<{ ok: boolean; reports: TreasuryReportsData }>(`/api/treasury/reports${buildQuery(filters)}`),
};
