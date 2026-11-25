// SciComi Site API(Cloudflare Workers)
//
// 旧 GAS の doGet / doPost の置き換え(GAS は削除済みで git の履歴にだけ残る)。クライアント(api.js)との互換のため、
// 「単一のエンドポイントに action を POST する」方式と JSON の形・エラーコードをそのまま維持する。

import { CODE_VERSION, corsHeaders, jsonResponse, ApiError } from './util.js';
import { getResource } from './tables.js';
import {
  checkAuth, checkAdmin, generateToken, verifyPassword,
  clientIp, beginAuthAttempt, delayAfterAuthFail, clearAuthAttempt
} from './auth.js';
import { publicConfig, adminConfig, adminSetConfig } from './config.js';
import {
  listResource, listAllData, saveResource, deleteResource, ConflictError,
  listEventVotes, voteDeadlinePassed, upsertVote, appendAuditLog, ID_PATTERN
} from './data.js';
import { uploadFile, uploadFileRaw, deleteFile, isFileKey, serveFile } from './files.js';
import { runMaintenance } from './maintenance.js';
import {
  pushEnabled, subscribePush, unsubscribePush, resubscribePush, pushStats, sendTestPush, drainPushOutboxSafe, batchSize
} from './push.js';
import { loadEventBefore, notifyEventSaved } from './eventNotify.js';
import { drainTeamsSafe, drainTeamsAfterSafe, teamsStatus, notifyTeamsNow } from './teams.js';
import { SUMMARY_TARGETS, markSummaryDirty, drainSummariesSafe, getReflectionSummary, regenerateReflectionSummary } from './reflectionSummary.js';
import { getStorageUsage } from './storage.js';
import { moveRecordToTrash, listTrash, restoreTrash, purgeTrash, purgeExpiredTrash, getTrashRow, isFileReferenced, TRASH_ADMIN_ONLY } from './trash.js';

// リクエスト本文の上限。最大のものはファイルのアップロード(base64 で元の約 1.34 倍。上限は設定 file_max_mb)
const MAX_REQUEST_BYTES = 28 * 1024 * 1024;

// 定期実行の種類(wrangler.toml の crons と同じ文字列)。1 分ごと: 通知の送信待ちを送る / それ以外(毎日 03:00): バックアップと整理
const PUSH_CRON = '* * * * *';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request, env) });
      if (url.pathname.startsWith('/files/') && (request.method === 'GET' || request.method === 'HEAD')) {
        return await serveFile(env, request);
      }
      // ファイルのアップロード(本文がファイルそのもの)。JSON の本文の上限(MAX_REQUEST_BYTES)より大きいファイルを受け取るため、別の入口にする
      if (url.pathname === '/upload' && request.method === 'POST') {
        return jsonResponse(await handleUpload(env, request), request, env);
      }
      // API は POST のみ(本文の JSON で action を受け取る)。トークンを URL に載せる GET は受け付けない
      if (request.method === 'POST') {
        // 大きすぎる本文は、読み込み・解析の前に断る(認証前でも、解析の負荷とメモリを使わせないため)
        const tooLarge = () => jsonResponse({ success: false, error: 'too_large' }, request, env, 413);
        if ((parseInt(request.headers.get('Content-Length') || '0', 10) || 0) > MAX_REQUEST_BYTES) return tooLarge();
        const text = await request.text();
        if (text.length > MAX_REQUEST_BYTES) return tooLarge();
        let body = {};
        try { body = JSON.parse(text) || {}; } catch (_) { body = {}; }
        return jsonResponse(await handlePost(env, ctx, request, body), request, env);
      }
      return new Response('Method Not Allowed', { status: 405, headers: Object.assign({ Allow: 'POST, OPTIONS' }, corsHeaders(request, env)) });
    } catch (err) {
      // 内部の例外(SQL・設定の内容を含み得る)はクライアントに返さず、ログにだけ残す
      console.error('unhandled: ' + (err && err.stack || err));
      return jsonResponse({ success: false, error: 'internal_error' }, request, env, 500);
    }
  },

  async scheduled(event, env, ctx) {
    if (event.cron === PUSH_CRON) {
      ctx.waitUntil(drainPushOutboxSafe(env, batchSize(env)));
      ctx.waitUntil(drainTeamsSafe(env, 3));   // Teams の新規の通知(送信先が未設定なら何もしない)
      ctx.waitUntil(drainTeamsAfterSafe(env, 3));   // Teams の、イベント終了の翌朝の通知(同上)
      ctx.waitUntil(drainSummariesSafe(env, 1));    // 振り返りの要約の自動更新(GEMINI_ENABLED が "true" でなければ何もしない)
    } else ctx.waitUntil(runMaintenance(env));
  }
};

