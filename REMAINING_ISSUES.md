## حماية اكتمال دفعات المزامنة — 31-12-2026

- كان مسار إرسال دفعة المزامنة يقتطع بصمت العمليات بعد أول 300 عملية باستخدام `slice(0, 300)`. هذا كان يسمح بقبول دفعة جزئية بينما يظل الجهاز محتفظًا بعمليات لم تصل، مع احتمال التباس المستخدم حول ما تم إرساله.
- أصبح المسار يرفض الدفعة كاملة قبل تنفيذ أي عملية إذا تجاوزت 300 عنصر، برمز `DISPATCH_BATCH_TOO_LARGE` ورسالة تطلب تقسيمها من الجهاز. لم يعد يقتطع عناصر الدفعة بصمت.
- أضيفت حواجز مصدرية لهذا السلوك. لم تُشغّل الاختبارات أو build أو Gradle.

## تحديث متابعة 31-12-2026 — رفض ربط المعرفات المحلية غير الصالح في دفعات المزامنة

- كان حل سلاسل المعرفات المحلية يتوقف بصمت عند الحلقة الدائرية أو تجاوز 10 روابط أو وجود قيمة هدف فارغة، ثم يعيد آخر معرف محلي كما لو كان معرف خادم صالحًا؛ وقد يربط ذلك مستندًا تابعًا بسجل غير صحيح أو يؤدي لفشل متأخر يصعب تشخيصه.
- أصبح حل المعرفات يرفض الدفعة برسائل/رموز محددة عند الحلقة الدائرية أو تجاوز العمق أو الهدف غير الصالح، بدل تمرير معرف محلي غير محسوم إلى عمليات الأعمال.
- أضيفت حواجز مصدرية لهذه الحالات. لم تُشغّل الاختبارات أو build أو Gradle، ولم يحدث نشر أو تعديل على الإنتاج.

## تحديث متابعة 31-12-2026 — ذرّية مجموعات فواتير Snapshot في SQLite

- كان تقسيم Snapshot يعتمد على حدود ثابتة من 120 أمر SQL، ما يسمح بفصل رأس الفاتورة عن حذف/إعادة إدخال بنودها عند وقوع الحد داخل مجموعة الفاتورة.
- أصبح التقسيم يتعرف على مجموعة كل فاتورة بدءًا من إدراج رأسها، ثم يضم فقط حذف بنود الفاتورة وإدراج بنودها المتتالية؛ يتوقف التجميع عند أول أمر SQL آخر، فلا يبتلع عمليات لاحقة غير تابعة للفاتورة. يحتفظ بهذه المجموعة المحددة داخل معاملة واحدة، مع تجميع المجموعات دون تجاوز 120 خطوة. إذا تجاوزت فاتورة واحدة الحد، يفشل الاستيراد بوضوح بدل حفظ فاتورة جزئية أو إرسال معاملة غير محدودة.
- أضيف حارس مصدر رقم 33. لم تُشغّل الاختبارات أو Builds أو Gradle.

## تحديث متابعة 31-12-2026 — اتساق IndexedDB مع نسخة localStorage القديمة

- عند توفر IndexedDB، كان فشل القراءة/الكتابة يرجع إلى localStorage بصمت. لأن القراءة الطبيعية تعطي الأولوية لـIndexedDB، فقد ينتج عن ذلك تجاهل كتابة احتياطية ناجحة أو إظهار قيمة قديمة بعد فشل القراءة.
- أصبح IndexedDB هو المصدر الأساسي بمجرد فتحه بنجاح: أخطاء القراءة والكتابة والإلغاء تُرفع، ولا يحدث fallback إلى localStorage إلا إذا تعذر فتح IndexedDB أصلًا. بذلك لا نعلن حفظًا أو قراءة ناجحة من نسخة قديمة مضللة.
- أضيف حارس مصدر رقم 32. لم تُشغّل الاختبارات أو builds أو Gradle.

## تحديث متابعة 31-12-2026 — تأكيد حذف بيانات التخزين الاحتياطي

- كان حذف IndexedDB يُرجع نجاحًا حتى عند فشل المعاملة أو إلغائها، كما كان يمسح نسخة localStorage قبل التأكد من حذف السجل الأساسي؛ وقد يؤدي ذلك إلى بقاء بيانات قديمة قابلة للظهور مجددًا.
- أصبح الحذف ينتظر اكتمال معاملة IndexedDB، ويرفض عند الخطأ/الإلغاء، ولا يمسح النسخة القديمة إلا بعد تأكيد الحذف. كما لم يعد فشل حذف localStorage يُخفى.
- أضيف حارس مصدر رقم 31. لم تُشغّل الاختبارات أو builds أو Gradle، ولم يتم أي نشر أو تعديل إنتاجي.

## تحديث متابعة 31-12-2026 — عدم إخفاء فشل التخزين الاحتياطي للمتصفح

- كان مسار localStorage الاحتياطي يبتلع أخطاء الحصة/سياسة المتصفح أو فشل الكتابة، ثم يرجع بنجاح ظاهري؛ وهذا قد يفقد بيانات offline عندما لا يتوفر SQLite/IndexedDB أو عند تعذر IndexedDB.
- أصبح التسلسل يحوّل undefined إلى null بما يتوافق مع مخازن KV الأخرى، ويتحقق من ناتج التسلسل، ويرفع خطأ واضحًا إذا فشلت الكتابة بدل تأكيد حفظ لم يحدث.
- أضيف حارس مصدر رقم 30. لم تُشغّل الاختبارات أو TypeScript أو builds، ولم يحدث نشر أو اتصال ببيانات الإنتاج.

# TEJARTY STORE — حالة التنفيذ والمخاطر المتبقية

## تحديث متابعة 31-12-2026 — تسلسل كتّاب طابور المزامنة المحلي

- عولج تعارض كان في قفل المزامنة المحلي: كان القفل المشترك يعيد Promise للدورة الموجودة لأي مستدعٍ، حتى لو كان المستدعي من نوع مختلف (دورة مزامنة عامة مقابل تفريغ طلبات توفير الأصناف). هذا قد يعيد نتيجة ذات شكل غير متوافق، كما أن إلغاء التداخل لا يعني إسقاط العمل المختلف.
- أصبح القفل الآن طابورًا متسلسلًا لكل حساب؛ تنتظر عمليات الكتابة المختلفة دورها بدل إعادة Promise من نوع نتيجة آخر. مع الاحتفاظ بإعادة استخدام Promise للطلبات المتطابقة من النوع نفسه فقط.
- أضيف حارس مصدر للمجموعات والـ wrappers الجديدة. لم يُشغّل الاختبار.
- لم يتغير نمط الإرسال اليدوي للعمليات المالية/المخزنية أو قواعد PostgreSQL، ولم يتم تشغيل build أو اختبارات أو نشر.


آخر تحديث: `2026-12-28`
الفرع المعتمد: `main`
مصدر التنفيذ: لقطة إغلاق النواقص `0b6ce29e417c7de879b91d39d3a67e8de8d29423` نُقلت مباشرة إلى `main` بتفويض المستخدم بتاريخ 2026-12-28.

> **حالة الاختبار:** لم تبدأ دفعة الاختبارات على رأس رأس `main` الحالي. لم يتم تشغيل اختبارات أو TypeScript أو builds ضمن جولة التنفيذ الحالية التزامًا بتوجيه المستخدم: إكمال التنفيذ أولًا ثم بدء الاختبارات دفعة واحدة. أي نتيجة تاريخية من تاريخ أقدم لا تُعد إثباتًا لسلامة رأس الفرع الحالي.

## تحديث متابعة 31-12-2026 — استعادة العمل دون اتصال وتدقيق توقيع Windows

- أضيف مسار واضح لعميل Windows السحابي: إذا تعذر الوصول إلى DockHosting وكانت هناك بيانات/جلسة محلية، يعرض البرنامج الاختيار بين العمل دون اتصال، إعادة المحاولة، أو الإغلاق. لا يشغّل هذا المسار PostgreSQL أو backend محليًا.
- عولجت نقطة مهمة في هوية العمل دون اتصال: يحتفظ الـoffline shell بهوية خادم DockHosting لأجل التحقق من بيانات الدخول المحلية، مع إجبار طلبات API على البقاء محلية حتى لا تعود إلى الخادم غير المتاح. كما يستعيد Electron تفضيلات الاتصال ومعرّف تثبيت الخادم من مخزن SQLite المحلي عبر تغيّر منفذ localhost المؤقت.
- أضيفت حواجز مصدرية في اختبارات Windows لمسار offline identity وAPI routing واستعادة التفضيلات. لم تُشغّل هذه الاختبارات بعد.
- صُحح اختبار المثبّت ليتوافق مع السلوك الآمن الفعلي: لا حذف للمهام المجدولة القديمة ولا تعديل لقواعد Firewall أو الخدمات القديمة؛ المثبّت وإزالة البرنامج يحافظان عليها.
- وسّع Workflow التوقيع ليتحقق من توقيع Authenticode لملف التطبيق الرئيسي إضافة إلى المثبّت والنسخة المحمولة، واتساق هوية الناشر ووجود trusted timestamp قبل النشر. هذا لا يضمن اختفاء تحذيرات SmartScreen/مضادات الفيروسات فورًا؛ السمعة ومراجعات الموردين تظل عوامل خارجية.
- أصبحت لقطة JSON للنسخ الاحتياطي تقرأ جداول PostgreSQL عبر اتصال واحد ومعاملة REPEATABLE READ READ ONLY، ثم تُنهي المعاملة وتحرر الاتصال. لا يزال النسخ الخارجي اليومي المستقل إلى R2 أو بديل، وسياسة الاحتفاظ، واختبار الاستعادة الخارجية غير منفذة في هذه الجولة.
- ما زالت كمية المرتجع وصافي الكمية لكل سطر في التقرير، والتدقيق الشامل للخصوصية/المزامنة، ومرحلة الترحيل الدلالي لقاعدة AWLAD القديمة، والطباعة الفعلية، وبناء Windows/Android بنسخ موقعة بنجاح، بنودًا مفتوحة. لا تُعرض قيم افتراضية لإغلاق فجوة البيانات.
- لم تُشغّل اختبارات أو TypeScript أو builds أو نشر إنتاجي؛ التنفيذ مستمر حتى اكتمال المراجعة، والاختبار يظل المرحلة التالية.

## تحديث متابعة 28-12-2026 — ربط قيود التسوية ومراجعة الاستعادة

- أضيفت حقول `linked_rep_transfer_id` و`linked_rep_transfer_number` إلى `financial_transactions` في `schema.sql` مع فهرس جزئي غير هدّام، وأضيفت الحقول إلى `CORE_REQUIRED_COLUMNS` حتى يفشل تحقق المخطط إذا غابت.
- أضيفت migration مستقلة متتبعة `09s_v42_financial_transaction_transfer_linkage`؛ وهذا مهم لأن تعديل schema الأساسي وحده لا يحدّث قواعد البيانات التي سبق أن سجلت اكتمال migration الأساسية. الترحيل يضيف الأعمدة فقط ويحافظ على كل القيود الحالية.
- عند تسوية دفعة المندوب، أصبح ربط القيد المالي يبحث عن مرجع المستند الأصلي ومعرّف المستند الأب عند وجوده (مثل دفعة الفاتورة/قيد التحصيل)، ولا يستبدل مرجع تحويل سابق.
- أضيف اختبار ترقية قاعدة قديمة يحاكي غياب حقول الربط، ويتحقق من بقاء القيد المالي ورصيده ثم قابلية إضافة مرجع التحويل بعد الترقية.
- عولج استدعاءا `clean_restore` في اختبارات PostgreSQL الحقيقية: يمرران تصريح الاستعادة وتأكيد اسم قاعدة الاختبار العشوائية نفسها صراحةً، بدل الفشل عند حارس الاستعادة. لا يُستخدم ذلك على قاعدة إنتاج.
- لم تُشغّل الاختبارات أو Workflow بعد؛ هذا التغيير جزء من التنفيذ قبل مرحلة الاختبارات النهائية.

## تحديث متابعة 31-12-2026 — منع تزامن مفاتيح idempotency في معاملات PostgreSQL

- عولج سباق العمليات التي تستخدم `findPgIdempotency` و`savePgIdempotency` داخل معاملة PostgreSQL واحدة باستخدام `pg_advisory_xact_lock(hashtextextended(key, 0))` قبل قراءة سجل النتيجة. القفل مرتبط بعمر المعاملة ويمنع تنفيذ طلبين متزامنين بنفس المفتاح، من دون إنشاء صف حجز مؤقت قد يظل معلقًا عند مسارات العودة المبكرة. تُحفظ النتيجة النهائية في نفس المعاملة.
- يغطي ذلك مسارات مفاتيح idempotency المشتركة في تحويل المخزون، وطلبات العملاء، وبعض عمليات الخزينة والتحويلات والتسوية والاستيراد والكتالوج، بشرط استمرار الفحص والتنفيذ والحفظ داخل المعاملة نفسها.
- أضيف حارس مصدر إلى `server/tests/repairAuditRegressionTests.mts` للتحقق من وجود القفل المرتبط بالمعاملة قبل قراءة سجل النتيجة، ومن استمرار حفظ النتيجة بقيد المفتاح الفريد.
- أضيف حجز دائم لكل `(user_id, operation_id)` قبل التنفيذ في مسارات `sync/push` و`sync/send` ودفعات الإرسال؛ يستخدم `INSERT ... ON CONFLICT DO NOTHING` في PostgreSQL، ويمنع أي طلب متزامن من تنفيذ نفس العملية. لا يُعاد تحرير الحجز إلى `failed` إلا عند خطأ معلوم غير متعلق بانقطاع الاتصال، وتُحدّث نتيجة النجاح في سجل الحجز نفسه. أضيفت حواجز مصدرية لهذه المسارات. هذا يعالج التنفيذ المكرر المتزامن، لكنه **ليس معاملة ذرية واحدة تجمع كل أثر تجاري مع سجل المزامنة** لأن عمليات الأعمال الحالية تنفذ معاملات داخلية مستقلة. لذلك إذا انقطع السيرفر في النافذة غير المحسومة بعد اعتماد أثر العمل وقبل حفظ نتيجة المزامنة، يبقى السجل `processing` عمدًا ويُمنع إعادة التنفيذ تلقائيًا حفاظًا على المخزون والحسابات. يوجد مسار إداري `GET /api/sync/operations/in-progress` لعرض الحالات فقط. أما مسار تحرير العملية لإعادة المحاولة فقد أُزيل عمدًا؛ لا يجوز تحرير claim اعتمادًا على مرور دقيقتين أو تأكيد يدوي غير مرتبط بإثبات توقف التنفيذ الأصلي، لأن ذلك قد يسمح بتكرار أثر مخزني أو مالي. تظل الحالات الملتبسة `processing` إلى أن تُستكمل آلية reconciliation آمنة. لا يمكن اعتبار هذا المسار ذا استعادة تلقائية كاملة دون إعادة تصميم واجهات جميع عمليات الأعمال لقبول client transaction مشتركة.
- لم تُشغّل الاختبارات أو Build، ولم تُنفذ أي تغييرات على قاعدة الإنتاج.

## 1. ما تم تنفيذه في جولة الإغلاق الحالية

- نقل 102 ملفًا من لقطة إغلاق النواقص إلى `main` مباشرة، مع الإبقاء على Workflow الرئيسي الحالي واختبار حارس الإرسال اليدوي الموجود في `main` بدل استبداله بنسخة أسقطت هذا الاختبار.
- وضع حد أقصى قدره 10,000 مفتاح لكل خريطة Rate Limit، وتنظيف المفاتيح المنتهية دوريًا، ورفض الطلبات الجديدة مؤقتًا بـ503 عند امتلاء السعة بدل السماح بتضخم الذاكرة. أضيفت اختبارات regression لهذه الحالة ولم تُشغّل بعد.
- تنقيح ملف جلسة العميل في Middleware حتى لا يعيد `/api/auth/me` بيانات خط السير أو المندوب أو السائق، وإضافة تحقق سلوكي لذلك لم يُشغّل بعد.
- استكمال مراجع مستندية لمعاملات سداد المورد والتحويل المباشر بين الخزائن وسداد الأقساط والشيكات والحسابات الشخصية وإيصالات العميل، مع مراجعة ثابتة لـ26 إدخالًا في `financial_transactions` و5 إدخالات في `expenses_incomes` عبر مخازن البيانات؛ جميعها تحتوي نوع/معرف/رقم المرجع في SQL، كما تمت مراجعة مرايا JSON. يلزم التحقق السلوكي النهائي من كل مسار.
- إضافة قاعدة جغرافية منسوبة المصدر تضم 27 محافظة و365 مركزًا/قسمًا و5,716 شياخة، مع الحفاظ على المعرفات القديمة وإضافة إحداثيات المصدر؛ تمت إضافة اختبارات تغطية ولم تُشغّل بعد.
- توسيع تنقيح بيانات العميل في `/api/auth/me` و`/api/customers/me/statement` ومسارات إنشاء/عرض الطلبات والفواتير، بما يشمل سجلات الدفعات المتداخلة وبيانات الخزائن وهوية الموظفين والمراجع الداخلية، مع إضافة اختبارات سلوكية جديدة؛ لا يزال التدقيق الشامل لكل endpoint مطلوبًا.
- تحديث `xlsx` إلى SheetJS CE 0.20.3 من قناة التوزيع الرسمية، وتحديث `bun.lock`؛ يلزم التحقق من التثبيت والتوافق في دفعة الاختبارات.

