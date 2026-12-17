// 単体テスト: バックアップに平文のパスワードを残さない(src/maintenance.js の redactPasswordRows)。Worker を起動しなくても動く。
// パスワードの値はすべて架空のもの。

import test from 'node:test';
import assert from 'node:assert/strict';
import { redactPasswordRows, BACKUP_REDACTED } from '../src/maintenance.js';

test('バックアップ: passwords の Password 列は空になり、ほかの列は変わらない', () => {
  const tables = { passwords: [{ ID: 'pw_1', SiteName: 'サイトA', LoginID: 'user', Password: 'dummy-secret-1', Note: 'メモ' }] };
  redactPasswordRows(tables);
  assert.deepEqual(tables.passwords, [{ ID: 'pw_1', SiteName: 'サイトA', LoginID: 'user', Password: '', Note: 'メモ' }]);
  assert.ok(!JSON.stringify(tables).includes('dummy-secret-1'));
});

test('バックアップ: ゴミ箱の passwords の行は Payload の Password が空になる。ほかのリソースの行は変えない', () => {
  const pwPayload = JSON.stringify({ ID: 'pw_2', SiteName: 'サイトB', Password: 'dummy-secret-2' });
  const evPayload = JSON.stringify({ ID: 'ev_1', Title: 'Password という語を含むイベント', Password: 'not-a-secret' });
  const tables = {
    passwords: [],
    trash: [
      { ID: 'tr_1', Kind: 'record', Resource: 'passwords', Payload: pwPayload },
      { ID: 'tr_2', Kind: 'record', Resource: 'events', Payload: evPayload }
    ]
  };
  redactPasswordRows(tables);
  assert.equal(JSON.parse(tables.trash[0].Payload).Password, '');
  assert.equal(JSON.parse(tables.trash[0].Payload).SiteName, 'サイトB');
  assert.equal(tables.trash[1].Payload, evPayload);
  assert.ok(!JSON.stringify(tables).includes('dummy-secret-2'));
});

test('バックアップ: 読めない Payload(passwords)は、平文が混じっていても残さず落とす', () => {
  const tables = { passwords: [], trash: [{ ID: 'tr_3', Kind: 'record', Resource: 'passwords', Payload: '{"Password":"dummy-secret-3" broken' }] };
  redactPasswordRows(tables);
  assert.equal(tables.trash[0].Payload, '{}');
  assert.ok(!JSON.stringify(tables).includes('dummy-secret-3'));
});

test('バックアップ: テーブルが無くても落ちない。復元に使う印(redacted)は passwords の Password', () => {
  const tables = {};
  redactPasswordRows(tables);
  assert.deepEqual(tables, { passwords: [], trash: [] });
  assert.deepEqual(BACKUP_REDACTED, { passwords: ['Password'] });
});
