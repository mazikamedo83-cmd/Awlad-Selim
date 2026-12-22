# TEJARTY STORE v3.0.0 — التقرير الشامل للمراجعة الجنائية والإصلاح الجذري

تاريخ المراجعة: `2026-12-22`
بيئة الفحص: حاوية Linux (Node.js v22.24.0 / `pg-mem` / Vite 8.3.0 / TypeScript 7.0.2 / Bun 1.4.5)
ملاحظة حول Git: مجلد `.git` غير متوفر داخل بيئة التشغيل الحالية؛ لم يتم حذف أي ملف أو جدول أو بيانات، وتم الحفاظ على PostgreSQL كمصدر الحقيقة الوحيد في الإنتاج.

---

## 1. ملخص تنفيذي ونطاق الفحص

| البند | القيمة |
|---|---|
| إجمالي ملفات الشيفرة والإعدادات المفحوصة (`src`, `server`, `electron`, `android`, `ios`, `scripts`, `build`, `.github`) | **539 ملفًا** (`src: 133`, `server: 148`, `electron: 15`, `android: 136`, `ios: 82`, `scripts: 16`, `build: 1`, `.github: 8`) |
| إجمالي حزم الاختبارات المنفذة في `server/tests/` | **78 حزمة اختبار** (بما فيها حزمة اختبارات الانحدار الجديدة) |
| إجمالي الأخطاء والمشكلات الحقيقية المكتشفة والمُصلحة | **9 مشكلات جذرية** (2 عالية، 6 متوسطة، 1 منخفضة) |
| مشكلات متبقية تحتاج متابعة خارجية | **4 بنود** (موضحة بالتفصيل في `REMAINING_ISSUES.md`) |
| نتيجة `tsc --noEmit` | **ناجح (0 أخطاء)** |
| نتيجة `npm run build` | **ناجح (0 أخطاء)** |
| نتيجة `scripts/ci-preflight.mjs --require-icons` | **110 PASS \| 1 WARN \| 0 FAIL** |
| نتيجة جميع الاختبارات المتاحة محليًا | **78 / 78 حزمة اختبار ناجحة** |

---

## 2. تصنيف الأخطاء المكتشفة والإصلاحات المنفذة

