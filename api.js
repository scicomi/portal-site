/**
 * SciComi Site - API Client (Cloudflare Workers)
 *
 * スキーマ駆動: CONFIG.RESOURCE_NAMES に登録されたリソース名を自動認識。
 * Optimistic UI: save はローカルキャッシュを即更新し、サーバー呼び出しは裏で実行。
 *
 * 使い方:
 *   await api.auth(password)              → 認証
 *   await api.list('events')              → イベント一覧
 *   await api.listAll()                   → 全リソース一括取得
 *   await api.save('events', eventObj)    → 保存（楽観的UI対応）
 *   await api.delete('events', id)        → 削除
 */

// 接続先 API。通常は config.js の API_URL。
// ローカル開発用に、localhost で開いたページに限り、URL に ?api=http://127.0.0.1:8787 を付けて接続先を切り替えられる
// (localStorage に保存。?api=reset で解除)。公開サイト(GitHub Pages)では、第三者のリンクで接続先を
// 差し替えられてパスワードを奪われないよう、この切り替えは一切受け付けず、保存済みの値も消す。
const API_URL_OVERRIDE_KEY = 'scicomi_api_url_override';
function resolveApiUrl() {
  const base = (typeof CONFIG !== 'undefined' && CONFIG.API_URL) || '';
  const LOCAL_API = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
  try {
    if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
      localStorage.removeItem(API_URL_OVERRIDE_KEY);
      return base;
    }
    const q = new URLSearchParams(location.search).get('api');
    if (q === 'reset') localStorage.removeItem(API_URL_OVERRIDE_KEY);
    else if (q && LOCAL_API.test(q.replace(/\/$/, ''))) localStorage.setItem(API_URL_OVERRIDE_KEY, q.replace(/\/$/, ''));
    const saved = localStorage.getItem(API_URL_OVERRIDE_KEY);
    if (saved && LOCAL_API.test(saved)) { console.info('[api] 接続先を切り替えています: ' + saved); return saved; }
  } catch (_) {}
  return base;
}
const API_URL = resolveApiUrl();

// アップロード済みファイル(画像)の表示用 URL。
// 現在は Worker(R2)の公開 URL をそのまま使う。旧 Google Drive の閲覧ページ URL は <img> で表示できないため、
// サムネイル直リンクに変換する(Drive の既存ファイルが残っている場合の互換)。
function fileImageUrl(file, size) {
  const url = (file && file.url) || '';
  if (/drive\.google\.com/.test(url)) {
    const m = url.match(/\/d\/([-\w]{20,})/) || url.match(/[?&]id=([-\w]{20,})/);
    if (m) return 'https://drive.google.com/thumbnail?id=' + m[1] + '&sz=w' + (size || 400);
  }
  return url;
}
const TOKEN_KEY = (typeof CONFIG !== 'undefined' && CONFIG.TOKEN_KEY) || 'scicomi_portal_token';
const CACHE_KEY_PREFIX = (typeof CONFIG !== 'undefined' && CONFIG.CACHE_PREFIX) || 'scicomi_cache_';
const CACHE_SCHEMA = CONFIG.CACHE_SCHEMA;
const HOLIDAYS_CACHE_KEY = (typeof CONFIG !== 'undefined' && CONFIG.HOLIDAYS_CACHE_KEY) || 'scicomi_holidays_cache';
const HOLIDAYS_CACHE_TTL_MS = (typeof CONFIG !== 'undefined' && CONFIG.HOLIDAYS_TTL_MS) || (30 * 24 * 60 * 60 * 1000);

const RESOURCE_NAMES = (typeof CONFIG !== 'undefined' && CONFIG.RESOURCE_NAMES)
  || ['events', 'members', 'experiments'];

// API 呼び出しのタイムアウト（ms）。通常は 30 秒。uploadFile は 120 秒に、1MB あたり 10 秒を足す（大きいファイルを遅い回線でも送れるように）。
const API_TIMEOUT_MS = 30 * 1000;
const API_UPLOAD_TIMEOUT_MS = 120 * 1000;
const API_UPLOAD_TIMEOUT_PER_MB_MS = 10 * 1000;

