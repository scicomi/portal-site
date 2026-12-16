/**
 * SciComi Site - 共通ロジック
 *
 * 全ページで読み込まれる（config.js の後に読み込む前提）:
 *   - 共通ユーティリティ（escapeHtml / 日付ヘルパー）
 *   - パスワード認証モーダル
 *   - ヘッダー＋ナビゲーション描画
 *   - 同期ステータス表示
 *   - トースト通知
 */

// ====== 振り返りフィードバック ユーティリティ ======

// 振り返りの列(実験の Positives / Reflections)は、JSON の配列の文字列。空・配列でない値・読めない値は [] を返す
function parseFeedbackEntries(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim().startsWith('[')) return [];
  try {
    const entries = JSON.parse(raw.trim());
    return Array.isArray(entries) ? entries : [];
  } catch (_) {
    console.error('振り返りの値を JSON として読めませんでした');
    return [];
  }
}

function stringifyFeedbackEntries(entries) {
  if (!entries || entries.length === 0) return '';
  return JSON.stringify(entries);
}

// イベントの振り返り(events の Positives / Reflections)は、1 人 1 件の JSON 配列
// ({ id, text, memberId, name, createdAt })。以前の「1 つの文章」は、名前なしの 1 件として読む。
function parseEventFeedback(raw) {
  if (Array.isArray(raw)) return raw;
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return [];
  if (s.startsWith('[')) {
    try {
      const entries = JSON.parse(s);
      if (Array.isArray(entries)) return entries;
    } catch (_) { /* 「[」で始まる普通の文章。下で 1 件として扱う */ }
  }
  return [{ id: 'fb_legacy', text: s, memberId: '', name: '' }];
}

// 振り返りの本文だけを「・」付きの行にして返す(AI への入力などの、文章が欲しいとき用)
function eventFeedbackText(raw) {
  return parseEventFeedback(raw).map(e => '・' + String(e.text || '').trim()).filter(s => s.length > 1).join('\n');
}

function getFiscalYear(dateStr) {
  if (!dateStr) return null;
  const parts = dateStr.split('-').map(Number);
  if (parts.length < 2) return null;
  return parts[1] >= 4 ? parts[0] : parts[0] - 1;
}

function genFeedbackId() {
  return 'fb_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
}

// 年度は 4 月始まり。「今」は日本時間で数える(下の jstParts)
function currentFiscalYear() {
  const p = jstParts();
  return p.m >= 4 ? p.y : p.y - 1;
}

// ====== 共通ユーティリティ ======

function escapeHtml(s) {
  if (s === null || s === undefined) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(s) {
  return escapeHtml(s);
}

// ---- data-* によるイベント委譲（XSS 対策: onclick 属性に ID・URL 等のユーザーデータを埋め込まない） ----
// 使い方: 描画側は data-action="名前" data-id="…"（値は escapeAttr）を持たせ、ページ側は
//   registerActions({ 名前: (el, ev) => … }) で登録する。click は [data-action]、change は [data-change-action]。
// 名前はページをまたいで共有されるため、領域名の接頭辞を付けること（未登録の名前は無視される）。
const _actionHandlers = {};
function registerActions(map) { Object.assign(_actionHandlers, map); }
function _dispatchAction(attr, e) {
  const el = e.target.closest && e.target.closest('[' + attr + ']');
  if (!el) return;
  const fn = _actionHandlers[el.getAttribute(attr)];
  if (fn) fn(el, e);
}
document.addEventListener('click', e => _dispatchAction('data-action', e));
document.addEventListener('change', e => _dispatchAction('data-change-action', e));
// 画像の読み込み失敗時のフォールバック: <img data-fallback="検証済みURL"> を1回だけ差し替える（onerror 属性の代替）。
// error は bubble しないので capture で拾う。fallback は描画側で safeHttpUrl を通すこと。
document.addEventListener('error', e => {
  const img = e.target;
  if (!img || img.tagName !== 'IMG' || !img.dataset.fallback || img.dataset.fbDone) return;
  img.dataset.fbDone = '1';
  img.src = img.dataset.fallback;
}, true);

// 年度ごとの折りたたみ見出し（<button class="fy-header" data-action="fy-toggle">）の開閉。
// 直後の兄弟要素（.fy-body）の表示を切り替える。experiment-detail.js の振り返りと event-detail.js の振り返りで共用。
function toggleFyGroup(btn) {
  const open = btn.classList.toggle('open');
  btn.setAttribute('aria-expanded', String(open));
  btn.nextElementSibling.classList.toggle('hidden');
  const caret = btn.querySelector('.fy-toggle');
  if (caret) caret.innerHTML = open ? '&#9660;' : '&#9654;';
}
registerActions({ 'fy-toggle': el => toggleFyGroup(el) });

function toISODate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseISODate(str) {
  if (!str) return null;
  const parts = String(str).split('-');
  if (parts.length < 3) return new Date(str);
  return new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]), 12, 0, 0);
}

// ====== 日本時間(JST)で「今」を数える ======
// 「今日」「年度」「出欠の締切」は、端末のタイムゾーンではなく日本時間で判定する。サーバー(締切・通知)が日本時間なので、
// 留学中など海外から操作しても、画面とサーバーで日付がずれないようにするため。
// 「2026-10-03」のような日付そのものはタイムゾーンを持たないので、他の日付計算(parseISODate など)はそのままでよい。
const _jstFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

// ms(省略時は現在)の、日本時間での年月日時分秒
function jstParts(ms) {
  const o = {};
  _jstFormat.formatToParts(new Date(ms === undefined ? Date.now() : ms)).forEach(p => { o[p.type] = p.value; });
  return { y: +o.year, m: +o.month, d: +o.day, hh: +o.hour, mm: +o.minute, ss: +o.second };
}

function todayISO() {
  const p = jstParts();
  return p.y + '-' + String(p.m).padStart(2, '0') + '-' + String(p.d).padStart(2, '0');
}

// 日本時間の「いま」の年月日時分秒を、端末のローカル時刻の Date にしたもの(FullCalendar の「今日」など、Date を求めるものに渡す)
function jstNowAsLocalDate() {
  const p = jstParts();
  return new Date(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss);
}

// ISO 日付（YYYY-MM-DD）に n 日（負も可）を足した ISO 日付。iso 省略時は今日（日本時間）から数える。
function addDaysISO(iso, n) {
  const d = parseISODate(iso || todayISO());
  d.setDate(d.getDate() + n);
  return toISODate(d);
}

