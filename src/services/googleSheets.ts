import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import {
  appStateToExportRecord,
  auth,
  isCurrentUserAdmin,
  loadAdminSheetConfigFromCloud,
  type UserExportRecord,
} from './firebase';
import type { AppState } from '../types/app';
import { formatThaiDateTime } from '../utils/helpers';
import { evaluatePrePostFollowUp, STRESS_TIER_META } from '../utils/stressSegmentation';

export const GOOGLE_SHEETS_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.file',
] as const;

const sheetsProvider = new GoogleAuthProvider();
GOOGLE_SHEETS_SCOPES.forEach((scope) => {
  sheetsProvider.addScope(scope);
});
sheetsProvider.setCustomParameters({ prompt: 'select_account' });

// Strictly in-memory token caching per workspace-integration rules (never persisted to localStorage/sessionStorage)
let cachedAccessToken: string | null = null;
let cachedGoogleEmail: string | null = null;
let isSigningInSheets = false;

export function initGoogleSheetsAuthListener(
  onTokenStateChange: (info: { hasToken: boolean; email: string | null }) => void
): () => void {
  return onAuthStateChanged(auth, (user: User | null) => {
    const hasGoogleProvider = Boolean(
      user?.providerData?.some((pd) => pd.providerId === 'google.com')
    );
    if (!user || !hasGoogleProvider) {
      if (!isSigningInSheets) {
        cachedAccessToken = null;
        cachedGoogleEmail = null;
      }
      onTokenStateChange({ hasToken: false, email: null });
      return;
    }

    if (cachedAccessToken) {
      cachedGoogleEmail = user.email || cachedGoogleEmail;
      onTokenStateChange({ hasToken: true, email: cachedGoogleEmail });
    } else {
      onTokenStateChange({ hasToken: false, email: user.email || null });
    }
  });
}

export async function signInForGoogleSheets(): Promise<{
  user: User;
  accessToken: string;
}> {
  try {
    isSigningInSheets = true;
    const result = await signInWithPopup(auth, sheetsProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('ไม่สามารถรับสิทธิ์เชื่อมต่อ Google Sheets ได้ กรุณาลองใหม่อีกครั้ง');
    }
    cachedAccessToken = credential.accessToken;
    cachedGoogleEmail = result.user.email || null;
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningInSheets = false;
  }
}

export function getSheetsAccessToken(): string | null {
  return cachedAccessToken;
}

export function getSheetsGoogleEmail(): string | null {
  return cachedGoogleEmail;
}

export function clearSheetsAccessToken(): void {
  cachedAccessToken = null;
  cachedGoogleEmail = null;
}

export function extractSpreadsheetId(input: string): string | null {
  const trimmed = input.trim();
  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]{10,120})/);
  if (urlMatch?.[1]) return urlMatch[1];
  if (/^[a-zA-Z0-9-_]{10,120}$/.test(trimmed)) return trimmed;
  return null;
}

export function isSafeGoogleSheetsUrl(url: string): boolean {
  return /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[a-zA-Z0-9-_]{10,120}/.test(url);
}

const SHEET_TABS = [
  'ภาพรวมสถิติระบบ',
  'รายชื่อและสรุปรายบุคคล',
  'ผลคัดกรอง Pre-Post รายครั้ง',
  'แบบประเมินวิจัยและนวัตกรรม',
  'บันทึกอารมณ์รายวัน',
  'คำขอปรึกษาและผลUAT',
] as const;

type SheetCell = string | number | boolean;

function formatDateOrDash(ms: number): string {
  return ms > 0 ? formatThaiDateTime(ms) : '-';
}

function tierText(tier: '' | 'normal' | 'moderate' | 'high'): string {
  if (!tier) return 'ยังไม่ประเมิน';
  return STRESS_TIER_META[tier].thaiLabel;
}