const ADMIN_TOKEN_KEY = (typeof CONFIG !== 'undefined' && CONFIG.ADMIN_TOKEN_KEY) || 'scicomi_admin_token';
const ADMIN_TOKEN_TS_KEY = (typeof CONFIG !== 'undefined' && CONFIG.ADMIN_TOKEN_TS_KEY) || 'scicomi_admin_token_ts';
const ADMIN_TOKEN_TTL = (typeof CONFIG !== 'undefined' && CONFIG.ADMIN_TOKEN_TTL_MS) || (180 * 24 * 60 * 60 * 1000);

const api = {

  // ---- メンバー認証 ----
  getToken() { return localStorage.getItem(TOKEN_KEY) || ''; },
  setToken(t) { localStorage.setItem(TOKEN_KEY, t); },
  clearToken() { localStorage.removeItem(TOKEN_KEY); },

  async auth(password) {
    const res = await this._post({ action: 'auth', password });
    if (res.success && res.token) {
      this.setToken(res.token);
      return true;
    }
    return false;
  },

  // 統合ログイン: 入力パスワードからロールを判別。
  // 幹部パスワードなら管理者トークンも受け取り、自動で管理者モードになる。
  // 戻り値: { ok: boolean, role: 'admin' | 'member' | null, error?: string }(error はサーバーが返したコード。rate_limited など)
  async login(password) {
    const res = await this._post({ action: 'login', password });
    if (res.success && res.token) {
      this.setToken(res.token);
      // 一般パスワードでのログインなら、前回の幹部ログインの管理者トークンを残さない
      if (res.adminToken) this.setAdminToken(res.adminToken);
      else this.clearAdminToken();
      return { ok: true, role: res.role || 'member' };
    }
    return { ok: false, role: null, error: res.error || '' };
  },

  // ---- 管理者認証 ----
  getAdminToken() {
    const ts = parseInt(localStorage.getItem(ADMIN_TOKEN_TS_KEY), 10) || 0;
    if (Date.now() - ts > ADMIN_TOKEN_TTL) {
      this.clearAdminToken();
      return '';
    }
    return localStorage.getItem(ADMIN_TOKEN_KEY) || '';
  },
  setAdminToken(t) {
    localStorage.setItem(ADMIN_TOKEN_KEY, t);
    localStorage.setItem(ADMIN_TOKEN_TS_KEY, String(Date.now()));
  },
  clearAdminToken() {
    localStorage.removeItem(ADMIN_TOKEN_KEY);
    localStorage.removeItem(ADMIN_TOKEN_TS_KEY);
  },
  isAdmin() { return !!this.getAdminToken(); },

  async adminAuth(adminPassword) {
    const res = await this._post({ action: 'adminAuth', admin_password: adminPassword, token: this.getToken() });
    if (res.success && res.adminToken) {
      this.setAdminToken(res.adminToken);
      return true;
    }
    if (res.error === 'rate_limited') {
      const err = new Error('rate_limited');
      err.code = 'rate_limited';
      throw err;
    }
    return false;
  },

  adminLogout() { this.clearAdminToken(); },

  async adminGetConfig() {
    const res = await this._post({ action: 'adminGetConfig', token: this.getToken(), adminToken: this.getAdminToken() });
    if (!res.success) throw new Error(res.error || 'failed');
    return res.config;
  },

  // 公開設定（表示系のみ）。管理者でなくても取得できる＝全メンバーへ反映するために使う。
  async getPublicConfig() {
    const res = await this._post({ action: 'getPublicConfig', token: this.getToken() });
    if (!res.success) throw new Error(res.error || 'failed');
    return res.config;
  },

  async adminSetConfig(key, value) {
    const res = await this._post({ action: 'adminSetConfig', token: this.getToken(), adminToken: this.getAdminToken(), key, value });
    // invalid_value のときはサーバーの日本語 detail を優先して見せる
    if (!res.success) throw new Error(res.detail || res.error || 'failed');
    return true;
  },

  // ---- キャッシュ ----
  loadCache(resource) {
    try {
      const raw = localStorage.getItem(CACHE_KEY_PREFIX + resource);
      if (!raw) return null;
      const cached = JSON.parse(raw);
      // 形式の版が違う（古い JS が書いた）キャッシュは使わない。呼び出し側はキャッシュ無しとして取り直す
      if (!cached || cached.schema !== CACHE_SCHEMA) return null;
      return cached;
    } catch (_) { return null; }
  },

  saveCache(resource, items) {
    const key = CACHE_KEY_PREFIX + resource;
    let body;
    try {
      body = JSON.stringify({ items, timestamp: Date.now(), schema: CACHE_SCHEMA });
      localStorage.setItem(key, body);
      return;
    } catch (e) {
      if (!body || e.name !== 'QuotaExceededError') return;
    }
    // 容量超過: 他のキャッシュを古いものから 1 つずつ消して、入るまで繰り返す（入らなければ保存を諦める）
    while (this._evictOldestCache(key)) {
      try {
        localStorage.setItem(key, body);
        return;
      } catch (_) {}
    }
  },

  // CACHE_KEY_PREFIX で始まるキャッシュのうち、exceptKey 以外で最も古いものを 1 つ消す。消せたら true。
  // votes など RESOURCE_NAMES 以外や、形式の版が古くて読めないキャッシュも対象（読めないものが最優先で消える）
  _evictOldestCache(exceptKey) {
    let oldestKey = null;
    let oldestTs = Infinity;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || k.indexOf(CACHE_KEY_PREFIX) !== 0 || k === exceptKey) continue;
        let ts = 0;
        try { ts = Number(JSON.parse(localStorage.getItem(k)).timestamp) || 0; } catch (_) {}
        if (ts < oldestTs) { oldestTs = ts; oldestKey = k; }
      }
      if (!oldestKey) return false;
      localStorage.removeItem(oldestKey);
      return true;
    } catch (_) {
      return false;
    }
  },

  // CACHE_KEY_PREFIX で始まるキャッシュをすべて消す（RESOURCE_NAMES 以外の votes なども含む）。
  // ログアウト・セッション切れのときに、出欠などのデータが端末に残らないようにするため。
  clearAllCache() {
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.indexOf(CACHE_KEY_PREFIX) === 0) keys.push(k);
      }
      keys.forEach(k => localStorage.removeItem(k));
    } catch (_) {}
  },

  async loadHolidaysCached() {
    try {
      const raw = localStorage.getItem(HOLIDAYS_CACHE_KEY);
      if (raw) {
        const obj = JSON.parse(raw);
        if (Date.now() - obj.timestamp < HOLIDAYS_CACHE_TTL_MS) return obj.data;
      }
    } catch (_) {}
    let data;
    try {
      const res = await fetch('https://holidays-jp.github.io/api/v1/date.json');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      data = await res.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('形式が正しくありません');
    } catch (e) { console.warn('祝日データを取得できませんでした:', e && e.message); return {}; }
    // 端末に保存できなくても（容量超過・保存禁止）、取得できた祝日はこの表示に使う
    try { localStorage.setItem(HOLIDAYS_CACHE_KEY, JSON.stringify({ data, timestamp: Date.now() })); } catch (_) {}
    return data;
  },

  // ---- CRUD ----
  async list(resource) {
    const res = await this._post({ action: 'list', resource, token: this.getToken() });
    if (!res.success) throw new Error(res.error || 'list failed');
    return res.items || [];
  },

  async listAll() {
    const res = await this._post({ action: 'listAll', token: this.getToken() });
    if (!res.success) throw new Error(res.error || 'listAll failed');
    const result = {};
    RESOURCE_NAMES.forEach(r => { result[r] = res[r] || []; });
    // 出欠投票も同じレスポンスで受け取る（追加往復の削減）。
    result.votes = Array.isArray(res.votes) ? res.votes : [];
    return result;
  },

  async save(resource, item) {
    const res = await this._post({
      action: 'save', resource,
      token: this.getToken(), item
    });
    if (!res.success) {
      console.error('save failed:', res);
      throw apiFailure(res, 'save failed');
    }
    if (!res.item) {
      console.warn('server did not return item; falling back to local item.');
      return { ...item };
    }
    return res.item;
  },

  // 管理者だけが見られるファイル(パスワード一覧の写真)を、管理者トークン付きで取得して、表示用の blob: URL にして返す。
  // <img src> や <a href> は Authorization ヘッダーを付けられないので、fetch で取る。使い終わったら URL.revokeObjectURL で解放する。
  async fetchPrivateFileUrl(url) {
    const res = await fetch(url, { headers: { Authorization: 'Bearer ' + this.getAdminToken() }, cache: 'no-store', referrerPolicy: 'no-referrer' });
    if (!res.ok) throw new Error('private file fetch failed: ' + res.status);
    return URL.createObjectURL(await res.blob());
  },

  // ファイルを 1 つアップロードする。本文にファイルそのものを入れて POST /upload に送る(base64 にしないので、
  // 大きいファイルも送れる。上限はサーバーの設定 file_max_mb)。進み具合は onProgress(0〜1)で受け取れる。
  // fetch は送信の進み具合を取れないので XMLHttpRequest を使う。失敗の扱いは _postOnce と同じ。
  uploadFile(file, opts) {
    const onProgress = opts && typeof opts.onProgress === 'function' ? opts.onProgress : null;
    const payload = { action: 'uploadFile' };   // エラーログの記録用
    const started = Date.now();
    const timeoutMs = API_UPLOAD_TIMEOUT_MS + Math.ceil((file.size || 0) / (1024 * 1024)) * API_UPLOAD_TIMEOUT_PER_MB_MS;
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', API_URL.replace(/\/+$/, '') + '/upload');
      xhr.timeout = timeoutMs;
      xhr.setRequestHeader('Authorization', 'Bearer ' + this.getToken());
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name || 'file'));
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      if (opts && opts.private) xhr.setRequestHeader('X-File-Private', '1');   // 管理者だけが見られるファイルにする(パスワード一覧の写真)
      if (onProgress && xhr.upload) {
        xhr.upload.onprogress = ev => { if (ev.lengthComputable && ev.total > 0) onProgress(ev.loaded / ev.total); };
      }
      const networkError = timedOut => {
        this._logErr(payload, 'NETWORK_UNREACHABLE', { ms: Date.now() - started, status: xhr.status, exc: timedOut ? ('timeout ' + timeoutMs + 'ms') : 'xhr error' });
        const err = new Error('NETWORK_UNREACHABLE');
        err.code = 'NETWORK_UNREACHABLE';
        if (timedOut) err.timedOut = true;
        reject(err);
      };
      xhr.onerror = () => networkError(false);
      xhr.ontimeout = () => networkError(true);
      xhr.onload = () => {
        // 100MB を超える本文は、Cloudflare が Worker に届く前に 413 で断る(本文は JSON でない)
        if (xhr.status === 413) {
          const err = new Error('ファイルが大きすぎるため、アップロードできません。');   // humanizeApiError は既定で message を出す
          err.code = 'file_too_large';
          reject(err);
          return;
        }
        let res;
        try { res = JSON.parse(xhr.responseText); } catch (_) {
          this._logErr(payload, 'BAD_RESPONSE', { ms: Date.now() - started, status: xhr.status, body: String(xhr.responseText || '').replace(/\s+/g, ' ').slice(0, 150) });
          const err = new Error('BAD_RESPONSE');
          err.code = 'BAD_RESPONSE';
          reject(err);
          return;
        }
        if (!res.success && res.error === 'unauthorized') {
          this._logErr(payload, 'unauthorized', { ms: Date.now() - started });
          reject(this._handleUnauthorized());
          return;
        }
        if (!res.success) {
          const err = new Error(res.detail || res.error || 'upload failed');   // detail: サーバーの説明(サイズ超過など)
          err.code = res.error || '';
          reject(err);
          return;
        }
        if (onProgress) onProgress(1);
        resolve(res.file);
      };
      xhr.send(file);
    });
  },

  async deleteFile(driveId) {
    const res = await this._post({
      action: 'deleteFile',
      token: this.getToken(),
      adminToken: this.getAdminToken(),
      driveId
    });
    if (!res.success) {
      if (res.error === 'admin_required') throw new Error('ADMIN_REQUIRED');
      throw new Error(res.error || 'delete file failed');
    }
    return true;
  },

  // 保存しなかったアップロードの実体を消す(メンバーも可)。どこからも参照されていないファイルだけをサーバーが消す。
  // 消したら true、参照されていたので消さなかったら false(どちらも成功)。
  async discardUpload(driveId) {
    const res = await this._post({ action: 'discardUpload', token: this.getToken(), driveId });
    if (!res.success) throw new Error(res.error || 'discard upload failed');
    return !!res.deleted;
  },

  // 削除。ガイド以外はゴミ箱へ入る(メンバーも可)。ゴミ箱の ID(trashId)を返す(元に戻すのに使う)。ガイドは true。
  async delete(resource, id) {
    const res = await this._post({
      action: 'delete', resource,
      token: this.getToken(),
      adminToken: this.getAdminToken(),
      id
    });
    if (!res.success) {
      if (res.error === 'admin_required') throw new Error('ADMIN_REQUIRED');
      console.error('delete failed:', res);
      throw new Error(res.error || 'delete failed');
    }
    return res.trashId || true;
  },

  // ---- ストレージの使用量(ホームの円グラフ) ----
  async getStorageUsage() {
    const res = await this._post({ action: 'getStorageUsage', token: this.getToken() });
    if (!res.success) throw apiFailure(res, 'getStorageUsage failed');
    return res.usage;
  },

  // ---- ゴミ箱 ----
  // パスワード一覧の分は、管理者トークンがあるときだけ返る。
  async listTrash() {
    const res = await this._post({ action: 'listTrash', token: this.getToken(), adminToken: this.getAdminToken() });
    if (!res.success) throw new Error(res.error || 'listTrash failed');
    return res.items || [];
  },

  // 戻す。{ resource, item } を返す。戻した種類のキャッシュは捨てる(各ページが取り直す)。
  async restoreTrash(id) {
    const res = await this._post({ action: 'restoreTrash', token: this.getToken(), adminToken: this.getAdminToken(), id });
    if (!res.success) throw new Error(res.error || 'restoreTrash failed');
    try { localStorage.removeItem(CACHE_KEY_PREFIX + res.resource); } catch (_) {}
    return { resource: res.resource, item: res.item };
  },

  // 完全に削除する(ファイル実体も消える)。
  async purgeTrash(id) {
    const res = await this._post({ action: 'purgeTrash', token: this.getToken(), adminToken: this.getAdminToken(), id });
    if (!res.success) throw new Error(res.error || 'purgeTrash failed');
    return true;
  },

  // ---- プッシュ通知（pwa.js が使う。宛先 endpoint はサーバーから返らない） ----
  async pushSubscribe(subscription, memberId) {
    const res = await this._post({ action: 'pushSubscribe', token: this.getToken(), subscription, memberId: memberId || '', topics: ['events'] });
    if (!res.success) throw apiFailure(res, 'pushSubscribe failed');
    return true;
  },

  // ログアウト後・トークン切れでも解除できるよう、トークンは送らない（宛先を知っていることが条件）
  async pushUnsubscribe(endpoint) {
    const res = await this._post({ action: 'pushUnsubscribe', endpoint });
    if (!res.success) throw apiFailure(res, 'pushUnsubscribe failed');
    return true;
  },

  async pushTest(endpoint) {
    const res = await this._post({ action: 'pushTest', token: this.getToken(), endpoint });
    if (!res.success) throw apiFailure(res, 'pushTest failed');
    return true;
  },

  // 管理者向け: 登録台数だけ（{ enabled, total, byLabel, pending }）
  async pushStats() {
    const res = await this._post({ action: 'pushStats', token: this.getToken(), adminToken: this.getAdminToken() });
    if (!res.success) throw apiFailure(res, 'pushStats failed');
    return res;
  },

  // ---- Teams への通知（イベント詳細のボタン。送信先が未設定なら { enabled: false }） ----
  // { enabled, state: 'none'|'pending'|'sent'|'failed', sentAt, changed: [前回から変わった項目の名前] }
  async teamsStatus(eventId) {
    const res = await this._post({ action: 'teamsStatus', token: this.getToken(), eventId });
    if (!res.success) throw apiFailure(res, 'teamsStatus failed');
    return res;
  },

  // 送信済みなら前回からの変更を、そうでなければ新規のカードを、今すぐ送る。{ sent, kind, changed }
  async teamsNotify(eventId) {
    const res = await this._post({ action: 'teamsNotify', token: this.getToken(), eventId });
    if (!res.success) throw apiFailure(res, 'teamsNotify failed');
    return res;
  },

  // ---- 振り返りの要約（AI が生成。実験・イベントの詳細ページ。サーバーの GEMINI_ENABLED がオフなら { enabled: false }） ----
  // targetType: 'experiments' | 'events'。{ enabled, entryCount, minEntries, summary, sourceCount, generatedAt, stale, state, canRegenerate }
  async getReflectionSummary(targetType, id) {
    const res = await this._post({ action: 'getReflectionSummary', token: this.getToken(), targetType, id });
    if (!res.success) throw apiFailure(res, 'getReflectionSummary failed');
    return res;
  },

  // その場で作り直す（1 件 1 日 1 回）。返す形は getReflectionSummary と同じ（中身が変わっていなければ unchanged: true）
  async regenerateReflectionSummary(targetType, id) {
    const res = await this._post({ action: 'regenerateReflectionSummary', token: this.getToken(), targetType, id });
    if (!res.success) throw apiFailure(res, 'regenerateReflectionSummary failed');
    return res;
  },

  // ---- ガイド（閲覧はメンバーも可、書き込みは管理者のみ） ----
  // 保存には管理者トークンが要る（save は管理者トークンを送らないので、専用の関数にしてある）。
  async saveGuide(item) {
    const res = await this._post({
      action: 'save', resource: 'guides',
      token: this.getToken(), adminToken: this.getAdminToken(), item
    });
    if (!res.success) {
      console.error('saveGuide failed:', res);
      if (res.error === 'admin_required') throw new Error('ADMIN_REQUIRED');
      throw apiFailure(res, 'save guide failed');
    }
    return res.item || { ...item };
  },

  // ---- パスワード一覧（管理者専用リソース） ----
  // 閲覧・追加・編集・削除すべてに管理者トークンを添付する。
  async listPasswords() {
    const res = await this._post({
      action: 'list', resource: 'passwords',
      token: this.getToken(), adminToken: this.getAdminToken()
    });
    if (!res.success) {
      if (res.error === 'admin_required') throw new Error('ADMIN_REQUIRED');
      throw new Error(res.error || 'list passwords failed');
    }
    return res.items || [];
  },

  async savePassword(item) {
    const res = await this._post({
      action: 'save', resource: 'passwords',
      token: this.getToken(), adminToken: this.getAdminToken(), item
    });
    if (!res.success) {
      if (res.error === 'admin_required') throw new Error('ADMIN_REQUIRED');
      if (res.error === 'conflict') throw new Error('conflict');
      throw apiFailure(res, 'save password failed');
    }
    return res.item || { ...item };
  },

  async deletePassword(id) {
    // delete アクションは既に管理者トークンを送る
    return this.delete('passwords', id);
  },

  // ---- イベント投票 ----
  async getEventVotes(eventId) {
    const res = await this._post({
      action: 'getEventVotes',
      token: this.getToken(),
      eventId
    });
    if (!res.success) throw new Error(res.error || 'getEventVotes failed');
    return res.votes || [];
  },

  async submitVote(vote) {
    const payload = {
      action: 'submitVote',
      token: this.getToken(),
      vote
    };
    // 締切後の修正は管理者のみ許可されるため、持っていれば管理者トークンも添える
    const adminToken = this.getAdminToken();
    if (adminToken) payload.adminToken = adminToken;
    const res = await this._post(payload);
    if (!res.success) throw new Error(res.error || 'submitVote failed');
    return res.vote;
  },

  // 読み取り系のみ、一時的な障害（通信断・サーバーの HTML エラーページ・不正応答）を自動リトライする。
  // 書き込み系は二重実行や conflict 誤判定を避けるためリトライしない。
  async _post(payload) {
    const retryable = ['list', 'listAll', 'getEventVotes', 'getPublicConfig'].indexOf(payload && payload.action) >= 0;
    const maxAttempts = retryable ? 3 : 1;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this._postOnce(payload);
      } catch (e) {
        const transient = e && (e.code === 'NETWORK_UNREACHABLE' || e.code === 'HTML_RESPONSE' || e.code === 'BAD_RESPONSE');
        if (!transient || attempt >= maxAttempts) throw e;
        await new Promise(r => setTimeout(r, 1000 * attempt));
      }
    }
  },

  // 同期エラーの原因調査用ログ（直近30件を localStorage に保持。api.getErrorLog() / api.errorLogText() で確認）
  _logErr(payload, code, info) {
    try {
      const list = JSON.parse(localStorage.getItem('scicomi_err_log') || '[]');
      list.push(Object.assign({
        t: new Date().toISOString(),
        action: payload && payload.action,
        code,
        online: navigator.onLine,
        ua: navigator.userAgent.slice(0, 120)
      }, info));
      localStorage.setItem('scicomi_err_log', JSON.stringify(list.slice(-30)));
    } catch (_) {}
  },
  getErrorLog() {
    try { return JSON.parse(localStorage.getItem('scicomi_err_log') || '[]'); } catch (_) { return []; }
  },
  errorLogText() { return JSON.stringify(this.getErrorLog(), null, 1); },

  // トークンが失効していたとき: ログイン情報とキャッシュを消して、再ログインの画面を出す。投げるエラーを返す
  _handleUnauthorized() {
    this.clearToken();
    this.clearAdminToken();   // メンバーとして失効したなら管理者モードも引き継がない
    this.clearAllCache();
    if (typeof showPasswordModal === 'function') {
      showPasswordModal(() => location.reload(), humanizeApiError({ code: 'unauthorized' }));
    } else {
      location.reload();
    }
    const err = new Error('unauthorized');
    err.code = 'unauthorized';
    err.handled = true;
    return err;
  },

  async _postOnce(payload) {
    let res, text;
    const started = Date.now();
    // 回線が半死のときに応答待ちで固まらないよう、タイムアウトを設ける（30 秒。ファイルのアップロードは uploadFile が別に持つ）。
    // タイムアウトは通信断（NETWORK_UNREACHABLE）と同じ扱い。読み取り系は自動リトライされる。
    const timeoutMs = API_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      text = await res.text();
    } catch (e) {
      const timedOut = controller.signal.aborted;
      this._logErr(payload, 'NETWORK_UNREACHABLE', {
        ms: Date.now() - started, status: res && res.status,
        exc: timedOut ? ('timeout ' + timeoutMs + 'ms') : String(e && e.message || e).slice(0, 80)
      });
      const err = new Error('NETWORK_UNREACHABLE');
      err.code = 'NETWORK_UNREACHABLE';
      if (timedOut) err.timedOut = true;
      throw err;
    } finally {
      clearTimeout(timer);
    }
    try {
      const parsed = JSON.parse(text);
      if (!parsed.success && parsed.error === 'unauthorized') {
        this._logErr(payload, 'unauthorized', { ms: Date.now() - started });
        throw this._handleUnauthorized();
      }
      return parsed;
    } catch (e) {
      if (e.code === 'unauthorized') throw e;
      const looksHtml = /^\s*<(!doctype|html)/i.test(text || '');
      this._logErr(payload, looksHtml ? 'HTML_RESPONSE' : 'BAD_RESPONSE', {
        ms: Date.now() - started, status: res && res.status, finalUrl: res && res.url && res.url.slice(0, 80),
        body: (text || '').replace(/\s+/g, ' ').slice(0, 150)
      });
      if (looksHtml) {
        const err = new Error('HTML_RESPONSE');
        err.code = 'HTML_RESPONSE';
        throw err;
      }
      const err = new Error('BAD_RESPONSE');
      err.code = 'BAD_RESPONSE';
      err.detail = (text || '').slice(0, 120);
      throw err;
    }
  }
};