// 時刻を "HH:MM" に整形する。Date 1 つ、または (時, 分) の数値 2 つを受ける。
function formatTimeHM(dateOrHour, minute) {
  const h = dateOrHour instanceof Date ? dateOrHour.getHours() : dateOrHour;
  const m = dateOrHour instanceof Date ? dateOrHour.getMinutes() : minute;
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

function dayOfWeekJP(str) {
  const d = parseISODate(str);
  if (!d) return '';
  return ['日', '月', '火', '水', '木', '金', '土'][d.getDay()];
}

function shortDate(str) {
  const parts = String(str || '').split('-');
  if (parts.length < 3) return str || '';
  const md = `${parseInt(parts[1])}/${parseInt(parts[2])}`;
  const dow = dayOfWeekJP(str);
  return dow ? `${md}(${dow})` : md;
}

// 複数日の終了日を「11-03(火)」の形にする(開始日と同じ年は年を省く。年をまたぐときだけ年を付ける)
function formatDateRangeEnd(start, end) {
  const e = String(end || '');
  const md = e.split('-').slice(1).join('-');
  if (!md) return e;
  const dow = dayOfWeekJP(e);
  const sameYear = String(start || '').slice(0, 4) === e.slice(0, 4);
  return (sameYear ? '' : e.slice(0, 4) + '-') + md + (dow ? `(${dow})` : '');
}

// 予定一覧の日付列。showYear が false(今後の予定)なら年を出さない。複数日は「11-01 (日)〜 11-03(火)」
function eventDateCellHtml(ev, showYear) {
  const s = String(ev.Date || '');
  const md = s.split('-').slice(1).join('-');
  const year = s.slice(0, 4);
  const range = ev.DateEnd && ev.DateEnd !== ev.Date ? `〜 ${escapeHtml(formatDateRangeEnd(ev.Date, ev.DateEnd))}` : '';
  const dow = dayOfWeekJP(s);
  return (showYear && md ? `<span class="ev-date-year">${escapeHtml(year)}</span><br>` : '')
    + `<span class="ev-date-md">${escapeHtml(md || s)}</span> <span class="text-muted">${dow ? `(${dow})` : ''}${range ? ' ' + range : ''}</span>`;
}

function genId(prefix) {
  return prefix + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
}

// JSON 配列を文字列から取り出す。空・不正な JSON・配列以外は [] を返す（Photos / Videos など JSON 列用）。
function parseJsonArray(str) {
  if (Array.isArray(str)) return str;
  if (!str) return [];
  try {
    const v = JSON.parse(str);
    return Array.isArray(v) ? v : [];
  } catch (_) {
    return [];
  }
}

// 実験レコードの写真一覧（Photos 列）
function getPhotos(exp) {
  return parseJsonArray(exp && exp.Photos);
}

// 削除の確認画面に出す共通の説明（削除したものはゴミ箱に入り、期限までは誰でも戻せる）
const TRASH_KEEP_NOTE = 'ゴミ箱に移動します。期限（初期設定は7日）までは、「ゴミ箱」から元に戻せます。';

// 保存がサーバーで競合（conflict）として拒否されたか。このときサーバーは何も保存していない。
// タイムアウト・通信断などそれ以外の失敗では、サーバー側で保存済みの可能性が残る。
function isConflictError(e) {
  return String(e && e.message).includes('conflict');
}

// 保存しなかった（どの記録にも載っていない）アップロード済みファイルの実体を、保存領域（R2）から消す。
// 記録から外したファイルには使わない（そちらはサーバーがゴミ箱へ移し、期限が来たら消す）。
// 管理者でも、無条件に消す deleteFile ではなく discardUpload を使う（サーバーが、どの記録・ゴミ箱からも
// 参照されていないことを確かめてから消す。参照されていたら消さないが、失敗には数えない）。
// 失敗したときは、握りつぶさずトーストとコンソールに残す。全件で失敗しなければ true。
async function deleteStoredFiles(driveIds) {
  const ids = (driveIds || []).filter(Boolean);
  if (ids.length === 0) return true;
  let failed = 0;
  await Promise.all(ids.map(id => api.discardUpload(id).catch(err => {
    failed++;
    console.warn('ファイル実体を削除できませんでした:', id, err && err.message);
  })));
  if (failed > 0) {
    toast(`保存しなかったファイル ${failed} 件を保存領域から削除できませんでした`, 'error', 6000);
  }
  return failed === 0;
}

// ---- 一覧の 1 件を楽観更新し、失敗したらその 1 件だけを戻す ----
// getList() が返す配列で item と同じ ID の要素を item に差し替える（無ければ追加。opts.prepend なら先頭）。
// 戻り値の rollback() は、その 1 件だけを保存前のオブジェクトへ戻す（新規なら取り除く）。
// 一覧全体を保存前のコピーで置き換えないのは、その間に成功した別の保存や再読込の結果まで消さないため。
// 戻す時点で、その要素が再読込や後続の保存で別のオブジェクトに置き換わっていたら、そちら（より新しい状態）を残して false を返す。
// getList は関数で受け取る（再読込で配列ごと差し替わるページがあるため）。
function applyOptimisticItem(getList, item, opts) {
  const list = getList();
  const idx = list.findIndex(x => x.ID === item.ID);
  const before = idx >= 0 ? list[idx] : null;
  if (idx >= 0) list[idx] = item;
  else if (opts && opts.prepend) list.unshift(item);
  else list.push(item);
  return {
    rollback() {
      const cur = getList();
      const i = cur.indexOf(item);
      if (i < 0) return false;
      if (before) cur[i] = before; else cur.splice(i, 1);
      return true;
    }
  };
}

// ---- イベント保存の直列化 ----
// 同じイベントに対する保存は、前の保存が終わってから最新の UpdatedAt で次を送る。
// 応答前に次を送ると古い UpdatedAt で conflict になり、「他の人が編集しました」と誤表示されるため。
const _eventSaveChains = {};     // イベントID -> 直近の保存 Promise（末尾）
const _eventPatchQueues = {};    // イベントID -> 未送信の patch ジョブ
const _eventDrainScheduled = {}; // イベントID -> drain 予約済みか
const _ownSavedStamps = new Set(); // 自分の保存で確定した「ID:UpdatedAt」（ウィザードの競合判定用）

// task を、同一イベントの保存の列の末尾で実行する。task の失敗は次の保存を止めない。
function runEventSaveSerial(id, task) {
  const prev = _eventSaveChains[id] || Promise.resolve();
  const next = prev.catch(() => {}).then(task);
  _eventSaveChains[id] = next;
  next.catch(() => {}).then(() => { if (_eventSaveChains[id] === next) delete _eventSaveChains[id]; });
  return next;
}

// 自分の保存で確定した UpdatedAt か（別の人の編集と区別する）
function isOwnSavedStamp(id, updatedAt) {
  return !!updatedAt && _ownSavedStamps.has(id + ':' + updatedAt);
}

function _cloneEventVal(v) {
  return (v !== null && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
}

// イベントの一部の列を更新して保存する（楽観更新 → 直列化した送信 → 失敗時ロールバック）。
//   patch: { 列名: 値 }
//   opts.getEvent(id)            … 画面が持つ「生の」イベントオブジェクトを返す（必須。以降は同じオブジェクトを更新する）
//   opts.onOptimistic(ev)        … 楽観更新の直後に呼ぶ（再描画）
//   opts.onSaved(ev, saved)      … 保存成功時
//   opts.onRollback(ev, err)     … 失敗でロールバックした後（再描画）。err は失敗の原因（isConflictError で判定できる）
//   opts.onConflict()            … 競合時（再読み込み）
//   opts.silentConflict          … true なら競合のトースト・onConflict を出さない（onRollback の err で判定して再試行する用）
//   opts.persist()               … ローカルキャッシュへの書き戻し（更新・ロールバックのたびに呼ぶ）
//   opts.successMessage / successDuration / conflictDuration … トースト
// 応答待ちの間に積まれた patch は 1 回の送信にまとめる。失敗した場合は、そのイベントで未確定の
// patch をすべて元に戻す（確定済みの状態へ戻る）。戻り値は保存できたら true の Promise。
function saveEventPatch(id, patch, opts) {
  opts = opts || {};
  const ev = opts.getEvent && opts.getEvent(id);
  if (!ev) return Promise.resolve(false);

  const prev = {};
  Object.keys(patch).forEach(k => { prev[k] = _cloneEventVal(ev[k]); ev[k] = patch[k]; });

  return new Promise(resolve => {
    const job = { id, patch, prev, opts, resolve, ev };
    (_eventPatchQueues[id] || (_eventPatchQueues[id] = [])).push(job);
    if (opts.persist) opts.persist();
    if (opts.onOptimistic) opts.onOptimistic(ev);
    if (!_eventDrainScheduled[id]) {
      _eventDrainScheduled[id] = true;
      runEventSaveSerial(id, () => _drainEventPatches(id));
    }
  });
}

async function _drainEventPatches(id) {
  _eventDrainScheduled[id] = false;
  const batch = (_eventPatchQueues[id] || []).splice(0);
  if (batch.length === 0) return;
  const opts = batch[0].opts;
  const ev = opts.getEvent(id);
  if (!ev) { batch.forEach(j => j.resolve(false)); return; }
  // 待っている間に画面が再読み込みされ、イベントのオブジェクトが入れ替わっていたら、patch を新しい方へ反映し直す
  batch.forEach(j => { if (j.ev !== ev) Object.assign(ev, j.patch); });

  try {
    // ev には、この batch までの楽観更新がすべて入っている。UpdatedAt は直前の保存で更新済み。
    const saved = await api.save('events', { ...ev, _baseUpdatedAt: ev.UpdatedAt || '' });
    Object.assign(ev, saved);
    if (saved && saved.UpdatedAt) _ownSavedStamps.add(id + ':' + saved.UpdatedAt);
    // 送信中に積まれた patch は、応答で上書きされないよう反映し直す
    (_eventPatchQueues[id] || []).forEach(j => Object.assign(ev, j.patch));
    if (opts.persist) opts.persist();
    batch.forEach(j => {
      if (j.opts.onSaved) j.opts.onSaved(ev, saved);
      if (j.opts.successMessage) toast(j.opts.successMessage, 'success', j.opts.successDuration || 2000);
      j.resolve(true);
    });
  } catch (e) {
    // 未確定の patch（この batch と、送信中に積まれた分）を新しい順に元へ戻す
    const later = (_eventPatchQueues[id] || []).splice(0);
    const all = batch.concat(later);
    for (let i = all.length - 1; i >= 0; i--) {
      Object.keys(all[i].prev).forEach(k => { ev[k] = all[i].prev[k]; });
    }
    if (opts.persist) opts.persist();
    all.forEach(j => { if (j.opts.onRollback) j.opts.onRollback(ev, e); });
    if (isConflictError(e)) {
      // silentConflict: 呼び出し側が最新を読み直して再試行するので、トーストも再読み込みもしない
      if (!opts.silentConflict) {
        toast('他の人がこのイベントを編集しました。最新を読み込みます。', 'error', opts.conflictDuration || 4000);
        if (opts.onConflict) opts.onConflict();
      }
    } else {
      toast('保存失敗: ' + humanizeApiError(e), 'error');
    }
    all.forEach(j => j.resolve(false));
  }
}

// 学籍番号の先頭2文字（例: "1C"）を学年グループとして返す。members.js の学年フィルタと共有。
function gradeOf(m) {
  const id = (m.StudentID || '').trim();
  if (id.length < 2) return '';
  return id.slice(0, 2).toUpperCase();
}

function isGradStudent(m) {
  const id = (m.StudentID || '').trim();
  return id.length >= 5 && (id[4] === 'm' || id[4] === 'M');
}

// 学籍番号の先頭1桁は入学年度の下1桁で、年度ごとに 0→9 でサイクルする。
// 指定年度の下1桁が「最新の入学年」なので、その翌数字（=最も古い在籍学年）から
// 昇順に並ぶキーを返す。例) 2022年度に 8,9,0,1,2 がいる場合はこの順になる。
function studentCycleKey(ch, fiscalYear) {
  const d = parseInt(ch, 10);
  if (isNaN(d)) return 10; // 数字で始まらない・空の番号は学年グループの最後へ
  const newest = fiscalYear % 10;
  return ((d - newest - 1) % 10 + 10) % 10;
}

// メンバー（学生）の並び順。メンバーページと出欠一覧で共通:
//   1) 院生は必ず一番下（役職の有無より優先）
//   2) 役職もちは一番上（CONFIG.MEMBER_ROLES の順 → その他の役職）
//   3) 学籍番号先頭数字の年度サイクル順（上級生 → 新入生）
//   4) 名前順
function sortStudentMembers(list, fiscalYear) {
  const roleOrder = {};
  CONFIG.MEMBER_ROLES.forEach((r, i) => { roleOrder[r.value] = i; });
  return list.slice().sort((a, b) => {
    const ga = isGradStudent(a) ? 1 : 0, gb = isGradStudent(b) ? 1 : 0;
    if (ga !== gb) return ga - gb;
    const ra = memberRoleOf(a), rb = memberRoleOf(b);
    const oa = ra ? (roleOrder[ra] ?? 10) : 99;
    const ob = rb ? (roleOrder[rb] ?? 10) : 99;
    if (oa !== ob) return oa - ob;
    const da = studentCycleKey(((a.StudentID || '').trim())[0], fiscalYear);
    const db = studentCycleKey(((b.StudentID || '').trim())[0], fiscalYear);
    if (da !== db) return da - db;
    return (a.Name || '').localeCompare(b.Name || '', 'ja');
  });
}

// メンバーを学年グループ（1A生・2C生…）ごとにまとめる。出欠・発表者・書類担当などの
// メンバー選択UIで候補を探しやすくするための共通ヘルパー。院生・学籍番号なしは末尾にまとめる。
function groupMembersByGrade(members) {
  const groups = {};
  const grad = [];
  const other = [];
  (members || []).forEach(m => {
    if (isGradStudent(m)) { grad.push(m); return; }
    const g = gradeOf(m);
    if (g && /^\d[A-Z]$/.test(g)) {
      (groups[g] = groups[g] || []).push(m);
    } else {
      other.push(m);
    }
  });
  const sortByName = (a, b) => (a.Name || '').localeCompare(b.Name || '', 'ja');
  const gradeKeys = Object.keys(groups).sort((a, b) => {
    const da = parseInt(a[0], 10), db = parseInt(b[0], 10);
    return da !== db ? da - db : a.localeCompare(b);
  });
  const result = gradeKeys.map(g => ({ label: `${g}生`, members: groups[g].sort(sortByName) }));
  if (grad.length) result.push({ label: '院生', members: grad.sort(sortByName) });
  if (other.length) result.push({ label: 'その他', members: other.sort(sortByName) });
  return result;
}

function formatFileSize(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

// リンク href に使える URL だけを返す（javascript: 等の危険スキームは空にして無害化）。
// escapeAttr は引用符しかエスケープせずスキームを検証しないため、URL は必ずこれを通す。
// アップロード 1 ファイルの上限(MB)。サーバー設定 file_max_mb を applySiteSettings が反映する。
// 取得できていなければ config.js の既定値。
function getFileMaxMB() {
  const n = CONFIG.FILE_UPLOAD && parseInt(CONFIG.FILE_UPLOAD.maxSizeMB, 10);
  return n >= 1 ? n : 50;
}

// 後方互換: スキーム省略の既存データ（例 "docs.google.com/.."）は https:// を補ってリンク可能に保つ。
function safeHttpUrl(u) {
  u = String(u === null || u === undefined ? '' : u).trim();
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;          // 既に http/https
  if (u.indexOf('//') === 0) return 'https:' + u;  // プロトコル相対 //host/...
  if (/^[a-z][a-z0-9+.\-]*:/i.test(u)) return '';  // 他スキーム(javascript:/data: 等)は拒否
  if (u.charAt(0) === '/') return '';              // 相対パスは資料URLとして不正
  return 'https://' + u;                            // スキーム無し → https を補う
}

// ファイルを開くときの URL。自分のファイル(API の /files/)の Word・Excel・PowerPoint は Office Online ビューアで開く。
// それ以外(PDF・画像・外部リンク・ローカル開発の API など、Microsoft から届かないもの)は元の URL のまま。
function fileOpenUrl(url) {
  const u = String(url === null || url === undefined ? '' : url);
  try {
    const p = new URL(u);
    if (!/^https?:$/.test(p.protocol)) return u;
    if (p.origin !== new URL(API_URL).origin || p.pathname.indexOf('/files/') !== 0) return u;
    if (/^(localhost|127\.|\[::1\]|10\.|192\.168\.)/i.test(p.host) || /\.(localhost|test)$/i.test(p.hostname)) return u;
    if (!/\.(docx?|xlsx?|pptx?)$/i.test(p.pathname)) return u;
    return 'https://view.officeapps.live.com/op/view.aspx?src=' + encodeURIComponent(p.href);
  } catch (_) { return u; }
}

// ファイルを、表示せずに保存する。別のオリジンのファイルには <a download> が効かないので、取得して Blob から保存する。
// 取得できないとき(通信エラー・外部リンクの CORS など)は、元のリンクを新しいタブで開く
async function downloadFile(url, name) {
  const href0 = safeHttpUrl(url);
  if (!href0) { toast('ファイルが見つかりません', 'error'); return; }
  toast('ダウンロードを準備しています', 'info');
  try {
    const res = await fetch(href0);
    if (!res.ok) throw new Error('http_' + res.status);
    const href = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = href; a.download = name || 'ファイル';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 60000);
  } catch (_) {
    window.open(href0, '_blank', 'noopener');
  }
}

// 設定 site_links（JSON配列 [{label,url}]）を安全な配列へ正規化する。
// 壊れた値・旧形式でもホームが落ちないよう、必ず配列を返し不正な行は落とす。
function parseSiteLinks(raw) {
  let arr;
  try { arr = JSON.parse(raw || '[]'); } catch (_) { return []; }
  if (!Array.isArray(arr)) return [];
  return arr
    .map(item => ({
      label: String(item && item.label || '').trim(),
      url: safeHttpUrl(item && item.url || '')
    }))
    .filter(l => l.label && l.url);
}

// リンクカードの補足表示に使うホスト名（www. は省く）。解析できなければ空文字。
function siteLinkHost(url) {
  try { return new URL(url).hostname.replace(/^www\./i, ''); } catch (_) { return ''; }
}

// 同じイベントの各回をまとめるキー（イベント別ページのシリーズ、「既存イベントから複製」の選択肢）。
// SeriesKey があればそれを、無ければタイトルを使い、空白と先頭の「第N回」を除く。
function seriesKeyOf(ev) {
  const k = (ev && ev.SeriesKey && String(ev.SeriesKey).trim()) || (ev && ev.Title) || '';
  return k.replace(/\s+/g, '').replace(/^第\d+回/, '');
}

// PartsList を {name, presenters:[]} の配列にそろえる（読み取り専用用途）。
// ※ 編集UIで使う event-wizard.js の parsePartsList は空時に空行プレースホルダを返す仕様のため別物。
//   集計・表示（bot 等）はこちらを使う。空・不正は [] を返す。
function normalizeParts(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map(it => ({
    name: it.name || '',
    presenters: Array.isArray(it.presenters) ? it.presenters : []
  }));
}

// メンバーの役職（Role 優先、無ければ旧 Category から導出）。
// members / home / bot / events の各ページで同じ導出が重複していたため共通化。
function memberRoleOf(m) {
  if (m.Role) return m.Role;
  if (m.Category === 'adviser') return 'アドバイザー';
  if (m.Category === 'coordinator') return 'コーディネーター';
  return '';
}

// メンバー詳細ポップアップ（メンバーページ・イベント別の参加回答一覧など、
// メンバーをタップして詳細を見せたい箇所すべてで共通利用する）。
// opts.hideFurigana: ふりがな行を省く（参加回答一覧など、ふりがなを表示していない一覧から開く場合）
// opts.onEdit: 指定時のみ「編集」ボタンを表示し、タップで onEdit(id) を呼ぶ
function openMemberDetailModal(id, members, opts) {
  opts = opts || {};
  const m = (members || []).find(x => x.ID === id);
  if (!m) return;
  const role = memberRoleOf(m);
  const roleInfo = role ? getRoleDisplay(role) : null;
  const isStaff = role === 'アドバイザー' || role === 'コーディネーター';

  const rows = [
    [isStaff ? '教職員番号' : '学籍番号', m.StudentID || ''],
    opts.hideFurigana ? null : ['ふりがな', m.Furigana || ''],
    ['名前', m.Name || ''],
    ...(isStaff ? [
      ['メールアドレス', m.Email || ''],
      ['所属', m.Affiliation || ''],
      ['内線', m.Extension || ''],
      ['緊急連絡先', m.EmergencyContact || '']
    ] : [])
  ].filter(Boolean).filter(r => r[1]);

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
        <div class="modal-content" style="max-width:460px;" role="dialog" aria-modal="true" aria-labelledby="member-detail-title">
            <h2 id="member-detail-title" style="margin-top:0;">
                ${escapeHtml(m.Name || '')}
                ${roleInfo ? `<span class="cat-badge" style="background:${roleInfo.color};margin-left:8px;font-size:0.75rem;vertical-align:middle;">${escapeHtml(role)}</span>` : ''}
            </h2>
            ${rows.length > 0
                ? `<table class="d1-table">${rows.map(([label, value]) =>
                    `<tr><th style="width:130px;">${escapeHtml(label)}</th>
                     <td class="copy-cell" data-copy="${escapeAttr(value)}" data-copy-label="${escapeAttr(label)}" title="タップでコピー" style="white-space:pre-wrap;">${escapeHtml(value)}<span class="copy-icon" aria-hidden="true">&#x2398;</span></td></tr>`).join('')}</table>
                  <p class="text-hint" style="font-size:0.78rem; margin:8px 0 0;">各項目はタップでコピーできます</p>`
                : '<p class="text-hint">登録されている詳細情報はありません</p>'}
            <div class="action-buttons" style="margin-top:16px;">
                ${api.isAdmin() && opts.onEdit ? '<button type="button" class="btn btn-secondary" data-edit>編集</button>' : ''}
                <button type="button" class="btn btn-primary-solid" style="width:auto;" data-close>閉じる</button>
            </div>
        </div>`;

  const close = () => overlay.remove();
  overlay.querySelector('[data-close]').addEventListener('click', close);
  const editBtn = overlay.querySelector('[data-edit]');
  if (editBtn) editBtn.addEventListener('click', () => { close(); opts.onEdit(id); });
  overlay.addEventListener('click', (e) => {
    const cell = e.target.closest('.copy-cell');
    if (cell) copyTextToClipboard(cell.dataset.copy, cell.dataset.copyLabel);
  });
  bindOverlayClose(overlay, close);
  bindModalEscape(overlay, close);
  document.body.appendChild(overlay);
  trapFocus(overlay.querySelector('.modal-content'));
}

// ====== ナビゲーション ======

// 直近取得済みのサーバー設定キャッシュを読む（renderHeader は applySiteSettings より先に
// 走るため、ヘッダーのブランド表示だけは同期的にキャッシュから先出しし、後から _applyCfg で更新する）
function _readCachedSiteSettings() {
  try {
    const raw = localStorage.getItem(CONFIG.SITE_SETTINGS_KEY);
    if (!raw) return null;
    return JSON.parse(raw).data || null;
  } catch (_) { return null; }
}

// スキップリンク: キーボードの利用者が、毎ページ約 10 回 Tab を押してナビを通らなくても、本文へ移れるようにする。
// href="#..." のままだとページ側のハッシュ処理(ガイドの popstate など)に触れるので、クリックは自前で処理する
function ensureSkipLink() {
  const main = document.querySelector('main');
  if (!main || document.querySelector('.skip-link')) return;
  if (!main.id) main.id = 'main-content';
  const a = document.createElement('a');
  a.className = 'skip-link';
  a.href = '#' + main.id;
  a.textContent = '本文へ移動';
  a.addEventListener('click', e => {
    e.preventDefault();
    main.setAttribute('tabindex', '-1');
    main.focus();
  });
  document.body.insertBefore(a, document.body.firstChild);
}

// <label> と入力欄を結び付ける(for / id が無いと、スクリーンリーダーは placeholder しか読めず、ラベルを押しても入力欄に移らない)。
// ラベルは「同じ .e1-group(なければ親要素)の中の最初の入力欄」の名前にする。ラベル文字の末尾が「*」なら必須(aria-required)にする。
// ラジオ・チェックボックスのグループは、ラベルを押すと選択が変わってしまうので for は使わず、グループ全体の名前(aria-labelledby)にする。
// ウィザードなど動的に作られる画面にも効くよう、body への追加を MutationObserver で監視して呼ぶ(下の initAutoLabel)。
let _autoLabelSeq = 0;
function autoLabelControls(root) {
  (root || document).querySelectorAll('label:not([for])').forEach(label => {
    if (label.querySelector('input, select, textarea')) return;   // 入力欄を内包するラベルは、そのまま名前になる
    const group = label.closest('.e1-group') || label.parentElement;
    if (!group) return;
    const ctrls = Array.from(group.querySelectorAll('input:not([type=hidden]), select, textarea'));
    const ctrl = ctrls.find(c => !c.closest('label') && !c.hasAttribute('aria-label') && !c.hasAttribute('aria-labelledby'));
    if (!ctrl) {
      // 入力欄が全部ラベルの中にある(ラジオ・チェックボックスの並び)ときは、グループの名前にする
      if (ctrls.some(c => c.type === 'radio' || c.type === 'checkbox') && !group.hasAttribute('role')) {
        if (!label.id) label.id = 'auto-lbl-' + (++_autoLabelSeq);
        group.setAttribute('role', 'group');
        group.setAttribute('aria-labelledby', label.id);
      }
      return;
    }
    if (!ctrl.id) ctrl.id = 'auto-ctl-' + (++_autoLabelSeq);
    label.htmlFor = ctrl.id;
    if (/\*\s*$/.test(label.textContent.trim())) ctrl.setAttribute('aria-required', 'true');
  });
}
function initAutoLabel() {
  autoLabelControls(document);
  new MutationObserver(records => {
    records.forEach(r => r.addedNodes.forEach(n => { if (n.nodeType === 1) autoLabelControls(n); }));
  }).observe(document.body, { childList: true, subtree: true });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initAutoLabel);
else initAutoLabel();

// タブ(role="tab")のキーボード操作: ← → で隣のタブへ、Home / End で先頭・末尾へ移り、そのタブを開く。
// 選択中のタブだけを Tab キーの停止位置にする(roving tabindex)。選択の印(aria-selected)が変わったとき・タブが作られたときに合わせ直す
function syncTablist(tl) {
  const tabs = Array.from(tl.querySelectorAll('[role="tab"]'));
  if (!tabs.length) return;
  const sel = tabs.find(t => t.getAttribute('aria-selected') === 'true') || tabs[0];
  tabs.forEach(t => { t.tabIndex = t === sel ? 0 : -1; });
}
function initTablistKeyboard() {
  const syncAll = root => root.querySelectorAll('[role="tablist"]').forEach(syncTablist);
  syncAll(document);
  new MutationObserver(records => records.forEach(r => {
    if (r.type === 'attributes') {
      const tl = r.target.closest('[role="tablist"]');
      if (tl) syncTablist(tl);
    } else {
      r.addedNodes.forEach(n => {
        if (n.nodeType !== 1) return;
        if (n.matches('[role="tablist"]')) syncTablist(n);
        syncAll(n);
      });
    }
  })).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-selected'] });
  document.addEventListener('keydown', e => {
    const tab = e.target.closest && e.target.closest('[role="tab"]');
    if (!tab || !tab.closest('[role="tablist"]')) return;
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
    const tabs = Array.from(tab.closest('[role="tablist"]').querySelectorAll('[role="tab"]')).filter(t => t.offsetParent !== null);
    let i = tabs.indexOf(tab);
    if (e.key === 'ArrowRight') i = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') i = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') i = 0;
    else i = tabs.length - 1;
    e.preventDefault();
    tabs[i].focus();
    tabs[i].click();
  });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initTablistKeyboard);
else initTablistKeyboard();

function renderHeader(activePage) {
  const header = document.querySelector('.app-header');
  if (!header) return;
  ensureSkipLink();
  const isAdmin = api.isAdmin();

  const navItems = CONFIG.NAV_ITEMS.filter(item =>
    (!item.adminOnly || isAdmin) && (!item.feature || (CONFIG.FEATURES && CONFIG.FEATURES[item.feature])));
  const link = (item, cls) =>
    `<a href="${item.href}" class="${cls} ${item.page === activePage ? 'active' : ''}">${item.label}</a>`;
  // 全項目をそのまま並べる。幅が足りなければ .app-nav が横スクロールし、端に続きがあれば薄くして知らせる
  let navHtml = '';
  let separated = false;
  navItems.forEach(item => {
    if (item.adminOnly && !separated) {
      separated = true;
      navHtml += '<span class="nav-separator"></span>';
    }
    navHtml += link(item, 'nav-link');
  });

  header.innerHTML = `
    <div class="header-top">
      <div class="header-brand">
        <a href="index.html" style="color:inherit;text-decoration:none;display:flex;align-items:center;gap:8px;">
          <img class="brand-icon-img" src="icon.png" alt="SCS" width="28" height="28">
          <img class="brand-title-img" src="title.png" alt="SciComi Site">
        </a>
      </div>
      <div class="header-actions">
        <div id="sync-status" class="sync-status" title="クリックで再読込" onclick="if(window.refreshData)refreshData(true)"></div>
        <div class="account-group">
          <button type="button" class="account-btn ${isAdmin ? 'is-admin' : ''}" aria-haspopup="true" aria-expanded="false"
                  aria-label="アカウントメニュー${isAdmin ? '（管理者モード中）' : ''}" title="${isAdmin ? '管理者モード中' : 'アカウントメニュー'}">
            <svg class="account-icon" viewBox="0 0 512 512" aria-hidden="true" focusable="false">
              <path fill="currentColor" d="M305.895,307.693c-15.71,5.222-32.45,8.157-49.895,8.157s-34.186-2.935-49.894-8.157C92.029,326.416,32.331,410.25,32.331,512h223.668h223.67C479.669,410.25,419.981,326.416,305.895,307.693z"/>
              <path fill="currentColor" d="M255.999,279.581c67.621,0,122.424-54.813,122.424-122.423v-34.735C378.423,54.814,323.621,0,255.999,0c-67.62,0-122.423,54.814-122.423,122.423v34.735C133.577,224.768,188.379,279.581,255.999,279.581z"/>
            </svg>
            <span class="nav-caret" aria-hidden="true">&#9662;</span>          </button>
          <div class="account-menu hidden" role="menu">
            <button type="button" class="account-menu-item account-menu-name" role="menuitem" data-account="name" id="account-name-btn" aria-label="名前を変更">
              <span id="account-who-name">…</span>
              <svg class="account-menu-edit" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path d="M4 20l1-4L16.5 4.5l3 3L8 19z M14.5 6.5l3 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>
              </svg>
            </button>
            <div class="account-menu-sep" role="separator"></div>
            ${isAdmin
              ? `<button type="button" class="account-menu-item" role="menuitem" data-account="admin-off">管理者モードを解除</button>`
              : `<button type="button" class="account-menu-item" role="menuitem" data-account="admin-on">管理者モードにする</button>`
            }
            <button type="button" class="account-menu-item hidden" role="menuitem" data-account="push" id="account-push-btn">通知</button>
            <button type="button" class="account-menu-item" role="menuitem" data-account="theme" id="account-theme-btn">表示: ${window.SciTheme ? SciTheme.labels[SciTheme.get()] : '自動'}</button>
            <button type="button" class="account-menu-item hidden" role="menuitem" data-account="mouse" id="account-mouse-btn">ねずみ</button>
            <button type="button" class="account-menu-item account-menu-danger" role="menuitem" data-account="logout">ログアウト</button>
          </div>
        </div>
      </div>
    </div>
    <nav class="app-nav">
      ${navHtml}
    </nav>
  `;
  header.removeAttribute('data-prerendered');
  if (window.SciHeaderCache) SciHeaderCache.save(isAdmin, header.innerHTML);   // theme-init.js: 次のページ移動で先に描く
  syncHeaderHeightVar();
  bindNavScroll(header);
  bindAccountMenu(header);
}

// ナビの両端に続きがあるときだけ、その側を薄くする(style.css の .app-nav[data-more-*])。
// 今のページのリンクは、隠れていれば見える位置まで送る。
function bindNavScroll(header) {
  const nav = header.querySelector('.app-nav');
  if (!nav) return;
  const update = () => {
    const max = nav.scrollWidth - nav.clientWidth;
    nav.toggleAttribute('data-more-left', nav.scrollLeft > 2);
    nav.toggleAttribute('data-more-right', nav.scrollLeft < max - 2);
  };
  nav.addEventListener('scroll', update, { passive: true });
  if (!header._navResizeBound) {
    header._navResizeBound = true;
    window.addEventListener('resize', () => { const n = header.querySelector('.app-nav'); if (n && n._navUpdate) n._navUpdate(); });
  }
  nav._navUpdate = update;
  const active = nav.querySelector('.nav-link.active');
  if (active) {
    const left = active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2;
    nav.scrollLeft = Math.max(0, left);
  }
  update();
}

// 右上のアカウントメニュー（管理者モードの切替 / ログアウト）。
// メニューは .app-header の stacking に埋もれないよう fixed で出し、外側クリック・Esc・スクロール・リサイズで閉じる。
function bindAccountMenu(header) {
  const group = header.querySelector('.account-group');
  if (!group) return;
  const btn = group.querySelector('.account-btn');
  const menu = group.querySelector('.account-menu');
  const close = () => {
    menu.classList.add('hidden');
    btn.setAttribute('aria-expanded', 'false');
    // 開き直したときにログアウトの確認状態が残らないよう戻す
    const lo = menu.querySelector('[data-account="logout"]');
    if (lo && lo.dataset.confirming) {
      delete lo.dataset.confirming;
      lo.textContent = 'ログアウト';
      lo.style.color = '';
    }
  };
  btn.addEventListener('click', e => {
    e.stopPropagation();
    if (!menu.classList.contains('hidden')) { close(); return; }
    const r = btn.getBoundingClientRect();
    menu.classList.remove('hidden');
    menu.style.top = r.bottom + 4 + 'px';
    menu.style.left = Math.max(8, Math.min(r.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8)) + 'px';
    btn.setAttribute('aria-expanded', 'true');
    refreshAccountName();
    if (typeof refreshPushMenuItem === 'function') refreshPushMenuItem();   // pwa.js
    if (window.SciMouse) SciMouse.refreshMenuItem();   // mouse.js(ホームだけ。他のページでは項目は隠れたまま)
  });
  menu.addEventListener('click', e => {
    e.stopPropagation();
    const item = e.target.closest('[data-account]');
    if (!item) return;
    const act = item.dataset.account;
    if (act === 'theme') {   // 自動 → ライト → ダーク。メニューは開いたままにして結果を見られるようにする
      if (window.SciTheme) { SciTheme.set(SciTheme.next()); item.textContent = '表示: ' + SciTheme.labels[SciTheme.get()]; }
      return;
    }
    if (act === 'mouse') {   // ねずみの「動く / 寝てるだけ / 隠す」を順に切り替える。メニューは開いたままにして結果を見られるようにする
      if (window.SciMouse) item.textContent = SciMouse.cycle();
      return;
    }
    if (act === 'logout') { handleLogout(item); return; }   // 2回押しで実行。確認中はメニューを開いたままにする
    close();
    if (act === 'admin-on') showAdminAuthModal();
    if (act === 'admin-off') handleAdminRelease();
    if (act === 'name') showNameChangeModal();
    if (act === 'push' && typeof showPushSettingsModal === 'function') showPushSettingsModal();   // pwa.js
  });
  // ヘッダーは再描画されることがある(ログイン直後など)ので、閉じる関数は最新のメニューのものに差し替える
  header._accountClose = close;
  if (!header._accountCloseBound) {
    header._accountCloseBound = true;
    const closeCurrent = () => { if (header._accountClose) header._accountClose(); };
    document.addEventListener('click', closeCurrent);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeCurrent(); });
    window.addEventListener('resize', closeCurrent);
    window.addEventListener('scroll', closeCurrent, true);
  }
}

