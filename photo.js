/* 에이앤텍 입고 — '영수증' 화면: 영수증·거래명세서를 폰 카메라로 찍어 바로 보낸다.
 * 사진은 폰에서 긴 쪽 2400픽셀로 줄여(보통 1MB 안) 서버(Code.gs photo 요청)로 보내고, 서버가 구글 드라이브
 * '영수증_받기/<내 이름>/'·'거래명세서_받기/<내 이름>/'에 넣는다. 그 뒤는 경리 PC 자동처리가 10초 간격으로 읽어
 * 경비·입고에 넣고 같은 폴더에 결과 그림(결과_*.png)을 남긴다 → 아래 '내가 보낸 것'(mine 요청)에서 보임.
 * 신호가 없어 못 보낸 사진은 폰에 담아 두고 [다시 보내기]·신호가 잡히면 다시 보낸다.
 * app.js 의 st·call·get·put·el·show·esc·toast·uid·pad, dash.js 의 D(지금 탭)를 쓴다. */
'use strict';

var MAX_SIDE = 2400;              // 줄인 사진의 긴 쪽 (영수증 작은 글자도 읽히게)
var MAX_DATA = 7 * 1024 * 1024;   // 보내는 글자 수 한도 (서버는 사진 6MB까지 — base64 로 약 8MB)
var KIND = {r: '영수증', s: '거래명세서'};
var P = {q: get('photo_q', []), busy: false, mine: get('photo_mine', null), watchUntil: 0, timer: null};
P.q.forEach(function (it) { if (it.state === 'sending') it.state = 'send'; });

/* <시험:사진> — 화면 없이 셈만 하는 함수들. tests/test_phone_app_js.py 가 이 구역만 떼어 node 로 돌려 본다 */
/** 긴 쪽이 max 를 넘으면 비율대로 줄인 크기 */
function fitSize(w, h, max) {
  if (!(w > 0 && h > 0)) return {w: 0, h: 0};
  var s = Math.min(1, max / Math.max(w, h));
  return {w: Math.round(w * s), h: Math.round(h * s)};
}

/** 사진 파일 시각(ms) → 'yyyy-MM-dd HH:mm:ss' (폰 시각). 서버가 파일 이름에 넣고, 경리 PC는 영수증 날짜를 못 읽을 때 쓴다 */
function shotTime(ms) {
  var d = new Date(ms > 0 ? ms : Date.now());
  var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' +
         p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds());
}

/** 결과 그림 이름 '결과_1211_154952_확인필요_(고가요.png' → {when:'12/11 15:49', label:'확인 필요', hint:'(고가요', cls:'warn'} */
function cardInfo(n) {
  var m = /^결과_(\d\d)(\d\d)_(\d\d)(\d\d)\d\d_([^_.]+)(?:_(.*))?\.png$/i.exec(String(n || ''));
  if (!m) return {when: '', label: String(n || ''), hint: '', cls: 'dup'};
  var label = m[5];
  var cls = label === '정상' ? 'ok' : label === '중복' ? 'dup' : 'warn';
  return {when: m[1] + '/' + m[2] + ' ' + m[3] + ':' + m[4], label: label === '확인필요' ? '확인 필요' : label, hint: m[6] || '', cls: cls};
}

/** 처리 기다리는 사진 '폰_261211_160105_x.jpg' → '12/11 16:01' (다른 이름이면 '') */
function waitWhen(n) {
  var m = /^폰_\d\d(\d\d)(\d\d)_(\d\d)(\d\d)\d\d_/.exec(String(n || ''));
  return m ? m[1] + '/' + m[2] + ' ' + m[3] + ':' + m[4] : '';
}