| # | الخطورة | المجال | الملف والسطر | سبب الخطأ | الإصلاح الجذري المنفذ | الحالة |
|---|---|---|---|---|---|---|
| 1 | **عالية** | أمان الخادم (حماية المفاتيح + تحديد المعدل) | `server/routes/maps.js:14-18, 66-133` | دالة `resolveBrowserMapsApiKey()` كانت ترجع `GOOGLE_MAPS_API_KEY` (المفتاح الخاص بالخادم) عند غياب `VITE_GOOGLE_MAPS_API_KEY` مما يعرّضه لأي زائر عبر `GET /api/maps/config`، كما أن `/geocode` و`/reverse-geocode` كانا بلا تحديد معدل للطلبات. | قصر `resolveBrowserMapsApiKey()` على `VITE_GOOGLE_MAPS_API_KEY` فقط لمنع تسريب المفتاح الخاص، وإضافة محدد معدل لكل عنوان IP (`60` طلبًا كل `5` دقائق) على `/geocode` و`/reverse-geocode` مع الحفاظ على عمل تحديد الموقع أثناء تسجيل العميل. | **تم الإصلاح والتحقق** |
| 2 | **متوسطة** | أمان الطباعة (`XSS` محتمل) | `src/utils/wysiwygPrint.ts:424-442` | دالة `buildStandaloneHtmlFromPreviewElement()` كانت تزيل `<script>` و`.no-print` فقط دون إزالة سمات الأحداث (`on*`) أو وسوم التضمين النشطة أو الروابط غير الآمنة (`javascript:` / `vbscript:` / `data:` لغير الصور). | إضافة تعقيم شامل للنسخة المستنسخة قبل كتابتها في نافذة الطباعة: حذف `iframe`, `object`, `embed`, `applet`، وحذف سمات `on*` و`srcdoc`، وحظر الروابط غير الآمنة مع الإبقاء على `data:image/*;base64` للشعارات وصور المنتجات. | **تم الإصلاح والتحقق** |
| 3 | **متوسطة** | توافق Windows والمهام المجدولة | `scripts/install-windows-server-task.ps1:59-67` | كان السكربت يسجل مهمة `TEJARTY_STORE_Central_Server` دون إيقاف أو إزالة المهمة القديمة `AWLAD_SELIM_Central_Server` إن وُجدت، مما قد يسبب تضاربًا على المنفذ `3000`. | إضافة إيقاف وإزالة آمنة ومتكررة (idempotent) للمهمة القديمة `AWLAD_SELIM_Central_Server` قبل تسجيل المهمة الجديدة، بما يطابق سلوك `build/installer.nsh` دون المساس بأي بيانات أو قاعدة بيانات PostgreSQL. | **تم الإصلاح والتحقق** |
| 4 | **متوسطة** | عدم تطابق اختبار ترحيل PostgreSQL | `server/tests/migratePgVerifyTests.mjs:366-388` | كان الاختبار يتوقع `75` جدولًا بينما توسع المخطط الفعلي في `postgresSchemaSpec.js` إلى `79` جدولًا بعد إضافات المناطق وخطوط السير (`geo_governorates`, `geo_cities`, `geo_neighborhoods`, `sales_route_neighborhoods`) ونظام الحد الأدنى للطلب. | تحديث الاختبار ليتحقق من العدد الفعلي (`79` جدولًا و`21` sequence) مع التحقق الصريح من وجود الجداول الأربعة الجديدة الخاصة بالمناطق وخطوط السير. | **تم الإصلاح والتحقق** |
| 5 | **متوسطة** | تعارض اختبار سياسة المزامنة القديمة | `server/tests/manualSyncOnlyGuardTests.mts:24-45` و`src/context/DataContext.tsx:4558-4559` | كان الاختبار يرفض أي مزامنة تلقائية عامة (سياسة ما قبل v3.0.0)، بينما متطلب الإصدار v3.0.0 يفرض مزامنة البيانات العامة تلقائيًا كل `30` ثانية مع إبقاء الإرسال والاستلام اليدوي بين الفرع والمندوب يدويًا بالكامل. | تحديث الاختبار للتحقق الصارم من السياستين معًا: (أ) عمل المزامنة التفاضلية كل `30` ثانية للبيانات العامة، (ب) حظر تام لأي إرسال/استلام/تسليم عهدة تلقائي. وتحديث التعليق القديم في `DataContext.tsx`. | **تم الإصلاح والتحقق** |
| 6 | **منخفضة** | أصول بناء Windows المولدة | `build/icon.ico`, `build/icon.png` (اختبار `criticalAuditRepairTests.mts:685`) | الملفان مستثنيان من Git (`.gitignore`) ويتم توليدهـما أثناء البناء عبر `npm run electron:icons`، لذا فشل اختبار `criticalAuditRepairTests.mts` في النسخة النظيفة قبل توليد الأيقونات. | تم تشغيل `npm run electron:icons` والتحقق من توليد `build/icon.png` (`514,909` بايت) و`build/icon.ico` (`285,478` بايت) ونجاح الاختبار و`ci-preflight --require-icons`. | **تم الإصلاح والتحقق** |
| 7 | **عالية** | عزل بيانات العملاء | `server/routes/invoices.js:73-76` | مسار `GET /api/invoices/my` كان يستدعي `getCustomerStatementData` دون تمرير `actor: req.auth.user` مما يعطّل شرط `hideCashboxMeta` ويكشف حقل `cashboxId` الداخلي في المرتجعات/الفواتير للعميل. | تمرير `actor: req.auth.user` داخل `GET /api/invoices/my` ليطابق سلوك `GET /api/customers/me/statement` ويخفي بيانات الخزينة الداخلية عن العميل. | **تم الإصلاح والتحقق** |
| 8 | **متوسطة** | تطابق PG / JSON | `server/routes/customers.js:199-212` | عند إرسال `POST /api/customers/me/contact-request` كان وضع JSON يحفظ `status: 'open'` بدون `customerName`/`customerPhone` بينما PostgreSQL يحفظ `status: 'pending'` مع الاسمين وفق قيد `CHECK`. | توحيد وضع JSON ليحفظ `status: 'pending'` مع `customerName` و`customerPhone` لضمان التكافؤ الكامل بين الوضعين. | **تم الإصلاح والتحقق** |
| 9 | **متوسطة** | أمان استيراد Excel | `src/utils/excelImportEngine.ts:652-660` | كان يتم فهرسة أوراق العمل في `sheets[name]` داخل كائن عادي `{}` باستخدام أسماء أوراق قادمة من ملف خارجي دون استبعاد مفاتيح النموذج الأولي (`__proto__`, `constructor`, `prototype`). | استخدام `Object.create(null)` وتجاهل أي ورقة باسم `__proto__` أو `constructor` أو `prototype`. | **تم الإصلاح والتحقق** |