- منع تركيب واجهة سطح المكتب وواجهة المعاينة معًا أثناء فتح معاينة الموبايل.
- تحويل معاينة الموبايل على Windows إلى وضع عرض/قراءة فقط؛ لا تنفذ عمليات على بيانات الحساب الحقيقي.
- جعل تحرير سلة العميل محليًا على الجهاز، وإزالة حفظ السلة السحابي التلقائي ومزامنة تغييراتها أثناء التحرير. إرسال الطلب يظل الإجراء الصريح لإرساله للإدارة.
- تحويل عمليات المندوب التجارية والمالية المسموح بها، وطلبات العملاء التي ينشئها المندوب، والتحصيلات، وحالات التوصيل، وحركات العهدة إلى قائمة انتظار محلية محجوزة للإرسال اليدوي حتى عندما يكون الاتصال متاحًا؛ طلب العميل نفسه يظل إرسالًا مباشرًا عند الاتصال.
- مسار التوصيل الحالي يسمح للإدارة بإسناد الطلب والخروج به مباشرة بعد مرحلة `preparing`؛ لا تُفرض مرحلة `ready_for_delivery` إضافية في التدفق الجديد، مع الاحتفاظ بقراءة الحالات القديمة للتوافق.
- منع تأكيد التسليم أو تعذر التسليم قبل تسجيل خروج الطلب للتوصيل. لا يسمح بتسجيل تحصيل عند تعذر التسليم.
- إضافة إجراء إداري صريح لإعادة اعتماد محاولة التوصيل بعد فشل التسليم، مع بقاء قرار الإلغاء لدى الإدارة.
- تحديث واجهات الإدارة والمندوب لتطابق مراحل التجهيز والتوصيل الجديدة.
- حفظ اسم مستلم التسليم في حقل مستقل مع migration، وإضافة إشعارات للعميل عند الخروج للتوصيل والتسليم وتعذر التسليم دون كشف هوية المندوب.
- جعل أسعار عناصر الباقة المخصصة تتقدم على السعر الإجمالي البديل في معاينة الإدارة وحساب الخادم والسلة.
- تحديث قيد حالة الطلب في `schema.sql` وإضافة migration توافقي جديد؛ **لم تُنفذ migration على قاعدة إنتاج أو قاعدة PostgreSQL فعلية ضمن هذه الجولة**.
- إضافة مراجع المستندات المرتبطة إلى استعلامات ومخرجات دفتر أمر التحويل وعرضها في تفاصيل القيود.
- إزالة بيانات خط السير وهوية المندوب من ملف العميل الذاتي واستجابات التسجيل وملف العميل.
- إزالة بيانات خط السير والمندوب وملاحظات التوصيل الداخلية وسجل تغييرات الموظفين من مخرجات طلب العميل، مع الإبقاء على الحالات المبسطة.
- توحيد رسائل عمليات المندوب المحفوظة محليًا لتوضح أنها تنتظر الإرسال اليدوي، بدل الإيحاء بأنها تنتظر مزامنة تلقائية أو تحديث الصفحة.
- إتاحة مراجعة واعتماد المندوب لطلبات مرتجعات المبيعات الخاصة بفواتيره فقط، مع فرض الملكية داخل الخادم لمساري PostgreSQL وJSON، وتحويل الاعتماد إلى رصيد العميل دون رد نقدي أو اختيار خزينة. لا يملك المندوب رفض الطلب أو اعتماد مرتجع مشتريات أو معالجة طلب مندوب آخر.

## 2. بنود تنفيذية ما زالت تحتاج إغلاقًا

- **مراجعة Unslop:** أضيف معيار عملي للمشروع في `docs/UNSLOP_UI_CODE_GUIDELINES_AR.md`، وتم تحسين رسائل الإرسال اليدوي، وتوحيد حالات التركيز بلوحة المفاتيح في نظام التصميم المركزي، وإضافة واجهة طلبات إرجاع العهدة. لا توجد Skill خارجية مثبتة باسم Unslop؛ هذا تطبيق للمبادئ وليس تثبيتًا لأداة. المراجعة البصرية الشاملة لكل الشاشات لم تكتمل.

2. **اسم مستلم الطلب:** أُضيف حقل مستقل `delivery_recipient_name` مع migration غير هدّامة وربطه باستجابة الخادم وإيصال التسليم؛ يلزم التحقق منه على PostgreSQL حقيقي وفي دورة التسليم.
3. **معاينة الموبايل:** أصبحت للقراءة فقط لحماية البيانات، لكنها ليست sandbox مستقلًا ولا تدعم تبديل الأدوار إلى عميل/مندوب ببيانات تجريبية. لا تُوصف بأنها محاكاة تفاعلية معزولة.
4. **تغطية GPS في مصر:** أُضيف مصدر إداري منسوب بترخيص CC BY 4.0 يضم 27 محافظة و365 مركزًا/قسمًا و5,716 شياخة مع إحداثيات إدارية، مع الاحتفاظ بمعرفات المحافظات والمدن والأحياء القديمة وإتاحة الأحياء المخصصة. هذا يغطي الوحدات الإدارية المدرجة بالمصدر، لكنه ليس دليل شوارع/بلوكات أو عناوين توصيل كاملة، وقد يحتاج بعضه مراجعة محلية؛ لا ندّعي تغطية كل العزب والنجوع والعناوين التفصيلية.
5. **مصمم الفواتير:** تم تقييد حقول الربط الإضافية إلى allowlist لكيانات أعمال محددة (`customers`, `suppliers`, `invoices`, `representatives`, `warehouses`, `company`) وحقول عرض معروفة؛ لا يوجد دعم لاستعلام جداول PostgreSQL اعتباطية. يلزم اختبار توافق القوالب الحالية مع القائمة في مرحلة الاختبارات.
6. **تسعير عناصر الباقة:** عُدلت أولوية الحساب بحيث تتقدم أسعار العناصر المخصصة على السعر الإجمالي للباقة، وأصبح السعر الإجمالي بديلًا عند عدم إدخال أسعار عناصر. يلزم إثبات ذلك في الاختبارات الحسابية والواجهة على رأس الفرع الحالي.
7. **ترحيل قاعدة قديمة:** Smart Setup يفحص وجود `awlad_selim` أو `awladselim` حتى لو كانت `tejarty_store` موجودة؛ يوقف الإعداد إذا كان الهدف غير موجود أو فارغًا أو تعذر التحقق منه، ولا ينفذ نقلًا تلقائيًا. أضيفت رسالة إرشاد واضحة لعمل `pg_dump` والتحقق من الاستعادة التجريبية، ودليل تشغيل تفصيلي في `docs/LEGACY_DATABASE_MIGRATION_RUNBOOK_AR.md`. لا يوجد بعد معالج ترحيل تفاعلي ينفذ النسخ/الاستعادة/مطابقة الأدوار والتحقق من الأرصدة؛ لا يجوز تخمين التحويل أو متابعة إعداد قاعدة جديدة وإهمال القديمة.
8. **المراجع المستندية:** أضيفت المراجع لدفتر التحويل، وسداد المورد، والتحويل المباشر بين الخزائن، وسداد الأقساط، مع الحفاظ على المراجع الموجودة للمرتجعات والعهد والتحويلات الأخرى. يلزم اختبار جميع مسارات الإنشاء والتقارير للتأكد من الاتساق وعدم وجود قيد مالي بلا مرجع مصدر عند توفره.
9. **خصوصية API:** أضيف تنقيح لاستجابات `/api/auth/me` وملف العميل وكشف حسابه والطلبات والفواتير وسجلات الدفعات المتداخلة، بما يخفي خط السير والمندوب والسائق والخزينة وهوية الموظف والملاحظات الداخلية ومراجع التحويل. ما زال التدقيق الشامل لكل endpoint مطلوبًا، ويجب التحقق منه باختبارات سلوكية.

- **طلبات إرجاع العهدة:** أضيفت واجهة داخل مساحة تحويلات/عهد المندوب (وتظهر أيضًا في وضع التضمين داخل كشف العهدة) لإنشاء الطلبات ومراجعة الكميات الفعلية واعتمادها أو رفضها بسبب. الاعتماد يتطلب إدخال الكميات صراحة، والـAPI/store يظلان مصدر فرض الملكية والصلاحيات. يلزم اختبار دورة PostgreSQL وJSON وتأكيد أن المخزون لا يتغير قبل الاعتماد.

## 3. اختبارات تقنية لم تبدأ على رأس الفرع الحالي

- تشغيل مجموعة الاختبارات كاملة دون إضعاف assertions أو mocks.
- `tsc --noEmit` وعمليات بناء الويب/الخادم/Windows/Android على رأس الفرع نفسه.
- PostgreSQL حقيقي بإصداري 16 و18: schema clean install، ترقية نسخة قديمة معزولة، migration الجديدة، rollback حقيقي، pg_dump/restore، والتحقق من القيود والأرصدة.
- اختبار دورة الطلب والتوصيل: منع الخروج قبل التجهيز، التسليم بعد الخروج فقط، التحصيل النقدي الفعلي، التحصيل الجزئي والكامل، الفشل دون تحصيل، إعادة المحاولة والإلغاء وتحرير الحجز.
- اختبار الخصوصية: لا route ID/name ولا representative ID/name في استجابات العميل وطلباته وإشعاراته.
- اختبار المزامنة اليدوية ومنع الإرسال/الاستلام التلقائي ومنع التكرار والتعارضات.
- اختبار السلة المحلية وعزلها بين حسابات العملاء، والتأكد من عدم وجود طلب حفظ سلة إلى الخادم أثناء التحرير.
- اختبار Excel بحمولة 1000 صف لكل نوع على PostgreSQL حقيقي.
- اختبار Windows 10/11 للتثبيت والترقية والإزالة والخدمة والنسخ الاحتياطي.
- بناء وتثبيت وتحديث Android مع الحفاظ على `com.awladselim.erp`.
- اختبار الطباعة الفعلية على A4 و58mm و80mm وطابعة Xprinter XP-Q805K.

## 4. اعتماديات وبيئات خارجية

- **Excel dependency:** تم تحديث `xlsx` إلى SheetJS CE `0.20.3` من CDN الرسمي وتثبيت عنوان الحزمة في `package.json` و`bun.lock`. يذكر SheetJS أن إصلاح Prototype Pollution يبدأ من 0.19.3 وأن 0.20.3 هو الإصدار المنشور حاليًا؛ يلزم اختبار الاستيراد والتصدير وحمولات 1000 صف على الرأس الحالي.
- **Windows/NSIS:** يلزم جهاز Windows أو workflow بناء موثق لإثبات EXE والمثبت والخدمة.
- **Android SDK/Gradle:** يلزم بناء APK/AAB فعلي وتحقق من اعتماديات Maven والتحديث فوق نسخة مثبتة.
- **PostgreSQL:** يلزم خادم تجريبي حقيقي لاختبارات 16/18 والنسخ والاستعادة والتراجع.
- **الطابعة:** لا يوجد إثبات مادي للطباعة أو القص أو RTL حتى إجراء اختبار الجهاز.

## 5. ضوابط الإغلاق

- المستخدم فوّض التعديل المباشر على `main` في 2026-12-28؛ لا تُفتح فروع أو PRs جديدة، ولا يُجرى أي تعديل على قاعدة الإنتاج.
- لا تُنفذ migration أو ترحيل أو release إنتاجي.
- لا يُعلن «مكتمل» لأي بند قبل مراجعة الواجهة والخادم والصلاحيات والبيانات والتقارير ذات الصلة.
- لا تُعلن PASS قبل تشغيل الاختبار وتسجيل البيئة والنتيجة الفعلية.
- تُبدأ دفعة الاختبارات الشاملة فقط بعد إعلان اكتمال التنفيذ وموافقة المستخدم على الانتقال إلى الاختبار.
- في النهاية يُدمج تشغيل الاختبارات والأمان والبناء في Workflow واحد فقط؛ اختبارات PostgreSQL 16 و18 تكون آخر مرحلة داخل ذلك الـWorkflow، ولا تُكرر أثناء أعمال الإصلاح.

## 6. مراجعة البنود الأربعة الأخيرة — 2026-12-28

رأس الفرع الذي تمت مراجعته قبل هذا التحديث: `a50b7d1de8ba419df9172d4840341c76fe6135e5`. هذه مراجعة مصدرية فقط؛ لم تُشغّل اختبارات أو migrations أو builds، التزامًا بترتيب الإغلاق المتفق عليه.

### أ. تحديث سجل النواقص
- تمت مراجعة هذا الملف مقابل ملفات التنفيذ والاختبارات الحالية، وإضافة هذا الملحق بدل إبقاء حالة قديمة توحي بأن الفجوات المستندية غير منفذة بالكامل.
- لا تُحوّل أي حالة إلى PASS قبل تشغيل الاختبار على رأس الفرع النهائي.

### ب. قاعدة AWLAD القديمة
- تمت مراجعة `docs/LEGACY_DATABASE_MIGRATION_RUNBOOK_AR.md` و`WINDOWS_SETUP_GUIDE.md` و`scripts/pg-backup-restore.mjs` و`server/db/pgBackup.js`.
- الحماية الحالية توقف Smart Setup عند اكتشاف قاعدة AWLAD القديمة، ودليل الترحيل يفرض الجرد والنسخة الاحتياطية والاستعادة المعزولة ومطابقة الأرصدة وخطة الرجوع.
- واجهة الترحيل وخريطة التحويل الدلالية لمخطط AWLAD غير موجودتين. لا يمكن إغلاق الترحيل التنفيذي دون نسخة مخطط/قاعدة المصدر الفعلية، وبياناتها الوصفية، واعتماد خريطة التحويل. لم تُنشأ قاعدة أو تُنفذ أي عملية على الإنتاج. **هذا بند محجوب بمدخلات خارجية، وليس بندًا يجوز إغلاقه بالتخمين.**

### ج. دورة الطلبات والتوصيل والمرتجعات
- تمت مراجعة `server/db/stores/ordersStore.js` و`server/routes/orders.js` والاختبارات `server/tests/orderStageLifecycleTests.mjs` و`server/tests/productionReadinessAuditTests.mjs`.
- منطق الخادم الحالي يفرض: لا خروج للتوصيل قبل التجهيز، ولا تأكيد تسليم/تعذر قبل الخروج، ولا تحصيل عند تعذر التسليم، والتحصيل النقدي فقط، وتحقق ملكية المندوب وتخصيصه وخط سير العميل في مساري PostgreSQL وJSON، مع idempotency وتسجيل اسم مستلم التسليم في حقل مستقل.
- تمت مراجعة مسارات اعتماد مرتجعات المبيعات والملكية في الاختبارات الحالية؛ كما أن `server/tests/fullTransferCustodyLifecycleTests.mjs` يغطي تسجيل مرتجعات ضمن دورة التحويل والتسوية.
- **التغطية المصدرية موجودة، لكن نتيجة التشغيل غير مثبتة على HEAD الحالي.** لا تُعلن دورة الطلب/التوصيل/المرتجعات مغلقة نهائيًا قبل تشغيل الاختبارات السلوكية في الدفعة النهائية، بما فيها PostgreSQL 16 و18 في آخر مرحلة.

### د. المراجع المستندية لأوامر التحويل
- تمت مراجعة الجزء التوافقي غير الهدّام في `server/db/schema.sql` (قسم Unified Transfer Order Ledger)، ومخزن `server/db/stores/transferLedgerStore.js`، ومسارات الإنشاء في `invoicesStore.js` و`treasuryStore.js`.
- أعمدة الربط nullable ومضافة بـ`ADD COLUMN IF NOT EXISTS` دون backfill تخميني، وتشمل أوامر العملاء، دفعات الفواتير، المرتجعات وطلباتها، `financial_transactions`، `expenses_incomes`، تحويلات المندوب والخزائن، وحركات وتسويات العهد.
- دفتر التحويل يقرأ هذه المراجع ويعرضها. اختبار `server/tests/fullTransferCustodyLifecycleTests.mjs` يثبت في assertions وجود مراجع الفواتير والمرتجعات ومصروف العهدة وتحويل المندوب في السجلات الأصلية، لكن لا يكفي وحده لإثبات كل أنواع القيود المالية.
- **المراجعة البنيوية مكتملة؛ التغطية السلوكية الشاملة لكل إدخال مالي ما زالت ضمن الاختبارات النهائية.** لا تُنفذ migration على الإنتاج.

### الحالة الصادقة لهذه البنود
- سجل النواقص: تم تحديثه.
- أدلة التشغيل والحماية الخاصة بالترحيل: تمت مراجعتها؛ الترحيل الفعلي محجوب بغياب مخطط/نسخة AWLAD واعتماد التحويل.
- الطلبات والتوصيل والمرتجعات: مراجعة الكود والتغطية الحالية تمت؛ الاختبارات لم تُشغّل بعد.
- مراجع التحويل: مراجعة المخطط والمخازن والدفتر تمت؛ يلزم إثبات كل المسارات بالاختبارات النهائية.
- لا يُشغّل Workflow ولا PostgreSQL 16/18 الآن. تظل PostgreSQL 16 و18 آخر اختبارات الدفعة الموحدة بعد إغلاق جميع أعمال التنفيذ الأخرى.

## 7. إصلاح فجوة المراجع المالية أثناء تسوية التحويل — 2026-12-28

- أثناء مراجعة مسار التسوية ظهر نقص فعلي: كانت التسوية تربط مستندات المصدر (الفواتير/الدفعات/المرتجعات/المصروفات/التحويلات) بأمر التحويل، لكنها لا تربط صفوف `financial_transactions` التابعة لنفس المستند في جميع الحالات.
- تم تعديل `server/db/stores/transferSettlementStore.js` لمساري PostgreSQL وJSON: عند ربط المستند، تُحدّث القيود المالية ذات `related_doc_id` المطابق إلى نفس أمر التحويل، مع عدم استبدال أي مرجع تحويل سابق. بالنسبة لدفعات الفواتير والتحصيلات المرتبطة بالفاتورة، يُحلّ مرجع الفاتورة الأصلية أولًا.
- أضيفت assertions في `server/tests/fullTransferCustodyLifecycleTests.mjs` للتحقق من أن حركة النقد عند إنشاء فاتورة البيع وحركة رد المرتجع النقدي تحملان مرجع أمر التحويل بعد التسوية، عبر سجل `financial_transactions` الأصلي.
- commits التنفيذ والاختبار: `78e6b7561cff7350d24be6121b0137b3999fea52` و`91a4130e4184c89d4a37dc3f87e815e644f405cb` و`65e7febe6c5ca1ff15748a254a385ca867b816e2`.
- **الحالة:** إصلاح الكود وإضافة اختبار الانحدار تمّا على `main`. لم يتم تشغيل الاختبار أو Workflow بعد، لذلك لا توجد نتيجة PASS حتى الآن. لم تُنفذ migration أو تغييرات على قاعدة إنتاج.

## 8. استكمال اختبارات الخصوصية وتجهيز بوابة الاختبار النهائي — 2026-12-28

- أضيفت تغطية انحدار إلى `server/tests/securityCompletionTests.mjs` لمسار `GET /api/invoices/my`: يتأكد الاختبار من ظهور الفاتورة المجمعة للعميل، وعدم ظهور سطور المنتجات الفردية أو بيانات خط السير/المندوب/الخزينة/مراجع التحويل/منشئ السجل، وكذلك عدم تسرب هذه الحقول من الدفعات المتداخلة.
- مراجعة `.github/workflows/tejarty-test.yml`: التشغيل اليدوي فقط ما زال قائمًا؛ وظيفة PostgreSQL 16/18 تعتمد على نجاح جميع الوظائف السابقة (الاختبارات غير-PostgreSQL، CodeQL، Gitleaks، Windows، Android وأي مهام إصدار ذات صلة)، وبذلك تظل آخر مرحلة. لم يتم تشغيل الـWorkflow.
- مراجعة اختبارات الخصوصية الحالية تغطي `/api/auth/me` وملف العميل وكشف الحساب وقوائم/تفاصيل الطلبات، وأضيف الآن مسار الفواتير والدفعات. يظل التحقق الشامل من كل استجابات API في الاختبار النهائي، ولا نعلن اجتياز الخصوصية قبل التنفيذ.
- commits: `30454f7548ae22df523c3108e6d35a62ecd72969`.
- **الحالة:** أضيفت تغطية الاختبارات، ولم تُشغّل. لا تغييرات على قواعد الصلاحيات أو البيانات.
## 9. إصلاحات تدقيق إضافية — 2026-12-28