// ====== 「あなたの名前」（出欠回答に使う。端末に記憶する） ======

const VOTE_MEMBER_KEY = 'scicomi_vote_member';

function getSavedVoteMemberId() {
  return localStorage.getItem(VOTE_MEMBER_KEY) || '';
}

function setSavedVoteMemberId(id) {
  if (id) localStorage.setItem(VOTE_MEMBER_KEY, id);
  else localStorage.removeItem(VOTE_MEMBER_KEY);
}

// 学籍番号・教職員番号を大文字半角英数字へ正規化する。
// 学年フィルタ（gradeOf: 先頭2文字）と院生判定（isGradStudent: 5文字目の M）が
// 番号の形式に依存するため、全角・小文字のまま保存されると絞り込みに現れなくなる。
// 年度をまたいだ本人の見分け（isSameMemberPerson）でも、表記ゆれで別人扱いしないよう使う。
function normalizeStudentId(s) {
  return String(s || '')
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\s+/g, '')
    .toUpperCase();
}

// メンバーの年度。FiscalYear が空の古いレコードは今年度とみなす
function memberFiscalYear(m) {
  return m.FiscalYear ? parseInt(m.FiscalYear) : currentFiscalYear();
}

// a と b が同じ人か。名簿は年度ごとに別レコード（ID が違う）になるため、
// 学籍番号（無ければ名前）で比べる。
function isSameMemberPerson(a, b) {
  if (!a || !b) return false;
  if (a.ID === b.ID) return true;
  const sid = normalizeStudentId(a.StudentID);
  if (sid) return normalizeStudentId(b.StudentID) === sid;
  const nm = (a.Name || '').trim();
  return !!nm && (b.Name || '').trim() === nm;
}

