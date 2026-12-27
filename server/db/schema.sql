-- ==============================================================================
-- TEJARTY STORE - تجارتي ستور للمحاسبة وإدارة الأعمال
-- PostgreSQL Relational Enterprise Schema
-- Version: 3.0.0 (Secured Backend Auth, Customer Orders Lifecycle & ACID Inventory)
-- ==============================================================================

-- Sequences for safe concurrent document numbering
CREATE SEQUENCE IF NOT EXISTS seq_customer_order_no;
CREATE SEQUENCE IF NOT EXISTS seq_sales_invoice_no;
CREATE SEQUENCE IF NOT EXISTS seq_purchase_invoice_no;
CREATE SEQUENCE IF NOT EXISTS seq_sales_return_no;
CREATE SEQUENCE IF NOT EXISTS seq_purchase_return_no;
CREATE SEQUENCE IF NOT EXISTS seq_stock_movement_no;
CREATE SEQUENCE IF NOT EXISTS seq_owner_tx_no;
CREATE SEQUENCE IF NOT EXISTS seq_stock_count_no;
CREATE SEQUENCE IF NOT EXISTS seq_stock_transfer_no;
CREATE SEQUENCE IF NOT EXISTS seq_cash_op_no;
CREATE SEQUENCE IF NOT EXISTS seq_order_advance_no;
CREATE SEQUENCE IF NOT EXISTS seq_quote_no;
CREATE SEQUENCE IF NOT EXISTS seq_rep_custody_op_no;
CREATE SEQUENCE IF NOT EXISTS seq_purchase_return_req_no;
CREATE SEQUENCE IF NOT EXISTS seq_sales_return_req_no;
CREATE SEQUENCE IF NOT EXISTS seq_rep_custody_return_req_no;
CREATE SEQUENCE IF NOT EXISTS seq_fin_tx_no;
CREATE SEQUENCE IF NOT EXISTS seq_rep_transfer_no;
CREATE SEQUENCE IF NOT EXISTS seq_rep_item_transfer_no;
CREATE SEQUENCE IF NOT EXISTS seq_stock_availability_req_no;

-- 1. المستخدمون والصلاحيات (Users & Roles)
CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(64) PRIMARY KEY,
  full_name TEXT NOT NULL,
  username VARCHAR(64) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  password_algo VARCHAR(24) NOT NULL DEFAULT 'bcrypt',
  phone VARCHAR(32) DEFAULT '',
  normalized_phone VARCHAR(32) DEFAULT '',
  address TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  role VARCHAR(32) NOT NULL,
  job_title TEXT DEFAULT '',
  department TEXT DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  last_login TIMESTAMPTZ,
  permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
  notification_preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
  shortcuts JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS notification_preferences JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 1b. جلسات المستخدمين النشطة (User Sessions & Refresh Tokens)
