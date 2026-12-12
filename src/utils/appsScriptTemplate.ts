export const APPS_SCRIPT_REALTIME_CODE = `/**
 * Buddy Heal Jai & Mind Quest — Real-Time Google Sheets Sync Receiver
 * วิธีติดตั้ง:
 * 1. เปิด Google Sheets -> เมนู "ส่วนขยาย (Extensions)" > "Apps Script"
 * 2. ลบโค้ดเดิมทั้งหมด แล้ววางโค้ดนี้ลงไปทั้งหมด กด Ctrl+S (บันทึก)
 * 3. กด "การทำให้ใช้งานได้ (Deploy)" > "การทำให้ใช้งานได้รายการใหม่ (New deployment)"
 *    - ประเภท: เว็บแอป (Web app)
 *    - ดำเนินการในฐานะ (Execute as): ฉัน (Me)
 *    - ผู้ที่มีสิทธิ์เข้าถึง (Who has access): ทุกคน (Anyone)
 * 4. กด Deploy แล้วคัดลอก "URL เว็บแอป" (ลงท้ายด้วย /exec) ไปวางในหน้าจัดการของเว็บ
 */

var TAB_SUMMARY = 'ภาพรวมสถิติระบบ';
var TAB_MASTER = 'รายชื่อและสรุปรายบุคคล';
var TAB_STRESS = 'ผลคัดกรอง Pre-Post รายครั้ง';
var TAB_ASSESS = 'แบบประเมินวิจัยและนวัตกรรม';
var TAB_MOOD = 'บันทึกอารมณ์รายวัน';
var TAB_REF_UAT = 'คำขอปรึกษาและผลUAT';

var MASTER_HEADERS = [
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
  'รหัสอ้างอิงผู้ใช้ (UID)'
];

var STRESS_HEADERS = [
  'ชื่อผู้ใช้งาน (Username)',
  'อีเมลผู้ใช้งาน (Gmail / Email)',
  'รอบการประเมิน',
  'คะแนนรวม (/40)',
  'คะแนน Safety (/2)',
  'ระดับความเครียด',
  'คำตอบ T-PSS-10 (10 ข้อ)',
  'ความต้องการ',
  'วันเวลาที่ประเมิน',
  'รหัสอ้างอิงผู้ใช้ (UID)'
];

var ASSESS_HEADERS = [
  'ชื่อผู้ใช้งาน (Username)',
  'อีเมลผู้ใช้งาน (Gmail / Email)',
  'ประเภทแบบประเมิน',
  'คะแนนรวม',
  'ค่าเฉลี่ย (Mean)',
  'คำตอบรายข้อ',
  'วันที่ / เวลา',
  'รหัสอ้างอิงผู้ใช้ (UID)'
];

var MOOD_HEADERS = [
  'ชื่อผู้ใช้งาน (Username)',
  'อีเมลผู้ใช้งาน (Gmail / Email)',
  'อารมณ์',
  'ระดับความสดใส (1–5)',
  'ปัจจัยกระตุ้น (Tags)',
  'ข้อความบันทึกเพิ่มเติม',
  'วันเวลา',
  'รหัสอ้างอิงผู้ใช้ (UID)'
];

var REF_UAT_HEADERS = [
  'ประเภทข้อมูล',
  'ชื่อผู้ใช้งาน (Username)',
  'อีเมลผู้ใช้งาน (Gmail / Email)',
  'ช่องทาง / บทบาทผู้ทดสอบ',
  'ความเร่งด่วน / คะแนนความง่าย (1–5)',
  'รายละเอียด / ข้อเสนอแนะ',
  'อุปกรณ์ที่ทดสอบ',
  'วันเวลา',
  'รหัสอ้างอิงผู้ใช้ (UID)'
];

function doGet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  return jsonOut({
    ok: true,
    status: 'ready',
    spreadsheetUrl: ss.getUrl(),
    spreadsheetId: ss.getId(),
    title: ss.getName()
  });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var payload = JSON.parse(raw);

    var expectedSecret = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET') || '';
    if (expectedSecret && payload.secret !== expectedSecret) {
      return jsonOut({ ok: false, error: 'Unauthorized webhook secret' });
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (payload.mode === 'sync_all' && Array.isArray(payload.tables)) {
      handleSyncAll(ss, payload.tables);
    } else if (payload.mode === 'upsert_user' && payload.uid) {
      handleUpsertUser(ss, payload);
    } else {
      return jsonOut({ ok: false, error: 'Invalid sync payload' });
    }

    return jsonOut({
      ok: true,
      mode: payload.mode,
      spreadsheetUrl: ss.getUrl(),
      spreadsheetId: ss.getId(),
      title: ss.getName()
    });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function ensureSheet(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0 && headers && headers.length > 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    styleHeaderRow(sheet, headers.length);
  }
  return sheet;
}

function styleHeaderRow(sheet, colCount) {
  sheet.setFrozenRows(1);
  if (colCount > 0) {
    var range = sheet.getRange(1, 1, 1, colCount);
    range.setBackground('#DCEFFD');
    range.setFontWeight('bold');
    range.setFontColor('#17233B');
    range.setVerticalAlignment('middle');
    range.setWrap(true);
  }
}

function removeDefaultEmptySheet(ss) {
  var all = ss.getSheets();
  if (all.length <= 1) return;
  for (var i = 0; i < all.length; i++) {
    var name = all[i].getName();
    if ((name === 'Sheet1' || name === 'ชีต1') && all[i].getLastRow() === 0) {
      ss.deleteSheet(all[i]);
      break;
    }
  }
}

function handleSyncAll(ss, tables) {
  for (var i = 0; i < tables.length; i++) {
    var t = tables[i];
    if (!t || !t.tabName || !Array.isArray(t.rows) || t.rows.length === 0) continue;
    var sheet = ss.getSheetByName(t.tabName) || ss.insertSheet(t.tabName);
    sheet.clearContents();
    var numRows = t.rows.length;
    var numCols = t.rows[0].length;
    sheet.getRange(1, 1, numRows, numCols).setValues(t.rows);
    styleHeaderRow(sheet, numCols);
    try {
      sheet.autoResizeColumns(1, Math.min(numCols, 37));
    } catch (e) {}
  }
  removeDefaultEmptySheet(ss);
}

function handleUpsertUser(ss, payload) {
  ensureSheet(ss, TAB_SUMMARY, ['หัวข้อสรุปภาพรวมสถิติระบบ Buddy Heal Jai & Mind Quest', 'ค่าที่บันทึกได้', 'หมายเหตุ']);
  var masterSheet = ensureSheet(ss, TAB_MASTER, MASTER_HEADERS);
  var stressSheet = ensureSheet(ss, TAB_STRESS, STRESS_HEADERS);
  var assessSheet = ensureSheet(ss, TAB_ASSESS, ASSESS_HEADERS);
  var moodSheet = ensureSheet(ss, TAB_MOOD, MOOD_HEADERS);
  var refUatSheet = ensureSheet(ss, TAB_REF_UAT, REF_UAT_HEADERS);
  removeDefaultEmptySheet(ss);

  var uid = String(payload.uid || '');
  var email = String(payload.email || '').toLowerCase();

  if (Array.isArray(payload.masterRow) && payload.masterRow.length > 0) {
    upsertMasterRow(masterSheet, uid, email, payload.masterRow);
  }

  replaceUserDetailRows(stressSheet, STRESS_HEADERS, uid, payload.stressRows || []);
  replaceUserDetailRows(assessSheet, ASSESS_HEADERS, uid, payload.assessRows || []);
  replaceUserDetailRows(moodSheet, MOOD_HEADERS, uid, payload.moodRows || []);
  replaceUserDetailRows(refUatSheet, REF_UAT_HEADERS, uid, payload.refUatRows || []);

  recomputeSummaryTab(ss, masterSheet, moodSheet, refUatSheet);
}

function upsertMasterRow(sheet, uid, email, newRow) {
  var lastRow = sheet.getLastRow();
  var colCount = MASTER_HEADERS.length;
  var uidColIdx = colCount - 1; // last column
  var emailColIdx = 1; // column B (อีเมลผู้ใช้งาน)

  if (lastRow <= 1) {
    newRow[0] = 1;
    sheet.getRange(2, 1, 1, colCount).setValues([newRow]);
    return;
  }

  var existing = sheet.getRange(2, 1, lastRow - 1, colCount).getValues();
  var matchIdx = -1;
  for (var i = 0; i < existing.length; i++) {
    var rowUid = String(existing[i][uidColIdx] || '');
    var rowEmail = String(existing[i][emailColIdx] || '').toLowerCase();
    if ((uid && rowUid === uid) || (email && email !== '-' && rowEmail === email)) {
      matchIdx = i;
      break;
    }
  }

  if (matchIdx >= 0) {
    newRow[0] = existing[matchIdx][0] || (matchIdx + 1);
    sheet.getRange(matchIdx + 2, 1, 1, colCount).setValues([newRow]);
  } else {
    newRow[0] = existing.length + 1;
    sheet.getRange(lastRow + 1, 1, 1, colCount).setValues([newRow]);
  }
}

function replaceUserDetailRows(sheet, headers, uid, userRows) {
  var colCount = headers.length;
  var uidColIdx = colCount - 1;
  var lastRow = sheet.getLastRow();
  var kept = [];

  if (lastRow > 1) {
    var data = sheet.getRange(2, 1, lastRow - 1, colCount).getValues();
    for (var i = 0; i < data.length; i++) {
      if (String(data[i][uidColIdx] || '') !== uid) {
        kept.push(data[i]);
      }
    }
  }

  for (var j = 0; j < userRows.length; j++) {
    kept.push(userRows[j]);
  }

  sheet.clearContents();
  var allRows = [headers].concat(kept);
  sheet.getRange(1, 1, allRows.length, colCount).setValues(allRows);
  styleHeaderRow(sheet, colCount);
}

function recomputeSummaryTab(ss, masterSheet, moodSheet, refUatSheet) {
  var sumSheet = ss.getSheetByName(TAB_SUMMARY) || ss.insertSheet(TAB_SUMMARY);
  var lastMaster = masterSheet.getLastRow();
  var users = lastMaster > 1 ? masterSheet.getRange(2, 1, lastMaster - 1, MASTER_HEADERS.length).getValues() : [];

  var totalUsers = users.length;
  var pdpaCount = 0;
  var normalCount = 0;
  var moderateCount = 0;
  var highCount = 0;
  var unscreenedCount = 0;
  var preCount = 0;
  var preSum = 0;
  var postCount = 0;
  var postSum = 0;
  var pairedCount = 0;
  var pairedPreSum = 0;
  var pairedPostSum = 0;
  var researchCount = 0;
  var researchSum = 0;
  var a2PreCount = 0;
  var a2PreSum = 0;
  var a2PostCount = 0;
  var a2PostSum = 0;
  var a3Count = 0;
  var a3Sum = 0;
  var weeklyQuestCompleteCount = 0;
  var certCount = 0;

  for (var i = 0; i < users.length; i++) {
    var r = users[i];
    if (String(r[2]) === 'ยินยอมแล้ว') pdpaCount++;
    var tier = String(r[4] || '');
    if (tier.indexOf('ปกติ') >= 0) normalCount++;
    else if (tier.indexOf('ปานกลาง') >= 0) moderateCount++;
    else if (tier.indexOf('สูง') >= 0) highCount++;
    else unscreenedCount++;

    var preVal = Number(r[5]);
    var hasPre = r[5] !== '-' && r[5] !== '' && !isNaN(preVal);
    var postVal = Number(r[8]);
    var hasPost = r[8] !== '-' && r[8] !== '' && !isNaN(postVal);

    if (hasPre) { preCount++; preSum += preVal; }
    if (hasPost) { postCount++; postSum += postVal; }
    if (hasPre && hasPost) {
      pairedCount++;
      pairedPreSum += preVal;
      pairedPostSum += postVal;
    }

    if (String(r[16] || '').indexOf('3/3') >= 0) weeklyQuestCompleteCount++;
    if (String(r[20] || '').indexOf('ครบเงื่อนไข') >= 0 || String(r[20] || '').indexOf('ครบ 21 วัน') >= 0 || String(r[20] || '').indexOf('ปลดล็อก') >= 0) certCount++;

    var resVal = Number(r[21]);
    if (r[21] !== '-' && r[21] !== '' && !isNaN(resVal)) { researchCount++; researchSum += resVal; }
    var a2PreVal = Number(r[22]);
    if (r[22] !== '-' && r[22] !== '' && !isNaN(a2PreVal)) { a2PreCount++; a2PreSum += a2PreVal; }
    var a2PostVal = Number(r[23]);
    if (r[23] !== '-' && r[23] !== '' && !isNaN(a2PostVal)) { a2PostCount++; a2PostSum += a2PostVal; }
    var a3Val = Number(r[24]);
    if (r[24] !== '-' && r[24] !== '' && !isNaN(a3Val)) { a3Count++; a3Sum += a3Val; }
  }

  var totalMoods = Math.max(0, moodSheet.getLastRow() - 1);
  var refLast = refUatSheet.getLastRow();
  var totalReferrals = 0;
  var totalUat = 0;
  if (refLast > 1) {
    var refRows = refUatSheet.getRange(2, 1, refLast - 1, 1).getValues();
    for (var k = 0; k < refRows.length; k++) {
      var kind = String(refRows[k][0] || '');
      if (kind.indexOf('UAT') >= 0) totalUat++;
      else totalReferrals++;
    }
  }

  var nowStr = Utilities.formatDate(new Date(), 'Asia/Bangkok', 'dd/MM/yyyy HH:mm:ss');
  var avgPre = preCount ? (preSum / preCount).toFixed(2) : '0';
  var avgPost = postCount ? (postSum / postCount).toFixed(2) : '0';
  var pPreAvg = pairedCount ? (pairedPreSum / pairedCount).toFixed(2) : '0';
  var pPostAvg = pairedCount ? (pairedPostSum / pairedCount).toFixed(2) : '0';
  var pDiff = pairedCount ? ((pairedPostSum - pairedPreSum) / pairedCount).toFixed(2) : '0.00';

  var rows = [
    ['หัวข้อสรุปภาพรวมสถิติระบบ Buddy Heal Jai & Mind Quest', 'ค่าที่บันทึกได้', 'หมายเหตุ'],
    ['วันเวลาที่อัปเดตข้อมูลล่าสุด (Real-Time)', nowStr, 'อัปเดตอัตโนมัติเวลาประเทศไทย'],
    ['จำนวนผู้ใช้งานทั้งหมด (คน)', totalUsers, 'รวมผู้ใช้งานทั้งหมดในระบบ'],
    ['จำนวนผู้ยินยอม PDPA (คน)', pdpaCount, (totalUsers ? Math.round((pdpaCount / totalUsers) * 100) : 0) + '% ของผู้ใช้ทั้งหมด'],
    ['กลุ่มความเครียด: ระดับปกติ (คน)', normalCount, '0–13 คะแนน (T-PSS-10 เส้นทางป้องกันใจ)'],
    ['กลุ่มความเครียด: ระดับปานกลาง (คน)', moderateCount, '14–26 คะแนน (T-PSS-10 ลดความตึงเครียดเฉพาะหน้า)'],
    ['กลุ่มความเครียด: ระดับสูง / เสี่ยง (คน)', highCount, '27–40 คะแนน หรือ safety >= 1 (T-PSS-10 ส่งต่อผู้เชี่ยวชาญ)'],
    ['กลุ่มที่ยังไม่ได้คัดกรอง (คน)', unscreenedCount, 'ยังไม่เคยทำ Pre-test'],
    ['จำนวนผู้ทำ Pre-test ความเครียด (คน)', preCount, 'คะแนนเฉลี่ยรวม ' + avgPre + ' / 40'],
    ['จำนวนผู้ทำ Post-test ความเครียด (คน)', postCount, 'คะแนนเฉลี่ยรวม ' + avgPost + ' / 40'],
    ['ค่าเฉลี่ย Pre vs Post เฉพาะผู้ทำครบคู่ (คน)', pairedCount, 'Pre = ' + pPreAvg + ' -> Post = ' + pPostAvg + ' (ต่าง ' + pDiff + ')'],
    ['แบบประเมินวิจัย 5 ข้อ (คน)', researchCount, 'คะแนนรวมเฉลี่ย ' + (researchCount ? (researchSum / researchCount).toFixed(2) : '0') + ' / 25'],
    ['แบบประเมินที่ 2 ก่อนใช้ (Pre Mean / 5)', a2PreCount, 'ค่าเฉลี่ย ' + (a2PreCount ? (a2PreSum / a2PreCount).toFixed(2) : '0')],
    ['แบบประเมินที่ 2 หลังใช้ (Post Mean / 5)', a2PostCount, 'ค่าเฉลี่ย ' + (a2PostCount ? (a2PostSum / a2PostCount).toFixed(2) : '0')],
    ['แบบประเมินที่ 3 ความพึงพอใจ (Mean / 5)', a3Count, 'ค่าเฉลี่ย ' + (a3Count ? (a3Sum / a3Count).toFixed(2) : '0')],
    ['ผู้ผ่าน Mind Quest รายสัปดาห์ครบ (3/3 สัปดาห์)', weeklyQuestCompleteCount, 'เล่น Mind Quest อย่างน้อยสัปดาห์ละ 1 ครั้ง ครบ 3 สัปดาห์'],
    ['ผู้ทำภารกิจครบ 21 วัน + 3 สัปดาห์ (คน)', certCount, 'สำเร็จภารกิจครบเงื่อนไข 21 วันและ Mind Quest รายสัปดาห์'],
    ['จำนวนบันทึกเช็กอินอารมณ์รวม (ครั้ง)', totalMoods, 'จากแท็บ บันทึกอารมณ์รายวัน'],
    ['จำนวนคำขอปรึกษาผู้เชี่ยวชาญรวม (ครั้ง)', totalReferrals, 'ส่งต่อหน่วยให้คำปรึกษา / อาจารย์ที่ปรึกษา'],
    ['จำนวนผลทดลองใช้งานจริง UAT (รายการ)', totalUat, 'จากผู้ทดลองใช้จริงและรายงานข้อผิดพลาด']
  ];

  sumSheet.clearContents();
  sumSheet.getRange(1, 1, rows.length, 3).setValues(rows);
  styleHeaderRow(sumSheet, 3);
}
`;