// 記憶した名前の ID を、同じ人の fy 年度のレコードの ID へ読み替える。
// 年度が替わっても記憶は前の年度の ID のままなので、出欠はイベントの年度の ID で回答・判定する必要がある。
// その年度に同じ人が居なければ（名簿がまだ無い・卒業した等）、id をそのまま返す。
function memberIdForFiscalYear(members, id, fy) {
  const me = id && (members || []).find(m => m.ID === id);
  if (!me || memberFiscalYear(me) === fy) return id;
  const same = members.find(m => memberFiscalYear(m) === fy && isSameMemberPerson(me, m));
  return same ? same.ID : id;
}

// イベントの年度（取れなければ今年度）での、id の人の ID
function memberIdForEvent(members, id, ev) {
  return memberIdForFiscalYear(members, id, (ev && getFiscalYear(ev.Date)) || currentFiscalYear());
}

// 記憶した名前を、今年度の自分のレコードの ID へ付け替えて返す（年度一括登録で ID が変わるため）。
// 今年度の自分が見つからなければ、記憶はそのまま残す（消すと、名簿ができる前に名前を選び直させてしまう）。
function migrateSavedVoteMemberId(members) {
  const id = getSavedVoteMemberId();
  const next = memberIdForFiscalYear(members, id, currentFiscalYear());
  if (next !== id) setSavedVoteMemberId(next);
  return next;
}