- **حماية الطباعة:** تم إصلاح فجوة في src/utils/wysiwygPrint.ts: كان تنظيف سمات HTML يمر على العناصر التابعة فقط، ولا يفحص عنصر المعاينة الجذر نفسه؛ أصبح التنظيف يفحص الجذر وكل العناصر التابعة قبل تحويل المعاينة إلى HTML مستقل. أضيف حارس regression في server/tests/wysiwygInvoicePrintTests.mts. لم يُشغّل الاختبار بعد.
- **نشر المتجر:** كان handlePublish يتجاهل فشل publishMarketingCatalogApi عبر catch(() => null) ثم يعرض نجاحًا يوحي بأن الواجهة والعروض والأقسام والبانرات كلها نُشرت. تم إصلاحه: لا يعلن نجاح النشر التسويقي إلا بعد استجابة ok: true، ويعرض حالة نشر جزئي واضحة عند فشل كتالوج التسويق. كما أصبحت حالات الانشغال للحفظ والنشر والتحديث تُغلق عبر finally حتى لا تبقى الأزرار معلقة بعد أخطاء الشبكة. أضيفت حواجز regression مصدرية في server/tests/storefrontAndLocationTests.mjs. لم تُشغّل بعد.
- **الجدول الأفقي:** المراجعة المصدرية الحالية تؤكد أن UnifiedDataTable يستخدم حاوية overflow-x-auto وأن awlad-single-row-table له قاعدة CSS فعلية في src/styles/design-system.css تمنع التفاف الخلايا. هذا يغلق ملاحظة غياب CSS على مستوى المصدر فقط؛ المعاينة البصرية على المتصفحات والأجهزة ما زالت غير منفذة.
- **اسم محرك القوالب:** لا يوجد ملف باسم src/utils/invoiceTemplateEngine.ts في شجرة main الحالية. ملفات الطباعة الفعلية تشمل src/utils/dualInvoicePrint.ts وsrc/utils/wysiwygPrint.ts؛ لا يُنشأ ملف بديل أو تُعاد تسمية ملفات دون حاجة مثبتة.
- **تبويبات المتجر القديمة:** تبويبا banners وoffers القديمان ما زالا يعرضان محررات فعلية مستقلة عن لوحات marketing_*. لم تُحذف أو تُدمج؛ يلزم تحليل تطابق الحقول ومصادر التخزين ومسارات عرض العميل قبل أي توحيد حتى لا تضيع بيانات أو وظيفة قديمة.
- **رأس الفرع بعد الإصلاحات المصدرية المذكورة:** تُراجع قيمة HEAD من GitHub قبل أي تشغيل اختبارات. لا يوجد حتى الآن إثبات تشغيل لهذه الإصلاحات أو نجاح TypeScript/Build/CI عليها.
## 10. إصلاح تجاوز نطاق خط السير في الطلبات — 2026-12-28

- كشفت مراجعة أعمق لمسارات عرض تفاصيل الطلب وتحديث التوصيل فجوة صلاحيات: كانت هذه المسارات تفحص خط السير فقط عندما تكون هناك routes معرفة (`scope.active`). إذا لم توجد routes إطلاقًا، كان الشرط يتجاوز التحقق، رغم أن سياسة المشروع تسمح في هذه الحالة فقط بالعملاء الذين لا يحملون خط سير معيّنًا.
- تم توسيع فرض نطاق خط السير في PostgreSQL وJSON داخل `ordersStore.js` ليشمل إنشاء طلب العميل بواسطة المندوب، قائمة الطلبات وتفاصيلها، تعديل/إلغاء الطلب المعلق، الدفعات المقدمة، تحديث مراحل الطلب والتوصيل والتحصيل. عند عدم وجود خطوط، لا يُسمح إلا بالعملاء غير المعيّنين إلى خط؛ وعند وجود خطوط، يُسمح فقط بخط نشط مسند للمندوب وعميل مفعّل. تستخدم استعلامات PostgreSQL `account_status`، وتُفضّل مرايا JSON حقل `accountStatus` مع دعم الأسماء القديمة.
- أضيف اختبار regression في `server/tests/orderStageLifecycleTests.mjs` يغطي قواعد نطاق الخط النشط وغير النشط، ووجود الحواجز المصدرية في الإنشاء والقائمة والتفاصيل والتعديل والإلغاء والدفعات المقدمة ومراحل الطلب، إضافة إلى ملكية مفاتيح منع التكرار في طلبات العملاء والدفعات المقدمة. الاختبار لم يُشغّل بعد.
- **الحالة:** الإصلاح والاختبار أُضيفا مباشرة إلى `main`، لكن لم يتم تشغيل الاختبار بعد؛ لا توجد نتيجة PASS حتى الآن.
## 11. استعادة سجل آخر ثلاثة أسعار فعلية في فاتورة تحضير المندوب — 2026-12-28

- أثناء مراجعة متطلبات الطباعة ومصدر التنفيذ الفعلي، وُجد أن renderLastThreePricesHtml كانت موجودة لكنها لا تُستدعى، كما أن نافذة الطباعة لم تكن تمرر سجل الأسعار إلى محرك الفاتورة.
- تم ربط نافذة الطباعة بدالة DataContext.getCustomerPriceHistory التي تستخدم مصدر الخادم المعتمد وتدمج العمليات المحلية المعلقة، مع fallback محلي عند انقطاع الاتصال؛ لم نعد نعتمد على مسح قائمة الفواتير المحملة جزئيًا كمصدر وحيد.
- تمت إضافة محول mapCustomerPriceHistoryToRepPrint لربط معرف المنتج باسمه، وأخذ أحدث ثلاثة سجلات فقط، واستبعاد الفاتورة الحالية إذا ظهرت ضمن التاريخ، ثم عرض الأسعار تصاعديًا حسب سعر الوحدة مع التاريخ والكمية والوحدة ورقم الفاتورة.
- الجدول يظهر في فاتورة تحضير المندوب فقط؛ نسخة العميل المجمعة لا تعرض أسماء المنتجات أو سجل الأسعار أو الباركود. تظل معالجة الاستبعادات الأساسية (الفواتير غير المؤكدة والعروض والهدايا والمرتجعات) ضمن مصدر سجل الأسعار الحالي.
- أضيف اختبار انحدار في server/tests/dualInvoicePrintTests.mts للتحقق من ربط المنتج، الاقتصار على ثلاثة سجلات، استبعاد الفاتورة الحالية، ترتيب العرض، وعدم تسريب سجل الأسعار إلى نسخة العميل.
- الملفات: src/utils/dualInvoicePrint.ts وsrc/components/common/DualInvoicePrintModal.tsx وserver/tests/dualInvoicePrintTests.mts.
- commits: 2dd5dbcd524655b02ac905bb81d577d415fc8855 وe4afffceefe9429f19c81179962c24802cc821d3 و356509d1558e2d47410f68361e06f5a9c1724b34 و1bcd5190d542b3d90cdb3ca36d84b85fd0436544 وb29380a935c1ca37053ce983d78d26544238b4df وa6568f588e911e00ab92ea280d0c6bec4ab17031 و374ef875ad8214978acca1b158c8c649b5da0025 وb2e6b3539f92210c000a93a87804fe6a102573db و7d4f14894a2a8ad3a0187757e745f119ec7cb8f0 وf215daeec616634dcdefeaab7977ac710595daa8 وfcfb9ecbf7a06ad3c93f50d65b12fa4babbc4116 و6e0885038151ad7ade67e0ce02a1e476e10a2952 وb0394e8b7c04470d3a3713cf840cc9112b1a68d1 و4ec912c4076790e9b5ab0f7ecca6e75bde9a1dcc و164838d112440138d865910146dd48c1d0ced38b و669605e2cdbdb3071d280cf7e58adfd0aefeefd1 و35a3180ab3eb09a4c7b243de6b4341cadbd14a33.
- **الحالة:** تعديل المصدر وربط البيانات واختبار الانحدار موجودة على main. لم يتم تشغيل الاختبار أو بناء الواجهة بعد؛ لا توجد نتيجة PASS حتى الآن.
## 12. منع تجاوز صلاحية سجل أسعار العميل عبر التخزين المحلي — 2026-12-28

- كشف التدقيق أن DataContext.getCustomerPriceHistory كان يعيد بناء سجل الأسعار محليًا عند أي فشل من API، بما في ذلك HTTP 403 الناتج عن منع canViewCustomerPriceHistory؛ وهذا كان قد يحول رفض الصلاحية من الخادم إلى كشف بيانات من ذاكرة العميل.
- تم إصلاح السلوك: رفض 401/403/404/429 أو FORBIDDEN_PRICE_HISTORY يعيد سجلًا فارغًا ولا يستخدم fallback محليًا، كما أن وجود رفض صريح للصلاحية في currentUser يمنع القراءة المحلية حتى دون اتصال.
- أخطاء الشبكة/الخادم المؤقتة غير المرتبطة برفض الصلاحية ما زالت تسمح بالـfallback المحلي لتوافق وضع offline، دون تغيير قواعد صلاحيات الخادم.
- أضيف regression source guard إلى server/tests/securityCompletionTests.mjs للتحقق من أن رفض الصلاحية يسبق أي local fallback، وأن المنع الصريح يُحترم.
- الملفات: src/context/DataContext.tsx وserver/tests/securityCompletionTests.mjs.
- commits: 9a6c897f2719879873fff474c5a2e1cc7d843b8e و933fbfd4c8fb45dea8515f5c567a128a1ac0593c وfa491c6adba48db30eaaf441a8d885f1332a9f87 و794f91d18b1f1063f7609fe1724efbb9b0cfa0ff.
- **الحالة:** إصلاح المصدر واختبار الانحدار موجودان على main؛ لم يتم تشغيلهما بعد.

- متابعة ربط التسوية: تمت مواءمة مسار JSON مع PostgreSQL؛ أصبحت قيود `financialTransactions` تُربط باستخدام معرف مستند العملية ومعرف المستند المالي المصدر المحلول (عند اختلافهما)، مع عدم استبدال أي ربط تحويل سابق. هذا تعديل كود فقط ولم يُختبر بعد.

- متابعة إضافية 28-12-2026: أصلح مصنف نتائج مشغّل الاختبارات؛ لم يعد يعتبر أي سطر `[SKIP]` داخل مخرجات suite سببًا لتخطي suite كاملة، بل يشترط أن يكون أول سطر غير فارغ هو علامة التخطي الصريحة. أضيف helper مستقل واختبارات وحدات للحالات (skip صريح، skip فرعي بعد بدء suite، output عادي وفارغ). لم تُشغّل الاختبارات بعد.
- متابعة ربط التسوية: أزيل شرط كان يمنع PostgreSQL من محاولة ربط القيد المالي بمعرف مستند العملية عندما لا يتوفر معرف مستند مصدر محلول؛ أصبح يطابق مسار JSON باستخدام كل المعرفات المتاحة فقط، مع إبقاء شرط عدم استبدال ربط سابق. لم تُشغّل اختبارات التسوية بعد.

- تدقيق الطباعة 28-12-2026: تم إصلاح تعارض بين عقد فاتورة العميل المعتمد (أربعة أعمدة ثابتة: المجموعة/إجمالي الكمية/الوحدة/إجمالي القيمة) وبين إعدادات الطباعة التي كانت تسمح بإخفاء أعمدة، ما قد ينتج فاتورة بثلاثة أعمدة أو أقل. الإعدادات ما زالت تتحكم في ترتيب الأعمدة وعروضها، لكن الأعمدة الأربعة تظل ظاهرة. أضيف regression test لإعداد يخفي ثلاثة أعمدة. لم يُشغّل الاختبار أو اختبار طباعة بصري بعد.

- تدقيق Preflight 28-12-2026: أضيفت فحوصات static ضمن هدف PostgreSQL للتأكد من وجود عمودي ربط التحويل في عقد CORE_REQUIRED_COLUMNS وschema.sql، ومن وجود migration الإضافية المتتبعة v42 في postgres.js. صُحح نمط المطابقة بعد مراجعته نصيًا. لم يتم تشغيل preflight أو أي اختبارات بعد.


## 2026-12-28 — Preserve credit balances on printed customer invoices
- Customer invoice financial summary now displays non-zero negative previous/current balances as well as positive debit balances; negative balances represent customer credit and must not disappear from the printout.
- Added a regression case for negative previous and current balances in `server/tests/dualInvoicePrintTests.mts`.
- Commits: `83f65d9b716f5d4174c383dae0963c1b3292f117` (logic), `344f614f9420a9af80262fa37106301a747487c5` (regression test).
- Tests have not been run; visual print verification remains pending.


## 2026-12-28 — Unified print page-fit settings across roles

- The customer print layout is now the shared page-fit source for customer, representative, and admin print jobs: paper margins, font sizes, line height, row height, spacing, alignment, wrapping, and logo sizing are resolved consistently.
- Representative/customer content remains distinct: role-specific table column widths and custom designer elements are preserved; admin custom elements remain isolated.
- Added a regression test with deliberately conflicting representative margins/font sizes to ensure all roles inherit the same page geometry while representative columns remain role-specific.
- This addresses configuration drift between print roles; it does not prove every real printer/driver renders every document without clipping. Physical A4/80mm/58mm print validation and the full test suite remain pending.
- Commits: `89bcf3b5ff82ed5b543a58093e306884ad043a9a`, `ca9f0f9a5ae1e96e6e3115e2d6e1142cf7ca57a9`.

## 2026-12-28 — Prevent long print text from being clipped

- PDF/export print CSS no longer uses `white-space: nowrap; overflow: hidden` for general printable content when the wrap preference is disabled; it wraps long text within the configured paper width.
- Dual customer/representative invoice HTML also always wraps non-numeric text inside the paper width. Numeric amount cells retain their dedicated LTR formatting.
- This prioritizes complete readable output over the old no-wrap preference, which could clip text or push it outside narrow thermal paper.
- Added a source-level regression guard in `globalPrintingSystemTests.mts`.
- Commits: `a6f3bba85652d468f89492133199584e547e0890`, `e84034bf01d2fa1f451dd9334307a15ed34b0506`, `c6ccf0605af5bd40a3b453680af872ad45bfd17a`.
- Physical A4/80mm/58mm print validation and automated test execution remain pending; this source change alone does not prove every printer driver paginates identically.

## 2026-12-28 — Custom print, PDF, and CSV positive-only display follow-up

- Audited custom renderers that bypass the shared locale formatter: `PrintDocument.tsx`, `PdfExporter.ts`, `ExcelExporter.ts`, and the customer invoice HTML branch in `dualInvoicePrint.ts`.
- `PrintDocument` now renders money as a positive magnitude, removes the leading minus from manual discounts, labels customer balances as debt or credit, and labels statement running balances as debit/credit/settled.
- PDF custom numeric print fields and numeric CSV cells now export positive magnitudes.
- Customer consolidated invoice printing now labels previous/current balances as customer credit or customer debt rather than showing an unlabeled signed balance.
- Item lifecycle loss export values are now positive magnitudes under the explicit loss column.
- Added source-level regression guards for the custom print/PDF/CSV paths and updated thermal invoice expectations for explicit credit/debt labels.
- Commits: `2b83d104be35c5345e989e399f45f3f16934b721`, `69a976beb289245472964dffeefb4d6fc6786f11`, `347fc94b8ff988ad6f19bd4cb17d69b1cafbdc90`, `8f38d958b07b04622de6365943c816f402a36726`, `5aba25129685f615deb0775827ac118179fdba53`, `af48d93091e6c6f1d39d504cbac07e61fb3e523a`, `0912c640d118513a5b3041bec64f4f6901596d78`, `840d662c1232e45d8ae88a26906890860b214045`.
- Tests/build/print hardware were not run. Numeric CSV/PDF custom values are exported as positive numbers; adjacent headers/labels must convey the semantic type. This follow-up does not yet certify every custom export implementation or externally generated report.

## 2026-12-28 — Project-wide positive-only numeric display

- Centralized the display rule in `formatLocaleNumber`: finite values are rendered as non-negative magnitudes. This affects financial amounts across finance, customer/supplier statements, cashboxes, representative custody and transfers, reports, purchase/sales screens, owner accounts, and customer payment plans wherever the shared formatter is used.
- Kept transaction direction and semantic labels in their surrounding UI (for example collections/payments, deposits/withdrawals, customer debt/customer credit, supplier payable/advance, and incoming/outgoing custody rows); the change does not alter stored values, calculations, sorting, APIs, or accounting signs.
- Removed an explicit minus prefix from the below-cost/loss amount display; the loss category/column supplies the meaning.
- Added contextual labels for cashbox deficits and negative report balances, and changed report profit labels to "loss" when the underlying result is below zero; displayed magnitudes remain positive.
- Updated legacy dual-invoice print summary fields to use the same positive-magnitude formatter, in addition to the newer customer/representative print totals.
- Added regression assertions that negative values format identically to their positive magnitudes.
- Commits: `3b637421689bc32f109ee9ce6f7cd8a5b7deabdf`, `97f4ad66e819102a65109c83901d55aedc311332`, `6d1e333a77aa0aeef2075c580a5658f570fdffdc`, `341c2a80207eeb18318d3a6d81cedbb4d13da3f4`.
- This is a broad shared-display rule, not yet a claim that every custom renderer/export/PDF or externally generated report has been audited. No test suite, PostgreSQL integration test, build, or print hardware test has been run.

## 2026-12-28 — Positive-only financial amounts in dual invoice printing

- Updated the shared invoice-print financial formatter so every displayed financial amount in the representative and customer invoice totals is rendered as a non-negative magnitude; accounting values and their stored signs are not modified.
- Previous/current balances retain their semantic distinction through explicit labels: customer debt for positive balances and customer credit for negative balances. The numeric amount is shown without a minus sign.
- Manual discount is now printed as a positive amount without a leading minus sign; the row label identifies it as a discount.
- Updated regression coverage to assert positive-only previous/current balance and discount display, plus the explicit customer-credit label.
- Commits: `c2bb2b810c3f68fef12197a981dede351310d530`, `80a22f2a084e8cc900e8682bfd4683c584ba03ec`, `6b62e4b2d1e5549b861573ff65211a7886acac6a`, `893438559afab5a57f7fb36aa9bc3fc414ae89dd`.
- Tests and visual printing have not been run; this is a source-level implementation and regression-test update only.

## 2026-12-28 — Strict real-PostgreSQL suite cannot be sliced out
- Fixed `scripts/run-all-server-tests.mjs`: when `--require-real-pg` is active, a selected `--slice` that omits `postgresRealIntegrationTests.mjs` now fails immediately instead of silently running without the required database suite.
- Added source-guard regression assertions in `server/tests/testRunnerSkipDetectionTests.mjs`.
- Strengthened transfer settlement E2E assertions to verify that the authorized transfer ledger exposes its financial transaction collection and that every returned financial row belongs to the requested transfer.
- Commits: `36b96f35b57ec59f23e413e5157fa9498acc453a`, `877559bb6494e00bf995be1ed979bd8c1a051799`, `49ccbbe7272e69105d71138295362a9201cca662`.
- Tests have not been run. The new E2E assertion remains pending execution against the real server/database test harness.

## 2026-12-28 — Bind PostgreSQL workflow preflight to actual dump/restore usage

- Updated `scripts/ci-preflight.mjs` so isolated temporary-directory and EXIT cleanup checks apply to any workflow containing `pg_dump` or `pg_restore`, rather than only a historical `ci.yml` filename.
- Updated `server/tests/ciPreflightTests.mjs` to use the unified `tejarty-test.yml` fixture and include real dump/restore command tokens, preserving regression coverage for the active workflow shape.
- Source and fixture were verified through GitHub after commit; tests and workflow were not executed in this change window.