export function buildSpreadsheetTables(users: UserExportRecord[]): {
  tabName: (typeof SHEET_TABS)[number];
  rows: SheetCell[][];
}[] {
  const nowStr = formatThaiDateTime(Date.now());
  const totalUsers = users.length;
  const pdpaCount = users.filter((u) => u.pdpaAccepted).length;
  const preUsers = users.filter((u) => u.stressPre !== null);
  const postUsers = users.filter((u) => u.stressPost !== null);
  const pairedUsers = users.filter((u) => u.stressPre !== null && u.stressPost !== null);

  const normalCount = users.filter((u) => u.lastStressTier === 'normal').length;
  const moderateCount = users.filter((u) => u.lastStressTier === 'moderate').length;
  const highCount = users.filter((u) => u.lastStressTier === 'high').length;
  const unscreenedCount = totalUsers - normalCount - moderateCount - highCount;

  const avgPre =
    preUsers.length > 0
      ? Number(
          (preUsers.reduce((s, u) => s + (u.stressPre?.score || 0), 0) / preUsers.length).toFixed(2)
        )
      : 0;
  const avgPost =
    postUsers.length > 0
      ? Number(
          (postUsers.reduce((s, u) => s + (u.stressPost?.score || 0), 0) / postUsers.length).toFixed(2)
        )
      : 0;

  const pairedPreAvg =
    pairedUsers.length > 0
      ? Number(
          (pairedUsers.reduce((s, u) => s + (u.stressPre?.score || 0), 0) / pairedUsers.length).toFixed(2)
        )
      : 0;
  const pairedPostAvg =
    pairedUsers.length > 0
      ? Number(
          (pairedUsers.reduce((s, u) => s + (u.stressPost?.score || 0), 0) / pairedUsers.length).toFixed(2)
        )
      : 0;

  const researchUsers = users.filter((u) => u.researchAssessment !== null);
  const avgResearchTotal =
    researchUsers.length > 0
      ? Number(
          (
            researchUsers.reduce((s, u) => s + (u.researchAssessment?.total || 0), 0) /
            researchUsers.length
          ).toFixed(2)
        )
      : 0;

  const a2PreUsers = users.filter((u) => u.assessment2Pre !== null);
  const a2PostUsers = users.filter((u) => u.assessment2Post !== null);
  const avgA2Pre =
    a2PreUsers.length > 0
      ? Number(
          (a2PreUsers.reduce((s, u) => s + (u.assessment2Pre?.mean || 0), 0) / a2PreUsers.length).toFixed(2)
        )
      : 0;
  const avgA2Post =
    a2PostUsers.length > 0
      ? Number(
          (a2PostUsers.reduce((s, u) => s + (u.assessment2Post?.mean || 0), 0) / a2PostUsers.length).toFixed(2)
        )
      : 0;

  const a3Users = users.filter((u) => u.assessment3 !== null);
  const avgA3 =
    a3Users.length > 0
      ? Number((a3Users.reduce((s, u) => s + (u.assessment3?.mean || 0), 0) / a3Users.length).toFixed(2))
      : 0;

  const totalMoods = users.reduce((s, u) => s + u.moods.length, 0);
  const totalReferrals = users.reduce((s, u) => s + u.referrals.length, 0);
  const totalUat = users.reduce((s, u) => s + u.testFeedbacks.length, 0);
  const weeklyQuestCompleteCount = users.filter((u) => u.weeklyQuestCount >= 3).length;
  const certCount = users.filter((u) => u.unlockedCert).length;

  // Tab 1: Overview Summary
  const summaryRows: SheetCell[][] = [
    ['หัวข้อสรุปภาพรวมสถิติระบบ Buddy Heal Jai & Mind Quest', 'ค่าที่บันทึกได้', 'หมายเหตุ'],
    ['วันเวลาที่อัปเดตข้อมูลล่าสุด', nowStr, 'เวลาประเทศไทย'],
    ['จำนวนผู้ใช้งานทั้งหมด (คน)', totalUsers, 'รวมข้อมูลจากฐานข้อมูลคลาวด์และผู้ใช้งานในระบบ'],
    ['จำนวนผู้ยินยอม PDPA (คน)', pdpaCount, `${totalUsers ? Math.round((pdpaCount / totalUsers) * 100) : 0}% ของผู้ใช้ทั้งหมด`],
    ['กลุ่มความเครียด: ระดับปกติ (คน)', normalCount, '0–13 คะแนน (T-PSS-10 เส้นทางป้องกันใจ)'],
    ['กลุ่มความเครียด: ระดับปานกลาง (คน)', moderateCount, '14–26 คะแนน (T-PSS-10 ลดความตึงเครียดเฉพาะหน้า)'],
    ['กลุ่มความเครียด: ระดับสูง / เสี่ยง (คน)', highCount, '27–40 คะแนน หรือ safety >= 1 (T-PSS-10 ส่งต่อผู้เชี่ยวชาญ)'],
    ['กลุ่มที่ยังไม่ได้คัดกรอง (คน)', unscreenedCount, 'ยังไม่เคยทำ Pre-test'],
    ['จำนวนผู้ทำ Pre-test ความเครียด (คน)', preUsers.length, `คะแนนเฉลี่ยรวม ${avgPre} / 40`],
    ['จำนวนผู้ทำ Post-test ความเครียด (คน)', postUsers.length, `คะแนนเฉลี่ยรวม ${avgPost} / 40`],
    ['ค่าเฉลี่ย Pre vs Post เฉพาะผู้ทำครบคู่ (คน)', pairedUsers.length, `Pre = ${pairedPreAvg} -> Post = ${pairedPostAvg} (ต่าง ${(pairedPostAvg - pairedPreAvg).toFixed(2)})`],
    ['แบบประเมินวิจัย 5 ข้อ (คน)', researchUsers.length, `คะแนนรวมเฉลี่ย ${avgResearchTotal} / 25`],
    ['แบบประเมินที่ 2 ก่อนใช้ (Pre Mean / 5)', a2PreUsers.length, `ค่าเฉลี่ย ${avgA2Pre}`],
    ['แบบประเมินที่ 2 หลังใช้ (Post Mean / 5)', a2PostUsers.length, `ค่าเฉลี่ย ${avgA2Post}`],
    ['แบบประเมินที่ 3 ความพึงพอใจ (Mean / 5)', a3Users.length, `ค่าเฉลี่ย ${avgA3}`],
    ['ผู้ผ่าน Mind Quest รายสัปดาห์ครบ (3/3 สัปดาห์)', weeklyQuestCompleteCount, 'เล่น Mind Quest อย่างน้อยสัปดาห์ละ 1 ครั้ง ครบ 3 สัปดาห์'],
    ['ผู้ทำภารกิจครบ 21 วัน + 3 สัปดาห์ (คน)', certCount, 'สำเร็จภารกิจครบเงื่อนไข 21 วันและ Mind Quest รายสัปดาห์'],
    ['จำนวนบันทึกเช็กอินอารมณ์รวม (ครั้ง)', totalMoods, 'จากแท็บ บันทึกอารมณ์รายวัน'],
    ['จำนวนคำขอปรึกษาผู้เชี่ยวชาญรวม (ครั้ง)', totalReferrals, 'ส่งต่อหน่วยให้คำปรึกษา / อาจารย์ที่ปรึกษา'],
    ['จำนวนผลทดลองใช้งานจริง UAT (รายการ)', totalUat, 'จากผู้ทดลองใช้จริงและรายงานข้อผิดพลาด'],
  ];

  // Tab 2: Master Per-User Summary Table (Username and Gmail only)
  const masterRows: SheetCell[][] = [
    [
      'ลำดับ',
      'ชื่อผู้ใช้งาน (Username)',
      'อีเมลผู้ใช้งาน (Gmail / Email)',
      'ยินยอม PDPA',
      'ความต้องการของผู้ใช้ (Needs)',
      'ระดับความเครียดล่าสุด',
      'Pre-test คะแนน (/40)',
      'Pre-test Safety',
      'Pre-test ระดับ',
      'Post-test คะแนน (/40)',
      'Post-test Safety',
      'Post-test ระดับ',
      'ผลต่าง (Post - Pre)',
      'สรุปติดตามผล Before & After',
      'คะแนนพลังใจสะสม',
      'กิจกรรมฮีลใจ (ครั้ง)',
      'Mind Quest (ผ่าน/6)',
      'Mind Quest รายสัปดาห์ (0/3)',
      'Mind Quest คะแนน',
      'รอบหายใจ พุท-โธ',
      'ชาเลนจ์ 21 วัน (0/21)',
      'สถานะภารกิจ 21 วัน & รายสัปดาห์',
      'แบบประเมินวิจัย (/25)',
      'ประเมินที่ 2 Pre (Mean)',
      'ประเมินที่ 2 Post (Mean)',
      'ประเมินที่ 3 ความพึงพอใจ (Mean)',
      'เช็กอินอารมณ์ (ครั้ง)',
      'ไดอารี่ใจ (ครั้ง)',
      'ขอคำปรึกษา (ครั้ง)',
      'สิ่งที่ภูมิใจในตนเอง',
      'แผนดูแลตนเอง',
      'วิธีผ่อนคลายที่ชอบมากที่สุด',
      'เหตุผลวิธีที่ชอบ',
      'อัปเดตล่าสุด',
    ],
  ];

  users.forEach((u, idx) => {
    const fu =
      u.stressPre && u.stressPost
        ? evaluatePrePostFollowUp(u.stressPre, u.stressPost)
        : null;
    const diffStr =
      u.stressPre && u.stressPost
        ? u.stressPost.score - u.stressPre.score > 0
          ? `+${u.stressPost.score - u.stressPre.score}`
          : String(u.stressPost.score - u.stressPre.score)
        : '-';
    const fuStatus = fu
      ? fu.outcome === 'improved'
        ? 'ดีขึ้น (ลดความเครียด)'
        : fu.outcome === 'high_risk'
          ? 'เสี่ยงสูง (แนะนำพบผู้เชี่ยวชาญ)'
          : fu.outcome === 'worsened'
            ? 'แย่ลง (แนะนำพบผู้เชี่ยวชาญ)'
            : 'คงที่'
      : u.stressPre
        ? 'รอทำ Post-test'
        : 'ยังไม่คัดกรอง';
    const isComplete21 = Boolean(
      u.unlockedCert || (u.challengeCompletedCount >= 21 && u.weeklyQuestCount >= 3)
    );

    masterRows.push([
      idx + 1,
      u.name || (u.email ? u.email.split('@')[0] : 'ผู้ใช้งาน'),
      u.email || '-',
      u.pdpaAccepted ? 'ยินยอมแล้ว' : 'ยังไม่บันทึก',
      u.userNeeds.length ? u.userNeeds.join(', ') : '-',
      tierText(u.lastStressTier),
      u.stressPre ? u.stressPre.score : '-',
      u.stressPre ? u.stressPre.safety : '-',
      u.stressPre ? tierText(u.stressPre.tier) : '-',
      u.stressPost ? u.stressPost.score : '-',
      u.stressPost ? u.stressPost.safety : '-',
      u.stressPost ? tierText(u.stressPost.tier) : '-',
      diffStr,
      fuStatus,
      u.points,
      u.healingActivities,
      `${u.mindQuestCompletedGames.length}/6`,
      `${u.weeklyQuestCount}/3 สัปดาห์`,
      u.mindQuestScore,
      u.mindQuestPuthoCycles,
      `${u.challengeCompletedCount}/21`,
      isComplete21
        ? 'ครบเงื่อนไข 21 วัน & 3 สัปดาห์'
        : `กำลังสะสม (${u.challengeCompletedCount}/21 วัน, ${u.weeklyQuestCount}/3 สัปดาห์)`,
      u.researchAssessment ? u.researchAssessment.total : '-',
      u.assessment2Pre ? u.assessment2Pre.mean : '-',
      u.assessment2Post ? u.assessment2Post.mean : '-',
      u.assessment3 ? u.assessment3.mean : '-',
      u.moods.length,
      u.journalCount,
      u.referrals.length,
      u.mindQuestLastProudText || '-',
      u.mindQuestLastSelfCare || '-',
      u.preferredMethod || '-',
      u.preferredMethodNote || '-',
      formatDateOrDash(u.updatedAtMs),
    ]);
  });

  // Tab 3: Pre/Post Stress Logs (Username and Gmail only)
  const stressRows: SheetCell[][] = [
    [
      'ชื่อผู้ใช้งาน (Username)',
      'อีเมลผู้ใช้งาน (Gmail / Email)',
      'รอบการประเมิน',
      'คะแนนรวม (/40)',
      'คะแนน Safety (/2)',
      'ระดับความเครียด',
      'คำตอบ T-PSS-10 (10 ข้อ)',
      'ความต้องการ',
      'วันเวลาที่ประเมิน',
    ],
  ];
  users.forEach((u) => {
    const uName = u.name || (u.email ? u.email.split('@')[0] : 'ผู้ใช้งาน');
    const logs = u.stressLogs.length
      ? u.stressLogs
      : [u.stressPre, u.stressPost].filter((x): x is NonNullable<typeof x> => x !== null);
    logs.forEach((l) => {
      stressRows.push([
        uName,
        u.email || '-',
        l.phase === 'pre' ? 'Pre-test (ก่อนกิจกรรม)' : 'Post-test (หลังกิจกรรม)',
        l.score,
        l.safety,
        tierText(l.tier),
        l.answers.length ? l.answers.join(', ') : '-',
        l.needs.length ? l.needs.join(', ') : '-',
        l.dateText || formatDateOrDash(l.timestamp),
      ]);
    });
  });

  // Tab 4: Research & Assessments 2/3 (Username and Gmail only)
  const assessRows: SheetCell[][] = [
    [
      'ชื่อผู้ใช้งาน (Username)',
      'อีเมลผู้ใช้งาน (Gmail / Email)',
      'ประเภทแบบประเมิน',
      'คะแนนรวม',
      'ค่าเฉลี่ย (Mean)',
      'คำตอบรายข้อ',
      'วันที่ / เวลา',
    ],
  ];
  users.forEach((u) => {
    const uName = u.name || (u.email ? u.email.split('@')[0] : 'ผู้ใช้งาน');
    if (u.researchAssessment) {
      assessRows.push([
        uName,
        u.email || '-',
        'แบบประเมินความพึงพอใจงานวิจัย (5 ข้อ / เต็ม 25)',
        u.researchAssessment.total,
        Number((u.researchAssessment.total / 5).toFixed(2)),
        u.researchAssessment.answers?.join(', ') || '-',
        u.researchAssessment.date || '-',
      ]);
    }
    if (u.assessment2Pre) {
      assessRows.push([
        uName,
        u.email || '-',
        'แบบประเมินที่ 2 การจัดการความเครียด (Pre-test)',
        u.assessment2Pre.total,
        u.assessment2Pre.mean,
        u.assessment2Pre.answers.join(', ') || '-',
        u.assessment2Pre.dateText || formatDateOrDash(u.assessment2Pre.timestamp),
      ]);
    }
    if (u.assessment2Post) {
      assessRows.push([
        uName,
        u.email || '-',
        'แบบประเมินที่ 2 การจัดการความเครียด (Post-test)',
        u.assessment2Post.total,
        u.assessment2Post.mean,
        u.assessment2Post.answers.join(', ') || '-',
        u.assessment2Post.dateText || formatDateOrDash(u.assessment2Post.timestamp),
      ]);
    }
    if (u.assessment3) {
      assessRows.push([
        uName,
        u.email || '-',
        'แบบประเมินที่ 3 ความพึงพอใจต่อนวัตกรรม (Post-test)',
        u.assessment3.total,
        u.assessment3.mean,
        u.assessment3.answers.join(', ') || '-',
        u.assessment3.dateText || formatDateOrDash(u.assessment3.timestamp),
      ]);
    }
  });

  // Tab 5: Mood Check-ins (Username and Gmail only)
  const moodRows: SheetCell[][] = [
    [
      'ชื่อผู้ใช้งาน (Username)',
      'อีเมลผู้ใช้งาน (Gmail / Email)',
      'อารมณ์',
      'ระดับความสดใส (1–5)',
      'ปัจจัยกระตุ้น (Tags)',
      'ข้อความบันทึกเพิ่มเติม',
      'วันเวลา',
    ],
  ];
  users.forEach((u) => {
    const uName = u.name || (u.email ? u.email.split('@')[0] : 'ผู้ใช้งาน');
    u.moods.forEach((m) => {
      moodRows.push([
        uName,
        u.email || '-',
        `${m.emoji} ${m.label}`,
        m.score,
        m.tags.length ? m.tags.join(', ') : '-',
        m.note || '-',
        formatDateOrDash(m.timestamp),
      ]);
    });
  });

  // Tab 6: Referrals & UAT (Username and Gmail only)
  const refUatRows: SheetCell[][] = [
    [
      'ประเภทข้อมูล',
      'ชื่อผู้ใช้งาน (Username)',
      'อีเมลผู้ใช้งาน (Gmail / Email)',
      'ช่องทาง / บทบาทผู้ทดสอบ',
      'ความเร่งด่วน / คะแนนความง่าย (1–5)',
      'รายละเอียด / ข้อเสนอแนะ',
      'อุปกรณ์ที่ทดสอบ',
      'วันเวลา',
    ],
  ];
  users.forEach((u) => {
    const uName = u.name || (u.email ? u.email.split('@')[0] : 'ผู้ใช้งาน');
    u.referrals.forEach((r) => {
      refUatRows.push([
        'คำขอปรึกษาผู้เชี่ยวชาญ',
        uName,
        u.email || '-',
        r.channel,
        r.urgency,
        r.note || '-',
        '-',
        formatDateOrDash(r.timestamp),
      ]);
    });
    u.testFeedbacks.forEach((f) => {
      refUatRows.push([
        `ผลทดลองใช้ UAT (${f.issueType})`,
        uName,
        u.email || '-',
        f.testerRole,
        `${f.usabilityScore}/5`,
        f.comment || '-',
        f.deviceInfo || '-',
        formatDateOrDash(f.timestamp),
      ]);
    });
  });

  return [
    { tabName: 'ภาพรวมสถิติระบบ', rows: summaryRows },
    { tabName: 'รายชื่อและสรุปรายบุคคล', rows: masterRows },
    { tabName: 'ผลคัดกรอง Pre-Post รายครั้ง', rows: stressRows },
    { tabName: 'แบบประเมินวิจัยและนวัตกรรม', rows: assessRows },
    { tabName: 'บันทึกอารมณ์รายวัน', rows: moodRows },
    { tabName: 'คำขอปรึกษาและผลUAT', rows: refUatRows },
  ];
}