/** 서버 목록(mine) → 화면 줄 (최신이 위, 처리 기다리는 것은 맨 위). now: 지금(ms) */
function mineRows(mine, now) {
  var rows = [];
  ['r', 's'].forEach(function (k) {
    var m = (mine && mine[k]) || {};
    (m.wait || []).forEach(function (x) {
      var min = Math.max(0, Math.round((now - x.at) / 60000));
      rows.push({wait: true, kind: k, at: x.at, when: waitWhen(x.n), late: min >= 10, min: min});
    });
    (m.done || []).forEach(function (x) {
      var c = cardInfo(x.n);
      rows.push({wait: false, kind: k, at: x.at, when: c.when, label: c.label, hint: c.hint, cls: c.cls, u: x.u});
    });
  });
  return rows.sort(function (a, b) { return (b.wait - a.wait) || (b.at - a.at); });
}
/* </시험:사진> */

function saveQ() { put('photo_q', P.q); }

/** 사진 파일 → 줄인 jpg (data:image/jpeg;base64,…). 폰 사진의 가로·세로 돌림은 브라우저가 맞춰 그린다 */
function shrink(file) {
  return new Promise(function (ok, bad) {
    var url = URL.createObjectURL(file), img = new Image();
    img.onload = function () {
      URL.revokeObjectURL(url);
      var sz = fitSize(img.naturalWidth, img.naturalHeight, MAX_SIDE);
      if (!sz.w) { bad(new Error('빈 사진')); return; }
      var c = document.createElement('canvas');
      c.width = sz.w; c.height = sz.h;
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, sz.w, sz.h);
      ctx.drawImage(img, 0, 0, sz.w, sz.h);
      var q = 0.85, data = c.toDataURL('image/jpeg', q);
      while (data.length > MAX_DATA && q > 0.45) { q -= 0.15; data = c.toDataURL('image/jpeg', q); }
      if (data.length > MAX_DATA || data.indexOf('data:image/jpeg') !== 0) bad(new Error('사진이 너무 커요'));
      else ok(data);
    };
    img.onerror = function () { URL.revokeObjectURL(url); bad(new Error('이 사진 형식은 못 읽어요. 카메라로 바로 찍어 주세요')); };
    img.src = url;
  });
}

function picked(input) {
  var kind = input.getAttribute('data-kind'), files = Array.prototype.slice.call(input.files || []);
  input.value = '';   // 같은 사진을 다시 골라도 되게
  if (!files.length || !KIND[kind]) return;
  if (!st.who) { toast('이름을 먼저 골라 주세요', 'err'); return; }
  var chain = Promise.resolve();
  files.forEach(function (f) {   // 여러 장이면 하나씩 줄임 (폰 메모리)
    chain = chain.then(function () { return shrink(f); }).then(function (data) {
      P.q.push({id: uid().replace(/[^0-9a-z]/g, ''), kind: kind, t: shotTime(f.lastModified), data: data, state: 'send'});
      saveQ(); drawSend(); pump();
    }, function (e) { toast('사진을 못 읽었어요: ' + e.message, 'err'); });
  });
}

/** 보낼 사진을 하나씩 보냄 */
function pump() {
  if (P.busy || !st.pin) return;
  var it = P.q.filter(function (x) { return x.state === 'send'; })[0];
  if (!it) return;
  P.busy = true; it.state = 'sending'; drawSend();
  call('photo', {kind: it.kind, id: it.id, t: it.t, data: it.data}, 120000).then(function () {
    P.q = P.q.filter(function (x) { return x !== it; });
    toast(KIND[it.kind] + ' 보냈어요. 1분쯤 뒤 아래에 결과가 나와요', 'ok');
    P.watchUntil = Date.now() + 5 * 60000;
    refreshMine();
  }, function (e) {
    it.state = 'fail'; it.net = !!e.net; it.err = e.message;
    toast('사진을 못 보냈어요: ' + e.message, 'err');
  }).then(function () { saveQ(); P.busy = false; drawSend(); pump(); });
}

function retryNet() {   // 신호가 잡히면 신호 때문에 못 보낸 것만 다시
  var any = false;
  P.q.forEach(function (x) { if (x.state === 'fail' && x.net) { x.state = 'send'; any = true; } });
  if (any) { saveQ(); drawSend(); pump(); }
}

