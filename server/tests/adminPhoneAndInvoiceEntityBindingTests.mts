import assert from 'node:assert/strict';
import {
  buildDesignerDataContext,
  renderDesignerElementsHtml,
} from '../../src/utils/dualInvoicePrint.ts';
import { assertValidEgyptianMobilePhone } from '../db/stores/inventoryAdminStore.js';
import { assertNoSameRoleDuplicatesJsonTx } from '../db/identityManager.js';

assert.doesNotThrow(() => assertValidEgyptianMobilePhone('01012345678'));
assert.doesNotThrow(() => assertValidEgyptianMobilePhone('٠١٠١٢٣٤٥٦٧٨'));
assert.doesNotThrow(() => assertValidEgyptianMobilePhone('+20 101 234 5678'));
assert.doesNotThrow(() => assertValidEgyptianMobilePhone(''));
assert.throws(() => assertValidEgyptianMobilePhone('0101234567'), { code: 'INVALID_PHONE_FORMAT' });
assert.throws(() => assertValidEgyptianMobilePhone('02012345678'), { code: 'INVALID_PHONE_FORMAT' });

const rolePhoneDb = {
  users: [{ id: 'USR-1', role: 'customer', phone: '01012345678' }],
  customers: [{ id: 'CUS-1', userId: 'USR-1', phone: '01012345678' }],
  representatives: [],
  employees: [],
  suppliers: [],
};
assert.throws(
  () => assertNoSameRoleDuplicatesJsonTx(rolePhoneDb as never, { entityType: 'representative', phone: '01012345678' }),
  { code: 'DUPLICATE_PHONE_CROSS_ROLE' },
  'A phone already used by a customer account must not be reused by a representative'
);
assert.throws(
  () => assertNoSameRoleDuplicatesJsonTx(rolePhoneDb as never, { entityType: 'customer', phone: '01012345678' }),
  { code: 'DUPLICATE_CUSTOMER_PHONE' },
  'A duplicate customer profile must still be rejected'
);
assert.doesNotThrow(
  () => assertNoSameRoleDuplicatesJsonTx(rolePhoneDb as never, { entityType: 'customer', excludeEntityId: 'CUS-1' as never, phone: '01012345678', linkedUserId: 'USR-1' as never }),
  'A customer profile may share its linked login user phone'
);

const dataContext = buildDesignerDataContext(
  {
    customerName: 'عميل تجريبي',
    invoiceNumber: 'INV-100',
    customEntities: {
      customers: { phone: '01012345678', address: 'الزقازيق' },
      invoices: { invoiceNumber: 'INV-100', status: 'confirmed' },
      representatives: { name: 'مندوب تجريبي' },
      warehouses: { name: 'المخزن الرئيسي' },
      company: { companyName: 'تجارتي ستور' },
    },
  } as never,
  {},
  'ar'
);

assert.equal(dataContext['customers.phone'], '01012345678');
assert.equal(dataContext['customers.address'], 'الزقازيق');
assert.equal(dataContext['invoices.invoiceNumber'], 'INV-100');
assert.equal(dataContext['representatives.name'], 'مندوب تجريبي');
assert.equal(dataContext['warehouses.name'], 'المخزن الرئيسي');
assert.equal(dataContext['company.companyName'], 'تجارتي ستور');

const html = renderDesignerElementsHtml(
  [
    {
      id: 'custom-customer-phone',
      type: 'field',
      label: 'هاتف العميل',
      customDataPath: 'customers.phone',
      placement: 'meta',
      visible: true,
    },
  ],
  'right',
  dataContext,
  'meta'
);
assert.match(html, /هاتف العميل: 01012345678/);

const unsafeHtml = renderDesignerElementsHtml(
  [
    {
      id: 'unsafe-custom-binding',
      type: 'field',
      label: 'Unsafe',
      customDataPath: 'customers.phone;alert',
      placement: 'meta',
      visible: true,
    },
  ],
  'right',
  dataContext,
  'meta'
);
assert.doesNotMatch(unsafeHtml, /01012345678/);

console.log('Admin phone validation + generic invoice entity binding tests passed.');