async function applyEasyReadFormatting(
  accessToken: string,
  spreadsheetId: string,
  sheetMetaList: { sheetId: number; title: string }[]
): Promise<void> {
  const requests: Record<string, unknown>[] = [];
  sheetMetaList.forEach((meta) => {
    requests.push({
      updateSheetProperties: {
        properties: {
          sheetId: meta.sheetId,
          gridProperties: { frozenRowCount: 1 },
        },
        fields: 'gridProperties.frozenRowCount',
      },
    });
    requests.push({
      repeatCell: {
        range: {
          sheetId: meta.sheetId,
          startRowIndex: 0,
          endRowIndex: 1,
        },
        cell: {
          userEnteredFormat: {
            backgroundColor: { red: 0.86, green: 0.94, blue: 1.0 },
            textFormat: {
              bold: true,
              fontSize: 10,
              foregroundColor: { red: 0.09, green: 0.14, blue: 0.23 },
            },
            verticalAlignment: 'MIDDLE',
            wrapStrategy: 'WRAP',
          },
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)',
      },
    });
    requests.push({
      autoResizeDimensions: {
        dimensions: {
          sheetId: meta.sheetId,
          dimension: 'COLUMNS',
          startIndex: 0,
          endIndex: 35,
        },
      },
    });
  });

  if (requests.length === 0) return;

  await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ requests }),
    }
  );
}

