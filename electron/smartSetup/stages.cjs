const SETUP_STAGES = [
  {
    id: 'system_check',
    order: 1,
    titleAr: 'فحص متطلبات الجهاز',
    titleEn: 'Checking System Requirements',
    progressStart: 2,
    progressEnd: 10,
  },
  {
    id: 'pg_detect',
    order: 2,
    titleAr: 'فحص وجود PostgreSQL',
    titleEn: 'Detecting PostgreSQL',
    progressStart: 10,
    progressEnd: 20,
  },
  {
    id: 'pg_download',
    order: 3,
    titleAr: 'تحميل PostgreSQL عند الحاجة',
    titleEn: 'Downloading PostgreSQL (if needed)',
    progressStart: 20,
    progressEnd: 45,
  },
  {
    id: 'pg_install',
    order: 4,
    titleAr: 'تثبيت PostgreSQL',
    titleEn: 'Installing PostgreSQL',
    progressStart: 45,
    progressEnd: 65,
  },
  {
    id: 'db_create',
    order: 5,
    titleAr: 'إنشاء قاعدة البيانات',
    titleEn: 'Creating Database',
    progressStart: 65,
    progressEnd: 74,
  },
  {
    id: 'db_migrate',
    order: 6,
    titleAr: 'تجهيز الجداول والعلاقات',
    titleEn: 'Running Database Migrations',
    progressStart: 74,
    progressEnd: 83,
  },
  {
    id: 'server_setup',
    order: 7,
    titleAr: 'إعداد السيرفر',
    titleEn: 'Configuring Backend Service',
    progressStart: 83,
    progressEnd: 90,
  },
  {
    id: 'network_setup',
    order: 8,
    titleAr: 'إعداد الشبكة المحلية',
    titleEn: 'Configuring Local Network & Firewall',
    progressStart: 90,
    progressEnd: 95,
  },
  {
    id: 'connection_test',
    order: 9,
    titleAr: 'اختبار الاتصال',
    titleEn: 'Testing Database & Server Connection',
    progressStart: 95,
    progressEnd: 99,
  },
  {
    id: 'finish',
    order: 10,
    titleAr: 'إنهاء التثبيت',
    titleEn: 'Finalizing Installation',
    progressStart: 99,
    progressEnd: 100,
  },
];

function createInitialStagesState() {
  return SETUP_STAGES.map((stage) => ({
    ...stage,
    status: 'pending', // 'pending' | 'running' | 'completed' | 'skipped' | 'failed'
    detail: '',
    error: null,
  }));
}

module.exports = {
  SETUP_STAGES,
  createInitialStagesState,
};
