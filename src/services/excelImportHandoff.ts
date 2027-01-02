export type ExcelImportHandoffEntity = 'customers' | 'suppliers' | 'products';

let pendingEntity: ExcelImportHandoffEntity | null = null;

/** Ephemeral in-app navigation handoff; never persisted to browser storage. */
export function setExcelImportHandoff(entity: ExcelImportHandoffEntity): void {
  pendingEntity = entity;
}

export function consumeExcelImportHandoff(): ExcelImportHandoffEntity | null {
  const entity = pendingEntity;
  pendingEntity = null;
  return entity;
}
