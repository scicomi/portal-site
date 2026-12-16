/**
 * SciComi Site - 一元設定ファイル（拡張性の土台）
 *
 * ◆ このファイルの役割
 *   サイト全体で使う「設定」と「定義」を1か所に集約する。
 *   新しいカテゴリの追加・色変更・項目追加は、原則ここだけ直せば全ページに反映される。
 *
 * ◆ よくある変更
 *   - APIのURLを変えた          → API_URL(Cloudflare Workers。worker/ を参照)
 *   - イベントカテゴリを増やす    → EVENT_CATEGORIES に1行足す
 *   - 実験の分類の名前・色を変える → EXPERIMENT_CATEGORIES(一覧のタブと登録画面の選択肢は experiments.html / experiments.js に直書き。増やすときはそこも直す)
 *   - メンバーの役職を増やす      → MEMBER_ROLES に1行足す
 *   - 書類期限の日数を変える      → DEADLINE_RULES
 */

const CONFIG = {
  // ===== バックエンド =====
  API_URL: 'https://scicomi-portal.scicomi.workers.dev',   // Cloudflare Workers

  // ===== キャッシュ =====
  CACHE_PREFIX: 'scicomi_cache_',
  // キャッシュの中身の形式の版。形式を変えたら上げる（古い版のキャッシュは読み込み時に捨て、サーバーから取り直す）。
  // 2: イベントをサーバー形（DB の列名）だけで保存するようにした（旧 UI形 Date_End / Event_Time 等を廃止）
  CACHE_SCHEMA: 2,
  TOKEN_KEY: 'scicomi_portal_token',
  // ===== localStorage のキー(複数ファイルから使うもの。ログアウト時の掃除から漏れないよう、ここで一元管理) =====
  SITE_SETTINGS_KEY: 'scicomi_site_settings',
  WELCOME_MESSAGE_KEY: 'scicomi_welcome_message',
  SEARCH_HISTORY_PREFIX: 'scicomi_search_history_',
  HOLIDAYS_CACHE_KEY: 'scicomi_holidays_cache',
  HOLIDAYS_TTL_MS: 30 * 24 * 60 * 60 * 1000, // 30日

  // ===== 書類期限の自動計算ルール =====
  DEADLINE_RULES: {
    kyoka: -10,   // 許可願: イベント日の10日前
    houkoku: +7   // 報告書: イベント日の7日後
  },

  // ===== 書類（許可願・報告書）の提出ステータス =====
  // home / event で共用（以前は両ページに重複定義があり、片方だけ直すとズレていた）。
  // cssClass は style.css の .report-status-select.status-* に対応する色分けクラス。
  KYOKA_STATUS: {
    '':            { label: '未提出',                 cssClass: 'none' },
    'coordinator': { label: 'コーディネーター提出済', cssClass: 'coordinator' },
    'submitted':   { label: '提出済',                 cssClass: 'clc' }
  },
  REPORT_STATUS: {
    '':            { label: '未提出',                 cssClass: 'none' },
    'coordinator': { label: 'コーディネーター提出済', cssClass: 'coordinator' },
    'clc':         { label: 'CLC提出済',              cssClass: 'clc' }
  },

  // ===== Phase 2: ファイルアップロード =====
  FILE_UPLOAD: {
    maxSizeMB: 50   // サーバーの設定 file_max_mb の既定値と同じ。取得できたらその値で上書きされる（app.js の applySiteSettings）
  },

  // ===== リソース名一覧（api.js が参照） =====
  RESOURCE_NAMES: ['events', 'members', 'experiments'],

  // ===== 管理者 =====
  ADMIN_TOKEN_KEY: 'scicomi_admin_token',
  ADMIN_TOKEN_TS_KEY: 'scicomi_admin_token_ts',
  ADMIN_TOKEN_TTL_MS: 180 * 24 * 60 * 60 * 1000, // 180日（サーバー側 worker/src/auth.js の ADMIN_SESSION_TTL_MS と一致させること）

  // ===== 機能フラグ =====
  // NAV_ITEMS の項目に feature: '名前' を付けると、ここで true にしたときだけメニューに出る(今は該当なし)。
  // 振り返りの要約(Gemini)の入口は画面に出さず、サーバー側の GEMINI_ENABLED(worker/wrangler.toml)が止める。
  FEATURES: {},

  // ===== 広報媒体（サーバー設定 pr_channels から上書きされる） =====
  PR_CHANNELS: ['Twitter', 'Instagram', 'HP'],

  // ===== パスワード一覧カテゴリ =====
  PASSWORD_CATEGORIES: {
    sns:      { label: 'SNS・メールアドレス', color: '#e74c8b' },
    purchase: { label: '購買・印刷',         color: '#10b981' },
    server:   { label: 'サーバー・開発',     color: '#f59e0b' },
    other:    { label: 'その他',             color: '#8b8b8b' }
  },

  // ===== ログイン方法 =====
  // normal 以外はパスワード不要（外部アカウントで認証）
  // 新しいサービスを追加する場合はここに1行足すだけでよい
  LOGIN_TYPES: {
    normal:  { label: 'ID / パスワード',      social: false },
    google:  { label: 'Googleでログイン',     social: true,  color: '#db4437' },
    twitter: { label: 'X（Twitter）でログイン', social: true, color: '#000000' },
    apple:   { label: 'Appleでログイン',      social: true,  color: '#555555' },
    line:    { label: 'LINEでログイン',       social: true,  color: '#00b900' },
    other:   { label: 'その他（SSO等）',      social: true,  color: '#8b5cf6' }
  },

  // ===== ナビゲーション =====
  NAV_ITEMS: [
    { href: 'index.html',        label: 'ホーム',       page: 'home' },
    { href: 'events.html',       label: 'イベント',       page: 'events' },
    { href: 'members.html',      label: 'メンバー',     page: 'members' },
    { href: 'experiments.html', label: '実験ネタ',   page: 'experiments' },
    { href: 'guide.html',       label: 'ガイド',     page: 'guide' },
    // 全項目をそのまま並べる(入りきらない幅は横スクロール)。メンバーにはゴミ箱まで、管理者ログイン時はパスワード・設定も出る。
    // 最初の adminOnly 項目の手前に区切り線が入る
    { href: 'trash.html',       label: 'ゴミ箱',     page: 'trash' },
    { href: 'passwords.html',   label: 'パスワード', page: 'passwords', adminOnly: true },
    { href: 'settings.html',    label: '設定',       page: 'settings',  adminOnly: true }
  ],

  // ===== イベントカテゴリ =====
  EVENT_CATEGORIES: {
    normal:  { label: 'イベント',         short: 'イベント', bg: '#f8b4b4', text: '#7c2d2d', isMeeting: false },
    other:   { label: 'その他',           short: 'その他',   bg: '#86efac', text: '#14532d', isMeeting: false },
    general: { label: '全体ミーティング', short: '全体MTG', bg: '#93c5fd', text: '#1e3a5f', isMeeting: true },
    admin:   { label: '幹部ミーティング', short: '幹部MTG', bg: '#fde68a', text: '#78350f', isMeeting: true }
  },

  // ===== 実験カテゴリ（タブ） =====
  EXPERIMENT_CATEGORIES: {
    workshop: { label: '工作',       color: '#047857' },
    show:     { label: '実験ショー', color: '#b45309' },
    other:    { label: 'その他',     color: '#6d28d9' }
  },

  // ===== メンバー役職（統合表示） =====
  MEMBER_ROLES: [
    { value: 'アドバイザー',       color: '#b45309', category: 'adviser',     order: 0 },
    { value: 'コーディネーター',   color: '#047857', category: 'coordinator', order: 1 },
    { value: 'プロジェクトリーダー', color: '#6d28d9', category: 'member',    order: 2 },
  ],

  // ===== ホームに住みついている実験用ねずみ(mouse.js)のセリフ =====
  // ◆ 自由に書き換えてよい。1 行が 1 つのセリフ。増やす・消す・直すは、行を足し引きするだけ(最後の行以外は末尾に「,」)。
  // ◆ 語尾は「チュー」。長すぎると吹き出しがはみ出すので、40 文字前後までを目安にする。
  // ◆ このファイルは sw.js も読み込むので、ここには window や document を使う処理を書かない(文字の並びだけ)。
  MOUSE: {
    // 画面をクリックされたときの豆知識(科学と内輪ネタ。順番はランダムで、ひと巡りするまで同じものは出ない)
    FACTS: [
      // --- 僕の名前 ---
      '僕の名前を募集中だチュー!いい案を思いついたら、教えてチュー',

      // --- ネタ ---
      '僕は2026年12月16日生まれでチュー。永遠の1歳でチュー',
      'NISA枠で買った個別株が大暴落したでチュー。損切りしたときが底だったチュー',
      '何でもないようなことが～幸せなんだチュー～♪',
      '[豆知識]湘南キャンパスの周りの柵は、学生が建てたんでチュー',
      'このポータルサイトは2026年9月27日に開始されたチュー',
      '将来の夢は３次元になることだチュー',
      
      
      // --- 科学 ---
      'ネズミの前歯は一生のび続けるチュー。かじって削っているチュー',
      'ヒトとマウスは、ほとんどの遺伝子に対応するものがあるチュー。だから実験用マウスが活躍するチュー',
      '水は4℃でいちばん重くなるチュー。氷になると軽くなって、水に浮くチュー',
      '虹は、太陽を背にして雨粒の方を見ると見つかるチュー',
      'バナナは自然の放射線を少し出しているチュー。カリウム40のせいで、体には害がないチュー',
      'タコの心臓は3つあるチュー。ちょっとうらやましいチュー',
      'ミツバチは、ダンスで花のある方向と距離を仲間に伝えるチュー',


      // --- 内輪ネタ ---
      '許可願と報告書の期限は、ホームの「対応が必要」に出るチュー。ちゃんと見るチュー',
      '実験が失敗したら「データが取れた」と言うチュー。それが科学チュー',
      '振り返りは、記憶が新しいうちに書くチュー。3日後には忘れているチュー',
      '出欠の回答は、早めにすると喜ぶでチュー',
      '写真を撮ったら、アップロードを忘れないでチュー。あとで探すのは大変チュー',
      'イベント当日は、だいたい何かが足りないチュー。準備を怠らないことチュー',
      '片付けまでが実験チュー。次の活動日では箱の中を整理するチュー',
      '共通パスワードは、団体の外の人に教えちゃだめチュー',
    ],
    // 寝ているところを起こされたとき
    GREETINGS: [
      'ふあぁ…おはようチュー',
      'むにゃ…あ、起きたチュー',
      '呼んだ？呼んだよね？だチュー',
      'ごはんの時間チュー?',
      '大学生の朝は正午だチュー'
    ],
    // 転がっている最中
    ROLL: [
      'ころころチュー',
      'くるっチュー!',
      'まわる～まわる～よ世界は回る～♪だチュー',      
      '目が回るけど楽しいチュー',
      'ぐるぐるぐるぐるグルコサミン♪だチュー',      
      'どこまでも転がるチュー'
    ],
    // 連打されたとき
    STARTLED: [
      'つつかないでだチュー!',
      'コンボだチュー!',
      '好きな子にちょっかい出すタイプだチュー？',      
      '目が回るチュー…'

    ],
    // つかまれて持ち上げられたとき
    GRABBED: [
      'つかまったチュー!',
      'おろしてチュー!',
      '弱い者いじめをして楽しいかでチュー!',  
      '高いところは苦手チュー',
      'どこに連れて行くチュー?'
    ]
  }
};

// ---- ヘルパー（定義から派生する便利関数） ----

function getEventCategory(key) {
  return CONFIG.EVENT_CATEGORIES[key] || CONFIG.EVENT_CATEGORIES.normal;
}
// 全体会・幹部会などミーティング扱いのカテゴリか（書類期限・実験・担当の入力が要らない）
function isMeetingCategory(key) {
  const c = CONFIG.EVENT_CATEGORIES[key];
  return !!(c && c.isMeeting);
}
function getExperimentCategory(key) {
  return CONFIG.EXPERIMENT_CATEGORIES[key] || CONFIG.EXPERIMENT_CATEGORIES.other;
}
function getRoleDisplay(role) {
  if (!role) return null;
  const r = CONFIG.MEMBER_ROLES.find(x => x.value === role);
  if (r) return r;
  return { value: role, color: '#6b7280', category: 'member', order: 10 };
}
// 書類ステータスの select 色分けクラス（未知の値は「未提出」扱い）
function docStatusClass(def, value) {
  return (def[value] || def['']).cssClass || 'none';
}