export async function shareSpreadsheetAnyoneCanView(
  accessToken: string,
  spreadsheetId: string
): Promise<{ shared: boolean; alreadyShared?: boolean; statusCode?: number; errorMessage?: string }> {
  const cleanId = extractSpreadsheetId(spreadsheetId);
  if (!cleanId) {
    return { shared: false, errorMessage: 'รหัสไฟล์ Google Sheets ไม่ถูกต้อง' };
  }

  try {
    const checkRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cleanId)}/permissions?fields=permissions(id,type,role)`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );

    if (checkRes.ok) {
      const checkJson = (await checkRes.json()) as {
        permissions?: { id?: string; type?: string; role?: string }[];
      };
      const hasAnyoneReader = (checkJson.permissions || []).some(
        (p) =>
          p.type === 'anyone' &&
          (p.role === 'reader' || p.role === 'writer' || p.role === 'commenter')
      );
      if (hasAnyoneReader) {
        return { shared: true, alreadyShared: true };
      }
    } else if (checkRes.status === 401) {
      return {
        shared: false,
        statusCode: 401,
        errorMessage: '401 เซสชัน Google หมดอายุ กรุณากด Sign in with Google ใหม่อีกครั้งค่ะ',
      };
    }

    const permRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cleanId)}/permissions`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          role: 'reader',
          type: 'anyone',
        }),
      }
    );

    if (permRes.ok) {
      return { shared: true, alreadyShared: false };
    }

    const errText = await permRes.text();
    if (permRes.status === 401) {
      return {
        shared: false,
        statusCode: 401,
        errorMessage: '401 เซสชัน Google หมดอายุ กรุณากด Sign in with Google ใหม่อีกครั้งค่ะ',
      };
    }
    if (permRes.status === 403 || permRes.status === 404) {
      return {
        shared: false,
        statusCode: permRes.status,
        errorMessage:
          'ยังไม่สามารถตั้งค่าการแชร์อัตโนมัติบนไฟล์นี้ได้ (อาจต้องกด Sign in with Google ใหม่ หรือสร้างไฟล์ใหม่ผ่านระบบเพื่อให้แอปมีสิทธิ์ตั้งค่าลิงก์สาธารณะ)',
      };
    }
    return {
      shared: false,
      statusCode: permRes.status,
      errorMessage: `ตั้งค่าการแชร์ไฟล์ไม่สำเร็จ (${permRes.status}): ${errText}`,
    };
  } catch (err) {
    return {
      shared: false,
      errorMessage: err instanceof Error ? err.message : 'ไม่สามารถตั้งค่าการแชร์ Google Drive ได้',
    };
  }
}

