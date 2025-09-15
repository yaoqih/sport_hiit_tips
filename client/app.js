/**
 * HIIT 单页应用（无依赖）
 * 约束与实现要点：
 * - 数据存储：localStorage 单键 "hiit.v1"
 * - 仅原生 DOM API：addEventListener/querySelector
 * - 计划调度：页面开启时有效；到点 UI 横幅 + Notification（若授权）
 * - 训练引擎：work/rest/roundRest 流程，暂停/恢复，刷新不丢失
 * - 圆环：#ring 使用 CSS 自定义属性 --p 渲染 conic-gradient 进度
 */
(() => {
  'use strict';

  // ========= 常量与工具 =========
  const STORAGE_KEY = 'hiit.v1';
  const TICK_MS = 250;
  const SAVE_THROTTLE_MS = 400;
  const weekDays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const now = () => Date.now();
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const id = () => Math.random().toString(36).slice(2, 10);

  const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
  const fmtTime = (sec) => {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return pad2(m) + ':' + pad2(r);
  };
  const parseHHmm = (str) => {
    const [h, m] = (str || '00:00').split(':').map((x) => parseInt(x, 10) || 0);
    return { h: clamp(h, 0, 23), m: clamp(m, 0, 59) };
  };
  const fmtWeekdayTime = (weekday, hhmm) => `${weekDays[weekday]} ${hhmm}`;

  // ========= 状态模型 =========
  /** @type {AppState} */
  let state = loadState();

  // UI 临时状态（不入库）
  const ui = {
    reminderActive: null, // { planId, ts, until }
    lastTickSecond: -1,   // 用于 1s UI 刷新
  };

  // ========= DOM refs =========
  const els = {
    profileSelect: $('#profileSelect'),
    soundToggle: $('#soundToggle'),
    volumeSlider: $('#volumeSlider'),
    enableNotifyBtn: $('#enableNotifyBtn'),
    notifyStatus: $('#notifyStatus'),
  
    tabTimer: $('#tabTimer'),
    tabManage: $('#tabManage'),
    viewTimer: $('#viewTimer'),
    viewManage: $('#viewManage'),
  
    addPlanBtn: $('#addPlanBtn'),
    planList: $('#planList'),
    planEditor: $('#planEditor'),
    scheduleEditor: $('#scheduleEditor .rows'),
    addScheduleRowBtn: $('#addScheduleRow'),
    addCircuitBtn: $('#addCircuitBtn'),
    circuitsWrap: $('#circuitsEditor .circuits'),
    planName: $('#planName'),
  
    nextReminderText: $('#nextReminderText'),
  
    startBtn: $('#startBtn'),
    startPlanLabel: $('#startPlanLabel'),
  
    sessionPlanTitle: $('#sessionPlanTitle'),
    ring: $('#ring'),
    ringInner: $('#ringInner'),
    phaseLabel: $('#phaseLabel'),
    stepLabel: $('#stepLabel'),
    prevBtn: $('#prevBtn'),
    pauseBtn: $('#pauseBtn'),
    nextBtn: $('#nextBtn'),
    extend10Btn: $('#extend10Btn'),
    extend30Btn: $('#extend30Btn'),
    endSessionBtn: $('#endSessionBtn'),
    sessionControls: $('#sessionControls'),
    logList: $('#logList'),
    exerciseTipText: $('#exerciseTipText'),

    // 云端存储元素
    serverUrl: $('#serverUrl'),
    serverUser: $('#serverUser'),
    loadFromServerBtn: $('#loadFromServerBtn'),
    saveToServerBtn: $('#saveToServerBtn'),
    serverStatus: $('#serverStatus'),
  };

  // ========= 存储 =========
  let saveTimer = null;
  function saveState(throttle = true) {
    try {
      if (!throttle) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        return;
      }
      if (saveTimer) return;
      saveTimer = setTimeout(() => {
        saveTimer = null;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      }, SAVE_THROTTLE_MS);
    } catch (err) {
      console.warn('保存失败', err);
    }
  }

  function loadState() {
    try {
      const txt = localStorage.getItem(STORAGE_KEY);
      if (!txt) return createDefaultState();
      const obj = JSON.parse(txt);
      // 基础兼容
      obj.version = 1;
      obj.settings = obj.settings || { volume: 0.6, soundEnabled: true, notifyEnabled: false };
      // 云端默认配置
      if (!('serverUrl' in obj.settings)) obj.settings.serverUrl = 'http://localhost:3000';
      if (!('lastServerUser' in obj.settings)) obj.settings.lastServerUser = '';
      obj.uiPrefs = obj.uiPrefs || { lastPanel: 'plans' };
      if (!('activeView' in obj.uiPrefs)) obj.uiPrefs.activeView = 'timer';
      obj.activeSession = obj.activeSession || null;
      obj.profiles = obj.profiles || [];
      obj.plans = obj.plans || [];
      if (!obj.activeProfileId && obj.profiles.length) obj.activeProfileId = obj.profiles[0].id;
      if (!obj.uiPrefs.selectedPlanId) {
        const first = obj.plans.find(p => p.profileId === obj.activeProfileId);
        obj.uiPrefs.selectedPlanId = first ? first.id : null;
      }
      return obj;
    } catch (e) {
      console.warn('读取存储失败，使用默认', e);
      return createDefaultState();
    }
  }

  function createDefaultState() {
    const p1 = { id: `p_${id()}`, name: '用户1', settings: {} };
    const p2 = { id: `p_${id()}`, name: '用户2', settings: {} };
    const plans1 = makeExamplePlans(p1.id);
    const plans2 = makeExamplePlans(p2.id);
    return {
      version: 1,
      activeProfileId: p1.id,
      profiles: [p1, p2],
      plans: [...plans1, ...plans2],
      activeSession: null,
      settings: { volume: 0.6, soundEnabled: true, notifyEnabled: false, serverUrl: 'http://localhost:3000', lastServerUser: '' },
      uiPrefs: { lastPanel: 'plans', selectedPlanId: plans1[0].id, activeView: 'timer' },
    };
  }

  function makeExamplePlans(profileId) {
    // 预置：A(周一), B(周三), C(周五)；两循环，各3轮，休 60s；动作3个，work 30, rest 15 + notes
    function defaultNote(n) {
      switch (n) {
      case '深蹲跳':
          return '落地轻柔，膝盖缓冲；核心收紧，爆发力跳起。';
        case '俯卧撑':
          return '身体成一直线，核心收紧；下去至胸接近地面。';
        case '登山者':
          return '双手撑地，背部平直；交替提膝，核心保持稳定。';
        case '波比跳':
          return '动作流畅，一气呵成；落地缓冲，核心全程收紧。';
        case '平板支撑开合跳':
          return '核心收紧，身体稳定；双脚开合跳跃，臀部不抬高。';
        case '卷腹':
          return '下背部紧贴地面，颈部放松；利用腹部力量抬起上身。';

        // HIIT训练B：下肢与核心
        case '交替弓步跳':
          return '落地轻柔，保持平衡；前后腿膝盖均呈90度。';
        case '侧向滑冰步':
          return '侧向跳跃，核心稳定；后腿交叉，落地缓冲。';
        case '仰卧举腿':
          return '下背部紧贴地面；腹部发力，双腿缓慢下放。';
        case '高抬腿':
          return '膝盖抬至髋部高度；前脚掌着地，保持节奏。';
        case '臀桥':
          return '臀部发力向上顶起；身体成一直线，顶点稍作停留。';
        case '自行车卷腹':
          return '手肘交替触碰对侧膝盖；腹部持续紧张，动作连贯。';

        // HIIT训练C：上肢与耐力
        case '军队式爬行':
          return '核心收紧，身体保持稳定；手肘交替支撑，臀部不晃动。';
        case '开合跳':
          return '膝盖微屈，落地轻柔；核心收紧，保持均匀呼吸。';
        case '超人式':
          return '背部发力，同时抬起四肢；颈部保持中立，动作缓慢控制。';
        case '深蹲出拳':
          return '深蹲时背部挺直；出拳时转动核心，手臂伸直。';
        case '触地跳':
          return '宽距深蹲，指尖触地；跳起并拢，落地缓冲。';
        case '平板支撑':
          return '全身呈一直线；核心收紧，避免塌腰或抬臀。';
      
        default: return '';
      }
    }
    const ex = (n) => ({ name: n, workSec: 30, restSec: 15, notes: defaultNote(n) });
    const circuit = (name) => ({
      name,
      rounds: 3,
      restBetweenRoundsSec: 60,
      exercises: [ex('开合跳'), ex('俯卧撑'), ex('深蹲')],
    });
    const mk = (name, weekday) => ({
      id: `pl_${id()}`,
      profileId,
      name,
      schedule: [{ weekday, time: '19:00' }],
      circuits: [circuit('循环 A'), circuit('循环 B')],
    });
    return [mk('计划 A', 1), mk('计划 B', 3), mk('计划 C', 5)];
  }

  // ========= 声音系统 =========
  let audioCtx = null;
  let masterGain = null;

  function initAudio() {
    try {
      if (audioCtx) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) {
        console.warn('AudioContext 不可用');
        return;
      }
      audioCtx = new AC();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = state.settings.soundEnabled ? state.settings.volume : 0;
      masterGain.connect(audioCtx.destination);
    } catch (e) {
      console.warn('音频初始化失败', e);
    }
  }

  function updateAudioGain() {
    if (!masterGain) return;
    masterGain.gain.value = state.settings.soundEnabled ? state.settings.volume : 0;
  }

  function playTone(freq = 440, durMs = 150, type = 'sine', when = 0, gain = 0.6) {
    if (!audioCtx || !masterGain) return;
    const t0 = audioCtx.currentTime + when;
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + durMs / 1000);
    osc.connect(g).connect(masterGain);
    osc.start(t0);
    osc.stop(t0 + durMs / 1000 + 0.05);
  }

  function beep(kind) {
    if (!state.settings.soundEnabled) return;
    if (!audioCtx) return;
    switch (kind) {
      case 'work':
        playTone(880, 150, 'sine', 0, 0.7);
        break;
      case 'rest':
        playTone(440, 150, 'sine', 0, 0.7);
        break;
      case 'finish':
        playTone(660, 180, 'triangle', 0, 0.6);
        playTone(880, 220, 'triangle', 0.05, 0.5);
        playTone(1100, 260, 'triangle', 0.1, 0.4);
        break;
      case 'tick':
        playTone(1200, 60, 'square', 0, 0.4);
        break;
    }
  }

  // ========= 调度提醒 =========
  let scheduleTimeout = null;
  let scheduleInterval = null;
  let lastNotifyMinute = -1;

  function computeNextOccurrence(plans, fromTs) {
    let best = null;
    for (const p of plans) {
      for (const sch of p.schedule) {
        const ts = nextTsOfWeekdayTime(fromTs, sch.weekday, sch.time);
        if (!best || ts < best.ts) best = { planId: p.id, ts };
      }
    }
    return best;
  }

  function nextTsOfWeekdayTime(fromTs, weekday, hhmm) {
    const { h, m } = parseHHmm(hhmm);
    const base = new Date(fromTs);
    base.setHours(0, 0, 0, 0);
    const dayDiff = (weekday - base.getDay() + 7) % 7;
    const cand = new Date(base.getTime() + dayDiff * 86400000);
    cand.setHours(h, m, 0, 0);
    if (cand.getTime() <= fromTs) cand.setDate(cand.getDate() + 7);
    return cand.getTime();
  }

  function setupScheduleTimers() {
    try {
      if (scheduleTimeout) {
        clearTimeout(scheduleTimeout);
        scheduleTimeout = null;
      }
      if (scheduleInterval) {
        clearInterval(scheduleInterval);
        scheduleInterval = null;
      }
      const plans = getPlansOfActiveProfile();
      if (!plans.length) return;
      const next = computeNextOccurrence(plans, now());
      if (next) {
        const ms = Math.max(0, next.ts - now());
        scheduleTimeout = setTimeout(() => {
          onScheduleDue(next);
          // 触发后重新设置
          setupScheduleTimers();
        }, ms);
      }
      // 兜底每分钟检查一次
      scheduleInterval = setInterval(() => {
        const n = computeNextOccurrence(getPlansOfActiveProfile(), now());
        if (!n) return;
        const currMin = Math.floor(now() / 60000);
        if (Math.floor(n.ts / 60000) === currMin && lastNotifyMinute !== currMin) {
          onScheduleDue(n);
        }
      }, 60000);
    } catch (e) {
      console.warn('调度设置失败', e);
    }
  }

  function onScheduleDue({ planId, ts }) {
    try {
      const plan = state.plans.find((p) => p.id === planId);
      if (!plan) return;
      lastNotifyMinute = Math.floor(ts / 60000);
      // UI 横幅（用 reminder 区域文案表示）
      ui.reminderActive = {
        planId,
        ts,
        until: now() + 60_000, // 展示 1 分钟
      };
      renderReminder();
      // 系统通知（若授权）
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('HIIT 提醒', { body: `计划「${plan.name}」到点了，开始训练吧！` });
      }
    } catch (e) {
      console.warn('提醒触发异常', e);
    }
  }
  
  // ========= 远端存储（可选） =========
  function sanitizeUser(u) {
    return ('' + (u || '')).trim();
  }
  function profileIdForUser(user) {
    return `p_remote_${user.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  }
  function getOrCreateProfileForRemoteUser(user) {
    const pid = profileIdForUser(user);
    let p = state.profiles.find((x) => x.id === pid);
    if (!p) {
      p = { id: pid, name: `远端-${user}`, settings: {} };
      state.profiles.push(p);
    }
    return p;
  }
  function setServerStatus(text) {
    if (els.serverStatus) els.serverStatus.textContent = text || '';
  }
  async function remoteLoad() {
    const user = sanitizeUser(state.settings.lastServerUser);
    const base = (state.settings.serverUrl || 'http://localhost:3000').replace(/\/+$/, '');
    if (!user) {
      setServerStatus('请先输入用户名');
      return;
    }
    try {
      setServerStatus('加载中...');
      const resp = await fetch(`${base}/api/state/${encodeURIComponent(user)}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      const prof = getOrCreateProfileForRemoteUser(user);
      // 替换该远端用户所属的计划
      state.plans = state.plans.filter((p) => p.profileId !== prof.id);
      const plans = Array.isArray(data.plans) ? data.plans : [];
      plans.forEach((pl) => {
        pl.id = pl.id || `pl_${id()}`;
        pl.profileId = prof.id;
        pl.circuits = Array.isArray(pl.circuits) ? pl.circuits : [];
        pl.circuits.forEach((c) => {
          c.exercises = Array.isArray(c.exercises) ? c.exercises : [];
        });
      });
      state.plans.push(...plans);
      state.activeProfileId = prof.id;
      state.uiPrefs.selectedPlanId = plans[0]?.id || null;
      saveState(false);
      setupScheduleTimers();
      render();
      setServerStatus(`已加载（${plans.length} 个计划）`);
    } catch (e) {
      setServerStatus('加载失败：' + e.message);
    }
  }
  async function remoteSave() {
    const user = sanitizeUser(state.settings.lastServerUser);
    const base = (state.settings.serverUrl || 'http://localhost:3000').replace(/\/+$/, '');
    if (!user) {
      setServerStatus('请先输入用户名');
      return;
    }
    try {
      setServerStatus('保存中...');
      const prof = getOrCreateProfileForRemoteUser(user);
      const plans = state.plans.filter((p) => p.profileId === prof.id).map((p) => JSON.parse(JSON.stringify(p)));
      const body = { profile: { id: prof.id, name: prof.name }, plans };
      const resp = await fetch(`${base}/api/state/${encodeURIComponent(user)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      setServerStatus('已保存');
    } catch (e) {
      setServerStatus('保存失败：' + e.message);
    }
  }

  function maybeAutoRemoteLoad() {
    const user = sanitizeUser(state.settings.lastServerUser || '');
    if (!user) return;
    const pid = profileIdForUser(user);
    const hasPlans = state.plans.some((p) => p.profileId === pid);
    if (!hasPlans) {
      remoteLoad();
    }
  }
  
  // ========= 训练引擎 =========
  function getActivePlan() {
    if (!state.activeSession) return null;
    return state.plans.find((p) => p.id === state.activeSession.planId) || null;
  }
  function getPlanById(id) {
    return state.plans.find((p) => p.id === id) || null;
  }
  function getPlansOfActiveProfile() {
    return state.plans.filter((p) => p.profileId === state.activeProfileId);
  }

  function getPointers(s) {
    const plan = getPlanById(s.planId);
    if (!plan) return {};
    const circuit = plan.circuits[s.circuitIndex];
    const exercise = circuit?.exercises[s.exerciseIndex];
    return { plan, circuit, exercise };
  }

  function phaseTotalMs(s) {
    const { circuit, exercise } = getPointers(s);
    if (!circuit || !exercise) return 0;
    switch (s.phase) {
      case 'work': return Math.max(0, (exercise.workSec || 0) * 1000);
      case 'rest': return Math.max(0, (exercise.restSec || 0) * 1000);
      case 'roundRest': return Math.max(0, (circuit.restBetweenRoundsSec || 0) * 1000);
      case 'finished': return 0;
    }
    return 0;
  }

  function enterPhase(s, phase, reason = 'auto') {
    s.phase = phase;
    s.pausedAt = null;
    s.remainingMs = null;
    const total = phaseTotalMs(s);
    if (phase === 'finished') {
      s.endsAt = now();
      s.history.push({ t: now(), type: 'finish', detail: { reason } });
      beep('finish');
      saveState(false);
      return;
    }
    s.endsAt = now() + total;
    s.history.push({ t: now(), type: 'phase', detail: { phase, reason } });
    if (phase === 'work') beep('work');
    else if (phase === 'rest' || phase === 'roundRest') beep('rest');
  }

  function startSession(planId) {
    try {
      const plan = getPlanById(planId);
      if (!plan) return;
      const s = {
        profileId: state.activeProfileId,
        planId,
        circuitIndex: 0,
        roundIndex: 0,
        exerciseIndex: 0,
        phase: 'work',
        endsAt: 0,
        pausedAt: null,
        remainingMs: null,
        history: [{ t: now(), type: 'start', detail: { planId } }],
        extendedRestTotalSec: 0,
      };
      state.activeSession = s;
      enterPhase(s, 'work', 'start');
      saveState(false);
      startTicker();
      render();
    } catch (e) {
      console.warn('开始会话失败', e);
    }
  }

  function resumeIfAny() {
    const s = state.activeSession;
    if (!s) return;
    // 如果 paused，则保持暂停；如果未暂停，根据 endsAt 判断是否需要推进
    if (!s.pausedAt) {
      // 可能跨页加载时已经超时，推进
      while (s.phase !== 'finished' && now() >= s.endsAt) {
        advance('catchup');
        // 保险，避免死循环
        if (s.phase === 'finished') break;
      }
    }
    startTicker();
  }

  function pause() {
    const s = state.activeSession;
    if (!s || s.pausedAt) return;
    s.pausedAt = now();
    s.remainingMs = Math.max(0, s.endsAt - now());
    s.history.push({ t: now(), type: 'pause' });
    saveState(false);
    renderSession();
  }

  function resume() {
    const s = state.activeSession;
    if (!s || !s.pausedAt) return;
    s.pausedAt = null;
    s.endsAt = now() + (s.remainingMs || 0);
    s.remainingMs = null;
    s.history.push({ t: now(), type: 'resume' });
    saveState(false);
    renderSession();
  }

  function togglePause() {
    const s = state.activeSession;
    if (!s) return;
    if (s.pausedAt) resume();
    else pause();
  }

  function next() {
    if (!state.activeSession) return;
    advance('manual');
  }

  function prev() {
    // 简化：回到当前动作的 work 阶段起点；如果已经是 work，则退到上一个动作的 work
    const s = state.activeSession;
    if (!s) return;
    const { plan, circuit } = getPointers(s);
    if (!plan || !circuit) return;

    if (s.phase === 'work') {
      if (s.exerciseIndex > 0) {
        s.exerciseIndex -= 1;
      }
      // 若在本轮第一个动作，不跨轮回退（简化）
      enterPhase(s, 'work', 'prev');
    } else {
      // 其他阶段统一回到当前动作的work
      enterPhase(s, 'work', 'prev');
    }
    saveState(false);
    renderSession();
  }

  function extendRest(sec) {
    const s = state.activeSession;
    if (!s) return;
    if (!(s.phase === 'rest' || s.phase === 'roundRest')) return;
    s.endsAt += sec * 1000;
    s.extendedRestTotalSec = (s.extendedRestTotalSec || 0) + sec;
    s.history.push({ t: now(), type: 'extend', detail: { sec } });
    saveState(false);
    renderSession();
  }

  function advance(reason = 'auto') {
    const s = state.activeSession;
    if (!s) return;

    const stepOnce = () => {
      const { plan, circuit, exercise } = getPointers(s);
      if (!plan || !circuit || !exercise) {
        enterPhase(s, 'finished', reason);
        return 'done';
      }

      if (s.phase === 'work') {
        if ((exercise.restSec || 0) > 0) {
          enterPhase(s, 'rest', reason);
          return 'ok';
        } else {
          // 无休直接推进
          if (s.exerciseIndex < circuit.exercises.length - 1) {
            s.exerciseIndex += 1;
            enterPhase(s, 'work', reason);
            return 'ok';
          } else {
            // 本轮最后一个动作结束 -> 轮间休息
            enterPhase(s, 'roundRest', reason);
            return 'ok';
          }
        }
      } else if (s.phase === 'rest') {
        if (s.exerciseIndex < circuit.exercises.length - 1) {
          s.exerciseIndex += 1;
          enterPhase(s, 'work', reason);
          return 'ok';
        } else {
          enterPhase(s, 'roundRest', reason);
          return 'ok';
        }
      } else if (s.phase === 'roundRest') {
        // 回到下一轮，或进入下一个循环
        if (s.roundIndex < (circuit.rounds - 1)) {
          s.roundIndex += 1;
          s.exerciseIndex = 0;
          enterPhase(s, 'work', reason);
          return 'ok';
        } else {
          // 当前循环完毕，前往下个循环或结束（同样做过 roundRest）
          if (s.circuitIndex < plan.circuits.length - 1) {
            s.circuitIndex += 1;
            s.roundIndex = 0;
            s.exerciseIndex = 0;
            enterPhase(s, 'work', reason);
            return 'ok';
          } else {
            enterPhase(s, 'finished', reason);
            return 'done';
          }
        }
      } else if (s.phase === 'finished') {
        return 'done';
      }
      return 'ok';
    };

    // 跳过 0 时长阶段
    let guard = 0;
    do {
      const res = stepOnce();
      if (res === 'done') break;
      if (phaseTotalMs(s) > 0) break;
      guard++;
    } while (guard < 10);

    saveState(false);
    renderSession();
  }

  // ========= 计时循环 =========
  let tickTimer = null;
  function startTicker() {
    if (tickTimer) return;
    tickTimer = setInterval(tick, TICK_MS);
  }
  function stopTicker() {
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = null;
  }

  function tick() {
    const s = state.activeSession;
    const t = now();

    // 每秒 UI 刷新一次
    const sec = Math.floor(t / 1000);
    const secChanged = (sec !== ui.lastTickSecond);
    if (s && !s.pausedAt) {
      if (t >= s.endsAt) {
        advance('tick');
      }
    }

    // 圆环进度每 tick 更新
    updateRingVisual();

    // 每秒保存一次关键字段（activeSession）
    if (s && secChanged) {
      // remainingMs 精确回填（方便重载）
      const total = phaseTotalMs(s);
      const remainMs = s.pausedAt ? (s.remainingMs || total) : Math.max(0, s.endsAt - t);
      s.remainingMs = remainMs;
      saveState(true);
      ui.lastTickSecond = sec;

      // 可选：最后 3 秒 tick 声（仅 work）
      if (!s.pausedAt && s.phase === 'work') {
        const remain = Math.ceil(remainMs / 1000);
        if (remain <= 3 && remain > 0) {
          initAudio();
          beep('tick');
        }
      }
      // 1s 节奏更新 UI
      renderSession();
    }

    // 如无会话，停止计时器
    if (!s) stopTicker();
  }

  function updateRingVisual() {
    const s = state.activeSession;
    const ring = els.ring;
    if (!ring) return;
    if (!s) {
      ring.style.setProperty('--p', '0');
      els.ringInner.textContent = '00:00';
      return;
    }
    const total = Math.max(1, phaseTotalMs(s));
    const t = now();
    const remainMs = s.pausedAt ? (s.remainingMs || total) : Math.max(0, s.endsAt - t);
    const p = clamp(1 - remainMs / total, 0, 1);
    ring.style.setProperty('--p', String(p));
    els.ringInner.textContent = fmtTime(Math.ceil(remainMs / 1000));
  }

  // ========= UI 绑定 =========
  let bound = false;
  function bindEvents() {
    if (bound) return;
    bound = true;

    // 首次用户交互时初始化音频
    document.body.addEventListener('pointerdown', () => initAudio(), { once: true });

    // 顶部栏
    els.profileSelect.addEventListener('change', (e) => {
      state.activeProfileId = e.target.value;
      // 若选中计划不属于该档案，切换为第一个
      const plans = getPlansOfActiveProfile();
      if (!plans.find(p => p.id === state.uiPrefs.selectedPlanId)) {
        state.uiPrefs.selectedPlanId = plans[0]?.id || null;
      }
      saveState(false);
      setupScheduleTimers();
      render();
    });

    els.soundToggle.addEventListener('click', () => {
      initAudio();
      state.settings.soundEnabled = !state.settings.soundEnabled;
      updateAudioGain();
      saveState(false);
      renderTopbar();
    });

    els.volumeSlider.addEventListener('input', (e) => {
      initAudio();
      const v = clamp((parseInt(e.target.value, 10) || 0) / 100, 0, 1);
      state.settings.volume = v;
      updateAudioGain();
      saveState(true);
    });

    els.enableNotifyBtn.addEventListener('click', async () => {
      try {
        if (!('Notification' in window)) {
          state.settings.notifyEnabled = false;
          renderTopbar();
          return;
        }
        const perm = await Notification.requestPermission();
        state.settings.notifyEnabled = perm === 'granted';
        saveState(false);
        renderTopbar();
      } catch (e) {
        console.warn('通知授权失败', e);
      }
    });

    // 视图切换标签
    els.tabTimer?.addEventListener('click', () => {
      state.uiPrefs.activeView = 'timer';
      saveState(true);
      renderView();
    });
    els.tabManage?.addEventListener('click', () => {
      state.uiPrefs.activeView = 'manage';
      saveState(true);
      renderView();
    });

    // 云端存储：设置与操作
    els.serverUrl?.addEventListener('input', (e) => {
      state.settings.serverUrl = (e.target.value || '').trim() || 'http://localhost:3000';
      saveState(true);
    });
    els.serverUser?.addEventListener('input', (e) => {
      state.settings.lastServerUser = (e.target.value || '').trim();
      saveState(true);
    });
    els.loadFromServerBtn?.addEventListener('click', () => {
      remoteLoad();
    });
    els.saveToServerBtn?.addEventListener('click', () => {
      remoteSave();
    });

    // 云端存储：设置与操作
    els.serverUrl?.addEventListener('input', (e) => {
      state.settings.serverUrl = (e.target.value || '').trim() || 'http://localhost:3000';
      saveState(true);
    });
    els.serverUser?.addEventListener('input', (e) => {
      state.settings.lastServerUser = (e.target.value || '').trim();
      saveState(true);
    });
    els.loadFromServerBtn?.addEventListener('click', () => {
      remoteLoad();
    });
    els.saveToServerBtn?.addEventListener('click', () => {
      remoteSave();
    });

    // 计划列表
    els.addPlanBtn.addEventListener('click', () => {
      const plans = getPlansOfActiveProfile();
      const newPlan = {
        id: `pl_${id()}`,
        profileId: state.activeProfileId,
        name: '新计划',
        schedule: [{ weekday: new Date().getDay(), time: '19:00' }],
        circuits: [{
          name: '循环 1',
          rounds: 3,
          restBetweenRoundsSec: 60,
          exercises: [{ name: '动作 1', workSec: 30, restSec: 15 }],
        }],
      };
      state.plans.push(newPlan);
      state.uiPrefs.selectedPlanId = newPlan.id;
      saveState(false);
      setupScheduleTimers();
      renderPlans();
    });

    els.planList.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const li = e.target.closest('li[data-id]');
      if (!li) return;
      const pid = li.getAttribute('data-id');
      if (btn.dataset.action === 'edit') {
        state.uiPrefs.selectedPlanId = pid;
        saveState(true);
        renderPlans();
        renderSession();
      } else if (btn.dataset.action === 'delete') {
        if (!confirm('删除该计划？')) return;
        const idx = state.plans.findIndex((p) => p.id === pid);
        if (idx >= 0) state.plans.splice(idx, 1);
        if (state.uiPrefs.selectedPlanId === pid) {
          state.uiPrefs.selectedPlanId = getPlansOfActiveProfile()[0]?.id || null;
        }
        saveState(false);
        setupScheduleTimers();
        renderPlans();
        renderSession();
      } else if (btn.dataset.action === 'choose') {
        state.uiPrefs.selectedPlanId = pid;
        saveState(true);
        renderPlans();
        renderSession();
      }
    });

    // 计划编辑：名称
    els.planName.addEventListener('input', (e) => {
      const p = getPlanById(state.uiPrefs.selectedPlanId);
      if (!p) return;
      p.name = (e.target.value || '').trim() || '未命名计划';
      saveState(true);
      renderPlanListOnly();
      renderSession();
    });

    // 日程编辑：新增
    $('#addScheduleRow').addEventListener('click', () => {
      const p = getPlanById(state.uiPrefs.selectedPlanId);
      if (!p) return;
      p.schedule.push({ weekday: new Date().getDay(), time: '19:00' });
      saveState(false);
      setupScheduleTimers();
      renderScheduleEditor();
    });

    // 日程编辑：委托
    els.scheduleEditor.addEventListener('input', (e) => {
      const row = e.target.closest('.row');
      if (!row) return;
      const idx = parseInt(row.dataset.idx, 10);
      const p = getPlanById(state.uiPrefs.selectedPlanId);
      if (!p || isNaN(idx) || !p.schedule[idx]) return;
      if (e.target.classList.contains('weekday')) {
        p.schedule[idx].weekday = clamp(parseInt(e.target.value, 10) || 0, 0, 6);
      } else if (e.target.classList.contains('time')) {
        const v = (e.target.value || '00:00').slice(0,5);
        p.schedule[idx].time = v;
      }
      saveState(true);
      setupScheduleTimers();
      renderPlanListOnly();
    });
    els.scheduleEditor.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action="del"]');
      if (!btn) return;
      const row = e.target.closest('.row');
      if (!row) return;
      const idx = parseInt(row.dataset.idx, 10);
      const p = getPlanById(state.uiPrefs.selectedPlanId);
      if (!p || isNaN(idx)) return;
      p.schedule.splice(idx, 1);
      saveState(false);
      setupScheduleTimers();
      renderScheduleEditor();
      renderPlanListOnly();
    });

    // 循环编辑：新增循环
    els.addCircuitBtn.addEventListener('click', () => {
      const p = getPlanById(state.uiPrefs.selectedPlanId);
      if (!p) return;
      p.circuits.push({
        name: `循环 ${p.circuits.length + 1}`,
        rounds: 3,
        restBetweenRoundsSec: 60,
        exercises: [{ name: '动作 1', workSec: 30, restSec: 15 }],
      });
      saveState(false);
      renderCircuitsEditor();
      renderPlanListOnly();
    });

    // 循环/动作编辑：委托
    els.circuitsWrap.addEventListener('input', (e) => {
      const circuitEl = e.target.closest('.circuit');
      if (!circuitEl) return;
      const ci = parseInt(circuitEl.dataset.ci, 10);
      const p = getPlanById(state.uiPrefs.selectedPlanId);
      if (!p || isNaN(ci) || !p.circuits[ci]) return;
      const circuit = p.circuits[ci];
  
      if (e.target.classList.contains('circuit-name')) {
        circuit.name = (e.target.value || '').trim() || `循环 ${ci + 1}`;
      } else if (e.target.classList.contains('circuit-rounds')) {
        circuit.rounds = Math.max(1, parseInt(e.target.value, 10) || 1);
      } else if (e.target.classList.contains('circuit-rest-between')) {
        circuit.restBetweenRoundsSec = Math.max(0, parseInt(e.target.value, 10) || 0);
      } else if (e.target.classList.contains('ex-name') || e.target.classList.contains('ex-work') || e.target.classList.contains('ex-rest')) {
        const exRow = e.target.closest('.ex-row');
        const ei = parseInt(exRow.dataset.ei, 10);
        const ex = circuit.exercises[ei];
        if (!ex) return;
        if (e.target.classList.contains('ex-name')) {
          ex.name = (e.target.value || '').trim() || `动作 ${ei + 1}`;
        } else if (e.target.classList.contains('ex-work')) {
          ex.workSec = Math.max(0, parseInt(e.target.value, 10) || 0);
        } else if (e.target.classList.contains('ex-rest')) {
          ex.restSec = Math.max(0, parseInt(e.target.value, 10) || 0);
        }
      } else if (e.target.classList.contains('ex-notes')) {
        const exRow = e.target.closest('.ex-row');
        const ei = parseInt(exRow.dataset.ei, 10);
        const ex = circuit.exercises[ei];
        if (!ex) return;
        ex.notes = (e.target.value || '').trim();
      }
      saveState(true);
      renderPlanListOnly();
    });

    els.circuitsWrap.addEventListener('click', (e) => {
      const btnAddEx = e.target.closest('.btn-add-exercise');
      const btnDelCircuit = e.target.closest('.btn-delete-circuit');
      const btnDelEx = e.target.closest('button[data-action="del-ex"]');
      if (btnAddEx) {
        const circuitEl = btnAddEx.closest('.circuit');
        const ci = parseInt(circuitEl.dataset.ci, 10);
        const p = getPlanById(state.uiPrefs.selectedPlanId);
        if (!p || isNaN(ci) || !p.circuits[ci]) return;
        p.circuits[ci].exercises.push({ name: `动作 ${p.circuits[ci].exercises.length + 1}`, workSec: 30, restSec: 15 });
        saveState(false);
        renderCircuitsEditor();
        return;
      }
      if (btnDelCircuit) {
        if (!confirm('删除该循环？')) return;
        const circuitEl = btnDelCircuit.closest('.circuit');
        const ci = parseInt(circuitEl.dataset.ci, 10);
        const p = getPlanById(state.uiPrefs.selectedPlanId);
        if (!p || isNaN(ci)) return;
        p.circuits.splice(ci, 1);
        saveState(false);
        renderCircuitsEditor();
        renderPlanListOnly();
        return;
      }
      if (btnDelEx) {
        const exRow = btnDelEx.closest('.ex-row');
        const circuitEl = btnDelEx.closest('.circuit');
        const ci = parseInt(circuitEl.dataset.ci, 10);
        const ei = parseInt(exRow.dataset.ei, 10);
        const p = getPlanById(state.uiPrefs.selectedPlanId);
        if (!p || isNaN(ci) || isNaN(ei)) return;
        p.circuits[ci].exercises.splice(ei, 1);
        saveState(false);
        renderCircuitsEditor();
        renderPlanListOnly();
        return;
      }
    });

    // 计时页“开始”按钮
    els.startBtn.addEventListener('click', () => {
      const pid = state.uiPrefs.selectedPlanId;
      if (!pid) return;
      initAudio();
      startSession(pid);
      ui.reminderActive = null;
      renderReminder();
      state.uiPrefs.activeView = 'timer';
      saveState(true);
      renderView();
    });

    // 会话控制
    els.prevBtn.addEventListener('click', prev);
    els.nextBtn.addEventListener('click', next);
    els.pauseBtn.addEventListener('click', togglePause);
    els.extend10Btn.addEventListener('click', () => extendRest(10));
    els.extend30Btn.addEventListener('click', () => extendRest(30));
    els.endSessionBtn.addEventListener('click', () => {
      if (!state.activeSession || !confirm('结束当前会话？')) return;
      state.activeSession.history.push({ t: now(), type: 'end' });
      state.activeSession = null;
      saveState(false);
      render();
    });
  }

  // ========= 渲染 =========
  function render() {
    try {
      renderTopbar();
      renderView();
      renderPlans();
      renderReminder();
      renderSession();
      renderCloudArea();
    } catch (e) {
      console.warn('渲染异常', e);
    }
  }

  function renderTopbar() {
    // 档案
    const opts = state.profiles.map(p => `<option value="${p.id}" ${p.id === state.activeProfileId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('');
    els.profileSelect.innerHTML = opts;
  
    // 声音开关/音量
    els.soundToggle.textContent = state.settings.soundEnabled ? '声音 开' : '声音 关';
    els.volumeSlider.value = String(Math.round((state.settings.volume || 0) * 100));
  
    // 通知状态
    let status = '未授权';
    if (!('Notification' in window)) {
      status = '不支持';
    } else {
      status = Notification.permission === 'granted' ? '已授权' : (Notification.permission === 'denied' ? '已拒绝' : '未授权');
    }
    els.notifyStatus.textContent = status;
  }

  function renderView() {
    const active = state.uiPrefs?.activeView || 'timer';
    if (els.viewTimer) els.viewTimer.classList.toggle('hidden', active !== 'timer');
    if (els.viewManage) els.viewManage.classList.toggle('hidden', active !== 'manage');
    if (els.tabTimer) els.tabTimer.classList.toggle('active', active === 'timer');
    if (els.tabManage) els.tabManage.classList.toggle('active', active === 'manage');
  }

  function renderCloudArea() {
    if (els.serverUrl && typeof els.serverUrl.value !== 'undefined') {
      els.serverUrl.value = state.settings.serverUrl || 'http://localhost:3000';
    }
    if (els.serverUser && typeof els.serverUser.value !== 'undefined') {
      els.serverUser.value = state.settings.lastServerUser || '';
    }
  }

  function renderPlans() {
    renderPlanListOnly();
    renderPlanEditor();
  }

  function renderPlanListOnly() {
    const plans = getPlansOfActiveProfile();
    const items = plans.map((p) => {
      const sched = (p.schedule || [])
        .map(s => `${weekDays[s.weekday]} ${s.time}`)
        .join('，') || '<无日程>';
      const totalEx = p.circuits?.reduce((a, c) => a + (c.exercises?.length || 0), 0) || 0;
      const selected = p.id === state.uiPrefs.selectedPlanId;
      return `
      <li data-id="${p.id}">
        <div class="name">${escapeHtml(p.name)}</div>
        <div class="muted">${escapeHtml(sched)}</div>
        <button data-action="edit">${selected ? '编辑中' : '编辑'}</button>
        <button data-action="delete" class="danger">删除</button>
        <button data-action="choose">${selected ? '当前' : '选择'}</button>
      </li>
      `;
    }).join('');
    els.planList.innerHTML = items;
  }

  function renderPlanEditor() {
    const p = getPlanById(state.uiPrefs.selectedPlanId);
    if (!p) {
      els.planEditor.classList.add('hidden');
      return;
    }
    els.planEditor.classList.remove('hidden');
    els.planName.value = p.name || '';
    renderScheduleEditor();
    renderCircuitsEditor();
  }

  function renderScheduleEditor() {
    const p = getPlanById(state.uiPrefs.selectedPlanId);
    if (!p) return;
    const rows = (p.schedule || []).map((s, i) => {
      const opts = weekDays
        .map((wd, idx) => `<option value="${idx}" ${idx === s.weekday ? 'selected' : ''}>${wd}</option>`)
        .join('');
      return `
        <div class="row" data-idx="${i}">
          <select class="weekday">${opts}</select>
          <input class="time" type="time" value="${s.time || '19:00'}">
          <button type="button" data-action="del">删除</button>
        </div>`;
    }).join('');
    els.scheduleEditor.innerHTML = rows || '<div class="muted">尚未添加日程</div>';
  }

  function renderCircuitsEditor() {
    const p = getPlanById(state.uiPrefs.selectedPlanId);
    if (!p) return;
    const html = (p.circuits || []).map((c, ci) => {
      const exList = (c.exercises || []).map((ex, ei) => `
        <div class="ex-row" data-ei="${ei}">
          <input class="ex-name" type="text" placeholder="动作名称" value="${escapeAttr(ex.name || '')}">
          <input class="ex-work" type="number" min="0" value="${ex.workSec || 0}" aria-label="工作秒">
          <input class="ex-rest" type="number" min="0" value="${ex.restSec || 0}" aria-label="休息秒">
          <textarea class="ex-notes" rows="2" placeholder="动作要点（可选）">${escapeHtml(ex.notes || '')}</textarea>
          <div class="ex-actions">
            <button type="button" data-action="del-ex">删除</button>
          </div>
        </div>
      `).join('');
      return `
        <div class="circuit" data-ci="${ci}">
          <div class="row">
            <label>名称
              <input class="circuit-name" type="text" value="${escapeAttr(c.name || `循环 ${ci + 1}`)}">
            </label>
            <label>轮数
              <input class="circuit-rounds" type="number" min="1" value="${c.rounds || 1}">
            </label>
            <label>轮间休息(秒)
              <input class="circuit-rest-between" type="number" min="0" value="${c.restBetweenRoundsSec || 0}">
            </label>
            <button type="button" class="btn-delete-circuit danger">删除循环</button>
          </div>
          <div class="exercise-list">
            ${exList || '<div class="muted">暂无动作</div>'}
            <button type="button" class="btn-add-exercise">新增动作</button>
          </div>
        </div>
      `;
    }).join('');
    els.circuitsWrap.innerHTML = html || '<div class="muted">暂无循环，请添加</div>';
  }

  function renderReminder() {
    const plans = getPlansOfActiveProfile();
    const n = computeNextOccurrence(plans, now());
    const active = ui.reminderActive && now() <= ui.reminderActive.until ? ui.reminderActive : null;

    if (active) {
      const p = getPlanById(active.planId);
      if (p) {
        els.nextReminderText.textContent = `到点提醒：计划「${p.name}」现在开始？`;
        return;
      }
    }
    if (n) {
      const p = getPlanById(n.planId);
      const dt = new Date(n.ts);
      const text = `${fmtWeekdayTime(dt.getDay(), pad2(dt.getHours()) + ':' + pad2(dt.getMinutes()))} · 计划「${p?.name || ''}」`;
      els.nextReminderText.textContent = `下次提醒：${text}`;
    } else {
      els.nextReminderText.textContent = '尚无即将到来的提醒';
    }
  }

  function renderSession() {
    const s = state.activeSession;
    if (!s) {
      els.sessionPlanTitle.textContent = '未开始';
      els.phaseLabel.textContent = '阶段';
      els.stepLabel.textContent = '循环/轮/动作';
      els.extend10Btn.classList.add('hidden');
      els.extend30Btn.classList.add('hidden');
      els.pauseBtn.textContent = '暂停';
      // 未开始时：显示“开始”按钮，隐藏控制区；更新开始计划标签与动作要点
      if (els.startBtn) els.startBtn.classList.remove('hidden');
      if (els.sessionControls) els.sessionControls.classList.add('hidden');
      const sid = state.uiPrefs.selectedPlanId;
      const sp = sid ? getPlanById(sid) : null;
      if (els.startPlanLabel) els.startPlanLabel.textContent = '当前计划：' + (sp?.name || '—');
      if (els.startBtn) els.startBtn.disabled = !sp;
      if (els.exerciseTipText) els.exerciseTipText.textContent = '—';
      renderLogs();
      updateRingVisual();
      return;
    }
    const { plan, circuit, exercise } = getPointers(s);
    els.sessionPlanTitle.textContent = plan?.name || '会话';
    els.phaseLabel.textContent =
      s.phase === 'work' ? '工作'
        : s.phase === 'rest' ? '休息'
          : s.phase === 'roundRest' ? '轮间休息'
            : '已完成';
    const cIdx = (s.circuitIndex + 1);
    const rIdx = (s.roundIndex + 1);
    const eIdx = (s.exerciseIndex + 1);
    const totalEx = circuit?.exercises?.length || 0;
    els.stepLabel.textContent = circuit
      ? `循环 ${cIdx} · 轮 ${rIdx}/${circuit.rounds} · 动作 ${eIdx}/${totalEx}${exercise?.name ? '：' + exercise.name : ''}`
      : '—';
  
    const inRest = s.phase === 'rest' || s.phase === 'roundRest';
    els.extend10Btn.classList.toggle('hidden', !inRest);
    els.extend30Btn.classList.toggle('hidden', !inRest);
    els.pauseBtn.textContent = s.pausedAt ? '恢复' : '暂停';
  
    // 进行中：隐藏“开始”按钮，显示控制区；渲染动作要点
    if (els.startBtn) els.startBtn.classList.add('hidden');
    if (els.sessionControls) els.sessionControls.classList.remove('hidden');
    if (els.exerciseTipText) {
      const tip = (exercise && exercise.notes) ? exercise.notes : '暂无动作要点';
      els.exerciseTipText.textContent = tip;
    }
  
    renderLogs();
    updateRingVisual();
  }

  function renderLogs() {
    const s = state.activeSession;
    if (!s) {
      els.logList.innerHTML = '';
      return;
    }
    const items = s.history.slice(-50).map((h) => {
      const dt = new Date(h.t);
      const time = `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}`;
      let text = h.type;
      if (h.type === 'phase') text = `阶段 -> ${h.detail?.phase}`;
      if (h.type === 'extend') text = `延长休息 +${h.detail?.sec}s`;
      if (h.type === 'finish') text = `完成`;
      if (h.type === 'start') text = `开始`;
      return `<li><span class="muted">${time}</span><span>${escapeHtml(text)}</span></li>`;
    }).reverse().join('');
    els.logList.innerHTML = items;
  }

  // ========= 工具：转义 =========
  function escapeHtml(str) {
    return ('' + str)
      .replaceAll('&', '&')
      .replaceAll('<', '<')
      .replaceAll('>', '>')
      .replaceAll('"', '"')
      .replaceAll("'", String.fromCharCode(38) + '#39;');
  }
  function escapeAttr(str) {
    return escapeHtml(str).replaceAll('"', '"');
  }

  // ========= 启动 =========
  bindEvents();
  resumeIfAny();
  setupScheduleTimers();
  // 自动从服务端加载（如已配置且本地无该用户计划）
  maybeAutoRemoteLoad();
  render();
  })();