## مراجعة مطابقة المتطلبات — 2026-12-31 (HEAD: 0f52cf0cdb76deea2026b2523d3799ade38e54fd)

هذه مراجعة مصدرية حديثة على `main`. لا تُعد نتيجة تشغيل أو اختبارًا آليًا.

### بنود ظهرت في المصدر الحالي
- **Windows cloud client:** إعداد Electron المعبأ يوجّه Windows إلى DockHosting افتراضيًا، ولا يسمح بالخادم المحلي إلا بموافقتين بيئيتين صريحتين. سكربت NSIS لا يحذف قواعد بيانات PostgreSQL أو مجلدات بيانات المستخدم. ما زال يلزم بناء وتثبيت وترقية وإزالة فعلية على Windows.
- **Android:** `applicationId` ما زال `com.awladselim.erp`، وWorkflow الاختبار يضبط `VITE_API_BASE_URL` على عنوان DockHosting. لا يوجد إثبات APK على HEAD الحالي أو تحديث فوق نسخة مستخدم قائمة.
- **المزامنة:** اختبارات الحراسة المصدرية تفرض الإرسال/الاستلام اليدوي للعمليات التجارية والمالية للمندوب، مع تحديث Windows الدوري بنمط pull-only واستثناء العمليات المالية واليدوية. النتيجة التشغيلية على HEAD الحالي لم تُثبت.
- **التحويلات:** إصلاح التحويل القياسي أصبح ترحيلًا فوريًا، بينما يظل `custody_dispatch` و`rep_to_rep` ثنائيي المرحلة. تمت إزالة المتغير غير المستخدم في commit `0f52cf0`. لم تُشغّل اختبارات PostgreSQL 16/18 بعد هذا الإصلاح.
- **التقرير:** تمت مراجعة `TABLE_COLUMNS` وخريطة القيم في تصدير Excel وPDF وخلايا جدول العرض الفعلية في `ReportsView.tsx`. الأعمدة المطلوبة موجودة كأعمدة مستقلة: المرتجع، الصافي، تكلفة الوحدة، إجمالي التكلفة، المدفوع، المتبقي، حالة السداد، حالة المستند، ونسبة الخصم، مع إخفاء أعمدة التكلفة/الربح عن المندوب. لم يظهر من هذا الفحص عيب محاذاة أو عمود مفقود في المصدر الحالي؛ يلزم فقط اختبار البيانات الفعلية والتصدير بصريًا في مرحلة الاختبار.
- **المعاينة:** مدخل المعاينة موجود تحت إعدادات تطبيق الموبايل، وحالة السلة والمفضلة والتبويب محلية للمعاينة. لكنها ليست بعد بيئة محاكاة كاملة لتبديل دور العميل/المندوب ببيانات اصطناعية مستقلة.
- **لوحة الموبايل للموظفين:** أقسام المبيعات والمشتريات والعملاء/الموردين/المناديب موجودة بالتجميع المتفق عليه، ومناديب الإدارة لهم مدخل منفصل بصلاحية `canManageReps`.
- **التحصيل:** مسار تحصيل المندوب يحوّل القيد إلى عهدته النقدية بدل درج الشركة، ويحفظ بيانات العميل وطريقة الدفع ورقم إيصال العهدة. يلزم إثبات دورة التحصيل ثم تسليم النقدية للإدارة على PostgreSQL الحقيقي.
- **تسجيل العميل والتفعيل والطلبات:** توجد اختبارات مخصصة للتفعيل والإشعارات، ويوجد ترشيح لأوامر التحويل المتاحة للمندوب. لا تُعد هذه المسارات مغلقة حتى تشغيل الاختبارات السلوكية على HEAD الحالي.
- **الطباعة:** تغييرات صفوف بيانات الفاتورة أزالت عرض نوع البيع من قالب الطباعة وأبقت التاريخ/الوقت وبيانات العميل/الهاتف في صفوف منظمة. المصمم يحتوي تحريكًا وتغيير حجم وعناصر مرتبطة بمصادر بيانات مسموحة. لا يوجد إثبات طباعة فعلية على A4 و58mm وXprinter XP-Q805K 80mm أو القص التلقائي.
- **لوحة المتابعة:** إزالة مخطط «حركة المبيعات والمشتريات» لا تعني إزالة خيارات نطاق التاريخ مثل «آخر 7 أيام»؛ هذه ما زالت خيارات تصفية وليست المخطط المحذوف.

### بنود لا تزال غير مغلقة
1. **النسخ الاحتياطي الخارجي اليومي:** الموجود في المستودع أداة نسخ/استعادة PostgreSQL إلى مسار ملفات محلي. لم أجد مسار رفع آلي مستقل إلى Cloudflare R2 أو خدمة خارج DockHosting، ولا نسخًا يومية للوسائط مع اختبار استعادة خارجي. لا يجوز اعتبار النسخ اليومي لدى مزود الاستضافة بديلًا عن النسخ المستقل.
2. **تقرير الحركات الكامل:** بنية الأعمدة والربط بين الجدول وExcel وPDF موجودة في المصدر الحالي. تبقى مطابقة القيم الفعلية لكل نوع حركة في PostgreSQL وJSON، ومراجعة الإجماليات والتصدير ضمن الاختبارات النهائية؛ لا يوجد خلل مصدر مؤكد في ترتيب الأعمدة بعد اختبار الحراسة المضاف.
3. **ترحيل قاعدة AWLAD القديمة:** لا يوجد معالج ترحيل تنفيذي آمن. يظل محجوبًا إلى أن تتوفر نسخة قاعدة المصدر/المخطط الفعلي واعتماد خريطة التحويل؛ لا تُنشأ بيانات أو خرائط تحويل افتراضية.
4. **تغطية العناوين:** قاعدة الوحدات الإدارية لا تضمن كل العزب والنجوع والشوارع والبلوكات؛ يجب استمرار دعم إدخال الحي/العنوان يدويًا وعدم الادعاء بتغطية كاملة.
5. **المعاينة:** استكمال محاكاة الأدوار ببيانات تجريبية معزولة، إذا كان المطلوب محاكاة كاملة، مع منع أي طلب كتابة أو تأثير على بيانات الإنتاج.
6. **التحقق النهائي:** لم تظهر أي GitHub Actions runs أو status checks مرتبطة بـHEAD الحالي `0f52cf0`. لذلك لا يوجد حاليًا إثبات TypeScript أو Build أو اختبارات شاملة أو Windows EXE أو Android APK أو PostgreSQL 16/18 على هذا الرأس.
7. **الاعتماد الخارجي:** نجاح الطباعة الفعلية، التحديث فوق تثبيت Windows/Android سابق، والنسخ/الاستعادة يتطلب بيئات وأجهزة أو بيانات اعتماد خارجية غير متاحة من المستودع وحده.

### ضابط الحالة
- لا تُحوّل أي بند مما سبق إلى PASS بناءً على وجود كود أو اختبار مكتوب فقط.
- لا تُشغّل أو تُعدّل قاعدة الإنتاج، ولا تُنفّذ migration أو نشرًا إنتاجيًا أثناء الإغلاق.
- كل التعديلات البرمجية التالية تظل مباشرة على `main` فقط، دون فروع أو PRs جانبية.


### متابعة إصلاح التقرير — 2026-12-31
- تم إصلاح تكرار اسم العميل في عمود «الصنف / المستند» لفواتير البيع والشراء؛ أصبح العمود يوضح نوع المستند، بينما يظهر العميل/المورد في عموده المستقل. ونُفذ نفس الفصل لمستندات المرتجعات.
- أضيفت حماية اختبارية في `comprehensiveReportsTests.mjs` للتحقق من أن صف فاتورة البيع يعرض «فاتورة بيع» في عمود المستند، ويحافظ على اسم العميل في عمود الطرف.
- تم استكمال حقول المجموعة والتصنيف في صفوف أصناف المرتجعات لمساري PostgreSQL وJSON حتى لا يظل عمود المجموعة فارغًا لهذه الحركات عند توفر بياناته.
- هذه إصلاحات مصدرية على `main` فقط؛ لم يتم تشغيل الاختبار بعد، فلا تُسجل كـPASS قبل تشغيل الدفعة النهائية.


## تحديث تنفيذ 31-12-2026 — استكمال الإصلاحات على main

- فُصلت أعمدة التقرير إلى المستند والصنف والمجموعة، وربطت قيمة الصنف ببيانات الصنف المتاحة مع fallback آمن لصفوف الأصناف، وتم تحديث ترتيب أعمدة التصدير Excel/PDF واختبار ترتيب الأعمدة إلى 28 عمودًا.
- تم ربط معاينة تطبيق العملاء داخل إدارة المتجر بحالة محلية فعلية للسلة والوحدات والمفضلة والتنقل؛ تظل عمليات الشراء/الحفظ المالي غير قابلة للتنفيذ من المعاينة ولا تُغيّر حساب عميل حقيقي.
- أزيل تجميع بيانات رسم آخر 7 أيام غير المستخدم من لوحة التحكم، مع الإبقاء على البيانات الأصلية والتقارير.
- تم دمج فحص صحة DockHosting للقراءة فقط داخل Workflow النهائي الموحد، وحذف Workflow التحقق المكرر؛ بقي Workflow الاختبارات والبناء النهائي يدوي التشغيل فقط.
- لا تزال هذه التغييرات غير مختبرة على رأس الفرع بعد؛ لا توجد نتيجة PASS أو build مؤكدة لهذه الجولة. يلزم تشغيل Workflow الموحد بعد اكتمال التنفيذ، ثم إكمال اختبارات الأجهزة الفعلية وPostgreSQL الحقيقي كما هو موضح أعلاه.

## تنفيذ مباشر — 2026-12-31 — حماية هوية Android أثناء Capacitor Sync

- كشفت المراجعة أن `android/app/build.gradle` يحافظ على `applicationId com.awladselim.erp`، بينما Capacitor يحدد هوية Android بصورة مستقلة في `capacitor.config.ts`. أي انحراف بينهما قد يجعل `cap sync android` يعيد كتابة هوية الحزمة ويكسر التحديث فوق تثبيتات العملاء الحالية.
- أضيف فحص preflight يقارن `ANDROID_APP_ID` في Capacitor مع `applicationId` المعتمد، ويفشل مبكرًا عند اختلافهما.
- أضيفت حالة اختبار مستقلة تثبت رفض هوية Capacitor غير المطابقة.
- الملفات: `scripts/ci-preflight.mjs` و`server/tests/ciPreflightTests.mjs`.
- commits: `316dce644258a39398905bde259fe172c31347ba`، `30595ffbe7198205487c8f15d4da7c27bcffc691`، `cd813e95375b648a44798828334bab9ee2b9bf49`، `55751dd0e1ec47ef21d4c5755d8d64bfe79f5e83`.
- **الحالة:** التغيير واختبار الانحدار موجودان على `main`. لم يتم تشغيل الاختبارات أو preflight أو أي build؛ سيظل ذلك مؤجلًا لمرحلة الاختبار الشامل المتفق عليها.

## إصلاح أمان مثبت Windows — 2026-12-31

- تم تحديد سبب مؤكد لرسالة SmartScreen المحتملة: إعداد Electron Builder السابق لم يكن يحدد هوية Authenticode، وكان Workflow Windows يبني ملفات EXE دون توقيع. لا يعني ذلك وحده أن الملف خبيث؛ SmartScreen يعتمد على سمعة الناشر وبصمة الملف.
- أضيف مسار توقيع Windows باستخدام PFX مخزن حصريًا في GitHub Actions Secrets، مع التحقق من وجود المفتاح الخاص وصلاحية الشهادة وCode Signing EKU.
- أصبح Workflow يتحقق من توقيع Setup وPortable النهائيين. ملفات CI غير الموقعة تُعلّم بوضوح أنها للاختبار فقط وغير صالحة للتوزيع. نشر Windows الإنتاجي يتوقف إذا لم تكن أسرار الشهادة موجودة أو لم تكن توقيعات EXE صالحة.
- أضيف الدليل `WINDOWS_CODE_SIGNING_AND_DEFENDER.md` موضحًا أسماء الأسرار وسياسة التعامل مع Microsoft Defender دون تعطيل الحماية أو إضافة استثناءات.
- **الحاجز المتبقي:** يجب على مالك المستودع توفير شهادة Authenticode حقيقية موثوقة وإضافة `WINDOWS_SIGNING_CERTIFICATE_BASE64` و`WINDOWS_SIGNING_CERTIFICATE_PASSWORD` في GitHub Actions Secrets. لا يمكنني شراء الشهادة أو إنشاء هوية ناشر موثوقة بدلًا من المالك.
- **تشخيص Defender الحقيقي:** لم يتوفر اسم التهديد أو ملف EXE المحدد الذي أظهر رسالة الفيروس؛ لذلك لا أصف التنبيه بأنه false positive ولا أعتبره محلولًا نهائيًا. عند وجود كشف Defender فعلي، يجب إرسال نفس الملف وبصمته إلى Microsoft للمراجعة قبل إعادة توزيعه.
- لم يتم تشغيل أي اختبار أو بناء أو Workflow ضمن هذه التعديلات.


## متابعة إصلاحات التقارير — 2026-12-31 (تنفيذ فقط، دون اختبار)

- أضيفت أعمدة تكلفة الوحدة وإجمالي التكلفة والمدفوع والمتبقي وحالة السداد وحالة المستند ونسبة الخصم إلى جدول التقرير وتصديري Excel وPDF.
- مصدر التكلفة هو costValue الفعلي، وتكلفة الوحدة تقسم على baseQuantity عند توفرها؛ لا يتم اشتقاق ربح أو تكلفة من بيانات غير موجودة.
- حُجبت أعمدة التكلفة من تقارير المندوب في الجدول والتصدير، مع إبقاء أعمدة المدفوع والمتبقي والحالات المتاحة.
- أضيفت حماية مصدرية لاختبار ترتيب الأعمدة وعددها (35) وعدم كشف التكلفة للمندوب.
- **لا تزال كمية المرتجع وصافي الكمية لكل سطر بحاجة إلى ربط دقيق بمصدر مرتجعات الفاتورة في مساري SQL وJSON قبل إضافتهما؛ لن يتم عرض أرقام افتراضية.**
- لم يتم تشغيل الاختبارات أو TypeScript أو builds؛ هذا تنفيذ على main فقط.


## متابعة ربط المرتجعات بتقرير الأصناف — 31-12-2026

- أضيف ربط كمية المرتجع لكل سطر فاتورة باستخدام مرجع الفاتورة الأصلية ومعرّف الصنف ونوع الحركة، مع تجميع الكمية المرتجعة بوحدة الأساس ثم تحويلها لوحدة سطر الفاتورة؛ لا تُخلط مرتجعات فاتورة أخرى أو وحدات غير متوافقة.
- أضيفت حقول `returnedQuantity` و`netQuantity` وحقول وحدة الأساس إلى صفوف أصناف الفواتير في مخزن التقارير، وأضيفت أعمدة «المرتجع» و«الصافي» إلى جدول التقرير وتصديراته.
- أضيف اختبار انحدار في JSON Ledger وPostgreSQL pg-mem للتحقق من مرتجع جزئي مرتبط بفاتورته الأصلية.
- **الحالة:** تغييرات مصدرية فقط على `main`. لم يتم تشغيل الاختبار أو TypeScript أو build. يلزم التحقق النهائي قبل اعتماد النتيجة.

- مراجعة اتساق ترتيب الأعمدة بعد الإضافة: تم ضبط خلايا الجدول لتطابق ترتيب العناوين (الكمية ← المرتجع ← الصافي ← الوحدة)، وتحديث عقد اختبار الأعمدة من 35 إلى 37 مع فحص ترتيب الخلايا وتصدير القيم. لم يتم تشغيل الاختبار.

- مراجعة أمن كلمات المرور: تم إصلاح نموذج تغيير كلمة المرور الشخصية ونموذج إنشاء/تعديل حساب المندوب اللذين كانا يقبلان 4 أحرف في الواجهة رغم أن الخادم يشترط 6؛ أصبحت الواجهتان متطابقتين مع تحقق الخادم، وأضيف حارس انحدار ثابت. لم يتم تشغيله.


## تنفيذ مشاركة الفاتورة كصورة — 31-12-2026

- تم استبدال مسار مشاركة HTML الاحتياطي على Android بمسار يحاول تحويل مستند المعاينة النهائي إلى JPEG ثم مشاركته بامتداد `.jpg` وMIME `image/jpeg`.
- التحويل يحافظ على HTML/CSS والصور المضمّنة من نسخة المعاينة، ويضع حدودًا لحجم الصورة لتجنب استهلاك ذاكرة غير محدود؛ إذا فشل التحويل تظهر نتيجة فشل بدل مشاركة ملف HTML على أنه صورة.
- أضيفت حراسة مصدرية في `wysiwygInvoicePrintTests.mts` لمسار JPEG ونوع الملف.
- **الحالة:** لم يتم تشغيل الاختبار أو تجربة التحويل على Android/WebView فعلي؛ دعم SVG foreignObject وجودة الخطوط والصور يحتاجان اختبار الجهاز في المرحلة التي يتولاها المستخدم. لا أعتبر مشاركة JPG ناجحة فعليًا قبل ذلك.


## 12. جعل سجل تهيئة المدير ذريًا مع إنشاء الحساب — 2026-12-31

- أثناء مراجعة مسار المدير الأول، ظهر أن إنشاء حساب المدير وقفل التهيئة كانا داخل معاملة PostgreSQL، لكن كتابة سجل التدقيق كانت تتم بعد اكتمال المعاملة وبشكل best-effort؛ أي أن فشل سجل التدقيق لا يرجع إنشاء الحساب.
- تم نقل recordAuditLog إلى داخل معاملة إنشاء المدير وتمرير نفس اتصال المعاملة client. أصبحت كتابة سجل التدقيق وإنشاء المدير وقفل التهيئة ضمن عملية ذرية واحدة: إذا فشل سجل التدقيق تُلغى المعاملة كاملة بدل إنشاء مدير بلا سجل تدقيق.
- التعديل على main: 6abbcb6a821faaab268c59b949bd1d001b8c9528. أُعيد جلب المقطع من الفرع بعد التعديل للتحقق من وجود الاستدعاء داخل المعاملة وعدم بقاء الاستدعاء الخارجي المنفصل.
- لم تُشغّل اختبارات أو builds. لم يتم اختبار التزامن على PostgreSQL حقيقي. مسار JSON المحلي ما زال يكتب سجل التدقيق بعد معاملة إنشاء الحساب؛ وضع الإنتاج المعتمد PostgreSQL، ويجب إبقاء JSON خارج الإنتاج كما هو مقصود.


## 13. توحيد رسالة اعتماد طلب العميل — 2026-12-31