export async function createAndPopulateGoogleSheet(
  accessToken: string,
  users: UserExportRecord[],
  customTitle?: string,
  options?: { shareAnyoneCanView?: boolean }
): Promise<{
  spreadsheetId: string;
  spreadsheetUrl: string;
  title: string;
  sharedAnyoneCanView: boolean;
  shareWarning?: string;
}> {
  const title =
    (customTitle || '').trim() ||
    `Buddy Heal Jai - สถิติผู้ใช้งานทั้งหมด (${formatThaiDateTime(Date.now())})`;
  const tables = buildSpreadsheetTables(users);

  const createRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: {
        title,
        locale: 'th_TH',
        timeZone: 'Asia/Bangkok',
      },
      sheets: tables.map((t, idx) => ({
        properties: {
          title: t.tabName,
          index: idx,
          gridProperties: { frozenRowCount: 1 },
        },
      })),
    }),
  });

  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(`สร้างไฟล์ Google Sheets ไม่สำเร็จ (${createRes.status}): ${errText}`);
  }

  const created = (await createRes.json()) as {
    spreadsheetId: string;
    spreadsheetUrl?: string;
    sheets?: { properties?: { sheetId?: number; title?: string } }[];
  };

  const spreadsheetId = created.spreadsheetId;
  const spreadsheetUrl =
    created.spreadsheetUrl && isSafeGoogleSheetsUrl(created.spreadsheetUrl)
      ? created.spreadsheetUrl
      : `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

  // Use actual tab names returned by metadata
  const returnedSheets = (created.sheets || [])
    .map((s) => ({
      sheetId: Number(s.properties?.sheetId ?? 0),
      title: String(s.properties?.title ?? ''),
    }))
    .filter((s) => Boolean(s.title));

  const valueData = tables.map((t) => ({
    range: `'${t.tabName}'!A1`,
    majorDimension: 'ROWS',
    values: t.rows,
  }));

  const writeRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: valueData,
      }),
    }
  );

  if (!writeRes.ok) {
    const errText = await writeRes.text();
    throw new Error(`เขียนข้อมูลลง Google Sheets ไม่สำเร็จ (${writeRes.status}): ${errText}`);
  }

  try {
    await applyEasyReadFormatting(accessToken, spreadsheetId, returnedSheets);
  } catch {
    // Non-fatal if auto-formatting hits a partial hiccup; data is already written
  }

  let sharedAnyoneCanView = false;
  let shareWarning: string | undefined;
  if (options?.shareAnyoneCanView) {
    const shareRes = await shareSpreadsheetAnyoneCanView(accessToken, spreadsheetId);
    sharedAnyoneCanView = shareRes.shared;
    if (!shareRes.shared) {
      shareWarning = shareRes.errorMessage;
    }
  }

  return { spreadsheetId, spreadsheetUrl, title, sharedAnyoneCanView, shareWarning };
}

export async function updateExistingGoogleSheet(
  accessToken: string,
  spreadsheetId: string,
  users: UserExportRecord[],
  options?: { shareAnyoneCanView?: boolean }
): Promise<{
  spreadsheetId: string;
  spreadsheetUrl: string;
  title: string;
  sharedAnyoneCanView: boolean;
  shareWarning?: string;
}> {
  const cleanId = extractSpreadsheetId(spreadsheetId);
  if (!cleanId) {
    throw new Error('รหัสหรือ URL ของ Google Sheets ไม่ถูกต้อง');
  }

  // Always fetch metadata first per Sheets API best practices (avoid assuming tab names)
  const metaRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}?fields=properties.title,spreadsheetUrl,sheets.properties(sheetId,title)`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (!metaRes.ok) {
    const errText = await metaRes.text();
    throw new Error(`ไม่สามารถเข้าถึง Google Sheets เดิมได้ (${metaRes.status}): ${errText}`);
  }

  const meta = (await metaRes.json()) as {
    properties?: { title?: string };
    spreadsheetUrl?: string;
    sheets?: { properties?: { sheetId?: number; title?: string } }[];
  };

  const existingTitle = meta.properties?.title || 'Buddy Heal Jai - สถิติผู้ใช้งาน';
  const existingTabs = new Map<string, number>();
  (meta.sheets || []).forEach((s) => {
    if (s.properties?.title !== undefined && s.properties?.sheetId !== undefined) {
      existingTabs.set(s.properties.title, s.properties.sheetId);
    }
  });

  const tables = buildSpreadsheetTables(users);
  const addSheetRequests: Record<string, unknown>[] = [];
  tables.forEach((t) => {
    if (!existingTabs.has(t.tabName)) {
      addSheetRequests.push({
        addSheet: {
          properties: {
            title: t.tabName,
            gridProperties: { frozenRowCount: 1 },
          },
        },
      });
    }
  });

  if (addSheetRequests.length > 0) {
    const addRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          includeSpreadsheetInResponse: true,
          requests: addSheetRequests,
        }),
      }
    );
    if (addRes.ok) {
      const updatedMeta = (await addRes.json()) as {
        updatedSpreadsheet?: {
          sheets?: { properties?: { sheetId?: number; title?: string } }[];
        };
      };
      (updatedMeta.updatedSpreadsheet?.sheets || []).forEach((s) => {
        if (s.properties?.title && s.properties?.sheetId !== undefined) {
          existingTabs.set(s.properties.title, s.properties.sheetId);
        }
      });
    }
  }

  // Clear existing ranges for those 6 tabs before writing fresh rows
  await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}/values:batchClear`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ranges: tables.map((t) => `'${t.tabName}'!A:AI`),
      }),
    }
  );

  const writeRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}/values:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: tables.map((t) => ({
          range: `'${t.tabName}'!A1`,
          majorDimension: 'ROWS',
          values: t.rows,
        })),
      }),
    }
  );

  if (!writeRes.ok) {
    const errText = await writeRes.text();
    throw new Error(`อัปเดตข้อมูลเข้า Google Sheets ไม่สำเร็จ (${writeRes.status}): ${errText}`);
  }

  const targetMetaList = tables
    .map((t) => ({
      sheetId: existingTabs.get(t.tabName) ?? -1,
      title: t.tabName,
    }))
    .filter((m) => m.sheetId >= 0);

  try {
    await applyEasyReadFormatting(accessToken, cleanId, targetMetaList);
  } catch {
    // Non-fatal
  }

  let sharedAnyoneCanView = false;
  let shareWarning: string | undefined;
  if (options?.shareAnyoneCanView) {
    const shareRes = await shareSpreadsheetAnyoneCanView(accessToken, cleanId);
    sharedAnyoneCanView = shareRes.shared;
    if (!shareRes.shared) {
      shareWarning = shareRes.errorMessage;
    }
  }

  const spreadsheetUrl =
    meta.spreadsheetUrl && isSafeGoogleSheetsUrl(meta.spreadsheetUrl)
      ? meta.spreadsheetUrl
      : `https://docs.google.com/spreadsheets/d/${cleanId}/edit`;

  return {
    spreadsheetId: cleanId,
    spreadsheetUrl,
    title: existingTitle,
    sharedAnyoneCanView,
    shareWarning,
  };
}

export function isValidAppsScriptWebhookUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'script.google.com' &&
      /^\/macros\/s\/[a-zA-Z0-9_-]{10,160}\/exec$/.test(parsed.pathname) &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash
    );
  } catch {
    return false;
  }
}

export function buildUserAppsScriptPayload(
  u: UserExportRecord,
  rowNumber = 1
): {
  uid: string;
  email: string;
  masterRow: SheetCell[];
  stressRows: SheetCell[][];
  assessRows: SheetCell[][];
  moodRows: SheetCell[][];
  refUatRows: SheetCell[][];
} {
  const fu =
    u.stressPre && u.stressPost ? evaluatePrePostFollowUp(u.stressPre, u.stressPost) : null;
  const diffStr =
    u.stressPre && u.stressPost
      ? u.stressPost.score - u.stressPre.score > 0
        ? `+${u.stressPost.score - u.stressPre.score}`
        : String(u.stressPost.score - u.stressPre.score)
      : '-';
  const fuStatus = fu
    ? fu.outcome === 'improved'
      ? 'ดีขึ้น (ลดความเครียด)'
      : fu.outcome === 'high_risk'
        ? 'เสี่ยงสูง (แนะนำพบผู้เชี่ยวชาญ)'
        : fu.outcome === 'worsened'
          ? 'แย่ลง (แนะนำพบผู้เชี่ยวชาญ)'
          : 'คงที่'
    : u.stressPre
      ? 'รอทำ Post-test'
      : 'ยังไม่คัดกรอง';

  const isComplete21 = Boolean(
    u.unlockedCert || (u.challengeCompletedCount >= 21 && u.weeklyQuestCount >= 3)
  );

  const uName = u.name || (u.email ? u.email.split('@')[0] : 'ผู้ใช้งาน');
  const masterRow: SheetCell[] = [
    rowNumber,
    uName,
    u.email || '-',
    u.pdpaAccepted ? 'ยินยอมแล้ว' : 'ยังไม่บันทึก',
    u.userNeeds.length ? u.userNeeds.join(', ') : '-',
    tierText(u.lastStressTier),
    u.stressPre ? u.stressPre.score : '-',
    u.stressPre ? u.stressPre.safety : '-',
    u.stressPre ? tierText(u.stressPre.tier) : '-',
    u.stressPost ? u.stressPost.score : '-',
    u.stressPost ? u.stressPost.safety : '-',
    u.stressPost ? tierText(u.stressPost.tier) : '-',
    diffStr,
    fuStatus,
    u.points,
    u.healingActivities,
    `${u.mindQuestCompletedGames.length}/6`,
    `${u.weeklyQuestCount}/3 สัปดาห์`,
    u.mindQuestScore,
    u.mindQuestPuthoCycles,
    `${u.challengeCompletedCount}/21`,
    isComplete21
      ? 'ครบเงื่อนไข 21 วัน & 3 สัปดาห์'
      : `กำลังสะสม (${u.challengeCompletedCount}/21 วัน, ${u.weeklyQuestCount}/3 สัปดาห์)`,
    u.researchAssessment ? u.researchAssessment.total : '-',
    u.assessment2Pre ? u.assessment2Pre.mean : '-',
    u.assessment2Post ? u.assessment2Post.mean : '-',
    u.assessment3 ? u.assessment3.mean : '-',
    u.moods.length,
    u.journalCount,
    u.referrals.length,
    u.mindQuestLastProudText || '-',
    u.mindQuestLastSelfCare || '-',
    u.preferredMethod || '-',
    u.preferredMethodNote || '-',
    formatDateOrDash(u.updatedAtMs),
    u.uid,
  ];

  const logs = u.stressLogs.length
    ? u.stressLogs
    : [u.stressPre, u.stressPost].filter((x): x is NonNullable<typeof x> => x !== null);
  const stressRows: SheetCell[][] = logs.map((l) => [
    uName,
    u.email || '-',
    l.phase === 'pre' ? 'Pre-test (ก่อนกิจกรรม)' : 'Post-test (หลังกิจกรรม)',
    l.score,
    l.safety,
    tierText(l.tier),
    l.answers.length ? l.answers.join(', ') : '-',
    l.needs.length ? l.needs.join(', ') : '-',
    l.dateText || formatDateOrDash(l.timestamp),
    u.uid,
  ]);

  const assessRows: SheetCell[][] = [];
  if (u.researchAssessment) {
    assessRows.push([
      uName,
      u.email || '-',
      'แบบประเมินความพึงพอใจงานวิจัย (5 ข้อ / เต็ม 25)',
      u.researchAssessment.total,
      Number((u.researchAssessment.total / 5).toFixed(2)),
      u.researchAssessment.answers?.join(', ') || '-',
      u.researchAssessment.date || '-',
      u.uid,
    ]);
  }
  if (u.assessment2Pre) {
    assessRows.push([
      uName,
      u.email || '-',
      'แบบประเมินที่ 2 การจัดการความเครียด (Pre-test)',
      u.assessment2Pre.total,
      u.assessment2Pre.mean,
      u.assessment2Pre.answers.join(', ') || '-',
      u.assessment2Pre.dateText || formatDateOrDash(u.assessment2Pre.timestamp),
      u.uid,
    ]);
  }
  if (u.assessment2Post) {
    assessRows.push([
      uName,
      u.email || '-',
      'แบบประเมินที่ 2 การจัดการความเครียด (Post-test)',
      u.assessment2Post.total,
      u.assessment2Post.mean,
      u.assessment2Post.answers.join(', ') || '-',
      u.assessment2Post.dateText || formatDateOrDash(u.assessment2Post.timestamp),
      u.uid,
    ]);
  }
  if (u.assessment3) {
    assessRows.push([
      uName,
      u.email || '-',
      'แบบประเมินที่ 3 ความพึงพอใจต่อนวัตกรรม (Post-test)',
      u.assessment3.total,
      u.assessment3.mean,
      u.assessment3.answers.join(', ') || '-',
      u.assessment3.dateText || formatDateOrDash(u.assessment3.timestamp),
      u.uid,
    ]);
  }

  const moodRows: SheetCell[][] = u.moods.map((m) => [
    uName,
    u.email || '-',
    `${m.emoji} ${m.label}`,
    m.score,
    m.tags.length ? m.tags.join(', ') : '-',
    m.note || '-',
    formatDateOrDash(m.timestamp),
    u.uid,
  ]);

  const refUatRows: SheetCell[][] = [
    ...u.referrals.map((r): SheetCell[] => [
      'คำขอปรึกษาผู้เชี่ยวชาญ',
      uName,
      u.email || '-',
      r.channel,
      r.urgency,
      r.note || '-',
      '-',
      formatDateOrDash(r.timestamp),
      u.uid,
    ]),
    ...u.testFeedbacks.map((f): SheetCell[] => [
      `ผลทดลองใช้ UAT (${f.issueType})`,
      uName,
      u.email || '-',
      f.testerRole,
      `${f.usabilityScore}/5`,
      f.comment || '-',
      f.deviceInfo || '-',
      formatDateOrDash(f.timestamp),
      u.uid,
    ]),
  ];

  return {
    uid: u.uid,
    email: u.email,
    masterRow,
    stressRows,
    assessRows,
    moodRows,
    refUatRows,
  };
}

