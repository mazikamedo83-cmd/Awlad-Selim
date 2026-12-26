import React, { useState, useMemo } from 'react';
import {
  CheckCircle2, AlertCircle, Edit, UserX, UserCheck, Link2, Printer
} from 'lucide-react';
import { useData } from '../../../context/DataContext';
import { useAuth } from '../../../context/AuthContext';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleNumber } from '../../../i18n/translator';
import { Employee } from '../../../types';
import { Modal } from '../../common/Modal';
import { DocumentActionFooter, SavedDocumentMeta } from '../../common/DocumentActionFooter';
import { PrintDocumentModal, PrintData } from '../../common/PrintDocument';
import { UnifiedDataTable } from '../../common/UnifiedDataTable';
import { getEgyptianPhoneValidationMessage, normalizeEgyptianPhone } from '../../../utils/egyptianPhone';

export const EmployeesView: React.FC = () => {
  const {
    employees, users, representatives, addEmployee, updateEmployee
  } = useData();
  const { currentUser, hasPermission } = useAuth();
  const { t } = usePreferences();
  const canManageEmployees = currentUser?.role === 'admin' || hasPermission('canManageEmployees');
  const canPrintDoc = currentUser?.role === 'admin' || hasPermission('canPrint');

  const [empDeptFilter, setEmpDeptFilter] = useState<string>('all');
  const [empStatusFilter, setEmpStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');
  const [actionMessage, setActionMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Add / Edit Employee Modal
  const [isEmpModalOpen, setIsEmpModalOpen] = useState(false);
  const [editingEmp, setEditingEmp] = useState<Employee | null>(null);
  const [empName, setEmpName] = useState('');
  const [empPhone, setEmpPhone] = useState('');
  const [empJob, setEmpJob] = useState('');
  const [empDept, setEmpDept] = useState('');
  const [empNationalId, setEmpNationalId] = useState('');
  const [empUserId, setEmpUserId] = useState('');
  const [empStatus, setEmpStatus] = useState<'active' | 'suspended'>('active');
  const [empNotes, setEmpNotes] = useState('');
  const [empError, setEmpError] = useState<string | null>(null);
  const [isSavingEmp, setIsSavingEmp] = useState(false);
  const [busyEmpActionId, setBusyEmpActionId] = useState<string | null>(null);
  const [savedEmpSnap, setSavedEmpSnap] = useState<{ meta: SavedDocumentMeta; printData: PrintData } | null>(null);
  const [isEmpDirtyAfterSave, setIsEmpDirtyAfterSave] = useState(false);
  const [printData, setPrintData] = useState<PrintData | null>(null);
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);

  const activeEmployees = useMemo(
    () => employees.filter((e) => e.status !== 'suspended'),
    [employees]
  );

  const suspendedCount = useMemo(
    () => employees.filter((e) => e.status === 'suspended').length,
    [employees]
  );

  const linkedAccountsCount = useMemo(
    () =>
      employees.filter(
        (e) => Boolean(e.userId) || users.some((u) => u.employeeId === e.id || (e.userId && u.id === e.userId))
      ).length,
    [employees, users]
  );

  const employeeDepartments = useMemo(() => {
    const depts = new Set<string>();
    employees.forEach((e) => {
      if (e.department?.trim()) depts.add(e.department.trim());
    });
    return Array.from(depts);
  }, [employees]);

  const filteredEmployees = useMemo(() => {
    return employees.filter((emp) => {
      if (empDeptFilter !== 'all' && (emp.department || '').trim() !== empDeptFilter) return false;
      if (empStatusFilter === 'active') return emp.status !== 'suspended';
      if (empStatusFilter === 'suspended') return emp.status === 'suspended';
      return true;
    });
  }, [employees, empDeptFilter, empStatusFilter]);

  const buildEmployeeCardPrintData = (empLike: {
    code: string;
    name: string;
    phone: string;
    jobTitle: string;
    department: string;
    hireDate?: string;
    nationalId?: string;
    userId?: string | null;
    id?: string;
    status: 'active' | 'suspended';
    notes?: string;
  }): PrintData => {
    const linkedUsr = users.find((u) => u.id === empLike.userId || (empLike.id && u.employeeId === empLike.id));
    return {
      title: t('بطاقة بيانات موظف', 'Employee Profile Card'),
      docNumber: empLike.code,
      docType: t('بطاقة موظف', 'Employee Card'),
      date: empLike.hireDate || new Date().toISOString().slice(0, 10),
      partyName: empLike.name,
      partyPhone: empLike.phone,
      grandTotal: 0,
      notes: [
        `${t('المسمى الوظيفي:', 'Job Title:')} ${t(empLike.jobTitle || '—')}`,
        `${t('القسم:', 'Department:')} ${t(empLike.department || '—')}`,
        `${t('الحالة:', 'Status:')} ${empLike.status === 'active' ? t('نشط', 'Active') : t('موقوف', 'Suspended')}`,
        linkedUsr ? `${t('حساب الدخول:', 'User Account:')} @${linkedUsr.username}` : '',
        empLike.nationalId ? `${t('الرقم القومي:', 'National ID:')} ${empLike.nationalId}` : '',
        empLike.notes || '',
      ].filter(Boolean).join(' | '),
    };
  };

  const openAddEmployeeModal = () => {
    if (!canManageEmployees) return;
    setEditingEmp(null);
    setEmpName('');
    setEmpPhone('');
    setEmpJob('');
    setEmpDept('');
    setEmpNationalId('');
    setEmpUserId('');
    setEmpStatus('active');
    setEmpNotes('');
    setEmpError(null);
    setSavedEmpSnap(null);
    setIsEmpDirtyAfterSave(false);
    setIsEmpModalOpen(true);
  };

  const openEditEmployeeModal = (emp: Employee) => {
    if (!canManageEmployees) return;
    setEditingEmp(emp);
    setEmpName(emp.name);
    setEmpPhone(emp.phone);
    setEmpJob(emp.jobTitle);
    setEmpDept(emp.department);
    setEmpNationalId(emp.nationalId || '');
    const linkedUsr = users.find((u) => u.id === emp.userId || u.employeeId === emp.id);
    setEmpUserId(linkedUsr?.id || emp.userId || '');
    setEmpStatus(emp.status);
    setEmpNotes(emp.notes || '');
    setEmpError(null);
    setSavedEmpSnap({
      meta: {
        docNumber: emp.code,
        docTypeLabel: t('سجل موظف', 'Employee Record'),
        statusLabel: emp.status === 'active' ? t('نشط', 'Active') : t('موقوف', 'Suspended'),
      },
      printData: buildEmployeeCardPrintData(emp),
    });
    setIsEmpDirtyAfterSave(false);
    setIsEmpModalOpen(true);
  };

  const handleEmployeeSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canManageEmployees || isSavingEmp) return;
    if (savedEmpSnap && !isEmpDirtyAfterSave && !editingEmp) return;
    setEmpError(null);
    if (!empName.trim()) {
      setEmpError(t('يرجى إدخال اسم الموظف', 'Please enter the employee name'));
      return;
    }
    const phoneError = getEgyptianPhoneValidationMessage(empPhone, true);
    if (phoneError) {
      setEmpError(t(phoneError, 'Enter a valid 11-digit Egyptian mobile number.'));
      return;
    }
    const normalizedPhone = normalizeEgyptianPhone(empPhone);

    setIsSavingEmp(true);
    try {
      if (editingEmp) {
        const previouslyLinkedUser =
          Boolean(editingEmp.userId) ||
          users.some((u) => u.employeeId === editingEmp.id || u.id === editingEmp.userId);
        const res = await updateEmployee(editingEmp.id, {
          name: empName.trim(),
          phone: normalizedPhone,
          jobTitle: empJob.trim(),
          department: empDept.trim(),
          nationalId: empNationalId.trim() || undefined,
          userId: empUserId ? empUserId : previouslyLinkedUser ? null : undefined,
          status: empStatus,
          notes: empNotes.trim() || undefined,
        });
        if (!res.success) {
          setEmpError(t(res.error || 'تعذر تحديث بيانات الموظف', res.error || 'Could not update employee details'));
          return;
        }
        const updatedEmp: Employee = {
          ...editingEmp,
          name: empName.trim(),
          phone: normalizedPhone,
          jobTitle: empJob.trim(),
          department: empDept.trim(),
          nationalId: empNationalId.trim() || undefined,
          userId: empUserId || undefined,
          status: empStatus,
          notes: empNotes.trim() || undefined,
        };
        setEditingEmp(updatedEmp);
        setSavedEmpSnap({
          meta: {
            docNumber: updatedEmp.code,
            docTypeLabel: t('سجل موظف', 'Employee Record'),
            statusLabel: updatedEmp.status === 'active' ? t('محدّث / نشط', 'Updated / Active') : t('موقوف', 'Suspended'),
          },
          printData: buildEmployeeCardPrintData(updatedEmp),
        });
        setIsEmpDirtyAfterSave(false);
        setActionMessage({
          type: 'success',
          text: t(
            `تم تحديث بيانات الموظف (${empName.trim()}) بنجاح.`,
            `Employee (${empName.trim()}) updated successfully.`
          ),
        });
      } else {
        const generatedCode = `EMP-${employees.length + 101}`;
        const hireDate = new Date().toISOString().split('T')[0];
        const res = await addEmployee({
          code: generatedCode,
          name: empName.trim(),
          phone: normalizedPhone,
          jobTitle: empJob.trim(),
          department: empDept.trim(),
          hireDate,
          nationalId: empNationalId.trim() || undefined,
          userId: empUserId || undefined,
          status: empStatus,
          notes: empNotes.trim() || undefined,
        });
        if (!res.success) {
          setEmpError(t(res.error || 'تعذر إضافة الموظف', res.error || 'Could not add employee'));
          return;
        }
        const createdEmp = (res as any).employee as Employee | undefined;
        if (createdEmp) setEditingEmp(createdEmp);
        const finalCode = createdEmp?.code || generatedCode;
        setSavedEmpSnap({
          meta: {
            docNumber: finalCode,
            docTypeLabel: t('سجل موظف', 'Employee Record'),
            statusLabel: empStatus === 'active' ? t('محفوظ / نشط', 'Saved / Active') : t('محفوظ / موقوف', 'Saved / Suspended'),
          },
          printData: buildEmployeeCardPrintData(
            createdEmp || {
              code: finalCode,
              name: empName.trim(),
              phone: normalizedPhone,
              jobTitle: empJob.trim(),
              department: empDept.trim(),
              hireDate,
              nationalId: empNationalId.trim() || undefined,
              userId: empUserId || undefined,
              status: empStatus,
              notes: empNotes.trim() || undefined,
            }
          ),
        });
        setIsEmpDirtyAfterSave(false);
        setActionMessage({
          type: 'success',
          text: t(
            `تمت إضافة الموظف (${empName.trim()}) بنجاح.`,
            `Employee (${empName.trim()}) added successfully.`
          ),
        });
      }
    } finally {
      setIsSavingEmp(false);
    }
  };

  const handleToggleEmployeeStatus = async (emp: Employee) => {
    if (!canManageEmployees || busyEmpActionId) return;
    setBusyEmpActionId(emp.id);
    try {
      const nextStatus = emp.status === 'active' ? 'suspended' : 'active';
      const res = await updateEmployee(emp.id, { status: nextStatus });
      if (!res.success) {
        setActionMessage({ type: 'error', text: t(res.error || 'تعذر تغيير حالة الموظف', res.error || 'Could not update employee status') });
      } else {
        setActionMessage({
          type: 'success',
          text:
            nextStatus === 'active'
              ? t(`تم تفعيل الموظف (${emp.name}) بنجاح.`, `Employee (${emp.name}) activated successfully.`)
              : t(`تم إيقاف الموظف (${emp.name}) بنجاح.`, `Employee (${emp.name}) suspended successfully.`),
        });
      }
    } finally {
      setBusyEmpActionId(null);
    }
  };

  return (
    <div className="space-y-2">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 bg-white px-2.5 py-2 rounded-lg border border-slate-200">
        <div>
          <h2 className="text-sm font-black text-slate-900 tracking-tight">{t('إدارة شؤون الموظفين', 'Employee Management')}</h2>
          <p className="text-[11px] text-slate-500">
            {t(
              'سجلات الموظفين والكادر الوظيفي والربط الوظيفي الموحد مع حسابات الدخول',
              'Employee records, staff directory, and unified user account linking'
            )}
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {canPrintDoc && (
            <button
              type="button"
              onClick={() => {
                setPrintData({
                  title: t('قائمة الموظفين والكادر الوظيفي', 'Employees & Staff Directory'),
                  docNumber: `EMP-LIST-${new Date().toISOString().slice(0, 10)}`,
                  docType: t('تقرير الموظفين', 'Employees Report'),
                  date: new Date().toISOString().slice(0, 10),
                  tableHeaders: [
                    t('م', '#'),
                    t('الكود والاسم', 'Code & Name'),
                    t('المسمى الوظيفي', 'Job Title'),
                    t('القسم', 'Department'),
                    t('الهاتف', 'Phone'),
                    t('الحالة', 'Status'),
                  ],
                  items: filteredEmployees.map((emp) => ({
                    name: `${emp.code} — ${emp.name}`,
                    unit: t(emp.jobTitle || '—'),
                    quantity: 1,
                    price: 0,
                    discount: 0,
                    total: 0,
                  })),
                  grandTotal: filteredEmployees.length,
                  notes: t(
                    `إجمالي الموظفين المعروضين: ${formatLocaleNumber(filteredEmployees.length)} | النشطون: ${formatLocaleNumber(filteredEmployees.filter((e) => e.status === 'active').length)}`,
                    `Displayed Employees: ${formatLocaleNumber(filteredEmployees.length)} | Active: ${formatLocaleNumber(filteredEmployees.filter((e) => e.status === 'active').length)}`
                  ),
                });
                setIsPrintModalOpen(true);
              }}
              className="h-8 px-2.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-md text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5 text-blue-900" />
              <span>{t('طباعة قائمة الموظفين', 'Print Employees List')}</span>
            </button>
          )}
          {canManageEmployees && (
            <button
              type="button"
              onClick={openAddEmployeeModal}
              className="h-8 px-2.5 bg-[#003589] hover:bg-[#0049B0] text-white rounded-md text-xs font-black cursor-pointer"
            >
              {t('+ إضافة موظف', '+ Add Employee')}
            </button>
          )}
        </div>
      </div>

      {actionMessage && (
        <div
          className={`px-3 py-2 rounded-lg border text-xs font-bold flex items-center justify-between gap-2 ${
            actionMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {actionMessage.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{actionMessage.text}</span>
          </div>
          <button type="button" onClick={() => setActionMessage(null)} className="underline text-[11px] cursor-pointer">
            {t('إغلاق', 'Close')}
          </button>
        </div>
      )}

      {/* Compact Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-px bg-slate-200 dark:bg-[#21375C] border border-slate-200 dark:border-[#21375C] rounded-lg overflow-hidden text-xs">
        <div className="bg-white dark:bg-[#0E1C36] px-2.5 py-1.5">
          <div className="text-[11px] font-bold text-slate-500 dark:text-[#A9BCD9]">{t('الموظفون النشطون', 'Active Employees')}</div>
          <div className="text-sm font-black font-mono tabular-nums text-[var(--tejarty-navy-950)] dark:text-[#F3F7FC]">
            {formatLocaleNumber(activeEmployees.length)}{' '}
            <span className="text-[10px] font-sans text-slate-500 dark:text-[#97AECE]">
              {t(`من أصل ${formatLocaleNumber(employees.length)}`, `of ${formatLocaleNumber(employees.length)}`)}
            </span>
          </div>
        </div>
        <div className="bg-white dark:bg-[#0E1C36] px-2.5 py-1.5">
          <div className="text-[11px] font-bold text-slate-500 dark:text-[#A9BCD9]">{t('الموظفون الموقوفون', 'Suspended Employees')}</div>
          <div className="text-sm font-black font-mono tabular-nums text-slate-700 dark:text-[#DCE6F5]">
            {formatLocaleNumber(suspendedCount)}
          </div>
        </div>
        <div className="bg-white dark:bg-[#0E1C36] px-2.5 py-1.5">
          <div className="text-[11px] font-bold text-slate-500 dark:text-[#A9BCD9]">{t('مربوطون بحساب مستخدم', 'Linked to User Account')}</div>
          <div className="text-sm font-black font-mono tabular-nums text-[var(--tejarty-royal-700)] dark:text-[#85B8FF]">
            {formatLocaleNumber(linkedAccountsCount)}
          </div>
        </div>
      </div>

      {/* Employees Table */}
      <UnifiedDataTable<Employee>
        title={t(`سجل الموظفين (${formatLocaleNumber(filteredEmployees.length)})`, `Employees Directory (${formatLocaleNumber(filteredEmployees.length)})`)}
        data={filteredEmployees}
        serverEntity="employees"
        serverFilters={{
          department: empDeptFilter !== 'all' ? empDeptFilter : undefined,
          status: empStatusFilter !== 'all' ? empStatusFilter : undefined,
        }}
        rowKey={(emp) => emp.id}
        onRowClick={canManageEmployees ? (emp) => openEditEmployeeModal(emp) : undefined}
        compact
        searchPlaceholder={t('بحث باسم الموظف أو الكود أو المسمى الوظيفي أو الهاتف...', 'Search by name, code, job title, or phone...')}
        exportFilename="TEJARTY_STORE_Employees"
        pdfTitle={t('قائمة الموظفين والكادر الوظيفي', 'Employees & Staff Directory')}
        emptyTitle={t('لا يوجد موظفون مطابقون', 'No Matching Employees')}
        emptySubtitle={t('انقر على زر "+ إضافة موظف" للبدء بتسجيل بيانات الكادر الوظيفي والربط مع الحسابات.', 'Click "+ Add Employee" to start registering staff records and linking user accounts.')}
        toolbarFilters={
          <div className="awlad-filter-row w-full">
            <select
              aria-label={t('تصفية بالقسم', 'Filter by Department')}
              value={empDeptFilter}
              onChange={(e) => setEmpDeptFilter(e.target.value)}
              className="h-7 flex-1 min-w-[135px] lg:min-w-0 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] font-bold text-slate-800 dark:text-[#EEF4FC]"
            >
              <option value="all">{t('كل الأقسام', 'All Departments')}</option>
              {employeeDepartments.map((d) => (
                <option key={d} value={d}>{t(d)}</option>
              ))}
            </select>
            <select
              aria-label={t('تصفية بالحالة', 'Filter by Status')}
              value={empStatusFilter}
              onChange={(e) => setEmpStatusFilter(e.target.value as 'all' | 'active' | 'suspended')}
              className="h-7 flex-1 min-w-[135px] lg:min-w-0 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] font-bold text-slate-800 dark:text-[#EEF4FC]"
            >
              <option value="all">{t('كل الحالات', 'All Statuses')}</option>
              <option value="active">{t('نشط فقط', 'Active Only')}</option>
              <option value="suspended">{t('موقوف', 'Suspended')}</option>
            </select>
          </div>
        }
        columns={[
          {
            key: 'code',
            header: t('الكود', 'Code'),
            sortValue: (e) => e.code,
            exportValue: (e) => e.code,
            render: (emp) => (
              <span className="font-mono text-[11px] font-bold text-blue-900 bg-blue-50 px-2 py-0.5 rounded border border-blue-200 whitespace-nowrap">
                {emp.code}
              </span>
            ),
          },
          {
            key: 'name',
            header: t('الاسم والربط الوظيفي', 'Name & Role Link'),
            sortValue: (e) => e.name,
            exportValue: (e) => e.name,
            render: (emp) => {
              const linkedUsr = users.find((u) => u.id === emp.userId || u.employeeId === emp.id);
              const linkedRep = representatives.find(
                (r) =>
                  (emp.identityId && r.identityId === emp.identityId) ||
                  (linkedUsr && r.userId === linkedUsr.id)
              );
              return (
                <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span className="font-black text-slate-900">{emp.name}</span>
                  {linkedUsr && (
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#EEF3FA] text-[#011E58] border border-[#DCE6F5]">
                      @{linkedUsr.username}
                    </span>
                  )}
                  {linkedRep && (
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#DCE6F5] text-[#002160] border border-[#B8CAE8]">
                      {t('مندوب ميداني', 'Field Representative')}
                    </span>
                  )}
                </div>
              );
            },
          },
          {
            key: 'jobTitle',
            header: t('المسمى والقسم', 'Job Title & Department'),
            sortValue: (e) => `${e.jobTitle} ${e.department}`,
            exportValue: (e) => `${t(e.jobTitle)} - ${t(e.department)}`,
            render: (emp) => (
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <span className="font-bold text-slate-800">{emp.jobTitle ? t(emp.jobTitle) : '—'}</span>
                {emp.department && <span className="text-[10.5px] text-slate-500">· {t(emp.department)}</span>}
              </span>
            ),
          },
          {
            key: 'phone',
            header: t('الهاتف', 'Phone'),
            sortValue: (e) => e.phone || '',
            exportValue: (e) => e.phone || '',
            render: (emp) => (
              <span className="font-mono tabular-nums text-slate-600" dir="ltr">
                {emp.phone || '—'}
              </span>
            ),
          },
          {
            key: 'status',
            header: t('الحالة', 'Status'),
            align: 'center',
            sortValue: (e) => e.status,
            exportValue: (e) => (e.status === 'active' ? t('نشط', 'Active') : t('موقوف', 'Suspended')),
            render: (emp) => (
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                  emp.status === 'active'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-red-50 text-red-800 border-red-200'
                }`}
              >
                {emp.status === 'active' ? t('نشط', 'Active') : t('موقوف', 'Suspended')}
              </span>
            ),
          },
          {
            key: 'actions',
            header: t('الإجراءات', 'Actions'),
            align: 'center',
            sortable: false,
            render: (emp) => {
              const linkedUsr = users.find((u) => u.id === emp.userId || u.employeeId === emp.id);
              return (
              <div className="flex items-center justify-center gap-1 flex-wrap" onClick={(e) => e.stopPropagation()}>
                {canPrintDoc && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPrintData(buildEmployeeCardPrintData(emp));
                      setIsPrintModalOpen(true);
                    }}
                    title={t('طباعة بطاقة الموظف', 'Print Employee Card')}
                    className="p-1 rounded-md text-slate-500 hover:text-blue-900 hover:bg-blue-50 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                  </button>
                )}
                {canManageEmployees && (
                  <>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openEditEmployeeModal(emp);
                      }}
                      title={t('تعديل بيانات الموظف', 'Edit Employee Details')}
                      className="p-1 rounded-md text-slate-500 hover:text-blue-900 hover:bg-blue-50 cursor-pointer"
                    >
                      <Edit className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busyEmpActionId === emp.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleEmployeeStatus(emp);
                      }}
                      title={emp.status === 'active' ? t('إيقاف الموظف', 'Suspend Employee') : t('تفعيل الموظف', 'Activate Employee')}
                      className={`p-1 rounded-md cursor-pointer disabled:opacity-40 ${
                        emp.status === 'active' ? 'text-red-500 hover:bg-red-50' : 'text-emerald-600 hover:bg-emerald-50'
                      }`}
                    >
                      {emp.status === 'active' ? <UserX className="w-3.5 h-3.5" /> : <UserCheck className="w-3.5 h-3.5" />}
                    </button>
                  </>
                )}
              </div>
              );
            },
          },
        ]}
      />

      {/* Add / Edit Employee Modal */}
      <Modal
        isOpen={isEmpModalOpen}
        onClose={() => !isSavingEmp && setIsEmpModalOpen(false)}
        title={editingEmp ? t(`تعديل بيانات الموظف: ${editingEmp.name}`, `Edit Employee: ${editingEmp.name}`) : t('إضافة موظف جديد', 'Add New Employee')}
        maxWidth="md"
        footer={
          <DocumentActionFooter
            isSaving={isSavingEmp}
            canSave={canManageEmployees}
            saveDisabled={!empName.trim() || (Boolean(savedEmpSnap) && !isEmpDirtyAfterSave)}
            saveDisabledReason={
              !canManageEmployees
                ? t('لا تملك صلاحية إدارة الموظفين', 'Missing employee management permission')
                : savedEmpSnap && !isEmpDirtyAfterSave
                ? t('تم حفظ السجل بالفعل — عدّل الحقول أو اختر مستند جديد', 'Already saved — edit fields or start a new record')
                : undefined
            }
            saveLabel={editingEmp ? t('حفظ التعديلات', 'Save Changes') : t('حفظ', 'Save')}
            canPrint={canPrintDoc}
            savedDoc={savedEmpSnap?.meta || null}
            isDirtyAfterSave={isEmpDirtyAfterSave}
            printDisabledReason={
              !canPrintDoc
                ? t('لا تملك صلاحية الطباعة', 'Missing print permission')
                : isEmpDirtyAfterSave
                ? t('يرجى حفظ التعديلات قبل طباعة البطاقة', 'Save changes before printing')
                : t('احفظ بيانات الموظف أولاً لتفعيل الطباعة', 'Save employee record first to print')
            }
            onSave={() => { void handleEmployeeSubmit(); }}
            onPrint={() => {
              if (!savedEmpSnap || isEmpDirtyAfterSave || !canPrintDoc) return;
              setPrintData(savedEmpSnap.printData);
              setIsPrintModalOpen(true);
            }}
            onNewDocument={canManageEmployees ? openAddEmployeeModal : undefined}
            newDocumentLabel={t('موظف جديد', 'New Employee')}
            onCancel={() => setIsEmpModalOpen(false)}
          />
        }
      >
        <form id="employee-form" onSubmit={handleEmployeeSubmit} className="space-y-2 text-xs">
          {empError && (
            <div className="p-2 rounded-md bg-red-50 border border-red-200 text-red-800 font-bold">{empError}</div>
          )}

          <div>
            <label className="block text-[11px] font-bold mb-0.5">{t('اسم الموظف الثلاثي:', 'Full Name:')}</label>
            <input
              type="text"
              required
              value={empName}
              onChange={(e) => { setEmpName(e.target.value); if (savedEmpSnap) setIsEmpDirtyAfterSave(true); }}
              className="w-full h-8 border border-slate-300 rounded-md px-2 font-bold"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] font-bold mb-0.5">{t('رقم الهاتف:', 'Phone Number:')}</label>
              <input
                type="tel"
                required
                dir="ltr"
                value={empPhone}
                onChange={(e) => { setEmpPhone(e.target.value); if (savedEmpSnap) setIsEmpDirtyAfterSave(true); }}
                className="w-full h-8 border border-slate-300 rounded-md px-2 font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold mb-0.5">{t('الرقم القومي (اختياري):', 'National ID (Optional):')}</label>
              <input
                type="text"
                dir="ltr"
                value={empNationalId}
                onChange={(e) => { setEmpNationalId(e.target.value); if (savedEmpSnap) setIsEmpDirtyAfterSave(true); }}
                className="w-full h-8 border border-slate-300 rounded-md px-2 font-mono"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] font-bold mb-0.5">{t('المسمى الوظيفي:', 'Job Title:')}</label>
              <input
                type="text"
                required
                value={empJob}
                onChange={(e) => { setEmpJob(e.target.value); if (savedEmpSnap) setIsEmpDirtyAfterSave(true); }}
                className="w-full h-8 border border-slate-300 rounded-md px-2"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold mb-0.5">{t('القسم:', 'Department:')}</label>
              <input
                type="text"
                required
                value={empDept}
                onChange={(e) => { setEmpDept(e.target.value); if (savedEmpSnap) setIsEmpDirtyAfterSave(true); }}
                className="w-full h-8 border border-slate-300 rounded-md px-2"
              />
            </div>
          </div>
          <div>
            <label className="block text-[11px] font-bold mb-0.5">{t('الحالة:', 'Status:')}</label>
            <select
              value={empStatus}
              onChange={(e) => { setEmpStatus(e.target.value as 'active' | 'suspended'); if (savedEmpSnap) setIsEmpDirtyAfterSave(true); }}
              className="w-full h-8 border border-slate-300 rounded-md px-2 font-bold bg-white"
            >
              <option value="active">{t('نشط (على رأس العمل)', 'Active (On Duty)')}</option>
              <option value="suspended">{t('موقوف', 'Suspended')}</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-bold mb-0.5 flex items-center gap-1">
              <Link2 className="w-3.5 h-3.5 text-[#003589]" />
              <span>{t('ربط بحساب مستخدم دخول للنظام (اختياري):', 'Link to System Login User Account (Optional):')}</span>
            </label>
            <select
              value={empUserId}
              onChange={(e) => { setEmpUserId(e.target.value); if (savedEmpSnap) setIsEmpDirtyAfterSave(true); }}
              className="w-full h-8 border border-slate-300 rounded-md px-2 font-bold bg-slate-50"
            >
              <option value="">{t('-- بدون ربط بحساب مستخدم --', '-- Not linked to a user account --')}</option>
              {users
                .filter((u) => {
                  if (u.role === 'customer') return false;
                  const claimedByOtherEmployee = employees.some(
                    (e) => e.id !== editingEmp?.id && e.userId === u.id
                  );
                  const linkedToCurrentEditing = Boolean(
                    editingEmp && (u.employeeId === editingEmp.id || u.id === editingEmp.userId)
                  );
                  return linkedToCurrentEditing || (!u.employeeId && !claimedByOtherEmployee);
                })
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.fullName} (@{u.username}) — {t(u.role)}
                  </option>
                ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-bold mb-0.5">{t('ملاحظات:', 'Notes:')}</label>
            <input
              type="text"
              value={empNotes}
              onChange={(e) => { setEmpNotes(e.target.value); if (savedEmpSnap) setIsEmpDirtyAfterSave(true); }}
              className="w-full h-8 border border-slate-300 rounded-md px-2"
            />
          </div>
        </form>
      </Modal>

      <PrintDocumentModal
        isOpen={isPrintModalOpen}
        onClose={() => setIsPrintModalOpen(false)}
        data={printData}
      />
    </div>
  );
};
