# SciComi Site API (Cloudflare Workers)

旧 GAS の Web アプリ(`gas/Code.gs`。削除済みで git の履歴にだけ残る)の置き換え。設計は [../docs/08_cloudflare_migration_design.md](../docs/08_cloudflare_migration_design.md)。

- API: Workers(`src/`)。クライアント(`../api.js`)とは `action` を POST する従来の方式・JSON の形・エラーコードで互換
- データ: D1(テーブル定義は `migrations/` の SQL を番号順に適用した結果。列の一覧は `src/tables.js`)。列名はスプレッドシート時代の列名のまま
- ファイル: R2(`/files/<キー>` で公開。ログイン不要)
- 定期実行: 毎日 03:00 JST に D1 を R2 の `backups/` に保存し、古いログを整理(`src/maintenance.js`)。1 分ごとに、プッシュ通知の送信待ちを送る(`src/push.js`)
- プッシュ通知: Web Push を Worker から直接送る(暗号化と署名は `src/webpush.js`、登録と送信待ちは `src/push.js`)。設計は [../docs/11_pwa_push_plan.md](../docs/11_pwa_push_plan.md)
- Teams への通知: 新規のイベントは自動、変更は詳細ページのボタンで、Power Automate のフロー経由で Teams に投稿する(`src/teams.js`)。送信先は Secret の `TEAMS_WEBHOOK_URL`(未登録なら機能ごと無効)。設計・フローの構造・本番の手順は [../docs/12_teams_notify_plan.md](../docs/12_teams_notify_plan.md)

## ローカル開発

Wrangler は `package.json` で 4.147.0 に固定している。**Node.js 22 以上**が必要(動作確認は Node 24)。

**Windows ではリポジトリを短いパス(例: `C:\work\portal`)に置く。** ローカル DB の SQLite ファイルのフルパスが Windows の 260 文字上限を超えると、`npm run db:migrate:local` などが `internal error; reference=...` だけで失敗する(原因がエラーから分からない)。OneDrive 配下や深いフォルダは避ける。

Git Bash(mac / Linux のターミナルも同じ):

```bash
cd worker
npm install
# ローカル専用の TOKEN_SECRET をランダムに作る(値は画面に出ない。本番の鍵とは別)
node -e "require('fs').writeFileSync('.dev.vars','TOKEN_SECRET='+require('crypto').randomBytes(32).toString('hex')+'\n')"
npm run db:migrate:local
NEW_PASSWORD=test-member-pw node scripts/set-password.mjs member --local   # テスト用の値(10 文字以上)
NEW_PASSWORD=test-admin-pw  node scripts/set-password.mjs admin  --local
node scripts/gen-vapid.mjs --local                                       # プッシュ通知のローカル用の鍵(.dev.vars に書く)
echo DEV_MODE=true >> .dev.vars                                            # ローカルからの CORS を許可する(本番には設定しない)
echo PUSH_ALLOW_LOCAL_ENDPOINT=true >> .dev.vars                          # 通知のテストで 127.0.0.1 を宛先に使う
echo PUSH_NOTIFY_DELAY_SEC=0 >> .dev.vars                                 # イベントの通知を待たずに送る(本番は約 3 分待つ)
npm run dev            # http://127.0.0.1:8787
npm test               # 別ターミナルで。API の入出力を検証する
```

Windows の PowerShell(`VAR=値 コマンド` の書き方が使えないので、環境変数を先に入れる):

```powershell
cd worker
npm install
node -e "require('fs').writeFileSync('.dev.vars','TOKEN_SECRET='+require('crypto').randomBytes(32).toString('hex')+'\n')"
npm run db:migrate:local
$env:NEW_PASSWORD='test-member-pw'; node scripts/set-password.mjs member --local
$env:NEW_PASSWORD='test-admin-pw';  node scripts/set-password.mjs admin  --local
Remove-Item Env:NEW_PASSWORD
node scripts/gen-vapid.mjs --local
Add-Content .dev.vars 'DEV_MODE=true'                                     # ローカルからの CORS を許可する(本番には設定しない)
Add-Content .dev.vars 'PUSH_ALLOW_LOCAL_ENDPOINT=true'
Add-Content .dev.vars 'PUSH_NOTIFY_DELAY_SEC=0'
npm run dev            # http://127.0.0.1:8787
npm test               # 別の PowerShell で
```