// POST /upload。トークンは Authorization ヘッダーで受け取る(URL に載せない)
async function handleUpload(env, request) {
  const m = /^Bearer\s+(\S+)$/.exec(request.headers.get('Authorization') || '');
  const token = m ? m[1] : '';
  try {
    if (!(await checkAuth(env, token))) return { success: false, error: 'unauthorized' };
    const result = await uploadFileRaw(env, request);
    await appendAuditLog(env, 'uploadFile', (result.name || '') + ' (' + (result.driveId || '') + ')', token, 'member');
    return { success: true, file: result };
  } catch (err) {
    if (err instanceof ApiError) return { success: false, error: err.code, detail: err.detail || undefined };
    console.error('upload failed: ' + (err && err.stack || err));
    return { success: false, error: 'internal_error' };
  }
}

const versionInfo = () => ({ success: true, version: CODE_VERSION, serverTime: new Date().toISOString() });

// ---- POST ----

async function handlePost(env, ctx, request, body) {
  const token = body.token || '';
  const action = body.action || '';
  const resource = body.resource || '';   // 省略時に events を対象にしない(list/save/delete は getResource が unknown resource を返す)
  const ip = clientIp(request);

  try {
    if (action === 'version') return versionInfo();

    // ログイン試行は、パスワードを検証する前に記録して上限を判定する(auth.js の beginAuthAttempt)

    // --- 認証(パスワード) ---
    if (action === 'auth') {
      const attempt = await beginAuthAttempt(env, 'member', ip);
      if (!attempt.allowed) return { success: false, error: 'rate_limited' };
      if (!(await verifyPassword(env, 'password', body.password))) {
        await appendAuditLog(env, 'auth_fail', '', token);
        await delayAfterAuthFail(env, 'member', ip);
        return { success: false };
      }
      await clearAuthAttempt(env, attempt);
      const newToken = await generateToken(env, 'member');
      await appendAuditLog(env, 'auth_success', '', newToken, 'member');
      return { success: true, token: newToken };
    }

    // --- 管理者認証 ---
    if (action === 'adminAuth') {
      const attempt = await beginAuthAttempt(env, 'admin', ip);
      if (!attempt.allowed) return { success: false, error: 'rate_limited' };
      const ok = await verifyPassword(env, 'admin_password', body.admin_password);
      await appendAuditLog(env, ok ? 'adminAuth_success' : 'adminAuth_fail', '', token);
      if (!ok) { await delayAfterAuthFail(env, 'admin', ip); return { success: false }; }
      await clearAuthAttempt(env, attempt);
      return { success: true, adminToken: await generateToken(env, 'admin') };
    }

    // --- 統合ログイン(最初の 1 回でロールを判別) ---
    // 幹部パスワードと一致すれば管理者トークンも同時に発行(幹部はメンバーを兼ねる)。一般パスワードならメンバーのみ。
    if (action === 'login') {
      const inputPw = String(body.password || '').trim();
      const attempt = await beginAuthAttempt(env, 'member', ip);
      if (!attempt.allowed) return { success: false, error: 'rate_limited' };
      if (inputPw === '') {
        await appendAuditLog(env, 'login_fail', '', '');
        await delayAfterAuthFail(env, 'member', ip);
        return { success: false };
      }
      // 幹部パスワードを先に判定(一般と同一に設定された場合でも挙動を確定させる)
      if (await verifyPassword(env, 'admin_password', inputPw)) {
        await clearAuthAttempt(env, attempt);
        const adminMemberToken = await generateToken(env, 'member');
        const adminToken = await generateToken(env, 'admin');
        await appendAuditLog(env, 'login_admin', '', adminToken, 'admin');
        return { success: true, role: 'admin', token: adminMemberToken, adminToken };
      }
      if (await verifyPassword(env, 'password', inputPw)) {
        await clearAuthAttempt(env, attempt);
        const memberToken = await generateToken(env, 'member');
        await appendAuditLog(env, 'login_member', '', memberToken, 'member');
        return { success: true, role: 'member', token: memberToken };
      }
      await appendAuditLog(env, 'login_fail', '', '');
      await delayAfterAuthFail(env, 'member', ip);
      return { success: false };
    }

    // --- プッシュ通知の解除・付け替え(宛先を知っていることが条件。トークンが切れた端末・Service Worker からも呼べるように認証は求めない) ---
    if (action === 'pushUnsubscribe') return await unsubscribePush(env, body.endpoint);
    if (action === 'pushResubscribe') {
      if (!pushEnabled(env)) return { success: false, error: 'feature_disabled' };
      return await resubscribePush(env, body.oldEndpoint, body.subscription);
    }

    // --- 以下は認証必須 ---
    if (!(await checkAuth(env, token))) return { success: false, error: 'unauthorized' };

    // --- 一覧 ---
    if (action === 'list') {
      const res = getResource(resource);
      if (!res) return { success: false, error: 'unknown resource: ' + resource };
      // パスワード一覧など機密リソースは管理者トークン必須
      if (res.adminOnly && !(await checkAdmin(env, body.adminToken))) return { success: false, error: 'admin_required' };
      return { success: true, items: await listResource(env, resource) };
    }
    if (action === 'listAll') {
      // votes も同梱して、getEventVotes の追加往復を無くす(全イベントの投票は listAll の votes から取る)
      return Object.assign({ success: true }, await listAllData(env));
    }

    // --- 保存 ---
    if (action === 'save') {
      const res = getResource(resource);
      if (!res) return { success: false, error: 'unknown resource: ' + resource };
      // adminOnly: 閲覧も管理者のみ(パスワード一覧) / adminWrite: 閲覧はメンバーも可で、書き込みだけ管理者のみ(ガイド)
      if ((res.adminOnly || res.adminWrite) && !(await checkAdmin(env, body.adminToken))) return { success: false, error: 'admin_required' };
      // members の Role は管理者だけが変更できる(メンバーが自分や他人の役職を書き換えるのを防ぐ)
      if (resource === 'members' && body.item && body.item.Role !== undefined) {
        if (!(await checkAdmin(env, body.adminToken))) delete body.item.Role;
      }
      // イベントの通知の判定用に、保存前の行を読んでおく(新規なら null)
      const eventBefore = resource === 'events' && pushEnabled(env) && body.item ? await loadEventBefore(env, body.item.ID) : null;
      let saved;
      try {
        saved = await saveResource(env, resource, body.item || {});
      } catch (err) {
        if (err instanceof ConflictError) return { success: false, error: 'conflict' };
        throw err;
      }
      const byAdmin = !!(res.adminOnly || res.adminWrite);
      await appendAuditLog(env, saved.created ? 'create' : 'update', resource + ':' + saved.item.ID, byAdmin ? body.adminToken : token, byAdmin ? 'admin' : 'member');
      // イベント・ミーティングの追加と編集を通知する(送信待ちに積むだけ。送るのは定期実行)。
      // 削除の取り消しによる再作成は、元の CreatedAt を持って来るので通知しない
      const isRestore = saved.created && !!(body.item && body.item.CreatedAt);
      if (resource === 'events' && !isRestore && pushEnabled(env)) {
        ctx.waitUntil(notifyEventSaved(env, saved.created, eventBefore, saved.item).catch(async e => {
          console.error('event notify failed: ' + (e && e.stack || e));
          await appendAuditLog(env, 'push_fail', 'event ' + saved.item.ID + ': ' + String((e && e.message) || e).slice(0, 200), '', 'system');
        }));
      }
      // Teams への通知は、新規も変更も自動では送らない(イベント詳細ページのボタンで送る)。
      // 依頼のタイミングがばらばらで、ずっと先のイベントが自動で流れても困るため(2026-11-10 に自動送信をやめた)
      // 振り返りの要約に、自動更新の判定の目印を付ける(作るかどうかは定期実行が決める)
      if ((resource === 'events' || resource === 'experiments') && !isRestore) {
        ctx.waitUntil(markSummaryDirty(env, resource, saved.item.ID).catch(e => {
          console.error('summary mark failed: ' + (e && e.stack || e));
        }));
      }
      return { success: true, item: saved.item };
    }

    // --- 削除 ---
    // ガイドは従来どおり管理者だけが完全に削除する(ゴミ箱の対象外)。
    // それ以外はメンバーも削除でき、削除したものはゴミ箱に入る(完全削除・復元は下の trash 系 action)。
    // パスワード一覧は管理者だけ(adminOnly リソースなので上の判定と同じ)。
    if (action === 'delete') {
      const id = body.id;
      if (resource === 'guides') {
        if (!(await checkAdmin(env, body.adminToken))) return { success: false, error: 'admin_required' };
        await appendAuditLog(env, 'delete', resource + ':' + id, body.adminToken, 'admin');
        return { success: await deleteResource(env, resource, id) };
      }
      const res = getResource(resource);
      if (!res) return { success: false, error: 'unknown resource: ' + resource };
      const isAdmin = await checkAdmin(env, body.adminToken);
      if (TRASH_ADMIN_ONLY.indexOf(resource) >= 0 && !isAdmin) return { success: false, error: 'admin_required' };
      const trashId = await moveRecordToTrash(env, resource, id);
      if (trashId) await appendAuditLog(env, 'delete', resource + ':' + id, isAdmin ? body.adminToken : token, isAdmin ? 'admin' : 'member');
      return { success: !!trashId, trashId: trashId || undefined };
    }

    // --- ゴミ箱 ---
    if (action === 'listTrash') {
      const isAdmin = await checkAdmin(env, body.adminToken);
      await purgeExpiredTrash(env, 50);   // 定期実行を待たずに、期限切れがあれば消しておく
      return { success: true, items: await listTrash(env, isAdmin) };
    }
    if (action === 'restoreTrash' || action === 'purgeTrash') {
      const row = await getTrashRow(env, body.id);
      if (!row) return { success: false, error: 'not_found' };
      const isAdmin = await checkAdmin(env, body.adminToken);
      if (TRASH_ADMIN_ONLY.indexOf(row.Resource) >= 0 && !isAdmin) return { success: false, error: 'admin_required' };
      if (action === 'restoreTrash') {
        const r = await restoreTrash(env, body.id);
        if (r.success) await appendAuditLog(env, 'restoreTrash', row.Resource + ':' + row.RecordID, isAdmin ? body.adminToken : token, isAdmin ? 'admin' : 'member');
        return r;
      }
      const ok = await purgeTrash(env, body.id);
      if (ok) await appendAuditLog(env, 'purgeTrash', row.Resource + ':' + row.RecordID, isAdmin ? body.adminToken : token, isAdmin ? 'admin' : 'member');
      return { success: ok };
    }

    // --- ファイル ---
    if (action === 'uploadFile') {
      const result = await uploadFile(env, request, body.file || {});
      await appendAuditLog(env, 'uploadFile', (result.name || '') + ' (' + (result.driveId || '') + ')', token, 'member');
      return { success: true, file: result };
    }
    if (action === 'deleteFile') {
      if (!(await checkAdmin(env, body.adminToken))) return { success: false, error: 'admin_required' };
      await appendAuditLog(env, 'deleteFile', body.driveId || '', body.adminToken, 'admin');
      return { success: await deleteFile(env, body.driveId || '') };
    }
    // 保存しなかったアップロードの実体を消す(メンバーも可)。画面がアップロード後に保存せず閉じたとき・競合で保存できなかったときに呼ぶ。
    // deleteFile と違い、どのレコードからも・ゴミ箱のどの行からも参照されていないファイルだけを消す
    // (参照されていれば消さずに deleted: false。保存済みのファイルを、キーを知っているメンバーが消せないように)。
    // キーを知っていれば、まだどこにも保存されていない他人のアップロード直後のファイルも消せるが、
    // キーはランダムで、アップロードした本人の画面にしか出ないので受け入れる。
    if (action === 'discardUpload') {
      const key = String(body.driveId || '');
      // 形式の不正なキー(backups/ 配下など "/" を含むもの)は、参照の確認もせずに断る(deleteFile と同じ判定)
      if (!isFileKey(key)) return { success: false, error: 'invalid_file' };
      if (await isFileReferenced(env, key, '')) return { success: true, deleted: false };
      await deleteFile(env, key);
      await appendAuditLog(env, 'discardUpload', key, token, 'member');
      return { success: true, deleted: true };
    }

    // --- ストレージの使用量(メンバーも可。数字だけで、中身は含まない) ---
    if (action === 'getStorageUsage') return { success: true, usage: await getStorageUsage(env) };

    // --- 設定 ---
    // 公開設定(メンバーも可・表示系のみ。機密値は含めない)
    if (action === 'getPublicConfig') return { success: true, config: await publicConfig(env) };
    if (action === 'adminGetConfig') {
      if (!(await checkAdmin(env, body.adminToken))) return { success: false, error: 'admin_required' };
      return { success: true, config: await adminConfig(env) };
    }
    if (action === 'adminSetConfig') {
      if (!(await checkAdmin(env, body.adminToken))) return { success: false, error: 'admin_required' };
      const key = body.key || '';
      const r = await adminSetConfig(env, key, body.value);
      if (r.success) await appendAuditLog(env, 'adminSetConfig', key, body.adminToken, 'admin');
      return r;
    }

    // --- プッシュ通知 ---
    // 鍵(VAPID)が未設定なら登録を受け付けない(送れないため)
    if (action === 'pushSubscribe') {
      if (!pushEnabled(env)) return { success: false, error: 'feature_disabled' };
      return await subscribePush(env, body, request.headers.get('User-Agent'));
    }
    if (action === 'pushTest') {
      if (!pushEnabled(env)) return { success: false, error: 'feature_disabled' };
      return await sendTestPush(env, body.endpoint);
    }
    if (action === 'pushStats') {
      if (!(await checkAdmin(env, body.adminToken))) return { success: false, error: 'admin_required' };
      return await pushStats(env);
    }

    // --- Teams への通知(詳細ページのボタン)。送信先が未設定なら enabled: false / feature_disabled ---
    if (action === 'teamsStatus') {
      if (!ID_PATTERN.test(String(body.eventId || ''))) return { success: false, error: 'invalid_id' };
      return await teamsStatus(env, String(body.eventId));
    }
    if (action === 'teamsNotify') {
      if (!ID_PATTERN.test(String(body.eventId || ''))) return { success: false, error: 'invalid_id' };
      const r = await notifyTeamsNow(env, String(body.eventId));
      if (r.success && r.sent) await appendAuditLog(env, 'teams_notify', body.eventId + ':' + r.kind + ':button', token, 'member');
      if (!r.success && r.error === 'teams_failed') await appendAuditLog(env, 'teams_fail', body.eventId + ':button: ' + (r.detail || ''), token, 'member');
      return r;
    }

    // --- 振り返りの要約(実験・イベントの詳細ページ)。GEMINI_ENABLED が "true" でなければ enabled: false / feature_disabled ---
    if (action === 'getReflectionSummary' || action === 'regenerateReflectionSummary') {
      const type = String(body.targetType || '');
      const id = String(body.id || '');
      if (SUMMARY_TARGETS.indexOf(type) < 0) return { success: false, error: 'invalid_target' };
      if (!ID_PATTERN.test(id)) return { success: false, error: 'invalid_id' };
      if (action === 'getReflectionSummary') return await getReflectionSummary(env, type, id);
      const r = await regenerateReflectionSummary(env, type, id, token);
      if (r.success && !r.unchanged) await appendAuditLog(env, 'summary_regenerate', type + ':' + id, token, 'member');
      return r;
    }

    // --- 出欠投票 ---
    if (action === 'getEventVotes') {
      const eventId = body.eventId || '';
      if (!eventId) return { success: false, error: 'missing eventId' };
      return { success: true, votes: await listEventVotes(env, eventId) };
    }
    if (action === 'submitVote') {
      const v = body.vote || {};
      if (!v.eventId || !v.memberId || !v.status) return { success: false, error: 'missing fields' };
      // ID の形式を検証する(実在するかは upsertVote が書き込みと同じ文で確かめる)
      if (!ID_PATTERN.test(String(v.eventId)) || !ID_PATTERN.test(String(v.memberId))) return { success: false, error: 'invalid_id' };
      if (['attend', 'absent', 'undecided'].indexOf(v.status) < 0) return { success: false, error: 'invalid status' };
      // 出欠締切(VoteDeadline、未設定ならイベント最終日)を過ぎたら管理者のみ変更可
      const passed = await voteDeadlinePassed(env, v.eventId);
      if (passed === null) return { success: false, error: 'event not found' };
      if (passed && !(await checkAdmin(env, body.adminToken))) return { success: false, error: 'vote_closed' };
      const result = await upsertVote(env, v);
      if (!result) return { success: false, error: 'member_not_found' };   // イベントは上で確認済み。判定後に消えた場合もここ
      await appendAuditLog(env, 'vote', v.eventId + ':' + v.memberId + ':' + v.status, token, 'member');
      return { success: true, vote: result };
    }

    return { success: false, error: 'unknown action: ' + action };
  } catch (err) {
    // 既知のエラー(invalid_id / file_too_large など)はコードと説明を返す。それ以外は内部情報を出さない
    if (err instanceof ApiError) return { success: false, error: err.code, detail: err.detail || undefined };
    if (err instanceof ConflictError) return { success: false, error: 'conflict' };
    console.error('action ' + action + ' failed: ' + (err && err.stack || err));
    return { success: false, error: 'internal_error' };
  }
}