export function buildAllUsersAppsScriptTables(users: UserExportRecord[]): {
  tabName: (typeof SHEET_TABS)[number];
  rows: SheetCell[][];
}[] {
  const base = buildSpreadsheetTables(users);
  const summaryTable = base[0];
  const masterRows: SheetCell[][] = [[...base[1].rows[0], 'รหัสอ้างอิงผู้ใช้ (UID)']];
  const stressRows: SheetCell[][] = [[...base[2].rows[0], 'รหัสอ้างอิงผู้ใช้ (UID)']];
  const assessRows: SheetCell[][] = [[...base[3].rows[0], 'รหัสอ้างอิงผู้ใช้ (UID)']];
  const moodRows: SheetCell[][] = [[...base[4].rows[0], 'รหัสอ้างอิงผู้ใช้ (UID)']];
  const refUatRows: SheetCell[][] = [[...base[5].rows[0], 'รหัสอ้างอิงผู้ใช้ (UID)']];

  users.forEach((u, idx) => {
    const p = buildUserAppsScriptPayload(u, idx + 1);
    masterRows.push(p.masterRow);
    stressRows.push(...p.stressRows);
    assessRows.push(...p.assessRows);
    moodRows.push(...p.moodRows);
    refUatRows.push(...p.refUatRows);
  });

  return [
    summaryTable,
    { tabName: 'รายชื่อและสรุปรายบุคคล', rows: masterRows },
    { tabName: 'ผลคัดกรอง Pre-Post รายครั้ง', rows: stressRows },
    { tabName: 'แบบประเมินวิจัยและนวัตกรรม', rows: assessRows },
    { tabName: 'บันทึกอารมณ์รายวัน', rows: moodRows },
    { tabName: 'คำขอปรึกษาและผลUAT', rows: refUatRows },
  ];
}