- `npm test` は起動中のローカル Worker(`npm run dev`)に接続する結合テスト。起動していないと全件 `fetch failed` になる
- 接続先とパスワードは環境変数で変えられる(`worker/test/api.test.mjs` 冒頭)。既定は `API_BASE=http://127.0.0.1:8787`、`TEST_MEMBER_PW=test-member-pw`、`TEST_ADMIN_PW=test-admin-pw`。別のポートで `npm run dev` を起動したときや、`set-password.mjs` で別のテスト用パスワードを入れたときは、同じ値を渡す(例: PowerShell は `$env:API_BASE='http://127.0.0.1:8790'; npm test`)。ほかの Worker が 8787 で動いていると、意図しない相手にテストが当たるので注意
- 別のポート・別の保存先で動かすとき(複数の作業を並行するときなど): `npx wrangler dev --local --persist-to .wrangler/state-x --port 8790 --inspector-port 9233`。`set-password.mjs` は既定の保存先(`.wrangler/state`)に書くので、別の保存先に使う場合は、先に `.wrangler/state` をフォルダごとコピーしておく。復元スクリプトは `--persist-to=<フォルダ>` で保存先を選べる
- プッシュ通知のテストでは、テストの中にプッシュの配信サーバーの代わりになる受信用のサーバー(127.0.0.1)を立て、届いた通知を復号して確かめる。`.dev.vars` に鍵か `PUSH_ALLOW_LOCAL_ENDPOINT=true` が無いと、そのテストだけ飛ばす(skipped と出る)。`.dev.vars` を書き換えたら `npm run dev` を起動し直す(起動中のサーバーは、コードは読み直すが `.dev.vars` は読み直さない)
- `npm run dev` は `--var GEMINI_ENABLED:false` 付きで起動する(本番の `wrangler.toml` は `"true"` だが、ローカルから本物の Gemini へ送らないため)。
- 振り返りの要約の結合テスト(`test/summary-api.test.mjs`)は、テストの中に偽の Gemini(127.0.0.1:18788)を立てる。Worker を `--var GEMINI_ENABLED:true --var GEMINI_API_BASE:http://127.0.0.1:18788 --var SUMMARY_DELAY_SEC:0 --var SUMMARY_AUTO_DAILY_LIMIT:1000` 付きで起動し、`GEMINI_TEST_PORT=18788 npm test` で動かす(手順はファイルの先頭)。普段の `npm run dev` では停止中の動きだけを確かめて、残りは飛ばす。**本物の Gemini には送らない**(`GEMINI_API_BASE` は 127.0.0.1 / localhost しか受け付けない)
- `npm run dev` は `--test-scheduled` 付きで起動する(テストが定期実行を呼ぶため。ローカルだけの機能)。定期実行を手で動かすには、`curl "http://127.0.0.1:8787/cdn-cgi/handler/scheduled?cron=*+*+*+*+*"`(通知の送信)/ `cron=0+18+*+*+*`(毎日の処理)
- テストはローカル DB の設定(ブランド名など)を既定値に戻してから始める。ログイン試行制限のテストはテスト専用の IP だけをロックするので、続けて再実行できる

画面から試すときは、`index.html?api=http://127.0.0.1:8787` で開く(そのブラウザだけ接続先が切り替わる。`?api=reset` で解除)。
ページ自体を `localhost` で開いたときだけ有効で、接続先も `localhost` / `127.0.0.1` に限る(公開サイトでは受け付けない)。