*(ملاحظة: في الخطوة السابقة مباشرة داخل نفس دورة التطوير، تم أيضًا إصلاح قيد `CHECK` على `min_order_audit_logs.action` في `server/db/schema.sql` و`server/db/postgres.js` باستخدام اسم صريح `chk_min_order_audit_action` وحلقة `pg_constraint` ديناميكية لدعم قواعد البيانات الجديدة والمترقية و`pg-mem`، مع نجاح `14/14` في `minOrderModesComprehensiveTests.mjs` و`14/14` في `minOrderValueTests.mjs`.)*

---

## 3. نتائج المراجعة حسب المرحلة والنظام الفرعي

- **PostgreSQL وسلامة البيانات والترحيل:** `79` جدولًا و`21` sequence، استخدام معاملات (`withTransaction`) مع `FOR UPDATE` و`ROLLBACK` عند الفشل، مفاتيح منع التكرار (`idempotency_keys`)، واستعلامات مُعلّمة بالكامل (parameterized) بدون حقن SQL. جميع اختبارات `postgresSchemaMigrationTests.mjs` و`strictPostgresModeTests.mjs` و`phase2IntegrityTests.mjs` و`migratePgVerifyTests.mjs` ناجحة.
- **العملاء والمتجر والتفعيل:** جميع اختبارات `customerActivationAndNotificationsTests.mjs` و`activationAndAutoSync30sTests.mts` (20/20) و`storefrontAndLocationTests.mjs` (10/10) و`storefrontHierarchyAvailabilityTests.mjs` ناجحة. تفعيل الحساب يُزامَن فورًا وتظهر الأقسام والمجموعات والأصناف والصور والأسعار والوحدات.
- **الحد الأدنى للطلب:** يدعم التفعيل/التعطيل، الثلاثة أوضاع (`all`, `selected_only`, `all_except_excluded`)، التخصيص والإعفاء الفردي والجماعي، التحقق على الخادم ومنع التجاوز عبر API، مع سجل تدقيق وحفظ في PostgreSQL. الاختبارات: `minOrderModesComprehensiveTests.mjs` (14/14) و`minOrderValueTests.mjs` (14/14).
- **المناطق وخطوط السير:** التعيين التلقائي حسب الحي وخط السير بدون أسماء ثابتة في الكود، ونجح اختبار `geoSalesRoutesAutoBindingTests.mjs`.
- **الفواتير وكشوف الحساب والطباعة:** الطباعة تستخدم `wysiwygPrint.ts` لمطابقة المعاينة حرفيًا مع تعقيم إضافي ضد الأكواد النشطة ودعم تعدد الصفحات وRTL. نجاح `wysiwygInvoicePrintTests.mts` (8/8) و`dualInvoicePrintTests.mts` و`dualInvoiceCompanyModeTests.mts` و`comprehensiveReportsTests.mjs`.
- **التحويلات ودورة حياة الطلب (`POST /api/orders/:id/stage`):** تم التحقق من `server/routes/orders.js` و`server/db/stores/ordersStore.js` (بما فيها الطلب المرجعي `ORD-MX3S3CPH-FA4351`). الكود يعمل داخل `withTransaction` مع `FOR UPDATE` وتحقق صارم من الانتقالات و`idempotency` وسجل تاريخ الحالة (`order_status_history`). الاختبارات: `orderStageLifecycleTests.mjs` و`ordersTransfersComprehensiveTests.mjs` و`sendReceiveRootCauseTests.mjs` و`transferOrderRootCauseTests.mjs` — **جميعها ناجحة بدون أي خطأ 500**.
- **المزامنة (30 ثانية + إرسال/استلام يدوي):** المزامنة التفاضلية للبيانات العامة كل `30` ثانية مع مؤشرات الحالة ومزامنة `minOrderPolicy` وحظر صارم لأي إرسال/استلام/عهدة تلقائي على `POST /api/sync/push`. الاختبارات: `activationAndAutoSync30sTests.mts` (20/20)، `manualSyncOnlyGuardTests.mts` (6/6)، `stage3SyncOfflineRepTests.mts` (4/4)، `offlineFirstSqliteSyncTests.mts`.
- **Windows / Electron / Smart Setup:** `build/installer.nsh` غير مدمر (لا يحذف `APPDATA` أو `ProgramData` أو قاعدة البيانات)، و`scripts/install-windows-server-task.ps1` تم تحديثه لمنع تضارب المهمة المجدولة القديمة، ونجح `windowsServerStartupTests.mjs` و`windowsSmartSetupTests.mjs` و`verifyElectronBootstrap.mjs` و`packagedServerImportsTests.mjs`.
- **Android / Capacitor:** هوية التطبيق محفوظة (`com.awladselim.erp`) لضمان تحديث النسخ المثبتة، `android/build.gradle` خالٍ من أخطاء Groovy DSL ويحتوي على Google Maven Central Mirror لتخفيف HTTP 429، `minSdkVersion = 24` و`targetSdkVersion = 36`، و`AndroidManifest.xml` مضبوط بـ `allowBackup="false"` و`supportsRtl="true"`.
- **الأمان والصلاحيات (RBAC):** جميع المسارات المحمية تمر عبر `requireAuth` أو `requireAuthWithQueryToken` باستثناء مسارات المصادقة والإقران المحددة المعدل، كلمات المرور مشفرة بـ `bcrypt`، لا توجد أسرار مضمنة، ولا يوجد `CORS` مفتوح (`*`)، ولا توجد دوال `eval` / `dangerouslySetInnerHTML` / `window.alert` / `window.confirm` / `window.open`. الاختبارات: `finalSecurityAuditTests.mjs` و`securityCompletionTests.mjs` و`stage4SecurityMediaTests.mjs` و`clientSecurityCompletionTests.mts` و`granularPermissionsAndQuotesTests.mjs` و`repPurchaseCustomerRbacTests.mjs` — **جميعها ناجحة**.