- تم تعديل تسمية حالة الطلب المعتمد في عرض العميل إلى «تم اعتماد طلبك» بدل «تمت المراجعة».
- تم توحيد عنوان إشعار الاعتماد في مساري PostgreSQL وJSON إلى «تم اعتماد طلبك»، مع نص يوضح أن الإدارة اعتمدت الطلب وأن التجهيز وتحديد مندوب التوصيل هما الخطوة التالية.
- لم يتم تغيير انتقالات حالة الطلب أو تجاوز إسناد المندوب وخروج الطلب للتوصيل؛ هذه خطوات تشغيلية منفصلة وليست اعتمادًا تلقائيًا للتوصيل.
- Commit: 66258b2e2239b0dd1ca6338c99f953d9180613e5. لم تُشغّل اختبارات أو builds.

## تدقيق تكميلي 31-12-2026 — حدود المزامنة اليدوية

- تمت مراجعة دورة المزامنة في `src/context/DataContext.tsx` ومحرك `src/services/syncEngine.ts` على `main` دون تشغيل اختبارات.
- تحديث Windows الدوري يعمل بوضع `pullOnly` صراحةً؛ المحرك يكوّن قائمة العمليات المراد إرسالها فارغة في هذا الوضع، ويقتصر على جلب تغييرات الخادم. كما أن تحديث الشاشة عند العودة لا يغيّر هذا القيد.
- عمليات الإرسال/الاستلام والتحويلات المحجوزة للمندوبين لا تدخل الإرسال التقني التلقائي؛ تظل محجوزة للإرسال اليدوي من شاشة الإرسال والاستلام. وحارس الخادم في `/api/sync/push` يظل طبقة دفاع إضافية.
- واجهة «الإرسال الإجباري» لا تنفذ إرسالًا تلقائيًا؛ ترجع رسالة صريحة بأن الإرسال اليدوي فقط متاح.
- لا يُعد ذلك إثباتًا سلوكيًا نهائيًا: لم تُشغّل اختبارات المزامنة أو اختبار أجهزة Windows/Android، ولم يتم اختبار انقطاع/عودة الاتصال فعليًا. تبقى هذه ضمن دفعة الاختبار التي يتولاها المستخدم.

## إصلاح متابعة الطلبات 31-12-2026 — إشعارات مراحل التوصيل

- كشف التدقيق أن انتقال الطلب إلى `out_for_delivery` أو `delivered` أو `delivery_failed` كان يُحفظ ويُسجل في سجل الحالة، لكن مسار تحديث المرحلة لم يكن يرسل إشعارًا للعميل لهذه المراحل.
- أضيف إرسال إشعار للعميل بعد نجاح معاملة تحديث المرحلة في مساري PostgreSQL وJSON، مع مفاتيح منع تكرار مرتبطة بالطلب والمرحلة وإصدار الطلب.
- نصوص الإشعارات لا تكشف اسم المندوب أو هاتفه أو ملاحظات التوصيل الداخلية: خروج الطلب للتوصيل، تأكيد التسليم، وتعذر التسليم.
- أضيفت حواجز مصدرية في `server/tests/orderStageLifecycleTests.mjs` لتغطية وجود الإشعارات في المسارين والأنواع الثلاثة. لم يتم تشغيل الاختبار أو أي build؛ يلزم التحقق في دفعة الاختبار النهائية.

## تحسين محرر حقول الطباعة 31-12-2026 — إعادة ترتيب بالسحب

- أضيف السحب والإفلات لإعادة ترتيب الحقول المخصصة داخل قائمة محرر الفاتورة، مع إعادة ترقيم `order` وحفظ الترتيب ضمن إعدادات القالب الحالية.
- بقيت أزرار التحريك لأعلى/أسفل كبديل للأجهزة التي لا تدعم السحب.
- هذا تحسين لترتيب الحقول فقط، وليس محرر Canvas حرًا: التحريك المكاني وتغيير الحجم وربط الحقول بمصادر بيانات ديناميكية ما زالت غير مكتملة، كما أن المعاينة الحالية تعرض قيم الحقول المخصصة الثابتة. لم يتم تشغيل اختبارات أو build بعد التعديل.

## حماية مسارات صور المنتجات والتصنيفات — 31-12-2026

- أضيف فحص `lstat` قبل إرجاع ملف صورة المنتج أو صورة القسم/المجموعة، ويرفض المسارات التي تشير إلى symbolic links أو ملفات ليست ملفات عادية.
- السبب: فحص المسار النصي وحده لا يمنع ملفًا رمزيًا داخل مجلد الوسائط من الإشارة إلى ملف خارج المجلد؛ وكان مسار القراءة يستطيع اتباع الرابط الرمزي.
- هذا يحمي مسارات القراءة والتصدير التي تعتمد على دوال العثور على الصور، مع الحفاظ على الملفات العادية الموجودة.
- لم يتم تشغيل اختبارات أو build؛ يلزم اختبار رفض symlink على Linux/Windows ضمن مرحلة الاختبار.

## تفضيلات إشعارات مراحل طلبات العملاء — 31-12-2026

- أصبحت إشعارات خروج الطلب للتوصيل والتسليم وتعذر التسليم تحترم إعداد العميل `orderAlerts`: إذا عطّل العميل إشعارات الطلبات فلا يُنشأ له إشعار مرحلة جديد.
- يُحل حساب العميل من سجل العميل نفسه في PostgreSQL/JSON، بدل الاعتماد على هوية منشئ الطلب؛ وهذا يمنع إرسال Push إلى جهاز المندوب عندما يكون المندوب هو من أنشأ الطلب.
- يظل الإشعار داخل التطبيق موجّهًا إلى العميل عبر `recipientCustomerId`، ويُربط بحساب العميل لإرسال Push عند وجود جهاز مسجل.
- أضيف تأكيد مصدر ثابت لهذا السلوك في `server/tests/orderStageLifecycleTests.mjs`. لم يتم تشغيل الاختبار أو build بناءً على طلب تأجيل الاختبار للمرحلة النهائية.

## حماية مجلدات الوسائط — 31-12-2026

- تم توسيع حماية صور المنتجات والتصنيفات/المجموعات والتسويق: لا يكفي فحص الملف النهائي؛ أصبحت طبقة الوسائط المشتركة `dataDir/media` ومجلد كل نوع تُفحص بـ `lstat` وتُرفض إذا كانت symlink أو ليست مجلدًا.
- إنشاء المجلدات يتم خطوة بخطوة بعد التأكد من المجلد الأب، مع دعم إنشاء `dataDir` عند أول حفظ في بيئة PostgreSQL الصارمة حيث قد لا يكون موجودًا بعد.
- أضيفت تغطية مصدرية لهذا العقد إلى `server/tests/taxonomyImagePipelineTests.mjs`. لم يتم تشغيل الاختبارات أو build.
- حد معروف لم يُدّعَ إغلاقه: فحص `lstat` ثم استخدام مسار الملف لاحقًا لا يوفر حماية ذرية كاملة من سباق filesystem (TOCTOU) إذا كان مهاجم محلي قادرًا على تبديل المجلدات/الملفات بالتزامن. يلزم اختبار تشغيل فعلي وتصميم open-handle/no-follow متوافق مع Windows وLinux قبل إعلان حماية ذرية كاملة.

## تدقيق شامل تكميلي — 2026-12-31 — نتائج وإصلاحات مثبتة على main

- **تقرير أصناف المرتجعات:** كانت صفوف تقريري أصناف مرتجع البيع والشراء تعرض كمية الحركة في عمود الكمية فقط، وتترك عمودي «المرتجع» و«الصافي» بلا قيمة، رغم أن هذين العمودين جزء من عقد التقرير. تم توحيد مساري PostgreSQL السريع وJSON بحيث تعرض صفوف حركة المرتجع كمية المرتجع بوحدة السطر ووحدة الأساس، ويكون صافي كمية صف حركة المرتجع صفرًا. كما تم ضبط إجماليات مسار PostgreSQL لتحتسب كمية المرتجع وتبقي الصافي صفرًا.
- أضيف اختبار تكاملي إلى `server/tests/comprehensiveReportsTests.mjs` للتحقق من صف مرتجع البيع وأعمدة الكمية والمرتجع والصافي ووحدة الأساس. لم يُشغّل الاختبار.
- **هامش الربح:** عند صافي مبيعات يساوي صفرًا أو أقل، لم يعد التقرير يعرض هامشًا قدره 0% وكأنه نسبة محسوبة؛ أصبح يعرض القيمة غير المتاحة (—) لأن المقام غير صالح لحساب الهامش. لم تتغير أي قيمة محاسبية مخزنة.
- commits: `7ed32ab1d57fd5c1d7232919b6ffebb613a34ffb`، `5ebb817fc1048101f54f2d6fc27e76e135db40b8`، `723df83009b7bd6e58842470244793d6da2586f1`.
- **التحقق:** أُعيد جلب الملفات بعد كل تعديل وتطابقت بصمات الملفات المحفوظة. لم يتم تشغيل Tests أو TypeScript أو Build.

### النواقص التي لا يمكن إغلاقها بأمان من المستودع وحده

- **نسخ احتياطي خارجي مستقل:** لا توجد بيانات اعتماد/وجهة R2 مفعلة أو سياسة احتفاظ معتمدة في المستودع. يلزم إعداد أسرار التخزين لدى مالك الحساب ووجهة النسخ وسياسة الاحتفاظ، ثم تجربة رفع واستعادة. لم تتم إضافة أسرار أو لمس DockHosting.
- **ترحيل AWLAD القديم:** لا توجد نسخة قاعدة/مخطط المصدر الفعلي ولا خريطة تحويل معتمدة. بناء تحويل تخميني قد يفسد الأرصدة أو المخزون؛ يظل التنفيذ محجوبًا إلى حين توفير نسخة مصدر معزولة ومراجعة المطابقة.
- **الطباعة والأجهزة:** لا يمكن إثبات القص وRTL وعدم clipping على XP-Q805K أو A4/58mm دون الطابعات وأجهزتها وتعريفاتها.
- **توقيع Windows وسمعة Defender:** يتطلب شهادة Authenticode موثوقة وأسرارها لدى مالك المستودع؛ ولا يمكن ضمان إزالة تنبيه مضاد الفيروسات دون اسم الكشف وبصمة الملف ومراجعة Microsoft.
- **اختبارات البيئة:** Windows 10/11 وAndroid SDK/Gradle وPostgreSQL 16/18 واختبارات الترقية/الاستعادة الفعلية لم تُشغّل. هذه مرحلة الاختبار النهائي وليست نتيجة نجاح.
- **مصمم الطباعة:** مراجعة `DualInvoiceLayoutSettingsPanel.tsx` أثبتت وجود تحريك مكاني للحقول/الأقسام وتغيير الحجم بالسحب (move/resize)، وليس مجرد إعادة ترتيب القائمة. بقي اختبار المعاينة والطباعة وPDF فعليًا على مقاسات الورق المختلفة. **معاينة المتجر:** `StorefrontManagerView.tsx` تحتوي معاينة موبايل وتفاعلات cart/favorites محلية لا تكتب إلى حساب العميل أو سلته الحقيقية؛ لكنها ما زالت تعتمد بيانات المنتجات/المتجر الحقيقية ولا توفر sandbox ببيانات اصطناعية أو محاكاة أدوار مستقلة. لا تُعرض بيانات الطلبات/الحساب الحقيقية داخل المعاينة قبل استكمال عزل صريح.
- **ترقية SQLite الأصلية على Android:** أضيفت ترقية additive من schema version 2 إلى 3 تفحص الأعمدة الموجودة وتضيف الناقص دون حذف الجداول أو البيانات أو `sync_outbox`. بقي التحقق التشغيلي من قواعد محلية قديمة فعلية ومراجعة توافق كل نسخ التطبيق المنشورة ضمن اختبار Android النهائي؛ لا تُجرى الترقية على بيانات مستخدم قبل اختبار نسخة معزولة.

**الحالة الصادقة:** تم إصلاح فجوة كمية المرتجعات في صفوف تقارير المرتجعات وهامش الربح غير القابل للحساب. لا تزال البنود أعلاه تتطلب بيانات/اعتماديات/أجهزة أو تصميمًا إضافيًا؛ لا يجوز وصفها بأنها مغلقة. الاختبارات والبناء والنشر لم تُنفذ.

## متابعة إصلاح ترقية SQLite الأصلية على Android — 2026-12-31

- رُفع إصدار مخطط قاعدة Android المحلية من 2 إلى 3.
- أصبح `onUpgrade` ينشئ الجداول الجديدة أولًا، ثم يفحص أعمدة كل جدول عبر `PRAGMA table_info` ويضيف الأعمدة الناقصة فقط باستخدام `ALTER TABLE ADD COLUMN`، ثم ينشئ الفهارس بعد اكتمال إضافة الأعمدة.
- الترحيل إضافي فقط: لا يحذف جداول أو صفوفًا، ولا يعيد بناء جداول قائمة، ولا يمسح `sync_outbox` أو بيانات offline الموجودة. قيود المفاتيح الأساسية/الخارجية القائمة لا يعاد بناؤها.
- أضيف حارس انحدار مصدري `server/tests/androidNativeSqliteMigrationTests.mjs` لفرض وجود إصدار المخطط والترحيل الإضافي وعدم استخدام أوامر حذف.
- الملف: `android/app/src/main/java/com/tejartystore/app/LocalSqlitePlugin.java`.
- Commit: `511947df6376c7f62a9654e2e202ea1c4bffcf90`، واختبار الحراسة: `81946763d081df729a1b49ab80c82af9bd4ec0ab`.
- **الحالة:** تم حفظ المصدر واختبار الحراسة على `main` والتحقق من إعادة جلبهما. لم يتم تشغيل الاختبار أو Gradle/Android build؛ يلزم اختبار ترقية على نسخة SQLite فعلية تحتوي بيانات وoutbox قديمة قبل اعتماد الترحيل تشغيليًا.

## حارس انحدار لترتيب أعمدة التقرير الشامل — 2026-12-31

- تمت مراجعة ترتيب عناوين `TABLE_COLUMNS` مقابل ترتيب خلايا صفوف الجدول الفعلية، بما يشمل الربح والباركود والمعرف ورقم الفاتورة والبيانات المالية وحالات السداد.
- الترتيب الأصلي متوافق مع ترتيب العرض؛ لم يكن هناك خلل محاذاة مثبت، لذلك أُعيد تعريف الأعمدة إلى ترتيبها الأصلي ولم تُغيّر واجهة التقرير بلا داعٍ.
- أضيف اختبار انحدار إلى `comprehensiveReportsTests.mjs` يثبت توافق ترتيب العناوين مع ترتيب خلايا العرض حتى لا يحدث انزياح مستقبلي.
- الملفات: `src/components/modules/reports/ReportsView.tsx` و`server/tests/comprehensiveReportsTests.mjs`.
- commits: `40e7fdba59345b2b422038b06691ba489440f054` (محاولة ترتيب تم التراجع عنها)، `c0a1ddee0c6ca548329c69240ca3b6b1226d5847` (إعادة الترتيب الصحيح)، `b96fa1e4ba05a7c31a830a0494a5f6fef627a348` (اختبار الحراسة).
- **الحالة:** الترتيب الصحيح موجود على `main`، واختبار الحراسة محفوظ ولم يُشغّل؛ لا تُسجل نتيجة PASS قبل الاختبار النهائي.


## حماية ملفات النسخ الاحتياطي المحلية — 2026-12-31

- كشف التدقيق أن ملفات نسخ PostgreSQL المحلية كانت تُكتب بإعدادات صلاحيات النظام الافتراضية، رغم احتوائها على بيانات العملاء والأرصدة والمعاملات وبصمات كلمات المرور.
- أصبحت مجلدات النسخ الجديدة تُنشأ بوضع POSIX مقيد، وملفات JSON وملفات pg_dump تُضبط إلى وضع المالك فقط (0600) قدر الإمكان. كما أصبح ملف الكتابة المؤقت فريدًا ويُنشأ حصريًا لمنع تصادم عمليتي نسخ متزامنتين.
- أضيف حارس إلى server/tests/repairAuditRegressionTests.mts للتحقق من وضع 0600 على الأنظمة غير Windows. لم يتم تشغيل الاختبار أو أي build.
- حدود المنصة: صلاحيات POSIX لا تمثل ACL كاملة على Windows؛ كما أن الملفات القديمة أو مجلدات موجودة مسبقًا لا يعاد تغيير صلاحياتها تلقائيًا. يلزم فحص ACL الفعلي وسياسة حماية مجلد النسخ على Windows، ثم اختبار إنشاء/استعادة النسخة.
- commits: 5a4ff49bb24d66e8ee00c51f67b0263c8637bce3، f1348e41a7c8540c5a3a73ead6c8c03231ec55e7.


## استكمال حماية النسخ الاحتياطي — 2026-12-31

- عولجت فجوتان إضافيتان: وضع صلاحيات mkdir لا يغيّر مجلدًا موجودًا مسبقًا، لذلك أصبح مجلد النسخ الموجود يُشدّد أيضًا إلى 0700 على POSIX قدر الإمكان. وملف pg_dump يُنشأ مسبقًا حصريًا بوضع 0600 قبل تشغيل الأداة.
- عند فشل pg_dump تُحذف النسخة الجزئية بدل ترك ملف غير مكتمل في مجلد النسخ.
- أضيفت حراسة مصدرية إلى اختبار تدقيق النسخ للتحقق من هذه الشروط. لم يتم تشغيل الاختبار.
- حدود Windows تظل بحاجة إلى مراجعة ACL فعلية؛ chmod لا يثبت ACL على Windows. كما أن مجلد النسخ إذا كان مجلدًا مشتركًا مع أغراض أخرى، فإن تشديده قد يؤثر على مستخدمين آخرين؛ يجب اعتماد مسار نسخ مخصص للتطبيق.
- commit المصدر: 4e89331117c33c57974f398a6250d34fcf02cebf؛ commit الحراسة: 10ea871d856e1750835cf51ec85a819da80419ef.


## إصلاح ملاحظات استلام دفعات المزامنة — 2026-12-31

- اكتُشف عدم تطابق بين واجهة الاستلام ومسار تخزين الدفعة: المسار يرسل الحقل `notes` بينما مخزن الدفعة كان يقرأ `receiptNotes` فقط؛ لذلك كانت ملاحظة الاستلام العامة تضيع إذا لم توجد ملاحظة اعتراض منفصلة.
- أصبح مخزن تأكيد الاستلام يقبل `receiptNotes` و`notes` مع أولوية الحقل الصريح، وأضيف تأكيد انحدار لمسار استلام دفعة مندوب.
- لم يتم تشغيل الاختبار أو أي build. commit المصدر: aa5ff6aafce4b896919f80c8c433b9c02febe21a؛ commit الاختبار: 4d6ee1c87a6b40f8a2769cafe4caf47c3d87c4a3.


## إصلاح تنظيف ملفات النسخ الاحتياطي عند فشل كتابة اللقطة — 2026-12-31

- عولج مسار فشل كتابة/إعادة تسمية ملف JSON الاحتياطي: يحذف الآن الملف المؤقت الجزئي، ويحذف ملف `pg_dump` المرافق إذا كانت اللقطة الأساسية لم تُنشأ، ثم يعيد رمي الخطأ الأصلي.
- أضيفت حواجز مصدرية في `server/tests/repairAuditRegressionTests.mts` لمنع رجوع تسرب الملفات الجزئية.
- لم يتم تشغيل أي اختبار أو build حسب توجيهك؛ التحقق كان بجلب الملفات بعد الحفظ ومطابقة SHA فقط.
- commits: `f7c421df1db68124aabfefb81c240a923fdb8d4d` (المصدر)، `e031a04a8e063587ac4c77a0ab3dc6396b11b98b` (حراسة الاختبار).


