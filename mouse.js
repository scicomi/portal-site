/**
 * 実験用ねずみ「ゴーグルねずみ」(全ページに出る飾り)
 *
 * - 最初は画面の右下(スマホ幅では左下)で寝ている。画面を触る・クリックすると起きる
 * - 起きている間は、30〜60 秒に 1 回、近くを歩く / 顔だけになって転がる / その場でくるっと回る。
 *   画面を触っている間(最後の操作から 6 秒)は動かず、カーソルの近くと画面の中央には自分から行かない
 * - アカウントメニューで「動く / 寝てるだけ / 隠す」を切り替えられる(寝てるだけ: 自分では動かず、クリックしたときだけ起きて話す)
 * - クリックすると豆知識をしゃべる。1.8 秒以内に 5 回押すとびっくりして回る(回っている間のクリックは無視する)
 * - つかんでドラッグすると、好きな場所へ動かせる
 * - 60 秒さわらないと、その場で寝る
 * - 位置と寝起きは localStorage に覚えて、ページを移っても同じ場所から始める(端末の表示設定。ログアウトでは消さない)
 * - 入力欄に文字を打っているときは動かない。「動きを減らす」設定のときは歩かない
 * - 3 段階の切り替えは端末ごとに覚える(app.js の account-mouse-btn)
 *
 * セリフは config.js の CONFIG.MOUSE(ここは動きだけ)。見た目は mouse.css、いじってよい数値は下の定数。
 * API・DB・Worker は使わない。
 */