---

## 4. ملفات تم تعديلها أو إنشاؤها في هذه المراجعة

1. `server/routes/maps.js` (تعديل أمني: عزل مفتاح الخادم + تحديد معدل الطلبات)
2. `server/routes/invoices.js` (تعديل أمني: تمرير `actor` لإخفاء `cashboxId` في `GET /api/invoices/my`)
3. `server/routes/customers.js` (تعديل تكافؤ: توحيد `status: 'pending'` وبيانات العميل في `contact-request`)
4. `src/utils/wysiwygPrint.ts` (تعديل أمني: تعقيم HTML المستنسخ للطباعة)
5. `src/utils/excelImportEngine.ts` (تعديل أمني: منع مفاتيح النموذج الأولي في أسماء أوراق Excel)
6. `scripts/install-windows-server-task.ps1` (تعديل تشغيلي: إزالة المهمة المجدولة القديمة قبل تسجيل الجديدة)
7. `src/context/DataContext.tsx` (تحديث تعليق SSE ليطابق السلوك الفعلي)
8. `server/tests/migratePgVerifyTests.mjs` (تحديث عدد الجداول المتوقع من 75 إلى 79 والتحقق من جداول خطوط السير)
9. `server/tests/manualSyncOnlyGuardTests.mts` (تحديث الاختبار ليطابق سياسة المزامنة المزدوجة v3.0.0)
10. `server/tests/forensicAuditFixesTests.mjs` (جديد — 8 اختبارات انحدار تغطي الإصلاحات)
11. `FULL_PROJECT_AUDIT_AND_REPAIR_REPORT.md` (هذا التقرير)
12. `REMAINING_ISSUES.md` (تقرير البنود المتبقية والمخاطر الخارجية)

*(إضافةً إلى توليد `build/icon.png` و`build/icon.ico` عبر `npm run electron:icons` — ملفان محليان متجاهلان في `.gitignore`.)*

---

## 5. التحقق الأمني الموجز (Security Summary & PoC Verification)