// 保存の失敗を Error にする。message はエラーコード（isConflictError などが見る）、detail はサーバーの補足（大きすぎた列名など）
function apiFailure(res, fallback) {
  const err = new Error(res.error || fallback);
  err.code = res.error || '';
  if (res.detail) err.detail = res.detail;
  return err;
}

// ---- API エラーを人間向けの日本語に変換（UI 表示用） ----
function humanizeApiError(e) {
  const code = (e && (e.code || e.message)) || '';
  switch (code) {
    case 'HTML_RESPONSE':
      return 'サーバーが HTML を返しました。一時的な混雑の場合は、少し待って再読み込みしてください。続く場合は、'
        + '①config.js の API_URL が正しいか'
        + '②サーバー（Cloudflare Workers）が動いているか（https://www.cloudflarestatus.com/ も参照）'
        + '③ブラウザの強制再読込（Ctrl+Shift+R）で古い設定が残っていないか、を確認してください。';
    case 'NETWORK_UNREACHABLE':
      return 'ネットワークに接続できません。通信環境を確認してください。';
    case 'unauthorized':
      return 'セッションの有効期限が切れました。再ログインしてください。';
    case 'ADMIN_REQUIRED':
    case 'admin_required':
      return '幹部の認証が必要です。右上のメニューから管理者モードにしてください。';
    case 'rate_limited':
      return 'ログインの失敗が続いたため、しばらくログインできません。10分ほど待ってから、もう一度お試しください。';
    case 'internal_error':
      // サーバー内部のエラー。Cloudflare の無料枠（1 日の上限）を超えたときも、この形で返る
      return 'サーバーでエラーが起きました。しばらく待ってから、もう一度お試しください。続く場合は、無料枠の上限を超えている可能性があるので、管理者に連絡してください。';
    case 'conflict':
      // refreshed: 画面側がすでに最新を読み込み直したとき（experiment-detail.js の persistCurrentExp）
      return e.refreshed
        ? '他の人が先に更新したため、最新の内容を読み込みました。もう一度保存してください。'
        : '他の人が先に更新しました。ページを再読み込みしてから、もう一度お試しください。';
    case 'too_large':
      return '内容が長すぎるため保存できません。文章を短くするか、分けて保存してください。' + (e.detail ? '（項目: ' + e.detail + '）' : '');
    case 'feature_disabled':
      return 'この機能は現在使えません（管理者がまだ設定していません）。';
    case 'invalid_subscription':
      return 'この端末の通知の情報が正しくありません。通知をオフにしてから、もう一度オンにしてください。';
    case 'too_soon':
      return '続けて送ることはできません。1分ほど待ってから、もう一度お試しください。';
    case 'push_failed':
      return '通知を送れませんでした。' + (e.detail ? '（' + e.detail + '）' : '');
    case 'teams_failed':
      return 'Teams に送れませんでした。しばらく待ってから、もう一度お試しください。続く場合は、管理者に連絡してください。' + (e.detail ? '（' + e.detail + '）' : '');
    // 振り返りの要約（AI）
    case 'regenerate_limit':
      return 'まとめの作り直しは、1 件につき 1 日 1 回までです。明日もう一度お試しください。';
    case 'not_enough_entries':
      return 'まとめは、振り返りが 3 件以上になると作れます。';
    case 'invalid_output':
      return 'AI の返事が正しい形ではなかったため、まとめを作れませんでした。明日もう一度お試しください。';
    case 'RATE_LIMIT_MINUTE':
    case 'MODEL_OVERLOADED':
      return 'AI が混み合っています。1 分ほど待ってから、もう一度お試しください。';
    case 'RATE_LIMIT_DAILY':
      return 'AI の今日の利用上限（無料枠）に達しました。明日もう一度お試しください。';
    case 'TIMEOUT':
    case 'NETWORK_ERROR':
      return 'AI からの返事がありませんでした。しばらく待ってから、もう一度お試しください。';
    case 'gemini_key_not_configured':
    case 'API_KEY_INVALID':
    case 'API_FORBIDDEN':
    case 'MODEL_NOT_FOUND':
      return 'AI の設定に問題があるため、まとめを作れません。管理者に連絡してください。';
    case 'BAD_RESPONSE':
      return 'サーバーからの応答を解釈できませんでした。' + (e.detail ? '（' + e.detail + '…）' : '');
    default:
      return (e && e.message) ? e.message : String(e);
  }
}