## إصلاح صلاحية إلغاء طلبات العملاء بواسطة المندوب — 2026-12-31

- كشف التدقيق أن مسار `POST /api/orders/:id/cancel` كان يسمح للمندوب بإلغاء طلب يملكه/أنشأه ما دام الطلب في المرحلة المسموح بها، رغم أن سياسة التشغيل تمنع المندوب من إلغاء الطلبات.
- أضيف منع صريح داخل `cancelOwnPendingOrder` قبل فحص الملكية أو تنفيذ أي تعديل، ويعيد `FORBIDDEN_REP_ORDER_CANCEL`؛ وبذلك يشمل الحماية كل من مسار API وأي استدعاء داخلي للدالة.
- أضيفت حراسة مصدرية في `server/tests/orderStageLifecycleTests.mjs`. لم يتم تشغيل الاختبار.
- commits: `7b9e91a88eee446e7da97cd2c256a99d492ac5ab` (المصدر)، `bdb17bcc255edeca24dca592b1f7f359a5499d10` (الاختبار).


## تدقيق استلام وتسوية عهدة المندوبين — 2026-12-31

- تمت مراجعة مسارات إرسال كشف المندوب ومراجعته وتسويته. تأكد وجود منع داخل طبقة التخزين نفسها من مراجعة/تسوية الكشف لغير الإدارة والمخولين (`canAdminSettle`)، مع قفل صف الدفعة `FOR UPDATE` وإعادة فحص الحالة داخل المعاملة.
- لم يظهر في هذا الجزء خلل صلاحيات مثبت يستدعي تغييرًا إضافيًا؛ لم تُعدّل دورة التسوية أو القيود المالية.
- لم يتم تشغيل اختبارات أو Build.


## تدقيق إضافي للصلاحيات ومسارات الطلبات والنسخ الاحتياطي — 2026-12-31

- تمت مراجعة نقاط API الخاصة بمراجعة/اعتماد/رفض طلبات العملاء، إسناد مندوب التوصيل، تحديث مراحل الطلب، تسجيل الدفعات المقدمة، وإدارة قوالب صلاحيات العميل والمندوب.
- تمت مراجعة صلاحيات تصدير النسخة الاحتياطية (مدير الإعدادات) واستعادتها/ترحيل قاعدة البيانات (مدير النظام فقط)، ولم يظهر تجاوز صلاحية مثبت في المسارات التي تمت مراجعتها.
- تمت مراجعة صلاحيات تحويلات المندوبين وتسليم/إرجاع عهدة السيارة. مسار طلب إرجاع العهدة يسمح للمندوب بتأكيد طلب عهده هو؛ أبقيته دون تغيير لأن هذا السلوك قد يمثل تأكيد الاستلام الفعلي من جهة المندوب، ويحتاج حسمًا وظيفيًا قبل تشديده حتى لا يتعطل سير العمل.
- لم تُجرَ تغييرات إضافية في هذا الجزء، ولم يتم تشغيل أي اختبار أو Build.


## إغلاق سباق التنفيذ المتزامن لعمليات المزامنة — 2026-12-31

- أضيف حجز دائم ذري لكل `(user_id, operation_id)` قبل تنفيذ العملية في `POST /api/sync/push` و`POST /api/sync/send` ودفعات الإرسال.
- الطلب المتزامن الذي يجد الحالة `processing` لا يعيد تنفيذ العملية، بل يرجع `SYNC_OPERATION_IN_PROGRESS`. تُعاد المحاولة تلقائيًا فقط عندما تكون الحالة `failed` بسبب خطأ معلوم غير متعلق بانقطاع الاتصال. كذلك إذا عادت دالة أثر العمل بنجاح ثم فشل تحديث سجل المزامنة، يبقى الحجز `processing` ولا يتحول إلى `failed`؛ أضيف هذا الحارس في مسارات push/send وdispatch حتى لا تسمح مشكلة تسجيل النتيجة بتكرار أثر تجاري تم بالفعل.
- نتيجة النجاح تُحدّث في صف الحجز نفسه بدل محاولة إدخال سجل جديد بعد التنفيذ. يدعم التنفيذ PostgreSQL ووضع JSON المحلي.
- أضيفت واجهة إدارية لعرض الحالات المعلقة. أزيل مسار التحرير المباشر بعد اكتشاف أنه قد يتداخل مع عملية بطيئة ما زالت تعمل على السيرفر حتى بعد مرور دقيقتين؛ لا يُسمح بإعادة محاولة claim غامض تلقائيًا. تتطلب التسوية الآمنة التحقق من توقف العملية/إعادة تشغيل مثيل السيرفر ومراجعة أثرها التجاري قبل تحريرها بإجراء تشغيلي موثق.
- **حد الاستعادة:** إذا انقطع السيرفر بعد اعتماد أثر العملية وقبل تسجيل النتيجة، تبقى الحالة `processing` وتحتاج تسوية تشغيلية بعد التأكد من توقف العملية ومراجعة أثرها. هذا يمنع التكرار المالي/المخزني لكنه لا يوفر استعادة تلقائية. الإغلاق الذري الكامل يتطلب إعادة تصميم جميع handlers لتشارك معاملة PostgreSQL واحدة مع سجل المزامنة؛ لم يتم ادعاء إنجاز ذلك.
- أضيفت حواجز مصدرية في `server/tests/repairAuditRegressionTests.mts`. كما أصبح تحديث سجل العملية يشترط تعديل صف claim واحد بالضبط في PostgreSQL، ووجود صف `processing` في JSON؛ إذا لم يتحقق ذلك لا يرجع المسار نجاحًا كاذبًا، بل يرفع `SYNC_OPERATION_CLAIM_LOST` ويترك النتيجة للمراجعة بدل إقرار العميل بمزامنة لم تُثبت. لم تُشغّل الاختبارات أو الضغط المتزامن، التزامًا بطلب تأجيل الاختبار النهائي.
## منع إعادة تشغيل عمليات المزامنة المتعارضة تلقائيًا — 2026-12-31

- كشف التدقيق أن تعارض المزامنة كان يُسجل كـ failed قبل إنشاء سجل التعارض؛ وبما أن failed يسمح بالمطالبة وإعادة المحاولة، كان من الممكن إعادة تشغيل عملية تحتاج مراجعة بشرية.
- أصبح مسار push/send وdispatch يستثني أخطاء التعارض من تحويل claim إلى failed، ثم يحفظ الحالة النهائية needs_review في سجل العملية مع conflictId. بذلك لا تعود العملية ضمن مسار retry التلقائي.
- أضيفت حواجز مصدرية في server/tests/repairAuditRegressionTests.mts.
- لم يتم تشغيل الاختبارات أو build. الإغلاق الذري بين handler وسجل المزامنة ما زال مطلوبًا، ولم يُدّعَ اكتماله.
## إصلاح احترام مهلة إعادة المحاولة في مزامنة Offline — 2026-12-31

- كان مسار انقطاع الاتصال يعيد العملية إلى pending مع nextRetryAt، لكن محدد العمليات الجاهزة كان يرسل pending/local فورًا متجاهلًا المهلة؛ وبالتالي قد تتكرر محاولات الشبكة على كل دورة تحديث بدل backoff المقصود.
- أصبح اختيار pending/local يحترم nextRetryAt، مع إبقاء forceAll كمسار تجاوز صريح للمحاولة اليدوية/الإجبارية. تبقى عمليات syncing قابلة للاسترداد بعد انقطاع التطبيق.
- أضيف حارس مصدر إلى server/tests/offlineRefreshAndDispatchTests.mjs. لم يتم تشغيل أي اختبار أو build.
## منع تداخل دورات المزامنة على نفس الحساب — 2026-12-31

- كان قفل دورة المزامنة المحلية يُفصل حسب mode وحالة silent؛ لذلك كان من الممكن أن تعمل دورة full بالتوازي مع send_only أو receive_only لنفس الحساب، فتقرأ الدورتان نفس طابور SQLite وتكتبان حالات متنافسة.
- أصبح القفل على مستوى userId، فتنتظر كل أوضاع دورة المزامنة بعضها على نفس الحساب، مع بقاء الحسابات المختلفة مستقلة. أضيف حارس مصدر إلى offlineRefreshAndDispatchTests.mjs.
- لا يشمل هذا القفل flushAvailabilitySyncQueue المستقل، ولم يتم تشغيل الاختبارات أو Build.
## توحيد قفل طابور المزامنة وطلبات توفير الأصناف — 2026-12-31

- كان لكل من runSyncCycle وflushAvailabilitySyncQueue خريطة أقفال مستقلة؛ وبالتالي ظل ممكنًا أن يكتب مسار طلبات توفير الأصناف إلى نفس طابور SQLite بالتزامن مع دورة المزامنة الرئيسية.
- تم توحيد المسارين في accountSyncLocks واحد على مستوى userId، بحيث لا تتداخل عمليات الكتابة إلى الطابور من هذين المسارين. أضيفت حواجز مصدرية في offlineRefreshAndDispatchTests.mjs.
- هذا يعالج التداخل بين المسارين المذكورين فقط؛ يلزم استكمال تدقيق أي كتابات أخرى إلى sync queue خارج syncEngine، ولم يتم تشغيل الاختبارات أو Build.

## منع إعلان فشل كاذب بعد تنفيذ أثر المزامنة — 2026-12-31

- كشف التدقيق أن المسارات كانت تُبقي claim في حالة processing عند نجاح handler وفشل تسجيل نتيجة المزامنة (وهذا يمنع التكرار)، لكنها كانت ترجع للعميل status=failed. قد يدفع ذلك واجهة العميل أو المستخدم إلى إعادة الإرسال رغم أن الأثر التجاري نُفذ بالفعل.
- أصبحت push/send وdispatch ترجع status=needs_review مع الرمز SYNC_RESULT_UNCONFIRMED عندما يكون handler قد عاد بنجاح ثم تعذر تأكيد سجل المزامنة. تبقى حالة claim محمية ولا تتحول إلى failed أو قابلة لإعادة المحاولة.
- أضيفت حواجز مصدرية تتحقق من هذا السلوك في server/tests/repairAuditRegressionTests.mts.
- لم تُشغّل الاختبارات أو build. هذا يحسن دقة نتيجة العميل لكنه لا يغلق فجوة الذرية بين معاملة الأثر التجاري وسجل المزامنة.


## منع إعادة المحاولة التلقائية لنتائج المزامنة الملتبسة — 2026-12-31

- كشف التدقيق أن بعض store handlers قد تعتمد أثرها التجاري ثم ترمي خطأ أثناء تجهيز/إرجاع الاستجابة. قبل توحيد المعاملة، لا يمكن اعتبار كل خطأ غير متعلق بالاتصال دليلًا على أن الأثر لم يُعتمد؛ تحويله إلى `failed` كان يسمح بإعادة المطالبة تلقائيًا وربما تكرار المخزون أو القيود المالية.
- أصبحت نتائج الأخطاء الملتبسة التي ما زالت في `processing` تتحول إلى `needs_review` في PostgreSQL ووضع JSON، مع `requiresReview: true` و`outcome: 'unknown'`. بذلك لا تدخل مسار إعادة المحاولة التلقائية المخصص لـ `failed`.
- أضيفت حراسة مصدرية في `server/tests/repairAuditRegressionTests.mts`. لم يتم تشغيل الاختبارات أو Build.
- هذا إجراء احترازي يمنع التكرار المحتمل، لكنه لا يحل الذرية أو الاستعادة الآلية. ما زال المطلوب أن تشترك كل operation handlers مع سجل المزامنة في معاملة PostgreSQL واحدة أو ledger ذري مكافئ.

## متابعة 31-12-2026 — توحيد قفل طابور المزامنة المحلي

- أثناء مراجعة كل كاتبي طابور SQLite/KV، ظهر أن دورة المزامنة التجارية وطلبات التوفير تستخدم قفل الحساب المشترك، لكن المزامنة التقنية (technical outbox/delta pull) كانت تحتفظ بقفل مستقل؛ وكانت تقرأ وتحدّث طابور العمليات المحلي نفسه. هذا أبقى نافذة تداخل بين القناتين رغم توحيد الأقفال الأخرى.
- أزيل القفل المستقل للقناة التقنية، وأصبحت تنفذ عبر `withAccountSyncLock` نفسه، مع الاحتفاظ بخريطة Promise مستقلة typed لإعادة استخدام نتيجة طلب تقني مكرر دون إعادة استخدام Promise بنوع مختلف.
- أضيف حارس مصدر للمزامنة التقنية في المجموعة 7 من `server/tests/repairAuditRegressionTests.mts`. لم يتم تشغيل الاختبار.
- هذا الإصلاح يمنع تداخل القنوات داخل نسخة التطبيق الواحدة فقط؛ لا يثبت وجود قفل SQLite عابر للـprocess أو التبويبات، ولا يغلق فجوة الذرية بين أثر العملية التجاري وسجل المزامنة على الخادم. يلزم استمرار مراجعة كل الكتابات المباشرة للـoutbox وإغلاق ذرية عمليات الخادم قبل الاختبار النهائي.

## تدقيق إضافي لطابور SQLite المحلي — 31-12-2026

- تمت مراجعة `saveOutboxOperationsSqlite` في `src/services/sqliteRepository.ts`. الدالة تبني قائمة حذف للسجلات غير الموجودة في snapshot ثم upsert للسجلات المحتفظ بها، وتنفذها عبر `runChunkedSteps` بحزم من 120 خطوة؛ كل حزمة معاملة مستقلة.
- النتيجة: استبدال الطابور الكامل ليس معاملة واحدة. إذا انقطع التطبيق بين الحزم، قد تبقى عملية التنظيف/الحفظ في حالة جزئية إلى أن تعمل دورة حفظ لاحقة. كما أن snapshot الكامل لا يصلح كآلية تحديث صفوف متزامنة بلا تنسيق مع كل المنتجين.
- لم أغيّرها إلى معاملة واحدة عمياء؛ حد 120 خطوة موجود لتفادي إرسال معاملات ضخمة إلى جسور Electron/Android، وإزالة التقسيم دون مراجعة حدود Native bridge وحجم الطابور قد تسبب فشلًا جديدًا على الأجهزة.
- الإصلاح الصحيح يحتاج عملية repository مخصصة لتحديث حالات outbox بالـoperation_id فقط، وحذف/تنظيف محدود وآمن، مع معاملة قصيرة لكل دفعة، بدل إعادة كتابة الطابور كاملًا من snapshot. يجب مراجعة استدعاءات `saveSyncQueue` واختبار انقطاع بين الدفعات قبل اعتماد التغيير.
- هذه نقطة برمجية متبقية في الاستمرارية المحلية، إضافة إلى فجوة ذرية سجل المزامنة/الأثر التجاري على السيرفر. لم يتم تشغيل اختبارات أو Build.

## إصلاح مصدر الحقيقة لطابور SQLite المحلي — 31-12-2026

- في `src/services/localDb.ts`، كانت عمليات قراءة/حفظ/إضافة/حذف طابور المزامنة تمسك أخطاء SQLite ثم تسقط بصمت إلى KV. عند وجود SQLite فعلي، هذا قد يخفي فشل قاعدة البيانات المحلية ويقرأ/يكتب نسخة KV قديمة؛ وقد يبدو أن العملية نجحت بينما outbox الحقيقي لم يتغير.
- أزيل fallback الصامت من `listSyncQueue` و`saveSyncQueue` و`putSyncOperation` و`deleteSyncOperation`. عندما يكون SQLite متاحًا، أخطاؤه الآن تصعد للطبقة المستدعية بدل الادعاء بالنجاح على مخزن بديل. بقي ترحيل KV القديم لمرة واحدة فقط عندما يكون outbox فارغًا بنجاح.
- أضيفت المجموعة 8 كحارس مصدر في `server/tests/repairAuditRegressionTests.mts`؛ لم يتم تشغيلها.
- هذا يغلق خطر ازدواج/تقادم مصدر الطابور عند فشل SQLite، لكنه لا يغلق بعد مسألة تقسيم تنظيف snapshot إلى معاملات chunks، ولا يثبت قفلًا عابرًا للـprocess، ولا الذرية بين أثر العملية التجارية وسجل المزامنة على الخادم.

## ذرية استبدال طابور SQLite — تحديث 31-12-2026

- تم تعديل `saveOutboxOperationsSqlite` في `src/services/sqliteRepository.ts` ليجمع حذف السجلات القديمة وكتابة السجلات المحتفظ بها داخل استدعاء واحد لـ `driver.runTransaction(steps)` بدل تقسيم عملية الاستبدال نفسها إلى معاملات منفصلة.
- تحققنا من المصدرين الأصليين: Android `LocalSqlitePlugin.runTransaction` يبدأ معاملة SQLite واحدة ويستدعي `setTransactionSuccessful()` بعد نجاح جميع الخطوات؛ وElectron يمرر جميع الخطوات إلى `runTransaction` الخاص بمخزن SQLite المحلي. بالتالي لا يُعتمد نجاح snapshot جزئيًا عند انقطاع التطبيق بين دفعات.
- بقي تقسيم الدفعات للعمليات الكبيرة الأخرى كما هو؛ التغيير خاص باستبدال outbox فقط. لا يزال يلزم اختبار حجم طابور كبير فعليًا على Android وWindows للتأكد من حدود جسر Capacitor/IPC والذاكرة.
- أضيفت assertions للمجموعة 8 لتتحقق من استخدام المعاملة الواحدة وعدم استدعاء `runChunkedSteps` في حفظ outbox؛ لم يتم تشغيل الاختبار.
- تمت مراجعة `isUsingInjectedPool` في `server/db/postgres.js` وتأكد وجود export فعلي. هذا ليس blocker import.

## حد ذرية مزامنة السيرفر — ما زال مفتوحًا

- `applySingleOperation` في `server/routes/sync.js` يوجّه أنواع العمليات إلى store functions متعددة، وكل store يملك معاملات PostgreSQL الخاصة به؛ وبعد عودة الأثر التجاري يتم تحديث `sync_operation_logs` في استدعاء مستقل.
- لذلك لا يوجد حاليًا client/transaction واحد يحيط بأثر العملية وسجل المزامنة في push/send/dispatch. حجز العملية يمنع التكرار المتزامن، لكنه لا يحقق commit ذريًا ولا استردادًا تلقائيًا عند crash بعد commit التجاري وقبل إقرار سجل المزامنة.
- لا يجوز الادعاء بإغلاق ذرية السيرفر دون إعادة تصميم واجهات كل operation handler/store لقبول transaction client موحد، أو إنشاء ledger/outbox معاملاتي يشارك نفس commit. نطاق العمليات يشمل الطلبات والفواتير والمخزون والمدفوعات والخزينة والتحويلات والمرتجعات والعهدة والاستيراد.

## حماية إضافية لطابور SQLite من snapshots قديمة — 31-12-2026