## 本番の初期設定(初回のみ。2026-09-29 に実施済み。作り直すときの手順として残す)

```bash
npx wrangler login                                   # ブラウザで Cloudflare にログイン
npx wrangler d1 create scicomi-portal                # 出力された database_id を wrangler.toml に貼る
npx wrangler r2 bucket create scicomi-portal-files
npm run db:migrate:remote
npx wrangler secret put TOKEN_SECRET                 # ランダムな 32 文字以上。トークンの署名鍵(紛失・変更すると全員が再ログイン)
npm run deploy                                       # https://scicomi-portal.<アカウント名>.workers.dev
node scripts/set-password.mjs member --remote        # 一般パスワードを対話入力(画面には表示されない)
node scripts/set-password.mjs admin  --remote        # 幹部パスワード(一般とは別の値にすること)
```

`TOKEN_SECRET` の生成例: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## データ移行(スプレッドシート → D1)

1. (移行は完了済み。以下は履歴の記録)旧 GAS(git の履歴にある)のエディタで `exportAllForMigration` を実行 → マイドライブに `scicomi_export_*.json` ができる(**パスワード一覧を含むので、取り込み後に必ず削除**)
2. JSON をこのフォルダにダウンロードし、取り込む:
   ```bash
   node scripts/import.mjs scicomi_export_XXXX.json --remote --dry-run   # 件数だけ確認
   node scripts/import.mjs scicomi_export_XXXX.json --remote             # 取り込み+件数の照合
   node scripts/verify.mjs scicomi_export_XXXX.json https://scicomi-portal.<アカウント名>.workers.dev   # 全件の内容を突き合わせ
   ```
   二重取り込みは自動で止まる。上書きするなら `--replace --yes`(全テーブルを消してから取り込む。`--yes` が無ければ内容の表示だけで止まる。先にバックアップを取る)。

## 差分マージ・復元

```bash
# 切り替え後に D1 へ書き込みが始まっていて --replace できないとき: GAS のエクスポートのうち、D1 に無い/古い分だけを足す(何も削除しない)
# --since(前回取り込んだエクスポートの時刻)は必須。これより前に作られて D1 に無い行は「削除済み」とみなして足さない
node scripts/merge.mjs <export.json> --remote --since 2026-09-29T07:34:06.666Z            # 予行(変更しない)
node scripts/merge.mjs <export.json> --remote --since 2026-09-29T07:34:06.666Z --apply    # 反映

# バックアップ(R2 の backups/YYYY-MM-DD.json をダッシュボードからダウンロード)から復元(現在のデータは置き換わる)
# 予行・実行のどちらでも「復元前に現在のデータを退避したか」の確認と、退避のコマンドが表示される
node scripts/restore.mjs <backup.json> --remote          # 予行
node scripts/restore.mjs <backup.json> --remote --yes    # 実行(先に現在のデータをバックアップすること)
```

## 運用メモ

- **パスワードを変えると**、そのロールのトークンが全員失効して再ログインになる(設定画面からの変更も同じ)。
- 無料枠: Workers 10 万リクエスト/日、CPU 10ms/回、D1 読み取り 500 万行/日・書き込み 10 万行/日・5GB、R2 10GB。超えると D1 はエラーを返す。
- パスワードのハッシュ(PBKDF2)が CPU 10ms を超えてログインに失敗する場合は、`wrangler.toml` の `PBKDF2_ITERATIONS` を下げるか、有料プラン(月 $5)にする。
- バックアップ(`backups/YYYY-MM-DD.json`)には `secrets`(パスワードのハッシュ・API キー)を含めない。復元しても D1 の `secrets` は変わらない。D1 を作り直した場合は、パスワードと API キーを設定し直す。
- 本番の識別子: D1 `scicomi-portal`(`wrangler.toml` に ID)、R2 `scicomi-portal-files`、URL `https://scicomi-portal.scicomi.workers.dev`
