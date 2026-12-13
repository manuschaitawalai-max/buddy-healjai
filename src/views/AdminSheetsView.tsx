import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  auth,
  authorizeWorkspaceSheetsAccess,
  checkIsAuthorizedAdmin,
  clearWorkspaceSheetsAccessToken,
  getWorkspaceSheetsAccessToken,
  listPendingAnonStatsEvents,
  listRecentAnonStatsEvents,
  loadPublicAnalyticsConfig,
  loginWithEmailFirebase,
  markAnonStatsEventsSynced,
  PRIMARY_ADMIN_EMAIL,
  registerAdminEmailFirebase,
  reloadCurrentFirebaseUser,
  resendVerificationEmail,
  savePublicAnalyticsConfig,
  sendPasswordResetFirebase,
  signInAdminWithGoogle,
  signOutFirebase,
  subscribeAuth,
  type AnalyticsConfigRecord,
  type AnonStatsEventRecord,
} from '../services/firebase';
import {
  buildDashboardDataFromAnonEvents,
  clearCachedAnalyticsEndpoint,
  createMasterAnalyticsSpreadsheet,
  extractSpreadsheetIdFromUrl,
  isSafeGoogleSheetsUrl,
  updateExistingAnalyticsSpreadsheet,
} from '../services/googleSheets';
import { copyToClipboardSafe } from '../utils/helpers';

interface AdminSheetsViewProps {
  onExitAdmin: () => void;
  onToast: (emoji: string, text: string) => void;
}

type EmailAuthMode = 'login' | 'register';