// 出欠の回答・集計はコーディネーター・アドバイザーを対象外にする
function isVoteEligibleMember(m) {
  const r = memberRoleOf(m);
  return r !== 'アドバイザー' && r !== 'コーディネーター';
}

// イベント年度に在籍する出欠対象メンバー。ev 省略時は今年度。
function voteEligibleMembers(members, ev) {
  const fyTarget = (ev && getFiscalYear(ev.Date)) || currentFiscalYear();
  return (members || []).filter(m => {
    if (!m.Name) return false;
    if (m.Active === 'false') return false;
    if (!isVoteEligibleMember(m)) return false;
    return memberFiscalYear(m) === fyTarget;
  });
}

// メンバー一覧。端末のキャッシュがあればそれを、無ければサーバーから取る（ガイド等はメンバーを読み込まないため）。
async function loadMembersForName() {
  const cached = api.loadCache('members');
  if (cached && cached.items && cached.items.length) return cached.items;
  const items = await api.list('members');
  api.saveCache('members', items);
  return items;
}

// メニュー最上段の名前表示を更新する。名前は端末の記憶（ID）からメンバー一覧を引いて出す。
async function refreshAccountName() {
  const nameEl = document.getElementById('account-who-name');
  const btnEl = document.getElementById('account-name-btn');
  if (!nameEl) return;
  // 名前があるときは「名前 ✎」（タップで変更）、未設定のときは「名前を設定」だけを出す
  const set = (text, hasName) => {
    nameEl.textContent = text;
    if (btnEl) {
      btnEl.classList.toggle('is-unset', !hasName);
      btnEl.setAttribute('aria-label', hasName ? `名前を変更（現在: ${text}）` : '名前を設定');
    }
  };
  if (!getSavedVoteMemberId()) { set('名前を設定', false); return; }
  try {
    const members = await loadMembersForName();
    const id = migrateSavedVoteMemberId(members);   // 前の年度の ID なら、今年度の自分へ付け替える
    const me = members.find(m => m.ID === id);
    // 一覧に居ない（削除された等）なら、未設定として選び直してもらう
    set(me ? me.Name : '名前を設定', !!me);
  } catch (_) {
    set('名前を設定', false);
  }
}

