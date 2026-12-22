# TEJARTY STORE v3.0.0 — المشكلات المتبقية والمخاطر التي تحتاج تدخلًا خارجيًا

تاريخ التقرير: `2026-12-22`

لا توجد أخطاء برمجية قاتلة أو فشل اختبارات متبقٍ داخل الشيفرة المتاحة في بيئة Linux الحالية (`78/78` حزمة اختبار ناجحة، `tsc --noEmit` ناجح، `npm run build` ناجح). البنود أدناه تتطلب بيئات أو قرارات خارجية:

## 1. اختبارات وبناء خارج نطاق بيئة Linux الحالية (لم يتم ادعاء نجاحها)
1. **خادم PostgreSQL 16 الفعلي (`server/tests/postgresRealIntegrationTests.mjs`):**
   - تم اختبار طبقة PostgreSQL بالكامل محليًا عبر `pg-mem`، لكن لم يتوفر خادم PostgreSQL خارجي حي أو `psql`/`pg_dump` داخل هذه الحاوية.
   - **الإجراء المطلوب:** تشغيل `postgresRealIntegrationTests.mjs` عبر GitHub Actions أو على خادم PostgreSQL تجريبي قبل الإطلاق الإنتاجي، والتحقق من ترحيل نسخة حقيقية من قاعدة بيانات قديمة.
2. **تجميع ومثبّت Windows (`.exe` / NSIS / Smart Setup على جهاز Windows فعلي):**
   - تم التحقق من `build/installer.nsh` و`scripts/install-windows-server-task.ps1` و`electron/*` ونجاح `windowsServerStartupTests.mjs` و`windowsSmartSetupTests.mjs` و`verifyElectronBootstrap.mjs`.
   - لا تتوفر أداة `makensis` أو بيئة Windows فعلية في هذه الحاوية لاختبار التثبيت وتشغيل الخدمة المجدولة والطباعة الحرارية الفعلية.
   - **الإجراء المطلوب:** تنفيذ workflow الخاص بـ Windows في GitHub Actions وتجربة التثبيت والترقية وإزالة التثبيت على Windows 10/11 فعلي.
3. **بناء وتوقيع تطبيق Android APK/AAB:**
   - تم التحقق من `capacitor.config.ts` و`android/build.gradle` و`android/variables.gradle` و`AndroidManifest.xml` و`network_security_config.xml`.
   - لا يتوفر Android SDK/Gradle في هذه الحاوية.
   - **الإجراء المطلوب:** تشغيل بناء Android في GitHub Actions والتأكد من عدم ظهور HTTP 429 وتجربة التحديث فوق نسخة مثبتة (`com.awladselim.erp`) على Android 10+.
4. **غياب مجلد `.git` في هذه البيئة:**
   - لم يكن بالإمكان فحص `git status` / `git diff` / إنشاء فرع أو commit نقطة رجوع هنا. يُنصح بتنفيذ `git status` و`git diff` ومراجعة التغييرات قبل الدفع إلى `mazikamedo83-cmd/Awlad-Selim`.

## 2. تنبيهات الاعتماديات (`bun audit`)
- **`xlsx@0.18.5` (اعتماد مباشر — تنبيهان عالية الخطورة في التحليل الخارجي):**
  - إصدار SheetJS على npm متوقف عند `0.18.5`، بينما الإصلاحات الأحدث متوفرة من مستودع SheetJS الرسمي أو عبر بديل مثل `exceljs`.
  - **المخاطر:** معالجة ملفات Excel غير موثوقة قد تتأثر بـ Prototype Pollution أو ReDoS.
  - **الإجراء المقترح:** قصر استيراد Excel على المشرفين المصرح لهم (مفعل حاليًا) وتقييم الانتقال الآمن إلى إصدار SheetJS المحدّث أو `exceljs` في إصدار لاحق دون كسر `excelImportStore.js`.
- **`plist@3.1.0` (عالي — عبر `@capacitor/cli` و`electron-builder`) و`semver@7.7.4/5.7.3/6.3.2` (متوسط — أدوات بناء):**
  - تبعيات خاصة بمرحلة البناء والتطوير وليست ضمن مسار تشغيل الخادم أو المستخدم النهائي.

## 3. ملاحظات تنظيمية وتشغيلية بسيطة
- **الملف المؤقت `server/tests/.tmp_c3p.mjs`:** ملف اختبار مؤقت متروك في المستودع؛ لم يُحذف التزامًا بعدم حذف أي ملف دون تأكيد صريح. يمكن حذفه بعد التحقق من عدم الحاجة إليه.
- **قاعدة جدار الحماية في `scripts/install-windows-server-task.ps1`:** تستخدم `-Profile Private,Domain` (أكثر أمانًا)، بينما `build/installer.nsh` تستخدم `private,domain,public` لتغطية شبكات Wi-Fi المصنّفة `Public` في المحلات. يُنصح بتوحيد السياسة حسب بيئة الشبكة المطلوبة.
- **ملف `android/capacitor.build.gradle` (تحذير وحيد في `ci-preflight`):** ملف مولد تلقائيًا عند تشغيل `npm run cap:android` في بيئة البناء.
- **أيقونات Windows (`build/icon.ico` و`build/icon.png`):** مستثناة في `.gitignore` ويجب التأكد من تشغيل `npm run electron:icons` قبل `electron-builder` في كل pipeline (تم توليدها محليًا في هذه الجلسة للتحقق).
- **تحديد معدل `/api/maps/*`:** يستخدم ذاكرة العملية (`Map`) مثل باقي محددات المعدل؛ وهو مناسب لخادم المتجر المركزي الواحد (single-process)، وفي حال تشغيل عدة نسخ متوازية مستقبلاً يُفضّل نقله إلى مخزن مشترك.
