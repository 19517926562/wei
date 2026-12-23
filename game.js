/*
 * 爱恩斯坦棋 · 界面交互
 * 规则与 AI 全部来自 engine.js（window.EinsteinEngine），本文件只负责界面与流程。
 */
(function () {
  'use strict';

  var E = window.EinsteinEngine;
  function $(id) { return document.getElementById(id); }

  var SAVE_KEY = 'einstein_save_v1';
  var MUTE_KEY = 'einstein_muted_v1';

  // 骰子点数 → 圆点位置（百分比）
  var DIE_PIPS = {
    1: [[50, 50]],
    2: [[29, 29], [71, 71]],
    3: [[27, 27], [50, 50], [73, 73]],
    4: [[29, 29], [71, 29], [29, 71], [71, 71]],
    5: [[27, 27], [73, 27], [50, 50], [27, 73], [73, 73]],
    6: [[29, 25], [71, 25], [29, 50], [71, 50], [29, 75], [71, 75]]
  };

  /* ============================================================
   * 音效（WebAudio 合成，无外部文件）
   * ============================================================ */

  var Sound = (function () {
    var ctx = null;
    var api = { muted: false };

    function ac() {
      if (api.muted) return null;
      try {
        if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
        if (ctx.state === 'suspended') ctx.resume();
        return ctx;
      } catch (e) { return null; }
    }

    function tone(freq, dur, opts) {
      var c = ac(); if (!c) return;
      opts = opts || {};
      var t0 = c.currentTime + (opts.delay || 0);
      var osc = c.createOscillator();
      var g = c.createGain();
      osc.type = opts.type || 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      if (opts.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.to), t0 + dur);
      var vol = opts.gain || 0.08;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g); g.connect(c.destination);
      osc.start(t0); osc.stop(t0 + dur + 0.03);
    }

    function noise(dur, opts) {
      var c = ac(); if (!c) return;
      opts = opts || {};
      var t0 = c.currentTime + (opts.delay || 0);
      var len = Math.max(1, Math.floor(c.sampleRate * dur));
      var buf = c.createBuffer(1, len, c.sampleRate);
      var data = buf.getChannelData(0);
      for (var i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      var src = c.createBufferSource(); src.buffer = buf;
      var filt = c.createBiquadFilter();
      filt.type = opts.filter || 'bandpass';
      filt.frequency.value = opts.freq || 1800;
      filt.Q.value = opts.q || 0.8;
      var g = c.createGain(); g.gain.value = opts.gain || 0.1;
      src.connect(filt); filt.connect(g); g.connect(c.destination);
      src.start(t0);
    }

    api.play = function (name) {
      if (api.muted) return;
      switch (name) {
        case 'click':
          tone(620, 0.05, { type: 'sine', gain: 0.05, to: 480 });
          break;
        case 'place':
          tone(340, 0.08, { type: 'triangle', gain: 0.12, to: 210 });
          noise(0.03, { gain: 0.05, freq: 2400 });
          break;
        case 'dice':
          noise(0.035, { gain: 0.09, freq: 2600, delay: 0 });
          noise(0.035, { gain: 0.07, freq: 2100, delay: 0.055 });
          noise(0.03, { gain: 0.05, freq: 1800, delay: 0.11 });
          tone(540, 0.12, { type: 'triangle', gain: 0.09, delay: 0.15, to: 760 });
          break;
        case 'move':
          tone(240, 0.09, { type: 'sine', gain: 0.12, to: 150 });
          noise(0.025, { gain: 0.05, freq: 1400 });
          break;
        case 'capture':
          noise(0.2, { gain: 0.16, freq: 900, filter: 'lowpass', q: 0.5 });
          tone(190, 0.24, { type: 'sawtooth', gain: 0.07, to: 60 });
          break;
        case 'coin':
          tone(987.8, 0.45, { gain: 0.09, delay: 0 });
          tone(1318.5, 0.5, { gain: 0.07, delay: 0.07 });
          break;
        case 'win':
          [523.25, 659.25, 783.99, 1046.5].forEach(function (f, i) {
            tone(f, 0.34, { type: 'triangle', gain: 0.09, delay: i * 0.12 });
          });
          break;
        case 'lose':
          [392, 329.63, 261.63].forEach(function (f, i) {
            tone(f, 0.36, { type: 'sine', gain: 0.09, delay: i * 0.14 });
          });
          break;
        case 'error':
          tone(150, 0.1, { type: 'square', gain: 0.035, to: 120 });
          break;
      }
    };

    return api;
  })();

  /* ============================================================
   * 全局状态
   * ============================================================ */

  var state = E.createState();

  var ui = {
    screen: 'menu',
    phase: 'idle',        // idle | player-roll | rolling | player-select | player-dest | busy | ai-turn | over
    epoch: 0,             // 每次切换界面/新动作 +1，用来取消旧的异步动画
    // 开局设置
    step: 1,
    setupGroup: null,
    setupGuess: null,
    setupCoin: null,
    initialTurn: null,
    placeStage: 'choose', // choose | manual | reveal
    placeMode: null,      // random | manual
    traySelected: null,
    coinAnim: null,
    // 对局
    dice: 0,
    dieOwner: null,
    candidates: [],
    selected: null,       // { x, y, num, side }
    dests: [],
    lastMove: null,       // { from, to, side, num }
    lastCapture: null,    // { side, num }
    aiStage: '',          // ready | rolling | chosen
    aiPlan: null,
    busySide: null,
    log: [],
    victory: null
  };

  var gameView = { cells: {}, pieceEls: {} };
  var setupView = { cells: {} };

  /* ============================================================
   * 小工具
   * ============================================================ */

  function sideName(side) { return side === 'R' ? '红方' : '蓝方'; }
  function hlClass(side) { return side === 'R' ? 'hl-r' : 'hl-b'; }
  function sideTag(side) { return '<span class="' + hlClass(side) + '">' + sideName(side) + '</span>'; }
  function tag(side, num) { return '<span class="' + hlClass(side) + '">' + side + num + '</span>'; }
  function whoLabel(side) { return side === state.group ? '你' : '对手'; }
  function cellLeft(x) { return ((x - 1) * 20) + '%'; }
  function cellTop(y) { return ((y - 1) * 20) + '%'; }

  function sleep(ms, epoch) {
    return new Promise(function (resolve) {
      setTimeout(function () { resolve(epoch === ui.epoch); }, ms);
    });
  }

  var toastTimer = null;
  function toast(msg) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.add('is-show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('is-show'); }, 2400);
  }

  function anyOverlayOpen() {
    return !$('overlay-rules').hidden || !$('overlay-confirm').hidden || !$('overlay-result').hidden;
  }
  function openOverlay(id) { $(id).hidden = false; }
  function closeOverlay(id) { $(id).hidden = true; }
  function closeOverlays() {
    $('overlay-rules').hidden = true;
    $('overlay-result').hidden = true;
    closeConfirm(false);
  }

  var confirmCb = null;
  function openConfirm(title, text, onOk, okLabel) {
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    $('confirm-ok').textContent = okLabel || '确定';
    confirmCb = onOk || null;
    openOverlay('overlay-confirm');
  }
  function closeConfirm(run) {
    $('overlay-confirm').hidden = true;
    var cb = confirmCb;
    confirmCb = null;
    if (run && cb) cb();
  }

  function showScreen(name) {
    ui.screen = name;
    $('screen-menu').hidden = name !== 'menu';
    $('screen-setup').hidden = name !== 'setup';
    $('screen-game').hidden = name !== 'game';
    window.scrollTo(0, 0);
  }

  /* ============================================================
   * 棋盘格子
   * ============================================================ */

  function createCells(container, handler) {
    container.innerHTML = '';
    var cells = {};
    for (var y = 1; y <= 5; y++) {
      for (var x = 1; x <= 5; x++) {
        var b = document.createElement('button');
        b.type = 'button';
        var base = 'cell';
        if (E.inZone('R', x, y)) base += ' zone-r';
        if (E.inZone('B', x, y)) base += ' zone-b';
        if (x === 5 && y === 5) base += ' goal-r';
        if (x === 1 && y === 1) base += ' goal-b';
        b.dataset.base = base;
        b.dataset.x = x;
        b.dataset.y = y;
        b.className = base;
        b.setAttribute('aria-label', '第 ' + y + ' 行，第 ' + x + ' 列');
        b.addEventListener('click', function () {
          handler(Number(this.dataset.x), Number(this.dataset.y));
        });
        container.appendChild(b);
        cells[x + ',' + y] = b;
      }
    }
    return cells;
  }

  /* ============================================================
   * 骰子显示
   * ============================================================ */

  function displayDie(face, side) {
    if (face === undefined || face === null) face = 0;
    side = side || null;
    var die = $('die');
    var pips = $('die-pips');
    die.classList.remove('side-R', 'side-B');
    if (side) die.classList.add('side-' + side);
    pips.innerHTML = '';
    if (!face) {
      die.classList.remove('has-face');
      die.setAttribute('aria-label', '骰子');
      return;
    }
    die.classList.add('has-face');
    die.setAttribute('aria-label', '骰子 ' + face + ' 点');
    var pts = DIE_PIPS[face] || [];
    var frag = document.createDocumentFragment();
    for (var i = 0; i < pts.length; i++) {
      var s = document.createElement('span');
      s.className = 'pip';
      s.style.left = pts[i][0] + '%';
      s.style.top = pts[i][1] + '%';
      frag.appendChild(s);
    }
    pips.appendChild(frag);
  }

  // 掷骰动画：快速翻动若干随机点数后定格在 result，返回 Promise<boolean>（是否未被中断）
  function animateDiceRoll(result, side, epoch) {
    return new Promise(function (resolve) {
      var die = $('die');
      die.classList.remove('pop');
      die.classList.add('is-rolling');
      Sound.play('dice');
      var ticks = 0;
      var total = 11;
      var timer = setInterval(function () {
        if (epoch !== ui.epoch) {
          clearInterval(timer);
          die.classList.remove('is-rolling');
          resolve(false);
          return;
        }
        ticks++;
        if (ticks < total) {
          displayDie(1 + Math.floor(Math.random() * 6), side);
          return;
        }
        clearInterval(timer);
        die.classList.remove('is-rolling');
        displayDie(result, side);
        die.classList.add('pop');
        setTimeout(function () { die.classList.remove('pop'); }, 400);
        resolve(epoch === ui.epoch);
      }, 64);
    });
  }

  /* ============================================================
   * 主菜单
   * ============================================================ */

  function renderMenu() {
    var active = state.active;
    var hasSave = false;
    try { hasSave = !!localStorage.getItem(SAVE_KEY); } catch (e) { hasSave = false; }

    $('mi-continue').disabled = !active;
    $('mi-save').disabled = !active;
    if (active) {
      var sub = '你执' + sideName(state.group) + ' · ' + sideName(state.turn) + '行棋';
      if (state.turn === state.group && state.pendingDice > 0) sub += ' · 已掷出 ' + state.pendingDice + ' 点';
      $('mi-continue-sub').textContent = sub;
      $('mi-save-sub').textContent = '保存到浏览器 · 可导出为 einstein_save.txt';
    } else {
      $('mi-continue-sub').textContent = '当前没有进行中的对局';
      $('mi-save-sub').textContent = '当前没有进行中的对局';
    }
    $('mi-load').disabled = !hasSave;
    $('mi-load-sub').textContent = hasSave ? '读取上一次保存的进度' : '暂无存档';
    $('btn-export').disabled = !active;
  }

  function onMenuAction(action) {
    Sound.play('click');
    if (action === 'new') {
      if (state.active) {
        openConfirm('开始新局？', '当前有一局正在进行中的对局，开始新局将放弃它。', function () { startSetup(); }, '开始新局');
      } else {
        startSetup();
      }
    } else if (action === 'continue') {
      if (state.active) resumeGame();
    } else if (action === 'save') {
      doSave();
    } else if (action === 'load') {
      doLoad();
    } else if (action === 'rules') {
      openOverlay('overlay-rules');
    }
  }

  function doSave() {
    if (!state.active) { toast('不存在进行中的对局，无法保存'); return; }
    try {
      localStorage.setItem(SAVE_KEY, E.serializeSave(state));
    } catch (e) {
      Sound.play('error');
      toast('保存失败：浏览器不允许写入本地存储');
      return;
    }
    toast('保存成功');
    renderMenu();
  }

  function doLoad() {
    var text = null;
    try { text = localStorage.getItem(SAVE_KEY); } catch (e) { text = null; }
    if (!text) { toast('暂无存档'); renderMenu(); return; }
    adoptLoadedText(text);
  }

  function doExport() {
    if (!state.active) { toast('不存在进行中的对局，无法导出'); return; }
    var blob = new Blob([E.serializeSave(state)], { type: 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'einstein_save.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    toast('已导出 einstein_save.txt');
  }

  function onImportClick() {
    Sound.play('click');
    if (state.active) {
      openConfirm('导入存档？', '导入存档将替换当前进行中的对局。', function () { $('file-import').click(); }, '选择文件');
    } else {
      $('file-import').click();
    }
  }

  function onFilePicked() {
    var input = this;
    var file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      adoptLoadedText(String(reader.result == null ? '' : reader.result));
    };
    reader.onerror = function () {
      Sound.play('error');
      toast('读取文件失败');
    };
    reader.readAsText(file);
  }

  function adoptLoadedText(text) {
    var r = E.parseSave(text);
    if (!r.ok) {
      Sound.play('error');
      toast('读取存档失败：' + r.error);
      return false;
    }
    ++ui.epoch;
    state = r.state;
    state.active = true;
    ui.log = [];
    renderLog();
    Sound.play('coin');
    toast('读取存档成功');
    var banner = '读取存档成功 · 你执' + sideTag(state.group) + '，' +
      (state.turn === state.group ? '轮到你行棋' : '轮到对手行棋') +
      (state.turn === state.group && state.pendingDice > 0 ? '（本回合已掷出 ' + state.pendingDice + ' 点）' : '');
    resumeGame(banner);
    return true;
  }

  /* ============================================================
   * 开局设置：阵营 → 猜硬币 → 布阵
   * ============================================================ */

  function resetCoinUI() {
    if (ui.coinAnim) {
      try { ui.coinAnim.cancel(); } catch (e) {}
      ui.coinAnim = null;
    }
    $('coin').style.transform = '';
    $('coin-result').innerHTML = '';
    $('btn-coin-next').hidden = true;
    var btns = document.querySelectorAll('.btn-guess');
    for (var i = 0; i < btns.length; i++) {
      btns[i].disabled = false;
      btns[i].classList.remove('is-picked');
    }
  }

  function startSetup() {
    ++ui.epoch;
    state = E.createState();
    ui.setupGroup = null;
    ui.setupGuess = null;
    ui.setupCoin = null;
    ui.initialTurn = null;
    ui.placeStage = 'choose';
    ui.placeMode = null;
    ui.traySelected = null;
    ui.step = 1;
    resetCoinUI();
    showScreen('setup');
    renderSetup();
  }

  function cancelSetup() {
    ++ui.epoch;
    resetCoinUI();
    state = E.createState();
    Sound.play('click');
    showScreen('menu');
    renderMenu();
    toast('已取消本局，返回菜单');
  }

  function goStep(n) {
    ui.step = n;
    if (n === 2) {
      ui.setupGuess = null;
      ui.setupCoin = null;
      ui.initialTurn = null;
      resetCoinUI();
    }
    if (n === 3) {
      state.board = E.emptyBoard();
      ui.placeStage = 'choose';
      ui.placeMode = null;
      ui.traySelected = null;
    }
    renderSetup();
  }

  function renderSetup() {
    var items = document.querySelectorAll('#stepper li');
    for (var i = 0; i < items.length; i++) {
      var n = Number(items[i].dataset.step);
      items[i].classList.toggle('is-current', n === ui.step);
      items[i].classList.toggle('is-done', n < ui.step);
    }
    var panels = document.querySelectorAll('.setup-panel');
    for (i = 0; i < panels.length; i++) {
      panels[i].hidden = Number(panels[i].dataset.panel) !== ui.step;
    }
    if (ui.step === 1) renderStep1();
    else if (ui.step === 2) renderStep2();
    else renderStep3();
  }

  function renderStep1() {
    var r = $('faction-R'), b = $('faction-B');
    r.classList.toggle('is-picked', ui.setupGroup === 'R');
    b.classList.toggle('is-picked', ui.setupGroup === 'B');
    r.setAttribute('aria-pressed', ui.setupGroup === 'R' ? 'true' : 'false');
    b.setAttribute('aria-pressed', ui.setupGroup === 'B' ? 'true' : 'false');
    $('btn-to-coin').disabled = !ui.setupGroup;
  }

  function renderStep2() {
    if (!ui.setupGroup) return;
    $('coin-who').innerHTML = '你执' + sideTag(ui.setupGroup) + ' · 对手执' + sideTag(E.other(ui.setupGroup));
  }

  function handleGuess(guess) {
    if (ui.setupGuess !== null || !ui.setupGroup) return;
    ui.setupGuess = guess;
    var coin = Math.random() < 0.5 ? 1 : 0;
    ui.setupCoin = coin;
    ui.initialTurn = (coin === guess) ? ui.setupGroup : E.other(ui.setupGroup);

    var btns = document.querySelectorAll('.btn-guess');
    for (var i = 0; i < btns.length; i++) {
      btns[i].disabled = true;
      btns[i].classList.toggle('is-picked', Number(btns[i].dataset.guess) === guess);
    }
    Sound.play('click');

    var el = $('coin');
    var finalDeg = 360 * 4 + (coin === 1 ? 0 : 180);
    var anim = null;
    try {
      anim = el.animate([
        { transform: 'rotateY(0deg) translateY(0)' },
        { transform: 'rotateY(' + (finalDeg / 2) + 'deg) translateY(-46px)', offset: 0.5 },
        { transform: 'rotateY(' + finalDeg + 'deg) translateY(0)' }
      ], { duration: 1350, easing: 'cubic-bezier(0.3, 0.55, 0.35, 1)' });
    } catch (e) { anim = null; }

    if (anim) {
      ui.coinAnim = anim;
      anim.onfinish = function () {
        if (ui.coinAnim !== anim) return;
        ui.coinAnim = null;
        try { anim.cancel(); } catch (e) {}
        el.style.transform = 'rotateY(' + (coin === 1 ? 0 : 180) + 'deg)';
        applyCoinResult();
      };
    } else {
      el.style.transform = 'rotateY(' + (coin === 1 ? 0 : 180) + 'deg)';
      applyCoinResult();
    }
  }

  function applyCoinResult() {
    var coin = ui.setupCoin, guess = ui.setupGuess;
    var matched = coin === guess;
    var faceText = coin === 1 ? '正面（1）' : '背面（0）';
    $('coin-result').innerHTML =
      (matched ? '<span class="ok">恭喜，猜对了！</span>' : '<span class="no">很遗憾，猜错了。</span>') +
      '硬币是' + faceText + '，本局由' + sideTag(ui.initialTurn) + '先手。' +
      '<small>' + (matched ? '你' : '对手') + '先行动，布阵完毕即可开始对局。</small>';
    $('btn-coin-next').hidden = false;
    Sound.play('coin');
  }

  /* ---------- 第三步：布阵 ---------- */

  function renderStep3() {
    $('place-title').innerHTML = '排兵布阵 · 你执' + sideTag(ui.setupGroup);
    var stages = document.querySelectorAll('.place-stage');
    for (var i = 0; i < stages.length; i++) {
      stages[i].hidden = stages[i].dataset.place !== ui.placeStage;
    }
    if (ui.placeStage === 'manual') renderTray();
    if (ui.placeStage === 'reveal') renderReveal();
    renderSetupBoard(ui.placeStage === 'reveal');
  }

  function renderReveal() {
    var g = ui.setupGroup, ai = E.other(g);
    var modeText = ui.placeMode === 'random' ? '随机布阵' : '自由布阵';
    var first = ui.initialTurn === g ? '你' : '对手';
    $('reveal-info').innerHTML = '你执' + sideTag(g) + ' · ' + modeText + ' · ' + sideTag(ui.initialTurn) + '先手';
    $('reveal-sub').innerHTML =
      '对手' + sideTag(ai) + '采用策略布阵：1 与 6 占住角格与相邻格，3 与 4 占住中心格与边格，2 与 5 填满余下两格。' +
      '本局由' + first + '先行。';
    $('btn-replace').textContent = ui.placeMode === 'random' ? '重新随机' : '重新布阵';
  }

  function renderTray() {
    var g = ui.setupGroup;
    var placed = {}, count = 0;
    for (var y = 1; y <= 5; y++) {
      for (var x = 1; x <= 5; x++) {
        var p = state.board[y][x];
        if (p && p.side === g) { placed[p.num] = true; count++; }
      }
    }
    var html = '';
    for (var n = 1; n <= 6; n++) {
      var isPl = !!placed[n];
      var cls = 'tray-piece side-' + g + (isPl ? ' is-placed' : '') + (!isPl && ui.traySelected === n ? ' is-selected' : '');
      html += '<button type="button" class="' + cls + '" data-num="' + n + '"' +
        (isPl ? ' disabled' : '') + ' aria-label="棋子 ' + g + n + '"><span class="token">' + n + '</span></button>';
    }
    $('tray').innerHTML = html;
    $('place-count').textContent = '已放置 ' + count + ' / 6';
    $('btn-manual-done').disabled = count < 6;
  }

  function renderSetupBoard(pop) {
    var wrap = $('setup-pieces');
    wrap.innerHTML = '';
    var g = ui.setupGroup, ai = E.other(g);
    var idx = 0, x, y, p;
    for (y = 1; y <= 5; y++) {
      for (x = 1; x <= 5; x++) {
        p = state.board[y][x];
        if (!p) continue;
        var el = document.createElement('div');
        el.className = 'piece side-' + p.side + (pop ? ' pop-in' : '');
        el.style.left = cellLeft(x);
        el.style.top = cellTop(y);
        if (pop) el.style.setProperty('--d', (idx * 42) + 'ms');
        el.innerHTML = '<span class="token">' + p.num + '</span>';
        wrap.appendChild(el);
        idx++;
      }
    }
    for (y = 1; y <= 5; y++) {
      for (x = 1; x <= 5; x++) {
        var cell = setupView.cells[x + ',' + y];
        var cls = cell.dataset.base;
        var dd = state.board[y][x];
        if (dd) cls += ' has-piece';
        if (ui.placeStage === 'choose') {
          if (E.inZone(g, x, y)) cls += ' zone-focus';
        } else if (ui.placeStage === 'manual') {
          if (dd && dd.side === g) cls += ' is-placed-own';
          else if (!dd && E.inZone(g, x, y)) cls += ' can-place';
        }
        cell.className = cls;
      }
    }
    // 布阵阶段不使用上一局的强调
    void ai;
  }

  function enterRandom() {
    state.board = E.emptyBoard();
    E.randomPlace(state, ui.setupGroup);
    E.strategyPlace(state, E.other(ui.setupGroup));
    ui.placeMode = 'random';
    ui.placeStage = 'reveal';
    ui.traySelected = null;
    Sound.play('place');
    renderStep3();
  }

  function enterManual() {
    state.board = E.emptyBoard();
    ui.placeMode = 'manual';
    ui.placeStage = 'manual';
    ui.traySelected = null;
    Sound.play('click');
    renderStep3();
  }

  function backToChoose() {
    state.board = E.emptyBoard();
    ui.placeMode = null;
    ui.placeStage = 'choose';
    ui.traySelected = null;
    Sound.play('click');
    renderStep3();
  }

  function onTrayClick(num) {
    if (ui.placeStage !== 'manual') return;
    if (E.findPiece(state, ui.setupGroup, num)) return;
    ui.traySelected = ui.traySelected === num ? null : num;
    Sound.play('click');
    renderTray();
  }

  function countOwnPlaced() {
    var g = ui.setupGroup, c = 0;
    for (var y = 1; y <= 5; y++) {
      for (var x = 1; x <= 5; x++) {
        var p = state.board[y][x];
        if (p && p.side === g) c++;
      }
    }
    return c;
  }

  function onSetupCellClick(x, y) {
    if (ui.placeStage !== 'manual') return;
    var g = ui.setupGroup;
    var p = state.board[y][x];
    if (p && p.side === g) {
      state.board[y][x] = null;
      ui.traySelected = p.num;
      Sound.play('click');
      renderTray();
      renderSetupBoard(false);
      return;
    }
    if (!p && E.inZone(g, x, y)) {
      var num = ui.traySelected;
      if (!num) {
        for (var n = 1; n <= 6; n++) {
          if (!E.findPiece(state, g, n)) { num = n; break; }
        }
      }
      if (num) {
        state.board[y][x] = { side: g, num: num };
        if (ui.traySelected === num) ui.traySelected = null;
        Sound.play('place');
        renderTray();
        renderSetupBoard(false);
      }
      return;
    }
    Sound.play('error');
  }

  function finishManual() {
    if (ui.placeStage !== 'manual') return;
    if (countOwnPlaced() < 6) return;
    E.strategyPlace(state, E.other(ui.setupGroup));
    ui.placeStage = 'reveal';
    Sound.play('place');
    renderStep3();
  }

  function replacePlacement() {
    var g = ui.setupGroup, ai = E.other(g);
    Sound.play('click');
    if (ui.placeMode === 'random') {
      state.board = E.emptyBoard();
      E.randomPlace(state, g);
      E.strategyPlace(state, ai);
    } else {
      for (var y = 1; y <= 5; y++) {
        for (var x = 1; x <= 5; x++) {
          var p = state.board[y][x];
          if (p && p.side === ai) state.board[y][x] = null;
        }
      }
      ui.placeStage = 'manual';
      ui.traySelected = null;
    }
    renderStep3();
  }

  function beginGame() {
    state.active = true;
    state.group = ui.setupGroup;
    state.aiGroup = E.other(ui.setupGroup);
    state.initialTurn = ui.initialTurn;
    state.turn = ui.initialTurn;
    state.numR = 6;
    state.numB = 6;
    state.pendingDice = 0;
    state.survive = E.freshSurvive();

    ++ui.epoch;
    ui.phase = 'idle';
    ui.aiStage = '';
    ui.aiPlan = null;
    ui.busySide = null;
    ui.dice = 0;
    ui.dieOwner = state.turn;
    ui.candidates = [];
    ui.selected = null;
    ui.dests = [];
    ui.lastMove = null;
    ui.lastCapture = null;
    ui.victory = null;
    ui.log = [];
    closeOverlays();

    pushLog({
      system: true,
      main: '对局开始 · 你执' + sideTag(state.group) + '，电脑执' + sideTag(state.aiGroup) + ' · ' + sideTag(state.initialTurn) + '先手'
    });

    showScreen('game');
    resetGameBoardView();
    afterTurnStart();
  }

  /* ============================================================
   * 对局流程
   * ============================================================ */

  function resetGameBoardView() {
    $('game-pieces').innerHTML = '';
    $('game-fx').innerHTML = '';
    gameView.pieceEls = {};
    for (var k in gameView.cells) {
      var c = gameView.cells[k];
      c.className = c.dataset.base;
      c.title = '';
    }
    var die = $('die');
    die.classList.remove('is-rolling', 'pop');
    displayDie(0, state.turn);
  }

  function resumeGame(banner) {
    if (!state.active) return;
    ++ui.epoch;
    ui.phase = 'idle';
    ui.aiStage = '';
    ui.aiPlan = null;
    ui.busySide = null;
    ui.dice = 0;
    ui.dieOwner = state.turn;
    ui.candidates = [];
    ui.selected = null;
    ui.dests = [];
    ui.lastMove = null;
    ui.lastCapture = null;
    ui.victory = null;
    ui.traySelected = null;
    closeOverlays();
    if (banner) pushLog({ system: true, main: banner });
    showScreen('game');
    resetGameBoardView();
    afterTurnStart();
  }

  function pauseToMenu() {
    ++ui.epoch;
    ui.phase = 'idle';
    ui.aiStage = '';
    ui.aiPlan = null;
    ui.busySide = null;
    ui.selected = null;
    ui.dests = [];
    closeOverlays();
    showScreen('menu');
    renderMenu();
    Sound.play('click');
    if (state.active) toast('已暂停，可在「继续游戏」中接着下');
  }

  function afterTurnStart() {
    if (state.turn === state.group) {
      if (state.pendingDice > 0) {
        pushLog({ system: true, main: '本回合已掷出 ' + state.pendingDice + ' 点，继续选择棋子移动' });
        beginPlayerSelection(state.pendingDice);
      } else {
        ui.phase = 'player-roll';
        ui.dieOwner = state.turn;
        ui.dice = 0;
        renderGame();
      }
    } else {
      startAiTurn();
    }
  }

  function beginPlayerSelection(dice) {
    ui.dieOwner = state.group;
    ui.dice = dice;
    ui.candidates = E.getCandidates(state.survive, state.group, dice);
    ui.selected = null;
    ui.dests = [];
    if (ui.candidates.length === 1) {
      selectPiece(ui.candidates[0]);
    } else {
      ui.phase = 'player-select';
      renderGame();
    }
  }

  function selectPiece(num) {
    var pos = E.findPiece(state, state.group, num);
    if (!pos) return;
    ui.selected = { x: pos.x, y: pos.y, num: num, side: state.group };
    ui.dests = E.getDestinations(state, state.group, pos.x, pos.y);
    ui.phase = 'player-dest';
    renderGame();
  }

  async function playerRoll() {
    if (ui.phase !== 'player-roll' || anyOverlayOpen()) return;
    var epoch = ++ui.epoch;
    ui.phase = 'rolling';
    ui.selected = null;
    ui.dests = [];
    ui.candidates = [];
    ui.dice = 0;
    ui.dieOwner = state.group;
    renderGame();
    var dice = 1 + Math.floor(Math.random() * 6);
    var ok = await animateDiceRoll(dice, state.group, epoch);
    if (!ok || epoch !== ui.epoch) return;
    state.pendingDice = dice;
    beginPlayerSelection(dice);
  }

  function isDest(x, y) {
    for (var i = 0; i < ui.dests.length; i++) {
      if (ui.dests[i].x === x && ui.dests[i].y === y) return true;
    }
    return false;
  }

  async function playerMove(tx, ty) {
    var sel = ui.selected;
    if (!sel) return;
    var epoch = ui.epoch;
    ui.phase = 'busy';
    ui.busySide = state.group;
    ui.selected = null;
    ui.dests = [];
    var out = performMove(state.group, sel.x, sel.y, tx, ty, { dice: ui.dice, candidates: ui.candidates.slice() });
    Sound.play(out.res.captured ? 'capture' : 'move');
    renderGame();
    var ok = await sleep(560, epoch);
    if (!ok || epoch !== ui.epoch) return;
    afterMoveSettled(out.victory);
  }

  async function startAiTurn() {
    var epoch = ++ui.epoch;
    ui.phase = 'ai-turn';
    ui.aiStage = 'ready';
    ui.aiPlan = null;
    ui.busySide = null;
    ui.dice = 0;
    ui.dieOwner = state.aiGroup;
    ui.candidates = [];
    ui.selected = null;
    ui.dests = [];
    renderGame();

    if (!(await sleep(680, epoch))) return;

    var dice = 1 + Math.floor(Math.random() * 6);
    ui.aiStage = 'rolling';
    renderSidebar();
    var ok = await animateDiceRoll(dice, state.aiGroup, epoch);
    if (!ok || epoch !== ui.epoch) return;

    ui.dice = dice;
    ui.dieOwner = state.aiGroup;
    var plan = E.chooseAiMove(state, state.aiGroup, dice);
    if (!plan) {
      ui.phase = 'over';
      renderGame();
      return;
    }
    ui.aiPlan = plan;
    ui.candidates = plan.candidates.slice();
    ui.selected = { x: plan.from.x, y: plan.from.y, num: plan.num, side: state.aiGroup };
    ui.dests = [{ x: plan.to.x, y: plan.to.y }];
    ui.aiStage = 'chosen';
    Sound.play('click');
    renderGame();

    if (!(await sleep(980, epoch))) return;

    ui.phase = 'busy';
    ui.busySide = state.aiGroup;
    ui.selected = null;
    ui.dests = [];
    var out = performMove(state.aiGroup, plan.from.x, plan.from.y, plan.to.x, plan.to.y, {
      dice: dice,
      candidates: plan.candidates.slice()
    });
    Sound.play(out.res.captured ? 'capture' : 'move');
    renderGame();
    if (!(await sleep(600, epoch))) return;
    afterMoveSettled(out.victory);
  }

  function performMove(side, x1, y1, x2, y2, meta) {
    var piece = state.board[y1][x1];
    var res = E.applyMove(state, x1, y1, x2, y2);
    state.pendingDice = 0;
    ui.lastMove = { from: { x: x1, y: y1 }, to: { x: x2, y: y2 }, side: side, num: piece.num };
    ui.lastCapture = res.captured ? { side: res.captured.side, num: res.captured.num } : null;

    var who = whoLabel(side);
    var main = who + '掷出 ' + meta.dice + ' 点，移动 ' + tag(side, piece.num) +
      '：(' + x1 + ',' + y1 + ') → (' + x2 + ',' + y2 + ')';
    var note = '';
    if (meta.candidates && meta.candidates.length === 2) {
      note = '在 ' + tag(side, meta.candidates[0]) + '、' + tag(side, meta.candidates[1]) + ' 中选择了 ' + tag(side, piece.num);
    } else if (meta.candidates && meta.candidates.length === 1 && meta.candidates[0] !== meta.dice) {
      note = tag(side, meta.dice) + ' 已阵亡，按相邻编号替代改走 ' + tag(side, piece.num);
    }
    if (note) main += '（' + note + '）';
    var sub = '';
    if (res.captured) {
      var own = res.captured.side === side;
      sub = '吃掉 ' + tag(res.captured.side, res.captured.num) + (own ? '（己方棋子）' : '');
    }
    pushLog({ side: side, main: main, sub: sub });

    var victory = E.checkVictory(state);
    if (victory) {
      state.active = false;
      ui.victory = victory;
      ui.phase = 'over';
      pushLog({
        system: true,
        main: '对局结束 · ' + sideName(victory.winner) + '获胜（' +
          (victory.reason === 'arrive' ? '抵达终点' : '消灭对方全部棋子') + '）'
      });
    } else {
      state.turn = E.other(side);
    }
    return { res: res, victory: victory, mover: piece };
  }

  function afterMoveSettled(victory) {
    if (victory) {
      ui.phase = 'over';
      renderGame();
      showResultOverlay();
      return;
    }
    if (state.turn === state.group) {
      ui.phase = 'player-roll';
      ui.busySide = null;
      ui.aiStage = '';
      ui.aiPlan = null;
      ui.dice = 0;
      ui.dieOwner = state.turn;
      ui.candidates = [];
      ui.selected = null;
      ui.dests = [];
      renderGame();
    } else {
      startAiTurn();
    }
  }

  function onGameCellClick(x, y) {
    if (anyOverlayOpen()) return;
    var phase = ui.phase;
    if (phase === 'player-roll') {
      attnRoll();
      return;
    }
    if (phase === 'player-select' || phase === 'player-dest') {
      var g = state.group;
      var piece = state.board[y][x];
      var isCand = !!(piece && piece.side === g && ui.candidates.indexOf(piece.num) !== -1);
      if (phase === 'player-select') {
        if (isCand) {
          Sound.play('click');
          selectPiece(piece.num);
        } else {
          Sound.play('error');
        }
        return;
      }
      // player-dest
      if (isCand) {
        // 点另一枚可选棋子＝改选（避免与“吃己方”落点混淆）
        if (!ui.selected || piece.num !== ui.selected.num) {
          Sound.play('click');
          selectPiece(piece.num);
        }
        return;
      }
      if (isDest(x, y)) {
        playerMove(x, y);
        return;
      }
      Sound.play('error');
    }
  }

  function attnRoll() {
    var btn = $('btn-roll');
    if (ui.phase !== 'player-roll') return;
    btn.classList.remove('attn');
    void btn.offsetWidth;
    btn.classList.add('attn');
    setTimeout(function () { btn.classList.remove('attn'); }, 700);
    Sound.play('click');
  }

  /* ============================================================
   * 对局渲染
   * ============================================================ */

  function spawnBurst(x, y, side) {
    var fx = $('game-fx');
    if (!fx) return;
    var b = document.createElement('div');
    b.className = 'fx-burst' + (side ? ' side-' + side : '');
    b.style.left = ((x - 1) * 20 + 10) + '%';
    b.style.top = ((y - 1) * 20 + 10) + '%';
    fx.appendChild(b);
    setTimeout(function () { b.remove(); }, 640);
  }

  function syncGamePieces() {
    var seen = {};
    var order = 0;
    var wrap = $('game-pieces');
    for (var y = 1; y <= 5; y++) {
      for (var x = 1; x <= 5; x++) {
        var p = state.board[y][x];
        if (!p) continue;
        var key = p.side + p.num;
        seen[key] = true;
        var el = gameView.pieceEls[key];
        if (!el) {
          el = document.createElement('div');
          el.className = 'piece side-' + p.side + ' pop-in';
          el.dataset.side = p.side;
          el.dataset.num = p.num;
          el.dataset.x = x;
          el.dataset.y = y;
          el.style.left = cellLeft(x);
          el.style.top = cellTop(y);
          var delay = Math.min(order * 35, 400);
          el.style.setProperty('--d', delay + 'ms');
          el.innerHTML = '<span class="token">' + p.num + '</span>';
          wrap.appendChild(el);
          gameView.pieceEls[key] = el;
          (function (node, ms) {
            setTimeout(function () { node.classList.remove('pop-in'); }, ms);
          })(el, delay + 520);
          order++;
        } else {
          el.dataset.x = x;
          el.dataset.y = y;
          el.style.left = cellLeft(x);
          el.style.top = cellTop(y);
        }
      }
    }
    for (var k in gameView.pieceEls) {
      if (seen[k]) continue;
      var cel = gameView.pieceEls[k];
      delete gameView.pieceEls[k];
      var cx = Number(cel.dataset.x) || 1;
      var cy = Number(cel.dataset.y) || 1;
      cel.classList.remove('pop-in', 'is-selected', 'is-eligible');
      spawnBurst(cx, cy, cel.dataset.side);
      cel.classList.add('is-captured');
      (function (node) {
        setTimeout(function () { node.remove(); }, 540);
      })(cel);
    }
  }

  function updateGameHighlights() {
    var phase = ui.phase;
    var pickSide = (phase === 'player-select' || phase === 'player-dest') ? state.group : null;
    var aiChosen = (phase === 'ai-turn' && ui.aiStage === 'chosen' && ui.aiPlan) ? ui.aiPlan : null;
    for (var y = 1; y <= 5; y++) {
      for (var x = 1; x <= 5; x++) {
        var cell = gameView.cells[x + ',' + y];
        var cls = cell.dataset.base;
        var title = '';
        if (ui.lastMove) {
          if (ui.lastMove.from.x === x && ui.lastMove.from.y === y) cls += ' last-from';
          if (ui.lastMove.to.x === x && ui.lastMove.to.y === y) cls += ' last-to';
        }
        var p = state.board[y][x];
        if (p) cls += ' has-piece';
        if (pickSide) {
          if (p && p.side === pickSide && ui.candidates.indexOf(p.num) !== -1) {
            cls += ' can-pick';
            title = '选择 ' + p.side + p.num;
          }
          if (phase === 'player-dest' && isDest(x, y)) {
            cls += ' is-dest';
            if (p) cls += (p.side === pickSide) ? ' is-dest-own' : ' is-dest-enemy';
            title = '移动到 (' + x + ',' + y + ')' + (p ? '，吃掉' + (p.side === pickSide ? '己方 ' : '对方 ') + p.side + p.num : '');
          }
        } else if (aiChosen) {
          if (aiChosen.to.x === x && aiChosen.to.y === y) {
            cls += ' is-dest';
            if (p) cls += (p.side === state.aiGroup) ? ' is-dest-own' : ' is-dest-enemy';
            title = '对手的落点 (' + x + ',' + y + ')';
          }
        }
        cell.className = cls;
        cell.title = title;
      }
    }
  }

  function updateGamePieceStates() {
    var phase = ui.phase;
    var pickSide = null, cands = [], sel = null;
    if (phase === 'player-select' || phase === 'player-dest') {
      pickSide = state.group;
      cands = ui.candidates;
      sel = ui.selected;
    } else if (phase === 'ai-turn' && ui.aiStage === 'chosen') {
      sel = ui.selected;
    }
    for (var key in gameView.pieceEls) {
      var el = gameView.pieceEls[key];
      var side = el.dataset.side;
      var num = Number(el.dataset.num);
      var isSel = !!(sel && sel.side === side && sel.num === num);
      var isCand = !!(pickSide && side === pickSide && cands.indexOf(num) !== -1);
      el.classList.toggle('is-selected', isSel);
      el.classList.toggle('is-eligible', isCand && !isSel);
    }
  }

  function pickChipsHtml(side) {
    var html = '';
    for (var i = 0; i < ui.candidates.length; i++) {
      var n = ui.candidates[i];
      var active = ui.selected && ui.selected.side === side && ui.selected.num === n;
      html += '<button type="button" class="pick-chip side-' + side + (active ? ' is-active' : '') +
        '" data-num="' + n + '">' + side + n + '</button>';
    }
    return html;
  }

  function victoryReason(v) {
    if (v.reason === 'arrive') {
      return v.winner === 'R' ? '红方棋子抵达终点 (5,5)' : '蓝方棋子抵达终点 (1,1)';
    }
    return sideName(v.winner) + '消灭了' + sideName(E.other(v.winner)) + '的全部棋子';
  }

  function renderSidebar() {
    var g = state.group;
    var ai = state.aiGroup;
    var phase = ui.phase;
    var over = (phase === 'over' && ui.victory) ? ui.victory : null;
    var mover = phase === 'busy' ? ui.busySide : state.turn;
    if (!mover) mover = state.turn || 'R';

    // 回合卡片
    var card = $('turn-card');
    var cardSide = over ? over.winner : mover;
    card.dataset.side = cardSide;
    var isMine = over ? over.winner === g : mover === g;
    card.classList.toggle('is-your-turn', !over && isMine);
    $('turn-title').textContent = over ? '对局结束' : (isMine ? '你的回合' : '对手的回合');
    $('turn-badge').textContent = over
      ? sideName(over.winner) + '获胜'
      : (isMine ? '你 · ' + sideName(g) : '对手 · ' + sideName(ai));

    var turnSub = '';
    if (phase === 'player-roll') turnSub = '点击「掷骰子」开始本回合';
    else if (phase === 'rolling') turnSub = '骰子落定中…';
    else if (phase === 'player-select') turnSub = '掷出 ' + ui.dice + ' 点，两枚相邻编号的棋子都可以移动，请选择一枚';
    else if (phase === 'player-dest') turnSub = '已选中 ' + tag(g, ui.selected.num) + '，请点击高亮格落子';
    else if (phase === 'busy') turnSub = '棋子移动中…';
    else if (phase === 'ai-turn') {
      turnSub = ui.aiStage === 'ready' ? '对手正在思考…'
        : ui.aiStage === 'rolling' ? '对手正在掷骰子…'
        : '对手已选定棋子与落点';
    } else if (phase === 'over') turnSub = '本局已经结束';
    $('turn-sub').innerHTML = turnSub;

    // 骰子区
    var canRoll = phase === 'player-roll';
    $('dice-card').classList.toggle('can-roll', canRoll);
    $('btn-roll').disabled = !canRoll;
    var animatingDie = phase === 'rolling' || (phase === 'ai-turn' && ui.aiStage === 'rolling');
    if (!animatingDie) displayDie(ui.dice || 0, ui.dieOwner || cardSide);

    // 指示文字
    var pm = '', ps = '';
    if (phase === 'player-roll') {
      pm = '等待掷骰';
      ps = '按空格或回车也可以掷骰子。';
    } else if (phase === 'rolling') {
      pm = '掷骰中…';
    } else if (phase === 'player-select') {
      pm = '掷出 ' + ui.dice + ' 点 · ' + tag(g, ui.dice) + ' 已不在棋盘上';
      ps = '按相邻编号替代规则，两枚相邻编号的棋子都可以移动：' + pickChipsHtml(g);
    } else if (phase === 'player-dest') {
      pm = '移动 ' + tag(g, ui.selected.num) + '：请选择落点';
      ps = '金点＝空格 · 实线圈＝吃对方 · 虚线圈＝吃己方';
      if (ui.candidates.length === 2) ps += '<br>改选棋子：' + pickChipsHtml(g);
      // 落点上是另一枚可选棋子时，点它会改选，因此给一个明确的“吃己方”按钮
      var conflict = '';
      for (var i = 0; i < ui.dests.length; i++) {
        var dx = ui.dests[i].x, dy = ui.dests[i].y;
        var dp = state.board[dy][dx];
        if (dp && dp.side === g && ui.candidates.indexOf(dp.num) !== -1) {
          conflict += '<button type="button" class="pick-chip side-' + g + ' pick-chip-cap" data-move="' + dx + ',' + dy + '">吃掉己方 ' + dp.side + dp.num + '</button>';
        }
      }
      if (conflict) ps += '<br>落点为己方可选棋子：' + conflict;
    } else if (phase === 'busy' && ui.lastMove) {
      var lm = ui.lastMove;
      pm = whoLabel(lm.side) + '移动 ' + tag(lm.side, lm.num) + '：(' + lm.from.x + ',' + lm.from.y + ') → (' + lm.to.x + ',' + lm.to.y + ')';
      ps = ui.lastCapture
        ? '吃掉 ' + tag(ui.lastCapture.side, ui.lastCapture.num) + (ui.lastCapture.side === lm.side ? '（己方棋子）' : '')
        : '';
    } else if (phase === 'ai-turn') {
      if (ui.aiStage === 'ready') {
        pm = '对手的回合';
        ps = '对手正在思考…';
      } else if (ui.aiStage === 'rolling') {
        pm = '对手正在掷骰子…';
      } else if (ui.aiStage === 'chosen' && ui.aiPlan) {
        var pl = ui.aiPlan;
        pm = '对手掷出 ' + ui.dice + ' 点 · 选择 ' + tag(ai, pl.num);
        var note = '';
        if (pl.candidates.length === 2) {
          note = '在 ' + tag(ai, pl.candidates[0]) + '、' + tag(ai, pl.candidates[1]) + ' 中选择了 ' + tag(ai, pl.num) + '；';
        } else if (pl.candidates[0] !== ui.dice) {
          note = tag(ai, ui.dice) + ' 已阵亡，按相邻编号替代改走 ' + tag(ai, pl.num) + '；';
        }
        var target = state.board[pl.to.y][pl.to.x];
        ps = note + '落点 (' + pl.from.x + ',' + pl.from.y + ') → (' + pl.to.x + ',' + pl.to.y + ')' +
          (target ? '，吃掉 ' + tag(target.side, target.num) + (target.side === ai ? '（己方棋子）' : '') : '');
      }
    } else if (over) {
      pm = sideName(over.winner) + '获胜';
      ps = victoryReason(over);
    }
    $('prompt-main').innerHTML = pm;
    $('prompt-sub').innerHTML = ps;

    $('game-players').textContent = '你执' + sideName(g) + ' · 对手执' + sideName(ai);
  }

  function renderGame() {
    syncGamePieces();
    updateGameHighlights();
    updateGamePieceStates();
    renderSidebar();
  }

  /* ---------- 对局记录 ---------- */

  function logItemHtml(it) {
    var cls = 'log-item' + (it.system ? ' system' : (it.side ? ' side-' + it.side : ''));
    return '<li class="' + cls + '"><span class="log-dot"></span><span class="log-body">' +
      (it.main || '') + (it.sub ? '<span class="log-sub">' + it.sub + '</span>' : '') + '</span></li>';
  }

  function logMoveCount() {
    var n = 0;
    for (var i = 0; i < ui.log.length; i++) if (!ui.log[i].system) n++;
    return n;
  }

  function renderLog() {
    var list = $('log-list');
    var html = '';
    for (var i = 0; i < ui.log.length; i++) html += logItemHtml(ui.log[i]);
    list.innerHTML = html;
    $('log-count').textContent = logMoveCount() + ' 步';
    list.scrollTop = list.scrollHeight;
  }

  function pushLog(item) {
    ui.log.push(item);
    var list = $('log-list');
    list.insertAdjacentHTML('beforeend', logItemHtml(item));
    $('log-count').textContent = logMoveCount() + ' 步';
    list.scrollTop = list.scrollHeight;
  }

  /* ---------- 结算 ---------- */

  function showResultOverlay() {
    var v = ui.victory;
    if (!v) return;
    var meWon = v.winner === state.group;
    var modal = $('result-modal');
    modal.classList.toggle('side-B', v.winner === 'B');
    modal.classList.toggle('side-R', v.winner !== 'B');
    $('result-seal').textContent = meWon ? '胜' : '负';
    $('result-title').textContent = sideName(v.winner) + '获胜';
    $('result-reason').textContent = victoryReason(v);
    $('result-you').textContent = meWon
      ? '恭喜！你执' + sideName(state.group) + '赢下了这一局。'
      : '很遗憾，电脑执' + sideName(state.aiGroup) + '赢下了这一局。';
    openOverlay('overlay-result');
    Sound.play(meWon ? 'win' : 'lose');
  }

  /* ============================================================
   * 音效开关与键盘
   * ============================================================ */

  function renderSoundBtn() {
    var b = $('btn-sound');
    b.textContent = Sound.muted ? '音效：关' : '音效：开';
    b.setAttribute('aria-pressed', Sound.muted ? 'false' : 'true');
  }

  function toggleSound() {
    Sound.muted = !Sound.muted;
    try { localStorage.setItem(MUTE_KEY, Sound.muted ? '1' : '0'); } catch (e) {}
    renderSoundBtn();
    if (!Sound.muted) Sound.play('click');
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      if (!$('overlay-confirm').hidden) { closeConfirm(false); return; }
      if (!$('overlay-rules').hidden) { closeOverlay('overlay-rules'); return; }
      if (!$('overlay-result').hidden) return;
      if (ui.screen === 'game') pauseToMenu();
      return;
    }
    if (ui.screen !== 'game' || anyOverlayOpen()) return;
    if (e.key === ' ' || e.code === 'Space' || e.key === 'Enter') {
      var t = e.target;
      var isControl = t && t.tagName && (t.tagName === 'BUTTON' || t.tagName === 'A' || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
      if (isControl) return;
      if (ui.phase === 'player-roll') {
        e.preventDefault();
        playerRoll();
      } else if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
      }
    }
  }

  /* ============================================================
   * 初始化与事件绑定
   * ============================================================ */

  function init() {
    setupView.cells = createCells($('setup-cells'), onSetupCellClick);
    gameView.cells = createCells($('game-cells'), function (x, y) {
      var ae = document.activeElement;
      if (ae && ae.classList && ae.classList.contains('cell')) ae.blur();
      onGameCellClick(x, y);
    });

    // 菜单
    var menuItems = document.querySelectorAll('.menu-item');
    for (var i = 0; i < menuItems.length; i++) {
      menuItems[i].addEventListener('click', function () { onMenuAction(this.dataset.action); });
    }
    $('btn-export').addEventListener('click', function () { Sound.play('click'); doExport(); });
    $('btn-import').addEventListener('click', onImportClick);
    $('file-import').addEventListener('change', onFilePicked);

    // 开局设置
    $('setup-cancel').addEventListener('click', cancelSetup);
    var factions = document.querySelectorAll('.faction-card');
    for (i = 0; i < factions.length; i++) {
      factions[i].addEventListener('click', function () {
        ui.setupGroup = this.dataset.group;
        Sound.play('click');
        renderStep1();
      });
    }
    $('btn-to-coin').addEventListener('click', function () {
      if (!ui.setupGroup) return;
      Sound.play('click');
      goStep(2);
    });
    $('btn-coin-back').addEventListener('click', function () {
      Sound.play('click');
      goStep(1);
    });
    $('btn-coin-next').addEventListener('click', function () {
      if (!ui.initialTurn) return;
      Sound.play('click');
      goStep(3);
    });
    var guessBtns = document.querySelectorAll('.btn-guess');
    for (i = 0; i < guessBtns.length; i++) {
      guessBtns[i].addEventListener('click', function () { handleGuess(Number(this.dataset.guess)); });
    }
    $('btn-random').addEventListener('click', enterRandom);
    $('btn-manual').addEventListener('click', enterManual);
    $('tray').addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.tray-piece') : null;
      if (b) onTrayClick(Number(b.dataset.num));
    });
    $('btn-manual-back').addEventListener('click', backToChoose);
    $('btn-manual-done').addEventListener('click', finishManual);
    $('btn-replace').addEventListener('click', replacePlacement);
    $('btn-start-game').addEventListener('click', beginGame);

    // 对局
    $('btn-pause').addEventListener('click', pauseToMenu);
    $('btn-roll').addEventListener('click', playerRoll);
    $('btn-sound').addEventListener('click', toggleSound);
    $('btn-rules-game').addEventListener('click', function () {
      Sound.play('click');
      openOverlay('overlay-rules');
    });
    $('prompt-sub').addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.pick-chip') : null;
      if (!b || b.disabled) return;
      if (b.dataset.move) {
        if (ui.phase !== 'player-dest') return;
        var xy = b.dataset.move.split(',');
        var mx = Number(xy[0]), my = Number(xy[1]);
        if (isDest(mx, my)) { Sound.play('click'); playerMove(mx, my); }
        return;
      }
      if (ui.phase !== 'player-select' && ui.phase !== 'player-dest') return;
      var num = Number(b.dataset.num);
      if (!num) return;
      Sound.play('click');
      selectPiece(num);
    });

    // 弹层
    $('overlay-rules').addEventListener('click', function (e) {
      if (e.target === this) closeOverlay('overlay-rules');
    });
    var closers = document.querySelectorAll('[data-close]');
    for (i = 0; i < closers.length; i++) {
      closers[i].addEventListener('click', function () { closeOverlay(this.dataset.close); });
    }
    $('overlay-confirm').addEventListener('click', function (e) {
      if (e.target === this) closeConfirm(false);
    });
    $('confirm-cancel').addEventListener('click', function () { closeConfirm(false); });
    $('confirm-ok').addEventListener('click', function () { Sound.play('click'); closeConfirm(true); });
    $('btn-again').addEventListener('click', function () {
      closeOverlay('overlay-result');
      Sound.play('click');
      startSetup();
    });
    $('btn-result-menu').addEventListener('click', function () {
      closeOverlay('overlay-result');
      Sound.play('click');
      ++ui.epoch;
      showScreen('menu');
      renderMenu();
    });

    document.addEventListener('keydown', onKeyDown);

    try { Sound.muted = localStorage.getItem(MUTE_KEY) === '1'; } catch (e) { Sound.muted = false; }
    renderSoundBtn();
    renderMenu();
    showScreen('menu');
  }

  init();
})();
