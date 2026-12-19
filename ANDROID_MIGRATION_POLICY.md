# سياسة حماية وترحيل بيانات Android — TEJARTY STORE

## بوابة إصدار إلزامية (Release Gate)

**ممنوع إصدار أو تثبيت `com.tejartystore.app` على أي جهاز عمل حالي يثبت عليه `com.awladselim.erp` قبل استكمال الخطوات التالية:**

1. **لا يُحذف التطبيق القديم (`com.awladselim.erp`) ولا بياناته** قبل التأكد من استلام كل العمليات المعلقة على خادم PostgreSQL المركزي أو إتمام نقل موثق عبر حزمة الترحيل المحلية.
2. **لا تُنسخ مفاتيح Android Keystore أو رموز المصادقة (`access_token` / `refresh_token` / `secure_vault`) مباشرةً** إلى التطبيق الجديد لأن مفاتيح Keystore مربوطة بتوقيع ومعرّف التطبيق القديم. يفرض محرك الترحيل `reauthRequired: true` لإنشاء مفتاح Keystore جديد وإعادة تسجيل الدخول/الاقتران بأمان.
3. **التحقق بالبصمة وعدد العمليات المعلقة:**
   - تصدّر الحزمة عبر `exportLocalMigrationBundle()` بتنسيق `tejarty-android-local-migration-v1`.
   - يُحسب `payloadSha256` على الحمولة المعيارية (جداول SQLite + `sync_outbox` + `sync_dispatch_batches` + `sync_conflicts` + `send_receive_history` + الإعدادات غير السرية فقط).
   - تتحقق `verifyLocalMigrationBundle()` من سلامة البصمة، وخلو الحزمة من أي مفاتيح سرية، وتطابق `pendingOutboxCount` و`pendingOperationIds`.
   - تنفّذ `importLocalMigrationBundle()` الاستيراد الذري غير التدميري (`INSERT OR IGNORE` لـ `sync_outbox` حتى لا تُحذف أو تُستبدل أي عملية محلية) وتتحقق بعد الكتابة من وجود **كل** `operation_id` معلق داخل قاعدة الهدف.
4. **بديل التحديث المتوافق في المكان (In-Place Compatible Update):**
   - إذا تعذر تنفيذ إجراء التصدير/الاستيراد على أجهزة الميدان، يجب إصدار تحديث متوافق يحتفظ مؤقتًا بمعرّف التطبيق القديم (`com.awladselim.erp`) مع تحديث الواجهة والاسم التجاري فقط حتى تتفرغ كافة طوابير `sync_outbox`، **ولا يُعاد تغيير `applicationId` دون موافقة صريحة.**
