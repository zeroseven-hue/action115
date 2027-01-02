/**
 * ==========================================================================
 * 桃園市楊光國中 115 學年度【行動方程式】彈性學習課程 
 * 學習單後端 API (GAS) - 支援雙向讀寫、自動排版美化 (第3週高雅綠風格)、
 * 依班級座號自動排序、出缺席同步、手動補登、防重複繳交覆蓋
 * ==========================================================================
 */

function doGet(e) {
  try {
    var params = e ? e.parameter : {};
    var action = params.action || "getRecords";
    var weekId = params.weekId || "1";
    var classId = params.studentClass || "";

    var ss = SpreadsheetApp.getActiveSpreadsheet();

    // 1. 讀取指定週次的繳交紀錄
    if (action === "getRecords") {
      var sheetName = "第" + weekId + "週作答紀錄";
      var sheet = ss.getSheetByName(sheetName);
      var records = [];

      if (sheet && sheet.getLastRow() > 1) {
        var data = sheet.getDataRange().getValues();
        // 表頭: [時間戳記, 班級, 座號, 姓名, 組別, 系統初評分數, 評分明細, 作答詳情]
        for (var i = 1; i < data.length; i++) {
          var row = data[i];
          var rowClass = String(row[1] || "").trim();
          if (!classId || rowClass === String(classId).trim()) {
            records.push({
              timestamp: row[0],
              studentClass: row[1],
              studentSeat: String(row[2]).padStart(2, '0'),
              studentName: row[3],
              studentGroup: row[4],
              score: row[5],
              scoreBreakdown: row[6],
              answers: row[7]
            });
          }
        }
      }

      // 同時讀取出缺席紀錄
      var attSheet = ss.getSheetByName("出缺席紀錄");
      var attendance = { absentSeats: [], expectedCount: 28 };
      if (attSheet && attSheet.getLastRow() > 1) {
        var attData = attSheet.getDataRange().getValues();
        for (var j = attData.length - 1; j >= 1; j--) {
          var aRow = attData[j];
          if (String(aRow[1]).trim() === String(classId).trim() && String(aRow[2]).trim() === String(weekId).trim()) {
            attendance = {
              expectedCount: Number(aRow[3]) || 28,
              absentSeats: String(aRow[4] || "").split(',').map(function(s) { return s.trim(); }).filter(Boolean)
            };
            break;
          }
        }
      }

      return ContentService.createTextOutput(JSON.stringify({
        status: "success",
        weekId: weekId,
        studentClass: classId,
        records: deduplicateRecordsList(records),
        attendance: attendance
      })).setMimeType(ContentService.MimeType.JSON);
    }

    return ContentService.createTextOutput(JSON.stringify({
      status: "success",
      message: "API 運作正常"
    })).setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      status: "error",
      message: err.toString()
    })).setMimeType(ContentService.MimeType.JSON);
  }
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return ContentService.createTextOutput(JSON.stringify({
        status: "warning",
        message: "無效請求"
      })).setMimeType(ContentService.MimeType.JSON);
    }

    var rawData = e.postData.contents;
    var data = JSON.parse(rawData);
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    // 模式 A：儲存出缺席與請假座號
    if (data.action === "saveAttendance") {
      var attSheet = ss.getSheetByName("出缺席紀錄");
      if (!attSheet) {
        attSheet = ss.insertSheet("出缺席紀錄");
      }
      formatAttendanceSheet(attSheet);

      attSheet.appendRow([
        new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }),
        data.studentClass,
        data.weekId,
        data.expectedCount,
        (data.absentSeats || []).join(", "),
        (data.unsubmittedSeats || []).join(", "),
        "由教師儀表板同步"
      ]);

      return ContentService.createTextOutput(JSON.stringify({
        status: "success",
        message: "出缺席紀錄已成功儲存至試算表！"
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 模式 C：教師一鍵轉移座號 (同號衝突即時裁決，無須登入試算表)
    if (data.action === "reassignSeat") {
      var targetWeek = data.weekId || "1";
      var targetClass = String(data.studentClass || "").trim();
      var studentName = String(data.studentName || "").trim();
      var newSeatNum = parseInt(data.newSeat, 10);
      var newSeatStr = (!isNaN(newSeatNum) && newSeatNum > 0) ? String(newSeatNum).padStart(2, '0') : String(data.newSeat || "").trim();

      var sheetName = "第" + targetWeek + "週作答紀錄";
      var sheet = ss.getSheetByName(sheetName);

      if (!sheet || sheet.getLastRow() < 2) {
        return ContentService.createTextOutput(JSON.stringify({
          status: "error",
          message: "找不到第 " + targetWeek + " 週作答紀錄表！"
        })).setMimeType(ContentService.MimeType.JSON);
      }

      var rowCount = sheet.getLastRow() - 1;
      var classRange = sheet.getRange(2, 2, rowCount, 3).getValues(); // 班級(欄2), 座號(欄3), 姓名(欄4)
      var targetRow = -1;

      for (var r = 0; r < classRange.length; r++) {
        var rClass = String(classRange[r][0]).trim();
        var rName = String(classRange[r][2]).trim();
        if (rClass === targetClass && rName === studentName) {
          targetRow = r + 2;
          break;
        }
      }

      if (targetRow > 0) {
        // 更新座號為新座號 (加上單引號保留前導 0)
        sheet.getRange(targetRow, 3).setValue("'" + newSeatStr);

        // 同步更新 answers JSON 中的 studentSeat
        try {
          var ansCell = sheet.getRange(targetRow, 8).getValue();
          if (ansCell) {
            var ansObj = typeof ansCell === "string" ? JSON.parse(ansCell) : ansCell;
            if (ansObj && typeof ansObj === "object") {
              ansObj.studentSeat = newSeatStr;
              sheet.getRange(targetRow, 8).setValue(JSON.stringify(ansObj));
            }
          }
        } catch (e) {}

        // 重新依班級、座號排序並美化格式（動態取得欄數，確保 20 欄分頁不錯位）
        try {
          var sortCols = Math.max(sheet.getLastColumn(), 8);
          var dataRange = sheet.getRange(2, 1, rowCount, sortCols);
          dataRange.sort([
            { column: 2, ascending: true },
            { column: 3, ascending: true }
          ]);
          formatWeekSheet(sheet);
        } catch (e) {}

        return ContentService.createTextOutput(JSON.stringify({
          status: "success",
          message: "已成功將 " + studentName + " 座號轉移至 " + newSeatStr + " 號！"
        })).setMimeType(ContentService.MimeType.JSON);
      } else {
        return ContentService.createTextOutput(JSON.stringify({
          status: "warning",
          message: "試算表中未找到學生 " + studentName + " 之紀錄！"
        })).setMimeType(ContentService.MimeType.JSON);
      }
    }

    // 模式 B：學生送出作答 或 教師手動補登成績 (具備防重複繳交覆蓋、分段補寫 Upsert 合併與自動美化排序機制)
    var weekIdStr = String(data.weekId || "1");
    var isSprintMergedSheet = (weekIdStr === "11-13整合");
    var sheetName = "第" + weekIdStr + "週作答紀錄";
    var sheet = ss.getSheetByName(sheetName);
    var isNewSheet = false;

    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
      isNewSheet = true;
    }

    // 確保表頭存在且符合美化標準
    var baseHeaders = [
      "時間戳記", 
      "班級", 
      "座號", 
      "姓名", 
      "組別", 
      "系統初評分數", 
      "評分明細", 
      "作答詳情 (JSON 原始紀錄)"
    ];
    var sprintExtraHeaders = [
      "書名",
      "作者",
      "出版社",
      "ISBN",
      "SR值",
      "第1格（摘要）",
      "第2格（推薦與感受）",
      "第3格（發現推論）",
      "第4格（想問作者）",
      "Podcast製作方式",
      "第1格字數",
      "Podcast素材稿"
    ];
    var expectedHeaders = isSprintMergedSheet ? baseHeaders.concat(sprintExtraHeaders) : baseHeaders;

    if (isNewSheet || sheet.getLastRow() === 0) {
      sheet.appendRow(expectedHeaders);
      formatWeekSheet(sheet);
    } else if (isSprintMergedSheet && sheet.getLastColumn() < expectedHeaders.length) {
      // 若為既有舊 8 欄分頁，自動在右側補齊第 9～20 欄表頭
      sheet.getRange(1, 1, 1, expectedHeaders.length).setValues([expectedHeaders]);
      formatWeekSheet(sheet);
    }

    // 確保座號一定是兩位數字串 (如 "01", "02")，並以單引號開頭寫入避免 Google Sheets 自動轉數值抹除前導 0
    var rawSeatNum = parseInt(data.studentSeat || data.seat, 10);
    var targetSeat = (!isNaN(rawSeatNum) && rawSeatNum > 0) 
      ? String(rawSeatNum).padStart(2, '0') 
      : String(data.studentSeat || data.seat || "").padStart(2, '0');
    var targetClass = String(data.studentClass || data.cls || data.class || "").trim();
    var targetName = String(data.studentName || data.name || "").trim();
    var isManualGrade = (data.studentGroup === "教師手動補登" || (data.answers && data.answers.manual));

    // 💡 關鍵：座號加上單引號 "'" 強制 Google Sheets 視為純文字保留 01~35 前導 0
    var displaySeat = "'" + targetSeat;
    var timestampNow = data.timestamp || new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' });
    var resultMessage = "資料已成功儲存至試算表！";

    if (isSprintMergedSheet && !isManualGrade) {
      // ⚡ 【整合版 1】專屬：20 欄展開 ＋ Upsert 非空白自動合併 ＋ 合併後自動重算完成度初評分
      var upsertRes = upsertSprintMergedRow(sheet, data, targetClass, targetSeat, displaySeat, targetName, timestampNow);
      resultMessage = upsertRes.message;
    } else {
      var existingRowIndex = -1;
      if (sheet.getLastRow() > 1) {
        var existingData = sheet.getRange(2, 2, sheet.getLastRow() - 1, 3).getValues(); // 班級(欄2), 座號(欄3), 姓名(欄4)
        for (var r = 0; r < existingData.length; r++) {
          var rowClass = String(existingData[r][0]).trim();
          var rowSeatNum = parseInt(String(existingData[r][1] || '').replace(/^'/, ''), 10);
          var rowSeatStr = (!isNaN(rowSeatNum) && rowSeatNum > 0) ? String(rowSeatNum).padStart(2, '0') : String(existingData[r][1] || '').replace(/^'/, '').trim();
          var rowName = String(existingData[r][2] || "").trim();

          if (rowClass === targetClass) {
            if (isManualGrade) {
              if (rowSeatStr === targetSeat) {
                existingRowIndex = r + 2;
                break;
              }
            } else {
              if (targetName && rowName === targetName) {
                existingRowIndex = r + 2;
                break;
              }
            }
          }
        }
      }

      var rowValues = [
        timestampNow,
        targetClass,
        displaySeat,
        targetName,
        data.studentGroup || "手動補登",
        data.score,
        Array.isArray(data.scoreBreakdown) ? data.scoreBreakdown.join("； ") : (data.scoreBreakdown || "教師手動補登"),
        typeof data.answers === 'object' ? JSON.stringify(data.answers) : (data.answers || "{}")
      ];

      if (existingRowIndex > 0) {
        sheet.getRange(existingRowIndex, 1, 1, 8).setValues([rowValues]);
        resultMessage = "已更新此座號之最新繳交紀錄！";
      } else {
        sheet.appendRow(rowValues);
      }
    }

    // 📊 依「班級 (升冪)」與「座號 (升冪)」自動排序（動態欄數），並套用美化格式
    try {
      if (sheet.getLastRow() > 2) {
        var numRows = sheet.getLastRow() - 1;
        var totalSortCols = Math.max(sheet.getLastColumn(), 8);
        // 先將 C 欄 (座號) 所有現存座號統一修復為兩位數純文字 ("01"~"35")
        var seatRange = sheet.getRange(2, 3, numRows, 1);
        var seatVals = seatRange.getValues();
        for (var sIdx = 0; sIdx < seatVals.length; sIdx++) {
          var sNum = parseInt(seatVals[sIdx][0], 10);
          if (!isNaN(sNum) && sNum > 0) {
            seatVals[sIdx][0] = "'" + String(sNum).padStart(2, '0');
          }
        }
        seatRange.setValues(seatVals);

        var dataRange = sheet.getRange(2, 1, numRows, totalSortCols);
        dataRange.sort([
          { column: 2, ascending: true },
          { column: 3, ascending: true }
        ]);
      }
      formatWeekSheet(sheet);
    } catch (sortErr) {
      console.warn("排序或美化提醒: " + sortErr);
    }

    return ContentService.createTextOutput(JSON.stringify({
      status: "success",
      message: resultMessage
    })).setMimeType(ContentService.MimeType.JSON);

  } catch (error) {
    return ContentService.createTextOutput(JSON.stringify({
      status: "error",
      message: error.toString()
    })).setMimeType(ContentService.MimeType.JSON);
  }
}

/**
 * ==========================================================================
 * ⚡ 【整合版 1】11-13整合：分段補寫 Upsert 非空白合併 ＋ 20 欄展開 ＋ 自動重算初評分
 * 規則：
 * 1. 同時相容讀取 data.answers（common.js 標準封包）與 data 外層欄位。
 * 2. 依「班級 + 座號」搜尋既有列：
 *    - 若找到同班級 + 同座號，且「姓名相同」或「本次未填姓名」或「原列未填姓名」→ 進行非空白合併！
 *    - 若找到同班級 + 同座號，但兩邊皆有真實姓名且「姓名不同」→ 絕不覆蓋原同學，另存新列！
 * 3. 本次空白欄位一律保留既有內容，合併後自動重算 q1CharCount、podcastScript、answers JSON 與完成度初評分！
 * ==========================================================================
 */
function upsertSprintMergedRow(sheet, data, targetClass, targetSeat, displaySeat, targetName, timestampNow) {
  var ansObj = {};
  if (data.answers) {
    try {
      ansObj = (typeof data.answers === 'string') ? JSON.parse(data.answers) : data.answers;
    } catch (e) {
      ansObj = {};
    }
  }
  function pick(key, altKey) {
    var v = (ansObj && ansObj[key] !== undefined && String(ansObj[key]).trim() !== '') ? ansObj[key]
          : (altKey && ansObj && ansObj[altKey] !== undefined && String(ansObj[altKey]).trim() !== '') ? ansObj[altKey]
          : (data[key] !== undefined && String(data[key]).trim() !== '') ? data[key]
          : (altKey && data[altKey] !== undefined && String(data[altKey]).trim() !== '') ? data[altKey]
          : '';
    return String(v === null || v === undefined ? '' : v).trim();
  }

  var incoming = {
    name: targetName,
    group: pick('studentGroup', 'group'),
    bookTitle: pick('bookTitle'),
    bookAuthor: pick('bookAuthor'),
    bookPublisher: pick('bookPublisher'),
    bookIsbn: pick('bookIsbn'),
    bookSr: pick('bookSr'),
    q1: pick('q1'),
    q2: pick('q2'),
    q3: pick('q3'),
    q4: pick('q4'),
    podcastMode: pick('podcastMode')
  };

  var existingRowIndex = -1;
  var existingRow = null;
  var lastRow = sheet.getLastRow();

  if (lastRow > 1) {
    var allRows = sheet.getRange(2, 1, lastRow - 1, 20).getValues();
    for (var r = 0; r < allRows.length; r++) {
      var row = allRows[r];
      var rowClass = String(row[1] || '').trim();
      var rowSeatNum = parseInt(String(row[2] || '').replace(/^'/, ''), 10);
      var rowSeatStr = (!isNaN(rowSeatNum) && rowSeatNum > 0) ? String(rowSeatNum).padStart(2, '0') : String(row[2] || '').replace(/^'/, '').trim();
      var rowName = String(row[3] || '').trim();

      if (rowClass === targetClass && rowSeatStr === targetSeat) {
        // 防誤蓋：若兩邊都有姓名且不同人，跳過不覆蓋（另存新列）
        if (incoming.name !== '' && rowName !== '' && rowName !== incoming.name) {
          continue;
        }
        existingRowIndex = r + 2;
        existingRow = row;
        break;
      }
    }
  }

  function mergeField(newVal, oldVal) {
    var n = String(newVal === null || newVal === undefined ? '' : newVal).trim();
    var o = String(oldVal === null || oldVal === undefined ? '' : oldVal).trim();
    return n !== '' ? n : o;
  }

  var oldAns = {};
  if (existingRow && existingRow[7]) {
    try {
      oldAns = (typeof existingRow[7] === 'string') ? JSON.parse(existingRow[7]) : existingRow[7];
    } catch (e) {
      oldAns = {};
    }
  }

  var merged = {
    studentClass: targetClass,
    studentSeat: targetSeat,
    studentName: mergeField(incoming.name, existingRow ? existingRow[3] : ''),
    studentGroup: mergeField(incoming.group, existingRow ? existingRow[4] : ''),
    bookTitle: mergeField(incoming.bookTitle, existingRow ? (existingRow[8] || oldAns.bookTitle) : ''),
    bookAuthor: mergeField(incoming.bookAuthor, existingRow ? (existingRow[9] || oldAns.bookAuthor) : ''),
    bookPublisher: mergeField(incoming.bookPublisher, existingRow ? (existingRow[10] || oldAns.bookPublisher) : ''),
    bookIsbn: mergeField(incoming.bookIsbn, existingRow ? (String(existingRow[11] || '').replace(/^'/, '') || oldAns.bookIsbn) : ''),
    bookSr: mergeField(incoming.bookSr, existingRow ? (existingRow[12] || oldAns.bookSr) : ''),
    q1: mergeField(incoming.q1, existingRow ? (existingRow[13] || oldAns.q1) : ''),
    q2: mergeField(incoming.q2, existingRow ? (existingRow[14] || oldAns.q2) : ''),
    q3: mergeField(incoming.q3, existingRow ? (existingRow[15] || oldAns.q3) : ''),
    q4: mergeField(incoming.q4, existingRow ? (existingRow[16] || oldAns.q4) : ''),
    podcastMode: mergeField(incoming.podcastMode, existingRow ? (existingRow[17] || oldAns.podcastMode) : 'NotebookLM AI 雙人 Podcast')
  };

  var q1CharCount = merged.q1.replace(/\s+/g, '').length;
  var podcastScript = [
    '【共讀書籍】《' + (merged.bookTitle || '尚未填寫書名') + '》（作者：' + (merged.bookAuthor || '未填') + '／出版社：' + (merged.bookPublisher || '未填') + '）',
    '【內容摘要】' + merged.q1,
    '【推薦原因與感受】' + merged.q2,
    '【生活對照與推論】' + merged.q3,
    '【想問作者的問題】' + merged.q4,
    '',
    '---',
    '【貼進 NotebookLM 語音摘要「自訂 (Customize)」的專用指令】',
    '請用「台灣繁體中文口語」錄製一段活潑、適合國中生聽的雙人對談好書 Podcast。請嚴格控制在 90 秒～2 分鐘內俐落收尾（不要講太長），開場快速介紹這本書，接著分享生活中的對照與反思，並重點討論我們「想問作者的問題」！'
  ].join('\n');

  merged.q1CharCount = String(q1CharCount);
  merged.podcastScript = podcastScript;

  var evalResult = evaluateMergedSprintRecord(merged);
  var isbnCell = merged.bookIsbn ? ("'" + merged.bookIsbn.replace(/^'/, '')) : '';

  var fullRow = [
    timestampNow,
    merged.studentClass,
    displaySeat,
    merged.studentName,
    merged.studentGroup,
    evalResult.total,
    evalResult.breakdown.join('； '),
    JSON.stringify(merged),
    merged.bookTitle,
    merged.bookAuthor,
    merged.bookPublisher,
    isbnCell,
    merged.bookSr,
    merged.q1,
    merged.q2,
    merged.q3,
    merged.q4,
    merged.podcastMode,
    q1CharCount,
    podcastScript
  ];

  if (existingRowIndex > 0) {
    sheet.getRange(existingRowIndex, 1, 1, 20).setValues([fullRow]);
    return { status: 'merged', row: existingRowIndex, message: '已自動合併先前填寫內容並重新計算完成度初評分！' };
  } else {
    sheet.appendRow(fullRow);
    return { status: 'appended', message: '已新增一筆整合學習單紀錄！' };
  }
}

function gasCheckIsNonsense(rawText) {
  if (!rawText) return false;
  var text = String(rawText).trim();
  if (text.length === 0) return false;
  if (/(.)\1{2,}/.test(text)) return true;
  var list = [
    '不知道', '隨便', '沒意見', '看手機', '猜誰', '去玩', '笑死', '無言',
    '不知道寫啥', '不知寫啥', '哈哈', '啦啦', '喔喔', '誒誒', '欸欸',
    '可可去誒', '給給高', '隨便寫', '隨便填', '不想寫', '跳過', '無聊',
    '快去誒', '看誒給給', '猜猜看', '我是誰', '沒有', '沒想法', '不知道啦'
  ];
  for (var i = 0; i < list.length; i++) {
    if (text.indexOf(list[i]) !== -1) return true;
  }
  return false;
}

function evaluateMergedSprintRecord(m) {
  var baseScore = 78;
  var bonus = 0;
  var penalty = 0;
  var excellentCount = 0;
  var breakdown = ['🎯 完成度初評基準分 (78分)'];
  var hasBlank = function(s) { return /＿{2,}|_{2,}/.test(String(s || '')); };
  var countNonSpace = function(s) { return String(s || '').replace(/\s+/g, '').length; };

  var missingBoxes = [];
  if (!m.q1) missingBoxes.push('第1格');
  if (!m.q2) missingBoxes.push('第2格');
  if (!m.q3) missingBoxes.push('第3格');
  if (!m.q4) missingBoxes.push('第4格');

  // 書目
  if (gasCheckIsNonsense(m.bookTitle)) {
    penalty += 10;
    breakdown.push('🚨 書名偵測到敷衍/無意義文字 (-10分)');
  } else if (!m.bookTitle) {
    penalty += 5;
    breakdown.push('⚠️ 書名尚未填寫 (-5分)');
  } else if (m.bookAuthor || m.bookPublisher) {
    bonus += 2;
    excellentCount++;
    breakdown.push('✅ 書目資訊完整 (+2分)');
  } else {
    bonus += 1.5;
    breakdown.push('📘 已填書名 (+1.5分)');
  }

  // q1
  var q1Len = countNonSpace(m.q1);
  if (!m.q1) {
    penalty += 5;
    breakdown.push('⏳ 第1格（摘要）尚待補寫 (-5分)');
  } else if (gasCheckIsNonsense(m.q1)) {
    penalty += 10;
    breakdown.push('🚨 第1格偵測到敷衍文字 (-10分)');
  } else if (hasBlank(m.q1)) {
    penalty += 5;
    breakdown.push('🚨 第1格仍有引導底線未改寫 (-5分)');
  } else if (q1Len >= 50 && q1Len <= 115) {
    bonus += 4.5;
    excellentCount++;
    breakdown.push('✅ 第1格摘要字數達標（' + q1Len + '字）(+4.5分)');
  } else if (q1Len >= 30) {
    bonus += 2.5;
    breakdown.push('⚠️ 第1格摘要 ' + q1Len + ' 字（建議50-100字）(+2.5分)');
  } else {
    bonus += 0.5;
    breakdown.push('⚠️ 第1格摘要僅 ' + q1Len + ' 字 (+0.5分)');
  }

  // q2
  var q2Len = countNonSpace(m.q2);
  var q2Re = /就像|彷彿|難道|不但|而且|一邊|另一邊|推薦|心疼|震撼|感動|反思|深刻|因為|好書|覺得|發現/;
  if (!m.q2) {
    penalty += 5;
    breakdown.push('⏳ 第2格（推薦與修辭）尚待補寫 (-5分)');
  } else if (gasCheckIsNonsense(m.q2)) {
    penalty += 10;
    breakdown.push('🚨 第2格偵測到敷衍文字 (-10分)');
  } else if (hasBlank(m.q2)) {
    penalty += 5;
    breakdown.push('🚨 第2格仍有引導底線未改寫 (-5分)');
  } else if (q2Len >= 25 && q2Re.test(m.q2)) {
    bonus += 4.5;
    excellentCount++;
    breakdown.push('✅ 第2格字數充足且含修辭感受 (+4.5分)');
  } else if (q2Len >= 15) {
    bonus += 2.5;
    breakdown.push('💡 第2格可再補充具體修辭感受 (+2.5分)');
  } else {
    bonus += 1;
    breakdown.push('⚠️ 第2格內容偏短 (+1分)');
  }

  // q3
  var q3Len = countNonSpace(m.q3);
  var q3Re = /生活|日常|學校|校園|家|習慣|未來|推測|推論|如果|改變|改善|行動|試著|開始|自己|環境|自然/;
  if (!m.q3) {
    penalty += 5;
    breakdown.push('⏳ 第3格（生活推論）尚待補寫 (-5分)');
  } else if (gasCheckIsNonsense(m.q3)) {
    penalty += 10;
    breakdown.push('🚨 第3格偵測到敷衍文字 (-10分)');
  } else if (hasBlank(m.q3)) {
    penalty += 5;
    breakdown.push('🚨 第3格仍有引導底線未改寫 (-5分)');
  } else if (q3Len >= 25 && q3Re.test(m.q3)) {
    bonus += 4.5;
    excellentCount++;
    breakdown.push('✅ 第3格連結自身經驗且推論具體 (+4.5分)');
  } else if (q3Len >= 15) {
    bonus += 2.5;
    breakdown.push('💡 第3格可再補充生活例子 (+2.5分)');
  } else {
    bonus += 1;
    breakdown.push('⚠️ 第3格內容偏短 (+1分)');
  }

  // q4
  var q4Len = countNonSpace(m.q4);
  var q4Re = /？|\?|請問|為什麼|如何|怎麼|會不會|能不能|如果|作者|您|未來|解決|改善/;
  if (!m.q4) {
    penalty += 5;
    breakdown.push('⏳ 第4格（問作者問題）尚待補寫 (-5分)');
  } else if (gasCheckIsNonsense(m.q4)) {
    penalty += 10;
    breakdown.push('🚨 第4格偵測到敷衍文字 (-10分)');
  } else if (hasBlank(m.q4)) {
    penalty += 5;
    breakdown.push('🚨 第4格仍有引導底線未改寫 (-5分)');
  } else if (q4Len >= 15 && q4Re.test(m.q4)) {
    bonus += 3.5;
    excellentCount++;
    breakdown.push('✅ 第4格提問具體完整 (+3.5分)');
  } else if (q4Len >= 8) {
    bonus += 2;
    breakdown.push('💡 第4格建議提問更具體 (+2分)');
  } else {
    bonus += 1;
    breakdown.push('⚠️ 第4格問題太簡短 (+1分)');
  }

  var rawScore = Math.round(baseScore + bonus - penalty);
  if (rawScore > 94 && (excellentCount < 5 || penalty > 0 || missingBoxes.length > 0)) {
    rawScore = 93;
    breakdown.push('📌 (需五項皆達完整標準且零扣分，初評方可超過 94 分)');
  }
  var finalScore = Math.max(60, Math.min(100, rawScore));
  return { total: finalScore, breakdown: breakdown };
}

/**
 * ==========================================================================
 * ✨ 美化專案工作表：100% 復刻第 3 週的高雅綠 (Forest Emerald) 樣式（動態支援 8 欄 / 20 欄）
 * ==========================================================================
 */
function formatWeekSheet(sheet) {
  if (!sheet) return;

  var lastRow = Math.max(sheet.getLastRow(), 2);
  var lastCol = Math.max(sheet.getLastColumn(), 8);

  // 1. 凍結首列與表頭高度
  sheet.setFrozenRows(1);
  sheet.setRowHeight(1, 38);

  // 2. 表頭文字與顏色 (高雅深祖母綠 #065F46)
  var headerRange = sheet.getRange(1, 1, 1, lastCol);
  headerRange
    .setBackground("#065F46")
    .setFontColor("#FFFFFF")
    .setFontWeight("bold")
    .setFontSize(11)
    .setVerticalAlignment("middle");

  // 3. 欄位寬度最佳化
  sheet.setColumnWidth(1, 165); // 時間戳記
  sheet.setColumnWidth(2, 75);  // 班級
  sheet.setColumnWidth(3, 65);  // 座號
  sheet.setColumnWidth(4, 95);  // 姓名
  sheet.setColumnWidth(5, 105); // 組別
  sheet.setColumnWidth(6, 115); // 系統初評分數
  sheet.setColumnWidth(7, 360); // 評分明細
  sheet.setColumnWidth(8, 140); // 作答詳情 (JSON)

  // 4. 資料列對齊與高度
  if (lastRow > 1) {
    var dataRange = sheet.getRange(2, 1, lastRow - 1, lastCol);
    dataRange.setVerticalAlignment("middle").setFontSize(10);

    // 各欄對齊
    sheet.getRange(2, 1, lastRow - 1, 1).setHorizontalAlignment("center"); // 時間
    sheet.getRange(2, 2, lastRow - 1, 1).setHorizontalAlignment("center"); // 班級
    sheet.getRange(2, 3, lastRow - 1, 1).setHorizontalAlignment("center").setNumberFormat("@"); // 座號純文字
    sheet.getRange(2, 4, lastRow - 1, 1).setHorizontalAlignment("center").setFontWeight("bold"); // 姓名
    sheet.getRange(2, 5, lastRow - 1, 1).setHorizontalAlignment("center"); // 組別
    sheet.getRange(2, 6, lastRow - 1, 1).setHorizontalAlignment("center").setFontWeight("bold"); // 初評分數
    sheet.getRange(2, 7, lastRow - 1, 1).setHorizontalAlignment("left");   // 評分明細
    sheet.getRange(2, 8, lastRow - 1, 1).setHorizontalAlignment("left");   // 作答詳情

    // 設定資料列高度
    for (var r = 2; r <= Math.min(lastRow, 50); r++) {
      sheet.setRowHeight(r, 30);
    }

    // 5. 組別下拉選單晶片 (Data Validation)
    try {
      var groupList = ["第 1 組", "第 2 組", "第 3 組", "第 4 組", "第 5 組", "第 6 組", "第 7 組", "第 8 組", "手動補登"];
      var rule = SpreadsheetApp.newDataValidation()
        .requireValueInList(groupList, true)
        .setAllowInvalid(true)
        .build();
      sheet.getRange(2, 5, lastRow - 1, 1).setDataValidation(rule);
    } catch (ruleErr) {}
  }

  // 6. 套用交替色彩 (Zebra Striping: 白底 / 淡薄荷綠 #F0FDF4)
  try {
    var bandings = sheet.getBandings();
    for (var b = 0; b < bandings.length; b++) {
      bandings[b].remove();
    }
    var fullRange = sheet.getRange(1, 1, Math.max(lastRow, 50), lastCol);
    fullRange.applyRowBanding()
      .setHeaderRowColor("#065F46")
      .setFirstRowColor("#FFFFFF")
      .setSecondRowColor("#F0FDF4");
  } catch (bandErr) {}
}

/**
 * 美化出缺席紀錄表
 */
function formatAttendanceSheet(sheet) {
  if (!sheet) return;
  sheet.setFrozenRows(1);
  sheet.setRowHeight(1, 38);
  var header = sheet.getRange(1, 1, 1, 7);
  header.setBackground("#064E3B").setFontColor("#FFFFFF").setFontWeight("bold").setVerticalAlignment("middle");
  sheet.setColumnWidth(1, 165);
  sheet.setColumnWidth(2, 75);
  sheet.setColumnWidth(3, 75);
  sheet.setColumnWidth(4, 110);
  sheet.setColumnWidth(5, 180);
  sheet.setColumnWidth(6, 220);
  sheet.setColumnWidth(7, 150);
}

/**
 * ==========================================================================
 * 🚀 一鍵美化全試算表所有週次工作表 (點擊上方選單即可自動執行！)
 * ==========================================================================
 */
function formatAllSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets();
  var count = 0;

  for (var i = 0; i < sheets.length; i++) {
    var s = sheets[i];
    var name = s.getName();
    if (name.indexOf("作答紀錄") !== -1) {
      // 依班級與座號排序（修復座號為 01~35 格式）
      if (s.getLastRow() > 2) {
        try {
          var nRows = s.getLastRow() - 1;
          var sCols = Math.max(s.getLastColumn(), 8);
          var sRange = s.getRange(2, 3, nRows, 1);
          var sVals = sRange.getValues();
          for (var k = 0; k < sVals.length; k++) {
            var valNum = parseInt(sVals[k][0], 10);
            if (!isNaN(valNum) && valNum > 0) {
              sVals[k][0] = "'" + String(valNum).padStart(2, '0');
            }
          }
          sRange.setValues(sVals);

          s.getRange(2, 1, nRows, sCols).sort([
            { column: 2, ascending: true },
            { column: 3, ascending: true }
          ]);
        } catch(e) {}
      }
      formatWeekSheet(s);
      count++;
    } else if (name === "出缺席紀錄") {
      formatAttendanceSheet(s);
    }
  }

  try {
    SpreadsheetApp.getActiveSpreadsheet().toast("已成功套用第 3 週樣式美化 " + count + " 個作答紀錄表！", "✨ 美化完成", 5);
  } catch(e) {}
}

/**
 * 伺服器端資料去重與錯位修正：確保同班級同姓名只有最新座號，同座號只有最新學生
 */
function deduplicateRecordsList(records) {
  if (!Array.isArray(records) || records.length === 0) return [];

  var valid = records.filter(function(r) {
    if (!r || typeof r !== 'object') return false;
    var s = parseInt(r.studentSeat, 10);
    return !isNaN(s) && s >= 1 && s <= 35;
  });

  var enriched = valid.map(function(r) {
    var seat = String(r.studentSeat).padStart(2, '0');
    try {
      var parsed = typeof r.answers === 'string' ? JSON.parse(r.answers) : r.answers;
      if (parsed && parsed.studentSeat) {
        var innerSeat = parseInt(parsed.studentSeat, 10);
        if (!isNaN(innerSeat) && innerSeat >= 1 && innerSeat <= 35) {
          seat = String(innerSeat).padStart(2, '0');
        }
      }
    } catch (e) {}

    var timeMs = 0;
    if (r.timestamp) {
      timeMs = Date.parse(r.timestamp) || 0;
      if (timeMs === 0) {
        var cleaned = String(r.timestamp).replace('上午', 'AM ').replace('下午', 'PM ');
        timeMs = Date.parse(cleaned) || 0;
      }
    }

    return {
      raw: r,
      cls: String(r.studentClass || '').trim(),
      seat: seat,
      name: String(r.studentName || '').trim(),
      timeMs: timeMs
    };
  });

  enriched.sort(function(a, b) { return a.timeMs - b.timeMs; });

  // 🛡️ 伺服器端資料保全原則：
  // 1. 同一位學生 (同班同姓名) 重複提交時，保留最新一次的作答紀錄
  // 2. 若不同學生填寫了相同座號 (誤劃衝突)：絕對不剔除任何一人，兩人均完整保留並傳回！
  var studentLatest = {};
  enriched.forEach(function(rec) {
    if (rec.name) {
      studentLatest[rec.cls + '_' + rec.name] = rec;
    } else {
      studentLatest['anon_' + rec.cls + '_' + rec.seat + '_' + rec.timeMs] = rec;
    }
  });

  var res = Object.keys(studentLatest).map(function(k) {
    var item = studentLatest[k];
    var r = item.raw;
    r.studentSeat = item.seat;
    return r;
  });

  res.sort(function(a, b) {
    var sa = parseInt(a.studentSeat, 10);
    var sb = parseInt(b.studentSeat, 10);
    if (sa !== sb) return sa - sb;
    return (a.timeMs || 0) - (b.timeMs || 0);
  });

  return res;
}

/**
 * ==========================================================================
 * 🧹 一鍵清除與修復全試算表重複錯位紀錄 (Google Sheets 專用管理維護工具)
 * 自動掃描所有「第X週作答紀錄」工作表：
 * 1. 僅清理「同班級同姓名」的重複洗板歷史舊稿，保留最新有效成績
 * 2. 嚴格保全：若有多位不同學生誤劃同座號，絕對 100% 完整保留各自列，供教師核對姓名
 * 3. 依班級、座號 ('01~'35) 自動美化與排序！
 * ==========================================================================
 */
function cleanAllSheetsDuplicates() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets();
  var totalCleanedCount = 0;
  var sheetsFixedCount = 0;

  for (var i = 0; i < sheets.length; i++) {
    var s = sheets[i];
    var name = s.getName();
    if (name.indexOf("作答紀錄") !== -1 && s.getLastRow() > 1) {
      var lastRow = s.getLastRow();
      var totalCols = Math.max(s.getLastColumn(), 8);
      var dataRange = s.getRange(2, 1, lastRow - 1, totalCols);
      var rawRows = dataRange.getValues();

      if (rawRows.length === 0) continue;

      var parsedRecords = [];
      for (var rIdx = 0; rIdx < rawRows.length; rIdx++) {
        var r = rawRows[rIdx];
        var cls = String(r[1] || "").trim();
        var rawSeatNum = parseInt(r[2], 10);
        var seatStr = (!isNaN(rawSeatNum) && rawSeatNum > 0) ? String(rawSeatNum).padStart(2, '0') : String(r[2] || "").trim();
        var studentName = String(r[3] || "").trim();

        // 檢查答案 JSON 中是否有修正後的座號
        try {
          var ansObj = typeof r[7] === 'string' ? JSON.parse(r[7]) : r[7];
          if (ansObj && ansObj.studentSeat) {
            var innerSeatNum = parseInt(ansObj.studentSeat, 10);
            if (!isNaN(innerSeatNum) && innerSeatNum > 0 && innerSeatNum <= 35) {
              seatStr = String(innerSeatNum).padStart(2, '0');
            }
          }
        } catch (e) {}

        var timeMs = 0;
        if (r[0]) {
          timeMs = Date.parse(r[0]) || 0;
          if (timeMs === 0) {
            var cleanedTimeStr = String(r[0]).replace('上午', 'AM ').replace('下午', 'PM ');
            timeMs = Date.parse(cleanedTimeStr) || 0;
          }
        }

        parsedRecords.push({
          raw: r,
          cls: cls,
          seat: seatStr,
          name: studentName,
          timeMs: timeMs || rIdx
        });
      }

      // 依時間舊到新排序
      parsedRecords.sort(function(a, b) { return a.timeMs - b.timeMs; });

      // 🛡️ 安全去重核心：只清理同班級「同一姓名」的多次提交舊列，絕不刪除任何不同姓名的學生！
      var studentLatest = {};
      parsedRecords.forEach(function(rec) {
        if (rec.name) {
          studentLatest[rec.cls + '_' + rec.name] = rec;
        } else {
          studentLatest['anon_' + rec.cls + '_' + rec.seat + '_' + rec.timeMs] = rec;
        }
      });

      // 輸出排序後乾淨資料 (同座號有不同學生時，並列呈現供教師判別)
      var cleanList = Object.keys(studentLatest).map(function(k) { return studentLatest[k]; });
      cleanList.sort(function(a, b) {
        if (a.cls !== b.cls) return a.cls.localeCompare(b.cls);
        var sa = parseInt(a.seat, 10);
        var sb = parseInt(b.seat, 10);
        if (sa !== sb) return sa - sb;
        return a.timeMs - b.timeMs;
      });

      var rowsDiff = rawRows.length - cleanList.length;
      if (rowsDiff > 0 || cleanList.length > 0) {
        // 清除原有資料區域
        s.getRange(2, 1, lastRow - 1, totalCols).clearContent();

        // 重新填入去重後的純淨資料
        var newValues = cleanList.map(function(item) {
          var rowCopy = item.raw.slice();
          rowCopy[2] = "'" + item.seat; // 保留 '01 前導 0
          return rowCopy;
        });

        if (newValues.length > 0) {
          s.getRange(2, 1, newValues.length, totalCols).setValues(newValues);
        }

        formatWeekSheet(s);
        if (rowsDiff > 0) {
          totalCleanedCount += rowsDiff;
          sheetsFixedCount++;
        }
      }
    }
  }

  try {
    SpreadsheetApp.getActiveSpreadsheet().toast(
      "已完成全試算表深度去重檢核！共修復清理 " + totalCleanedCount + " 筆重複/幽靈錯位紀錄，涵蓋 " + sheetsFixedCount + " 個工作表。",
      "🧹 清理與修復成功",
      8
    );
  } catch (e) {}
}

/**
 * 試算表開啟時自動掛載自訂選單
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('🌱 行動方程式工具')
    .addItem('✨ 一鍵美化所有工作表 (套用第3週樣式)', 'formatAllSheets')
    .addItem('🧹 一鍵清理與修復重複錯位紀錄 (去重修復)', 'cleanAllSheetsDuplicates')
    .addToUi();
}