- أثناء مراجعة جميع مواضع `saveSyncQueue` ظهر خطر سباق: الدالة كانت تقرأ قائمة الصفوف الموجودة خارج المعاملة، ثم تبني حذفًا حسب snapshot في الذاكرة. إذا وصلت عملية enqueue/update أحدث إلى SQLite بعد تكوين snapshot الأقدم، كان من الممكن أن يحذف snapshot قديم عملية نشطة لم تكن ضمن قائمته.
- تم تغيير التنظيف إلى حذف السجلات التاريخية العادية فقط: `status = 'synced'`، دون `hold_for_dispatch_batch` ودون `dispatch_batch_id`. العمليات غير المتزامنة والمحتجزة لا تُحذف اعتمادًا على snapshot؛ حذف العملية المفردة يظل عبر `deleteOutboxOperationSqlite` الموجه بـ user_id وoperation_id.
- بقي التنظيف وupserts داخل معاملة واحدة. أضيفت assertions مصدرية لضمان شروط الحذف والحفاظ على العمليات النشطة؛ لم يتم تشغيلها.
- هذا يقلل خطر ضياع pending/retry/conflict/dispatch-held عند تداخل snapshot قديم مع كتابة أحدث. لا يثبت بعد أن كل مستدعي `saveSyncQueue` يستخدم قفل الحساب نفسه؛ يلزم تدقيق كل مسارات الاستدعاء والتزامن الفعلي.

## توحيد قفل قنوات الإرسال والاستلام اليدوية — 31-12-2026

- أثناء تتبع جميع نقاط الدخول التي تكتب طابور العمليات، تبيّن أن `runSyncCycle` و`flushAvailabilitySyncQueue` و`runTechnicalOutboxSync` كانت تستخدم قفل الحساب المشترك، لكن `executeManualSendSync` و`executeManualReceiveConfirm` و`sendDispatchBatchToServer` كانت تنفذ مباشرة دون المرور بالقفل نفسه.
- تم فصل أجسام التنفيذ الداخلية وإضافة واجهات عامة تمرر العمليات الثلاث عبر `withAccountSyncLock(userId, ...)`. هذا يمنع تداخل الإرسال اليدوي/إرسال دفعات المندوبين/تأكيد الاستلام مع دورة المزامنة التجارية أو التقنية وطلبات التوفير داخل نسخة التطبيق.
- أضيفت المجموعة 9 في حارس المصدر للتحقق من واجهات القفل الثلاث؛ لم يتم تشغيل الاختبار.
- لا يحقق هذا قفلًا عابرًا لعمليات التطبيق أو نسخ متعددة، ولا يعالج وحده احتمال snapshot قديم يكتب حالة أقدم فوق تحديث أحدث لنفس operation_id. يلزم استكمال مراجعة منتجي outbox وتحديثات الحالة الموجهة قبل اعتبار تزامن SQLite مكتملًا.

## عدم إخفاء فشل حفظ نتيجة المزامنة محليًا — 31-12-2026

- في مساري معالجة فشل الإرسال اليدوي، كان استدعاء حفظ حالات الطابور ينتهي بـ `.catch(() => {})`. بعد جعل SQLite مصدرًا محليًا authoritative، هذا كان سيخفي فشل كتابة الحالة الجديدة ويعيد نتيجة فشل عادية بينما قد تبقى العملية في حالة قديمة مثل `syncing`.
- أزيل تجاهل الخطأ من استدعائي الحفظ. فشل تحديث outbox المحلي يظهر الآن للطبقة المستدعية بدل إخفائه. أضيفت حراسة مصدرية لذلك؛ لم يتم تشغيلها.

## منع الكتابة العكسية لحالات outbox من snapshots أقدم — 31-12-2026

- اكتشفت مراجعة SQL أن `buildOutboxUpsertStep` كان يستخدم `INSERT OR REPLACE` بلا مقارنة زمنية. حتى مع قفل الحساب، بعض عمليات enqueue الفردية لا تمر بالقفل، وكان snapshot قديم قادرًا على استبدال حالة أحدث لنفس `operation_id` (مثل إعادة العملية إلى pending بعد أن أصبحت synced/failed/conflict).
- استبدلت ذلك بخطوتين داخل المعاملة نفسها: `UPDATE` مشروط بأن `updated_at` الوارد ليس أقدم من المخزن، ثم `INSERT OR IGNORE` للحالات الجديدة. هذا يحافظ على توافق SQLite القديم دون الاعتماد على صيغة UPSERT الحديثة، ويجعل الكتابات monotonic بحسب `updated_at`.
- تم تحديث اختبار توافق outbox وحارس المصدر؛ لم يتم تشغيل أي اختبار.
- بقيت مراجعة تساوي timestamps/توقيتات الأجهزة المختلفة، والتأكد من أن كل منتجي العمليات يحدّثون `updatedAt` بصورة موثوقة، واختبار حجم transaction فعليًا على Windows/Android. كما أن قفل الحساب محلي للعملية وليس cross-process.

## تثبيت SQLite كمصدر محلي وحيد لسجلات التعارض والدفعات وسجل الإرسال والاستلام — 31-12-2026

- مراجعة `localDb.ts` أظهرت أن سجلات `conflicts` و`dispatch_batches` و`send_receive_history` كانت لا تزال تخفي أخطاء SQLite ثم تقرأ/تكتب KV كأن العملية نجحت. هذا قد يعرض حالة قديمة أو يخفي فشل حفظ تعارض أو حالة دفعة مندوب.
- أزيل fallback الصامت في القراءة والكتابة لهذه السجلات عند وجود SQLite. الترحيل من KV القديم ما زال مسموحًا فقط بعد قراءة SQLite ناجحة وفارغة؛ أما أخطاء SQLite فتصعد للمستدعي. عند عدم توفر SQLite أصلًا يبقى مسار KV للتشغيل الذي لا يملك محرك SQLite.
- أضيفت المجموعة 10 لحارس المصدر، وصُحح شرط timestamp في المجموعة 8 ليطابق SQL الحالي. لم يتم تشغيل الاختبارات.
- لا يشمل هذا تغييرًا في كتابة الوسائط أو snapshot أو مخازن KV العامة؛ هذه مسارات مختلفة وتحتاج تحديد سياسة مصدر الحقيقة قبل تعديلها.
- تحسين إضافي في ترحيل سجل الإرسال والاستلام: كان النسخ من KV إلى SQLite يتم عنصرًا عنصرًا، ما قد يترك سجلًا جزئيًا إذا فشلت الكتابة في المنتصف ثم تجعل القراءة التالية تعتبر SQLite مكتملة. أضيف `saveSendReceiveHistorySqlite` لترحيل حتى آخر 100 سجل في معاملة واحدة باستخدام `INSERT OR IGNORE`، ويُعتمد اكتمال الترحيل فقط بعد نجاح المعاملة. أضيفت حراسة مصدرية؛ لم يتم تشغيلها.
- اكتشفت كذلك أن حفظ التعارضات ودفعات المندوبين كان يستخدم `runChunkedSteps` بعد حذف كل سجلات المستخدم أولًا. لو فشل chunk لاحق كان ممكن يترك المجموعة ناقصة بعد حذف القديم. تم جعل حذف/إعادة إدراج كل مجموعة في معاملة SQLite واحدة، وأضيفت حراسة مصدرية تمنع رجوع الحفظ المجزأ لهذه المسارات. لم يتم تشغيل الاختبارات؛ يلزم اختبار الحجم الأقصى الفعلي لهذه السجلات على الأجهزة قبل الاختبار النهائي.

## منع إعادة إحياء طابور المزامنة القديم بعد ترحيله إلى SQLite — 31-12-2026

- اكتشفت مسارًا قد يعيد عمليات قديمة: بعد ترحيل `sync_queue` من KV إلى `sync_outbox` كانت النسخة القديمة تظل محفوظة. إذا أصبحت قراءة outbox لاحقًا فارغة بعد حذف العمليات المتزامنة، فقد تُقرأ نسخة KV القديمة مرة أخرى وتُعاد العمليات المنتهية إلى الطابور.
- بعد نجاح حفظ الترحيل إلى SQLite، أصبح الكود يمسح النسخ القديمة من SQLite KV وElectron offline KV وIndexedDB/localStorage. أي فشل في التنظيف يظهر بدل اعتبار الترحيل مكتملًا، وتبقى نسخة المصدر القديمة متاحة للمحاولة التالية.
- أضيف حارس مصدر لهذا السيناريو. لم يتم تشغيل الاختبارات.
- وسّعت نفس الحماية إلى مفاتيح KV القديمة الخاصة بـ `conflicts` و`dispatch_batches` و`send_receive_history`: بعد ترحيل ناجح تُمسح النسخ القديمة من كل مخازن KV المحلية حتى لا تعود سجلات محذوفة/قديمة عند فراغ الجداول لاحقًا. حارس المصدر يتحقق من عمليات التنظيف الأربع. لم يتم تشغيل الاختبارات.

## تدقيق مسارات تنفيذ عمليات المزامنة على السيرفر — 31-12-2026

- تمت إعادة قراءة `applySingleOperation` كاملًا: يحتوي 64 نوع عملية، ويحوّلها إلى دوال متخصصة في مخازن الطلبات والمبيعات والمشتريات والمخزون والخزينة والتحويلات والعملاء والمنتجات والعهدة.
- في مساري `/api/sync/push` و`/api/sync/send` وكذلك إرسال دفعات المندوبين، ما زال التسلسل الحالي: حجز سجل العملية، ثم استدعاء store handler مستقل، ثم تحديث `sync_operation_logs` في عملية منفصلة. كثير من handlers تنفذ `withTransaction` داخليًا وتُجري commit قبل تسجيل نتيجة المزامنة. لذلك لا يمكن جعل هذا ذريًا بإضافة معاملة حول route فقط؛ ستصبح هناك معاملات متداخلة/مستقلة ولن تُضم آثار العمل تلقائيًا.
- تأكدت من أن فشل handler لا يتحول إلى `failed` قابل لإعادة التنفيذ تلقائيًا، بل إلى `needs_review` لأن route لا يستطيع إثبات أن store لم يعمل commit قبل رمي الخطأ. هذه حماية محافظة من تكرار أثر مالي أو مخزني، لكنها لا تعالج الاسترداد بعد الانقطاع.
- لم أجرِ refactor شاملًا عشوائيًا؛ يلزم تحويل كل handler من الأنواع الـ64 إلى واجهة تقبل PostgreSQL client مشتركًا، بما فيها الاستعلامات المساعدة والـ audit/ledger/sequence writes، ثم اختبار ذرية كل نوع. هذا blocker برمجي ما زال مفتوحًا، ولم يتم تشغيل أي اختبار أو Build.

## مراجعة ترتيب تحديثات outbox المحلية — 31-12-2026

- راجعت منتجي العمليات: `enqueueSyncOperation` ينشئ `createdAt/updatedAt` من `Date.toISOString()`، وتحديثات الحالة تأتي من مسارات متعددة تحفظ snapshot كاملًا.
- المقارنة الحالية في SQLite تستخدم `updated_at < incomingUpdatedAt` لتجنب رجوع snapshot أقدم، لكنها تعتمد على ساعة الجهاز ودقة المللي ثانية. عند تساوي timestamp يفوز أول تحديث، وقد يُرفض تحديث أحدث منطقيًا إذا وقع في نفس المللي ثانية؛ كما أن انحراف ساعة الجهاز بين العمليات/الأجهزة لا يصلح أساسًا لترتيب الإصدارات.
- لم أبدّلها إلى `<=` لأن ذلك يعيد السماح للـ stale snapshot بالكتابة فوق الحالة الأحدث عند تساوي الوقت. الحل الصحيح يحتاج revision/sequence monotonic محفوظ لكل عملية ومُحدّث ذريًا في SQLite، مع migration متوافقة مع Android/Electron، وليس تغيير comparator وحده. هذه نقطة outbox مفتوحة ولم يتم تشغيل اختبارات.

## تحديث متابعة 31-12-2026 — مراجعة معاينة المتجر وتخزين KV المحلي

- تمت مراجعة مسار حذف النسخ القديمة بعد ترحيل طابور المزامنة: Electron offline-kv delete يستدعي نفس محرك SQLite المحلي ثم يحذف ملف النسخة المشفرة القديمة إن وجد؛ تكرار حذف مفتاح SQLite آمن من ناحية idempotency. لا يوجد دليل مصدر على أن الحذف الحالي يترك نسخة Electron المشفرة دون حذف.
- كانت معاينة المتجر تعرض عنوان التبويب فقط دون تغيير المحتوى؛ أُصلح ذلك لاحقًا في قسم «إصلاح معاينة المتجر» أدناه. بقيت فقط حدود استخدام الكتالوج النشط الحقيقي بدل بيانات اصطناعية مستقلة.
- راجعت أيضًا مقارنة sync_outbox.updated_at: ما زالت مقارنة نص ISO strict-less-than، وبالتالي لا تحسم ترتيب تحديثين لهما timestamp متساوٍ ولا clock skew بين مصادر الكتابة. لا يجوز اعتبار حماية stale snapshots مكتملة قبل اعتماد revision متزايد يُحفظ ذريًا داخل SQLite وتحديث جميع مسارات الكتابة والقراءة.
- لم أغيّر سلوكًا غير محسوم، ولم أشغّل اختبارات أو builds أو typecheck أو Gradle، ولم أنشر أو ألمس الإنتاج. تبقى ذرية أثر العملية التجارية مع سجل المزامنة على PostgreSQL blocker مستقلًا.

## إصلاح معاينة المتجر — 31-12-2026

- تم إصلاح التنقل داخل معاينة الموبايل في `StorefrontManagerView.tsx`: تبويب الرئيسية يعرض واجهة المتجر، وتبويبات الأقسام والعروض والمفضلة والسلة والمزيد أصبحت تعرض محتوى معاينة مستقلًا بدل الاكتفاء بتغيير عنوان التبويب.
- اختيار القسم يعرض أصنافه، ويمكن إضافة الأصناف للسلة التجريبية وتعديل كمياتها وإزالة المفضلة. الاختصارات النشطة تفتح تبويبات المعاينة المقابلة.
- الطلبات والحساب يعرضان شاشة تجريبية معزولة بوضوح ولا يجلبان طلبات أو بيانات حسابات فعلية. لا توجد عملية إرسال طلب أو كتابة إلى حساب عميل من هذه الشاشات.
- أضيف source guard رقم 11 للتحقق من وجود فروع التبويبات والتفاعلات المحلية. تم إصلاح اقتباسات assertions قديمة في regression source file وإزالة تعريف متغير مكرر داخل مجموعة التدقيق. لم يتم تشغيل الملف أو أي اختبارات.
- هذا يغلق خلل التنقل الوصفي في المعاينة، لكنه لا يحول بيانات المنتجات/التصنيفات إلى بيانات اصطناعية؛ المعاينة ما زالت تستخدم كتالوج التطبيق الفعلي النشط، وتبقى مراجعة عزل البيانات واختبار العرض الفعلي ضمن ما لم يُغلق بعد.

## إصلاح دقة timestamp في كتابة SQLite outbox — 31-12-2026

- كان `buildOutboxUpsertStep` يستدعي `nowIso()` مرتين عند غياب `item.updatedAt`: مرة لقيمة العمود المحفوظة ومرة لشرط المقارنة. إذا عبر التنفيذ حدّ المللي ثانية بين الاستدعاءين، قد تختلف القيمة التي تُكتب عن القيمة التي يُقارن بها UPDATE.
- أصبح المسار يلتقط `createdAt` و`updatedAt` مرة واحدة ويعيد استخدام `updatedAt` نفسه في INSERT وشرط UPDATE. أضيف source guard رقم 12 للتحقق من ذلك.
- هذا يصلح عدم اتساق القيمة داخل الاستدعاء الواحد فقط؛ لا يحل تساوي timestamps بين عمليات مستقلة ولا انحراف ساعات الأجهزة. ما زال revision monotonic مطلوبًا لإغلاق ترتيب الإصدارات.
- لم يتم تشغيل الاختبارات أو البناء أو typecheck أو Gradle.

## تثبيت ترتيب قراءة عمليات SQLite المتساوية زمنيًا — 31-12-2026

- كان استعلام قراءة `sync_outbox` يرتب حسب `created_at` فقط؛ العمليات التي تحمل timestamp متساويًا (وهو ممكن لأن الدقة مللي ثانية) لم يكن لها ترتيب ثانوي مضمون من SQL.
- أضيف `operation_id` ككاسر تعادل ثابت بعد `created_at`، وأضيف source guard رقم 13.
- هذا يجعل القراءة متكررة الترتيب لنفس مجموعة السجلات، لكنه لا يدّعي معرفة أي عملية أُنشئت أولًا فعليًا عند تساوي الوقت، ولا يعوض revision monotonic أو حل clock skew. هذه النقطة ما زالت مفتوحة.
- لم يتم تشغيل الاختبارات أو build أو typecheck أو Gradle.

## مراجعة ذرية عمليات المزامنة على PostgreSQL — 31-12-2026

- تمت إعادة فحص `server/routes/sync.js` على `main` وحصر 64 فرعًا لأنواع العمليات داخل `applySingleOperation`، مع تتبع 59 نوعًا مميزًا من `opType` في المصدر الحالي.
- العمليات تُفوّض إلى store functions مستقلة مثل الطلبات والفواتير والمخزون والخزينة والتحويلات والاستيراد. الدوال الحالية لا تستقبل PostgreSQL client موحدًا من route؛ توجد helpers داخلية كثيرة تنفذ `withTransaction` خاصًا بها.
- داخل route نفسه، استدعاء `withTransaction` الظاهر في المراجعة يتعلق بحالة مزامنة المستخدم، وليس معاملة شاملة تحيط بأثر العملية التجارية وسجل `sync_operation_logs`.
- لذلك لا يصح الادعاء أن claim الحالي أو idempotency key يحققان atomic commit بين الأثر التجاري وإقرار سجل المزامنة. ما زال crash بعد commit تجاري وقبل إقرار سجل العملية خطرًا يحتاج تصميمًا موحدًا.
- لم أجرِ refactor شاملًا عشوائيًا؛ تمرير client واحد يتطلب تعديل عقود عشرات store functions ومراجعة كل nested transaction وearly return وside effect. تغيير جزئي قد يسبب commits متداخلة أو آثارًا غير ذرية أسوأ من الوضع الحالي.
- الخطوة البرمجية الآمنة التالية هي بناء طبقة transaction context مشتركة، ثم ترحيل handlers على مجموعات حسب نوع الأثر، مع إبقاء route القديم غير ذري معلنًا حتى اكتمال جميع الأنواع. هذه الفجوة ما زالت blocker وليست مغلقة.
- لم يتم تشغيل اختبارات أو build أو typecheck أو Gradle، ولم يتم لمس الإنتاج.

## أخطاء حفظ نسخة SQLite المعيارية — 31-12-2026