function showNameChangeModal() {
  const existing = document.getElementById('name-change-modal');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'name-change-modal';
  modal.innerHTML = `
    <div class="pw-overlay">
      <div class="pw-box" role="dialog" aria-modal="true" aria-labelledby="name-change-title">
        <h2 id="name-change-title">名前の変更</h2>
        <p>出欠の回答に使う、あなたの名前を選んでください（この端末に記憶されます）。</p>
        <select id="name-change-select" class="e1-input" aria-label="あなたの名前を選択" disabled>
          <option value="">読み込み中...</option>
        </select>
        <div id="name-change-error" class="pw-error" role="alert"></div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;">
          <button type="button" id="name-change-cancel" class="btn btn-secondary" style="white-space:nowrap;flex:none;">キャンセル</button>
          <button type="button" id="name-change-save" class="btn btn-primary-solid" disabled>保存</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const sel = modal.querySelector('#name-change-select');
  const errEl = modal.querySelector('#name-change-error');
  const saveBtn = modal.querySelector('#name-change-save');
  trapFocus(modal.querySelector('.pw-box'));
  bindModalEscape(modal, () => modal.remove());
  modal.querySelector('#name-change-cancel').addEventListener('click', () => modal.remove());

  const save = () => {
    if (!sel.value) return;
    setSavedVoteMemberId(sel.value);
    // 出欠の表示・ホームのバナーなど、名前に依存する表示を揃えるため再読込する
    location.reload();
  };
  saveBtn.addEventListener('click', save);
  sel.addEventListener('change', () => { saveBtn.disabled = !sel.value; });
  sel.addEventListener('keydown', e => { if (e.key === 'Enter' && sel.value) { e.preventDefault(); save(); } });

  loadMembersForName().then(members => {
    const eligible = voteEligibleMembers(members);
    if (!eligible.length) {
      sel.innerHTML = '<option value="">選べるメンバーがいません</option>';
      return;
    }
    const current = migrateSavedVoteMemberId(members);   // 前の年度の ID でも、今年度の自分を選んだ状態で開く
    sel.innerHTML = '<option value="">-- 名前を選択 --</option>' +
      groupMembersByGrade(eligible).map(g =>
        `<optgroup label="${escapeAttr(g.label)}">${g.members.map(m =>
          `<option value="${escapeAttr(m.ID)}">${escapeHtml(m.Name)}</option>`).join('')}</optgroup>`).join('');
    if (current && eligible.some(m => m.ID === current)) sel.value = current;
    sel.disabled = false;
    saveBtn.disabled = !sel.value;
    sel.focus();
  }).catch(e => {
    sel.innerHTML = '<option value="">読み込めませんでした</option>';
    errEl.textContent = humanizeApiError(e);
  });
}

// 管理者モードだけを解除する（一般のログインは維持）。管理者向けの表示が残らないよう再読込する。
function handleAdminRelease() {
  api.adminLogout();
  location.reload();
}


// ヘッダーは折り返しや管理者バッジの有無で実際の高さが変わる。ヘッダーの下に固定する要素（ガイドの目次など）が
// ずれないよう、固定px値ではなく実測値を --header-h に反映する。
function syncHeaderHeightVar() {
  const header = document.querySelector('.app-header');
  if (!header) return;
  document.documentElement.style.setProperty('--header-h', header.offsetHeight + 'px');
}
window.addEventListener('resize', syncHeaderHeightVar);

function handleLogout(btn) {
  if (btn.dataset.confirming) {
    if (btn.dataset.loggingOut) return;
    btn.dataset.loggingOut = '1';
    // この端末の通知を解除してから（ログアウトした端末に届き続けないように。pwa.js）
    const pushDone = typeof disablePushOnLogout === 'function' ? disablePushOnLogout() : Promise.resolve();
    pushDone.then(() => finishLogout());
    return;
  }
  btn.dataset.confirming = '1';
  btn.textContent = 'ログアウトする？';
  btn.style.color = '#e74c3c';
  setTimeout(() => {
    if (btn.dataset.confirming) {
      delete btn.dataset.confirming;
      btn.textContent = 'ログアウト';
      btn.style.color = '';
    }
  }, 3000);
}

function finishLogout() {
  api.clearToken();
  api.clearAdminToken();
  api.clearAllCache();
  // サーバー設定由来のキャッシュも消す（次のログインで再取得される）
  localStorage.removeItem(CONFIG.SITE_SETTINGS_KEY);
  localStorage.removeItem(CONFIG.WELCOME_MESSAGE_KEY);
  // 検索履歴も消す（検索語から活動内容が推測できるため。共有端末を想定）
  Object.keys(localStorage)
    .filter(k => k.indexOf(CONFIG.SEARCH_HISTORY_PREFIX) === 0)
    .forEach(k => localStorage.removeItem(k));
  // 「あなたの名前」も消す（共用の端末で、次にログインした人が前の人の名前のまま出欠に回答しないように）。
  // セッション切れなどで入り直すとき（api.js の _handleUnauthorized）は同じ人なので消さない
  setSavedVoteMemberId('');
  location.href = 'index.html';
}

// ====== モーダル アクセシビリティ ======

function trapFocus(modal) {
  // Tab を押すたびに数え直す。開いた時点では無効だったボタンが有効になる・先頭や末尾が無効なとき、モーダルの外へ抜けないようにする
  const focusables = () => Array.from(modal.querySelectorAll('input, button, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'))
    .filter(el => !el.disabled && el.getClientRects().length > 0);
  const items = focusables();
  if (!items.length) return;
  // 開いた直後にフォーカスがモーダル外（多くは body）に残ると、最初の Tab で背後のページへ
  // 抜けてしまう。まだモーダル内に無ければ先頭要素へ移す（呼び出し側が個別に .focus() する
  // 場合は trapFocus の後に実行されるため、そちらが後勝ちで上書きする）。
  if (!modal.contains(document.activeElement)) {
    try { items[0].focus({ preventScroll: true }); } catch (_) { items[0].focus(); }
  }
  modal.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const list = focusables();
    if (!list.length) { e.preventDefault(); return; }
    const first = list[0], last = list[list.length - 1];
    const active = document.activeElement;
    if (!list.includes(active)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); return; }   // 無効なボタンなど、一覧に無い所にフォーカスがあるとき
    if (e.shiftKey) {
      if (active === first) { e.preventDefault(); last.focus(); }
    } else {
      if (active === last) { e.preventDefault(); first.focus(); }
    }
  });
}

// Esc で閉じるモーダルのスタック。document の keydown は 1 つだけ登録し、
// 表示中のモーダルのうち最後に開いた(=最前面の)1 つだけを閉じる。
// 静的モーダル(.hidden の切替で再利用)は開くたびにここを通るので、そのたびに先頭へ移す。
// DOM から外れたモーダルは、次の Esc のときにスタックから取り除く(常時監視はしない)。
const _modalEscStack = [];

function _isModalShown(modal) {
  return modal.isConnected && !modal.classList.contains('hidden') && modal.getClientRects().length > 0;
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || _modalEscStack.length === 0) return;
  for (let i = _modalEscStack.length - 1; i >= 0; i--) {
    const b = _modalEscStack[i];
    if (!b.modal.isConnected) { _modalEscStack.splice(i, 1); continue; }
    if (!_isModalShown(b.modal)) continue;
    e.preventDefault();
    b.closeFn();
    return;
  }
});

function bindModalEscape(modal, closeFn) {
  let binding = modal._escBinding;
  if (binding) {
    binding.closeFn = closeFn;
    const idx = _modalEscStack.indexOf(binding);
    if (idx >= 0) _modalEscStack.splice(idx, 1);
  } else {
    binding = { modal, closeFn };
    binding.cleanup = () => {
      const i = _modalEscStack.indexOf(binding);
      if (i >= 0) _modalEscStack.splice(i, 1);
      delete modal._escBinding;
    };
    modal._escBinding = binding;
  }
  _modalEscStack.push(binding);
  return binding.cleanup;
}

function bindOverlayClose(overlayEl, closeFn) {
  overlayEl.addEventListener('click', (e) => {
    if (e.target === overlayEl) closeFn();
  });
}

// ====== 編集モーダルの誤操作ガード ======
// 領域外クリック・Esc で閉じる前に、入力へ変更があれば「破棄して閉じる？」確認を挟む。
// 何も触っていなければ従来どおり即閉じる。
// 開いた直後にコードが初期値を流し込むモーダルがあるため、
// 呼び出しは open 関数の最後（初期値の設定がすべて終わった後）に行うこと。

function bindEditDismissGuard(overlay, closeFn) {
  const snapshot = () =>
    [...overlay.querySelectorAll('input, textarea, select')]
      .map(el => (el.type === 'checkbox' || el.type === 'radio') ? String(el.checked) : el.value)
      .join('\u0000');
  const initial = snapshot();
  // ファイル添付・タグ操作など snapshot に現れにくい操作も input/change で拾う
  let touched = false;
  overlay.addEventListener('input', () => { touched = true; });
  overlay.addEventListener('change', () => { touched = true; });

  const attemptClose = () => {
    if (!touched && snapshot() === initial) { closeFn(); return; }
    showDiscardConfirm(closeFn);
  };
  overlay.addEventListener('click', (e) => { if (e.target === overlay) attemptClose(); });
  bindModalEscape(overlay, attemptClose);
  return attemptClose;
}

// ====== 汎用確認ダイアログ ======
// 削除確認・投票確認など、ページごとにバラバラだった確認UIを統一する。
// onOk が async の場合は完了まで OK ボタンを無効化し busyLabel を表示する。
function showConfirmDialog({ title, message, okLabel = 'OK', cancelLabel = 'キャンセル', danger = false, busyLabel = '処理中...', onOk }) {
  const ov = document.createElement('div');
  ov.className = 'confirm-dialog-overlay';
  ov.innerHTML = `
    <div class="confirm-dialog" role="alertdialog" aria-modal="true">
      <h3>${escapeHtml(title || '')}</h3>
      ${message ? `<p>${escapeHtml(message)}</p>` : ''}
      <div class="confirm-dialog-actions">
        <button type="button" class="btn btn-secondary" data-cancel>${escapeHtml(cancelLabel)}</button>
        <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary-solid'}" data-ok>${escapeHtml(okLabel)}</button>
      </div>
    </div>`;
  document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.querySelector('[data-cancel]').addEventListener('click', close);
  ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
  bindModalEscape(ov, close);
  const okBtn = ov.querySelector('[data-ok]');
  okBtn.addEventListener('click', async () => {
    if (!onOk) { close(); return; }
    okBtn.disabled = true;
    const orig = okBtn.textContent;
    okBtn.textContent = busyLabel;
    try {
      await onOk();
      close();
    } catch (e) {
      okBtn.disabled = false;
      okBtn.textContent = orig;
      toast('失敗しました: ' + humanizeApiError(e), 'error');
    }
  });
  setTimeout(() => okBtn.focus(), 30);
  return { close };
}

// onStay: 「編集を続ける」(背景クリック・Esc も同じ)で閉じたときに呼ぶ(省略可)
function showDiscardConfirm(onDiscard, onStay) {
  if (document.getElementById('discard-confirm-overlay')) return;
  const ov = document.createElement('div');
  ov.id = 'discard-confirm-overlay';
  ov.className = 'confirm-dialog-overlay';
  ov.innerHTML = `
    <div class="confirm-dialog" role="alertdialog" aria-modal="true">
      <h3>編集内容が保存されていません</h3>
      <p>このまま閉じると、入力した内容は失われます。</p>
      <div class="confirm-dialog-actions">
        <button type="button" class="btn btn-secondary" data-stay>編集を続ける</button>
        <button type="button" class="btn btn-danger" data-discard>破棄して閉じる</button>
      </div>
    </div>`;
  document.body.appendChild(ov);
  const stay = () => { ov.remove(); if (onStay) onStay(); };
  ov.querySelector('[data-stay]').addEventListener('click', stay);
  ov.querySelector('[data-discard]').addEventListener('click', () => { ov.remove(); onDiscard(); });
  ov.addEventListener('click', (e) => { if (e.target === ov) stay(); });
  bindModalEscape(ov, stay);
  setTimeout(() => ov.querySelector('[data-stay]').focus(), 30);
}

// ====== クリップボード ======

// テキストをコピーしてトーストで通知する。navigator.clipboard は
// https/localhost 以外（file:// 配布など）で使えないため execCommand へフォールバック。
async function copyTextToClipboard(text, label) {
  const value = String(text === null || text === undefined ? '' : text).trim();
  if (!value) return;
  let ok = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      ok = true;
    }
  } catch (_) {}
  if (!ok) {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    ta.remove();
  }
  toast(ok ? `${label || 'テキスト'}をコピーしました` : 'コピーできませんでした', ok ? 'success' : 'error', 2000);
}

// ====== 管理者認証モーダル ======

function showAdminAuthModal(onSuccess) {
  let existing = document.getElementById('admin-auth-modal');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'admin-auth-modal';
  modal.innerHTML = `
    <div class="pw-overlay">
      <div class="pw-box" role="dialog" aria-modal="true" aria-labelledby="admin-auth-title">
        <h2 id="admin-auth-title">管理者認証</h2>
        <p>管理者モードのパスワードを入力してください。</p>
        <input id="admin-pw-input" type="password" placeholder="管理者モードのパスワード" aria-label="管理者モードのパスワード" autofocus>
        <div id="admin-pw-error" class="pw-error" role="alert"></div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;">
          <button id="admin-pw-cancel" class="btn btn-secondary">キャンセル</button>
          <button id="admin-pw-submit" class="btn btn-primary-solid">認証</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const box = modal.querySelector('.pw-box');
  const input = modal.querySelector('#admin-pw-input');
  const errEl = modal.querySelector('#admin-pw-error');
  const submitBtn = modal.querySelector('#admin-pw-submit');
  const cancelBtn = modal.querySelector('#admin-pw-cancel');
  trapFocus(box);
  bindModalEscape(modal, () => modal.remove());
  setTimeout(() => input.focus(), 50);

  const tryAdminLogin = async () => {
    if (submitBtn.disabled) return;   // 送信中の Enter 連打で二重に試行しない
    errEl.textContent = '';
    submitBtn.disabled = true;
    submitBtn.textContent = '認証中...';
    let ok;
    try {
      ok = await api.adminAuth(input.value);
    } catch (e) {
      errEl.textContent = humanizeApiError(e);
      submitBtn.disabled = false;
      submitBtn.textContent = '認証';
      return;
    }
    if (!ok) {
      errEl.textContent = 'パスワードが違います';
      submitBtn.disabled = false;
      submitBtn.textContent = '認証';
      input.select();
      return;
    }
    modal.remove();
    toast('管理者モードに切り替えました', 'success');
    if (onSuccess) {
      await runAfterLogin(onSuccess);
    } else {
      location.reload();
    }
  };

  submitBtn.addEventListener('click', tryAdminLogin);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') tryAdminLogin(); });
  cancelBtn.addEventListener('click', () => modal.remove());
  modal.querySelector('.pw-overlay').addEventListener('click', (e) => {
    if (e.target === modal.querySelector('.pw-overlay')) modal.remove();
  });
}


// ====== 認証ゲート ======

async function requireAuth(onReady) {
  if (!api.getToken()) {
    showPasswordModal(onReady);
    return;
  }
  await onReady();
}

// ログイン成功後の処理（ページの初期化など）を実行する。ログインのダイアログは、この時点ではもう閉じている。
// 失敗したら、ダイアログのエラー欄ではなくトーストで知らせる（消えたダイアログに書いても、利用者には何も見えない）。
async function runAfterLogin(onSuccess) {
  try {
    await onSuccess();
  } catch (e) {
    console.error('ログイン後の処理に失敗しました:', e);
    toast('ログイン後の読み込みに失敗しました。ページを再読み込みしてください（' + humanizeApiError(e) + '）', 'error', 8000);
  }
}

