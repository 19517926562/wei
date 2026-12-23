/*
 * 爱恩斯坦棋 · 规则引擎
 * 逐项移植自 einstein.cpp（作者：魏鑫宇），不依赖 DOM，可在浏览器与 Node 中运行。
 * 坐标约定与原程序一致：x 为列（左→右 1..5），y 为行（上→下 1..5），board[y][x]。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.EinsteinEngine = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  var SIDES = ['R', 'B'];

  // 出发格（与原程序 randomset / AIset 的扫描顺序一致，第 6 个是中心格）
  var ZONES = {
    R: [[1, 1], [2, 1], [3, 1], [1, 2], [2, 2], [1, 3]],
    B: [[5, 5], [4, 5], [3, 5], [5, 4], [4, 4], [5, 3]]
  };

  // 三个前进方向的扫描顺序，与原程序 AI 选落点时的循环顺序一致
  // 红：下(y+1)、右(x+1)、右下(x+1,y+1)；蓝：左上、左、上
  var MOVES = {
    R: [[0, 1], [1, 0], [1, 1]],
    B: [[-1, -1], [-1, 0], [0, -1]]
  };

  function other(side) { return side === 'R' ? 'B' : 'R'; }
  function inBoard(x, y) { return x >= 1 && x <= 5 && y >= 1 && y <= 5; }
  function inZone(side, x, y) { return side === 'R' ? x + y <= 4 : x + y >= 8; }
  function tokenOf(piece) { return piece ? piece.side + piece.num : '..'; }

  function emptyBoard() {
    var b = [];
    for (var y = 0; y <= 5; y++) b.push([null, null, null, null, null, null]);
    return b;
  }

  function freshSurvive() {
    return {
      R: [false, true, true, true, true, true, true],
      B: [false, true, true, true, true, true, true]
    };
  }

  function createState() {
    return {
      active: false,
      group: null,        // 玩家阵营
      aiGroup: null,      // 人机阵营
      initialTurn: null,
      turn: null,         // 当前行棋方
      numR: 6,
      numB: 6,
      survive: freshSurvive(),
      pendingDice: 0,     // 已掷出但尚未走子的点数（暂停后保留）
      board: emptyBoard()
    };
  }

  function zoneCells(side) {
    return ZONES[side].map(function (c) { return { x: c[0], y: c[1] }; });
  }

  // 随机布阵：6 枚棋子随机落入 6 个出发格
  function randomPlace(state, side, rng) {
    rng = rng || Math.random;
    var cells = zoneCells(side);
    for (var i = cells.length - 1; i > 0; i--) {
      var k = Math.floor(rng() * (i + 1));
      var t = cells[i]; cells[i] = cells[k]; cells[k] = t;
    }
    for (var n = 1; n <= 6; n++) {
      state.board[cells[n - 1].y][cells[n - 1].x] = { side: side, num: n };
    }
  }

  // AI 策略布阵（对应原程序 AIset）：
  // 角格放 1/6 之一，内部中心格放 3/4 之一，其余两格填 2、5
  function strategyPlace(state, side, rng) {
    rng = rng || Math.random;
    var r = function () { return Math.floor(rng() * 2); };
    var put = function (num, x, y) { state.board[y][x] = { side: side, num: num }; };

    if (side === 'R') {
      // (1,1) 放 1 或 6，另一个放到 (2,1) 或 (1,2)
      if (r()) {
        put(1, 1, 1);
        if (r()) put(6, 2, 1); else put(6, 1, 2);
      } else {
        put(6, 1, 1);
        if (r()) put(1, 2, 1); else put(1, 1, 2);
      }
      // (2,2) 放 3 或 4，另一个放到 (3,1) 或 (1,3)
      if (r()) {
        put(3, 2, 2);
        if (r()) put(4, 3, 1); else put(4, 1, 3);
      } else {
        put(4, 2, 2);
        if (r()) put(3, 3, 1); else put(3, 1, 3);
      }
    } else {
      // (5,5) 放 1 或 6，另一个放到 (5,4) 或 (4,5)
      if (r()) {
        put(1, 5, 5);
        if (r()) put(6, 5, 4); else put(6, 4, 5);
      } else {
        put(6, 5, 5);
        if (r()) put(1, 5, 4); else put(1, 4, 5);
      }
      // (4,4) 放 3 或 4，另一个放到 (5,3) 或 (3,5)
      if (r()) {
        put(3, 4, 4);
        if (r()) put(4, 5, 3); else put(4, 3, 5);
      } else {
        put(4, 4, 4);
        if (r()) put(3, 5, 3); else put(3, 3, 5);
      }
    }

    // 剩余两格依次填 2、5（按原程序扫描顺序）
    var rest = [2, 5];
    var idx = 0;
    for (var i = 0; i < ZONES[side].length; i++) {
      var c = ZONES[side][i];
      if (!state.board[c[1]][c[0]]) {
        state.board[c[1]][c[0]] = { side: side, num: rest[idx++] };
      }
    }
  }

  function findPiece(state, side, num) {
    for (var y = 1; y <= 5; y++) {
      for (var x = 1; x <= 5; x++) {
        var p = state.board[y][x];
        if (p && p.side === side && p.num === num) return { x: x, y: y };
      }
    }
    return null;
  }

  // 选子规则：点数对应的棋子存活则必须移动它；否则在下方、上方的最近存活编号中选
  function getCandidates(survive, side, dice) {
    var alive = survive[side];
    if (alive[dice]) return [dice];
    var low = dice - 1;
    while (low >= 1 && !alive[low]) low--;
    var high = dice + 1;
    while (high <= 6 && !alive[high]) high++;
    var list = [];
    if (low >= 1) list.push(low);
    if (high <= 6) list.push(high);
    return list;
  }

  // 某枚棋子的全部合法落点（在棋盘内即可，目标格有棋子也能落）
  function getDestinations(state, side, x, y) {
    var out = [];
    var dirs = MOVES[side];
    for (var i = 0; i < dirs.length; i++) {
      var nx = x + dirs[i][0];
      var ny = y + dirs[i][1];
      if (!inBoard(nx, ny)) continue;
      out.push({ x: nx, y: ny, piece: state.board[ny][nx] });
    }
    return out;
  }

  // 移动 + 吃子：目标格有棋子（不论敌我）就移出棋盘
  function applyMove(state, x1, y1, x2, y2) {
    var piece = state.board[y1][x1];
    var captured = state.board[y2][x2] || null;
    if (captured) {
      state.survive[captured.side][captured.num] = false;
      if (captured.side === 'R') state.numR--; else state.numB--;
    }
    state.board[y2][x2] = piece;
    state.board[y1][x1] = null;
    return { piece: piece, captured: captured };
  }

  // 胜负判定（与原程序顺序一致：先看蓝方，再看红方）
  function checkVictory(state) {
    var at11 = state.board[1][1];
    var at55 = state.board[5][5];
    if (state.numR === 0 || (at11 && at11.side === 'B')) {
      return { winner: 'B', reason: (at11 && at11.side === 'B') ? 'arrive' : 'eliminate' };
    }
    if (state.numB === 0 || (at55 && at55.side === 'R')) {
      return { winner: 'R', reason: (at55 && at55.side === 'R') ? 'arrive' : 'eliminate' };
    }
    return null;
  }

  // 选到某颗棋子的“可能性”（对应原程序 probability）
  function probability(survive, side, num) {
    var alive = survive[side];
    if (!alive[num]) return 0;
    var sum = 1;
    var low = num - 1;
    while (low >= 1) {
      if (alive[low]) break;
      sum++;
      low--;
    }
    var high = num + 1;
    while (high <= 6) {
      if (alive[high]) break;
      sum++;
      high++;
    }
    return sum;
  }

  // 移动到某格的价值（对应原程序 ValueMove，逐项保留原数值）
  function valueMove(state, side, x, y) {
    if (!inBoard(x, y)) return -100000;
    var cell = state.board[y][x];
    var sum = 0;
    var d, opd, numop, i, j, c;

    if (side === 'R') {
      // 距离红方终点 (5,5) 的步数
      var dx = 5 - x, dy = 5 - y;
      d = Math.min(dx, dy) + Math.abs(dx - dy);
      sum += d === 0 ? 10000 : d === 1 ? 1000 : (d === 2 || d === 3) ? 100 : 10;

      // 吃子价值
      if (cell && cell.side === 'R') sum -= 1;
      else if (!cell) sum += 10;
      else {
        sum += state.numB === 1 ? 10000 : state.numB === 2 ? 1000 : 100;
        opd = Math.min(x - 1, y - 1) + Math.abs((x - 1) - (y - 1));
        sum += opd === 1 ? 10000 : opd === 2 ? 1000 : opd === 3 ? 100 : 0;
      }

      // 落点右侧/下侧/右下侧相邻格的蓝方棋子威胁
      numop = 0;
      for (i = y; i <= y + 1; i++) {
        for (j = x; j <= x + 1; j++) {
          if (i === y && j === x) continue;
          if (i > 5 || j > 5) continue;
          c = state.board[i][j];
          if (c && c.side === 'B') numop += probability(state.survive, 'B', c.num);
        }
      }
      if (numop >= 3) sum -= 1000;
    } else {
      // 距离蓝方终点 (1,1) 的步数
      var bx = x - 1, by = y - 1;
      d = Math.min(bx, by) + Math.abs(bx - by);
      sum += d === 0 ? 10000 : d === 1 ? 1000 : (d === 2 || d === 3) ? 100 : 10;

      // 吃子价值
      if (cell && cell.side === 'B') sum += 1;
      else if (!cell) sum += 10;
      else {
        sum += state.numR === 1 ? 10000 : state.numR === 2 ? 1000 : 100;
        opd = Math.min(5 - x, 5 - y) + Math.abs((5 - x) - (5 - y));
        sum += opd === 1 ? 10000 : opd === 2 ? 1000 : opd === 3 ? 100 : 0;
      }

      // 落点左侧/上侧/左上侧相邻格的红方棋子威胁
      numop = 0;
      for (i = y - 1; i <= y; i++) {
        for (j = x - 1; j <= x; j++) {
          if (i === y && j === x) continue;
          if (i < 1 || j < 1) continue;
          c = state.board[i][j];
          if (c && c.side === 'R') numop += probability(state.survive, 'R', c.num);
        }
      }
      if (numop >= 3) sum -= 1000;
    }
    return sum;
  }

  // 某枚棋子的最佳落点：价值并列时取扫描顺序靠前的（与原程序循环一致）
  function bestMoveForPiece(state, side, x, y) {
    var dirs = MOVES[side];
    var best = null;
    for (var i = 0; i < dirs.length; i++) {
      var tx = x + dirs[i][0];
      var ty = y + dirs[i][1];
      var v = valueMove(state, side, tx, ty);
      if (!best || v > best.value) best = { from: { x: x, y: y }, to: { x: tx, y: ty }, value: v };
    }
    return best;
  }

  // 人机决策（对应原程序 AI）：返回选中的棋子与落点，不修改 state
  function chooseAiMove(state, side, dice) {
    var cands = getCandidates(state.survive, side, dice);
    var options = [];
    for (var i = 0; i < cands.length; i++) {
      var pos = findPiece(state, side, cands[i]);
      if (!pos) continue;
      var best = bestMoveForPiece(state, side, pos.x, pos.y);
      options.push({ num: cands[i], from: best.from, to: best.to, value: best.value });
    }
    if (!options.length) return null;
    if (options.length === 1) {
      return { num: options[0].num, from: options[0].from, to: options[0].to, value: options[0].value, candidates: cands };
    }
    // 两个相邻编号都可选时：后一个（编号较大）严格更优才选它，否则选编号较小的
    var chosen = options[1].value > options[0].value ? options[1] : options[0];
    return { num: chosen.num, from: chosen.from, to: chosen.to, value: chosen.value, candidates: cands };
  }

  // ---------- 存档（与 C++ 版 einstein_save.txt 格式一致） ----------

  function serializeSave(state) {
    var lines = [];
    lines.push('einstein_save');
    lines.push([state.group, state.turn, state.numR, state.numB, state.pendingDice || 0].join(' '));
    for (var s = 0; s < 2; s++) {
      var side = SIDES[s];
      var arr = [];
      for (var i = 1; i <= 6; i++) arr.push(state.survive[side][i] ? 1 : 0);
      lines.push(arr.join(' '));
    }
    for (var y = 1; y <= 5; y++) {
      var row = [];
      for (var x = 1; x <= 5; x++) row.push(tokenOf(state.board[y][x]));
      lines.push(row.join(' '));
    }
    return lines.join('\n') + '\n';
  }

  function fail(error) { return { ok: false, error: error }; }
  function isUInt(t) { return /^\d+$/.test(t); }

  function parseSave(text) {
    if (typeof text !== 'string' || !text.trim()) return fail('存档内容为空');
    var tokens = text.split(/\s+/).filter(Boolean);
    var idx = 0;
    var next = function () { return idx < tokens.length ? tokens[idx++] : null; };

    var title = next();
    if (title !== 'einstein_save') return fail('文件打开错误：缺少 einstein_save 标识');

    var groupIn = next(), turnIn = next(), numRIn = next(), numBIn = next(), nowIn = next();
    if (groupIn === null || turnIn === null || numRIn === null || numBIn === null || nowIn === null) {
      return fail('文档无法读取或内容不完整');
    }
    if ((groupIn !== 'R' && groupIn !== 'B') || (turnIn !== 'R' && turnIn !== 'B')) return fail('存档内容不合法');
    if (!isUInt(numRIn) || !isUInt(numBIn) || !isUInt(nowIn)) return fail('存档内容不合法');
    var numR = parseInt(numRIn, 10), numB = parseInt(numBIn, 10), now = parseInt(nowIn, 10);
    if (numR < 1 || numR > 6 || numB < 1 || numB > 6 || now < 0 || now > 6) return fail('存档内容不合法');

    var surviveIn = freshSurvive();
    for (var s = 0; s < 2; s++) {
      for (var k = 1; k <= 6; k++) {
        var bit = next();
        if (bit === null) return fail('文档无法读取或内容不完整');
        if (bit !== '0' && bit !== '1') return fail('存档内容不合法');
        surviveIn[SIDES[s]][k] = bit === '1';
      }
    }

    var boardIn = emptyBoard();
    var flag = { R: [false, false, false, false, false, false, false], B: [false, false, false, false, false, false, false] };
    var countR = 0, countB = 0;
    for (var y = 1; y <= 5; y++) {
      for (var x = 1; x <= 5; x++) {
        var t = next();
        if (t === null) return fail('文档无法读取或内容不完整');
        if (t === '..') continue;
        if (t.length === 2 && (t[0] === 'R' || t[0] === 'B') && t[1] >= '1' && t[1] <= '6') {
          var side = t[0], num = t[1] - '0';
          if (flag[side][num]) return fail('存档内容不合法：棋子 ' + t + ' 重复出现');
          flag[side][num] = true;
          boardIn[y][x] = { side: side, num: num };
          if (side === 'R') countR++; else countB++;
        } else {
          return fail('存档内容不合法：无法识别的棋子 "' + t + '"');
        }
      }
    }
    if (countR !== numR || countB !== numB) return fail('存档数据有误：在场棋子数与记录不符');
    for (s = 0; s < 2; s++) {
      for (k = 1; k <= 6; k++) {
        if (surviveIn[SIDES[s]][k] !== flag[SIDES[s]][k]) return fail('存档数据有误：存活状态与棋盘不一致');
      }
    }

    var state = createState();
    state.active = true;
    state.group = groupIn;
    state.aiGroup = other(groupIn);
    state.initialTurn = turnIn;
    state.turn = turnIn;
    state.numR = numR;
    state.numB = numB;
    state.pendingDice = now;
    state.survive = surviveIn;
    state.board = boardIn;
    return { ok: true, state: state };
  }

  return {
    ZONES: ZONES,
    MOVES: MOVES,
    other: other,
    inBoard: inBoard,
    inZone: inZone,
    tokenOf: tokenOf,
    emptyBoard: emptyBoard,
    freshSurvive: freshSurvive,
    createState: createState,
    randomPlace: randomPlace,
    strategyPlace: strategyPlace,
    findPiece: findPiece,
    getCandidates: getCandidates,
    getDestinations: getDestinations,
    applyMove: applyMove,
    checkVictory: checkVictory,
    probability: probability,
    valueMove: valueMove,
    bestMoveForPiece: bestMoveForPiece,
    chooseAiMove: chooseAiMove,
    serializeSave: serializeSave,
    parseSave: parseSave
  };
});