function drawSend() {
  var box = el('p_send');
  box.innerHTML = '';
  P.q.forEach(function (it, i) {
    var card = div('card pcard' + (it.state === 'fail' ? ' fail' : ''));
    var row = div('prow');
    var img = document.createElement('img'); img.src = it.data; img.alt = '';
    var tx = div('tx');
    tx.appendChild(div('a', KIND[it.kind] + (it.state === 'fail' ? ' — 못 보냄' : ' — 보내는 중…')));
    tx.appendChild(div('b', it.state === 'fail' ? (it.err || '') : (P.busy && it.state === 'sending' ? '사진 크기에 따라 10초~1분' : '차례를 기다리는 중')));
    row.appendChild(img); row.appendChild(tx);
    if (it.state === 'fail') {
      var again = document.createElement('button'); again.className = 'small'; again.textContent = '다시 보내기';
      again.onclick = function () { it.state = 'send'; saveQ(); drawSend(); pump(); };
      var drop = document.createElement('button'); drop.className = 'x'; drop.textContent = '✕'; drop.setAttribute('aria-label', '이 사진 버리기');
      drop.onclick = function () { P.q.splice(i, 1); saveQ(); drawSend(); };
      row.appendChild(again); row.appendChild(drop);
    }
    card.appendChild(row);
    box.appendChild(card);
  });
}

function refreshMine() {
  if (!st.pin) return;
  el('p_state').textContent = '불러오는 중…';
  call('mine').then(function (r) {
    P.mine = r; put('photo_mine', r);
    drawMine();
  }, function (e) { el('p_state').textContent = '불러오지 못함: ' + e.message; })
    .then(schedule);
}

function schedule() {   // 보낸 뒤 몇 분 동안, 또는 처리 기다리는 사진이 있으면 15초마다 다시 봄
  clearTimeout(P.timer);
  var waiting = mineRows(P.mine, Date.now()).some(function (x) { return x.wait && !x.late; });
  if (D.tab !== 'photo' || document.hidden || !(waiting || Date.now() < P.watchUntil)) return;
  P.timer = setTimeout(refreshMine, 15000);
}

function drawMine() {
  var rows = mineRows(P.mine, Date.now()), list = el('p_list');
  el('p_state').textContent = P.mine ? '' : '아직 불러오지 않았어요';
  list.innerHTML = '';
  if (P.mine && !rows.length) list.appendChild(div('sub', '보낸 사진이 없어요'));
  rows.forEach(function (x) {
    var row;
    if (x.wait) {
      row = div('prow');
      row.appendChild(div('dot wait-c'));
      var tw = div('tx');
      tw.appendChild(div('a', KIND[x.kind] + ' · 처리 기다리는 중' + (x.when ? ' (' + x.when + ' 찍음)' : '')));
      tw.appendChild(div('b', x.late ? x.min + '분째 그대로예요. 경리 PC가 꺼져 있으면 켜질 때 처리돼요' : '경리 PC가 곧 읽어요 (보통 1분 안)'));
      row.appendChild(tw);
    } else {
      row = document.createElement('a');
      row.className = 'prow'; row.href = x.u; row.target = '_blank'; row.rel = 'noopener';
      row.appendChild(div('dot ' + x.cls + '-c'));
      var td = div('tx');
      td.appendChild(div('a', KIND[x.kind] + ' · ' + x.label + (x.hint ? ' · ' + x.hint : '')));
      td.appendChild(div('b', (x.when ? x.when + ' 처리 · ' : '') + '눌러서 결과 그림 보기'));
      row.appendChild(td);
    }
    list.appendChild(row);
  });
}

window.photoOpen = function () {
  drawSend(); drawMine();
  refreshMine();
  retryNet(); pump();
};

(function () {
  Array.prototype.forEach.call(document.querySelectorAll('#photo input[type=file]'), function (inp) {
    inp.onchange = function () { picked(inp); };
  });
  el('p_refresh').onclick = refreshMine;
  window.addEventListener('online', retryNet);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && D.tab === 'photo') { refreshMine(); retryNet(); }
  });
  if (P.q.length && st.pin) setTimeout(function () { retryNet(); pump(); }, 3000);   // 지난번에 못 보낸 사진
})();