// notice: ダイアログを開いた理由（例: セッション切れ）。最初からエラー欄に出す
function showPasswordModal(onSuccess, notice) {
  // 複数の API 呼び出しが同時に unauthorized を返すと多重に開くため、既存があれば作り直す
  const existing = document.getElementById('pw-modal');
  if (existing) existing.remove();
  const modal = document.createElement('div');
  modal.id = 'pw-modal';
  modal.innerHTML = `
    <div class="pw-overlay">
      <div class="pw-box" role="dialog" aria-modal="true" aria-labelledby="pw-modal-title">
        <h2 id="pw-modal-title">ログイン</h2>
        <p>パスワードを入力してください。<br>
          <span class="text-muted" style="font-size:0.8rem;">管理者モードのパスワードを入力すると、自動的に管理者モードでログインします。</span>
        </p>
        <input id="pw-input" type="password" placeholder="パスワード" aria-label="パスワード" autofocus>
        <div id="pw-error" class="pw-error" role="alert"></div>
        <button id="pw-submit" class="btn btn-primary-solid">ログイン</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const box = modal.querySelector('.pw-box');
  const input = modal.querySelector('#pw-input');
  const errEl = modal.querySelector('#pw-error');
  const submitBtn = modal.querySelector('#pw-submit');
  if (notice) errEl.textContent = notice;
  trapFocus(box);
  setTimeout(() => input.focus(), 50);

  const tryLogin = async () => {
    if (submitBtn.disabled) return;   // 送信中の Enter 連打で二重に試行しない
    errEl.textContent = '';
    submitBtn.disabled = true;
    submitBtn.textContent = '認証中...';
    let result;
    try {
      result = await api.login(input.value);
    } catch (e) {
      errEl.textContent = humanizeApiError(e);
      submitBtn.disabled = false;
      submitBtn.textContent = 'ログイン';
      return;
    }
    if (!result.ok) {
      errEl.textContent = result.error ? humanizeApiError({ code: result.error, message: result.error }) : 'パスワードが違います';
      submitBtn.disabled = false;
      submitBtn.textContent = 'ログイン';
      input.select();
      return;
    }
    modal.remove();
    toast(result.role === 'admin' ? '管理者としてログインしました' : 'ログインしました', 'success');
    await runAfterLogin(onSuccess);
  };

  submitBtn.addEventListener('click', tryLogin);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') tryLogin(); });
}

// ====== 同期ステータス ======

function updateSyncStatus(state, timestamp, errMsg) {
  const el = document.getElementById('sync-status');
  if (!el) return;

  const fmtTime = (ts) => {
    if (!ts) return '';
    return formatTimeHM(new Date(ts));
  };

  // 正常同期済みはドットだけにして常時のテキストノイズを減らす（詳細はツールチップで）
  const labels = {
    'initial-loading': '<span class="sync-dot loading"></span>読み込み中...',
    'syncing-bg':      '<span class="sync-dot loading"></span>同期中...',
    'syncing':         '<span class="sync-dot loading"></span>更新中...',
    'fresh':           '<span class="sync-dot fresh"></span>',
    'cached':          `<span class="sync-dot cached"></span>キャッシュ表示 ${fmtTime(timestamp)}`,
    'error':           `<span class="sync-dot error"></span>同期エラー`
  };
  el.innerHTML = labels[state] || '';
  el.classList.toggle('has-error', state === 'error');   // エラーのときだけ目立たせる（スマホ幅でも文字を出す）
  if (state === 'fresh') {
    el.title = `${fmtTime(timestamp)} 同期済 — クリックで再読込`;
  } else if (state === 'error') {
    // エラー詳細（ツールチップ）は既知のコードを日本語へ変換して表示する
    el.title = (errMsg ? humanizeApiError({ code: errMsg, message: errMsg }) + ' — ' : '') + 'クリックで再読込';
  } else {
    el.title = 'クリックで再読込';
  }
}

// ====== トースト通知 ======

// 通知の置き場。読み上げ(aria-live)の領域は、最初のメッセージと同時に作ると読まれないことがあるので、ページを開いたときに空の状態で作っておく
function ensureToastContainer() {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.setAttribute('aria-live', 'polite');
    container.setAttribute('role', 'status');
    document.body.appendChild(container);
  }
  return container;
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ensureToastContainer);
else ensureToastContainer();

function toast(message, type = 'info', duration = 3000) {
  const container = ensureToastContainer();
  const t = document.createElement('div');
  t.className = `toast toast-${type}`;
  t.textContent = message;
  // 失敗は、読み上げ中でも割り込んで伝える。読む時間も確保する(3 秒では、画面を見ていても読み切れないことがある)
  if (type === 'error') { t.setAttribute('role', 'alert'); duration = Math.max(duration, 6000); }
  container.appendChild(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, duration);
}

// buttonLabel: ボタンの文言（既定は「元に戻す」）
// onUndo が false を返したら「今は実行できなかった」とみなして、トーストとボタンを残す（あとでもう一度押せる）。
function toastUndo(message, onUndo, onCommit, delay = 5000, buttonLabel = '元に戻す') {
  const container = ensureToastContainer();
  const t = document.createElement('div');
  t.className = 'toast toast-undo';
  t.innerHTML = `
    <span>${escapeHtml(message)}</span>
    <button class="toast-undo-btn">${escapeHtml(buttonLabel)}</button>
    <div class="toast-progress"></div>
  `;
  container.appendChild(t);
  setTimeout(() => t.classList.add('show'), 10);

  let undone = false;
  const undoBtn = t.querySelector('.toast-undo-btn');
  undoBtn.addEventListener('click', () => {
    if (undone) return;   // 消えるまでの間に 2 回押しても、元に戻す処理は 1 回だけ
    undone = true;
    let keep = false;
    try {
      keep = onUndo() === false;
    } finally {
      if (keep) {
        undone = false;   // 実行できなかったので、トーストを残してもう一度押せるようにする
      } else {
        t.classList.remove('show');
        setTimeout(() => t.remove(), 300);
      }
    }
  });

  const progress = t.querySelector('.toast-progress');
  progress.style.transition = `width ${delay}ms linear`;
  setTimeout(() => { progress.style.width = '0%'; }, 10);

  setTimeout(async () => {
    if (undone) return;
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
    try { await onCommit(); } catch (e) { toast('削除失敗: ' + humanizeApiError(e), 'error'); }
  }, delay);
}

// ====== サーバー設定の反映 ======

// 設定を書き換えた直後にキャッシュを捨てる（次回 applySiteSettings で必ずサーバーへ取りに行く）。
// settings.js・experiments.js など、Config キーを保存する複数ページから使う共通処理。
function invalidateSettingsCache() {
  localStorage.removeItem(CONFIG.SITE_SETTINGS_KEY);
}

async function applySiteSettings() {
    const SETTINGS_CACHE_KEY = CONFIG.SITE_SETTINGS_KEY;
    const SETTINGS_TTL = 10 * 60 * 1000; // 10分
    try {
        const cached = localStorage.getItem(SETTINGS_CACHE_KEY);
        if (cached) {
            const obj = JSON.parse(cached);
            // 旧版は管理者設定（パスワード・APIキー）ごと保存していたため、残っていれば破棄する
            const LEGACY_SECRET_KEYS = ['password', 'admin_password', 'gemini_api_key', 'report_recipients'];  // report_recipients は廃止済み。古いキャッシュの掃除用に残す
            if (obj.data && LEGACY_SECRET_KEYS.some(k => k in obj.data)) {
                localStorage.removeItem(SETTINGS_CACHE_KEY);
            } else if (Date.now() - obj.ts < SETTINGS_TTL) {
                _applyCfg(obj.data);
                return;
            }
        }
    } catch (_) {}
    try {
        // 表示に使うのは公開設定だけなので、管理者でも公開設定を取得する
        // （管理者専用の設定を localStorage に残さないため）。
        const cfg = await api.getPublicConfig();
        _applyCfg(cfg);
        localStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify({ data: cfg, ts: Date.now() }));
    } catch (e) {
        // 取得できなくても既定値で動くが、期限日数などが管理者の設定と違う値になる。原因調査用に残す
        console.warn('サイト設定を取得できませんでした(既定値で動作します):', e && e.message);
    }
}

function _applyCfg(cfg) {
    if (!cfg) return;
    const safeInt = (v, fallback) => { const n = parseInt(v, 10); return isNaN(n) ? fallback : n; };
    if (cfg.deadline_kyoka != null && cfg.deadline_kyoka !== '') CONFIG.DEADLINE_RULES.kyoka = safeInt(cfg.deadline_kyoka, CONFIG.DEADLINE_RULES.kyoka);
    if (cfg.deadline_houkoku != null && cfg.deadline_houkoku !== '') CONFIG.DEADLINE_RULES.houkoku = safeInt(cfg.deadline_houkoku, CONFIG.DEADLINE_RULES.houkoku);
    // ホームのメッセージは空なら削除（管理者がクリアしたら既定文へ戻す）
    if (cfg.welcome_message !== undefined) {
        if (cfg.welcome_message) localStorage.setItem(CONFIG.WELCOME_MESSAGE_KEY, cfg.welcome_message);
        else localStorage.removeItem(CONFIG.WELCOME_MESSAGE_KEY);
    }
    if (cfg.pr_channels) CONFIG.PR_CHANNELS = cfg.pr_channels.split(',').map(s => s.trim()).filter(Boolean);
    // アップロード上限はサーバー(worker の file_max_mb)が正。取得できたらフロントの事前チェックも合わせる
    const maxMb = safeInt(cfg.file_max_mb, 0);
    if (maxMb >= 1) CONFIG.FILE_UPLOAD.maxSizeMB = maxMb;

}

// ====== リッチテキスト編集 ======

function createRichEditor(container, initialHtml, options = {}) {
  container.innerHTML = '';
  const wrapper = document.createElement('div');
  wrapper.className = 'rich-editor';

  const toolbar = document.createElement('div');
  toolbar.className = 'rich-editor-toolbar';
  toolbar.innerHTML = `
    <button type="button" class="re-btn" data-cmd="bold" title="太字"><b>B</b></button>
    <button type="button" class="re-btn" data-cmd="underline" title="下線"><u>U</u></button>
    <button type="button" class="re-btn" data-cmd="createLink" title="リンクを挿入">🔗</button>
    <button type="button" class="re-btn" data-cmd="unlink" title="リンクを解除">✂</button>
  `;

  const content = document.createElement('div');
  content.className = 'rich-editor-content';
  content.contentEditable = 'true';
  // 編集中の DOM も生きた DOM なので、流し込む HTML は必ず無害化してから入れる
  content.innerHTML = sanitizeRichHtml(initialHtml || '');
  if (options.placeholder) content.dataset.placeholder = options.placeholder;

  toolbar.addEventListener('click', (e) => {
    const btn = e.target.closest('.re-btn');
    if (!btn) return;
    e.preventDefault();
    const cmd = btn.dataset.cmd;
    if (cmd === 'createLink') {
      const input = prompt('URLを入力してください', 'https://');
      if (input) {
        const url = safeHttpUrl(input);
        if (url) document.execCommand('createLink', false, url);
        else toast('http:// または https:// で始まるURLを入力してください', 'error');
      }
    } else {
      document.execCommand(cmd, false, null);
    }
    content.focus();
  });

  // 貼り付けは既定だと任意の HTML(img onerror 等)がそのまま入るため、無害化してから挿入する
  content.addEventListener('paste', (e) => {
    const cd = e.clipboardData;
    if (!cd) return;
    e.preventDefault();
    const html = cd.getData('text/html');
    if (html) document.execCommand('insertHTML', false, sanitizeRichHtml(html));
    else document.execCommand('insertText', false, cd.getData('text/plain') || '');
  });

  wrapper.appendChild(toolbar);
  wrapper.appendChild(content);
  container.appendChild(wrapper);

  const editorApi = {
    // 全消去しても <br> などが残ることがあるので、文字もリンクも画像も無ければ '' を返す
    getHtml: () => {
      const html = sanitizeRichHtml(content.innerHTML).trim();
      const probe = document.createElement('div');
      probe.innerHTML = html;
      return !probe.textContent.trim() && !probe.querySelector('a, img') ? '' : html;
    }
  };
  container._richEditor = editorApi;
  return editorApi;
}

// リッチテキスト(ホームの挨拶文・実験ネタ募集の案内文・ガイド本文の各ブロック)の無害化。許可リスト方式。
// DOMParser で作る文書は画面に属さず、スクリプトも画像も読み込まれない(img onerror が発火しない)。
// 残すタグ・クラス・style は policy で切り替える(既定は挨拶文・案内文用。ガイド用は guide.js の GD_INLINE_POLICY)。
const RICH_ALLOWED_TAGS = new Set(['B', 'I', 'U', 'A', 'BR', 'DIV', 'P', 'SPAN', 'UL', 'OL', 'LI']);
// 中身ごと捨てるタグ(許可外でも中の文字は残す「その他のタグ」と区別する)
const RICH_DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'FORM', 'TEMPLATE', 'NOSCRIPT',
  'SVG', 'MATH', 'IMG', 'VIDEO', 'AUDIO', 'SOURCE', 'PICTURE', 'CANVAS', 'INPUT', 'TEXTAREA', 'SELECT',
  'BUTTON', 'LINK', 'META', 'BASE', 'TITLE', 'HEAD', 'FRAME', 'FRAMESET']);
// 許可する style のプロパティ(execCommand の太字・斜体・下線が span の style で出る場合がある)
const RICH_ALLOWED_STYLES = ['font-weight', 'font-style', 'text-decoration', 'text-decoration-line'];
// tags: 残すタグ / classes: タグごとに残してよいクラス名(1 つ) / styles: 残す style のプロパティ
const RICH_POLICY = { tags: RICH_ALLOWED_TAGS, classes: {}, styles: RICH_ALLOWED_STYLES };

function sanitizeRichHtml(html, policy = RICH_POLICY) {
  if (!html) return '';
  const doc = new DOMParser().parseFromString('<body>' + String(html) + '</body>', 'text/html');
  const clean = (parent) => {
    for (const node of [...parent.childNodes]) {
      if (node.nodeType === Node.TEXT_NODE) continue;
      if (node.nodeType !== Node.ELEMENT_NODE) { node.remove(); continue; }   // コメント等
      const tag = node.tagName.toUpperCase();
      if (RICH_DROP_TAGS.has(tag)) { node.remove(); continue; }
      clean(node);
      if (!policy.tags.has(tag)) {
        // 許可外のタグ(h1, strong 等)はタグだけ外して中身の文字は残す
        node.replaceWith(...node.childNodes);
        continue;
      }
      const href = tag === 'A' ? safeHttpUrl(node.getAttribute('href')) : '';
      const style = node.style;
      const kept = [];
      const keepClass = policy.classes[tag] && node.classList.contains(policy.classes[tag]) ? policy.classes[tag] : '';
      if (style) {
        policy.styles.forEach(p => {
          const v = style.getPropertyValue(p);
          // 値に url( や expression を含むものは入れない(許可したプロパティでも念のため)
          if (v && !/url\s*\(|expression|javascript:/i.test(v)) kept.push(p + ':' + v);
        });
      }
      for (const attr of [...node.attributes]) node.removeAttribute(attr.name);
      if (kept.length) node.setAttribute('style', kept.join(';'));
      if (keepClass) node.className = keepClass;
      if (tag === 'A') {
        if (!href) { node.replaceWith(...node.childNodes); continue; }   // 危険・不正な URL はリンクを外す
        node.setAttribute('href', href);
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }
  };
  clean(doc.body);
  return doc.body.innerHTML;
}

// ====== 振り返りの要約（AI が生成）。実験詳細・イベント詳細の両方から使う ======
// 設計は docs/13_reflection_summary_plan.md と docs/14_reflection_summary_roadmap.md。
// サーバーの GEMINI_ENABLED がオフ、または振り返りが 3 件未満のときは、カードを出さない。
// AI の文章は必ず textContent で入れる（innerHTML に入れない）。失敗しても、振り返りの一覧はそのまま使える。

const REFLECTION_PRIVACY_NOTE = '個人名（参加者・子ども・保護者）や連絡先は書かないでください。振り返りは AI の要約に使われます（メンバーの名前は伏せて送ります）。';

// 振り返りの入力欄の近くに常に出す注意書き
function reflectionPrivacyNoteHtml() {
  return `<p class="rsum-privacy-note">${escapeHtml(REFLECTION_PRIVACY_NOTE)}</p>`;
}

const _reflectionSummaryCache = {};   // 'targetType:id' → 最後に受け取った結果（描き直しのたびに空のカードを出さないため）

// container: カードを置く要素
// opts: { targetType: 'experiments' | 'events', id, root: () => 振り返りの一覧の要素(各行に data-fb-id),
//         prepare: () => 絞り込み・検索を解く(任意。論点を押したとき、該当する行が隠れていないように) }
async function mountReflectionSummary(container, opts) {
  if (!container || !opts || !opts.id) return;
  const key = opts.targetType + ':' + opts.id;
  const seq = (container._rsumSeq || 0) + 1;   // 別の回へ切り替えたあとに、前の回の結果で描かないため
  container._rsumSeq = seq;
  if (_reflectionSummaryCache[key]) renderReflectionSummary(container, _reflectionSummaryCache[key], opts);
  else container.classList.add('hidden');
  try {
    const res = await api.getReflectionSummary(opts.targetType, opts.id);
    _reflectionSummaryCache[key] = res;
    if (container._rsumSeq === seq) renderReflectionSummary(container, res, opts);
  } catch (e) {
    // 要約は付け足しの機能なので、取れなくても知らせない(一覧は普通に使える)
    console.warn('振り返りのまとめを読み込めませんでした:', e);
  }
}

function renderReflectionSummary(container, res, opts) {
  container.textContent = '';
  if (!res || !res.enabled || !(res.entryCount >= res.minEntries)) { container.classList.add('hidden'); return; }
  container.classList.remove('hidden');
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  };
  const s = res.summary;
  const card = el('section', 'rsum-card');
  const titleId = 'rsum-title-' + opts.targetType + '-' + opts.id;
  card.setAttribute('aria-labelledby', titleId);

  const head = el('div', 'rsum-head');
  const title = el('h3', 'rsum-title', '振り返りのまとめ');
  title.id = titleId;
  head.append(title, el('span', 'rsum-ai-badge', 'AI が生成'));
  card.append(head);
  const bodyStart = card.childNodes.length;   // collapsible のとき、これ以降を開閉の中身にする

  const status = el('p', 'sr-only');   // 論点を押した結果を、画面の読み上げに伝える
  status.setAttribute('aria-live', 'polite');

  if (s) {
    [['positive', '良かった点', s.positive], ['improve', '改善点', s.improve]].forEach(([kind, label, text]) => {
      if (!text) return;
      const p = el('p', 'rsum-line rsum-' + kind);
      p.append(el('span', 'rsum-kind', label), el('span', 'rsum-text', text));
      card.append(p);
    });
    const topics = Array.isArray(s.topics) ? s.topics : [];
    if (topics.length) {
      const chips = el('div', 'rsum-chips');
      chips.setAttribute('role', 'group');
      chips.setAttribute('aria-label', '論点（押すと、該当する振り返りを強調します）');
      topics.forEach(t => {
        const b = el('button', 'rsum-chip rsum-chip-' + (t.type === 'positive' ? 'positive' : 'improve'));
        b.type = 'button';
        b.setAttribute('aria-pressed', 'false');
        b.append(el('span', 'rsum-chip-label', t.label), el('span', 'rsum-chip-count', String(t.count)));
        b.setAttribute('aria-label', (t.type === 'positive' ? '良かった点' : '改善点') + '：' + t.label + '（' + t.count + '件）');
        b.addEventListener('click', () => highlightReflectionTopic(b, t, opts, card, status));
        chips.append(b);
      });
      card.append(chips);
    }
    const meta = el('p', 'rsum-meta');
    const when = String(res.generatedAt || '').replace('T', ' ').slice(0, 16);
    meta.textContent = res.sourceCount + ' 件の振り返りから作成' + (when ? '（' + when + '）' : '');
    card.append(meta);
    if (res.stale) card.append(el('p', 'rsum-stale', 'このあと振り返りが増えた・変わったため、内容が古い可能性があります。'));
  } else {
    card.append(el('p', 'rsum-empty', res.autoEnabled === false
      ? 'まだまとめがありません（自動では作らない設定です）。'
      : 'まだまとめがありません。少したつと自動で作られます。'));
  }

  if (res.canRegenerate && (!s || res.stale)) {
    const label = s ? 'まとめを作り直す' : 'まとめを作る';
    const btn = el('button', 'btn btn-secondary rsum-regen', label);
    btn.type = 'button';
    btn.addEventListener('click', () => regenerateReflectionSummaryFromCard(container, opts, btn, label));
    const row = el('div', 'rsum-actions');
    row.append(btn, el('span', 'rsum-actions-hint', '1 日 1 回まで'));
    card.append(row);
  }
  card.append(el('p', 'rsum-note', 'AI が作った参考のまとめです。間違うことがあるので、下の振り返りの原文で確かめてください。'), status);
  if (opts.collapsible) {
    // 見出しを押して開閉する。論点を押したとき(強調)は、開いたままにする
    const body = el('div', 'rsum-body');
    body.hidden = true;
    body.append(...Array.from(card.childNodes).slice(bodyStart));
    const toggle = el('button', 'rsum-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', 'false');
    const caret = el('span', 'fy-toggle', '▶');
    toggle.append(caret, ...Array.from(head.childNodes));
    head.append(toggle);
    toggle.addEventListener('click', () => {
      body.hidden = !body.hidden;
      toggle.setAttribute('aria-expanded', String(!body.hidden));
      caret.textContent = body.hidden ? '▶' : '▼';
    });
    card.append(body);
    card.classList.add('rsum-collapsible');
  }
  container.append(card);
}

// 論点のチップ: 押すと、根拠になった振り返りの行を強調して、最初の行まで移動する。もう一度押すと解除
function highlightReflectionTopic(btn, topic, opts, card, status) {
  const wasPressed = btn.getAttribute('aria-pressed') === 'true';
  card.querySelectorAll('.rsum-chip').forEach(b => b.setAttribute('aria-pressed', 'false'));
  const root0 = opts.root && opts.root();
  if (root0) root0.querySelectorAll('.rsum-hit').forEach(n => n.classList.remove('rsum-hit'));
  if (wasPressed) { status.textContent = '強調を解除しました'; return; }
  btn.setAttribute('aria-pressed', 'true');
  if (opts.prepare) opts.prepare();   // 一覧を描き直すことがあるので、行はこのあとで探す
  const root = opts.root && opts.root();
  if (!root) return;
  const ids = new Set(topic.entryIds || []);
  const hits = Array.from(root.querySelectorAll('[data-fb-id]')).filter(n => ids.has(n.dataset.fbId));
  hits.forEach(n => {
    // 閉じている年度・会場は、外側から順に開く
    let body;
    while ((body = n.closest('.fy-body.hidden')) && body.previousElementSibling) toggleFyGroup(body.previousElementSibling);
    n.classList.add('rsum-hit');
  });
  if (!hits.length) {
    status.textContent = '';
    toast('該当する振り返りが見つかりません（削除・編集された可能性があります）', 'info');
    return;
  }
  status.textContent = '「' + topic.label + '」に当てはまる振り返り ' + hits.length + ' 件を強調しました';
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  hits[0].scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
}

async function regenerateReflectionSummaryFromCard(container, opts, btn, label) {
  btn.disabled = true;
  btn.textContent = '作成中…';
  try {
    const res = await api.regenerateReflectionSummary(opts.targetType, opts.id);
    _reflectionSummaryCache[opts.targetType + ':' + opts.id] = res;
    renderReflectionSummary(container, res, opts);
    toast(res.unchanged ? '振り返りが変わっていないため、今のまとめのままです' : 'まとめを作りました', 'success');
  } catch (e) {
    btn.disabled = false;
    btn.textContent = label;
    if (!e.handled) toast('まとめを作れませんでした: ' + humanizeApiError(e), 'error', 6000);
    mountReflectionSummary(container, opts);   // 「1 日 1 回」を使ったかどうかで、ボタンの出し方が変わる
  }
}

// ====== 起動共通 ======

async function bootPage(activePage, onAuthReady) {
  renderHeader(activePage);
  const wasLoggedIn = !!api.getToken();
  await requireAuth(async () => {
    // 起動時にログインした場合、幹部で入るとナビや人型メニューが変わるので描き直す
    if (!wasLoggedIn) renderHeader(activePage);
    await applySiteSettings();
    await onAuthReady();
  });
}