- مراجعة `saveSnapshot` وجدت أنه يحفظ snapshot في KV ثم يستدعي `syncSnapshotToNormalizedSqlite` مع `.catch(() => {})`، ما كان يخفي فشل تحديث الجداول المعيارية دون إبلاغ المستدعي.
- أزيل ابتلاع الخطأ؛ أصبح فشل كتابة SQLite ظاهرًا للمستدعي بدل الإيحاء بأن عملية حفظ snapshot اكتملت بالكامل. حفظ snapshot في KV يسبق هذا التحديث، لذلك قد تبقى نسخة snapshot محفوظة إذا فشل التطبيع؛ يجب التعامل مع الخطأ وإعادة المحاولة من طبقة الاستدعاء.
- أضيف source regression guard رقم 14. لم يتم تشغيله.
- لا تزال ذرية المزامنة على PostgreSQL، وترتيب outbox عبر عمليات/ساعات مختلفة، واختبارات قواعد البيانات الفعلية مسائل مفتوحة.

## موثوقية قراءة وكتابة KV عند توفر SQLite — 31-12-2026

- في `getKV` كان فشل قراءة SQLite يسمح بالرجوع إلى Electron legacy KV أو IndexedDB/localStorage، ما قد يعيد قيمة قديمة رغم وجود محرك SQLite.
- في `setKV` و`removeKV` كانت أخطاء SQLite تُبتلع، فيمكن إرجاع نجاح ظاهري بعد فشل الكتابة أو الحذف في المصدر المحلي الأساسي.
- أصبحت أخطاء محرك SQLite المتاح تصعد للمستدعي في القراءة والكتابة والحذف. ما زال الرجوع إلى legacy KV قائمًا عند عدم وجود قيمة في SQLite، وليس عند فشل القراءة.
- أضيف source regression guard رقم 15. لم يتم تشغيل الاختبارات.
- نسخ legacy mirror ما زالت best-effort عمدًا؛ SQLite يظل المصدر الأساسي عندما يكون متاحًا.

## استعادة تطبيع snapshot بعد انقطاع العملية — 31-12-2026

- استيراد snapshot إلى الجداول المعيارية قد يُنفذ على معاملات chunks متعددة لتقليل حجم كل طلب إلى محرك SQLite. الانقطاع بين chunks قد يترك الجداول المعيارية جزئية رغم بقاء snapshot الكامل في KV.
- أضيف marker دائم `snapshot_normalization_pending` قبل بدء التطبيع. لا يُحذف إلا إذا أعاد `syncSnapshotToNormalizedSqlite` نجاحًا. `getSnapshot` يعيد محاولة التطبيع من snapshot المحفوظ عند وجود marker، ما يجعل العملية قابلة للاسترداد بعد إعادة فتح التطبيق.
- إذا لم يكن SQLite متاحًا، يظل marker محفوظًا ولا يُمحى خطأً. إعادة المحاولة تعتمد على استدعاء `getSnapshot` بعد تهيئة المحرك.
- أضيف source regression guard رقم 16. لم يتم تشغيله.
- لا يزال التطبيع متعدد chunks غير ذري بالكامل؛ آلية marker تتيح استكماله بإعادة تشغيل snapshot كامل، ولا تحول chunks إلى معاملة واحدة.

## أخطاء تخزين Electron KV عند غياب SQLite — 31-12-2026

- عندما لا يكون SQLite متاحًا، `getKV` يقرأ Electron KV قبل IndexedDB. كانت `setKV` و`removeKV` تبتلع أخطاء Electron أو تتجاهل `ok:false`، وقد تنجح نسخة IndexedDB بينما تظل القراءة اللاحقة ترى قيمة Electron قديمة.
- أصبحت أخطاء كتابة/حذف Electron، وكذلك نتيجة `ok:false`، تصعد للمستدعي عندما لا يتوفر SQLite. إذا كان SQLite متاحًا يظل Electron نسخة legacy mirror best-effort ولا يحل محل المصدر الأساسي.
- أضيف source regression guard رقم 17. لم يتم تشغيله.
- تحسين إضافي: marker يحمل `cachedAt` للنسخة المستهدفة ويُكتب قبل snapshot. لا يعيد `getSnapshot` تطبيع أي نسخة إلا إذا تطابق marker مع `snapshot.cachedAt`؛ بذلك لا يؤدي انقطاع بين كتابة marker وكتابة snapshot إلى إعادة تطبيق النسخة القديمة خطأً. تم تحديث source guard رقم 16، دون تشغيله.

## تسلسل حفظ واسترداد snapshots محليًا — 31-12-2026

- ظهرت فجوة سباق داخل نسخة التطبيق: عمليتا `saveSnapshot` متزامنتان للحساب نفسه كانتا تستطيعان تداخل كتابة marker والنسخة والجداول المعيارية؛ وقد تنتهي آخر كتابة للـsnapshot بترتيب مختلف عن آخر تطبيع مكتمل.
- أضيف قفل Promise محلي لكل `userId`، وتستخدمه قراءتا `getSnapshot` وحفظ `saveSnapshot` بحيث لا يتداخل التطبيع/الاسترداد مع حفظ آخر للحساب نفسه داخل نسخة runtime واحدة.
- أضيف source regression guard رقم 18. لم يتم تشغيله.
- هذا قفل داخل runtime واحد فقط؛ لا يدّعي حماية بين عمليتين منفصلتين أو أجهزة متعددة، كما لا يحول chunks SQLite إلى معاملة واحدة.


## متابعة إصلاح التخزين المحلي — 31-12-2026

- أُصلح مسار الوسائط المحلية: أخطاء قراءة/كتابة SQLite لم تعد تتحول إلى قراءة نسخة قديمة من Electron أو IndexedDB، وأخطاء Electron لم تعد تُخفى ثم يُعلن نجاح الكتابة/الحذف ضمنيًا. النتيجة الفارغة الصحيحة ما زالت تسمح بقراءة النسخة القديمة كمسار توافق.
- أضيفت مجموعة حارس مصدر رقم 19 لهذا السلوك. لم تُشغّل الاختبارات.
- ما زال يلزم تدقيق حدود المعاملات وحجم دفعات SQLite، وقفل الكتابة بين عمليات التطبيق المنفصلة، وربط استرداد Snapshot بمسار تحميل الحساب الفعلي.


## تأكيد commit معاملات SQLite على Android — 31-12-2026

- اكتشفت مراجعة جسر Android أن runTransaction كان يستدعي call.resolve قبل db.endTransaction() داخل finally. في SQLite، إنهاء المعاملة هو ما يحسم commit فعليًا؛ لذلك كان من الممكن إبلاغ JavaScript بالنجاح قبل اكتمال الإنهاء/الـcommit.
- أصبح الجسر ينفذ endTransaction() قبل call.resolve. وإذا فشل فتح قاعدة البيانات أو بدء المعاملة أو تنفيذ أي خطوة أو إنهاء المعاملة، يتم رفض PluginCall بدل تركه معلقًا أو الإقرار بالنجاح مبكرًا. عند فشل التنفيذ يحاول إنهاء المعاملة للتراجع، ويضمّن خطأ rollback كخطأ suppressed إن وقع.
- أصبح محول Android في sqliteDriver.ts يتحقق من ok ومن أن results مصفوفة صحيحة، ولا يحول استجابة غير صالحة إلى نجاح فارغ.
- أضيف source regression guard رقم 21 لهذا الترتيب. لم يتم تشغيله، ولم يتم تشغيل Gradle أو أي build/typecheck.
- هذا إصلاح لموثوقية إقرار المعاملة في Android فقط؛ لا يغلق مشاكل cross-process locking أو حدود حجم المعاملات أو الذرية الشاملة لمزامنة PostgreSQL.


## التحقق من استجابة معاملات SQLite في Electron — 31-12-2026

- كان محول Electron في sqliteDriver.ts يقبل استجابة ok:true حتى لو لم تحتوِ results على مصفوفة، ويحوّل الاستجابة المشوهة إلى []؛ هذا قد يجعل الطبقات الأعلى تعتبر معاملة غير موثقة النتيجة ناجحة.
- أصبح المحول يرفض الاستجابة إذا كانت results غير مصفوفة، مثلما يفعل محول Android. أضيف source regression guard رقم 22.
- لم يتم تشغيل الاختبارات أو build أو typecheck أو Gradle. هذا الإصلاح لا يغلق atomicity مزامنة PostgreSQL ولا مشاكل التزامن بين عمليات التطبيق.

## استعادة snapshot غير موصولة بمسار تشغيل الإنتاج — 31-12-2026

- تتبعت جميع مراجع `getSnapshot` و`saveSnapshot` في المصدر: الاستخدامات الموجودة خارج تعريف الدالتين محصورة في ملفات تدفق/اختبارات offline، ولم يظهر استدعاء إنتاجي يحمّل snapshot عند بدء التطبيق أو استعادة جلسة المستخدم.
- لذلك لا أعتبر marker `snapshot_normalization_pending` مسار استعادة إنتاجيًا مكتملًا؛ فهو يعيد تطبيع snapshot فقط عندما يستدعي كود ما `getSnapshot`. لم أضف استدعاءً تخمينيًا إلى startup أو login لأن ذلك قد يعيد حالة قديمة فوق SQLite الحالية أو يطمس عمليات outbox أحدث.
- يلزم ربط الاستعادة بعد تحديد مصدر الحالة المعتمد وترتيب تحميل الحساب/SQLite/outbox، ثم حسم سياسة snapshot مقابل البيانات الأحدث. هذا إغلاق برمجي مطلوب قبل اعتماد recovery.

## ذرية تنفيذ عمليات المزامنة على PostgreSQL ما زالت غير مكتملة — 31-12-2026

- إعادة تتبع مسار التنفيذ أكدت أن حجز `sync_operation_logs` يتم قبل `applySingleOperation`، بينما handlers المتنوعة تستدعي store functions تملك معاملات PostgreSQL الخاصة بها، ثم يتم تحديث سجل العملية في خطوة منفصلة عبر pool.
- لا يوجد حاليًا transaction client موحد يمر عبر جميع operation handlers؛ لذا لا يمكن ضمان commit ذري يجمع الأثر التجاري وتأكيد سجل المزامنة لجميع الأنواع. إبقاء الحالة `needs_review` عند النتيجة الملتبسة يمنع إعادة تنفيذ عمياء، لكنه ليس بديلًا عن الذرية.
- لم أجرِ refactor جزئيًا أو أغيّر ترتيب المعاملات؛ ذلك قد يترك بعض أنواع الفواتير/المخزون/النقد خارج الضمان ويعرّض سلامة البيانات للخطر. يلزم تمرير transaction context بشكل شامل ومراجع لكل handlers قبل إغلاق هذا الـblocker.

## حدود ترتيب outbox المتبقية

- الحماية الحالية تقارن `updated_at` باستخدام مقارنة صارمة؛ وهي تمنع snapshot أقدم من الكتابة فوق حالة أحدث، لكنها لا تحسم تحديثين لهما timestamp متساوٍ، ولا اختلاف ساعات الأجهزة أو الكتابات من أكثر من process.
- لا يجوز تغيير المقارنة إلى `<=` لأن ذلك يسمح لنسخة قديمة مساوية زمنيًا باستبدال حالة أحدث. الحل الصحيح يحتاج revision/sequence monotonic موحدًا مع migration متوافقة وتحديث جميع المنتجين والمستهلكين، ثم اختبار cross-process على Windows وAndroid.

## تشديد التحقق من ردود Android SQLite — 31-12-2026

- أصلحت `src/services/sqliteDriver.ts`: استعلامات Android لم تعد تحوّل فشل/ردًا ناقصًا إلى مصفوفة فارغة أو `null` وكأن القراءة نجحت. أصبح query يتحقق من `ok` ومن أن `rows` مصفوفة، وqueryOne يتحقق من وجود حقل row، وexecute يتحقق من عداد تغييرات رقمي صالح.
- أصبح kvGet يمرر أخطاء التخزين ويرفض JSON التالف بدل إخفاء فساد البيانات على أنه مفتاح غير موجود، كما أصبح readMedia يميز بين غياب الملف وفشل القراءة/رد غير صالح.
- أضفت حارس مصدر regression رقم 23. لم يتم تشغيله أو تشغيل أي build/typecheck/Gradle.
- بقيت مراجعة ردود kvSet/kvRemove/writeMedia/diagnostics على مستوى عقود Capacitor الفعلية، ومراجعة حدود أحجام المعاملات والكتابة المتزامنة بين العمليات.

## تشديد عقود SQLite المحلية على Electron وAndroid — 31-12-2026

- محول Electron في `src/services/sqliteDriver.ts` أصبح يرفض query rows غير المصفوفة، وqueryOne دون حقل row، وعدد تغييرات غير رقمي/سالب، وفشل KV، وردود media غير النصية، وفشل/شكل diagnostics غير الصالح. لم تعد الردود المشوهة تتحول إلى بيانات فارغة أو نجاح صامت.
- مخزن Electron المحلي أصبح يرفض JSON التالف في KV بدل إرجاع null الذي يعني مفتاحًا غير موجود؛ وبذلك لا يختلط تلف القيمة بغيابها.
- في جسر Android، كان `insertWithOnConflict` يعيد `-1` عند فشل الإدخال دون رمي استثناء، بينما كان plugin يرسل `ok:true`. أصبح kvSet وwriteMedia يتحققان من rowId ويرفضان عدم حفظ القيمة. kvRemove يبقي حذف مفتاح غير موجود نجاحًا صحيحًا ولا يعامل صفر صفوف محذوفة كفشل.
- أضيفت حواجز مصدرية 24 و25 لهذه الحالات. لم يتم تشغيل الاختبارات أو Gradle أو build أو typecheck.
- لا تزال ذرية sync PostgreSQL، وتسلسل outbox عبر العمليات، وربط snapshot recovery، وحدود دفعات المعاملات بحاجة إلى إغلاق مستقل. كما لا يثبت هذا الفحص سلامة DB فعلية أو أداء الأجهزة.

## منع إخفاء JSON التالف في مخازن SQLite المطبّعة — 31-12-2026

- كان `safeJsonParse` في `sqliteRepository.ts` يعيد fallback عند فساد JSON، ثم كانت بعض القوائم تستبعد السجل عبر `filter(Boolean)`. هذا يجعل السجل التالف يبدو كأنه غير موجود، وقد يخفي بيانات outbox أو تعارضات أو دفعات أو أصناف/عملاء/فواتير.
- أصبح fallback مقتصرًا على القيمة الفارغة/NULL المتوافقة مع التخزين القديم، بينما JSON غير الفارغ غير القابل للتحليل يوقف القراءة بخطأ واضح بدل إسقاط السجل.
- أضيف source guard رقم 26. لم يتم تشغيله؛ لم يتم تشغيل tests أو build أو typecheck أو Gradle.
- يلزم في الاختبارات النهائية تغطية قواعد بيانات قديمة بها raw_json فارغ للتأكد من استمرار التوافق، وحالات JSON التالف للتأكد من إظهار الخطأ دون تعديل البيانات.

## حدود ذرية مزامنة snapshot إلى SQLite المحلي — 31-12-2026

- راجعت `syncSnapshotToNormalizedSqlite` و`runChunkedSteps`: يتم تجميع أوامر كل الكيانات في قائمة واحدة ثم تقسيمها كل 120 خطوة إلى معاملات منفصلة.
- فاتورة واحدة تُنتج أكثر من خطوة (رأس الفاتورة وعناصرها)، وبالتالي يمكن نظريًا أن يقع حد 120 بين رأس الفاتورة وعناصرها. كما أن توقف التطبيق بين الحزم يترك جزءًا من snapshot مطبقًا. لا أغيّر الحد إلى رقم أكبر أو ألغي التقسيم؛ ذلك قد يتجاوز حدود IPC/Capacitor والذاكرة على أجهزة Android.
- الإغلاق الصحيح يتطلب تمثيل مجموعات معاملات حسب الكيان بحيث تبقى خطوات الفاتورة الواحدة معًا، مع سقف حجم مستقل للمجموعة الكبيرة، ثم اختبار الانقطاع بين الحزم على Windows وAndroid. هذا بند برمجي مفتوح، ولم تُشغّل أي اختبارات أو builds.

## إصلاح تنفيذ INSERT عبر جسر Android SQLite — 31-12-2026

- اكتشفت عيبًا مؤثرًا في `LocalSqlitePlugin.runExecute`: كان يستخدم `SQLiteStatement.executeUpdateDelete()` لكل أوامر الكتابة. هذه الواجهة مخصصة لـ UPDATE/DELETE وليست واجهة تنفيذ INSERT، بينما طبقة المستودع تستخدم INSERT وINSERT OR IGNORE وINSERT ... ON CONFLICT بكثرة، بما فيها عمليات حفظ المنتجات والفواتير وOutbox.
- تم تغييره إلى `stmt.execute()` لجميع أنواع statements ثم قراءة عدد الصفوف المتأثرة عبر `SELECT changes()` داخل نفس اتصال قاعدة البيانات. هذا المسار يُستخدم أيضًا داخل معاملات Android، فيغطي الكتابات الفردية والمعاملات.
- أضيف source guard رقم 27 لمنع رجوع الاستخدام الخاطئ. لم يتم تشغيل الاختبارات أو Gradle؛ الإصلاح مؤكد من مراجعة عقد Android API ومصدر الاستدعاء فقط، ويحتاج تحققًا على جهاز Android في مرحلة الاختبار.
- هذا إصلاح برمجي أساسي، لكنه لا يغلق بعد ذرية مزامنة PostgreSQL أو تقسيم snapshot إلى معاملات أو التزامن بين العمليات.

## استكمال التحقق الصارم من Android SQLite bridge — 31-12-2026

- تم تشديد محول Android في `sqliteDriver.ts`: kvGet لم يعد يعتبر غياب حقل `valueJson` ردًا صحيحًا يعني عدم وجود المفتاح، ويتحقق من نوع القيمة قبل JSON.parse.
- kvSet وkvRemove وwriteMedia أصبحت تتحقق من إقرار `ok` الصريح بدل الاعتماد فقط على أن Promise لم ترفض.
- getDiagnostics أصبح يرفض الرد الفاشل أو الحقول الأساسية الناقصة/غير الرقمية بدل إنشاء تشخيصات ناقصة تبدو صالحة.
- أضيف source guard رقم 28. لم يتم تشغيل أي اختبارات أو builds أو Gradle.
- ذرية مزامنة PostgreSQL ما زالت لا يمكن إغلاقها بأمان دون تمرير عميل transaction واحد عبر جميع عمليات الأعمال ومخازنها. لم أجرِ تعديلًا جزئيًا قد يترك قيود المخزون/الحسابات خارج المعاملة.

## حماية طابور المزامنة المحلي عند غياب SQLite — 31-12-2026

- ظهر مسار fallback القديم المعتمد على KV/IndexedDB عند عدم توفر SQLite: عمليات put/delete كانت تنفذ read-modify-write دون قفل مشترك، ما يسمح لعمليتين متزامنتين بفقد تحديث إحداهما.
- أضيف قفل مستقل لكل حساب حول save/put/delete في هذا المسار، مع تجنب استدعاء دالة الحفظ المقفولة من داخل قفل آخر حتى لا يحدث deadlock.
- مسار SQLite الأساسي لم يتغير، وما زالت PostgreSQL sync transaction atomicity وذرية استيراد snapshot بين الدفعات نقاطًا مفتوحة تتطلب تصميمًا أوسع.
- أضيف source guard رقم 29. لم يتم تشغيل اختبارات أو builds أو Gradle.