CREATE TABLE IF NOT EXISTS user_sessions (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash TEXT UNIQUE NOT NULL,
  device_id VARCHAR(64),
  device_info TEXT,
  ip_address VARCHAR(64),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. إعدادات النظام والمؤسسة (System Settings)
CREATE TABLE IF NOT EXISTS system_settings (
  id VARCHAR(64) PRIMARY KEY,
  company_name TEXT NOT NULL,
  company_subtitle TEXT,
  phone1 VARCHAR(32),
  phone2 VARCHAR(32),
  address TEXT,
  commercial_registration VARCHAR(64),
  tax_number VARCHAR(64),
  branch_number VARCHAR(64),
  currency VARCHAR(16) NOT NULL DEFAULT 'ج.م',
  default_print_mode VARCHAR(16) NOT NULL DEFAULT 'thermal80',
  invoice_notes TEXT,
  allow_negative_stock BOOLEAN NOT NULL DEFAULT FALSE,
  extra_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. المستودعات والمخازن (Warehouses)
CREATE TABLE IF NOT EXISTS warehouses (
  id VARCHAR(64) PRIMARY KEY,
  name TEXT NOT NULL,
  code VARCHAR(32) UNIQUE NOT NULL,
  location TEXT,
  manager_name TEXT,
  phone VARCHAR(32),
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. الأقسام الرئيسية / مجموعات الأصناف (Product Groups / Main Departments)
CREATE TABLE IF NOT EXISTS product_groups (
  id VARCHAR(64) PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT UNIQUE NOT NULL,
  description TEXT DEFAULT '',
  image TEXT,
  sort_order INT NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4b. المجموعات / تصنيفات السلع المرتبطة بالأقسام الرئيسية (Categories / Product Subgroups)
CREATE TABLE IF NOT EXISTS product_categories (
  id VARCHAR(64) PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL DEFAULT '',
  group_id VARCHAR(64) NOT NULL DEFAULT '',
  group_name TEXT NOT NULL DEFAULT '',
  description TEXT,
  image TEXT,
  sort_order INT NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (group_id, normalized_name)
);

-- 4c. كتالوج وحدات الأصناف المسجلة (Product Units Catalog)
CREATE TABLE IF NOT EXISTS product_units_catalog (
  id VARCHAR(64) PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT UNIQUE NOT NULL,
  short_code VARCHAR(32) DEFAULT '',
  notes TEXT DEFAULT '',
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. المنتجات والأصناف الغذائية (Products)
CREATE TABLE IF NOT EXISTS products (
  id VARCHAR(64) PRIMARY KEY,
  code VARCHAR(64) UNIQUE NOT NULL,
  barcode VARCHAR(64),
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  category_id VARCHAR(64),
  group_id VARCHAR(64),
  group_name TEXT NOT NULL DEFAULT '',
  base_unit VARCHAR(32) NOT NULL,
  unit_id VARCHAR(64),
  size TEXT,
  color TEXT,
  class1 TEXT DEFAULT '',
  class2 TEXT DEFAULT '',
  purchase_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  selling_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  min_stock_level NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  reorder_level NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  stock_per_warehouse JSONB NOT NULL DEFAULT '{}'::jsonb,
  image TEXT,
  brand_id VARCHAR(64),
  brand TEXT DEFAULT '',
  short_description TEXT DEFAULT '',
  wholesale_tiers JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  import_batch_id VARCHAR(64),
  imported_from_file BOOLEAN NOT NULL DEFAULT FALSE,
  source_file_name TEXT,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ضمان وجود جميع أعمدة الترقية في جدول الأصناف قبل إنشاء الفهارس أو القيود على قواعد البيانات القائمة
ALTER TABLE products ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS category_id VARCHAR(64);
ALTER TABLE products ADD COLUMN IF NOT EXISTS group_id VARCHAR(64);
ALTER TABLE products ADD COLUMN IF NOT EXISTS group_name TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS unit_id VARCHAR(64);
ALTER TABLE products ADD COLUMN IF NOT EXISTS class1 TEXT DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS class2 TEXT DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS reorder_level NUMERIC(12, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE products ADD COLUMN IF NOT EXISTS image TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64);
ALTER TABLE products ADD COLUMN IF NOT EXISTS brand TEXT DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS short_description TEXT DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_tiers JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE products ADD COLUMN IF NOT EXISTS import_batch_id VARCHAR(64);
ALTER TABLE products ADD COLUMN IF NOT EXISTS imported_from_file BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS source_file_name TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;
ALTER TABLE products ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 6. وحدات التعبئة الإضافية للأصناف (Product Units)
CREATE TABLE IF NOT EXISTS product_units (
  id VARCHAR(64) PRIMARY KEY,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name VARCHAR(32) NOT NULL,
  conversion_factor NUMERIC(12, 3) NOT NULL,
  barcode VARCHAR(64),
  purchase_price NUMERIC(14, 2),
  selling_price NUMERIC(14, 2)
);

-- 7. العملاء وأسعار الجملة المخصصة (Customers & Price History)
CREATE TABLE IF NOT EXISTS customers (
  id VARCHAR(64) PRIMARY KEY,
  code VARCHAR(64) UNIQUE NOT NULL,
  user_id VARCHAR(64) UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  assigned_rep_id VARCHAR(64),
  allowed_rep_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  name TEXT NOT NULL,
  phone VARCHAR(32),
  normalized_phone VARCHAR(32) DEFAULT '',
  secondary_phone VARCHAR(32),
  phone2 VARCHAR(32),
  phones JSONB NOT NULL DEFAULT '[]'::jsonb,
  shop_name TEXT,
  shop_photo TEXT,
  photo TEXT,
  address TEXT,
  shop_address TEXT,
  governorate TEXT DEFAULT '',
  area TEXT,
  geo_coordinates TEXT,
  latitude NUMERIC(10, 7),
  longitude NUMERIC(10, 7),
  city TEXT DEFAULT '',
  location_captured_at TIMESTAMPTZ,
  favorite_product_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  map_location TEXT,
  opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  current_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  credit_limit NUMERIC(14, 2),
  allow_credit BOOLEAN NOT NULL DEFAULT TRUE,
  customer_group TEXT DEFAULT '',
  price_history JSONB NOT NULL DEFAULT '{}'::jsonb,
  notes TEXT,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  import_batch_id VARCHAR(64),
  imported_from_file BOOLEAN NOT NULL DEFAULT FALSE,
  source_file_name TEXT,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS customer_group TEXT DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS import_batch_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS imported_from_file BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS source_file_name TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE customers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 8. الموردون (Suppliers)
CREATE TABLE IF NOT EXISTS suppliers (
  id VARCHAR(64) PRIMARY KEY,
  code VARCHAR(64) UNIQUE NOT NULL,
  name TEXT NOT NULL,
  company_name TEXT DEFAULT '',
  phone VARCHAR(32),
  secondary_phone VARCHAR(32),
  normalized_phone VARCHAR(32) DEFAULT '',
  address TEXT,
  governorate TEXT DEFAULT '',
  area TEXT DEFAULT '',
  contact_info TEXT DEFAULT '',
  opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  current_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  notes TEXT,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  import_batch_id VARCHAR(64),
  imported_from_file BOOLEAN NOT NULL DEFAULT FALSE,
  source_file_name TEXT,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS company_name TEXT DEFAULT '';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS secondary_phone VARCHAR(32);
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT '';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS governorate TEXT DEFAULT '';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS area TEXT DEFAULT '';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS contact_info TEXT DEFAULT '';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS import_batch_id VARCHAR(64);
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS imported_from_file BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS source_file_name TEXT;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 9. الخزائن والبنوك (Cashboxes & Banks)
CREATE TABLE IF NOT EXISTS cashboxes (
  id VARCHAR(64) PRIMARY KEY,
  name TEXT NOT NULL,
  type VARCHAR(16) NOT NULL DEFAULT 'cashbox',
  opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  current_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. الفواتير (Invoices: Sales & Purchases)
CREATE TABLE IF NOT EXISTS invoices (
  id VARCHAR(64) PRIMARY KEY,
  invoice_number VARCHAR(64) UNIQUE NOT NULL,
  type VARCHAR(16) NOT NULL, -- 'sales' | 'purchase'
  date DATE NOT NULL,
  customer_id VARCHAR(64) REFERENCES customers(id) ON DELETE SET NULL,
  customer_name TEXT,
  supplier_id VARCHAR(64) REFERENCES suppliers(id) ON DELETE SET NULL,
  supplier_name TEXT,
  representative_id VARCHAR(64),
  representative_name TEXT,
  warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  warehouse_name TEXT NOT NULL,
  subtotal NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  discount_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  tax_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  grand_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  applied_advance_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  remaining_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  payment_type VARCHAR(16) NOT NULL, -- 'cash' | 'credit' | 'partial'
  payment_method VARCHAR(32) NOT NULL DEFAULT 'cash',
  cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  status VARCHAR(16) NOT NULL DEFAULT 'confirmed' CHECK (status IN ('draft', 'confirmed', 'cancelled')),
  notes TEXT,
  linked_rep_transfer_id VARCHAR(64),
  linked_rep_transfer_number VARCHAR(64),
  linked_customer_order_id VARCHAR(64),
  returned_quantity_by_item JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key VARCHAR(128),
  origin_device_id VARCHAR(64),
  sync_status VARCHAR(24) NOT NULL DEFAULT 'synced',
  review_status VARCHAR(24) NOT NULL DEFAULT 'not_required',
  reviewed_by VARCHAR(64),
  reviewed_at TIMESTAMPTZ,
  review_notes TEXT DEFAULT '',
  edited_by VARCHAR(64),
  edited_at TIMESTAMPTZ,
  edit_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  cancelled_by VARCHAR(64),
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT DEFAULT '',
  print_count INT NOT NULL DEFAULT 0,
  last_printed_at TIMESTAMPTZ,
  last_printed_by TEXT,
  dispatch_status VARCHAR(24) NOT NULL DEFAULT 'draft',
  sent_by TEXT,
  sent_by_user_id VARCHAR(64),
  sent_at TIMESTAMPTZ,
  recipient_user_id VARCHAR(64),
  recipient_name TEXT,
  received_by TEXT,
  received_by_user_id VARCHAR(64),
  received_at TIMESTAMPTZ,
  rejected_by TEXT,
  rejected_by_user_id VARCHAR(64),
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT DEFAULT '',
  dispatch_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  version INT NOT NULL DEFAULT 1,
  created_by VARCHAR(64) NOT NULL,
  created_by_user_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. بنود الفواتير (Invoice Items)
CREATE TABLE IF NOT EXISTS invoice_items (
  id VARCHAR(64) PRIMARY KEY,
  invoice_id VARCHAR(64) NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  barcode VARCHAR(64),
  group_id VARCHAR(64),
  group_name TEXT DEFAULT '',
  category_id VARCHAR(64),
  category_name TEXT DEFAULT '',
  unit VARCHAR(32) NOT NULL,
  unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  quantity NUMERIC(12, 3) NOT NULL,
  unit_price NUMERIC(14, 2) NOT NULL,
  purchase_price_at_time NUMERIC(14, 2) NOT NULL,
  discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total NUMERIC(14, 2) NOT NULL
);

-- 12. دفعات سداد الفواتير المتعددة (Invoice Subsequent Payments)
CREATE TABLE IF NOT EXISTS invoice_payments (
  id VARCHAR(64) PRIMARY KEY,
  invoice_id VARCHAR(64) NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  invoice_number VARCHAR(64) NOT NULL,
  amount NUMERIC(14, 2) NOT NULL,
  date DATE NOT NULL,
  payment_method VARCHAR(32) NOT NULL DEFAULT 'cash',
  cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  cashbox_name TEXT NOT NULL,
  notes TEXT,
  collection_location VARCHAR(24),
  created_by VARCHAR(64) NOT NULL,
  created_by_user_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. مرتجعات الفواتير (Invoice Returns)
CREATE TABLE IF NOT EXISTS invoice_returns (
  id VARCHAR(64) PRIMARY KEY,
  return_number VARCHAR(64) UNIQUE NOT NULL,
  type VARCHAR(32) NOT NULL, -- 'sales_return' | 'purchase_return'
  original_invoice_id VARCHAR(64) NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  original_invoice_number VARCHAR(64) NOT NULL,
  date DATE NOT NULL,
  party_id VARCHAR(64) NOT NULL,
  party_name TEXT NOT NULL,
  warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  warehouse_name TEXT NOT NULL,
  grand_total NUMERIC(14, 2) NOT NULL,
  refund_type VARCHAR(16) NOT NULL DEFAULT 'cash',
  cashbox_id VARCHAR(64),
  reason TEXT NOT NULL,
  notes TEXT,
  created_by VARCHAR(64) NOT NULL,
  created_by_user_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 14. بنود المرتجعات (Invoice Return Items)
CREATE TABLE IF NOT EXISTS invoice_return_items (
  id VARCHAR(64) PRIMARY KEY,
  return_id VARCHAR(64) NOT NULL REFERENCES invoice_returns(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  group_id VARCHAR(64),
  group_name TEXT DEFAULT '',
  category_id VARCHAR(64),
  category_name TEXT DEFAULT '',
  unit VARCHAR(32) NOT NULL,
  unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  quantity NUMERIC(12, 3) NOT NULL,
  unit_price NUMERIC(14, 2) NOT NULL,
  total NUMERIC(14, 2) NOT NULL
);

-- 15. المناديب (Representatives)
CREATE TABLE IF NOT EXISTS representatives (
  id VARCHAR(64) PRIMARY KEY,
  code VARCHAR(64),
  user_id VARCHAR(64) UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  phone VARCHAR(32),
  normalized_phone VARCHAR(32) DEFAULT '',
  vehicle_number VARCHAR(64),
  address TEXT,
  opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  current_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  cash_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  goods_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  commission_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
  warehouse_id VARCHAR(64) REFERENCES warehouses(id) ON DELETE SET NULL,
  notes TEXT,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 16. تحويلات العهدة المالية للمناديب (Rep Financial Transfers)
CREATE TABLE IF NOT EXISTS rep_transfers (
  id VARCHAR(64) PRIMARY KEY,
  transfer_number VARCHAR(64) UNIQUE NOT NULL,
  representative_id VARCHAR(64) REFERENCES representatives(id) ON DELETE RESTRICT,
  representative_name TEXT,
  direction VARCHAR(32),
  sender_id VARCHAR(64),
  sender_name TEXT,
  receiver_id VARCHAR(64),
  receiver_name TEXT,
  type VARCHAR(32),
  amount NUMERIC(14, 2) NOT NULL,
  cashbox_id VARCHAR(64),
  cashbox_name TEXT,
  date DATE NOT NULL,
  status VARCHAR(32) NOT NULL,
  notes TEXT,
  rejection_reason TEXT,
  sent_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  rejected_at TIMESTAMPTZ,
  confirmed_by TEXT,
  audit_trail JSONB NOT NULL DEFAULT '[]'::jsonb,
  idempotency_key VARCHAR(128),
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 17. طلبات تحويل أصناف وعهدة المندوب المرتبطة بالفاتورة (Rep Item Transfers linked to Invoices)
CREATE TABLE IF NOT EXISTS rep_item_transfers (
  id VARCHAR(64) PRIMARY KEY,
  request_number VARCHAR(64) UNIQUE NOT NULL,
  date DATE NOT NULL,
  representative_id VARCHAR(64) NOT NULL REFERENCES representatives(id) ON DELETE RESTRICT,
  representative_name TEXT NOT NULL,
  sender_representative_id VARCHAR(64),
  sender_representative_name TEXT DEFAULT '',
  invoice_id VARCHAR(64),
  invoice_number VARCHAR(64),
  source_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  source_warehouse_name TEXT NOT NULL,
  target_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  target_warehouse_name TEXT NOT NULL,
  status VARCHAR(16) NOT NULL,
  rejection_reason TEXT,
  notes TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  transfer_mode VARCHAR(32) NOT NULL DEFAULT 'transfer',
  dispatched_by TEXT,
  dispatched_at TIMESTAMPTZ,
  sent_by TEXT,
  sent_at TIMESTAMPTZ,
  duration_ms INT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  executed_at TIMESTAMPTZ,
  received_by TEXT,
  received_at TIMESTAMPTZ,
  confirmed_by_user_id VARCHAR(64),
  confirmation_notes TEXT DEFAULT '',
  idempotency_key VARCHAR(128)
);

-- 18. بنود طلب تحويل الأصناف (Rep Item Transfer Items)
CREATE TABLE IF NOT EXISTS rep_item_transfer_items (
  id VARCHAR(64) PRIMARY KEY,
  transfer_id VARCHAR(64) NOT NULL REFERENCES rep_item_transfers(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  barcode VARCHAR(64),
  unit VARCHAR(32) NOT NULL,
  requested_qty NUMERIC(12, 3) NOT NULL,
  available_in_van_qty NUMERIC(12, 3) NOT NULL DEFAULT 0.000,
  shortage_qty NUMERIC(12, 3) NOT NULL,
  approved_qty NUMERIC(12, 3),
  executed_qty NUMERIC(12, 3),
  received_qty NUMERIC(12, 3),
  discrepancy_qty NUMERIC(12, 3)
);

-- 19. حركات المخزون التفصيلية (Stock Movements Ledger)
CREATE TABLE IF NOT EXISTS stock_movements (
  id VARCHAR(64) PRIMARY KEY,
  movement_number VARCHAR(64) UNIQUE,
  date DATE NOT NULL,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  warehouse_name TEXT NOT NULL,
  target_warehouse_id VARCHAR(64),
  target_warehouse_name TEXT,
  movement_type VARCHAR(32) NOT NULL,
  quantity NUMERIC(12, 3) NOT NULL,
  unit VARCHAR(32) DEFAULT '',
  unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  unit_cost NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  balance_before NUMERIC(12, 3),
  balance_after NUMERIC(12, 3) DEFAULT 0.000,
  related_doc_type VARCHAR(32),
  related_doc_id VARCHAR(64),
  related_doc_number VARCHAR(64),
  notes TEXT,
  created_by TEXT NOT NULL,
  created_by_user_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 20. المعاملات المالية للخزائن (Financial Transactions)
CREATE TABLE IF NOT EXISTS financial_transactions (
  id VARCHAR(64) PRIMARY KEY,
  transaction_number VARCHAR(64) UNIQUE NOT NULL,
  date DATE NOT NULL,
  type VARCHAR(32) NOT NULL,
  amount NUMERIC(14, 2) NOT NULL,
  cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  cashbox_name TEXT NOT NULL,
  balance_after NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  category TEXT,
  related_entity_type VARCHAR(32),
  related_entity_id VARCHAR(64),
  related_entity_name TEXT,
  related_doc_type VARCHAR(32),
  related_doc_id VARCHAR(64),
  related_doc_number VARCHAR(64),
  description TEXT,
  notes TEXT,
  created_by VARCHAR(64) NOT NULL,
  created_by_user_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 21. الشيكات (Cheques)
CREATE TABLE IF NOT EXISTS cheques (
  id VARCHAR(64) PRIMARY KEY,
  cheque_number VARCHAR(64) NOT NULL,
  type VARCHAR(16) NOT NULL,
  bank_name TEXT NOT NULL,
  amount NUMERIC(14, 2) NOT NULL,
  issue_date DATE NOT NULL,
  due_date DATE NOT NULL,
  party_type VARCHAR(16) NOT NULL,
  party_id VARCHAR(64) NOT NULL,
  party_name TEXT NOT NULL,
  status VARCHAR(16) NOT NULL,
  cashbox_id VARCHAR(64),
  notes TEXT,
  created_by VARCHAR(64) NOT NULL DEFAULT 'النظام',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 22. الأقساط (Installments)
CREATE TABLE IF NOT EXISTS installments (
  id VARCHAR(64) PRIMARY KEY,
  schedule_number VARCHAR(64) UNIQUE NOT NULL,
  customer_id VARCHAR(64) NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  customer_name TEXT NOT NULL,
  invoice_id VARCHAR(64) REFERENCES invoices(id) ON DELETE RESTRICT,
  invoice_number VARCHAR(64),
  total_amount NUMERIC(14, 2) NOT NULL,
  paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  remaining_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  number_of_installments INT NOT NULL DEFAULT 1,
  installments_data JSONB NOT NULL DEFAULT '[]'::jsonb,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  notes TEXT,
  created_by VARCHAR(64) NOT NULL DEFAULT 'النظام',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 23. الموظفون (Employees)
CREATE TABLE IF NOT EXISTS employees (
  id VARCHAR(64) PRIMARY KEY,
  code VARCHAR(64) UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  job_title TEXT NOT NULL,
  department TEXT,
  phone VARCHAR(32),
  national_id VARCHAR(32),
  address TEXT,
  hire_date DATE NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 27. المصروفات والإيرادات الأخرى (Expenses & Incomes)
CREATE TABLE IF NOT EXISTS expenses_incomes (
  id VARCHAR(64) PRIMARY KEY,
  voucher_number VARCHAR(64) UNIQUE NOT NULL,
  type VARCHAR(16) NOT NULL,
  category TEXT NOT NULL,
  amount NUMERIC(14, 2) NOT NULL,
  date DATE NOT NULL,
  cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  cashbox_name TEXT NOT NULL,
  payment_method VARCHAR(32) DEFAULT 'cash',
  recipient_or_payer TEXT,
  attachment_name TEXT,
  notes TEXT,
  created_by VARCHAR(64) NOT NULL,
  created_by_user_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 28. سجل المراجعة وتدقيق العمليات (Audit Logs)
CREATE TABLE IF NOT EXISTS audit_logs (
  id VARCHAR(64) PRIMARY KEY,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  user_id VARCHAR(64),
  user_name TEXT,
  action TEXT NOT NULL,
  module TEXT NOT NULL,
  record_id VARCHAR(64),
  old_values JSONB,
  new_values JSONB,
  ip_address VARCHAR(64),
  device_info TEXT,
  notes TEXT
);

-- 29. سجل الترحيل والترقية (Migration Logs)
CREATE TABLE IF NOT EXISTS migration_logs (
  id VARCHAR(64) PRIMARY KEY,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version VARCHAR(32) NOT NULL,
  action TEXT NOT NULL,
  source TEXT NOT NULL,
  destination TEXT NOT NULL,
  status VARCHAR(32) NOT NULL,
  total_records INT NOT NULL DEFAULT 0,
  migrated_records INT NOT NULL DEFAULT 0,
  failed_records INT NOT NULL DEFAULT 0,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  executed_by VARCHAR(64) NOT NULL,
  notes TEXT
);

-- 30. طلبات العملاء والمندوبين (Customer & Representative Item Orders)
CREATE TABLE IF NOT EXISTS customer_item_orders (
  id VARCHAR(64) PRIMARY KEY,
  request_number VARCHAR(64) UNIQUE NOT NULL,
  customer_id VARCHAR(64) NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
  requester_type VARCHAR(24) NOT NULL DEFAULT 'customer',
  submitted_by_name TEXT DEFAULT '',
  representative_id VARCHAR(64),
  representative_name TEXT DEFAULT '',
  customer_name TEXT NOT NULL,
  customer_phone VARCHAR(32) NOT NULL DEFAULT '',
  shop_name TEXT DEFAULT '',
  delivery_address TEXT NOT NULL DEFAULT '',
  geo_coordinates TEXT DEFAULT '',
  total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  advance_paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  remaining_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'under_review', 'approved', 'rejected', 'preparing', 'rep_assigned', 'out_for_delivery', 'delivered', 'needs_review', 'invoiced', 'collected', 'closed', 'cancelled')),
  delivery_rep_id VARCHAR(64),
  delivery_rep_name TEXT DEFAULT '',
  delivered_at TIMESTAMPTZ,
  delivery_notes TEXT DEFAULT '',
  delivery_proof TEXT,
  collected_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  source_platform VARCHAR(24) NOT NULL DEFAULT 'web',
  origin_device_id VARCHAR(64),
  sync_status VARCHAR(24) NOT NULL DEFAULT 'synced',
  notes TEXT,
  rejection_reason TEXT,
  reviewed_by VARCHAR(64),
  reviewed_by_user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  invoice_id VARCHAR(64) UNIQUE REFERENCES invoices(id) ON DELETE SET NULL,
  invoice_number VARCHAR(64),
  idempotency_key VARCHAR(128) UNIQUE,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 31. تفاصيل أصناف طلب العميل والمندوب (Customer Order Items)
CREATE TABLE IF NOT EXISTS customer_item_order_items (
  id VARCHAR(64) PRIMARY KEY,
  order_id VARCHAR(64) NOT NULL REFERENCES customer_item_orders(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_code VARCHAR(64),
  product_name TEXT NOT NULL,
  product_image TEXT,
  unit VARCHAR(32) NOT NULL,
  unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  quantity NUMERIC(12, 3) NOT NULL CHECK (quantity > 0),
  reference_unit_price NUMERIC(14, 2)
);

-- 32. سجل تغيّر حالات طلب العميل (Customer Order Status History)
CREATE TABLE IF NOT EXISTS order_status_history (
  id VARCHAR(64) PRIMARY KEY,
  order_id VARCHAR(64) NOT NULL REFERENCES customer_item_orders(id) ON DELETE CASCADE,
  from_status VARCHAR(24),
  to_status VARCHAR(24) NOT NULL,
  changed_by_user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
  changed_by_name TEXT NOT NULL,
  reason TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 33. مفاتيح منع التكرار للعمليات المتزامنة (Idempotency Keys)
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key_id VARCHAR(128) PRIMARY KEY,
  user_id VARCHAR(64),
  endpoint VARCHAR(128) NOT NULL,
  response_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ==============================================================================
-- ضمان الأعمدة الأساسية المرجعية قبل إنشاء الفهارس عند الترقية من إصدارات أقدم
-- ==============================================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(32);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS user_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS phone VARCHAR(32);
ALTER TABLE representatives ADD COLUMN IF NOT EXISTS user_id VARCHAR(64);
ALTER TABLE representatives ADD COLUMN IF NOT EXISTS phone VARCHAR(32);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS customer_id VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS supplier_id VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cashbox_id VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'confirmed';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS linked_customer_order_id VARCHAR(64);

-- ==============================================================================
-- فهارس تحسين الأداء (Indexes for High-Performance Wholesale Queries)
-- ==============================================================================
CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_customers_user ON customers(user_id);
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
CREATE INDEX IF NOT EXISTS idx_reps_user ON representatives(user_id);

CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id);
CREATE INDEX IF NOT EXISTS idx_invoices_date ON invoices(date DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_type_status ON invoices(type, status);
CREATE INDEX IF NOT EXISTS idx_invoices_rep_transfer ON invoices(linked_rep_transfer_id);
CREATE INDEX IF NOT EXISTS idx_invoices_linked_order ON invoices(linked_customer_order_id);

CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);
CREATE INDEX IF NOT EXISTS idx_invoice_items_product ON invoice_items(product_id);

CREATE INDEX IF NOT EXISTS idx_invoice_payments_invoice ON invoice_payments(invoice_id);
CREATE INDEX IF NOT EXISTS idx_invoice_payments_date ON invoice_payments(date DESC);

CREATE INDEX IF NOT EXISTS idx_orders_customer ON customer_item_orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON customer_item_orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON customer_item_orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON customer_item_order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_history_order ON order_status_history(order_id);

CREATE INDEX IF NOT EXISTS idx_products_code ON products(code);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);

-- 34. الحسابات الشخصية لأصحاب النشاط (Owner Personal Accounts - المعزولة تماماً عن حسابات المؤسسة)
CREATE TABLE IF NOT EXISTS owner_accounts (
  id VARCHAR(64) PRIMARY KEY,
  owner_name TEXT NOT NULL,
  account_name TEXT NOT NULL,
  description TEXT DEFAULT '',
  opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  current_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  notes TEXT DEFAULT '',
  created_by VARCHAR(64) NOT NULL DEFAULT 'النظام',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 35. حركات الحسابات الشخصية لأصحاب النشاط (Owner Personal Transactions)
CREATE TABLE IF NOT EXISTS owner_transactions (
  id VARCHAR(64) PRIMARY KEY,
  tx_number VARCHAR(64) UNIQUE NOT NULL,
  account_id VARCHAR(64) NOT NULL REFERENCES owner_accounts(id) ON DELETE RESTRICT,
  account_name TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  type VARCHAR(32) NOT NULL CHECK (type IN ('personal_deposit', 'personal_withdrawal', 'personal_expense', 'opening_balance', 'adjustment')),
  amount NUMERIC(14, 2) NOT NULL,
  date DATE NOT NULL,
  cashbox_id VARCHAR(64) REFERENCES cashboxes(id) ON DELETE RESTRICT,
  cashbox_name TEXT DEFAULT '',
  balance_before NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  balance_after NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  notes TEXT DEFAULT '',
  reason TEXT DEFAULT '',
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  idempotency_key VARCHAR(128) UNIQUE,
  created_by_user_id VARCHAR(64),
  created_by VARCHAR(64) NOT NULL,
  edited_by VARCHAR(64),
  edited_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 36. جلسات جرد المخزن (Inventory Stock Counts)
CREATE TABLE IF NOT EXISTS stock_counts (
  id VARCHAR(64) PRIMARY KEY,
  count_number VARCHAR(64) UNIQUE NOT NULL,
  date DATE NOT NULL,
  warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  warehouse_name TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected')),
  notes TEXT DEFAULT '',
  rejection_reason TEXT,
  counter_user_id VARCHAR(64),
  counter_name TEXT NOT NULL,
  submitted_at TIMESTAMPTZ,
  approved_by_user_id VARCHAR(64),
  approved_by_name TEXT,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 37. بنود جرد المخزن (Inventory Stock Count Items)
CREATE TABLE IF NOT EXISTS stock_count_items (
  id VARCHAR(64) PRIMARY KEY,
  count_id VARCHAR(64) NOT NULL REFERENCES stock_counts(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_code VARCHAR(64) DEFAULT '',
  product_barcode VARCHAR(64) DEFAULT '',
  product_name TEXT NOT NULL,
  unit VARCHAR(32) NOT NULL,
  system_qty NUMERIC(14, 3) NOT NULL DEFAULT 0.000,
  actual_qty NUMERIC(14, 3) NOT NULL DEFAULT 0.000,
  variance_qty NUMERIC(14, 3) NOT NULL DEFAULT 0.000,
  variance_type VARCHAR(16) NOT NULL DEFAULT 'matched' CHECK (variance_type IN ('matched', 'shortage', 'surplus')),
  live_qty_at_approval NUMERIC(14, 3),
  reason TEXT DEFAULT ''
);

-- 38. طلبات تحويل الأصناف بين المستودعات (Structured Multi-Item Stock Transfer Orders)
CREATE TABLE IF NOT EXISTS stock_transfer_requests (
  id VARCHAR(64) PRIMARY KEY,
  transfer_number VARCHAR(64) UNIQUE NOT NULL,
  date DATE NOT NULL,
  source_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  source_warehouse_name TEXT NOT NULL,
  target_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  target_warehouse_name TEXT NOT NULL,
  transfer_type VARCHAR(32) NOT NULL DEFAULT 'warehouse_transfer',
  status VARCHAR(24) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'executed')),
  reason TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  rejection_reason TEXT,
  created_by_user_id VARCHAR(64),
  created_by TEXT NOT NULL,
  submitted_at TIMESTAMPTZ,
  approved_by_user_id VARCHAR(64),
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  executed_by_user_id VARCHAR(64),
  executed_by TEXT,
  executed_at TIMESTAMPTZ,
  idempotency_key VARCHAR(128),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 39. أصناف طلب تحويل المخزون (Stock Transfer Request Items)
CREATE TABLE IF NOT EXISTS stock_transfer_request_items (
  id VARCHAR(64) PRIMARY KEY,
  transfer_id VARCHAR(64) NOT NULL REFERENCES stock_transfer_requests(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_code VARCHAR(64) DEFAULT '',
  product_barcode VARCHAR(64) DEFAULT '',
  product_name TEXT NOT NULL,
  unit VARCHAR(32) NOT NULL,
  unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  requested_qty NUMERIC(14, 3) NOT NULL CHECK (requested_qty > 0),
  available_qty_snapshot NUMERIC(14, 3) NOT NULL DEFAULT 0.000,
  executed_qty NUMERIC(14, 3),
  notes TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_owner_tx_account ON owner_transactions(account_id);
CREATE INDEX IF NOT EXISTS idx_owner_tx_date ON owner_transactions(date DESC);
CREATE INDEX IF NOT EXISTS idx_stock_counts_wh ON stock_counts(warehouse_id);
CREATE INDEX IF NOT EXISTS idx_stock_counts_status ON stock_counts(status);
CREATE INDEX IF NOT EXISTS idx_stock_count_items_count ON stock_count_items(count_id);
CREATE INDEX IF NOT EXISTS idx_stock_transfers_status ON stock_transfer_requests(status);
CREATE INDEX IF NOT EXISTS idx_stock_transfer_items_transfer ON stock_transfer_request_items(transfer_id);


CREATE INDEX IF NOT EXISTS idx_stock_movements_prod_wh ON stock_movements(product_id, warehouse_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_date ON stock_movements(date DESC);

CREATE INDEX IF NOT EXISTS idx_rep_transfers_rep ON rep_transfers(representative_id);
CREATE INDEX IF NOT EXISTS idx_rep_item_transfers_rep ON rep_item_transfers(representative_id);
CREATE INDEX IF NOT EXISTS idx_rep_item_transfers_invoice ON rep_item_transfers(invoice_id);

CREATE INDEX IF NOT EXISTS idx_fin_tx_cashbox ON financial_transactions(cashbox_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON audit_logs(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_migration_logs_timestamp ON migration_logs(timestamp DESC);

-- 40. روابط الربط الذكي والأجهزة المرتبطة (Device Pairing Tokens & Paired Devices)
CREATE TABLE IF NOT EXISTS pairing_tokens (
  id VARCHAR(64) PRIMARY KEY,
  token_hash TEXT UNIQUE NOT NULL,
  token_preview VARCHAR(32) NOT NULL,
  created_by_user_id VARCHAR(64),
  created_by_name TEXT NOT NULL,
  target_user_id VARCHAR(64),
  target_user_name TEXT DEFAULT '',
  target_role VARCHAR(32) DEFAULT '',
  target_device_type VARCHAR(24) NOT NULL DEFAULT 'any',
  connection_mode VARCHAR(32) NOT NULL DEFAULT 'auto',
  server_base_url TEXT DEFAULT '',
  expires_at TIMESTAMPTZ NOT NULL,
  single_use BOOLEAN NOT NULL DEFAULT TRUE,
  used_count INT NOT NULL DEFAULT 0,
  last_used_at TIMESTAMPTZ,
  require_admin_approval BOOLEAN NOT NULL DEFAULT FALSE,
  revoked_at TIMESTAMPTZ,
  notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS paired_devices (
  device_id VARCHAR(64) PRIMARY KEY,
  device_name TEXT NOT NULL,
  device_type VARCHAR(24) NOT NULL DEFAULT 'android',
  os_version TEXT DEFAULT '',
  app_version TEXT DEFAULT '',
  linked_user_id VARCHAR(64),
  linked_user_name TEXT DEFAULT '',
  connection_mode VARCHAR(32) NOT NULL DEFAULT 'local_network',
  server_url_used TEXT DEFAULT '',
  ip_address VARCHAR(64) DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending_approval', 'revoked')),
  pairing_token_id VARCHAR(64),
  config_version INT NOT NULL DEFAULT 1,
  paired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  notes TEXT DEFAULT ''
);

ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS device_id VARCHAR(64);

CREATE INDEX IF NOT EXISTS idx_pairing_tokens_expires ON pairing_tokens(expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_paired_devices_status ON paired_devices(status);
CREATE INDEX IF NOT EXISTS idx_sessions_device ON user_sessions(device_id);

-- 41. الدفعات المقدمة لطلبات العملاء (Order Advance Payments / Customer Credit before Invoicing)
CREATE TABLE IF NOT EXISTS order_advance_payments (
  id VARCHAR(64) PRIMARY KEY,
  payment_number VARCHAR(64) UNIQUE NOT NULL,
  order_id VARCHAR(64) NOT NULL REFERENCES customer_item_orders(id) ON DELETE CASCADE,
  customer_id VARCHAR(64) NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  cashbox_name TEXT NOT NULL DEFAULT '',
  payment_method VARCHAR(32) NOT NULL DEFAULT 'cash',
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  date DATE NOT NULL,
  notes TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'applied', 'credited', 'refunded')),
  applied_invoice_id VARCHAR(64),
  idempotency_key VARCHAR(128) UNIQUE,
  origin_device_id VARCHAR(64),
  created_by VARCHAR(64) NOT NULL,
  created_by_user_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 42. سجل تعارضات المزامنة للمراجعة اليدوية (Sync Conflicts - No Silent Overwrites)
CREATE TABLE IF NOT EXISTS sync_conflicts (
  id VARCHAR(64) PRIMARY KEY,
  operation_id VARCHAR(128) NOT NULL,
  operation_type VARCHAR(64) NOT NULL,
  entity_type VARCHAR(64) NOT NULL,
  entity_id VARCHAR(64),
  device_id VARCHAR(64),
  user_id VARCHAR(64),
  user_name TEXT DEFAULT '',
  conflict_reason TEXT NOT NULL,
  local_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  server_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(32) NOT NULL DEFAULT 'needs_review' CHECK (status IN ('needs_review', 'resolved_keep_server', 'resolved_apply_local', 'dismissed')),
  resolution_notes TEXT DEFAULT '',
  resolved_by VARCHAR(64),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 43. سجل منع تكرار عمليات المزامنة (Offline Sync Operation Deduplication Log)
CREATE TABLE IF NOT EXISTS sync_operation_logs (
  id VARCHAR(64) PRIMARY KEY,
  operation_id VARCHAR(128) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  device_id VARCHAR(64),
  operation_type VARCHAR(64) NOT NULL,
  entity_type VARCHAR(64) NOT NULL,
  entity_id VARCHAR(64),
  status VARCHAR(32) NOT NULL,
  response_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, operation_id)
);

CREATE INDEX IF NOT EXISTS idx_order_advances_order ON order_advance_payments(order_id);
CREATE INDEX IF NOT EXISTS idx_order_advances_customer ON order_advance_payments(customer_id);
CREATE INDEX IF NOT EXISTS idx_sync_conflicts_status ON sync_conflicts(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_ops_user_op ON sync_operation_logs(user_id, operation_id);

-- 44. سجل عمليات عهدة المندوب وتسليمها للعملاء والمرتجعات والتسويات (Representative Custody Operations)
CREATE TABLE IF NOT EXISTS rep_custody_operations (
  id VARCHAR(64) PRIMARY KEY,
  operation_number VARCHAR(64) UNIQUE NOT NULL,
  date DATE NOT NULL,
  representative_id VARCHAR(64) NOT NULL REFERENCES representatives(id) ON DELETE RESTRICT,
  representative_name TEXT NOT NULL,
  operation_type VARCHAR(32) NOT NULL,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  unit VARCHAR(32) NOT NULL,
  unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  quantity NUMERIC(12, 3) NOT NULL,
  base_quantity NUMERIC(12, 3) NOT NULL,
  warehouse_id VARCHAR(64),
  warehouse_name TEXT DEFAULT '',
  customer_id VARCHAR(64),
  customer_name TEXT DEFAULT '',
  invoice_id VARCHAR(64),
  invoice_number VARCHAR(64),
  notes TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'approved',
  created_by VARCHAR(64) NOT NULL,
  created_by_user_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rep_custody_ops_rep ON rep_custody_operations(representative_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rep_custody_ops_prod ON rep_custody_operations(product_id);
CREATE INDEX IF NOT EXISTS idx_rep_custody_ops_date_prod ON rep_custody_operations(date DESC, product_id);

-- Ensure normalized_phone & created_by_user_id exist on pre-existing DBs before index creation
ALTER TABLE users ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT '';
ALTER TABLE representatives ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS representative_id VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64);
ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS party_id VARCHAR(64);
ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS warehouse_id VARCHAR(64);
ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64);
ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS cashbox_id VARCHAR(64);
ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64);
ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64);
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS invoice_id VARCHAR(64);
ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64);
ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS created_by_user_id VARCHAR(64);

-- Phone lookup indexes for fast targeted registration & user linking
CREATE INDEX IF NOT EXISTS idx_users_role_norm_phone ON users(role, normalized_phone);
CREATE INDEX IF NOT EXISTS idx_customers_norm_phone ON customers(normalized_phone);
CREATE INDEX IF NOT EXISTS idx_reps_norm_phone ON representatives(normalized_phone);

-- New user writes must use a normalized 11-digit Egyptian mobile.
-- Existing legacy rows are deliberately not rewritten; validation is applied
-- only to inserts/updates so historical duplicates do not block migration.
CREATE OR REPLACE FUNCTION tejarty_guard_user_phone()
RETURNS trigger
LANGUAGE plpgsql
AS $tejarty_phone_guard$
DECLARE
  normalized text;
BEGIN
  normalized := regexp_replace(
    translate(COALESCE(NEW.phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
    '[^0-9]', '', 'g'
  );
  IF normalized = '' THEN
    NEW.normalized_phone := '';
    RETURN NEW;
  END IF;
  IF left(normalized, 4) = '0020' AND length(normalized) = 14 THEN
    normalized := '0' || substr(normalized, 5);
  ELSIF left(normalized, 2) = '20' AND length(normalized) = 12 THEN
    normalized := '0' || substr(normalized, 3);
  END IF;
  IF normalized !~ '^01[0-9]{9}$' THEN
    RAISE EXCEPTION 'INVALID_PHONE_FORMAT'
      USING ERRCODE = '23514', CONSTRAINT = 'users_egyptian_mobile_format';
  END IF;
  NEW.normalized_phone := normalized;
  IF EXISTS (
    SELECT 1 FROM users u
    WHERE u.normalized_phone = normalized
      AND u.id <> COALESCE(NEW.id, '')
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_PHONE'
      USING ERRCODE = '23505', CONSTRAINT = 'users_normalized_phone_unique';
  END IF;
  RETURN NEW;
END;
$tejarty_phone_guard$;

DROP TRIGGER IF EXISTS trg_users_guard_phone ON users;
CREATE TRIGGER trg_users_guard_phone
BEFORE INSERT OR UPDATE OF phone, normalized_phone ON users
FOR EACH ROW EXECUTE FUNCTION tejarty_guard_user_phone();

-- Composite indexes for enterprise report & ledger queries
CREATE INDEX IF NOT EXISTS idx_invoices_wh_date ON invoices(warehouse_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_cust_date ON invoices(customer_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_cust_type_status_date ON invoices(customer_id, type, status, date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_supp_date ON invoices(supplier_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_cashbox_date ON invoices(cashbox_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_number ON invoices(invoice_number);
CREATE INDEX IF NOT EXISTS idx_invoices_date_type ON invoices(date DESC, type);
CREATE INDEX IF NOT EXISTS idx_invoices_rep_date ON invoices(representative_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_created_by_uid ON invoices(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_invoice_payments_created_by_uid ON invoice_payments(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_invoice_returns_date_wh ON invoice_returns(date DESC, warehouse_id);
CREATE INDEX IF NOT EXISTS idx_invoice_returns_party_date ON invoice_returns(party_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_invoice_returns_created_by_uid ON invoice_returns(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_fin_tx_date_type ON financial_transactions(date DESC, type);
CREATE INDEX IF NOT EXISTS idx_fin_tx_cashbox_date ON financial_transactions(cashbox_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_fin_tx_created_by_uid ON financial_transactions(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_expenses_incomes_date_type ON expenses_incomes(date DESC, type);
CREATE INDEX IF NOT EXISTS idx_expenses_incomes_created_by_uid ON expenses_incomes(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_prod_date ON stock_movements(product_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_created_by_uid ON stock_movements(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_rep_custody_created_by_uid ON rep_custody_operations(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_order_adv_created_by_uid ON order_advance_payments(created_by_user_id);

-- 45. قفل التهيئة الذرية للمدير الأول (Atomic First-Admin Bootstrap Singleton Lock)
CREATE TABLE IF NOT EXISTS system_bootstrap_lock (
  id VARCHAR(32) PRIMARY KEY,
  admin_user_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 46. طلبات مرتجع المشتريات من المناديب (Purchase Return Requests - Pending Admin Approval)
CREATE TABLE IF NOT EXISTS purchase_return_requests (
  id VARCHAR(64) PRIMARY KEY,
  request_number VARCHAR(64) UNIQUE NOT NULL,
  date DATE NOT NULL,
  original_invoice_id VARCHAR(64) NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  original_invoice_number VARCHAR(64) NOT NULL,
  supplier_id VARCHAR(64) NOT NULL,
  supplier_name TEXT NOT NULL DEFAULT '',
  warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  warehouse_name TEXT NOT NULL DEFAULT '',
  representative_id VARCHAR(64),
  representative_name TEXT DEFAULT '',
  requested_by_user_id VARCHAR(64) NOT NULL,
  requested_by_name TEXT NOT NULL,
  grand_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  refund_type VARCHAR(16) NOT NULL DEFAULT 'credit',
  cashbox_id VARCHAR(64),
  reason TEXT NOT NULL,
  notes TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  reviewed_by_user_id VARCHAR(64),
  reviewed_by_name TEXT DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT DEFAULT '',
  approved_return_id VARCHAR(64),
  approved_return_number VARCHAR(64),
  idempotency_key VARCHAR(128) UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS purchase_return_request_items (
  id VARCHAR(64) PRIMARY KEY,
  request_id VARCHAR(64) NOT NULL REFERENCES purchase_return_requests(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  unit VARCHAR(32) NOT NULL,
  unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  quantity NUMERIC(12, 3) NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total NUMERIC(14, 2) NOT NULL DEFAULT 0.00
);

CREATE INDEX IF NOT EXISTS idx_pr_req_status ON purchase_return_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pr_req_rep ON purchase_return_requests(representative_id);
CREATE INDEX IF NOT EXISTS idx_pr_req_user ON purchase_return_requests(requested_by_user_id);
CREATE INDEX IF NOT EXISTS idx_pr_req_inv ON purchase_return_requests(original_invoice_id);
CREATE INDEX IF NOT EXISTS idx_pr_req_items_req ON purchase_return_request_items(request_id);

-- 47. طلبات مرتجع المبيعات من المناديب (Sales Return Requests - Pending Treasury/Admin Approval)
CREATE TABLE IF NOT EXISTS sales_return_requests (
  id VARCHAR(64) PRIMARY KEY,
  request_number VARCHAR(64) UNIQUE NOT NULL,
  date DATE NOT NULL,
  original_invoice_id VARCHAR(64) NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  original_invoice_number VARCHAR(64) NOT NULL,
  customer_id VARCHAR(64) NOT NULL,
  customer_name TEXT NOT NULL DEFAULT '',
  warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  warehouse_name TEXT NOT NULL DEFAULT '',
  representative_id VARCHAR(64),
  representative_name TEXT DEFAULT '',
  requested_by_user_id VARCHAR(64) NOT NULL,
  requested_by_name TEXT NOT NULL,
  grand_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  refund_type VARCHAR(16) NOT NULL DEFAULT 'cash',
  cashbox_id VARCHAR(64),
  reason TEXT NOT NULL,
  notes TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  reviewed_by_user_id VARCHAR(64),
  reviewed_by_name TEXT DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT DEFAULT '',
  approved_return_id VARCHAR(64),
  approved_return_number VARCHAR(64),
  idempotency_key VARCHAR(128) UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sales_return_request_items (
  id VARCHAR(64) PRIMARY KEY,
  request_id VARCHAR(64) NOT NULL REFERENCES sales_return_requests(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  unit VARCHAR(32) NOT NULL,
  unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  quantity NUMERIC(12, 3) NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total NUMERIC(14, 2) NOT NULL DEFAULT 0.00
);

CREATE INDEX IF NOT EXISTS idx_sr_req_status ON sales_return_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sr_req_rep ON sales_return_requests(representative_id);
CREATE INDEX IF NOT EXISTS idx_sr_req_user ON sales_return_requests(requested_by_user_id);
CREATE INDEX IF NOT EXISTS idx_sr_req_inv ON sales_return_requests(original_invoice_id);
CREATE INDEX IF NOT EXISTS idx_sr_req_items_req ON sales_return_request_items(request_id);

-- 48. الهوية الأساسية الموحدة للأشخاص والجهات (Unified Person & Entity Identities)
CREATE TABLE IF NOT EXISTS identities (
  id VARCHAR(64) PRIMARY KEY,
  identity_type VARCHAR(24) NOT NULL DEFAULT 'person' CHECK (identity_type IN ('person', 'organization')),
  full_name TEXT NOT NULL,
  primary_phone VARCHAR(32) DEFAULT '',
  normalized_phone VARCHAR(32) DEFAULT '',
  secondary_phone VARCHAR(32) DEFAULT '',
  national_id VARCHAR(64) DEFAULT '',
  commercial_reg VARCHAR(64) DEFAULT '',
  address TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'active',
  notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS identity_roles (
  id VARCHAR(64) PRIMARY KEY,
  identity_id VARCHAR(64) NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  role_key VARCHAR(32) NOT NULL,
  linked_record_type VARCHAR(32) NOT NULL CHECK (linked_record_type IN ('user', 'employee', 'representative', 'customer', 'supplier')),
  linked_record_id VARCHAR(64) NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(24) NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(linked_record_type, linked_record_id),
  UNIQUE(identity_id, role_key)
);

CREATE TABLE IF NOT EXISTS identity_conflicts (
  id VARCHAR(64) PRIMARY KEY,
  conflict_type VARCHAR(64) NOT NULL,
  severity VARCHAR(24) NOT NULL DEFAULT 'warning',
  identifier_key VARCHAR(128) DEFAULT '',
  candidate_records JSONB NOT NULL DEFAULT '[]'::jsonb,
  status VARCHAR(24) NOT NULL DEFAULT 'pending_review',
  resolution_notes TEXT DEFAULT '',
  resolved_by VARCHAR(64),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64);
ALTER TABLE users ADD COLUMN IF NOT EXISTS employee_id VARCHAR(64);
ALTER TABLE users ADD COLUMN IF NOT EXISTS active_role VARCHAR(32);
ALTER TABLE users ADD COLUMN IF NOT EXISTS additional_roles JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE employees ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS user_id VARCHAR(64);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT '';

ALTER TABLE customers ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64);
ALTER TABLE representatives ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64);

ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64);
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS user_id VARCHAR(64);
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT '';

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS collection_location VARCHAR(24);

ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

CREATE INDEX IF NOT EXISTS idx_identities_norm_phone ON identities(normalized_phone);
CREATE INDEX IF NOT EXISTS idx_identities_national_id ON identities(national_id);
CREATE INDEX IF NOT EXISTS idx_identity_roles_identity ON identity_roles(identity_id);
CREATE INDEX IF NOT EXISTS idx_identity_conflicts_status ON identity_conflicts(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_identity ON users(identity_id);
CREATE INDEX IF NOT EXISTS idx_users_employee ON users(employee_id);
CREATE INDEX IF NOT EXISTS idx_employees_identity ON employees(identity_id);
CREATE INDEX IF NOT EXISTS idx_employees_norm_phone ON employees(normalized_phone);
CREATE INDEX IF NOT EXISTS idx_customers_identity ON customers(identity_id);
CREATE INDEX IF NOT EXISTS idx_reps_identity ON representatives(identity_id);
CREATE INDEX IF NOT EXISTS idx_suppliers_identity ON suppliers(identity_id);
CREATE INDEX IF NOT EXISTS idx_suppliers_norm_phone ON suppliers(normalized_phone);

-- 49. دفعات إرسال واستلام المندوبين الرسمية (Official Rep Send & Admin Receive Dispatch Batches)
CREATE SEQUENCE IF NOT EXISTS seq_sync_dispatch_no START 1;

CREATE TABLE IF NOT EXISTS sync_dispatch_batches (
  id VARCHAR(64) PRIMARY KEY,
  batch_number VARCHAR(64) UNIQUE NOT NULL,
  client_batch_uuid VARCHAR(128) UNIQUE NOT NULL,
  idempotency_key VARCHAR(128) UNIQUE NOT NULL,
  device_id VARCHAR(64),
  sender_user_id VARCHAR(64) NOT NULL,
  sender_name TEXT NOT NULL,
  representative_id VARCHAR(64),
  representative_name TEXT DEFAULT '',
  recipient_user_id VARCHAR(64) NOT NULL,
  recipient_name TEXT NOT NULL,
  recipient_role VARCHAR(32) DEFAULT '',
  send_status VARCHAR(48) NOT NULL DEFAULT 'تم الإرسال',
  receipt_status VARCHAR(48) NOT NULL DEFAULT 'في انتظار الاستلام',
  sales_count INT NOT NULL DEFAULT 0,
  purchases_count INT NOT NULL DEFAULT 0,
  returns_count INT NOT NULL DEFAULT 0,
  collections_count INT NOT NULL DEFAULT 0,
  orders_count INT NOT NULL DEFAULT 0,
  customers_count INT NOT NULL DEFAULT 0,
  custody_ops_count INT NOT NULL DEFAULT 0,
  total_sales_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total_cash_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  operation_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  operations_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  doc_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT DEFAULT '',
  receipt_notes TEXT DEFAULT '',
  error_message TEXT DEFAULT '',
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  received_by_user_id VARCHAR(64),
  received_by_name TEXT DEFAULT '',
  received_at TIMESTAMPTZ,
  received_device_id VARCHAR(64),
  discrepancy_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  rejection_reason TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE sync_dispatch_batches ADD COLUMN IF NOT EXISTS received_device_id VARCHAR(64);
ALTER TABLE sync_dispatch_batches ADD COLUMN IF NOT EXISTS discrepancy_details JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE sync_dispatch_batches ADD COLUMN IF NOT EXISTS rejection_reason TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_sync_dispatch_sender ON sync_dispatch_batches(sender_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_dispatch_rep ON sync_dispatch_batches(representative_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_dispatch_recipient ON sync_dispatch_batches(recipient_user_id, receipt_status);
CREATE INDEX IF NOT EXISTS idx_sync_dispatch_status ON sync_dispatch_batches(receipt_status, created_at DESC);

-- 50. فرض التكامل العلائقي 1:1 بين المستخدمين والموظفين (Strict 1:1 Users <-> Employees DB Constraints)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = current_schema()
      AND tablename = 'users'
      AND indexname = 'idx_users_employee_id_unique'
  ) AND NOT EXISTS (
    SELECT 1
    FROM users
    WHERE employee_id IS NOT NULL
    GROUP BY employee_id
    HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX idx_users_employee_id_unique ON users(employee_id);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = current_schema()
      AND tablename = 'employees'
      AND indexname = 'idx_employees_user_id_unique'
  ) AND NOT EXISTS (
    SELECT 1
    FROM employees
    WHERE user_id IS NOT NULL
    GROUP BY user_id
    HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX idx_employees_user_id_unique ON employees(user_id);
  END IF;
END
$$;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'users'
      AND constraint_name = 'fk_users_employee_id'
  ) AND NOT EXISTS (
    SELECT 1
    FROM users u
    LEFT JOIN employees e ON e.id = u.employee_id
    WHERE u.employee_id IS NOT NULL
      AND e.id IS NULL
  ) THEN
    ALTER TABLE users ADD CONSTRAINT fk_users_employee_id FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL;
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'employees'
      AND constraint_name = 'fk_employees_user_id'
  ) AND NOT EXISTS (
    SELECT 1
    FROM employees e
    LEFT JOIN users u ON u.id = e.user_id
    WHERE e.user_id IS NOT NULL
      AND u.id IS NULL
  ) THEN
    ALTER TABLE employees ADD CONSTRAINT fk_employees_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
END
$$;

-- 51. حالة الإرسال والاستلام لكل مستخدم (Per-User Manual Send & Receive Status Tracking)
CREATE TABLE IF NOT EXISTS user_sync_states (
  user_id VARCHAR(64) PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_send_at TIMESTAMPTZ,
  last_send_status VARCHAR(32) DEFAULT 'never',
  last_send_count INT NOT NULL DEFAULT 0,
  last_send_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_receive_at TIMESTAMPTZ,
  last_receive_status VARCHAR(32) DEFAULT 'never',
  last_receive_count INT NOT NULL DEFAULT 0,
  last_receive_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 52. طلبات إرجاع بضاعة العهدة من المناديب ومراجعة الاستلام الفعلي والاعتماد (Rep Custody Return Requests)
CREATE TABLE IF NOT EXISTS rep_custody_return_requests (
  id VARCHAR(64) PRIMARY KEY,
  request_number VARCHAR(64) UNIQUE NOT NULL,
  date DATE NOT NULL,
  representative_id VARCHAR(64) NOT NULL REFERENCES representatives(id) ON DELETE RESTRICT,
  representative_name TEXT NOT NULL,
  van_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  van_warehouse_name TEXT NOT NULL DEFAULT '',
  target_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  target_warehouse_name TEXT NOT NULL DEFAULT '',
  requested_by_user_id VARCHAR(64) NOT NULL,
  requested_by_name TEXT NOT NULL,
  notes TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'partially_approved', 'approved', 'rejected', 'cancelled')),
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_by_user_id VARCHAR(64),
  reviewed_by_name TEXT DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT DEFAULT '',
  review_notes TEXT DEFAULT '',
  idempotency_key VARCHAR(128) UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rep_custody_return_request_items (
  id VARCHAR(64) PRIMARY KEY,
  request_id VARCHAR(64) NOT NULL REFERENCES rep_custody_return_requests(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  barcode VARCHAR(64) DEFAULT '',
  unit VARCHAR(32) NOT NULL,
  unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  requested_qty NUMERIC(12, 3) NOT NULL CHECK (requested_qty > 0),
  actual_received_qty NUMERIC(12, 3),
  approved_qty NUMERIC(12, 3),
  rejected_qty NUMERIC(12, 3),
  remaining_custody_qty NUMERIC(12, 3),
  notes TEXT DEFAULT ''
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS class1 TEXT DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS class2 TEXT DEFAULT '';
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_by TEXT;
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ;
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS duration_ms INT;
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmed_by_user_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmation_notes TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_rcr_req_status ON rep_custody_return_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rcr_req_rep ON rep_custody_return_requests(representative_id);
CREATE INDEX IF NOT EXISTS idx_rcr_req_items_req ON rep_custody_return_request_items(request_id);

-- 53. المجموعات والأقسام التسويقية الهرمية غير المحدودة العمق (Marketing Collections Tree)
CREATE TABLE IF NOT EXISTS marketing_collections (
  id VARCHAR(64) PRIMARY KEY,
  parent_id VARCHAR(64),
  name TEXT NOT NULL,
  slug TEXT DEFAULT '',
  description TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by VARCHAR(64),
  updated_by VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 54. ربط المنتجات بالمجموعات والأقسام بدون تكرار المنتج في قاعدة البيانات (Marketing Collection Products)
CREATE TABLE IF NOT EXISTS marketing_collection_products (
  id VARCHAR(64) PRIMARY KEY,
  collection_id VARCHAR(64) NOT NULL REFERENCES marketing_collections(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (collection_id, product_id)
);

-- 55. العروض التسويقية المتكاملة (Marketing Offers)
CREATE TABLE IF NOT EXISTS marketing_offers (
  id VARCHAR(64) PRIMARY KEY,
  internal_name TEXT DEFAULT '',
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  offer_type VARCHAR(32) NOT NULL DEFAULT 'single_product',
  badge_text TEXT DEFAULT 'عرض خاص',
  collection_id VARCHAR(64),
  discount_type VARCHAR(24) NOT NULL DEFAULT 'none',
  discount_value NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  offer_price NUMERIC(12, 2),
  apply_to_pricing BOOLEAN NOT NULL DEFAULT FALSE,
  unit VARCHAR(32) DEFAULT '',
  min_quantity NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  buy_qty INT NOT NULL DEFAULT 0,
  get_qty INT NOT NULL DEFAULT 0,
  terms TEXT DEFAULT '',
  allow_stacking BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(24) NOT NULL DEFAULT 'published',
  target_product_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  target_collection_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  target_brand_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  target_customer_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  target_customer_groups JSONB NOT NULL DEFAULT '[]'::jsonb,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_published BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT NOT NULL DEFAULT 0,
  created_by VARCHAR(64),
  updated_by VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ضمان حقول العروض والتسويق عند الترقية من v22 إلى v23/v24
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS internal_name TEXT DEFAULT '';
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'published';
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS min_quantity NUMERIC(12, 3) NOT NULL DEFAULT 1.000;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS buy_qty INT NOT NULL DEFAULT 0;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS get_qty INT NOT NULL DEFAULT 0;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS terms TEXT DEFAULT '';
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS allow_stacking BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_customer_groups JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_brand_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 56. صور العروض المتعددة مع الترتيب (Marketing Offer Images)
CREATE TABLE IF NOT EXISTS marketing_offer_images (
  id VARCHAR(64) PRIMARY KEY,
  offer_id VARCHAR(64) NOT NULL REFERENCES marketing_offers(id) ON DELETE CASCADE,
  image_url TEXT NOT NULL,
  alt_text TEXT DEFAULT '',
  sort_order INT NOT NULL DEFAULT 0,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 57. البانرات الإعلانية المرتبطة بالعروض والأقسام والمنتجات (Marketing Banners)
CREATE TABLE IF NOT EXISTS marketing_banners (
  id VARCHAR(64) PRIMARY KEY,
  offer_id VARCHAR(64),
  title TEXT DEFAULT '',
  subtitle TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  target_type VARCHAR(32) NOT NULL DEFAULT 'none',
  target_id VARCHAR(64) DEFAULT '',
  target_label TEXT DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_static BOOLEAN NOT NULL DEFAULT FALSE,
  duration_ms INT NOT NULL DEFAULT 4500,
  sort_order INT NOT NULL DEFAULT 0,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  created_by VARCHAR(64),
  updated_by VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE marketing_collections ADD COLUMN IF NOT EXISTS parent_id VARCHAR(64);
ALTER TABLE marketing_collections ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;
ALTER TABLE marketing_collections ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_mkt_collections_parent ON marketing_collections(parent_id, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_mkt_col_prods_col ON marketing_collection_products(collection_id, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_mkt_col_prods_prod ON marketing_collection_products(product_id);
CREATE INDEX IF NOT EXISTS idx_mkt_offers_active ON marketing_offers(is_active, is_published, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_mkt_offer_images_offer ON marketing_offer_images(offer_id, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_mkt_banners_active ON marketing_banners(is_active, sort_order ASC);

-- 58. الشركات والعلامات التجارية (Marketing Brands / Companies)
CREATE TABLE IF NOT EXISTS marketing_brands (
  id VARCHAR(64) PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT UNIQUE NOT NULL,
  slug TEXT DEFAULT '',
  description TEXT DEFAULT '',
  logo_url TEXT DEFAULT '',
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by VARCHAR(64),
  updated_by VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 59. ربط الشركات بالأقسام التسويقية (Marketing Section <-> Brands)
CREATE TABLE IF NOT EXISTS marketing_section_brands (
  id VARCHAR(64) PRIMARY KEY,
  collection_id VARCHAR(64) NOT NULL REFERENCES marketing_collections(id) ON DELETE CASCADE,
  brand_id VARCHAR(64) NOT NULL REFERENCES marketing_brands(id) ON DELETE CASCADE,
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (collection_id, brand_id)
);

-- 60. طلبات توفير الأصناف غير المتوفرة (Stock Availability Requests / اطلب نوفرهالك)
CREATE TABLE IF NOT EXISTS stock_availability_requests (
  id VARCHAR(64) PRIMARY KEY,
  request_number VARCHAR(64) UNIQUE NOT NULL,
  customer_id VARCHAR(64) NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone VARCHAR(32) DEFAULT '',
  user_id VARCHAR(64),
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  product_code VARCHAR(64) DEFAULT '',
  product_name TEXT NOT NULL DEFAULT '',
  product_unit VARCHAR(32) DEFAULT '',
  requested_qty NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  notes TEXT DEFAULT '',
  stock_at_request NUMERIC(12, 3) NOT NULL DEFAULT 0.000,
  min_stock_at_request NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  status VARCHAR(32) NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'waiting_restock', 'back_in_stock', 'reviewed', 'customer_notified', 'closed', 'cancelled')),
  status_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  became_available_at TIMESTAMPTZ,
  reviewed_by_user_id VARCHAR(64),
  reviewed_by_name TEXT DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  notified_customer_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  idempotency_key VARCHAR(128) UNIQUE,
  origin_device_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 61. إشعارات الإدارة المستمرة في قاعدة البيانات (Persistent Admin Notifications)
CREATE TABLE IF NOT EXISTS admin_notifications (
  id VARCHAR(64) PRIMARY KEY,
  type VARCHAR(48) NOT NULL DEFAULT 'product_back_in_stock',
  title TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  entity_type VARCHAR(48) DEFAULT '',
  entity_id VARCHAR(64) DEFAULT '',
  dedup_key VARCHAR(160),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_by_user_id VARCHAR(64),
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ضمان الأعمدة والربط المرجعي للشركات والعلامات التجارية قبل الفهارس والقيود
ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64);
ALTER TABLE products ADD COLUMN IF NOT EXISTS brand TEXT DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS reorder_level NUMERIC(12, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_brand_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_customer_groups JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS normalized_name TEXT DEFAULT '';
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS slug TEXT DEFAULT '';
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS description TEXT DEFAULT '';
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS logo_url TEXT DEFAULT '';
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS collection_id VARCHAR(64);
ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64);
ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;
ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS request_number VARCHAR(64);
ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS product_id VARCHAR(64);
ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS customer_id VARCHAR(64);
ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS requested_qty NUMERIC(12, 3) NOT NULL DEFAULT 1.000;
ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS status VARCHAR(32) NOT NULL DEFAULT 'new';
ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS type VARCHAR(48) NOT NULL DEFAULT 'product_back_in_stock';
ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS title TEXT DEFAULT '';
ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS entity_id VARCHAR(64) DEFAULT '';
ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS dedup_key VARCHAR(160);
ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS is_read BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE
  has_orphan_brand BOOLEAN := FALSE;
  has_blank_brand BOOLEAN := FALSE;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'products'
      AND column_name = 'brand_id'
  ) THEN
    EXECUTE 'ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64)';
  END IF;

  EXECUTE 'SELECT EXISTS (SELECT 1 FROM products WHERE brand_id IS NOT NULL AND BTRIM(brand_id) = '''')' INTO has_blank_brand;
  IF COALESCE(has_blank_brand, FALSE) THEN
    EXECUTE 'UPDATE products SET brand_id = NULL WHERE brand_id IS NOT NULL AND BTRIM(brand_id) = ''''';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'products'
      AND constraint_name = 'fk_products_brand_id'
  ) THEN
    EXECUTE 'SELECT EXISTS (
      SELECT 1
      FROM products p
      LEFT JOIN marketing_brands b ON b.id = p.brand_id
      WHERE p.brand_id IS NOT NULL
        AND BTRIM(p.brand_id) <> ''''
        AND b.id IS NULL
    )' INTO has_orphan_brand;
    IF NOT COALESCE(has_orphan_brand, FALSE) THEN
      EXECUTE 'ALTER TABLE products ADD CONSTRAINT fk_products_brand_id FOREIGN KEY (brand_id) REFERENCES marketing_brands(id) ON DELETE SET NULL';
    END IF;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_products_brand ON products(brand_id);
CREATE INDEX IF NOT EXISTS idx_mkt_brands_active ON marketing_brands(is_active, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_mkt_sec_brands_col ON marketing_section_brands(collection_id, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_mkt_sec_brands_brand ON marketing_section_brands(brand_id);
CREATE INDEX IF NOT EXISTS idx_stock_avail_req_prod ON stock_availability_requests(product_id, status);
CREATE INDEX IF NOT EXISTS idx_stock_avail_req_cust ON stock_availability_requests(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_notif_read ON admin_notifications(is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_notif_dedup ON admin_notifications(dedup_key);

-- 62. دفعات استيراد البيانات من Excel وسجل التراجع (Excel Import Batches)
CREATE TABLE IF NOT EXISTS import_batches (
  id VARCHAR(64) PRIMARY KEY,
  entity_type VARCHAR(24) NOT NULL CHECK (entity_type IN ('customers', 'suppliers', 'products')),
  source_program VARCHAR(64) NOT NULL DEFAULT 'excel',
  file_name TEXT NOT NULL DEFAULT '',
  sheet_name TEXT NOT NULL DEFAULT '',
  duplicate_mode VARCHAR(24) NOT NULL DEFAULT 'skip',
  allow_update_balances_and_stock BOOLEAN NOT NULL DEFAULT FALSE,
  default_warehouse_id VARCHAR(64),
  total_rows INT NOT NULL DEFAULT 0,
  created_count INT NOT NULL DEFAULT 0,
  updated_count INT NOT NULL DEFAULT 0,
  skipped_count INT NOT NULL DEFAULT 0,
  error_count INT NOT NULL DEFAULT 0,
  status VARCHAR(32) NOT NULL DEFAULT 'committed' CHECK (status IN ('committed', 'rolled_back', 'partially_rolled_back')),
  mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
  record_ops JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key VARCHAR(128),
  created_by_user_id VARCHAR(64),
  created_by_name TEXT NOT NULL DEFAULT '',
  rolled_back_by_user_id VARCHAR(64),
  rolled_back_by_name TEXT DEFAULT '',
  rolled_back_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_import_batches_entity ON import_batches(entity_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_import_batches_idem ON import_batches(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_customers_import_batch ON customers(import_batch_id);
CREATE INDEX IF NOT EXISTS idx_suppliers_import_batch ON suppliers(import_batch_id);

-- 63. قوالب ربط أعمدة Excel المحفوظة (Saved Excel Column Mapping Presets)
CREATE TABLE IF NOT EXISTS import_mapping_presets (
  id VARCHAR(64) PRIMARY KEY,
  name TEXT NOT NULL,
  entity_type VARCHAR(24) NOT NULL CHECK (entity_type IN ('customers', 'suppliers', 'products')),
  source_program VARCHAR(64) NOT NULL DEFAULT 'custom',
  mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
  options JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id VARCHAR(64),
  created_by_name TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_import_presets_entity ON import_mapping_presets(entity_type, updated_at DESC);

-- 64. قنوات البيع (الجملة والتجزئة) والباقات والهدايا المجانية وتتبع استهلاك العروض (v27)
ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_selling_price NUMERIC(14, 2);
ALTER TABLE products ADD COLUMN IF NOT EXISTS retail_selling_price NUMERIC(14, 2);
ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_visible BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS retail_visible BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_featured BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE product_units ADD COLUMN IF NOT EXISTS wholesale_selling_price NUMERIC(14, 2);
ALTER TABLE product_units ADD COLUMN IF NOT EXISTS retail_selling_price NUMERIC(14, 2);

ALTER TABLE customers ADD COLUMN IF NOT EXISTS default_sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale';

ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS sale_channel VARCHAR(16) NOT NULL DEFAULT 'both';
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS conflict_policy VARCHAR(24) NOT NULL DEFAULT 'highest_discount';
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS min_cart_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS bundle_items JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS allow_repeat BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS max_repeats_per_invoice INT NOT NULL DEFAULT 1;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS max_total_uses INT;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS max_uses_per_customer INT;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS usage_count INT NOT NULL DEFAULT 0;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS priority INT NOT NULL DEFAULT 0;

ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS placement VARCHAR(24) NOT NULL DEFAULT 'hero';
ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS badge_text TEXT DEFAULT '';
ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS cta_text TEXT DEFAULT '';
ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS accent_theme VARCHAR(32) DEFAULT '';

ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale';
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS subtotal_before_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS offer_discount_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS cart_offer_id VARCHAR(64);
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS cart_offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS applied_offer_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS applied_offers_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS regular_unit_price NUMERIC(14, 2);
ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS applied_offer_id VARCHAR(64);
ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS is_free_gift BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS gift_source_offer_id VARCHAR(64);

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS offer_discount_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cart_offer_id VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cart_offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS applied_offer_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS applied_offers_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS regular_unit_price NUMERIC(14, 2);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS applied_offer_id VARCHAR(64);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS is_free_gift BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS gift_source_offer_id VARCHAR(64);

CREATE TABLE IF NOT EXISTS offer_redemptions (
  id VARCHAR(64) PRIMARY KEY,
  offer_id VARCHAR(64) NOT NULL,
  customer_id VARCHAR(64) NOT NULL,
  order_id VARCHAR(64),
  invoice_id VARCHAR(64),
  discount_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  free_gift_cost NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale',
  status VARCHAR(24) NOT NULL DEFAULT 'reserved',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_offer_redemptions_offer ON offer_redemptions(offer_id, status);
CREATE INDEX IF NOT EXISTS idx_offer_redemptions_customer ON offer_redemptions(offer_id, customer_id, status);
CREATE INDEX IF NOT EXISTS idx_offer_redemptions_order ON offer_redemptions(order_id);
CREATE INDEX IF NOT EXISTS idx_offer_redemptions_invoice ON offer_redemptions(invoice_id);

-- 65. الصور المستقلة والترتيب اليدوي للأقسام الرئيسية والمجموعات (v28)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'product_groups' AND column_name = 'image'
  ) THEN
    EXECUTE 'ALTER TABLE product_groups ADD COLUMN IF NOT EXISTS image TEXT;';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'product_groups' AND column_name = 'sort_order'
  ) THEN
    EXECUTE 'ALTER TABLE product_groups ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'product_categories' AND column_name = 'image'
  ) THEN
    EXECUTE 'ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS image TEXT;';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'product_categories' AND column_name = 'sort_order'
  ) THEN
    EXECUTE 'ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'product_categories' AND column_name = 'updated_at'
  ) THEN
    EXECUTE 'ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();';
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_product_groups_sort_order ON product_groups(sort_order, created_at);
CREATE INDEX IF NOT EXISTS idx_product_categories_group_sort ON product_categories(group_id, sort_order, created_at);

-- 66. خطوط السير وسجل نقل العملاء وحالة تفعيل الحساب وبيانات خدمة العملاء (v29)
ALTER TABLE products ADD COLUMN IF NOT EXISTS show_in_wholesale BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS show_in_retail BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS customer_service_phone VARCHAR(64) NOT NULL DEFAULT '';
ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS customer_service_whatsapp VARCHAR(64) NOT NULL DEFAULT '';
ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS customer_service_message TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS sales_routes (
  id VARCHAR(64) PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  visible_on_registration BOOLEAN NOT NULL DEFAULT TRUE,
  representative_id VARCHAR(64),
  representative_name TEXT NOT NULL DEFAULT '',
  created_by_user_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS customer_route_history (
  id VARCHAR(64) PRIMARY KEY,
  customer_id VARCHAR(64) NOT NULL,
  from_route_id VARCHAR(64),
  from_route_name TEXT NOT NULL DEFAULT '',
  to_route_id VARCHAR(64),
  to_route_name TEXT NOT NULL DEFAULT '',
  changed_by_user_id VARCHAR(64),
  changed_by_name TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE customers ADD COLUMN IF NOT EXISTS account_status VARCHAR(32) NOT NULL DEFAULT 'active';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS proposed_route_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS sales_route_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS national_id VARCHAR(64) DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS activation_notes TEXT DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_by_user_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_sales_routes_status ON sales_routes(status, visible_on_registration);
CREATE INDEX IF NOT EXISTS idx_sales_routes_rep ON sales_routes(representative_id);
CREATE INDEX IF NOT EXISTS idx_customer_route_history_cust ON customer_route_history(customer_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_route_history_to_route ON customer_route_history(to_route_id);
CREATE INDEX IF NOT EXISTS idx_customers_sales_route ON customers(sales_route_id);
CREATE INDEX IF NOT EXISTS idx_customers_proposed_route ON customers(proposed_route_id);
CREATE INDEX IF NOT EXISTS idx_customers_account_status ON customers(account_status);

DO $$
BEGIN
  UPDATE customers
  SET account_status = 'active'
  WHERE account_status IS NULL OR BTRIM(account_status) = '';

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema()
      AND tablename = 'sales_routes'
      AND indexname = 'idx_sales_routes_name_lower_unique'
  ) AND NOT EXISTS (
    SELECT 1 FROM sales_routes
    GROUP BY LOWER(BTRIM(name))
    HAVING COUNT(*) > 1
  ) THEN
    EXECUTE 'CREATE UNIQUE INDEX idx_sales_routes_name_lower_unique ON sales_routes (LOWER(name))';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'sales_routes'
      AND constraint_name = 'fk_sales_routes_rep_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM sales_routes sr
    LEFT JOIN representatives r ON r.id = sr.representative_id
    WHERE sr.representative_id IS NOT NULL AND BTRIM(sr.representative_id) <> '' AND r.id IS NULL
  ) THEN
    EXECUTE 'ALTER TABLE sales_routes ADD CONSTRAINT fk_sales_routes_rep_id FOREIGN KEY (representative_id) REFERENCES representatives(id) ON DELETE SET NULL';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'customer_route_history'
      AND constraint_name = 'fk_customer_route_history_customer_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM customer_route_history h
    LEFT JOIN customers c ON c.id = h.customer_id
    WHERE c.id IS NULL
  ) THEN
    EXECUTE 'ALTER TABLE customer_route_history ADD CONSTRAINT fk_customer_route_history_customer_id FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'customer_route_history'
      AND constraint_name = 'fk_customer_route_history_from_route_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM customer_route_history h
    LEFT JOIN sales_routes sr ON sr.id = h.from_route_id
    WHERE h.from_route_id IS NOT NULL AND BTRIM(h.from_route_id) <> '' AND sr.id IS NULL
  ) THEN
    EXECUTE 'ALTER TABLE customer_route_history ADD CONSTRAINT fk_customer_route_history_from_route_id FOREIGN KEY (from_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'customer_route_history'
      AND constraint_name = 'fk_customer_route_history_to_route_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM customer_route_history h
    LEFT JOIN sales_routes sr ON sr.id = h.to_route_id
    WHERE h.to_route_id IS NOT NULL AND BTRIM(h.to_route_id) <> '' AND sr.id IS NULL
  ) THEN
    EXECUTE 'ALTER TABLE customer_route_history ADD CONSTRAINT fk_customer_route_history_to_route_id FOREIGN KEY (to_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'customers'
      AND constraint_name = 'fk_customers_sales_route_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM customers c
    LEFT JOIN sales_routes sr ON sr.id = c.sales_route_id
    WHERE c.sales_route_id IS NOT NULL AND BTRIM(c.sales_route_id) <> '' AND sr.id IS NULL
  ) THEN
    EXECUTE 'ALTER TABLE customers ADD CONSTRAINT fk_customers_sales_route_id FOREIGN KEY (sales_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'customers'
      AND constraint_name = 'fk_customers_proposed_route_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM customers c
    LEFT JOIN sales_routes sr ON sr.id = c.proposed_route_id
    WHERE c.proposed_route_id IS NOT NULL AND BTRIM(c.proposed_route_id) <> '' AND sr.id IS NULL
  ) THEN
    EXECUTE 'ALTER TABLE customers ADD CONSTRAINT fk_customers_proposed_route_id FOREIGN KEY (proposed_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'customers'
      AND constraint_name = 'chk_customers_account_status'
  ) AND NOT EXISTS (
    SELECT 1 FROM customers
    WHERE account_status NOT IN ('pending_review', 'pending_activation', 'active', 'suspended', 'rejected')
  ) THEN
    EXECUTE 'ALTER TABLE customers ADD CONSTRAINT chk_customers_account_status CHECK (account_status IN (''pending_review'', ''pending_activation'', ''active'', ''suspended'', ''rejected''))';
  END IF;
END
$$;

-- 67. نظام الحد الأدنى لقيمة طلبات العملاء والاستثناءات الفردية وسجل التعديلات (v30)
CREATE TABLE IF NOT EXISTS store_order_settings (
  id VARCHAR(64) PRIMARY KEY,
  default_min_order_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (default_min_order_amount >= 0),
  updated_by_user_id VARCHAR(64),
  updated_by_name TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO store_order_settings (id, default_min_order_amount, updated_by_name)
VALUES ('default', 0.00, 'system')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS customer_min_order_overrides (
  id VARCHAR(64) PRIMARY KEY,
  customer_id VARCHAR(64) NOT NULL UNIQUE,
  min_order_amount NUMERIC(14, 2) NOT NULL CHECK (min_order_amount >= 0),
  notes TEXT NOT NULL DEFAULT '',
  updated_by_user_id VARCHAR(64),
  updated_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_min_order_overrides_updated_at
  ON customer_min_order_overrides(updated_at DESC);

CREATE TABLE IF NOT EXISTS min_order_audit_logs (
  id VARCHAR(64) PRIMARY KEY,
  scope VARCHAR(24) NOT NULL CHECK (scope IN ('global', 'customer_override', 'bulk_override')),
  customer_id VARCHAR(64),
  customer_name TEXT NOT NULL DEFAULT '',
  action VARCHAR(32) NOT NULL CONSTRAINT chk_min_order_audit_action CHECK (action IN ('set_global', 'set_override', 'clear_override', 'set_enabled', 'set_scope_mode', 'set_exempt', 'set_targeted', 'bulk_exempt', 'bulk_targeted', 'bulk_clear')),
  old_amount NUMERIC(14, 2),
  new_amount NUMERIC(14, 2),
  changed_by_user_id VARCHAR(64),
  changed_by_name TEXT NOT NULL DEFAULT '',
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_min_order_audit_changed_at
  ON min_order_audit_logs(changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_min_order_audit_customer
  ON min_order_audit_logs(customer_id, changed_at DESC);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'customer_min_order_overrides'
      AND constraint_name = 'fk_customer_min_order_overrides_customer_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM customer_min_order_overrides o
    LEFT JOIN customers c ON c.id = o.customer_id
    WHERE c.id IS NULL
  ) THEN
    EXECUTE 'ALTER TABLE customer_min_order_overrides ADD CONSTRAINT fk_customer_min_order_overrides_customer_id FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE';
  END IF;
END
$$;

-- 68. نظام تسجيل وتفعيل العملاء والإشعارات المركزية وتسجيل أجهزة Push (v31 - آمن وقابل لإعادة التنفيذ)
ALTER TABLE customers ADD COLUMN IF NOT EXISTS contact_request_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_contact_requested_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS rejection_reason TEXT DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS rejected_by_user_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_by_user_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS account_status VARCHAR(32) NOT NULL DEFAULT 'active';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_customers_account_status_created_at
  ON customers(account_status, created_at DESC);

CREATE TABLE IF NOT EXISTS customer_activation_logs (
  id VARCHAR(64) PRIMARY KEY,
  customer_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64),
  action VARCHAR(32) NOT NULL CHECK (action IN ('registered', 'contact_requested', 'activated', 'rejected', 'suspended', 'reactivated')),
  previous_status VARCHAR(32),
  new_status VARCHAR(32),
  reason TEXT DEFAULT '',
  actor_user_id VARCHAR(64),
  actor_name TEXT DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_activation_logs_customer
  ON customer_activation_logs(customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS customer_contact_requests (
  id VARCHAR(64) PRIMARY KEY,
  customer_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64),
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone VARCHAR(64) DEFAULT '',
  channel VARCHAR(32) NOT NULL DEFAULT 'in_app',
  message TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'handled', 'dismissed')),
  handled_by_user_id VARCHAR(64),
  handled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_contact_requests_customer
  ON customer_contact_requests(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_contact_requests_status
  ON customer_contact_requests(status, created_at DESC);

CREATE TABLE IF NOT EXISTS user_notifications (
  id VARCHAR(64) PRIMARY KEY,
  recipient_user_id VARCHAR(64),
  recipient_customer_id VARCHAR(64),
  recipient_role VARCHAR(32) NOT NULL DEFAULT 'customer',
  type VARCHAR(64) NOT NULL,
  severity VARCHAR(16) NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  entity_type VARCHAR(48) DEFAULT '',
  entity_id VARCHAR(64) DEFAULT '',
  action_route VARCHAR(64) DEFAULT '',
  dedup_key VARCHAR(180) UNIQUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  push_status VARCHAR(32) NOT NULL DEFAULT 'pending',
  push_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_notifications_recipient
  ON user_notifications(recipient_user_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_notifications_customer
  ON user_notifications(recipient_customer_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_notifications_role
  ON user_notifications(recipient_role, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS push_devices (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  role VARCHAR(32) NOT NULL DEFAULT 'customer',
  device_id VARCHAR(128) NOT NULL,
  platform VARCHAR(24) NOT NULL DEFAULT 'web' CHECK (platform IN ('android', 'ios', 'web', 'windows')),
  push_provider VARCHAR(24) NOT NULL DEFAULT 'fcm' CHECK (push_provider IN ('fcm', 'webpush', 'local')),
  push_token TEXT NOT NULL,
  device_name TEXT DEFAULT '',
  app_version VARCHAR(40) DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, device_id, platform)
);

CREATE INDEX IF NOT EXISTS idx_push_devices_user_active
  ON push_devices(user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_push_devices_role_active
  ON push_devices(role, is_active);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id VARCHAR(64) PRIMARY KEY,
  notification_id VARCHAR(64) NOT NULL,
  recipient_user_id VARCHAR(64),
  device_id VARCHAR(128) DEFAULT '',
  channel VARCHAR(32) NOT NULL CHECK (channel IN ('in_app_sse', 'push_fcm', 'push_web', 'push_local')),
  status VARCHAR(32) NOT NULL CHECK (status IN ('queued', 'sent', 'skipped_not_configured', 'skipped_no_devices', 'failed')),
  error_message TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_notif
  ON notification_deliveries(notification_id, created_at DESC);

-- v31: Geographic Hierarchy & Automatic Sales Route Binding
CREATE TABLE IF NOT EXISTS geo_governorates (
  id VARCHAR(64) PRIMARY KEY,
  code VARCHAR(64) UNIQUE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS geo_cities (
  id VARCHAR(64) PRIMARY KEY,
  governorate_id VARCHAR(64) NOT NULL REFERENCES geo_governorates(id),
  name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS geo_neighborhoods (
  id VARCHAR(64) PRIMARY KEY,
  city_id VARCHAR(64) NOT NULL REFERENCES geo_cities(id),
  governorate_id VARCHAR(64) NOT NULL REFERENCES geo_governorates(id),
  name TEXT NOT NULL,
  is_custom BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sales_route_neighborhoods (
  id VARCHAR(64) PRIMARY KEY,
  route_id VARCHAR(64) NOT NULL REFERENCES sales_routes(id) ON DELETE CASCADE,
  governorate_id VARCHAR(64) NOT NULL,
  city_id VARCHAR(64) NOT NULL,
  neighborhood_id VARCHAR(64) NOT NULL,
  neighborhood_name TEXT NOT NULL DEFAULT '',
  is_active_binding BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS governorate_id VARCHAR(64);
ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS governorate_name TEXT NOT NULL DEFAULT '';
ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS city_id VARCHAR(64);
ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS city_name TEXT NOT NULL DEFAULT '';

ALTER TABLE customers ADD COLUMN IF NOT EXISTS governorate_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS city_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS neighborhood_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS neighborhood_name TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS route_assignment_status VARCHAR(32) NOT NULL DEFAULT 'unassigned';

ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS sales_route_id VARCHAR(64);
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS sales_route_name TEXT NOT NULL DEFAULT '';

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sales_route_id VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sales_route_name TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_geo_cities_gov ON geo_cities(governorate_id, is_active);
CREATE INDEX IF NOT EXISTS idx_geo_neighborhoods_city ON geo_neighborhoods(city_id, is_active);
CREATE INDEX IF NOT EXISTS idx_geo_neighborhoods_gov ON geo_neighborhoods(governorate_id);
CREATE INDEX IF NOT EXISTS idx_srn_route ON sales_route_neighborhoods(route_id);
CREATE INDEX IF NOT EXISTS idx_srn_geo_lookup ON sales_route_neighborhoods(governorate_id, city_id, neighborhood_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_route_neighborhood
  ON sales_route_neighborhoods(governorate_id, city_id, neighborhood_id)
  WHERE is_active_binding = TRUE;
CREATE INDEX IF NOT EXISTS idx_sales_routes_geo ON sales_routes(governorate_id, city_id);
CREATE INDEX IF NOT EXISTS idx_customers_geo_ids ON customers(governorate_id, city_id, neighborhood_id);
CREATE INDEX IF NOT EXISTS idx_orders_sales_route ON customer_item_orders(sales_route_id);
CREATE INDEX IF NOT EXISTS idx_invoices_sales_route ON invoices(sales_route_id);

-- 69. تطوير نظام الحد الأدنى للطلب: التفعيل/التعطيل وطرق تحديد العملاء والإعفاء والتخصيص الفردي (v32 - آمن وقابل لإعادة التنفيذ)
ALTER TABLE store_order_settings ADD COLUMN IF NOT EXISTS is_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE store_order_settings ADD COLUMN IF NOT EXISTS scope_mode VARCHAR(32) NOT NULL DEFAULT 'all';

-- The business policy is customer-specific only; preserve overrides while retiring any legacy global threshold.
UPDATE store_order_settings SET default_min_order_amount = 0, is_enabled = TRUE, scope_mode = 'selected_only' WHERE id = 'default';

ALTER TABLE customer_min_order_overrides ADD COLUMN IF NOT EXISTS is_exempt BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE customer_min_order_overrides ADD COLUMN IF NOT EXISTS is_targeted BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE customer_min_order_overrides ALTER COLUMN min_order_amount DROP NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'store_order_settings'
      AND constraint_name = 'chk_store_order_settings_scope_mode'
  ) THEN
    NULL;
  ELSE
    EXECUTE 'ALTER TABLE store_order_settings ADD CONSTRAINT chk_store_order_settings_scope_mode CHECK (scope_mode IN (''all'', ''selected_only'', ''all_except_excluded''))';
  END IF;
EXCEPTION WHEN duplicate_object THEN
  NULL;
END
$$;

DO $$
DECLARE
  r RECORD;
  has_valid_check BOOLEAN := FALSE;
BEGIN
  FOR r IN
    SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS def
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = current_schema()
      AND t.relname = 'min_order_audit_logs'
      AND c.contype = 'c'
  LOOP
    IF r.def ILIKE '%action%' THEN
      IF r.name = 'chk_min_order_audit_action'
        AND r.def ILIKE '%set_enabled%'
        AND r.def ILIKE '%set_scope_mode%'
        AND r.def ILIKE '%set_exempt%'
        AND r.def ILIKE '%bulk_clear%'
      THEN
        has_valid_check := TRUE;
      ELSE
        EXECUTE format('ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS %I', r.name);
      END IF;
    END IF;
  END LOOP;

  IF NOT has_valid_check THEN
    EXECUTE 'ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS min_order_audit_logs_action_check';
    EXECUTE 'ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS chk_min_order_audit_action';
    EXECUTE 'ALTER TABLE min_order_audit_logs ADD CONSTRAINT chk_min_order_audit_action CHECK (action IN (''set_global'', ''set_override'', ''clear_override'', ''set_enabled'', ''set_scope_mode'', ''set_exempt'', ''set_targeted'', ''bulk_exempt'', ''bulk_targeted'', ''bulk_clear''))';
  END IF;
EXCEPTION WHEN duplicate_object OR undefined_object THEN
  NULL;
END
$$;

-- 70. نظام إدارة الخزائن والعهد والتحويلات المالية المتكامل (v33 - آمن وقابل لإعادة التنفيذ)
CREATE SEQUENCE IF NOT EXISTS seq_treasury_account_code START 1;
CREATE SEQUENCE IF NOT EXISTS seq_treasury_transfer_no START 1;
CREATE SEQUENCE IF NOT EXISTS seq_custody_entry_no START 1;
CREATE SEQUENCE IF NOT EXISTS seq_custody_expense_no START 1;
CREATE SEQUENCE IF NOT EXISTS seq_custody_settlement_no START 1;
CREATE SEQUENCE IF NOT EXISTS seq_treasury_reconciliation_no START 1;

-- توسيع جدول الخزائن والحسابات البنكية مع الحفاظ الكامل على نوع type ('cashbox' | 'bank')
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS type VARCHAR(16) NOT NULL DEFAULT 'cashbox';
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS account_code VARCHAR(64);
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS subtype VARCHAR(32) NOT NULL DEFAULT 'main_cashbox';
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS account_number VARCHAR(128) DEFAULT '';
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64);
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS representative_id VARCHAR(64);
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS employee_id VARCHAR(64);
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS responsible_user_id VARCHAR(64);
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS responsible_user_name TEXT DEFAULT '';
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'active';
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS allowed_user_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT '';
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_system BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_account_code_unique ON cashboxes(account_code);
CREATE INDEX IF NOT EXISTS idx_cashboxes_subtype_status ON cashboxes(subtype, status);
CREATE INDEX IF NOT EXISTS idx_cashboxes_rep ON cashboxes(representative_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_rep_personal_unique ON cashboxes(representative_id) WHERE subtype = 'rep_cashbox' AND representative_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_emp_personal_unique ON cashboxes(employee_id) WHERE subtype = 'employee_cashbox' AND employee_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cashboxes_employee ON cashboxes(employee_id);
CREATE INDEX IF NOT EXISTS idx_cashboxes_branch ON cashboxes(branch_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_single_primary ON cashboxes(is_primary) WHERE is_primary = TRUE;

-- تحويل حساب "أموال بالطريق" القديم إن وجد إلى خزنة عادية قابلة للإدارة دون حذف أي سجل أو رصيد تاريخي
UPDATE cashboxes
SET is_system = FALSE,
    subtype = CASE WHEN subtype = 'in_transit' THEN 'sub_cashbox' ELSE subtype END
WHERE id = 'cb-in-transit' AND (COALESCE(is_system, FALSE) = TRUE OR subtype = 'in_transit');

-- جدول التحويلات المالية المستقلة (يغطي الأنواع السبعة + دورة الحياة الكاملة)
CREATE TABLE IF NOT EXISTS treasury_transfers (
  id VARCHAR(64) PRIMARY KEY,
  transfer_number VARCHAR(64) UNIQUE NOT NULL,
  client_uuid VARCHAR(128) UNIQUE,
  idempotency_key VARCHAR(128) UNIQUE,
  transfer_type VARCHAR(32) NOT NULL CHECK (transfer_type IN (
    'cashbox_to_cashbox',
    'cashbox_to_bank',
    'bank_to_cashbox',
    'custody_handover',
    'custody_return',
    'rep_to_rep',
    'branch_to_branch'
  )),
  source_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  source_cashbox_name TEXT NOT NULL DEFAULT '',
  target_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  target_cashbox_name TEXT NOT NULL DEFAULT '',
  source_rep_id VARCHAR(64),
  source_rep_name TEXT DEFAULT '',
  target_rep_id VARCHAR(64),
  target_rep_name TEXT DEFAULT '',
  branch_from_id VARCHAR(64),
  branch_to_id VARCHAR(64),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  fee_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (fee_amount >= 0),
  in_transit_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (in_transit_amount >= 0),
  transfer_date DATE NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft',
    'pending_send',
    'sent',
    'pending_receipt',
    'completed',
    'rejected',
    'cancelled'
  )),
  executed_by_user_id VARCHAR(64),
  executed_by_name TEXT NOT NULL DEFAULT '',
  receiver_user_id VARCHAR(64),
  receiver_name TEXT DEFAULT '',
  approved_by_user_id VARCHAR(64),
  approved_by_name TEXT DEFAULT '',
  sent_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ,
  rejected_by_user_id VARCHAR(64),
  rejected_by_name TEXT DEFAULT '',
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT DEFAULT '',
  cancelled_by_user_id VARCHAR(64),
  cancelled_by_name TEXT DEFAULT '',
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT DEFAULT '',
  reversal_of_transfer_id VARCHAR(64),
  is_reversal BOOLEAN NOT NULL DEFAULT FALSE,
  affects_pnl BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT DEFAULT '',
  attachment_name TEXT DEFAULT '',
  attachment_data_ref TEXT DEFAULT '',
  audit_trail JSONB NOT NULL DEFAULT '[]'::jsonb,
  origin_device_id VARCHAR(64),
  sync_status VARCHAR(24) NOT NULL DEFAULT 'synced',
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_treasury_transfers_status ON treasury_transfers(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_treasury_transfers_type ON treasury_transfers(transfer_type, transfer_date DESC);
CREATE INDEX IF NOT EXISTS idx_treasury_transfers_source ON treasury_transfers(source_cashbox_id);
CREATE INDEX IF NOT EXISTS idx_treasury_transfers_target ON treasury_transfers(target_cashbox_id);
CREATE INDEX IF NOT EXISTS idx_treasury_transfers_source_rep ON treasury_transfers(source_rep_id);
CREATE INDEX IF NOT EXISTS idx_treasury_transfers_target_rep ON treasury_transfers(target_rep_id);
CREATE INDEX IF NOT EXISTS idx_treasury_transfers_date ON treasury_transfers(transfer_date DESC);

-- دفتر القيود المحاسبية المزدوجة للخزائن والعهد (Double-Entry Treasury Ledger)
CREATE TABLE IF NOT EXISTS treasury_ledger_entries (
  id VARCHAR(64) PRIMARY KEY,
  entry_number VARCHAR(64) NOT NULL,
  journal_group_id VARCHAR(64) NOT NULL,
  source_key VARCHAR(160) UNIQUE,
  cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  cashbox_name TEXT NOT NULL DEFAULT '',
  debit NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (debit >= 0),
  credit NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (credit >= 0),
  balance_after NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  entry_type VARCHAR(48) NOT NULL,
  affects_pnl BOOLEAN NOT NULL DEFAULT FALSE,
  related_doc_type VARCHAR(48) DEFAULT '',
  related_doc_id VARCHAR(64) DEFAULT '',
  related_doc_number VARCHAR(64) DEFAULT '',
  representative_id VARCHAR(64),
  is_reversal BOOLEAN NOT NULL DEFAULT FALSE,
  reversal_of_entry_id VARCHAR(64),
  description TEXT NOT NULL DEFAULT '',
  created_by_user_id VARCHAR(64),
  created_by_name TEXT NOT NULL DEFAULT '',
  entry_date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_treasury_ledger_cashbox ON treasury_ledger_entries(cashbox_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_treasury_ledger_journal ON treasury_ledger_entries(journal_group_id);
CREATE INDEX IF NOT EXISTS idx_treasury_ledger_doc ON treasury_ledger_entries(related_doc_type, related_doc_id);
CREATE INDEX IF NOT EXISTS idx_treasury_ledger_date ON treasury_ledger_entries(entry_date DESC);

-- دفتر حركات العهد المالية للمندوبين (كشف حساب العهدة المعتمد بدون تكرار)
CREATE TABLE IF NOT EXISTS rep_custody_ledger (
  id VARCHAR(64) PRIMARY KEY,
  entry_number VARCHAR(64) UNIQUE NOT NULL,
  source_key VARCHAR(160) UNIQUE,
  client_uuid VARCHAR(128) UNIQUE,
  representative_id VARCHAR(64) NOT NULL,
  representative_name TEXT NOT NULL DEFAULT '',
  custody_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  entry_type VARCHAR(40) NOT NULL CHECK (entry_type IN (
    'opening_balance',
    'handover_in',
    'collection_in',
    'transfer_in',
    'deposit_out',
    'transfer_out',
    'expense_out',
    'settlement_in',
    'settlement_out',
    'return_out',
    'reversal'
  )),
  direction VARCHAR(8) NOT NULL CHECK (direction IN ('in', 'out')),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount >= 0),
  balance_after NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  status VARCHAR(24) NOT NULL DEFAULT 'posted',
  affects_pnl BOOLEAN NOT NULL DEFAULT FALSE,
  related_transfer_id VARCHAR(64),
  related_transfer_number VARCHAR(64) DEFAULT '',
  related_invoice_id VARCHAR(64),
  related_invoice_number VARCHAR(64) DEFAULT '',
  related_customer_id VARCHAR(64),
  related_customer_name TEXT DEFAULT '',
  related_expense_id VARCHAR(64),
  related_settlement_id VARCHAR(64),
  entry_date DATE NOT NULL,
  notes TEXT DEFAULT '',
  created_by_user_id VARCHAR(64),
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_rep ON rep_custody_ledger(representative_id, entry_date, created_at);
CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_cashbox ON rep_custody_ledger(custody_cashbox_id);
CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_type ON rep_custody_ledger(entry_type, status);

-- مصروفات من عهدة المندوب (معلقة حتى الاعتماد الإداري)
CREATE TABLE IF NOT EXISTS rep_custody_expenses (
  id VARCHAR(64) PRIMARY KEY,
  expense_number VARCHAR(64) UNIQUE NOT NULL,
  client_uuid VARCHAR(128) UNIQUE,
  idempotency_key VARCHAR(128) UNIQUE,
  representative_id VARCHAR(64) NOT NULL,
  representative_name TEXT NOT NULL DEFAULT '',
  custody_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  category TEXT NOT NULL DEFAULT 'مصروف ميداني',
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  expense_date DATE NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  attachment_name TEXT DEFAULT '',
  attachment_data_ref TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  linked_expense_income_id VARCHAR(64),
  requested_by_user_id VARCHAR(64),
  requested_by_name TEXT NOT NULL DEFAULT '',
  reviewed_by_user_id VARCHAR(64),
  reviewed_by_name TEXT DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rep_custody_expenses_rep ON rep_custody_expenses(representative_id, status);
CREATE INDEX IF NOT EXISTS idx_rep_custody_expenses_status ON rep_custody_expenses(status, created_at DESC);

-- تسويات ومرتجعات العهد المالية (مرتبطة بالمستند الأصلي، معلقة حتى الاعتماد)
CREATE TABLE IF NOT EXISTS rep_custody_settlements (
  id VARCHAR(64) PRIMARY KEY,
  settlement_number VARCHAR(64) UNIQUE NOT NULL,
  client_uuid VARCHAR(128) UNIQUE,
  idempotency_key VARCHAR(128) UNIQUE,
  representative_id VARCHAR(64) NOT NULL,
  representative_name TEXT NOT NULL DEFAULT '',
  custody_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  counterparty_cashbox_id VARCHAR(64),
  settlement_type VARCHAR(24) NOT NULL CHECK (settlement_type IN ('return_to_cashbox', 'adjustment_in', 'adjustment_out', 'shortage_settlement')),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  settlement_date DATE NOT NULL,
  related_doc_type VARCHAR(48) DEFAULT '',
  related_doc_id VARCHAR(64) DEFAULT '',
  related_doc_number VARCHAR(64) DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  notes TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by_user_id VARCHAR(64),
  requested_by_name TEXT NOT NULL DEFAULT '',
  reviewed_by_user_id VARCHAR(64),
  reviewed_by_name TEXT DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rep_custody_settlements_rep ON rep_custody_settlements(representative_id, status);
CREATE INDEX IF NOT EXISTS idx_rep_custody_settlements_status ON rep_custody_settlements(status, created_at DESC);

-- الجرد والمطابقة الدورية للخزائن (تسجيل فروقات بدون تعديل مباشر للرصيد)
CREATE TABLE IF NOT EXISTS treasury_reconciliations (
  id VARCHAR(64) PRIMARY KEY,
  reconciliation_number VARCHAR(64) UNIQUE NOT NULL,
  cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  cashbox_name TEXT NOT NULL DEFAULT '',
  book_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  physical_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  variance_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  variance_type VARCHAR(16) NOT NULL CHECK (variance_type IN ('matched', 'surplus', 'shortage')),
  reconciliation_date DATE NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'reviewed', 'resolved')),
  notes TEXT DEFAULT '',
  counted_by_user_id VARCHAR(64),
  counted_by_name TEXT NOT NULL DEFAULT '',
  reviewed_by_user_id VARCHAR(64),
  reviewed_by_name TEXT DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_treasury_recon_cashbox ON treasury_reconciliations(cashbox_id, reconciliation_date DESC);
CREATE INDEX IF NOT EXISTS idx_treasury_recon_status ON treasury_reconciliations(status);

-- =========================================================================
-- Unified Transfer Order Ledger & Customer-Order Bidirectional Links (Nullable, Non-Destructive)
-- Zero speculative backfilling for legacy records; original rep_item_transfers.id is the canonical reference.
-- =========================================================================
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_orders_linked_rep_transfer ON customer_item_orders(linked_rep_transfer_id);

ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS linked_customer_order_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS linked_customer_order_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_rep_item_transfers_customer_order ON rep_item_transfers(linked_customer_order_id);

ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_invoice_payments_rep_transfer ON invoice_payments(linked_rep_transfer_id);

ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_invoice_returns_rep_transfer ON invoice_returns(linked_rep_transfer_id);

ALTER TABLE sales_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE sales_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_sales_return_reqs_rep_transfer ON sales_return_requests(linked_rep_transfer_id);

ALTER TABLE purchase_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE purchase_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_purchase_return_reqs_rep_transfer ON purchase_return_requests(linked_rep_transfer_id);

ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_fin_tx_rep_transfer ON financial_transactions(linked_rep_transfer_id);

ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_expenses_incomes_rep_transfer ON expenses_incomes(linked_rep_transfer_id);

ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_rep_transfers_rep_transfer ON rep_transfers(linked_rep_transfer_id);

ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_rep_custody_ops_rep_transfer ON rep_custody_operations(linked_rep_transfer_id);

ALTER TABLE rep_custody_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE rep_custody_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_rep_custody_ret_reqs_rep_transfer ON rep_custody_return_requests(linked_rep_transfer_id);

ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_order_adv_pay_rep_transfer ON order_advance_payments(linked_rep_transfer_id);

ALTER TABLE treasury_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE treasury_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_treasury_transfers_rep_transfer ON treasury_transfers(linked_rep_transfer_id);

ALTER TABLE rep_custody_ledger ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE rep_custody_ledger ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_rep_transfer ON rep_custody_ledger(linked_rep_transfer_id);

ALTER TABLE rep_custody_expenses ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE rep_custody_expenses ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_rep_custody_expenses_rep_transfer ON rep_custody_expenses(linked_rep_transfer_id);

ALTER TABLE rep_custody_settlements ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE rep_custody_settlements ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_rep_custody_settlements_rep_transfer ON rep_custody_settlements(linked_rep_transfer_id);

-- 51. تطوير نظام أوامر التحويل وتسوية عهدة المندوب (Transfer Orders & Rep Custody Settlement)
CREATE SEQUENCE IF NOT EXISTS seq_transfer_goods_invoice_no START 1;
CREATE SEQUENCE IF NOT EXISTS seq_transfer_fin_voucher_no START 1;
CREATE SEQUENCE IF NOT EXISTS seq_rep_settlement_batch_no START 1;

ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS lifecycle_status VARCHAR(16) NOT NULL DEFAULT 'draft';
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS goods_transfer_invoice_number VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS financial_voucher_number VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS goods_total_value NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS attached_cash_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS attached_cash_transfer_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS attached_cash_transfer_number VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS cashbox_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS cashbox_name TEXT DEFAULT '';
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settlement_batch_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settlement_batch_number VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settled_by TEXT;
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settled_by_user_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ;
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settlement_summary JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS idx_rep_item_transfers_lifecycle ON rep_item_transfers(lifecycle_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rep_item_transfers_settlement ON rep_item_transfers(settlement_batch_id);

ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS reference_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS line_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00;

CREATE TABLE IF NOT EXISTS rep_settlement_batches (
  id VARCHAR(64) PRIMARY KEY,
  batch_number VARCHAR(64) UNIQUE NOT NULL,
  idempotency_key VARCHAR(128) UNIQUE NOT NULL,
  representative_id VARCHAR(64) NOT NULL REFERENCES representatives(id) ON DELETE RESTRICT,
  representative_name TEXT NOT NULL DEFAULT '',
  transfer_order_id VARCHAR(64),
  transfer_order_number VARCHAR(64),
  sender_user_id VARCHAR(64) NOT NULL,
  sender_name TEXT NOT NULL DEFAULT '',
  lifecycle_status VARCHAR(24) NOT NULL DEFAULT 'sent' CHECK (lifecycle_status IN ('draft', 'sent', 'received', 'settled', 'rejected')),
  total_sales_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total_purchases_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total_collections_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total_returns_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total_expenses_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total_transfers_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  goods_value_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  attached_cash_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  cash_owed_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  net_settlement_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  cash_settled_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  main_cashbox_id VARCHAR(64),
  main_cashbox_name TEXT DEFAULT '',
  operations_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  operation_keys JSONB NOT NULL DEFAULT '[]'::jsonb,
  remaining_goods_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  rep_copy_retained BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT DEFAULT '',
  settlement_notes TEXT DEFAULT '',
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  received_by_user_id VARCHAR(64),
  received_by_name TEXT DEFAULT '',
  received_at TIMESTAMPTZ,
  settled_by_user_id VARCHAR(64),
  settled_by_name TEXT DEFAULT '',
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rep_settlement_batches_rep ON rep_settlement_batches(representative_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rep_settlement_batches_transfer ON rep_settlement_batches(transfer_order_id);
CREATE INDEX IF NOT EXISTS idx_rep_settlement_batches_status ON rep_settlement_batches(lifecycle_status, created_at DESC);

-- Scheduled Collection System (تحصيل مجدول / جدول السداد) — idempotent upgrades preserving all existing rows
ALTER TABLE customers ADD COLUMN IF NOT EXISTS scheduled_collection_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE installments ADD COLUMN IF NOT EXISTS interval_type VARCHAR(24) NOT NULL DEFAULT 'weekly';
ALTER TABLE installments ADD COLUMN IF NOT EXISTS interval_days INT NOT NULL DEFAULT 7;
ALTER TABLE installments ADD COLUMN IF NOT EXISTS start_date DATE;
ALTER TABLE installments ADD COLUMN IF NOT EXISTS audit_log JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE installments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS idx_installments_customer_id ON installments(customer_id);
CREATE INDEX IF NOT EXISTS idx_installments_status ON installments(status);

-- Persistent Customer Shopping Carts with Server-Side Revisioning & Tombstones (non-destructive)
CREATE TABLE IF NOT EXISTS customer_carts (
  customer_id VARCHAR(64) PRIMARY KEY,
  items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT NOT NULL DEFAULT '',
  revision BIGINT NOT NULL DEFAULT 0,
  last_mutation_id VARCHAR(128) NOT NULL DEFAULT '',
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_customer_carts_updated_at ON customer_carts(updated_at DESC);

 THEN
    RAISE EXCEPTION 'رقم الهاتف يجب أن يتكون من 11 رقمًا ويبدأ بـ 01'
      USING ERRCODE = '23514', CONSTRAINT = 'users_egyptian_mobile_format';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('tejarty-user-phone:' || normalized, 0));
  IF EXISTS (
    SELECT 1 FROM users u
    WHERE u.normalized_phone = normalized
      AND u.id <> NEW.id
      AND COALESCE(u.normalized_phone, '') <> ''
  ) THEN
    RAISE EXCEPTION 'رقم الهاتف مسجل مسبقًا لحساب آخر'
      USING ERRCODE = '23505', CONSTRAINT = 'users_normalized_phone_unique';
  END IF;
  NEW.normalized_phone := normalized;
  RETURN NEW;
END;
$tejarty_phone_guard$;

DROP TRIGGER IF EXISTS trg_tejarty_guard_user_phone ON users;
CREATE TRIGGER trg_tejarty_guard_user_phone
BEFORE INSERT OR UPDATE OF phone, normalized_phone ON users
FOR EACH ROW EXECUTE FUNCTION tejarty_guard_user_phone();


-- Composite indexes for enterprise report & ledger queries
CREATE INDEX IF NOT EXISTS idx_invoices_wh_date ON invoices(warehouse_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_cust_date ON invoices(customer_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_cust_type_status_date ON invoices(customer_id, type, status, date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_supp_date ON invoices(supplier_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_cashbox_date ON invoices(cashbox_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_number ON invoices(invoice_number);
CREATE INDEX IF NOT EXISTS idx_invoices_date_type ON invoices(date DESC, type);
CREATE INDEX IF NOT EXISTS idx_invoices_rep_date ON invoices(representative_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_created_by_uid ON invoices(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_invoice_payments_created_by_uid ON invoice_payments(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_invoice_returns_date_wh ON invoice_returns(date DESC, warehouse_id);
CREATE INDEX IF NOT EXISTS idx_invoice_returns_party_date ON invoice_returns(party_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_invoice_returns_created_by_uid ON invoice_returns(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_fin_tx_date_type ON financial_transactions(date DESC, type);
CREATE INDEX IF NOT EXISTS idx_fin_tx_cashbox_date ON financial_transactions(cashbox_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_fin_tx_created_by_uid ON financial_transactions(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_expenses_incomes_date_type ON expenses_incomes(date DESC, type);
CREATE INDEX IF NOT EXISTS idx_expenses_incomes_created_by_uid ON expenses_incomes(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_prod_date ON stock_movements(product_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_created_by_uid ON stock_movements(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_rep_custody_created_by_uid ON rep_custody_operations(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_order_adv_created_by_uid ON order_advance_payments(created_by_user_id);

-- 45. قفل التهيئة الذرية للمدير الأول (Atomic First-Admin Bootstrap Singleton Lock)
CREATE TABLE IF NOT EXISTS system_bootstrap_lock (
  id VARCHAR(32) PRIMARY KEY,
  admin_user_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 46. طلبات مرتجع المشتريات من المناديب (Purchase Return Requests - Pending Admin Approval)
CREATE TABLE IF NOT EXISTS purchase_return_requests (
  id VARCHAR(64) PRIMARY KEY,
  request_number VARCHAR(64) UNIQUE NOT NULL,
  date DATE NOT NULL,
  original_invoice_id VARCHAR(64) NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  original_invoice_number VARCHAR(64) NOT NULL,
  supplier_id VARCHAR(64) NOT NULL,
  supplier_name TEXT NOT NULL DEFAULT '',
  warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  warehouse_name TEXT NOT NULL DEFAULT '',
  representative_id VARCHAR(64),
  representative_name TEXT DEFAULT '',
  requested_by_user_id VARCHAR(64) NOT NULL,
  requested_by_name TEXT NOT NULL,
  grand_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  refund_type VARCHAR(16) NOT NULL DEFAULT 'credit',
  cashbox_id VARCHAR(64),
  reason TEXT NOT NULL,
  notes TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  reviewed_by_user_id VARCHAR(64),
  reviewed_by_name TEXT DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT DEFAULT '',
  approved_return_id VARCHAR(64),
  approved_return_number VARCHAR(64),
  idempotency_key VARCHAR(128) UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS purchase_return_request_items (
  id VARCHAR(64) PRIMARY KEY,
  request_id VARCHAR(64) NOT NULL REFERENCES purchase_return_requests(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  unit VARCHAR(32) NOT NULL,
  unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  quantity NUMERIC(12, 3) NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total NUMERIC(14, 2) NOT NULL DEFAULT 0.00
);

CREATE INDEX IF NOT EXISTS idx_pr_req_status ON purchase_return_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pr_req_rep ON purchase_return_requests(representative_id);
CREATE INDEX IF NOT EXISTS idx_pr_req_user ON purchase_return_requests(requested_by_user_id);
CREATE INDEX IF NOT EXISTS idx_pr_req_inv ON purchase_return_requests(original_invoice_id);
CREATE INDEX IF NOT EXISTS idx_pr_req_items_req ON purchase_return_request_items(request_id);

-- 47. طلبات مرتجع المبيعات من المناديب (Sales Return Requests - Pending Treasury/Admin Approval)
CREATE TABLE IF NOT EXISTS sales_return_requests (
  id VARCHAR(64) PRIMARY KEY,
  request_number VARCHAR(64) UNIQUE NOT NULL,
  date DATE NOT NULL,
  original_invoice_id VARCHAR(64) NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  original_invoice_number VARCHAR(64) NOT NULL,
  customer_id VARCHAR(64) NOT NULL,
  customer_name TEXT NOT NULL DEFAULT '',
  warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  warehouse_name TEXT NOT NULL DEFAULT '',
  representative_id VARCHAR(64),
  representative_name TEXT DEFAULT '',
  requested_by_user_id VARCHAR(64) NOT NULL,
  requested_by_name TEXT NOT NULL,
  grand_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  refund_type VARCHAR(16) NOT NULL DEFAULT 'cash',
  cashbox_id VARCHAR(64),
  reason TEXT NOT NULL,
  notes TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  reviewed_by_user_id VARCHAR(64),
  reviewed_by_name TEXT DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT DEFAULT '',
  approved_return_id VARCHAR(64),
  approved_return_number VARCHAR(64),
  idempotency_key VARCHAR(128) UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sales_return_request_items (
  id VARCHAR(64) PRIMARY KEY,
  request_id VARCHAR(64) NOT NULL REFERENCES sales_return_requests(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  unit VARCHAR(32) NOT NULL,
  unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  quantity NUMERIC(12, 3) NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total NUMERIC(14, 2) NOT NULL DEFAULT 0.00
);

CREATE INDEX IF NOT EXISTS idx_sr_req_status ON sales_return_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sr_req_rep ON sales_return_requests(representative_id);
CREATE INDEX IF NOT EXISTS idx_sr_req_user ON sales_return_requests(requested_by_user_id);
CREATE INDEX IF NOT EXISTS idx_sr_req_inv ON sales_return_requests(original_invoice_id);
CREATE INDEX IF NOT EXISTS idx_sr_req_items_req ON sales_return_request_items(request_id);

-- 48. الهوية الأساسية الموحدة للأشخاص والجهات (Unified Person & Entity Identities)
CREATE TABLE IF NOT EXISTS identities (
  id VARCHAR(64) PRIMARY KEY,
  identity_type VARCHAR(24) NOT NULL DEFAULT 'person' CHECK (identity_type IN ('person', 'organization')),
  full_name TEXT NOT NULL,
  primary_phone VARCHAR(32) DEFAULT '',
  normalized_phone VARCHAR(32) DEFAULT '',
  secondary_phone VARCHAR(32) DEFAULT '',
  national_id VARCHAR(64) DEFAULT '',
  commercial_reg VARCHAR(64) DEFAULT '',
  address TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'active',
  notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS identity_roles (
  id VARCHAR(64) PRIMARY KEY,
  identity_id VARCHAR(64) NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  role_key VARCHAR(32) NOT NULL,
  linked_record_type VARCHAR(32) NOT NULL CHECK (linked_record_type IN ('user', 'employee', 'representative', 'customer', 'supplier')),
  linked_record_id VARCHAR(64) NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(24) NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(linked_record_type, linked_record_id),
  UNIQUE(identity_id, role_key)
);

CREATE TABLE IF NOT EXISTS identity_conflicts (
  id VARCHAR(64) PRIMARY KEY,
  conflict_type VARCHAR(64) NOT NULL,
  severity VARCHAR(24) NOT NULL DEFAULT 'warning',
  identifier_key VARCHAR(128) DEFAULT '',
  candidate_records JSONB NOT NULL DEFAULT '[]'::jsonb,
  status VARCHAR(24) NOT NULL DEFAULT 'pending_review',
  resolution_notes TEXT DEFAULT '',
  resolved_by VARCHAR(64),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64);
ALTER TABLE users ADD COLUMN IF NOT EXISTS employee_id VARCHAR(64);
ALTER TABLE users ADD COLUMN IF NOT EXISTS active_role VARCHAR(32);
ALTER TABLE users ADD COLUMN IF NOT EXISTS additional_roles JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE employees ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS user_id VARCHAR(64);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT '';

ALTER TABLE customers ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64);
ALTER TABLE representatives ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64);

ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS identity_id VARCHAR(64);
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS user_id VARCHAR(64);
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS normalized_phone VARCHAR(32) DEFAULT '';

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS collection_location VARCHAR(24);

ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_identity_id VARCHAR(64);
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_employee_id VARCHAR(64);
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS acting_role VARCHAR(32);

CREATE INDEX IF NOT EXISTS idx_identities_norm_phone ON identities(normalized_phone);
CREATE INDEX IF NOT EXISTS idx_identities_national_id ON identities(national_id);
CREATE INDEX IF NOT EXISTS idx_identity_roles_identity ON identity_roles(identity_id);
CREATE INDEX IF NOT EXISTS idx_identity_conflicts_status ON identity_conflicts(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_users_identity ON users(identity_id);
CREATE INDEX IF NOT EXISTS idx_users_employee ON users(employee_id);
CREATE INDEX IF NOT EXISTS idx_employees_identity ON employees(identity_id);
CREATE INDEX IF NOT EXISTS idx_employees_norm_phone ON employees(normalized_phone);
CREATE INDEX IF NOT EXISTS idx_customers_identity ON customers(identity_id);
CREATE INDEX IF NOT EXISTS idx_reps_identity ON representatives(identity_id);
CREATE INDEX IF NOT EXISTS idx_suppliers_identity ON suppliers(identity_id);
CREATE INDEX IF NOT EXISTS idx_suppliers_norm_phone ON suppliers(normalized_phone);

-- 49. دفعات إرسال واستلام المندوبين الرسمية (Official Rep Send & Admin Receive Dispatch Batches)
CREATE SEQUENCE IF NOT EXISTS seq_sync_dispatch_no START 1;

CREATE TABLE IF NOT EXISTS sync_dispatch_batches (
  id VARCHAR(64) PRIMARY KEY,
  batch_number VARCHAR(64) UNIQUE NOT NULL,
  client_batch_uuid VARCHAR(128) UNIQUE NOT NULL,
  idempotency_key VARCHAR(128) UNIQUE NOT NULL,
  device_id VARCHAR(64),
  sender_user_id VARCHAR(64) NOT NULL,
  sender_name TEXT NOT NULL,
  representative_id VARCHAR(64),
  representative_name TEXT DEFAULT '',
  recipient_user_id VARCHAR(64) NOT NULL,
  recipient_name TEXT NOT NULL,
  recipient_role VARCHAR(32) DEFAULT '',
  send_status VARCHAR(48) NOT NULL DEFAULT 'تم الإرسال',
  receipt_status VARCHAR(48) NOT NULL DEFAULT 'في انتظار الاستلام',
  sales_count INT NOT NULL DEFAULT 0,
  purchases_count INT NOT NULL DEFAULT 0,
  returns_count INT NOT NULL DEFAULT 0,
  collections_count INT NOT NULL DEFAULT 0,
  orders_count INT NOT NULL DEFAULT 0,
  customers_count INT NOT NULL DEFAULT 0,
  custody_ops_count INT NOT NULL DEFAULT 0,
  total_sales_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total_cash_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  operation_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  operations_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  doc_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT DEFAULT '',
  receipt_notes TEXT DEFAULT '',
  error_message TEXT DEFAULT '',
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  received_by_user_id VARCHAR(64),
  received_by_name TEXT DEFAULT '',
  received_at TIMESTAMPTZ,
  received_device_id VARCHAR(64),
  discrepancy_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  rejection_reason TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE sync_dispatch_batches ADD COLUMN IF NOT EXISTS received_device_id VARCHAR(64);
ALTER TABLE sync_dispatch_batches ADD COLUMN IF NOT EXISTS discrepancy_details JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE sync_dispatch_batches ADD COLUMN IF NOT EXISTS rejection_reason TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_sync_dispatch_sender ON sync_dispatch_batches(sender_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_dispatch_rep ON sync_dispatch_batches(representative_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_dispatch_recipient ON sync_dispatch_batches(recipient_user_id, receipt_status);
CREATE INDEX IF NOT EXISTS idx_sync_dispatch_status ON sync_dispatch_batches(receipt_status, created_at DESC);

-- 50. فرض التكامل العلائقي 1:1 بين المستخدمين والموظفين (Strict 1:1 Users <-> Employees DB Constraints)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = current_schema()
      AND tablename = 'users'
      AND indexname = 'idx_users_employee_id_unique'
  ) AND NOT EXISTS (
    SELECT 1
    FROM users
    WHERE employee_id IS NOT NULL
    GROUP BY employee_id
    HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX idx_users_employee_id_unique ON users(employee_id);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = current_schema()
      AND tablename = 'employees'
      AND indexname = 'idx_employees_user_id_unique'
  ) AND NOT EXISTS (
    SELECT 1
    FROM employees
    WHERE user_id IS NOT NULL
    GROUP BY user_id
    HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX idx_employees_user_id_unique ON employees(user_id);
  END IF;
END
$$;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'users'
      AND constraint_name = 'fk_users_employee_id'
  ) AND NOT EXISTS (
    SELECT 1
    FROM users u
    LEFT JOIN employees e ON e.id = u.employee_id
    WHERE u.employee_id IS NOT NULL
      AND e.id IS NULL
  ) THEN
    ALTER TABLE users ADD CONSTRAINT fk_users_employee_id FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL;
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'employees'
      AND constraint_name = 'fk_employees_user_id'
  ) AND NOT EXISTS (
    SELECT 1
    FROM employees e
    LEFT JOIN users u ON u.id = e.user_id
    WHERE e.user_id IS NOT NULL
      AND u.id IS NULL
  ) THEN
    ALTER TABLE employees ADD CONSTRAINT fk_employees_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
END
$$;

-- 51. حالة الإرسال والاستلام لكل مستخدم (Per-User Manual Send & Receive Status Tracking)
CREATE TABLE IF NOT EXISTS user_sync_states (
  user_id VARCHAR(64) PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_send_at TIMESTAMPTZ,
  last_send_status VARCHAR(32) DEFAULT 'never',
  last_send_count INT NOT NULL DEFAULT 0,
  last_send_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_receive_at TIMESTAMPTZ,
  last_receive_status VARCHAR(32) DEFAULT 'never',
  last_receive_count INT NOT NULL DEFAULT 0,
  last_receive_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 52. طلبات إرجاع بضاعة العهدة من المناديب ومراجعة الاستلام الفعلي والاعتماد (Rep Custody Return Requests)
CREATE TABLE IF NOT EXISTS rep_custody_return_requests (
  id VARCHAR(64) PRIMARY KEY,
  request_number VARCHAR(64) UNIQUE NOT NULL,
  date DATE NOT NULL,
  representative_id VARCHAR(64) NOT NULL REFERENCES representatives(id) ON DELETE RESTRICT,
  representative_name TEXT NOT NULL,
  van_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  van_warehouse_name TEXT NOT NULL DEFAULT '',
  target_warehouse_id VARCHAR(64) NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  target_warehouse_name TEXT NOT NULL DEFAULT '',
  requested_by_user_id VARCHAR(64) NOT NULL,
  requested_by_name TEXT NOT NULL,
  notes TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'partially_approved', 'approved', 'rejected', 'cancelled')),
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_by_user_id VARCHAR(64),
  reviewed_by_name TEXT DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT DEFAULT '',
  review_notes TEXT DEFAULT '',
  idempotency_key VARCHAR(128) UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rep_custody_return_request_items (
  id VARCHAR(64) PRIMARY KEY,
  request_id VARCHAR(64) NOT NULL REFERENCES rep_custody_return_requests(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  barcode VARCHAR(64) DEFAULT '',
  unit VARCHAR(32) NOT NULL,
  unit_factor NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  requested_qty NUMERIC(12, 3) NOT NULL CHECK (requested_qty > 0),
  actual_received_qty NUMERIC(12, 3),
  approved_qty NUMERIC(12, 3),
  rejected_qty NUMERIC(12, 3),
  remaining_custody_qty NUMERIC(12, 3),
  notes TEXT DEFAULT ''
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS class1 TEXT DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS class2 TEXT DEFAULT '';
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_by TEXT;
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ;
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS duration_ms INT;
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmed_by_user_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS confirmation_notes TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_rcr_req_status ON rep_custody_return_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rcr_req_rep ON rep_custody_return_requests(representative_id);
CREATE INDEX IF NOT EXISTS idx_rcr_req_items_req ON rep_custody_return_request_items(request_id);

-- 53. المجموعات والأقسام التسويقية الهرمية غير المحدودة العمق (Marketing Collections Tree)
CREATE TABLE IF NOT EXISTS marketing_collections (
  id VARCHAR(64) PRIMARY KEY,
  parent_id VARCHAR(64),
  name TEXT NOT NULL,
  slug TEXT DEFAULT '',
  description TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by VARCHAR(64),
  updated_by VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 54. ربط المنتجات بالمجموعات والأقسام بدون تكرار المنتج في قاعدة البيانات (Marketing Collection Products)
CREATE TABLE IF NOT EXISTS marketing_collection_products (
  id VARCHAR(64) PRIMARY KEY,
  collection_id VARCHAR(64) NOT NULL REFERENCES marketing_collections(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (collection_id, product_id)
);

-- 55. العروض التسويقية المتكاملة (Marketing Offers)
CREATE TABLE IF NOT EXISTS marketing_offers (
  id VARCHAR(64) PRIMARY KEY,
  internal_name TEXT DEFAULT '',
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  offer_type VARCHAR(32) NOT NULL DEFAULT 'single_product',
  badge_text TEXT DEFAULT 'عرض خاص',
  collection_id VARCHAR(64),
  discount_type VARCHAR(24) NOT NULL DEFAULT 'none',
  discount_value NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  offer_price NUMERIC(12, 2),
  apply_to_pricing BOOLEAN NOT NULL DEFAULT FALSE,
  unit VARCHAR(32) DEFAULT '',
  min_quantity NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  buy_qty INT NOT NULL DEFAULT 0,
  get_qty INT NOT NULL DEFAULT 0,
  terms TEXT DEFAULT '',
  allow_stacking BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(24) NOT NULL DEFAULT 'published',
  target_product_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  target_collection_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  target_brand_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  target_customer_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  target_customer_groups JSONB NOT NULL DEFAULT '[]'::jsonb,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_published BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT NOT NULL DEFAULT 0,
  created_by VARCHAR(64),
  updated_by VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ضمان حقول العروض والتسويق عند الترقية من v22 إلى v23/v24
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS internal_name TEXT DEFAULT '';
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'published';
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS min_quantity NUMERIC(12, 3) NOT NULL DEFAULT 1.000;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS buy_qty INT NOT NULL DEFAULT 0;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS get_qty INT NOT NULL DEFAULT 0;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS terms TEXT DEFAULT '';
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS allow_stacking BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_customer_groups JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_brand_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 56. صور العروض المتعددة مع الترتيب (Marketing Offer Images)
CREATE TABLE IF NOT EXISTS marketing_offer_images (
  id VARCHAR(64) PRIMARY KEY,
  offer_id VARCHAR(64) NOT NULL REFERENCES marketing_offers(id) ON DELETE CASCADE,
  image_url TEXT NOT NULL,
  alt_text TEXT DEFAULT '',
  sort_order INT NOT NULL DEFAULT 0,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 57. البانرات الإعلانية المرتبطة بالعروض والأقسام والمنتجات (Marketing Banners)
CREATE TABLE IF NOT EXISTS marketing_banners (
  id VARCHAR(64) PRIMARY KEY,
  offer_id VARCHAR(64),
  title TEXT DEFAULT '',
  subtitle TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  target_type VARCHAR(32) NOT NULL DEFAULT 'none',
  target_id VARCHAR(64) DEFAULT '',
  target_label TEXT DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_static BOOLEAN NOT NULL DEFAULT FALSE,
  duration_ms INT NOT NULL DEFAULT 4500,
  sort_order INT NOT NULL DEFAULT 0,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  created_by VARCHAR(64),
  updated_by VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE marketing_collections ADD COLUMN IF NOT EXISTS parent_id VARCHAR(64);
ALTER TABLE marketing_collections ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;
ALTER TABLE marketing_collections ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_mkt_collections_parent ON marketing_collections(parent_id, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_mkt_col_prods_col ON marketing_collection_products(collection_id, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_mkt_col_prods_prod ON marketing_collection_products(product_id);
CREATE INDEX IF NOT EXISTS idx_mkt_offers_active ON marketing_offers(is_active, is_published, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_mkt_offer_images_offer ON marketing_offer_images(offer_id, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_mkt_banners_active ON marketing_banners(is_active, sort_order ASC);

-- 58. الشركات والعلامات التجارية (Marketing Brands / Companies)
CREATE TABLE IF NOT EXISTS marketing_brands (
  id VARCHAR(64) PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT UNIQUE NOT NULL,
  slug TEXT DEFAULT '',
  description TEXT DEFAULT '',
  logo_url TEXT DEFAULT '',
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by VARCHAR(64),
  updated_by VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 59. ربط الشركات بالأقسام التسويقية (Marketing Section <-> Brands)
CREATE TABLE IF NOT EXISTS marketing_section_brands (
  id VARCHAR(64) PRIMARY KEY,
  collection_id VARCHAR(64) NOT NULL REFERENCES marketing_collections(id) ON DELETE CASCADE,
  brand_id VARCHAR(64) NOT NULL REFERENCES marketing_brands(id) ON DELETE CASCADE,
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (collection_id, brand_id)
);

-- 60. طلبات توفير الأصناف غير المتوفرة (Stock Availability Requests / اطلب نوفرهالك)
CREATE TABLE IF NOT EXISTS stock_availability_requests (
  id VARCHAR(64) PRIMARY KEY,
  request_number VARCHAR(64) UNIQUE NOT NULL,
  customer_id VARCHAR(64) NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone VARCHAR(32) DEFAULT '',
  user_id VARCHAR(64),
  product_id VARCHAR(64) NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  product_code VARCHAR(64) DEFAULT '',
  product_name TEXT NOT NULL DEFAULT '',
  product_unit VARCHAR(32) DEFAULT '',
  requested_qty NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
  notes TEXT DEFAULT '',
  stock_at_request NUMERIC(12, 3) NOT NULL DEFAULT 0.000,
  min_stock_at_request NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  status VARCHAR(32) NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'waiting_restock', 'back_in_stock', 'reviewed', 'customer_notified', 'closed', 'cancelled')),
  status_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  became_available_at TIMESTAMPTZ,
  reviewed_by_user_id VARCHAR(64),
  reviewed_by_name TEXT DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  notified_customer_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  idempotency_key VARCHAR(128) UNIQUE,
  origin_device_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 61. إشعارات الإدارة المستمرة في قاعدة البيانات (Persistent Admin Notifications)
CREATE TABLE IF NOT EXISTS admin_notifications (
  id VARCHAR(64) PRIMARY KEY,
  type VARCHAR(48) NOT NULL DEFAULT 'product_back_in_stock',
  title TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  entity_type VARCHAR(48) DEFAULT '',
  entity_id VARCHAR(64) DEFAULT '',
  dedup_key VARCHAR(160),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_by_user_id VARCHAR(64),
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ضمان الأعمدة والربط المرجعي للشركات والعلامات التجارية قبل الفهارس والقيود
ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64);
ALTER TABLE products ADD COLUMN IF NOT EXISTS brand TEXT DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS reorder_level NUMERIC(12, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_brand_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_customer_groups JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS normalized_name TEXT DEFAULT '';
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS slug TEXT DEFAULT '';
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS description TEXT DEFAULT '';
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS logo_url TEXT DEFAULT '';
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE marketing_brands ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS collection_id VARCHAR(64);
ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64);
ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;
ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE marketing_section_brands ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS request_number VARCHAR(64);
ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS product_id VARCHAR(64);
ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS customer_id VARCHAR(64);
ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS requested_qty NUMERIC(12, 3) NOT NULL DEFAULT 1.000;
ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS status VARCHAR(32) NOT NULL DEFAULT 'new';
ALTER TABLE stock_availability_requests ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS type VARCHAR(48) NOT NULL DEFAULT 'product_back_in_stock';
ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS title TEXT DEFAULT '';
ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS entity_id VARCHAR(64) DEFAULT '';
ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS dedup_key VARCHAR(160);
ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS is_read BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE
  has_orphan_brand BOOLEAN := FALSE;
  has_blank_brand BOOLEAN := FALSE;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'products'
      AND column_name = 'brand_id'
  ) THEN
    EXECUTE 'ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64)';
  END IF;

  EXECUTE 'SELECT EXISTS (SELECT 1 FROM products WHERE brand_id IS NOT NULL AND BTRIM(brand_id) = '''')' INTO has_blank_brand;
  IF COALESCE(has_blank_brand, FALSE) THEN
    EXECUTE 'UPDATE products SET brand_id = NULL WHERE brand_id IS NOT NULL AND BTRIM(brand_id) = ''''';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'products'
      AND constraint_name = 'fk_products_brand_id'
  ) THEN
    EXECUTE 'SELECT EXISTS (
      SELECT 1
      FROM products p
      LEFT JOIN marketing_brands b ON b.id = p.brand_id
      WHERE p.brand_id IS NOT NULL
        AND BTRIM(p.brand_id) <> ''''
        AND b.id IS NULL
    )' INTO has_orphan_brand;
    IF NOT COALESCE(has_orphan_brand, FALSE) THEN
      EXECUTE 'ALTER TABLE products ADD CONSTRAINT fk_products_brand_id FOREIGN KEY (brand_id) REFERENCES marketing_brands(id) ON DELETE SET NULL';
    END IF;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_products_brand ON products(brand_id);
CREATE INDEX IF NOT EXISTS idx_mkt_brands_active ON marketing_brands(is_active, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_mkt_sec_brands_col ON marketing_section_brands(collection_id, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_mkt_sec_brands_brand ON marketing_section_brands(brand_id);
CREATE INDEX IF NOT EXISTS idx_stock_avail_req_prod ON stock_availability_requests(product_id, status);
CREATE INDEX IF NOT EXISTS idx_stock_avail_req_cust ON stock_availability_requests(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_notif_read ON admin_notifications(is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_notif_dedup ON admin_notifications(dedup_key);

-- 62. دفعات استيراد البيانات من Excel وسجل التراجع (Excel Import Batches)
CREATE TABLE IF NOT EXISTS import_batches (
  id VARCHAR(64) PRIMARY KEY,
  entity_type VARCHAR(24) NOT NULL CHECK (entity_type IN ('customers', 'suppliers', 'products')),
  source_program VARCHAR(64) NOT NULL DEFAULT 'excel',
  file_name TEXT NOT NULL DEFAULT '',
  sheet_name TEXT NOT NULL DEFAULT '',
  duplicate_mode VARCHAR(24) NOT NULL DEFAULT 'skip',
  allow_update_balances_and_stock BOOLEAN NOT NULL DEFAULT FALSE,
  default_warehouse_id VARCHAR(64),
  total_rows INT NOT NULL DEFAULT 0,
  created_count INT NOT NULL DEFAULT 0,
  updated_count INT NOT NULL DEFAULT 0,
  skipped_count INT NOT NULL DEFAULT 0,
  error_count INT NOT NULL DEFAULT 0,
  status VARCHAR(32) NOT NULL DEFAULT 'committed' CHECK (status IN ('committed', 'rolled_back', 'partially_rolled_back')),
  mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
  record_ops JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key VARCHAR(128),
  created_by_user_id VARCHAR(64),
  created_by_name TEXT NOT NULL DEFAULT '',
  rolled_back_by_user_id VARCHAR(64),
  rolled_back_by_name TEXT DEFAULT '',
  rolled_back_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_import_batches_entity ON import_batches(entity_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_import_batches_idem ON import_batches(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_customers_import_batch ON customers(import_batch_id);
CREATE INDEX IF NOT EXISTS idx_suppliers_import_batch ON suppliers(import_batch_id);

-- 63. قوالب ربط أعمدة Excel المحفوظة (Saved Excel Column Mapping Presets)
CREATE TABLE IF NOT EXISTS import_mapping_presets (
  id VARCHAR(64) PRIMARY KEY,
  name TEXT NOT NULL,
  entity_type VARCHAR(24) NOT NULL CHECK (entity_type IN ('customers', 'suppliers', 'products')),
  source_program VARCHAR(64) NOT NULL DEFAULT 'custom',
  mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
  options JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id VARCHAR(64),
  created_by_name TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_import_presets_entity ON import_mapping_presets(entity_type, updated_at DESC);

-- 64. قنوات البيع (الجملة والتجزئة) والباقات والهدايا المجانية وتتبع استهلاك العروض (v27)
ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_selling_price NUMERIC(14, 2);
ALTER TABLE products ADD COLUMN IF NOT EXISTS retail_selling_price NUMERIC(14, 2);
ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_visible BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS retail_visible BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_featured BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE product_units ADD COLUMN IF NOT EXISTS wholesale_selling_price NUMERIC(14, 2);
ALTER TABLE product_units ADD COLUMN IF NOT EXISTS retail_selling_price NUMERIC(14, 2);

ALTER TABLE customers ADD COLUMN IF NOT EXISTS default_sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale';

ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS sale_channel VARCHAR(16) NOT NULL DEFAULT 'both';
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS conflict_policy VARCHAR(24) NOT NULL DEFAULT 'highest_discount';
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS min_cart_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS bundle_items JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS allow_repeat BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS max_repeats_per_invoice INT NOT NULL DEFAULT 1;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS max_total_uses INT;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS max_uses_per_customer INT;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS usage_count INT NOT NULL DEFAULT 0;
ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS priority INT NOT NULL DEFAULT 0;

ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS placement VARCHAR(24) NOT NULL DEFAULT 'hero';
ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS badge_text TEXT DEFAULT '';
ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS cta_text TEXT DEFAULT '';
ALTER TABLE marketing_banners ADD COLUMN IF NOT EXISTS accent_theme VARCHAR(32) DEFAULT '';

ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale';
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS subtotal_before_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS offer_discount_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS cart_offer_id VARCHAR(64);
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS cart_offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS applied_offer_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS applied_offers_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS regular_unit_price NUMERIC(14, 2);
ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS applied_offer_id VARCHAR(64);
ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS is_free_gift BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE customer_item_order_items ADD COLUMN IF NOT EXISTS gift_source_offer_id VARCHAR(64);

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS offer_discount_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cart_offer_id VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cart_offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS applied_offer_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS applied_offers_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS regular_unit_price NUMERIC(14, 2);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS offer_discount NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS applied_offer_id VARCHAR(64);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS is_free_gift BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS gift_source_offer_id VARCHAR(64);

CREATE TABLE IF NOT EXISTS offer_redemptions (
  id VARCHAR(64) PRIMARY KEY,
  offer_id VARCHAR(64) NOT NULL,
  customer_id VARCHAR(64) NOT NULL,
  order_id VARCHAR(64),
  invoice_id VARCHAR(64),
  discount_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  free_gift_cost NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  sale_channel VARCHAR(16) NOT NULL DEFAULT 'wholesale',
  status VARCHAR(24) NOT NULL DEFAULT 'reserved',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_offer_redemptions_offer ON offer_redemptions(offer_id, status);
CREATE INDEX IF NOT EXISTS idx_offer_redemptions_customer ON offer_redemptions(offer_id, customer_id, status);
CREATE INDEX IF NOT EXISTS idx_offer_redemptions_order ON offer_redemptions(order_id);
CREATE INDEX IF NOT EXISTS idx_offer_redemptions_invoice ON offer_redemptions(invoice_id);

-- 65. الصور المستقلة والترتيب اليدوي للأقسام الرئيسية والمجموعات (v28)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'product_groups' AND column_name = 'image'
  ) THEN
    EXECUTE 'ALTER TABLE product_groups ADD COLUMN IF NOT EXISTS image TEXT;';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'product_groups' AND column_name = 'sort_order'
  ) THEN
    EXECUTE 'ALTER TABLE product_groups ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'product_categories' AND column_name = 'image'
  ) THEN
    EXECUTE 'ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS image TEXT;';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'product_categories' AND column_name = 'sort_order'
  ) THEN
    EXECUTE 'ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'product_categories' AND column_name = 'updated_at'
  ) THEN
    EXECUTE 'ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();';
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_product_groups_sort_order ON product_groups(sort_order, created_at);
CREATE INDEX IF NOT EXISTS idx_product_categories_group_sort ON product_categories(group_id, sort_order, created_at);

-- 66. خطوط السير وسجل نقل العملاء وحالة تفعيل الحساب وبيانات خدمة العملاء (v29)
ALTER TABLE products ADD COLUMN IF NOT EXISTS show_in_wholesale BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE products ADD COLUMN IF NOT EXISTS show_in_retail BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS customer_service_phone VARCHAR(64) NOT NULL DEFAULT '';
ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS customer_service_whatsapp VARCHAR(64) NOT NULL DEFAULT '';
ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS customer_service_message TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS sales_routes (
  id VARCHAR(64) PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  visible_on_registration BOOLEAN NOT NULL DEFAULT TRUE,
  representative_id VARCHAR(64),
  representative_name TEXT NOT NULL DEFAULT '',
  created_by_user_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS customer_route_history (
  id VARCHAR(64) PRIMARY KEY,
  customer_id VARCHAR(64) NOT NULL,
  from_route_id VARCHAR(64),
  from_route_name TEXT NOT NULL DEFAULT '',
  to_route_id VARCHAR(64),
  to_route_name TEXT NOT NULL DEFAULT '',
  changed_by_user_id VARCHAR(64),
  changed_by_name TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE customers ADD COLUMN IF NOT EXISTS account_status VARCHAR(32) NOT NULL DEFAULT 'active';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS proposed_route_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS sales_route_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS national_id VARCHAR(64) DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS activation_notes TEXT DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_by_user_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_sales_routes_status ON sales_routes(status, visible_on_registration);
CREATE INDEX IF NOT EXISTS idx_sales_routes_rep ON sales_routes(representative_id);
CREATE INDEX IF NOT EXISTS idx_customer_route_history_cust ON customer_route_history(customer_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_route_history_to_route ON customer_route_history(to_route_id);
CREATE INDEX IF NOT EXISTS idx_customers_sales_route ON customers(sales_route_id);
CREATE INDEX IF NOT EXISTS idx_customers_proposed_route ON customers(proposed_route_id);
CREATE INDEX IF NOT EXISTS idx_customers_account_status ON customers(account_status);

DO $$
BEGIN
  UPDATE customers
  SET account_status = 'active'
  WHERE account_status IS NULL OR BTRIM(account_status) = '';

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema()
      AND tablename = 'sales_routes'
      AND indexname = 'idx_sales_routes_name_lower_unique'
  ) AND NOT EXISTS (
    SELECT 1 FROM sales_routes
    GROUP BY LOWER(BTRIM(name))
    HAVING COUNT(*) > 1
  ) THEN
    EXECUTE 'CREATE UNIQUE INDEX idx_sales_routes_name_lower_unique ON sales_routes (LOWER(name))';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'sales_routes'
      AND constraint_name = 'fk_sales_routes_rep_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM sales_routes sr
    LEFT JOIN representatives r ON r.id = sr.representative_id
    WHERE sr.representative_id IS NOT NULL AND BTRIM(sr.representative_id) <> '' AND r.id IS NULL
  ) THEN
    EXECUTE 'ALTER TABLE sales_routes ADD CONSTRAINT fk_sales_routes_rep_id FOREIGN KEY (representative_id) REFERENCES representatives(id) ON DELETE SET NULL';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'customer_route_history'
      AND constraint_name = 'fk_customer_route_history_customer_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM customer_route_history h
    LEFT JOIN customers c ON c.id = h.customer_id
    WHERE c.id IS NULL
  ) THEN
    EXECUTE 'ALTER TABLE customer_route_history ADD CONSTRAINT fk_customer_route_history_customer_id FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'customer_route_history'
      AND constraint_name = 'fk_customer_route_history_from_route_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM customer_route_history h
    LEFT JOIN sales_routes sr ON sr.id = h.from_route_id
    WHERE h.from_route_id IS NOT NULL AND BTRIM(h.from_route_id) <> '' AND sr.id IS NULL
  ) THEN
    EXECUTE 'ALTER TABLE customer_route_history ADD CONSTRAINT fk_customer_route_history_from_route_id FOREIGN KEY (from_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'customer_route_history'
      AND constraint_name = 'fk_customer_route_history_to_route_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM customer_route_history h
    LEFT JOIN sales_routes sr ON sr.id = h.to_route_id
    WHERE h.to_route_id IS NOT NULL AND BTRIM(h.to_route_id) <> '' AND sr.id IS NULL
  ) THEN
    EXECUTE 'ALTER TABLE customer_route_history ADD CONSTRAINT fk_customer_route_history_to_route_id FOREIGN KEY (to_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'customers'
      AND constraint_name = 'fk_customers_sales_route_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM customers c
    LEFT JOIN sales_routes sr ON sr.id = c.sales_route_id
    WHERE c.sales_route_id IS NOT NULL AND BTRIM(c.sales_route_id) <> '' AND sr.id IS NULL
  ) THEN
    EXECUTE 'ALTER TABLE customers ADD CONSTRAINT fk_customers_sales_route_id FOREIGN KEY (sales_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'customers'
      AND constraint_name = 'fk_customers_proposed_route_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM customers c
    LEFT JOIN sales_routes sr ON sr.id = c.proposed_route_id
    WHERE c.proposed_route_id IS NOT NULL AND BTRIM(c.proposed_route_id) <> '' AND sr.id IS NULL
  ) THEN
    EXECUTE 'ALTER TABLE customers ADD CONSTRAINT fk_customers_proposed_route_id FOREIGN KEY (proposed_route_id) REFERENCES sales_routes(id) ON DELETE SET NULL';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'customers'
      AND constraint_name = 'chk_customers_account_status'
  ) AND NOT EXISTS (
    SELECT 1 FROM customers
    WHERE account_status NOT IN ('pending_review', 'pending_activation', 'active', 'suspended', 'rejected')
  ) THEN
    EXECUTE 'ALTER TABLE customers ADD CONSTRAINT chk_customers_account_status CHECK (account_status IN (''pending_review'', ''pending_activation'', ''active'', ''suspended'', ''rejected''))';
  END IF;
END
$$;

-- 67. نظام الحد الأدنى لقيمة طلبات العملاء والاستثناءات الفردية وسجل التعديلات (v30)
CREATE TABLE IF NOT EXISTS store_order_settings (
  id VARCHAR(64) PRIMARY KEY,
  default_min_order_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (default_min_order_amount >= 0),
  updated_by_user_id VARCHAR(64),
  updated_by_name TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO store_order_settings (id, default_min_order_amount, updated_by_name)
VALUES ('default', 0.00, 'system')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS customer_min_order_overrides (
  id VARCHAR(64) PRIMARY KEY,
  customer_id VARCHAR(64) NOT NULL UNIQUE,
  min_order_amount NUMERIC(14, 2) NOT NULL CHECK (min_order_amount >= 0),
  notes TEXT NOT NULL DEFAULT '',
  updated_by_user_id VARCHAR(64),
  updated_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_min_order_overrides_updated_at
  ON customer_min_order_overrides(updated_at DESC);

CREATE TABLE IF NOT EXISTS min_order_audit_logs (
  id VARCHAR(64) PRIMARY KEY,
  scope VARCHAR(24) NOT NULL CHECK (scope IN ('global', 'customer_override', 'bulk_override')),
  customer_id VARCHAR(64),
  customer_name TEXT NOT NULL DEFAULT '',
  action VARCHAR(32) NOT NULL CONSTRAINT chk_min_order_audit_action CHECK (action IN ('set_global', 'set_override', 'clear_override', 'set_enabled', 'set_scope_mode', 'set_exempt', 'set_targeted', 'bulk_exempt', 'bulk_targeted', 'bulk_clear')),
  old_amount NUMERIC(14, 2),
  new_amount NUMERIC(14, 2),
  changed_by_user_id VARCHAR(64),
  changed_by_name TEXT NOT NULL DEFAULT '',
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_min_order_audit_changed_at
  ON min_order_audit_logs(changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_min_order_audit_customer
  ON min_order_audit_logs(customer_id, changed_at DESC);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'customer_min_order_overrides'
      AND constraint_name = 'fk_customer_min_order_overrides_customer_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM customer_min_order_overrides o
    LEFT JOIN customers c ON c.id = o.customer_id
    WHERE c.id IS NULL
  ) THEN
    EXECUTE 'ALTER TABLE customer_min_order_overrides ADD CONSTRAINT fk_customer_min_order_overrides_customer_id FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE';
  END IF;
END
$$;

-- 68. نظام تسجيل وتفعيل العملاء والإشعارات المركزية وتسجيل أجهزة Push (v31 - آمن وقابل لإعادة التنفيذ)
ALTER TABLE customers ADD COLUMN IF NOT EXISTS contact_request_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_contact_requested_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS rejection_reason TEXT DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS rejected_by_user_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_by_user_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS account_status VARCHAR(32) NOT NULL DEFAULT 'active';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_customers_account_status_created_at
  ON customers(account_status, created_at DESC);

CREATE TABLE IF NOT EXISTS customer_activation_logs (
  id VARCHAR(64) PRIMARY KEY,
  customer_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64),
  action VARCHAR(32) NOT NULL CHECK (action IN ('registered', 'contact_requested', 'activated', 'rejected', 'suspended', 'reactivated')),
  previous_status VARCHAR(32),
  new_status VARCHAR(32),
  reason TEXT DEFAULT '',
  actor_user_id VARCHAR(64),
  actor_name TEXT DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_activation_logs_customer
  ON customer_activation_logs(customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS customer_contact_requests (
  id VARCHAR(64) PRIMARY KEY,
  customer_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64),
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone VARCHAR(64) DEFAULT '',
  channel VARCHAR(32) NOT NULL DEFAULT 'in_app',
  message TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'handled', 'dismissed')),
  handled_by_user_id VARCHAR(64),
  handled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_contact_requests_customer
  ON customer_contact_requests(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_contact_requests_status
  ON customer_contact_requests(status, created_at DESC);

CREATE TABLE IF NOT EXISTS user_notifications (
  id VARCHAR(64) PRIMARY KEY,
  recipient_user_id VARCHAR(64),
  recipient_customer_id VARCHAR(64),
  recipient_role VARCHAR(32) NOT NULL DEFAULT 'customer',
  type VARCHAR(64) NOT NULL,
  severity VARCHAR(16) NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  entity_type VARCHAR(48) DEFAULT '',
  entity_id VARCHAR(64) DEFAULT '',
  action_route VARCHAR(64) DEFAULT '',
  dedup_key VARCHAR(180) UNIQUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  push_status VARCHAR(32) NOT NULL DEFAULT 'pending',
  push_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_notifications_recipient
  ON user_notifications(recipient_user_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_notifications_customer
  ON user_notifications(recipient_customer_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_notifications_role
  ON user_notifications(recipient_role, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS push_devices (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  role VARCHAR(32) NOT NULL DEFAULT 'customer',
  device_id VARCHAR(128) NOT NULL,
  platform VARCHAR(24) NOT NULL DEFAULT 'web' CHECK (platform IN ('android', 'ios', 'web', 'windows')),
  push_provider VARCHAR(24) NOT NULL DEFAULT 'fcm' CHECK (push_provider IN ('fcm', 'webpush', 'local')),
  push_token TEXT NOT NULL,
  device_name TEXT DEFAULT '',
  app_version VARCHAR(40) DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, device_id, platform)
);

CREATE INDEX IF NOT EXISTS idx_push_devices_user_active
  ON push_devices(user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_push_devices_role_active
  ON push_devices(role, is_active);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id VARCHAR(64) PRIMARY KEY,
  notification_id VARCHAR(64) NOT NULL,
  recipient_user_id VARCHAR(64),
  device_id VARCHAR(128) DEFAULT '',
  channel VARCHAR(32) NOT NULL CHECK (channel IN ('in_app_sse', 'push_fcm', 'push_web', 'push_local')),
  status VARCHAR(32) NOT NULL CHECK (status IN ('queued', 'sent', 'skipped_not_configured', 'skipped_no_devices', 'failed')),
  error_message TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_notif
  ON notification_deliveries(notification_id, created_at DESC);

-- v31: Geographic Hierarchy & Automatic Sales Route Binding
CREATE TABLE IF NOT EXISTS geo_governorates (
  id VARCHAR(64) PRIMARY KEY,
  code VARCHAR(64) UNIQUE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS geo_cities (
  id VARCHAR(64) PRIMARY KEY,
  governorate_id VARCHAR(64) NOT NULL REFERENCES geo_governorates(id),
  name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS geo_neighborhoods (
  id VARCHAR(64) PRIMARY KEY,
  city_id VARCHAR(64) NOT NULL REFERENCES geo_cities(id),
  governorate_id VARCHAR(64) NOT NULL REFERENCES geo_governorates(id),
  name TEXT NOT NULL,
  is_custom BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sales_route_neighborhoods (
  id VARCHAR(64) PRIMARY KEY,
  route_id VARCHAR(64) NOT NULL REFERENCES sales_routes(id) ON DELETE CASCADE,
  governorate_id VARCHAR(64) NOT NULL,
  city_id VARCHAR(64) NOT NULL,
  neighborhood_id VARCHAR(64) NOT NULL,
  neighborhood_name TEXT NOT NULL DEFAULT '',
  is_active_binding BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS governorate_id VARCHAR(64);
ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS governorate_name TEXT NOT NULL DEFAULT '';
ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS city_id VARCHAR(64);
ALTER TABLE sales_routes ADD COLUMN IF NOT EXISTS city_name TEXT NOT NULL DEFAULT '';

ALTER TABLE customers ADD COLUMN IF NOT EXISTS governorate_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS city_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS neighborhood_id VARCHAR(64);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS neighborhood_name TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS route_assignment_status VARCHAR(32) NOT NULL DEFAULT 'unassigned';

ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS sales_route_id VARCHAR(64);
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS sales_route_name TEXT NOT NULL DEFAULT '';

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sales_route_id VARCHAR(64);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sales_route_name TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_geo_cities_gov ON geo_cities(governorate_id, is_active);
CREATE INDEX IF NOT EXISTS idx_geo_neighborhoods_city ON geo_neighborhoods(city_id, is_active);
CREATE INDEX IF NOT EXISTS idx_geo_neighborhoods_gov ON geo_neighborhoods(governorate_id);
CREATE INDEX IF NOT EXISTS idx_srn_route ON sales_route_neighborhoods(route_id);
CREATE INDEX IF NOT EXISTS idx_srn_geo_lookup ON sales_route_neighborhoods(governorate_id, city_id, neighborhood_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_route_neighborhood
  ON sales_route_neighborhoods(governorate_id, city_id, neighborhood_id)
  WHERE is_active_binding = TRUE;
CREATE INDEX IF NOT EXISTS idx_sales_routes_geo ON sales_routes(governorate_id, city_id);
CREATE INDEX IF NOT EXISTS idx_customers_geo_ids ON customers(governorate_id, city_id, neighborhood_id);
CREATE INDEX IF NOT EXISTS idx_orders_sales_route ON customer_item_orders(sales_route_id);
CREATE INDEX IF NOT EXISTS idx_invoices_sales_route ON invoices(sales_route_id);

-- 69. تطوير نظام الحد الأدنى للطلب: التفعيل/التعطيل وطرق تحديد العملاء والإعفاء والتخصيص الفردي (v32 - آمن وقابل لإعادة التنفيذ)
ALTER TABLE store_order_settings ADD COLUMN IF NOT EXISTS is_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE store_order_settings ADD COLUMN IF NOT EXISTS scope_mode VARCHAR(32) NOT NULL DEFAULT 'all';

-- The business policy is customer-specific only; preserve overrides while retiring any legacy global threshold.
UPDATE store_order_settings SET default_min_order_amount = 0, is_enabled = TRUE, scope_mode = 'selected_only' WHERE id = 'default';

ALTER TABLE customer_min_order_overrides ADD COLUMN IF NOT EXISTS is_exempt BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE customer_min_order_overrides ADD COLUMN IF NOT EXISTS is_targeted BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE customer_min_order_overrides ALTER COLUMN min_order_amount DROP NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_schema = current_schema()
      AND table_name = 'store_order_settings'
      AND constraint_name = 'chk_store_order_settings_scope_mode'
  ) THEN
    NULL;
  ELSE
    EXECUTE 'ALTER TABLE store_order_settings ADD CONSTRAINT chk_store_order_settings_scope_mode CHECK (scope_mode IN (''all'', ''selected_only'', ''all_except_excluded''))';
  END IF;
EXCEPTION WHEN duplicate_object THEN
  NULL;
END
$$;

DO $$
DECLARE
  r RECORD;
  has_valid_check BOOLEAN := FALSE;
BEGIN
  FOR r IN
    SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS def
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = current_schema()
      AND t.relname = 'min_order_audit_logs'
      AND c.contype = 'c'
  LOOP
    IF r.def ILIKE '%action%' THEN
      IF r.name = 'chk_min_order_audit_action'
        AND r.def ILIKE '%set_enabled%'
        AND r.def ILIKE '%set_scope_mode%'
        AND r.def ILIKE '%set_exempt%'
        AND r.def ILIKE '%bulk_clear%'
      THEN
        has_valid_check := TRUE;
      ELSE
        EXECUTE format('ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS %I', r.name);
      END IF;
    END IF;
  END LOOP;

  IF NOT has_valid_check THEN
    EXECUTE 'ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS min_order_audit_logs_action_check';
    EXECUTE 'ALTER TABLE min_order_audit_logs DROP CONSTRAINT IF EXISTS chk_min_order_audit_action';
    EXECUTE 'ALTER TABLE min_order_audit_logs ADD CONSTRAINT chk_min_order_audit_action CHECK (action IN (''set_global'', ''set_override'', ''clear_override'', ''set_enabled'', ''set_scope_mode'', ''set_exempt'', ''set_targeted'', ''bulk_exempt'', ''bulk_targeted'', ''bulk_clear''))';
  END IF;
EXCEPTION WHEN duplicate_object OR undefined_object THEN
  NULL;
END
$$;

-- 70. نظام إدارة الخزائن والعهد والتحويلات المالية المتكامل (v33 - آمن وقابل لإعادة التنفيذ)
CREATE SEQUENCE IF NOT EXISTS seq_treasury_account_code START 1;
CREATE SEQUENCE IF NOT EXISTS seq_treasury_transfer_no START 1;
CREATE SEQUENCE IF NOT EXISTS seq_custody_entry_no START 1;
CREATE SEQUENCE IF NOT EXISTS seq_custody_expense_no START 1;
CREATE SEQUENCE IF NOT EXISTS seq_custody_settlement_no START 1;
CREATE SEQUENCE IF NOT EXISTS seq_treasury_reconciliation_no START 1;

-- توسيع جدول الخزائن والحسابات البنكية مع الحفاظ الكامل على نوع type ('cashbox' | 'bank')
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS type VARCHAR(16) NOT NULL DEFAULT 'cashbox';
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS account_code VARCHAR(64);
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS subtype VARCHAR(32) NOT NULL DEFAULT 'main_cashbox';
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS account_number VARCHAR(128) DEFAULT '';
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS branch_id VARCHAR(64);
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS representative_id VARCHAR(64);
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS employee_id VARCHAR(64);
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS responsible_user_id VARCHAR(64);
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS responsible_user_name TEXT DEFAULT '';
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'active';
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS allowed_user_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT '';
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_system BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE cashboxes ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_account_code_unique ON cashboxes(account_code);
CREATE INDEX IF NOT EXISTS idx_cashboxes_subtype_status ON cashboxes(subtype, status);
CREATE INDEX IF NOT EXISTS idx_cashboxes_rep ON cashboxes(representative_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_rep_personal_unique ON cashboxes(representative_id) WHERE subtype = 'rep_cashbox' AND representative_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_emp_personal_unique ON cashboxes(employee_id) WHERE subtype = 'employee_cashbox' AND employee_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cashboxes_employee ON cashboxes(employee_id);
CREATE INDEX IF NOT EXISTS idx_cashboxes_branch ON cashboxes(branch_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cashboxes_single_primary ON cashboxes(is_primary) WHERE is_primary = TRUE;

-- تحويل حساب "أموال بالطريق" القديم إن وجد إلى خزنة عادية قابلة للإدارة دون حذف أي سجل أو رصيد تاريخي
UPDATE cashboxes
SET is_system = FALSE,
    subtype = CASE WHEN subtype = 'in_transit' THEN 'sub_cashbox' ELSE subtype END
WHERE id = 'cb-in-transit' AND (COALESCE(is_system, FALSE) = TRUE OR subtype = 'in_transit');

-- جدول التحويلات المالية المستقلة (يغطي الأنواع السبعة + دورة الحياة الكاملة)
CREATE TABLE IF NOT EXISTS treasury_transfers (
  id VARCHAR(64) PRIMARY KEY,
  transfer_number VARCHAR(64) UNIQUE NOT NULL,
  client_uuid VARCHAR(128) UNIQUE,
  idempotency_key VARCHAR(128) UNIQUE,
  transfer_type VARCHAR(32) NOT NULL CHECK (transfer_type IN (
    'cashbox_to_cashbox',
    'cashbox_to_bank',
    'bank_to_cashbox',
    'custody_handover',
    'custody_return',
    'rep_to_rep',
    'branch_to_branch'
  )),
  source_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  source_cashbox_name TEXT NOT NULL DEFAULT '',
  target_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  target_cashbox_name TEXT NOT NULL DEFAULT '',
  source_rep_id VARCHAR(64),
  source_rep_name TEXT DEFAULT '',
  target_rep_id VARCHAR(64),
  target_rep_name TEXT DEFAULT '',
  branch_from_id VARCHAR(64),
  branch_to_id VARCHAR(64),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  fee_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (fee_amount >= 0),
  in_transit_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (in_transit_amount >= 0),
  transfer_date DATE NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft',
    'pending_send',
    'sent',
    'pending_receipt',
    'completed',
    'rejected',
    'cancelled'
  )),
  executed_by_user_id VARCHAR(64),
  executed_by_name TEXT NOT NULL DEFAULT '',
  receiver_user_id VARCHAR(64),
  receiver_name TEXT DEFAULT '',
  approved_by_user_id VARCHAR(64),
  approved_by_name TEXT DEFAULT '',
  sent_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ,
  rejected_by_user_id VARCHAR(64),
  rejected_by_name TEXT DEFAULT '',
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT DEFAULT '',
  cancelled_by_user_id VARCHAR(64),
  cancelled_by_name TEXT DEFAULT '',
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT DEFAULT '',
  reversal_of_transfer_id VARCHAR(64),
  is_reversal BOOLEAN NOT NULL DEFAULT FALSE,
  affects_pnl BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT DEFAULT '',
  attachment_name TEXT DEFAULT '',
  attachment_data_ref TEXT DEFAULT '',
  audit_trail JSONB NOT NULL DEFAULT '[]'::jsonb,
  origin_device_id VARCHAR(64),
  sync_status VARCHAR(24) NOT NULL DEFAULT 'synced',
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_treasury_transfers_status ON treasury_transfers(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_treasury_transfers_type ON treasury_transfers(transfer_type, transfer_date DESC);
CREATE INDEX IF NOT EXISTS idx_treasury_transfers_source ON treasury_transfers(source_cashbox_id);
CREATE INDEX IF NOT EXISTS idx_treasury_transfers_target ON treasury_transfers(target_cashbox_id);
CREATE INDEX IF NOT EXISTS idx_treasury_transfers_source_rep ON treasury_transfers(source_rep_id);
CREATE INDEX IF NOT EXISTS idx_treasury_transfers_target_rep ON treasury_transfers(target_rep_id);
CREATE INDEX IF NOT EXISTS idx_treasury_transfers_date ON treasury_transfers(transfer_date DESC);

-- دفتر القيود المحاسبية المزدوجة للخزائن والعهد (Double-Entry Treasury Ledger)
CREATE TABLE IF NOT EXISTS treasury_ledger_entries (
  id VARCHAR(64) PRIMARY KEY,
  entry_number VARCHAR(64) NOT NULL,
  journal_group_id VARCHAR(64) NOT NULL,
  source_key VARCHAR(160) UNIQUE,
  cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  cashbox_name TEXT NOT NULL DEFAULT '',
  debit NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (debit >= 0),
  credit NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (credit >= 0),
  balance_after NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  entry_type VARCHAR(48) NOT NULL,
  affects_pnl BOOLEAN NOT NULL DEFAULT FALSE,
  related_doc_type VARCHAR(48) DEFAULT '',
  related_doc_id VARCHAR(64) DEFAULT '',
  related_doc_number VARCHAR(64) DEFAULT '',
  representative_id VARCHAR(64),
  is_reversal BOOLEAN NOT NULL DEFAULT FALSE,
  reversal_of_entry_id VARCHAR(64),
  description TEXT NOT NULL DEFAULT '',
  created_by_user_id VARCHAR(64),
  created_by_name TEXT NOT NULL DEFAULT '',
  entry_date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_treasury_ledger_cashbox ON treasury_ledger_entries(cashbox_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_treasury_ledger_journal ON treasury_ledger_entries(journal_group_id);
CREATE INDEX IF NOT EXISTS idx_treasury_ledger_doc ON treasury_ledger_entries(related_doc_type, related_doc_id);
CREATE INDEX IF NOT EXISTS idx_treasury_ledger_date ON treasury_ledger_entries(entry_date DESC);

-- دفتر حركات العهد المالية للمندوبين (كشف حساب العهدة المعتمد بدون تكرار)
CREATE TABLE IF NOT EXISTS rep_custody_ledger (
  id VARCHAR(64) PRIMARY KEY,
  entry_number VARCHAR(64) UNIQUE NOT NULL,
  source_key VARCHAR(160) UNIQUE,
  client_uuid VARCHAR(128) UNIQUE,
  representative_id VARCHAR(64) NOT NULL,
  representative_name TEXT NOT NULL DEFAULT '',
  custody_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  entry_type VARCHAR(40) NOT NULL CHECK (entry_type IN (
    'opening_balance',
    'handover_in',
    'collection_in',
    'transfer_in',
    'deposit_out',
    'transfer_out',
    'expense_out',
    'settlement_in',
    'settlement_out',
    'return_out',
    'reversal'
  )),
  direction VARCHAR(8) NOT NULL CHECK (direction IN ('in', 'out')),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount >= 0),
  balance_after NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  status VARCHAR(24) NOT NULL DEFAULT 'posted',
  affects_pnl BOOLEAN NOT NULL DEFAULT FALSE,
  related_transfer_id VARCHAR(64),
  related_transfer_number VARCHAR(64) DEFAULT '',
  related_invoice_id VARCHAR(64),
  related_invoice_number VARCHAR(64) DEFAULT '',
  related_customer_id VARCHAR(64),
  related_customer_name TEXT DEFAULT '',
  related_expense_id VARCHAR(64),
  related_settlement_id VARCHAR(64),
  entry_date DATE NOT NULL,
  notes TEXT DEFAULT '',
  created_by_user_id VARCHAR(64),
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_rep ON rep_custody_ledger(representative_id, entry_date, created_at);
CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_cashbox ON rep_custody_ledger(custody_cashbox_id);
CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_type ON rep_custody_ledger(entry_type, status);

-- مصروفات من عهدة المندوب (معلقة حتى الاعتماد الإداري)
CREATE TABLE IF NOT EXISTS rep_custody_expenses (
  id VARCHAR(64) PRIMARY KEY,
  expense_number VARCHAR(64) UNIQUE NOT NULL,
  client_uuid VARCHAR(128) UNIQUE,
  idempotency_key VARCHAR(128) UNIQUE,
  representative_id VARCHAR(64) NOT NULL,
  representative_name TEXT NOT NULL DEFAULT '',
  custody_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  category TEXT NOT NULL DEFAULT 'مصروف ميداني',
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  expense_date DATE NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  attachment_name TEXT DEFAULT '',
  attachment_data_ref TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  linked_expense_income_id VARCHAR(64),
  requested_by_user_id VARCHAR(64),
  requested_by_name TEXT NOT NULL DEFAULT '',
  reviewed_by_user_id VARCHAR(64),
  reviewed_by_name TEXT DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rep_custody_expenses_rep ON rep_custody_expenses(representative_id, status);
CREATE INDEX IF NOT EXISTS idx_rep_custody_expenses_status ON rep_custody_expenses(status, created_at DESC);

-- تسويات ومرتجعات العهد المالية (مرتبطة بالمستند الأصلي، معلقة حتى الاعتماد)
CREATE TABLE IF NOT EXISTS rep_custody_settlements (
  id VARCHAR(64) PRIMARY KEY,
  settlement_number VARCHAR(64) UNIQUE NOT NULL,
  client_uuid VARCHAR(128) UNIQUE,
  idempotency_key VARCHAR(128) UNIQUE,
  representative_id VARCHAR(64) NOT NULL,
  representative_name TEXT NOT NULL DEFAULT '',
  custody_cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  counterparty_cashbox_id VARCHAR(64),
  settlement_type VARCHAR(24) NOT NULL CHECK (settlement_type IN ('return_to_cashbox', 'adjustment_in', 'adjustment_out', 'shortage_settlement')),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  settlement_date DATE NOT NULL,
  related_doc_type VARCHAR(48) DEFAULT '',
  related_doc_id VARCHAR(64) DEFAULT '',
  related_doc_number VARCHAR(64) DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  notes TEXT DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by_user_id VARCHAR(64),
  requested_by_name TEXT NOT NULL DEFAULT '',
  reviewed_by_user_id VARCHAR(64),
  reviewed_by_name TEXT DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  rejection_reason TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rep_custody_settlements_rep ON rep_custody_settlements(representative_id, status);
CREATE INDEX IF NOT EXISTS idx_rep_custody_settlements_status ON rep_custody_settlements(status, created_at DESC);

-- الجرد والمطابقة الدورية للخزائن (تسجيل فروقات بدون تعديل مباشر للرصيد)
CREATE TABLE IF NOT EXISTS treasury_reconciliations (
  id VARCHAR(64) PRIMARY KEY,
  reconciliation_number VARCHAR(64) UNIQUE NOT NULL,
  cashbox_id VARCHAR(64) NOT NULL REFERENCES cashboxes(id) ON DELETE RESTRICT,
  cashbox_name TEXT NOT NULL DEFAULT '',
  book_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  physical_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  variance_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  variance_type VARCHAR(16) NOT NULL CHECK (variance_type IN ('matched', 'surplus', 'shortage')),
  reconciliation_date DATE NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'reviewed', 'resolved')),
  notes TEXT DEFAULT '',
  counted_by_user_id VARCHAR(64),
  counted_by_name TEXT NOT NULL DEFAULT '',
  reviewed_by_user_id VARCHAR(64),
  reviewed_by_name TEXT DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_treasury_recon_cashbox ON treasury_reconciliations(cashbox_id, reconciliation_date DESC);
CREATE INDEX IF NOT EXISTS idx_treasury_recon_status ON treasury_reconciliations(status);

-- =========================================================================
-- Unified Transfer Order Ledger & Customer-Order Bidirectional Links (Nullable, Non-Destructive)
-- Zero speculative backfilling for legacy records; original rep_item_transfers.id is the canonical reference.
-- =========================================================================
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE customer_item_orders ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_orders_linked_rep_transfer ON customer_item_orders(linked_rep_transfer_id);

ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS linked_customer_order_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS linked_customer_order_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_rep_item_transfers_customer_order ON rep_item_transfers(linked_customer_order_id);

ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_invoice_payments_rep_transfer ON invoice_payments(linked_rep_transfer_id);

ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE invoice_returns ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_invoice_returns_rep_transfer ON invoice_returns(linked_rep_transfer_id);

ALTER TABLE sales_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE sales_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_sales_return_reqs_rep_transfer ON sales_return_requests(linked_rep_transfer_id);

ALTER TABLE purchase_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE purchase_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_purchase_return_reqs_rep_transfer ON purchase_return_requests(linked_rep_transfer_id);

ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_fin_tx_rep_transfer ON financial_transactions(linked_rep_transfer_id);

ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE expenses_incomes ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_expenses_incomes_rep_transfer ON expenses_incomes(linked_rep_transfer_id);

ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE rep_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_rep_transfers_rep_transfer ON rep_transfers(linked_rep_transfer_id);

ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE rep_custody_operations ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_rep_custody_ops_rep_transfer ON rep_custody_operations(linked_rep_transfer_id);

ALTER TABLE rep_custody_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE rep_custody_return_requests ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_rep_custody_ret_reqs_rep_transfer ON rep_custody_return_requests(linked_rep_transfer_id);

ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE order_advance_payments ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_order_adv_pay_rep_transfer ON order_advance_payments(linked_rep_transfer_id);

ALTER TABLE treasury_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE treasury_transfers ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_treasury_transfers_rep_transfer ON treasury_transfers(linked_rep_transfer_id);

ALTER TABLE rep_custody_ledger ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE rep_custody_ledger ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_rep_custody_ledger_rep_transfer ON rep_custody_ledger(linked_rep_transfer_id);

ALTER TABLE rep_custody_expenses ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE rep_custody_expenses ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_rep_custody_expenses_rep_transfer ON rep_custody_expenses(linked_rep_transfer_id);

ALTER TABLE rep_custody_settlements ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);
ALTER TABLE rep_custody_settlements ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_rep_custody_settlements_rep_transfer ON rep_custody_settlements(linked_rep_transfer_id);

-- 51. تطوير نظام أوامر التحويل وتسوية عهدة المندوب (Transfer Orders & Rep Custody Settlement)
CREATE SEQUENCE IF NOT EXISTS seq_transfer_goods_invoice_no START 1;
CREATE SEQUENCE IF NOT EXISTS seq_transfer_fin_voucher_no START 1;
CREATE SEQUENCE IF NOT EXISTS seq_rep_settlement_batch_no START 1;

ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS lifecycle_status VARCHAR(16) NOT NULL DEFAULT 'draft';
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS goods_transfer_invoice_number VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS financial_voucher_number VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS goods_total_value NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS attached_cash_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS attached_cash_transfer_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS attached_cash_transfer_number VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS cashbox_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS cashbox_name TEXT DEFAULT '';
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settlement_batch_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settlement_batch_number VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settled_by TEXT;
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settled_by_user_id VARCHAR(64);
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ;
ALTER TABLE rep_item_transfers ADD COLUMN IF NOT EXISTS settlement_summary JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS idx_rep_item_transfers_lifecycle ON rep_item_transfers(lifecycle_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rep_item_transfers_settlement ON rep_item_transfers(settlement_batch_id);

ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS reference_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE rep_item_transfer_items ADD COLUMN IF NOT EXISTS line_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00;

CREATE TABLE IF NOT EXISTS rep_settlement_batches (
  id VARCHAR(64) PRIMARY KEY,
  batch_number VARCHAR(64) UNIQUE NOT NULL,
  idempotency_key VARCHAR(128) UNIQUE NOT NULL,
  representative_id VARCHAR(64) NOT NULL REFERENCES representatives(id) ON DELETE RESTRICT,
  representative_name TEXT NOT NULL DEFAULT '',
  transfer_order_id VARCHAR(64),
  transfer_order_number VARCHAR(64),
  sender_user_id VARCHAR(64) NOT NULL,
  sender_name TEXT NOT NULL DEFAULT '',
  lifecycle_status VARCHAR(24) NOT NULL DEFAULT 'sent' CHECK (lifecycle_status IN ('draft', 'sent', 'received', 'settled', 'rejected')),
  total_sales_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total_purchases_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total_collections_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total_returns_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total_expenses_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  total_transfers_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  goods_value_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  attached_cash_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  cash_owed_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  net_settlement_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  cash_settled_amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
  main_cashbox_id VARCHAR(64),
  main_cashbox_name TEXT DEFAULT '',
  operations_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  operation_keys JSONB NOT NULL DEFAULT '[]'::jsonb,
  remaining_goods_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  rep_copy_retained BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT DEFAULT '',
  settlement_notes TEXT DEFAULT '',
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  received_by_user_id VARCHAR(64),
  received_by_name TEXT DEFAULT '',
  received_at TIMESTAMPTZ,
  settled_by_user_id VARCHAR(64),
  settled_by_name TEXT DEFAULT '',
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rep_settlement_batches_rep ON rep_settlement_batches(representative_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rep_settlement_batches_transfer ON rep_settlement_batches(transfer_order_id);
CREATE INDEX IF NOT EXISTS idx_rep_settlement_batches_status ON rep_settlement_batches(lifecycle_status, created_at DESC);

-- Scheduled Collection System (تحصيل مجدول / جدول السداد) — idempotent upgrades preserving all existing rows
ALTER TABLE customers ADD COLUMN IF NOT EXISTS scheduled_collection_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE installments ADD COLUMN IF NOT EXISTS interval_type VARCHAR(24) NOT NULL DEFAULT 'weekly';
ALTER TABLE installments ADD COLUMN IF NOT EXISTS interval_days INT NOT NULL DEFAULT 7;
ALTER TABLE installments ADD COLUMN IF NOT EXISTS start_date DATE;
ALTER TABLE installments ADD COLUMN IF NOT EXISTS audit_log JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE installments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS idx_installments_customer_id ON installments(customer_id);
CREATE INDEX IF NOT EXISTS idx_installments_status ON installments(status);

-- Persistent Customer Shopping Carts with Server-Side Revisioning & Tombstones (non-destructive)
CREATE TABLE IF NOT EXISTS customer_carts (
  customer_id VARCHAR(64) PRIMARY KEY,
  items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT NOT NULL DEFAULT '',
  revision BIGINT NOT NULL DEFAULT 0,
  last_mutation_id VARCHAR(128) NOT NULL DEFAULT '',
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_customer_carts_updated_at ON customer_carts(updated_at DESC);