export interface RealtimeSyncStatus {
  configured: boolean;
  source: 'env' | 'admin_runtime' | 'none';
  updatedAt: number;
  webhookUrlPreview?: string;
  sheetUrl?: string;
  sheetTitle?: string;
}

export async function getRealtimeSyncStatus(): Promise<RealtimeSyncStatus | null> {
  const user = auth.currentUser;
  const idToken = user ? await user.getIdToken().catch(() => null) : null;
  const headers: Record<string, string> = {};
  if (idToken) {
    headers['Authorization'] = `Bearer ${idToken}`;
  }
  const res = await fetch('/api/sheets/realtime-status', { headers });
  if (!res.ok) return null;
  return (await res.json()) as RealtimeSyncStatus;
}

export async function configureRealtimeWebhook(
  webhookUrl: string,
  options?: { sheetUrl?: string; sheetTitle?: string }
): Promise<{
  ok: boolean;
  configured: boolean;
  source?: string;
  error?: string;
}> {
  const user = auth.currentUser;
  const idToken = user ? await user.getIdToken().catch(() => null) : null;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (idToken) {
    headers['Authorization'] = `Bearer ${idToken}`;
  }

  const payload: Record<string, unknown> = webhookUrl.trim()
    ? { webhookUrl: webhookUrl.trim() }
    : { clear: true };
  if (options?.sheetUrl) payload.sheetUrl = options.sheetUrl;
  if (options?.sheetTitle) payload.sheetTitle = options.sheetTitle;

  const res = await fetch('/api/sheets/realtime-config', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    configured?: boolean;
    source?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'ตั้งค่าลิงก์ Apps Script ไม่สำเร็จ');
  }
  return {
    ok: Boolean(data.ok),
    configured: Boolean(data.configured),
    source: data.source,
  };
}

export async function syncAllUsersRealtime(
  users: UserExportRecord[],
  webhookUrlOverride?: string
): Promise<{
  ok: boolean;
  spreadsheetUrl?: string;
  spreadsheetId?: string;
  title?: string;
}> {
  const user = auth.currentUser;
  const idToken = user ? await user.getIdToken().catch(() => null) : null;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (idToken) {
    headers['Authorization'] = `Bearer ${idToken}`;
  }

  const tables = buildAllUsersAppsScriptTables(users);
  const res = await fetch('/api/sheets/realtime-sync-all', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      tables,
      webhookUrl: webhookUrlOverride?.trim() || undefined,
    }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    spreadsheetUrl?: string;
    spreadsheetId?: string;
    title?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'อัปเดตข้อมูลเข้า Google Sheets ไม่สำเร็จ');
  }
  return {
    ok: Boolean(data.ok),
    spreadsheetUrl: data.spreadsheetUrl,
    spreadsheetId: data.spreadsheetId,
    title: data.title,
  };
}

let realtimeSyncTimer: number | null = null;
let hydratedAdminUid: string | null = null;

export async function hydrateServerWebhookIfAdmin(): Promise<void> {
  const user = auth.currentUser;
  if (!user || !isCurrentUserAdmin() || hydratedAdminUid === user.uid) return;
  hydratedAdminUid = user.uid;
  try {
    const status = await getRealtimeSyncStatus();
    if (status && status.configured) return;
    const cfg = await loadAdminSheetConfigFromCloud(user.uid);
    if (cfg?.realtimeEnabled && cfg.realtimeWebhookUrl && isValidAppsScriptWebhookUrl(cfg.realtimeWebhookUrl)) {
      await configureRealtimeWebhook(cfg.realtimeWebhookUrl);
    }
  } catch {
    hydratedAdminUid = null;
  }
}

export function scheduleRealtimeSheetsSync(_state: AppState): void {
  // Realtime background auto-sync is turned off per request ("ไม่เอาแบบ real ไทม์แล้ว ให้กดอัปเดตเอง")
  if (realtimeSyncTimer) {
    window.clearTimeout(realtimeSyncTimer);
    realtimeSyncTimer = null;
  }
}