(function () {
  'use strict';
  if (!document.body || typeof CONFIG === 'undefined' || !CONFIG.MOUSE) return;

  // ===== いじってよい数値 =====
  const IDLE_SLEEP_MS = 60 * 1000;          // 何も触られなかったら寝るまでの時間
  const ACT_MIN_MS = 30000;                 // 起きている間、次の動きまでの待ち時間(最短)
  const ACT_MAX_MS = 60000;                 //   〃(最長)
  const QUIET_MS = 6000;                    // 画面を触っている間(最後の操作からこの時間)は動かない。静かになってから動く
  const PTR_AVOID = 200;                    // カーソルのこの近く(px)には、自分から行かない
  const CENTER_W = 0.5, CENTER_H = 0.5;     // 画面の中央のこの割合の領域には、自分から行かない(読んでいる所を隠さないため)
  const WALK_MIN = 40, WALK_MAX = 130;      // 1 回に歩く距離の範囲(px)
  const ROLL_MIN = 60, ROLL_MAX = 170;      // 1 回に転がる距離の範囲(px)
  const WALK_SPEED = 80;                    // 歩く速さ(px/秒)
  const ROLL_SPEED = 230;                   // 転がる速さ(px/秒)
  const SPIN_MS = 1100;                     // その場でくるっと回る時間
  const SPIN_TURNS = 2;                     // 回る回数
  const MARGIN = 8;                         // 画面の端に寄れる限界
  const MODE_KEY = 'scicomi_mouse_mode';    // 動く('active')/ 寝てるだけ('calm')/ 隠す('hidden')を覚える localStorage のキー(端末の表示設定。ログアウトでは消さない)
  const HIDE_KEY = 'scicomi_mouse_hidden';  // 以前の「隠す」だけのキー(あれば 'hidden' として引き継いで消す)
  const STATE_KEY = 'scicomi_mouse_state';  // 位置と寝起きを覚えるキー(同上)
  const DRAG_THRESHOLD = 6;                 // これ以上動かしたらクリックではなくドラッグ(px)
  const STARTLE_CLICKS = 5;                 // 連打とみなす回数
  const STARTLE_WINDOW_MS = 1800;           // この時間内に STARTLE_CLICKS 回押されたら連打

  const L = CONFIG.MOUSE;
  const reduceMq = window.matchMedia('(prefers-reduced-motion: reduce)');

  const SVG = `
<svg class="sc-mouse-fig" viewBox="0 0 120 120" aria-hidden="true" focusable="false">
 <g class="m-all">
  <g class="m-body">
   <path d="M88 96 Q114 96 108 70 Q105 60 112 54" fill="none" stroke="#ED93B1" stroke-width="4" stroke-linecap="round"/>
   <ellipse cx="60" cy="92" rx="28" ry="19" fill="#fff" stroke="#5F5E5A" stroke-width="2"/>
   <ellipse class="m-foot-l" cx="46" cy="110" rx="8" ry="4" fill="#F4C0D1" stroke="#5F5E5A" stroke-width="1.5"/>
   <ellipse class="m-foot-r" cx="74" cy="110" rx="8" ry="4" fill="#F4C0D1" stroke="#5F5E5A" stroke-width="1.5"/>
  </g>
  <g class="m-head">
   <g class="m-ear"><circle cx="36" cy="40" r="13" fill="#fff" stroke="#5F5E5A" stroke-width="2"/><circle cx="36" cy="40" r="7" fill="#F4C0D1"/></g>
   <g class="m-ear"><circle cx="84" cy="40" r="13" fill="#fff" stroke="#5F5E5A" stroke-width="2"/><circle cx="84" cy="40" r="7" fill="#F4C0D1"/></g>
   <ellipse cx="60" cy="64" rx="30" ry="25" fill="#fff" stroke="#5F5E5A" stroke-width="2"/>
   <path d="M31 54 Q60 46 89 54" fill="none" stroke="#444441" stroke-width="5"/>
   <circle cx="47" cy="52" r="8" fill="#B5D4F4" stroke="#444441" stroke-width="2.5"/>
   <circle cx="73" cy="52" r="8" fill="#B5D4F4" stroke="#444441" stroke-width="2.5"/>
   <path d="M43 50 L47 47 M69 50 L73 47" stroke="#fff" stroke-width="2" stroke-linecap="round"/>
   <g class="m-eye-open"><circle cx="50" cy="70" r="3" fill="#2C2C2A"/><circle cx="70" cy="70" r="3" fill="#2C2C2A"/></g>
   <g class="m-eye-closed"><path d="M45 70 Q50 74 55 70 M65 70 Q70 74 75 70" fill="none" stroke="#2C2C2A" stroke-width="2" stroke-linecap="round"/></g>
   <circle cx="60" cy="76" r="3" fill="#ED93B1"/>
   <path d="M56 81 Q60 84 64 81" fill="none" stroke="#5F5E5A" stroke-width="1.5" stroke-linecap="round"/>
   <path d="M38 76 L22 73 M38 80 L22 82 M82 76 L98 73 M82 80 L98 82" stroke="#888780" stroke-width="1.2" stroke-linecap="round"/>
  </g>
  <text class="m-zzz" x="94" y="30" font-size="16" fill="#888780">z</text>
 </g>
</svg>`;

  const root = document.createElement('div');
  root.className = 'sc-mouse is-sleep';
  root.innerHTML =
    '<div class="sc-mouse-bubble" role="status" aria-live="polite" hidden></div>' +
    '<button type="button" class="sc-mouse-btn" aria-label="実験用ねずみ。押すと豆知識を話します">' + SVG + '</button>';
  document.body.appendChild(root);
  const btn = root.querySelector('.sc-mouse-btn');
  const bubble = root.querySelector('.sc-mouse-bubble');
  const fig = root.querySelector('.sc-mouse-fig');
  const head = root.querySelector('.m-head');

  // ===== 状態 =====
  let x = 0, y = 0;               // 左上の位置(画面の座標)
  let tx = 0, ty = 0;             // 行き先
  let mode = 'idle';              // idle / walk / roll / spin
  let asleep = true;
  let sleepPending = false;       // 寝に帰る途中
  let talking = false;            // 豆知識をしゃべっている間は動かない
  let flip = 1, rot = 0, ball = 0, yOff = 0, spinT = 0;
  let startled = false;           // 連打でびっくりして回っている間。この間のクリックは無視する
  let drag = null;                // つかんでいる間の情報
  let pref = 'active';            // 表示のモード: active(動く)/ calm(寝てるだけ)/ hidden(隠す)
  let ptr = null;                 // 最後に見たカーソル(指)の位置 [x, y]
  let suppressClick = false;      // ドラッグの後に出るクリックを無視する
  let onArrive = null;
  let lastPoke = Date.now();
  let clicks = [];
  let raf = 0, lastT = 0, actT = 0, bubbleT = 0;
  let bag = [];

  const size = () => root.offsetWidth || 84;
  const pick = a => (Array.isArray(a) && a.length ? a[Math.floor(Math.random() * a.length)] : 'チュー');
  const typing = () => {
    const a = document.activeElement;
    return !!(a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)));
  };
  // 初めて出るときの位置。スマホ幅は、右下の「＋」ボタン(.fab)を隠さないよう左下にする
  const restSpot = () => [innerWidth <= 600 ? 14 : innerWidth - size() - 14, innerHeight - size() - 10];
  const clampX = v => Math.max(MARGIN, Math.min(v, innerWidth - size() - MARGIN));
  const clampY = v => Math.max(MARGIN, Math.min(v, innerHeight - size() - MARGIN));
  // 今いる場所から minDist〜maxDist px 離れた、画面内の点を選ぶ(1 回の移動を短くするため、全画面からは選ばない)。
  // 候補を 16 個出し、「カーソルの近くでなく、画面の中央でもない」ものをランダムに選ぶ。全部だめなら、中央から遠いものを選ぶ。
  function randomSpot(minDist, maxDist) {
    const s = size();
    let best = null, bestScore = -Infinity;
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * Math.PI * 2, d = minDist + Math.random() * (maxDist - minDist);
      const p = [clampX(x + Math.cos(a) * d), clampY(y + Math.sin(a) * d)];
      if (Math.hypot(p[0] - x, p[1] - y) < minDist * 0.7) continue;   // 画面の端で潰れて近すぎる候補は捨てる
      const cx = p[0] + s / 2, cy = p[1] + s / 2;
      const c = Math.max(Math.abs(cx - innerWidth / 2) / (innerWidth * CENTER_W / 2), Math.abs(cy - innerHeight / 2) / (innerHeight * CENTER_H / 2));   // 1 未満なら中央の領域の中
      const nearPtr = ptr && Math.hypot(cx - ptr[0], cy - ptr[1]) < PTR_AVOID;
      const score = (c >= 1 ? 100 : c * 10) - (nearPtr ? 1000 : 0) + Math.random();
      if (score > bestScore) { bestScore = score; best = p; }
    }
    return best || [x, y];
  }

  // ===== 描画 =====
  function render() {
    root.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y + yOff) + 'px,0)';
    fig.style.transform = flip < 0 ? 'scaleX(-1)' : '';
    // 顔だけで転がるときは、体が消えた分だけ顔を下げ、顔の中心で回す
    head.setAttribute('transform', ball > 0.001 || rot !== 0
      ? 'translate(0 ' + (22 * ball).toFixed(1) + ') rotate(' + rot.toFixed(1) + ' 60 64)' : '');
    if (!bubble.hidden) placeBubble();
  }

  function placeBubble() {
    const bw = bubble.offsetWidth || 200, cx = x + size() / 2;
    const left = cx - bw / 2 < 8, right = !left && cx + bw / 2 > innerWidth - 8;
    bubble.classList.toggle('is-left', left);
    bubble.classList.toggle('is-right', right);
    bubble.classList.toggle('is-below', y < (bubble.offsetHeight || 40) + 16);
  }

  function setMode(m) {
    mode = m;
    root.classList.toggle('is-walk', m === 'walk');
    root.classList.toggle('is-roll', m === 'roll' || m === 'spin');
    root.classList.toggle('is-spin', m === 'spin');
  }

  // ===== アニメーションのループ(動いているときだけ回す) =====
  function ensureLoop() {
    if (raf || root.hidden) return;
    lastT = performance.now();
    raf = requestAnimationFrame(frame);
  }
  function frame(t) {
    const dt = Math.min(0.05, (t - lastT) / 1000);
    lastT = t;
    update(dt);
    render();
    const busy = mode !== 'idle' || ball > 0.001 || rot !== 0 || yOff !== 0;
    raf = busy ? requestAnimationFrame(frame) : 0;
  }
  function update(dt) {
    const R = size() * 0.25;   // 転がる顔の半径(回転の速さを、進んだ距離に合わせる)
    if (mode === 'walk' || mode === 'roll') {
      const dx = tx - x, dy = ty - y, d = Math.hypot(dx, dy);
      const step = (mode === 'roll' ? ROLL_SPEED : WALK_SPEED) * dt;
      const sign = dx < 0 ? -1 : 1;
      if (Math.abs(dx) > 2) flip = sign;
      const mv = Math.min(step, d);
      if (d > 0) { x += dx / d * mv; y += dy / d * mv; }
      if (mode === 'roll') rot += sign * mv / R * 57.2958;
      if (d <= step) finishMove();
    } else if (mode === 'spin') {
      spinT += dt * 1000;
      const p = Math.min(1, spinT / SPIN_MS);
      const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      rot = e * SPIN_TURNS * 360;
      yOff = -Math.sin(Math.PI * p) * 18;
      if (p >= 1) finishMove();
    }
    const want = mode === 'roll' || mode === 'spin' ? 1 : 0;
    ball += Math.sign(want - ball) * Math.min(Math.abs(want - ball), 8 * dt);
    if (want === 0 && rot !== 0) {   // 転がり終わったら、顔を元の向きへ戻す
      let r = (((rot + 180) % 360) + 360) % 360 - 180;
      r *= Math.max(0, 1 - 10 * dt);
      rot = Math.abs(r) < 0.5 ? 0 : r;
    }
  }
  function finishMove() {
    setMode('idle');
    yOff = 0;
    startled = false;   // びっくりして回るのが終わった(これ以降のクリックは受け付ける)
    const cb = onArrive;
    onArrive = null;
    saveState();
    if (cb) cb();
  }
  function stopMove() {
    onArrive = null;
    setMode('idle');
    yOff = 0;
    ensureLoop();
  }

  function startWalk(px, py, cb) {
    tx = px; ty = py; onArrive = cb || null;
    setMode('walk');
    ensureLoop();
  }
  function startRoll(px, py, cb) {
    tx = px; ty = py; onArrive = cb || null;
    setMode('roll');
    say(pick(L.ROLL), { ms: 2200 });
    ensureLoop();
  }
  function startSpin(cb) {
    spinT = 0; onArrive = cb || null;
    setMode('spin');
    ensureLoop();
  }

  // ===== しゃべる =====
  function say(text, opt) {
    opt = opt || {};
    clearTimeout(bubbleT);
    bubble.textContent = text;
    bubble.hidden = false;
    placeBubble();
    talking = !!opt.pause;
    bubbleT = setTimeout(hideBubble, opt.ms || Math.max(3500, text.length * 170));
  }
  function hideBubble() {
    clearTimeout(bubbleT);
    bubble.hidden = true;
    talking = false;
  }
  function nextFact() {
    if (!Array.isArray(L.FACTS) || !L.FACTS.length) return 'チュー';
    if (!bag.length) {   // ひと巡りするまで同じ豆知識は出さない(フィッシャー–イェーツのシャッフル)
      bag = L.FACTS.slice();
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
    }
    return bag.pop();
  }

  // ===== 寝る・起きる =====
  function wake(greet) {
    if (!asleep) return;
    asleep = false;
    root.classList.remove('is-sleep');
    if (greet) say(pick(L.GREETINGS), { ms: 2600 });
    saveState();
  }
  function sleepNow() {   // 今いる場所で寝る(位置は戻さない)
    sleepPending = false;
    if (mode !== 'idle') stopMove();
    asleep = true;
    hideBubble();
    root.classList.add('is-sleep');
    render();
    saveState();
  }
  function goSleep() {
    sleepPending = true;
    sleepNow();
  }
  function poke() {   // 画面が触られた
    lastPoke = Date.now();
    sleepPending = false;
    if (pref !== 'calm') wake(false);   // 「寝てるだけ」のときは、画面を触っても起きない(クリック・ドラッグで起きる)
  }

  // ===== ときどき動く =====
  function scheduleAct(ms) {
    clearTimeout(actT);
    actT = setTimeout(act, ms || ACT_MIN_MS + Math.random() * (ACT_MAX_MS - ACT_MIN_MS));
  }
  function act() {
    if (Date.now() - lastPoke < QUIET_MS) { scheduleAct(4000); return; }   // 画面を触っている間は動かない。静かになってから
    scheduleAct();
    if (pref !== 'active' || root.hidden || asleep || talking || drag || mode !== 'idle' || document.hidden || reduceMq.matches || typing()) return;
    const r = Math.random();
    if (r < 0.45) { const p = randomSpot(WALK_MIN, WALK_MAX); startWalk(p[0], p[1]); }
    else if (r < 0.8) { const p = randomSpot(ROLL_MIN, ROLL_MAX); startRoll(p[0], p[1]); }
    else startSpin();
  }

  // ===== 操作 =====
  // --- クリック ---
  // 連打の判定: クリックの時刻を配列に覚え、STARTLE_WINDOW_MS(1.8 秒)より古いものを捨てる。
  // 残りが STARTLE_CLICKS(5)回になった瞬間に「連打」とみなす。
  btn.addEventListener('click', () => {
    if (suppressClick) { suppressClick = false; return; }   // ドラッグの最後に出るクリック
    lastPoke = Date.now();
    sleepPending = false;
    if (startled) return;   // びっくりして回っている間は、クリックで止めない(話し直しも、豆知識も出さない)
    root.classList.add('is-hop');
    setTimeout(() => root.classList.remove('is-hop'), 420);
    if (asleep) { wake(true); return; }
    const now = Date.now();
    clicks = clicks.filter(t => now - t < STARTLE_WINDOW_MS);
    clicks.push(now);
    if (clicks.length >= STARTLE_CLICKS) {   // 連打されたとき
      clicks = [];
      say(pick(L.STARTLED), { pause: true });
      if (mode !== 'idle') stopMove();
      if (!reduceMq.matches) { startled = true; startSpin(); }
      return;
    }
    if (mode !== 'idle') stopMove();   // 歩いて・転がっている途中なら止めて、話す
    say(nextFact(), { pause: true });
  });
  bubble.addEventListener('click', hideBubble);

  // --- つかんで動かす ---
  // 押してから DRAG_THRESHOLD px 以上動いたらドラッグ。それ未満で離せば、ふつうのクリック。
  btn.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    suppressClick = false;
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: e.clientX - x, oy: e.clientY - y, moved: false };
    try { btn.setPointerCapture(e.pointerId); } catch (err) { /* 取れなくても、動かすだけなら支障なし */ }
  });
  btn.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moved) {
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < DRAG_THRESHOLD) return;
      drag.moved = true;
      startDrag();
    }
    const nx = clampX(e.clientX - drag.ox);
    if (Math.abs(nx - x) > 1) flip = nx < x ? -1 : 1;
    x = nx;
    y = clampY(e.clientY - drag.oy);
    render();
  });
  function endPointer(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const moved = drag.moved;
    drag = null;
    try { btn.releasePointerCapture(e.pointerId); } catch (err) { /* 既に外れている */ }
    if (moved) {   // 降ろした
      suppressClick = true;
      root.classList.remove('is-drag');
      root.classList.add('is-hop');
      setTimeout(() => root.classList.remove('is-hop'), 420);
      lastPoke = Date.now();
      saveState();
      ensureLoop();
    }
  }
  btn.addEventListener('pointerup', endPointer);
  btn.addEventListener('pointercancel', endPointer);
  function startDrag() {   // 持ち上げた
    startled = false;
    clicks = [];
    sleepPending = false;
    if (mode !== 'idle') stopMove();
    hideBubble();
    wake(false);
    root.classList.add('is-drag');
    say(pick(L.GRABBED), { ms: 2200 });
  }

  let lastMove = 0;
  ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(ev =>
    document.addEventListener(ev, e => {
      if (e.clientX != null) ptr = [e.clientX, e.clientY];   // タッチ操作では pointermove が出ないことがあるので、押した位置も覚える
      if (!root.contains(e.target)) poke(); else lastPoke = Date.now();
    }, { passive: true, capture: true }));
  document.addEventListener('scroll', poke, { passive: true, capture: true });
  document.addEventListener('pointermove', e => {
    ptr = [e.clientX, e.clientY];
    const t = Date.now();
    if (t - lastMove > 500) { lastMove = t; poke(); }
  }, { passive: true });

  setInterval(() => {
    if (root.hidden || asleep || drag || startled || mode === 'spin') return;
    if (Date.now() - lastPoke > IDLE_SLEEP_MS) goSleep();
  }, 5000);

  window.addEventListener('resize', () => {
    x = clampX(x);
    y = clampY(y);
    if (mode === 'walk' || mode === 'roll') { tx = clampX(tx); ty = clampY(ty); }
    render();
  });

  // ===== 位置と寝起きを覚える(ページを移っても同じ場所から始める) =====
  // 位置は画面の大きさに対する割合で持つ(窓の大きさが変わっても、同じあたりに出る)
  function saveState() {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify({
        fx: x / Math.max(1, innerWidth - size()),
        fy: y / Math.max(1, innerHeight - size()),
        asleep: asleep, flip: flip, t: Date.now()
      }));
    } catch (e) { /* 保存できなくても動く */ }
  }
  function loadState() {
    try {
      const s = JSON.parse(localStorage.getItem(STATE_KEY) || 'null');
      return s && typeof s.fx === 'number' && typeof s.fy === 'number' ? s : null;
    } catch (e) { return null; }
  }
  window.addEventListener('pagehide', saveState);
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveState(); });

  // ===== 動く / 寝てるだけ / 隠す(アカウントメニュー。押すたびに順に切り替える) =====
  const PREF_ORDER = ['active', 'calm', 'hidden'];
  const PREF_LABEL = { active: '動く', calm: '寝てるだけ', hidden: '隠す' };
  function setPref(p) {
    pref = p;
    try { localStorage.setItem(MODE_KEY, p); } catch (e) { /* 保存できなくても、この画面では効く */ }
    root.hidden = p === 'hidden';
    if (p === 'hidden') { hideBubble(); stopMove(); return; }
    x = clampX(x); y = clampY(y);   // 今の場所のまま、寝た状態で戻る
    if (mode !== 'idle') stopMove();
    hideBubble();
    asleep = true; sleepPending = false;
    root.classList.add('is-sleep');
    lastPoke = Date.now();
    render();
    saveState();
  }
  const menuLabel = () => 'ねずみ: ' + PREF_LABEL[pref];
  window.SciMouse = {
    cycle() { setPref(PREF_ORDER[(PREF_ORDER.indexOf(pref) + 1) % PREF_ORDER.length]); return menuLabel(); },
    refreshMenuItem() {   // app.js がメニューを開くたびに呼ぶ。ホーム以外にはこの関数が無いので、項目は出ない
      const b = document.getElementById('account-mouse-btn');
      if (!b) return;
      b.classList.remove('hidden');
      b.textContent = menuLabel();
    }
  };

  // ===== 起動 =====
  try {
    let m = localStorage.getItem(MODE_KEY);
    if (!m && localStorage.getItem(HIDE_KEY) === '1') { m = 'hidden'; localStorage.setItem(MODE_KEY, m); }   // 以前の「隠す」を引き継ぐ
    localStorage.removeItem(HIDE_KEY);
    if (PREF_ORDER.indexOf(m) >= 0) pref = m;
  } catch (e) { /* 読めなければ「動く」 */ }
  root.hidden = pref === 'hidden';
  const saved = loadState();
  if (saved) {   // 前のページで覚えた場所から始める。起きていて 1 分以内なら、起きたまま(「寝てるだけ」のときは、いつも寝て始める)
    x = clampX(saved.fx * (innerWidth - size()));
    y = clampY(saved.fy * (innerHeight - size()));
    flip = saved.flip < 0 ? -1 : 1;
    if (pref === 'active' && !saved.asleep && Date.now() - saved.t < IDLE_SLEEP_MS) {
      asleep = false;
      root.classList.remove('is-sleep');
    }
  } else {
    const p0 = restSpot();
    x = p0[0]; y = p0[1];
  }
  render();
  scheduleAct();
})();
