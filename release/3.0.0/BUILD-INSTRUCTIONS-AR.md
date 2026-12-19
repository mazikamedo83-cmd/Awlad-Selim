# تعليمات البناء والتوقيع وإنتاج النسخ النهائية — TEJARTY STORE v3.0.0

يوضح هذا الدليل الخطوات والأوامر الدقيقة لإنتاج حزم التثبيت الرسمية على المنصات الثلاث (**Windows** و**Android** و**iOS**) وترحيل **PostgreSQL 16** باستخدام ملفات التشغيل الآلية في `.github/workflows/` أو بيئات التطوير المعتمدة، دون تضمين أي مفاتيح أو أسرار داخل المستودع.

---

## 1. المتطلبات العامة والتحقق المسبق (CI & PostgreSQL 16)

1. التحقق من الكود، و`TypeScript` (`tsc --noEmit`)، وبناء الواجهة (`vite build`)، وجميع حزم الاختبارات يتم عبر:
   - ملف التشغيل: `.github/workflows/ci.yml`
   - أوامر التحقق المحلية الكاملة:
     ```bash
     npm run lint
     npm run build
     node scripts/run-all-server-tests.mjs
     ```
2. تشغيل اختبار قاعدة البيانات المركزية **PostgreSQL 16** الفعلي (على خادم Staging/CI معزول):
   ```bash
   TEJARTY_REQUIRE_POSTGRES=true \
   AWLAD_REQUIRE_POSTGRES=true \
   DATABASE_URL="postgres://tejarty_store_app:<PASSWORD>@localhost:5432/tejarty_store_ci" \
   JWT_SECRET="<STRONG_JWT_SECRET>" \
   BOOTSTRAP_ADMIN_SECRET="<BOOTSTRAP_SECRET>" \
   node server/tests/postgresRealIntegrationTests.mjs
   ```
3. التحقق الآمن من الترحيل والنسخ الاحتياطي (على خادم PostgreSQL):
   ```bash
   # التحقق الصارم (Read-Only + Fail-Closed — 70 جدولًا و21 Sequence و11 Checksum)
   SOURCE_DATABASE_URL="postgresql://<SRC_USER>:<PASS>@<HOST>:5432/awlad_selim" \
   TARGET_DATABASE_URL="postgresql://tejarty_store_app:<PASS>@<HOST>:5432/tejarty_store" \
   node scripts/migrate-pg-to-tejarty.mjs --verify-only

   # التحقق من سلامة ملف نسخة احتياطية JSON
   node scripts/pg-backup-restore.mjs verify --file <backup.json>

   # استعادة صارمة (يرفض أي --mode غير صالح أو جدول مفقود أو فشل setval)
   node scripts/pg-backup-restore.mjs restore --file <backup.json> --mode clean_restore
   ```

---

## 2. بناء نسخة Windows النهائية (Setup EXE + Portable EXE + Customer ZIP)

- **البيئة المطلوبة**: نظام **Windows x64** (`windows-latest` على GitHub Actions أو جهاز Windows مزوّد بـ Node.js 22 / Bun 1.4.5).
- **ملف التشغيل الآلي**: `.github/workflows/windows-build.yml` (أو `.github/workflows/windows-desktop.yml`).
- **الأوامر التنفيذية على Windows**:
  ```powershell
  bun install --frozen-lockfile
  node scripts/generate-win-icon.mjs
  bun run lint
  bun run electron:dist
  node server/tests/verifyElectronBootstrap.mjs
  bun run windows:customer-zip
  node scripts/package-windows-customer-zip.mjs --verify-only --dist-dir=dist-electron --version=3.0.0
  ```
- **المخرجات المتوقعة في `dist-electron/`**:
  - `TEJARTY-STORE-Setup-3.0.0.exe` (NSIS Installer x64 — مع استخدام `build/installer.nsh` الآمن دون حذف البيانات القديمة)
  - `TEJARTY-STORE-Portable-3.0.0.exe` (نسخة محمولة x64)
  - `TEJARTY-STORE-Windows-Customer-3.0.0.zip` (حزمة تسليم العملاء المنظّمة دون أي أسرار أو بيانات)

---

## 3. بناء نسخة Android الإنتاجية الموقّعة (Signed APK & AAB)