export function AdminSheetsView({ onExitAdmin, onToast }: AdminSheetsViewProps) {
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(() => auth.currentUser);
  const [authChecking, setAuthChecking] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [authDenyReason, setAuthDenyReason] = useState<string | null>(null);
  const verifiedAdminUidRef = useRef<string | null>(null);

  // Admin Login state
  const [emailMode, setEmailMode] = useState<EmailAuthMode>('login');
  const [loginEmail, setLoginEmail] = useState(PRIMARY_ADMIN_EMAIL);
  const [loginPassword, setLoginPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginInfo, setLoginInfo] = useState<string | null>(null);
  const [showOpenNewTabHint, setShowOpenNewTabHint] = useState(false);

  // Google Sheets state
  const [savedConfig, setSavedConfig] = useState<AnalyticsConfigRecord | null>(null);
  const [sheetUrlInput, setSheetUrlInput] = useState('');
  const [loadingCloudStats, setLoadingCloudStats] = useState(false);
  const [pendingEvents, setPendingEvents] = useState<AnonStatsEventRecord[]>([]);
  const [cloudSummary, setCloudSummary] = useState<{
    totalEvents: number;
    totalVisits: number;
    uniqueUsers: number;
    totalActivities: number;
    totalGamePlays: number;
  }>({
    totalEvents: 0,
    totalVisits: 0,
    uniqueUsers: 0,
    totalActivities: 0,
    totalGamePlays: 0,
  });

  const [sheetsActionBusy, setSheetsActionBusy] = useState(false);
  const [sheetsStatusStep, setSheetsStatusStep] = useState<string | null>(null);
  const [sheetsCardError, setSheetsCardError] = useState<{
    kind: 'scope' | 'api_disabled' | 'popup' | 'other';
    message: string;
  } | null>(null);
  const [confirmSheetsSyncOpen, setConfirmSheetsSyncOpen] = useState(false);
  const [lastSheetsSyncInfo, setLastSheetsSyncInfo] = useState<{ rows: number; at: string } | null>(null);
  const [showManualLinkBox, setShowManualLinkBox] = useState(false);
  const [savingLinkBusy, setSavingLinkBusy] = useState(false);

  const shareableAdminUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/admin.html';
    const baseUrl = new URL(window.location.href);
    baseUrl.search = '';
    baseUrl.hash = '';
    baseUrl.pathname = baseUrl.pathname
      .replace(/\/(admin|admin-portal|admin-sheets|admin\.html|index\.html)\/?$/i, '/')
      .replace(/\/?$/, '/');
    return new URL('admin.html', baseUrl).toString();
  }, []);

  const linkedSheetUrl = useMemo(() => {
    const candidate = savedConfig?.spreadsheetUrl || '';
    return candidate && isSafeGoogleSheetsUrl(candidate) ? candidate : null;
  }, [savedConfig?.spreadsheetUrl]);

  const verifyCurrentUser = useCallback(async (user: FirebaseUser | null) => {
    setFbUser(user);
    if (!user) {
      verifiedAdminUidRef.current = null;
      setIsAdmin(false);
      setAuthDenyReason(null);
      setAuthChecking(false);
      return;
    }
    const alreadyVerifiedSameUser = verifiedAdminUidRef.current === user.uid;
    if (!alreadyVerifiedSameUser) {
      setAuthChecking(true);
    }
    try {
      const check = await checkIsAuthorizedAdmin(user);
      verifiedAdminUidRef.current = check.isAdmin ? user.uid : null;
      setIsAdmin(check.isAdmin);
      setAuthDenyReason(check.isAdmin ? null : check.reason || 'not_in_allowlist');
    } finally {
      setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    const unsub = subscribeAuth((user) => {
      void verifyCurrentUser(user);
    });
    return () => unsub();
  }, [verifyCurrentUser]);

  const loadCloudSheetState = useCallback(async () => {
    if (!isAdmin) return;
    setLoadingCloudStats(true);
    try {
      const [cfg, queued, recentCloudEvents] = await Promise.all([
        loadPublicAnalyticsConfig(),
        listPendingAnonStatsEvents().catch(() => []),
        listRecentAnonStatsEvents(1000).catch(() => []),
      ]);
      setSavedConfig(cfg);
      setPendingEvents(queued);
      if (cfg?.spreadsheetUrl) {
        setSheetUrlInput((prev) => prev || cfg.spreadsheetUrl);
      }
      const computed = buildDashboardDataFromAnonEvents(recentCloudEvents, cfg?.spreadsheetUrl || '');
      setCloudSummary({
        totalEvents: recentCloudEvents.length,
        totalVisits: computed.kpis.totalVisits,
        uniqueUsers: computed.kpis.uniqueUsers,
        totalActivities: computed.kpis.totalActivities,
        totalGamePlays: computed.kpis.totalGamePlays,
      });
    } catch (err) {
      setSheetsCardError({
        kind: 'other',
        message: err instanceof Error ? err.message : 'ไม่สามารถโหลดข้อมูลจากระบบฐานข้อมูลได้',
      });
    } finally {
      setLoadingCloudStats(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (isAdmin) {
      void loadCloudSheetState();
    }
  }, [isAdmin, loadCloudSheetState]);

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoginInfo(null);
    setShowOpenNewTabHint(false);
    setLoginBusy(true);
    const cleanEmail = loginEmail.trim().toLowerCase();
    try {
      if (emailMode === 'register') {
        const user = await registerAdminEmailFirebase(cleanEmail, loginPassword);
        setLoginInfo(
          `สร้างบัญชีและส่งอีเมลยืนยันไปที่ ${cleanEmail} แล้ว กรุณาเปิดอีเมลกดยืนยันตัวตน จากนั้นกด "ฉันยืนยันแล้ว รีเฟรชสิทธิ์"`
        );
        await verifyCurrentUser(user);
      } else {
        const user = await loginWithEmailFirebase(cleanEmail, loginPassword);
        await verifyCurrentUser(user);
      }
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      if (code === 'auth/email-already-in-use') {
        setEmailMode('login');
        setLoginError('อีเมลนี้มีบัญชีอยู่แล้ว กรุณากรอกรหัสผ่านเพื่อเข้าสู่ระบบ หรือกด "ลืมรหัสผ่าน" ค่ะ');
      } else if (code === 'auth/weak-password') {
        setLoginError('รหัสผ่านต้องมีความยาวอย่างน้อย 6 ตัวอักษรค่ะ');
      } else if (
        code === 'auth/invalid-credential' ||
        code === 'auth/wrong-password' ||
        code === 'auth/user-not-found'
      ) {
        setLoginError(
          'ไม่พบรหัสผ่านของอีเมลนี้หรือรหัสผ่านไม่ถูกต้อง หากยังไม่เคยตั้งรหัสผ่านให้สลับไปแท็บ "ตั้งรหัสผ่านครั้งแรก" หรือกด Sign in with Google ด้านบนค่ะ'
        );
      } else {
        setLoginError('เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่อีกครั้ง หรือใช้ปุ่ม Sign in with Google ค่ะ');
      }
    } finally {
      setLoginBusy(false);
    }
  };

  const handleGoogleLogin = async () => {
    setLoginError(null);
    setLoginInfo(null);
    setShowOpenNewTabHint(false);
    setLoginBusy(true);
    try {
      const user = await signInAdminWithGoogle();
      await verifyCurrentUser(user);
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      const msg = err instanceof Error ? err.message : String(err);
      if (code === 'auth/unauthorized-domain' || msg.includes('unauthorized-domain')) {
        const host = typeof window !== 'undefined' ? window.location.hostname : '';
        setLoginError(
          `โดเมน "${host}" ยังไม่ได้ถูกอนุญาตใน Firebase Console (Authentication > Settings > Authorized domains) กรุณาใช้แท็บ "อีเมลและรหัสผ่าน" ด้านล่างค่ะ`
        );
      } else if (
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        msg.includes('popup-blocked') ||
        msg.includes('popup-closed')
      ) {
        setShowOpenNewTabHint(true);
        setLoginError(
          'เบราว์เซอร์บล็อกหน้าต่างป๊อปอัป กรุณากดเปิดหน้าหลังบ้านในแท็บใหม่ หรือเข้าสู่ระบบด้วยอีเมลและรหัสผ่านด้านล่างค่ะ'
        );
      } else {
        setShowOpenNewTabHint(true);
        setLoginError(
          `ไม่สามารถล็อกอิน Google ได้ (${code || 'popup_error'}) กรุณาใช้อีเมล/รหัสผ่านด้านล่าง หรือเปิดหน้าหลังบ้านในแท็บใหม่ค่ะ`
        );
      }
    } finally {
      setLoginBusy(false);
    }
  };

  const handleAdminPasswordReset = async () => {
    const clean = loginEmail.trim().toLowerCase();
    if (!clean) {
      setLoginError('กรุณากรอกอีเมลผู้ดูแลระบบก่อนกดลืมรหัสผ่านค่ะ');
      return;
    }
    setLoginBusy(true);
    setLoginError(null);
    try {
      await sendPasswordResetFirebase(clean);
      setLoginInfo(`ส่งลิงก์ตั้งรหัสผ่านไปที่ ${clean} แล้ว กรุณาตรวจกล่องจดหมาย (รวมถึงถังขยะ/Spam) ค่ะ`);
    } catch {
      setLoginError('ไม่สามารถส่งอีเมลรีเซ็ตรหัสผ่านได้ กรุณาตรวจสอบอีเมลอีกครั้งค่ะ');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleAdminSignOut = async () => {
    await signOutFirebase();
    verifiedAdminUidRef.current = null;
    setSavedConfig(null);
    setIsAdmin(false);
    setAuthDenyReason(null);
    setSheetsCardError(null);
    onToast('👋', 'ออกจากระบบผู้ดูแลแล้ว');
  };

  const ensureWorkspaceTokenWithCheck = async (forceRefresh = false): Promise<string> => {
    if (forceRefresh) {
      clearWorkspaceSheetsAccessToken();
    } else {
      const existing = getWorkspaceSheetsAccessToken();
      if (existing) return existing;
    }
    const authRes = await authorizeWorkspaceSheetsAccess();
    const check = await checkIsAuthorizedAdmin(authRes.user);
    if (!check.isAdmin) {
      clearWorkspaceSheetsAccessToken();
      throw new Error(
        `บัญชีที่เลือก (${authRes.user.email || 'ไม่ระบุ'}) ไม่มีสิทธิ์ผู้ดูแลระบบ กรุณาเลือกบัญชี ${PRIMARY_ADMIN_EMAIL}`
      );
    }
    return authRes.accessToken;
  };

  const handleSheetsActionError = (err: unknown, mode: 'create' | 'update') => {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    const msg = err instanceof Error ? err.message : String(err);
    const combined = `${code} ${msg}`;

    if (msg === 'MISSING_SHEETS_SCOPE' || msg.includes('MISSING_SHEETS_SCOPE')) {
      clearWorkspaceSheetsAccessToken();
      const text =
        'ยังไม่ได้ติ๊กถูกอนุญาตสิทธิ์ Google Sheets ในหน้าต่าง Google ค่ะ (กดปุ่มลองใหม่แล้วติ๊กถูก ✅ ช่องสิทธิ์ Google Sheets / Google Drive ก่อนกด Continue)';
      setSheetsCardError({ kind: 'scope', message: text });
      onToast('⚠️', 'กรุณาติ๊กถูกอนุญาตสิทธิ์ Google Sheets ก่อนกด Continue');
      return;
    }

    if (msg === 'SHEETS_API_DISABLED' || msg.includes('SHEETS_API_DISABLED')) {
      const text =
        'โปรเจกต์ Google Cloud (buddy-8fb75) ยังไม่ได้เปิดใช้งาน Google Sheets API กรุณากดปุ่ม "เปิดใช้งาน Google Sheets API" ด้านล่าง 1 ครั้งแล้วกลับมากดสร้างใหม่ได้เลยค่ะ';
      setSheetsCardError({ kind: 'api_disabled', message: text });
      onToast('⚠️', 'กรุณากดเปิดใช้งาน Google Sheets API 1 ครั้งก่อนค่ะ');
      return;
    }

    if (
      combined.includes('popup-closed-by-user') ||
      combined.includes('popup-blocked') ||
      combined.includes('cancelled-popup-request') ||
      combined.includes('unauthorized-domain')
    ) {
      clearWorkspaceSheetsAccessToken();
      const text = combined.includes('unauthorized-domain')
        ? `โดเมนปัจจุบัน (${typeof window !== 'undefined' ? window.location.hostname : ''}) ยังไม่ได้อนุญาตใน Firebase Auth กรุณาเปิดผ่านลิงก์หลักหรือเพิ่มโดเมน`
        : combined.includes('popup-blocked')
          ? 'เบราว์เซอร์บล็อกหน้าต่างป๊อปอัป Google กรุณากดอนุญาตป๊อปอัป หรือกด "เปิดหน้านี้ในแท็บใหม่" ด้านล่างค่ะ'
          : 'หน้าต่างขอสิทธิ์ Google ถูกปิดก่อนเสร็จสิ้น (กด Go to buddy-8fb75.firebaseapp.com (unsafe) → ติ๊กถูก ✅ ช่องสิทธิ์ → กด Continue ค่ะ)';
      setSheetsCardError({ kind: 'popup', message: text });
      onToast('⚠️', mode === 'create' ? 'ยังไม่ได้อนุญาตสิทธิ์สร้าง Google Sheets' : 'ยังไม่ได้อนุญาตสิทธิ์อัปเดต Google Sheets');
      return;
    }

    clearWorkspaceSheetsAccessToken();
    const fallbackText =
      msg || (mode === 'create' ? 'ไม่สามารถสร้างไฟล์ Google Sheets ได้' : 'อัปเดตข้อมูลเข้า Google Sheets ไม่สำเร็จ');
    setSheetsCardError({ kind: 'other', message: fallbackText });
    onToast('⚠️', fallbackText);
  };

  const handleCreateMasterGoogleSheet = async (forceRefreshToken = false) => {
    setSheetsActionBusy(true);
    setSheetsCardError(null);
    setSheetsStatusStep('กำลังเปิดหน้าต่างยืนยันสิทธิ์บัญชี Google...');
    try {
      let token = await ensureWorkspaceTokenWithCheck(forceRefreshToken);
      setSheetsStatusStep('กำลังดึงสถิติผู้ใช้งานจริงทั้งหมดจากระบบ...');
      const recentEvents = await listRecentAnonStatsEvents(1000).catch(() => []);

      setSheetsStatusStep('กำลังสร้าง Google Sheets ครบ 5 ชีตลง Google Drive ของคุณ...');
      let created;
      try {
        created = await createMasterAnalyticsSpreadsheet(token, recentEvents);
      } catch (innerErr) {
        if (innerErr instanceof Error && innerErr.message === 'WORKSPACE_TOKEN_EXPIRED') {
          setSheetsStatusStep('สิทธิ์หมดอายุ กำลังขอสิทธิ์ Google ใหม่...');
          token = await ensureWorkspaceTokenWithCheck(true);
          created = await createMasterAnalyticsSpreadsheet(token, recentEvents);
        } else {
          throw innerErr;
        }
      }

      setSheetsStatusStep('กำลังบันทึกลิงก์ไฟล์ Google Sheets...');
      await savePublicAnalyticsConfig({
        appsScriptUrl: '',
        spreadsheetId: created.spreadsheetId,
        spreadsheetUrl: created.spreadsheetUrl,
        spreadsheetTitle: created.title,
      });
      clearCachedAnalyticsEndpoint();
      setSheetUrlInput(created.spreadsheetUrl);

      if (pendingEvents.length > 0) {
        await markAnonStatsEventsSynced(pendingEvents.map((e) => e.id));
      }

      setLastSheetsSyncInfo({
        rows: created.updatedRows,
        at: new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }),
      });
      onToast('🎉', 'สร้าง Google Sheets (5 ชีต) สำเร็จแล้ว! กดเปิดดูสถิติได้เลย');
      await loadCloudSheetState();
    } catch (err) {
      handleSheetsActionError(err, 'create');
    } finally {
      setSheetsActionBusy(false);
      setSheetsStatusStep(null);
    }
  };

  const executeUpdateExistingGoogleSheet = async () => {
    setConfirmSheetsSyncOpen(false);
    setSheetsActionBusy(true);
    setSheetsCardError(null);
    setSheetsStatusStep('กำลังตรวจสอบสิทธิ์ Google Sheets...');
    try {
      const targetId =
        savedConfig?.spreadsheetId ||
        (linkedSheetUrl ? extractSpreadsheetIdFromUrl(linkedSheetUrl) : '');
      if (!targetId) {
        throw new Error('ไม่พบรหัสไฟล์ Google Sheets กรุณากดสร้างไฟล์ Google Sheets ใหม่ก่อนค่ะ');
      }

      let token = await ensureWorkspaceTokenWithCheck();
      setSheetsStatusStep('กำลังดึงสถิติล่าสุดจากระบบ...');
      const recentEvents = await listRecentAnonStatsEvents(1000).catch(() => []);

      setSheetsStatusStep('กำลังอัปเดตสถิติทั้ง 5 ชีตเข้า Google Sheets...');
      let updated;
      try {
        updated = await updateExistingAnalyticsSpreadsheet(token, targetId, recentEvents);
      } catch (innerErr) {
        if (innerErr instanceof Error && innerErr.message === 'WORKSPACE_TOKEN_EXPIRED') {
          setSheetsStatusStep('สิทธิ์หมดอายุ กำลังขอสิทธิ์ Google ใหม่...');
          token = await ensureWorkspaceTokenWithCheck(true);
          updated = await updateExistingAnalyticsSpreadsheet(token, targetId, recentEvents);
        } else {
          throw innerErr;
        }
      }

      await savePublicAnalyticsConfig({
        appsScriptUrl: '',
        spreadsheetId: updated.spreadsheetId,
        spreadsheetUrl: updated.spreadsheetUrl,
        spreadsheetTitle: updated.title,
      });
      clearCachedAnalyticsEndpoint();

      if (pendingEvents.length > 0) {
        await markAnonStatsEventsSynced(pendingEvents.map((e) => e.id));
      }

      setLastSheetsSyncInfo({
        rows: updated.updatedRows,
        at: new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }),
      });
      onToast('✅', `อัปเดตสถิติล่าสุด (${updated.updatedRows} แถว) เข้า Google Sheets แล้ว!`);
      await loadCloudSheetState();
    } catch (err) {
      handleSheetsActionError(err, 'update');
    } finally {
      setSheetsActionBusy(false);
      setSheetsStatusStep(null);
    }
  };

  const handleSaveManualSheetLink = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUrl = sheetUrlInput.trim();
    if (!isSafeGoogleSheetsUrl(cleanUrl)) {
      setSheetsCardError({
        kind: 'other',
        message: 'กรุณาวางลิงก์ Google Sheets ที่ขึ้นต้นด้วย https://docs.google.com/spreadsheets/d/...',
      });
      return;
    }
    setSavingLinkBusy(true);
    setSheetsCardError(null);
    try {
      await savePublicAnalyticsConfig({
        appsScriptUrl: '',
        spreadsheetId: extractSpreadsheetIdFromUrl(cleanUrl),
        spreadsheetUrl: cleanUrl,
        spreadsheetTitle: 'Buddy Heal Jai — Analytics Stats (5 Sheets)',
      });
      clearCachedAnalyticsEndpoint();
      setShowManualLinkBox(false);
      onToast('✅', 'เชื่อมลิงก์ Google Sheets แล้ว! กด "อัปเดตสถิติล่าสุด" เพื่อใส่ข้อมูล 5 ชีตได้เลย');
      await loadCloudSheetState();
    } catch (err) {
      setSheetsCardError({
        kind: 'other',
        message: err instanceof Error ? err.message : 'ไม่สามารถบันทึกลิงก์ได้',
      });
    } finally {
      setSavingLinkBusy(false);
    }
  };

  // --- AUTH GATE ---
  if (authChecking) {
    return (
      <div className="min-h-screen bg-pastel-canvas text-ink flex items-center justify-center p-4">
        <div className="bg-white rounded-3xl p-8 shadow-soft border border-emerald-100 text-center space-y-3 max-w-sm w-full">
          <div className="text-3xl animate-pulse">📗</div>
          <p className="font-display font-bold text-ink">กำลังตรวจสอบสิทธิ์ผู้ดูแลระบบ...</p>
        </div>
      </div>
    );
  }

  if (!fbUser || !isAdmin) {
    return (
      <div className="min-h-screen bg-pastel-canvas text-ink flex flex-col justify-center items-center p-4">
        <div className="max-w-md w-full bg-white rounded-3xl p-6 sm:p-8 shadow-soft border border-emerald-100 space-y-5">
          <div>
            <p className="text-xs font-display font-bold text-emerald-700">
              📗 GOOGLE SHEETS ANALYTICS • BUDDY HEAL JAI
            </p>
            <h1 className="font-display font-bold text-xl text-ink mt-1.5">
              หลังบ้าน Google Sheets สถิติผู้ใช้งาน
            </h1>
            <p className="text-xs text-ink-muted mt-1 leading-relaxed">
              เข้าสู่ระบบด้วยบัญชีผู้ดูแล ({PRIMARY_ADMIN_EMAIL}) เพื่อสร้าง อัปเดต และเปิดดูสถิติผู้เข้าใช้งานทั้งหมดใน Google Sheets
            </p>
          </div>

          {fbUser && !isAdmin && (
            <div className="rounded-2xl bg-rose-50 border border-rose-200 p-4 space-y-2.5 text-xs">
              <p className="font-display font-bold text-rose-800">
                บัญชีปัจจุบัน ({fbUser.email || 'ไม่ระบุอีเมล'}){' '}
                {authDenyReason === 'email_unverified' ? 'ยังไม่ได้ยืนยันอีเมล' : 'ไม่มีสิทธิ์ผู้ดูแลระบบ'}
              </p>
              {authDenyReason === 'email_unverified' ? (
                <div className="space-y-2 text-rose-700">
                  <p>กรุณากดยืนยันลิงก์ในอีเมลก่อนเข้าใช้งานค่ะ</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await resendVerificationEmail();
                        onToast('📧', 'ส่งอีเมลยืนยันอีกครั้งแล้ว');
                      }}
                      className="px-3 py-1.5 rounded-xl bg-white border border-rose-300 font-display font-semibold"
                    >
                      ส่งอีเมลยืนยันซ้ำ
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const refreshed = await reloadCurrentFirebaseUser();
                        await verifyCurrentUser(refreshed);
                      }}
                      className="px-3 py-1.5 rounded-xl bg-rose-600 text-white font-display font-semibold"
                    >
                      ฉันยืนยันแล้ว รีเฟรชสิทธิ์
                    </button>
                  </div>
                </div>
              ) : (
                <p className="text-rose-700">กรุณาเข้าสู่ระบบด้วยบัญชี {PRIMARY_ADMIN_EMAIL}</p>
              )}
              <button
                type="button"
                onClick={() => void handleAdminSignOut()}
                className="w-full min-h-[40px] rounded-xl bg-white border border-rose-300 text-rose-800 font-display font-semibold"
              >
                ออกจากระบบบัญชีนี้
              </button>
            </div>
          )}

          {(!fbUser || !isAdmin) && (
            <>
              <button
                type="button"
                disabled={loginBusy}
                onClick={handleGoogleLogin}
                className="w-full min-h-[48px] inline-flex items-center justify-center gap-3 bg-white hover:bg-slate-50 text-[#1f1f1f] border border-[#747775] rounded-full px-5 py-2.5 text-sm font-medium shadow-2xs transition disabled:opacity-60"
              >
                <svg className="w-5 h-5 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
                <span>Sign in with Google</span>
              </button>

              {showOpenNewTabHint && (
                <a
                  href={shareableAdminUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 rounded-2xl bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 font-display font-bold text-xs transition"
                >
                  <span>↗️</span>
                  <span>เปิดหน้านี้ในแท็บใหม่</span>
                </a>
              )}

              <div className="flex items-center gap-3 text-[11px] text-ink-muted">
                <span className="flex-1 h-px bg-slate-200" />
                <span>หรือใช้อีเมลและรหัสผ่าน</span>
                <span className="flex-1 h-px bg-slate-200" />
              </div>

              <div className="grid grid-cols-2 rounded-2xl bg-slate-100 p-1 gap-1 text-xs font-display font-semibold">
                <button
                  type="button"
                  onClick={() => {
                    setEmailMode('login');
                    setLoginError(null);
                  }}
                  className={`py-2 rounded-xl transition ${
                    emailMode === 'login' ? 'bg-white text-sky-700 shadow-2xs' : 'text-ink-muted'
                  }`}
                >
                  เข้าสู่ระบบ
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEmailMode('register');
                    setLoginError(null);
                  }}
                  className={`py-2 rounded-xl transition ${
                    emailMode === 'register' ? 'bg-white text-emerald-700 shadow-2xs' : 'text-ink-muted'
                  }`}
                >
                  ตั้งรหัสผ่านครั้งแรก
                </button>
              </div>

              <form onSubmit={handleEmailAuth} className="space-y-3">
                <div>
                  <label className="block text-xs font-display font-semibold text-ink mb-1">
                    อีเมลผู้ดูแลระบบ
                  </label>
                  <input
                    type="email"
                    required
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                    placeholder={PRIMARY_ADMIN_EMAIL}
                    className="w-full min-h-[44px] rounded-2xl border border-slate-200 bg-pastelCream/40 px-3.5 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-emerald-300"
                  />
                </div>
                <div>
                  <label className="block text-xs font-display font-semibold text-ink mb-1">
                    {emailMode === 'register' ? 'ตั้งรหัสผ่านใหม่ (6 ตัวขึ้นไป)' : 'รหัสผ่าน'}
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="กรอกรหัสผ่านผู้ดูแลระบบ"
                    className="w-full min-h-[44px] rounded-2xl border border-slate-200 bg-pastelCream/40 px-3.5 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-emerald-300"
                  />
                </div>

                {loginError && (
                  <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-2.5 leading-relaxed">
                    {loginError}
                  </p>
                )}
                {loginInfo && (
                  <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl p-2.5 leading-relaxed">
                    {loginInfo}
                  </p>
                )}

                {emailMode === 'login' && (
                  <div>
                    <button
                      type="button"
                      onClick={handleAdminPasswordReset}
                      className="text-xs font-display font-semibold text-sky-600 hover:underline"
                    >
                      ลืมรหัสผ่าน?
                    </button>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loginBusy}
                  className="w-full min-h-[46px] rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-display font-bold text-sm shadow-sm disabled:opacity-60"
                >
                  {loginBusy
                    ? 'กำลังดำเนินการ...'
                    : emailMode === 'register'
                      ? 'สร้างรหัสผ่านผู้ดูแลและส่งอีเมลยืนยัน'
                      : 'เข้าสู่ระบบ'}
                </button>
              </form>
            </>
          )}

          <button
            type="button"
            onClick={onExitAdmin}
            className="w-full min-h-[42px] rounded-2xl bg-slate-100 hover:bg-slate-200 text-ink font-display font-semibold text-xs transition"
          >
            ← กลับสู่หน้าเว็บไซต์ Buddy Heal Jai
          </button>
        </div>
      </div>
    );
  }

  // --- GOOGLE SHEETS ONLY ADMIN PORTAL ---
  return (
    <div className="min-h-screen bg-pastel-canvas text-ink flex flex-col">
      <header className="bg-white/95 backdrop-blur-md border-b border-emerald-100 shadow-xs">
        <div className="max-w-3xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-display font-bold text-base sm:text-lg text-ink flex items-center gap-2">
              <span>📗</span>
              <span>Google Sheets สถิติผู้ใช้งาน — Buddy Heal Jai</span>
            </h1>
            <p className="text-[11px] text-ink-muted truncate">ผู้ดูแล: {fbUser.email}</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onExitAdmin}
              className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-ink font-display font-semibold text-xs transition"
            >
              🏠 กลับหน้าเว็บหลัก
            </button>
            <button
              type="button"
              onClick={() => void handleAdminSignOut()}
              className="min-h-[38px] px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-display font-semibold text-xs transition"
            >
              ออกจากระบบ
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="max-w-xl w-full bg-white rounded-3xl p-6 sm:p-8 shadow-soft border border-emerald-200 space-y-5">
          {/* Plain Cloud Readiness Line */}
          <div className="rounded-2xl bg-emerald-50/70 border border-emerald-100 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="text-emerald-950 font-display">
              {loadingCloudStats ? (
                <span>กำลังตรวจสอบข้อมูลสถิติล่าสุดในระบบ...</span>
              ) : (
                <span>
                  พร้อมส่งเข้า Google Sheets: <strong>{cloudSummary.totalEvents.toLocaleString()} เหตุการณ์</strong>{' '}
                  (เข้าชม {cloudSummary.totalVisits} ครั้ง • ผู้ใช้ {cloudSummary.uniqueUsers} คน • กิจกรรม{' '}
                  {cloudSummary.totalActivities} • เกม {cloudSummary.totalGamePlays})
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={loadingCloudStats}
              onClick={() => void loadCloudSheetState()}
              className="text-emerald-800 hover:underline font-display font-bold shrink-0 disabled:opacity-50"
            >
              รีเฟรชข้อมูล
            </button>
          </div>

          {!linkedSheetUrl ? (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <h2 className="font-display font-bold text-xl text-ink">
                  สร้างไฟล์ Google Sheets สถิติทั้งหมด
                </h2>
                <p className="text-xs text-ink-muted leading-relaxed">
                  กดปุ่มด้านล่างเพียงครั้งเดียว ระบบจะสร้าง Google Sheets 1 ไฟล์บน Google Drive ของคุณ ครบทั้ง 5 ชีต
                  (ภาพรวมรายวัน/สัปดาห์/เดือน, ประวัติผู้เข้าชม, ผู้ใช้ใหม่/กลับมาซ้ำ, กิจกรรม &amp; ภารกิจ 21 วัน, และสถิติการเล่นเกม)
                </p>
              </div>

              <button
                type="button"
                disabled={sheetsActionBusy}
                onClick={() => void handleCreateMasterGoogleSheet(false)}
                className="w-full min-h-[54px] px-6 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-display font-bold text-base shadow-sm inline-flex items-center justify-center gap-2 transition disabled:opacity-60"
              >
                <span>✨</span>
                <span>
                  {sheetsActionBusy ? 'กำลังสร้างไฟล์ Google Sheets...' : 'สร้าง Google Sheets (5 ชีต) ให้เลย'}
                </span>
              </button>

              <div className="rounded-2xl bg-amber-50/80 border border-amber-200 p-3.5 text-xs text-amber-950 space-y-1.5 leading-relaxed">
                <p className="font-display font-bold">ขั้นตอนเมื่อกดปุ่มครั้งแรก:</p>
                <ol className="list-decimal list-inside space-y-1">
                  <li>เลือกบัญชี <strong>{PRIMARY_ADMIN_EMAIL}</strong></li>
                  <li>
                    หากขึ้นกรอบสีแดง <em>&ldquo;Google hasn&apos;t verified this app&rdquo;</em> ให้กดลิงก์{' '}
                    <strong className="underline">Go to buddy-8fb75.firebaseapp.com (unsafe)</strong>
                  </li>
                  <li>
                    <strong>ติ๊กถูก ✅ ช่องสิทธิ์ Google Sheets และ Google Drive ให้ครบทุกช่อง</strong> แล้วกด{' '}
                    <strong>Continue</strong>
                  </li>
                </ol>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-1">
                <h2 className="font-display font-bold text-xl text-ink">
                  ไฟล์ Google Sheets สถิติผู้ใช้งานพร้อมดูแล้ว
                </h2>
                <p className="text-xs text-ink-muted leading-relaxed">
                  ชื่อไฟล์: <strong className="text-ink">{savedConfig?.spreadsheetTitle || 'Buddy Heal Jai — Analytics Stats (5 Sheets)'}</strong>
                  {lastSheetsSyncInfo ? ` • อัปเดตล่าสุด ${lastSheetsSyncInfo.at} น. (${lastSheetsSyncInfo.rows} แถว)` : ''}
                </p>
                <p className="text-[11px] text-ink-muted">
                  มีครบ 5 ชีตในไฟล์เดียว: Daily_Summary (ภาพรวมทั้งหมด), Visitor_Stats, User_Stats, Activity_Stats, Game_Stats
                </p>
              </div>

              <a
                href={linkedSheetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full min-h-[54px] px-6 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-display font-bold text-base shadow-sm inline-flex items-center justify-center gap-2 transition"
              >
                <span>📗</span>
                <span>เปิด Google Sheets ดูสถิติทั้งหมด</span>
              </a>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={sheetsActionBusy}
                  onClick={() => setConfirmSheetsSyncOpen(true)}
                  className="min-h-[46px] px-4 py-2.5 rounded-2xl bg-teal-600 hover:bg-teal-700 text-white font-display font-bold text-xs shadow-2xs transition disabled:opacity-50"
                >
                  {sheetsActionBusy ? '⏳ กำลังอัปเดต...' : '🔄 อัปเดตสถิติล่าสุดเข้า Google Sheets'}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await copyToClipboardSafe(linkedSheetUrl);
                    onToast('📋', 'คัดลอกลิงก์ Google Sheets แล้ว');
                  }}
                  className="min-h-[46px] px-4 py-2.5 rounded-2xl bg-sky-50 hover:bg-sky-100 text-sky-900 border border-sky-200 font-display font-bold text-xs transition"
                >
                  📋 คัดลอกลิงก์ Google Sheets
                </button>
              </div>
            </div>
          )}

          {/* Live step status */}
          {sheetsActionBusy && sheetsStatusStep && (
            <div className="rounded-2xl bg-sky-50 border border-sky-200 px-4 py-3 text-xs text-sky-900 font-display font-semibold flex items-center gap-2">
              <span className="animate-spin inline-block">⏳</span>
              <span>{sheetsStatusStep}</span>
            </div>
          )}

          {/* Inline actionable errors */}
          {sheetsCardError && (
            <div className="rounded-2xl bg-rose-50 border border-rose-200 p-4 space-y-3 text-xs text-rose-900 leading-relaxed">
              <p className="font-display font-bold">⚠️ {sheetsCardError.message}</p>

              <div className="flex flex-wrap items-center gap-2">
                {sheetsCardError.kind === 'api_disabled' && (
                  <a
                    href="https://console.cloud.google.com/apis/library/sheets.googleapis.com?project=buddy-8fb75"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[38px] px-4 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-display font-bold text-xs inline-flex items-center gap-1.5 shadow-2xs"
                  >
                    <span>🔌</span>
                    <span>เปิดใช้งาน Google Sheets API (buddy-8fb75)</span>
                  </a>
                )}

                {!linkedSheetUrl ? (
                  <button
                    type="button"
                    disabled={sheetsActionBusy}
                    onClick={() => void handleCreateMasterGoogleSheet(true)}
                    className="min-h-[38px] px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-display font-bold text-xs shadow-2xs disabled:opacity-50"
                  >
                    🔄 รีเซ็ตสิทธิ์แล้วลองสร้างใหม่
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={sheetsActionBusy}
                    onClick={() => {
                      clearWorkspaceSheetsAccessToken();
                      setConfirmSheetsSyncOpen(true);
                    }}
                    className="min-h-[38px] px-4 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-display font-bold text-xs shadow-2xs disabled:opacity-50"
                  >
                    🔄 รีเซ็ตสิทธิ์แล้วลองอัปเดตใหม่
                  </button>
                )}

                {sheetsCardError.kind === 'popup' && (
                  <a
                    href={shareableAdminUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[38px] px-4 py-1.5 rounded-xl bg-white hover:bg-slate-50 text-sky-800 border border-sky-200 font-display font-semibold text-xs inline-flex items-center gap-1"
                  >
                    <span>↗️</span>
                    <span>เปิดหน้านี้ในแท็บใหม่</span>
                  </a>
                )}
              </div>
            </div>
          )}

          {/* Optional link existing Google Sheet toggle */}
          <div className="pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowManualLinkBox((v) => !v)}
              className="text-xs font-display font-semibold text-ink-muted hover:text-ink underline"
            >
              {showManualLinkBox
                ? 'ซ่อนตัวเลือกเชื่อมลิงก์ Google Sheets ด้วยตนเอง'
                : linkedSheetUrl
                  ? '⚙️ เปลี่ยนลิงก์ไฟล์ Google Sheets หรือสร้างไฟล์ใหม่'
                  : '🔗 มีไฟล์ Google Sheets อยู่แล้ว? กดเชื่อมลิงก์ที่นี่'}
            </button>

            {showManualLinkBox && (
              <div className="mt-3 rounded-2xl bg-slate-50 border border-slate-200 p-4 space-y-3 text-xs">
                <form onSubmit={handleSaveManualSheetLink} className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="font-display font-bold text-ink">
                      วางลิงก์ไฟล์ Google Sheets ของคุณ
                    </label>
                    <a
                      href="https://sheets.new"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sky-700 font-display font-semibold hover:underline"
                    >
                      + เปิดสร้างไฟล์เปล่าใน Google Sheets
                    </a>
                  </div>
                  <input
                    type="url"
                    required
                    value={sheetUrlInput}
                    onChange={(e) => setSheetUrlInput(e.target.value)}
                    placeholder="https://docs.google.com/spreadsheets/d/..."
                    className="w-full min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-ink"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="submit"
                      disabled={savingLinkBusy}
                      className="min-h-[38px] px-4 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-display font-bold text-xs disabled:opacity-60"
                    >
                      {savingLinkBusy ? 'กำลังบันทึก...' : 'บันทึกลิงก์ Google Sheets นี้'}
                    </button>
                    {linkedSheetUrl && (
                      <button
                        type="button"
                        disabled={sheetsActionBusy}
                        onClick={() => void handleCreateMasterGoogleSheet(false)}
                        className="min-h-[38px] px-4 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-display font-bold text-xs disabled:opacity-60"
                      >
                        ✨ สร้างไฟล์ Google Sheets ใหม่แทนของเดิม
                      </button>
                    )}
                  </div>
                </form>
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Confirmation Dialog before updating existing Google Sheets contents */}
      {confirmSheetsSyncOpen && (
        <div className="fixed inset-0 z-50 bg-ink/45 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-soft border border-emerald-200 space-y-4">
            <h3 className="font-display font-bold text-lg text-ink">
              ยืนยันการอัปเดตสถิติเข้า Google Sheets?
            </h3>
            <p className="text-xs text-ink-muted leading-relaxed">
              ระบบจะอัปเดตสถิติผู้ใช้งานจริงทั้งหมด ({cloudSummary.totalEvents.toLocaleString()} รายการ — ไม่ระบุตัวบุคคล)
              ลงในไฟล์{' '}
              <strong>{savedConfig?.spreadsheetTitle || 'Buddy Heal Jai — Analytics Stats (5 Sheets)'}</strong>{' '}
              ครบทั้ง 5 ชีต (Daily_Summary, Visitor_Stats, User_Stats, Activity_Stats, Game_Stats) โดยเขียนทับข้อมูลเดิมในชีตให้เป็นค่าล่าสุด
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmSheetsSyncOpen(false)}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-ink font-display font-semibold text-xs"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={sheetsActionBusy}
                onClick={() => void executeUpdateExistingGoogleSheet()}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-display font-bold text-xs disabled:opacity-60"
              >
                {sheetsActionBusy ? 'กำลังอัปเดต...' : 'ยืนยันอัปเดตเข้า Google Sheets'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