### Issues Resolved
| المجال | الملف | السطر | المشكلة | الخطورة | الحالة | الحل |
|---|---|---|---|---|---|---|
| عزل مفاتيح الخادم | `server/routes/maps.js` | 14-18 | إمكانية إعادة `GOOGLE_MAPS_API_KEY` في استجابة `/api/maps/config` العامة | عالية | Fixed | قصر الاستجابة على `VITE_GOOGLE_MAPS_API_KEY` فقط |
| تحديد معدل الطلبات | `server/routes/maps.js` | 8-30, 66, 130 | عدم وجود حد للطلبات على `/geocode` و`/reverse-geocode` | متوسطة | Fixed | إضافة محدد معدل `60` طلبًا / `5` دقائق لكل IP |
| تعقيم مستند الطباعة | `src/utils/wysiwygPrint.ts` | 424-442 | بقاء سمات `on*` أو الروابط غير الآمنة أو وسوم التضمين في `clone.outerHTML` | متوسطة | Fixed | حذف العناصر النشطة وسمات `on*` والروابط الخطرة مع إبقاء صور `data:image/*;base64` |

### Safeguards Verified
- **الاستعلامات:** جميع استعلامات SQL في `server/db/` مُعلّمة بـ `$1, $2, ...` مع التحقق من أسماء الجداول والقيود عبر قوائم ثابتة أو تعبيرات نمطية صارمة.
- **المصادقة والصلاحيات:** `bcrypt` لكلمات المرور، جلسات مفعلة على الخادم، تحقق `RBAC` على كل مسار إداري ومالي، وحظر تام لأي تنفيذ تلقائي لعمليات الإرسال/الاستلام على `POST /api/sync/push`.
- **تحديد المعدل:** مفعل على تسجيل الدخول، التسجيل، التهيئة، التحديث، الإقران، والخرائط.

### PoC Verification
1. **تسريب مفتاح الخرائط (`GET /api/maps/config`):** تم تعيين `GOOGLE_MAPS_API_KEY` بدون `VITE_GOOGLE_MAPS_API_KEY` وإرسال طلب `GET /api/maps/config` في `forensicAuditFixesTests.mjs`؛ عاد الخادم بـ `configured: false, apiKey: ""` دون أي أثر لمفتاح الخادم. **تم التحقق من الإصلاح.**
2. **استهلاك حصة الخرائط (`GET /api/maps/reverse-geocode`):** تم إرسال `61` طلبًا متتاليًا من نفس عنوان IP في `forensicAuditFixesTests.mjs`؛ أُعيدت أول `60` بحالة `400` (لإحداثيات `0,0`) وعاد الطلب `61` بحالة `429 MAPS_RATE_LIMITED`. **تم التحقق من الإصلاح.**
3. **حقن سمات في الطباعة (`src/utils/wysiwygPrint.ts`):** يتم فحص وحذف `script, iframe, object, embed, applet` وجميع سمات `on*` و`srcdoc` والروابط التي تبدأ بـ `javascript:`/`vbscript:`/`data:` (غير الصور) قبل تكوين HTML النهائي وكتابته داخل إطار الطباعة. **تم التحقق من الإصلاح.**

---

## 6. نتائج الاختبارات النهائية

- `node server/tests/forensicAuditFixesTests.mjs`: **نجاح 8/8**
- `node server/tests/migratePgVerifyTests.mjs`: **نجاح كامل (79 جدولًا، 21 sequence)**
- `npx tsx server/tests/manualSyncOnlyGuardTests.mts`: **نجاح 6/6**
- `npx tsx server/tests/criticalAuditRepairTests.mts`: **نجاح 18/18**
- `npx tsx server/tests/wysiwygInvoicePrintTests.mts`: **نجاح 8/8**
- `node server/tests/storefrontAndLocationTests.mjs`: **نجاح 10/10**
- `node server/tests/minOrderModesComprehensiveTests.mjs`: **نجاح 14/14**
- `node server/tests/minOrderValueTests.mjs`: **نجاح 14/14**
- `npx tsx server/tests/activationAndAutoSync30sTests.mts`: **نجاح 20/20**
- بقية حزم `server/tests/` (إجمالي **78/78** حزمة متاحة في بيئة Linux): **نجاح كامل**
- `node scripts/ci-preflight.mjs --require-icons`: **110 PASS | 1 WARN | 0 FAIL**
- `npm run build`: **ناجح**
- `tsc --noEmit`: **ناجح**

*(ملاحظة صريحة: `server/tests/postgresRealIntegrationTests.mjs` يتطلب خادم PostgreSQL 16 خارجيًا حيًا ولم يُشغّل داخل هذه الحاوية؛ راجع `REMAINING_ISSUES.md`.)*