- **البيئة المطلوبة**: JDK 21 + Android SDK (API 36, Build Tools 36.0.0) عبر `.github/workflows/android-release.yml` على `ubuntu-latest`.
- **هوية التطبيق الحالية المعتمدة (للترقية فوق التطبيق القديم)**:
  - `applicationId`: `com.awladselim.erp`
  - `namespace`: `com.tejartystore.app`
  - `versionCode`: `3` (يجب التأكد أن النسخة المثبتة على الأجهزة `< 3`)
  - شهادة التوقيع يجب أن تطابق بصمة SHA-256 الخاصة بـ APK القديم (`apksigner verify --print-certs`).
- **الأسرار المطلوب إضافتها في GitHub Actions Secrets (`Settings -> Secrets and variables -> Actions`)**:
  1. `ANDROID_KEYSTORE_BASE64` — الـ Keystore الإنتاجي القديم المطابق محوّلًا إلى Base64
  2. `ANDROID_KEYSTORE_PASSWORD` — كلمة مرور الـ Keystore
  3. `ANDROID_KEY_ALIAS` — الاسم المستعار للمفتاح (ويُرفض `androiddebugkey` تلقائيًا)
  4. `ANDROID_KEY_PASSWORD` — كلمة مرور المفتاح الخاص
- **أوامر البناء بعد توفر الأسرار**:
  ```bash
  npm run build
  npm run cap:android
  cd android
  ./gradlew assembleRelease bundleRelease --no-daemon
  ```
- **المخرجات المتوقعة في `dist-android/`**:
  - `TEJARTY-STORE-3.0.0-Release.apk`
  - `TEJARTY-STORE-3.0.0-Release.aab`
  - يتم التحقق آليًا داخل الـ workflow عبر `apksigner verify` و`aapt2 dump badging` و`jarsigner -verify` من عدم التوقيع بـ `Android Debug` ومن `com.awladselim.erp` و`android:debuggable="false"`.

---

## 4. بناء نسخة iOS الإنتاجية الموقّعة (Xcode Archive & Signed IPA)

- **البيئة المطلوبة**: نظام **macOS** (`macos-latest` على GitHub Actions) مع **Xcode** وأدوات Apple Code Signing.
- **ملف التشغيل الآلي**: `.github/workflows/mobile-ios.yml`.
- **تنبيه حسم هوية iOS (إلزامي قبل التوقيع)**:
  - إعدادات المشروع وCI الحالية تستخدم `com.tejartystore.app`.
  - قبل التصدير، يجب التحقق في **Apple Developer / App Store Connect / TestFlight** مما إذا كانت توجد نسخة موزعة سابقًا تحت `com.awladselim.erp`:
    - **إذا كانت موجودة وتُراد ترقيتها مباشرًة**: اعتمد الخيار A (`com.awladselim.erp`) واضبط `IOS_PROVISIONING_PROFILE_BASE64` و`project.pbxproj` و`Info.plist` و`capacitor.config.ts` و`mobile-ios.yml` مع إبقاء `SecureVaultPlugin.swift` (`com.awladselim.erp.securevault`) دون تغيير.
    - **إذا لم يوجد إصدار iOS سابق**: اعتمد الخيار B (`com.tejartystore.app`) مع Provisioning Profile مطابق له.
- **أمر المزامنة المنفصل لمنصة iOS**:
  ```bash
  npm run build
  npm run cap:ios
  ```
- **الأسرار المطلوب إضافتها في GitHub Actions Secrets**:
  1. `APPLE_TEAM_ID` — معرّف فريق مطوري Apple
  2. `IOS_DIST_CERT_BASE64` — شهادة التوزيع Apple Distribution (`.p12`) محوّلة إلى Base64
  3. `IOS_DIST_CERT_PASSWORD` — كلمة مرور ملف `.p12`
  4. `IOS_PROVISIONING_PROFILE_BASE64` — ملف `.mobileprovision` محوّل إلى Base64 المطابق للـ Bundle ID المعتمد
- **المخرجات المتوقعة في `dist-ios/`**:
  - `TEJARTY-STORE-3.0.0-Release.ipa`

---

## 5. تنبيهات أمنية إلزامية قبل النشر

- يُمنع رفع أي ملف `.env` أو `.jwt_secret` أو `database.json` أو `.jks` أو `.keystore` أو `.p12` أو `.mobileprovision` أو نسخ احتياطية إلى المستودع أو تضمينها داخل الحزم النهائية.
- لتشغيل السيرفر المركزي بالإنتاج مع PostgreSQL 16، اضبط `TEJARTY_REQUIRE_POSTGRES=true` (أو `AWLAD_REQUIRE_POSTGRES=true` للتوافق القديم) و`DATABASE_URL` و`JWT_SECRET` قوي من `.env.example`.
- لا تعطّل برامج الحماية (مثل Avast) ولا تضف استثناءات أمنية.
