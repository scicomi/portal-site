// 定期実行(Cron Trigger: 毎日 03:00 JST)
//   1) D1 の全データを JSON にして R2 の backups/ に保存し、古い世代を削除
//   2) 監査ログ・ログイン失敗記録・一時キャッシュ・プッシュ通知(古い送信待ち・無効な登録)の整理
//   結果は監査ログ(audit_log)に残す。バックアップの成功は backup_ok、各処理の失敗は maintenance_fail
//   (本番の console 出力は残らないため。確認方法は README の「バックアップと復元」)。
//
// バックアップに含めないもの: secrets(パスワードのハッシュ・API キー)、auth_fail、kv_cache、push_subscriptions・push_outbox(端末が登録し直す)、
//   パスワード一覧(passwords)の Password 列の値(空にして保存する。BACKUP_REDACTED)。
// R2 の backups/ 配下は /files/ からは配信されない(キーに '/' を含むため)。

import { getConfigInt } from './config.js';
import { trimAuditLog, appendAuditLog } from './data.js';
import { purgeExpiredTrash } from './trash.js';
import { purgeOldAuthFail } from './auth.js';
import { purgeExpiredCache } from './cache.js';
import { jstDate } from './util.js';
import { purgePush } from './push.js';

const BACKUP_TABLES = ['events', 'members', 'experiments', 'guides', 'passwords', 'event_votes', 'trash', 'config', 'audit_log', 'gemini_usage'];
const BACKUP_PREFIX = 'backups/';

// バックアップに平文のパスワードを残さないための伏せ字。passwords の Password 列と、ゴミ箱に入った passwords の行の Payload.Password を空にする。
// 復元(scripts/restore.mjs)は、snapshot.redacted に載っているテーブルを消さずに足りない行だけ足す(今のパスワードを空で上書きしないため)。
// ゴミ箱の本体(D1)には、復元に要るので平文のまま残る(7 日で完全削除)。
export const BACKUP_REDACTED = { passwords: ['Password'] };

export function redactPasswordRows(tables) {
  tables.passwords = (tables.passwords || []).map(r => Object.assign({}, r, { Password: '' }));
  tables.trash = (tables.trash || []).map(r => {
    if (r.Resource !== 'passwords') return r;
    let payload;
    try { payload = JSON.parse(r.Payload); } catch (_) { return Object.assign({}, r, { Payload: '{}' }); }   // 読めない中身は丸ごと落とす(平文が入っているかもしれない)
    if (payload && typeof payload === 'object' && 'Password' in payload) payload.Password = '';
    return Object.assign({}, r, { Payload: JSON.stringify(payload) });
  });
}

export async function backupToR2(env) {
  const snapshot = { createdAt: new Date().toISOString(), redacted: BACKUP_REDACTED, tables: {} };
  const out = await env.DB.batch(BACKUP_TABLES.map(t => env.DB.prepare('SELECT * FROM ' + t)));
  BACKUP_TABLES.forEach((t, i) => { snapshot.tables[t] = out[i].results || []; });
  redactPasswordRows(snapshot.tables);
  const key = BACKUP_PREFIX + jstDate() + '.json';
  await env.FILES.put(key, JSON.stringify(snapshot), { httpMetadata: { contentType: 'application/json' } });

  // 古い世代を削除(新しい順に backup_keep_count 件だけ残す)
  const keep = Math.max(1, await getConfigInt(env, 'backup_keep_count', 14));
  const listed = await env.FILES.list({ prefix: BACKUP_PREFIX });
  const keys = listed.objects.map(o => o.key).sort().reverse();
  const stale = keys.slice(keep);
  if (stale.length) await env.FILES.delete(stale);
  return { key, kept: Math.min(keys.length, keep), deleted: stale.length };
}

export async function runMaintenance(env) {
  const steps = [
    ['backup', async () => {
      const r = await backupToR2(env);
      await appendAuditLog(env, 'backup_ok', r.key + ' (保持 ' + r.kept + ' 件、削除 ' + r.deleted + ' 件)', '', 'system');
    }],
    ['trimAuditLog', async () => trimAuditLog(env, await getConfigInt(env, 'audit_keep_days', 365))],
    ['purgeTrash', () => purgeExpiredTrash(env)],
    ['purgeAuthFail', () => purgeOldAuthFail(env)],
    ['purgeCache', () => purgeExpiredCache(env)],
    ['purgePush', () => purgePush(env)]
  ];
  // 個々の処理が失敗しても他に影響しないよう個別に try/catch する
  for (const [name, fn] of steps) {
    try {
      await fn();
    } catch (e) {
      console.error('maintenance ' + name + ' failed: ' + e);
      await appendAuditLog(env, 'maintenance_fail', name + ': ' + String((e && e.message) || e).slice(0, 300), '', 'system');
    }
  }
}
