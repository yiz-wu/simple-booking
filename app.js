// 页面。看时间表不需要口令；预订和修改要先输入口令。每次改动都写进修改记录。
(function () {
  'use strict';
  const C = window.HallCore;
  const S = window.HallStore;
  const P = window.HallPeople;
  const Share = window.HallShare;

  // 网址里的 ?p=代号 说明是哪个地方。没有就是大堂，用 config.js；其他地方用 places/代号.js
  const place = (new URLSearchParams(location.search).get('p') || '').toLowerCase();
  const demo = place === 'demo'; // ?p=demo 是演示。网址里没有代号也没有钥匙时，也会转到这里
  let setup = null;          // 这个地方的“盒子”
  let groupKey = null;       // 群链接里的钥匙，分享时带上，新来的人点开就能看
  const app = document.getElementById('app');
  const noticeBox = document.getElementById('notice');
  const dialog = document.getElementById('dialog');

  const MESSAGES = {
    taken: ({ date, event }) => fullDay(date) + ' ' + C.range(event.start, event.end) + ' 已经有“' + event.title + '”，联系人：' + event.contact + '。请换一个时间。',
    gone: () => '这个预订刚被改动或取消了，请再看一下时间表。',
    notyours: () => '这是别人的预订，不能改。',
    closed: () => '结束时间最晚是 24:00。',
    blank: () => '请写上事件和联系人。',
    login: () => '请先输入口令。',
    badpass: () => '口令不对，请再试一次。',
    passchars: () => '口令只能用字母和数字。',
    passused: () => '这个口令已经有人用了，请换一个。',
    signupoff: () => '现在不能自己创建口令，请找管理者要。',
    lastadmin: () => '至少要留一位管理者。',
    network: () => '网络不好，没有成功。请再按一次。',
    busy: () => '现在用的人太多，请过一会儿再试。',
    expired: () => '您的口令已经更换或删除，请重新输入。',
    badlink: () => '这个链接已经失效。请到微信群里点最新的链接。',
    config: (d) => '设置有误，请告诉管理者：' + d,
  };

  // 每个地方分开记，同时用两处的人不会弄混钥匙和口令
  const mine = 'hall:' + (place ? place + ':' : '');
  const memory = {
    get(name) { try { return localStorage.getItem(mine + name); } catch (e) { return null; } },
    set(name, value) {
      try { if (value == null) localStorage.removeItem(mine + name); else localStorage.setItem(mine + name, value); } catch (e) { /* 手机不让存也能用 */ }
    },
  };

  // 可以滑到的范围：过去 4 周到以后 26 周
  const PAST = 52; // 可以往前看一年
  const today = C.dateKey(new Date());
  const thisWeek = C.weekOf(today);
  const WEEKS = Array.from({ length: PAST + 27 }, (_, n) => C.addDays(thisWeek, (n - PAST) * 7));

  let store = null;
  let makeWriter = null;     // 用写入密钥做出可以写的后端
  let scroller = null;       // 首页的滑动区域
  let noticeTimer = 0;
  let scrollTimer = 0;
  let loadTurn = 0;
  const state = {
    view: 'home', config: null, data: null, error: null, user: null,
    first: PAST,             // 左边那一列是第几周
    weekdaysOpen: false, dayPage: 0, saving: false,
    afterLogin: null, picked: null, draft: null, clash: null, done: null, picture: null,
    people: null, person: null, newPass: null, history: null,
  };

  // ---------- 小工具 ----------
  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k === 'disabled') node.disabled = v;
      else if (k === 'value') node.value = v;
      else if (v != null) node.setAttribute(k, v);
    }
    node.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
    return node;
  }
  const button = (text, onclick, cls, extra) => h('button', Object.assign({ type: 'button', class: cls, onclick }, extra), text);
  const explain = (e) => (MESSAGES[e.code] || (() => '出了点问题，请再试一次。'))(e.detail);
  const fullDay = (date) => C.dayText(date) + ' ' + C.dayName(date);
  const backButton = (text) => button(text || '返回', home, 'wide', { disabled: state.saving });

  function notify(text) {
    noticeBox.textContent = text;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { noticeBox.textContent = ''; }, 7000);
  }

  // ---------- 画面切换：手机的返回键总是回到时间表 ----------
  function open(view) {
    if (!(history.state && history.state.sub)) history.pushState({ sub: true }, '');
    state.view = view;
    noticeBox.textContent = ''; // 旧提示不要盖住新画面的按钮
    render();
    if (!DIALOGS[view]) window.scrollTo(0, 0);
  }
  function resetHome() {
    const fromDialog = Boolean(DIALOGS[state.view]);
    Object.assign(state, { view: 'home', afterLogin: null, picked: null, draft: null, clash: null, done: null, picture: null, person: null, newPass: null, typedPass: null });
    render();
    if (!fromDialog) window.scrollTo(0, 0); // 关掉弹窗，时间表停在原来的位置
  }
  function home() {
    if (history.state && history.state.sub) history.back(); // popstate 会回到时间表
    else resetHome();
  }
  window.addEventListener('popstate', () => {
    if (state.view !== 'home' && !state.saving) resetHome();
  });

  // ---------- 读取 ----------
  async function refresh() {
    if (C.dateKey(new Date()) !== today) return location.reload(); // 过了一天，重新排日期
    const turn = ++loadTurn;
    const before = JSON.stringify([state.config, state.data, state.error]);
    try {
      const [config, data] = await Promise.all([store.loadConfig(), store.load()]);
      if (turn !== loadTurn) return; // 有更新的读取或保存
      // 内容没变就留着原来的，免得页面白白重画
      if (JSON.stringify([config, data]) !== JSON.stringify([state.config, state.data])) Object.assign(state, { config, data });
      state.error = null;
      document.title = config.title;
    } catch (e) {
      if (turn !== loadTurn) return;
      if (!state.data || e.code !== 'network') state.error = e; // 已经有时间表时，偶尔断网不打断
    }
    if (state.view === 'home' && JSON.stringify([state.config, state.data, state.error]) !== before) render();
  }

  // ---------- 口令 ----------
  async function login(pass) {
    const file = await store.loadPeople();
    if (!file) throw new C.HallError('badlink');
    enter(file, await P.login(file, pass), pass);
  }
  function enter(file, user, pass) {
    store.setWriter(makeWriter(user.token));
    state.user = Object.assign(user, { mark: markOf(file, user.id) });
    state.people = file;
    memory.set('pass', pass);
  }
  // 每次保存前确认口令还有效：管理者可能刚刚换掉或删除了它
  const markOf = (file, id) => (file.people.find((p) => p.id === id) || { priv: {} }).priv.data;
  async function checkUser() {
    if (markOf(await store.loadPeople(), state.user.id) !== state.user.mark) throw new C.HallError('expired');
  }
  function forget() {
    store.setWriter(null);
    state.user = null;
    state.people = null;
    memory.set('pass', null);
  }
  function logout() {
    forget();
    home();
    notify('已经退出，现在只能查看。');
  }
  function needLogin(next) {
    if (state.user) return next();
    state.afterLogin = next;
    open('login');
  }

  // 执行一次保存。成功后做 done；网络不好就留在原画面，让人再按一次
  async function save(action, done) {
    if (state.saving) return;
    state.saving = true;
    loadTurn++; // 还没读完的旧结果作废
    render();
    try {
      if (state.user) await checkUser();
      const result = await action();
      state.saving = false;
      done(result);
    } catch (e) {
      state.saving = false;
      notify(explain(e));
      if (e.code === 'expired') forget();
      if (['taken', 'gone', 'notyours', 'closed', 'expired'].includes(e.code)) {
        home();
        refresh();
      } else {
        render();
      }
    }
  }

  // ---------- 首页 ----------
  const DEMO_PASSES = '演示口令：wang1、li1，管理者 admin1';
  function viewHome() {
    const { config, data, error, user } = state;
    scroller = null;
    const out = [h('div', { class: 'top' },
      h('h1', null, config ? config.title : document.title),
      data && button(user ? user.name : '输入口令', () => open(user ? 'account' : 'login')))];
    if (demo) {
      out.push(h('div', { class: 'demo' },
        h('strong', null, '这是演示，不是真的时间表。'), '要看真的，请点微信群里的链接。',
        h('div', null, '这里可以随便试，只存在您的手机里。'), h('div', null, DEMO_PASSES)));
    }
    if (error) {
      out.push(h('p', null, error.code === 'network' ? '网络不好，读不到时间表。' : explain(error)));
      if (error.code !== 'badlink') out.push(button('重新读取', refresh, 'primary wide'));
      return out;
    }
    if (!data) return out.concat(h('p', { class: 'loading' }, '正在读取…'));

    scroller = h('div', { class: 'weeks', tabindex: '0', 'aria-label': '各个主日的安排，可以左右滑动' },
      WEEKS.map((week) => h('section', { class: 'week', 'data-week': week },
        h('h2', null, C.dayText(week), h('span', null, sundayHint(week))),
        C.dayRows(data, week).map((r) => slot(week, r)))));
    scroller.addEventListener('scroll', () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        if (!scroller || !scroller.isConnected) return;
        const first = Math.min(WEEKS.length - 2, Math.round(scroller.scrollLeft / columnStep()));
        if (first !== state.first) { state.first = first; paintWeekdays(); }
      }, 120);
    }, { passive: true });

    out.push(
      h('p', { class: 'soft' }, '点空闲的时间可以预订，点已有的安排可以看详情。'),
      h('div', { class: 'move' },
        button('◀ 往前', () => slideTo(state.first - 1)),
        button('这周', () => slideTo(PAST)),
        button('往后 ▶', () => slideTo(state.first + 1))),
      scroller,
      h('div', { class: 'weekdays', id: 'weekdays' }, weekdayContent()),
      button('预订平日', () => needLogin(() => { state.dayPage = 0; open('day'); }), 'wide'),
      h('h2', null, '发到微信群'),
      shareButtons(null));
    return out;
  }
  const columnStep = () => scroller.children[1].offsetLeft - scroller.children[0].offsetLeft;
  function slideTo(n) {
    const first = Math.max(0, Math.min(WEEKS.length - 2, n));
    scroller.scrollTo({ left: first * columnStep(), behavior: 'smooth' });
  }
  function sundayHint(week) {
    if (week === today) return '今天 主日';
    if (week === thisWeek) return '这个主日';
    if (week === C.addDays(thisWeek, 7)) return '下个主日';
    if (week < thisWeek) return week.slice(0, 4) === today.slice(0, 4) ? '过去的主日' : week.slice(0, 4) + '年';
    return '主日';
  }

  // 平日单独一块：从今天（或左边那一周的周一）到右边那个主日之前，有安排才显示
  function weekdaysFrom() {
    const monday = C.addDays(WEEKS[state.first], -6);
    return state.first === PAST && monday < today ? today : monday;
  }
  function weekdayContent() {
    const from = weekdaysFrom();
    const to = C.addDays(WEEKS[state.first + 1], -1);
    const days = C.busyWeekdays(state.data, from, to);
    if (!days.length) return [];
    const isOpen = state.weekdaysOpen;
    const out = [button([h('span', null, h('strong', null, '平日安排'), h('br'), C.dayText(from) + ' 到 ' + C.dayText(to)), h('span', null, isOpen ? '收起 ▲' : '展开 ▼')], () => {
      state.weekdaysOpen = !isOpen;
      paintWeekdays();
    }, 'fold', { 'aria-expanded': String(isOpen) })];
    if (isOpen) {
      for (const date of days) {
        out.push(h('h3', null, fullDay(date)), C.eventsOn(state.data, date).map((event) => slot(date, { start: event.start, end: event.end, event })));
      }
    }
    return out;
  }
  function paintWeekdays() {
    const box = document.getElementById('weekdays');
    if (box) box.replaceChildren(...weekdayContent().flat(Infinity));
    painted.first = state.first;
    painted.weekdaysOpen = state.weekdaysOpen;
  }

  function slot(date, r) {
    const time = h('span', null, C.range(r.start, r.end));
    if (r.event) {
      const mine = state.user && r.event.owner === state.user.id;
      return button([time, h('strong', null, r.event.title), h('span', null, r.event.contact)],
        () => { state.picked = r.event; open('event'); }, 'slot event' + (mine ? ' mine' : ''));
    }
    if (r.end - C.STEP < C.earliestStart(date, new Date())) return h('div', { class: 'slot empty' }, time, h('span', null, '空闲'));
    return button([time, h('span', { class: 'go' }, '空闲')], () => needLogin(() => startNew(date, r)), 'slot empty');
  }

  // ---------- 口令画面 ----------
  function passInput(id) {
    return h('input', { id, type: 'text', autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', maxlength: '40' });
  }
  function viewLogin() {
    const input = passInput('pass');
    input.value = state.typedPass || '';
    input.addEventListener('input', () => { state.typedPass = input.value; });
    const help = h('div', null);
    showSignup(help);
    return [
      h('h1', null, '输入口令'),
      h('p', null, '只看时间表不需要口令。要预订或修改，请输入您自己的口令。'),
      h('form', {
        onsubmit: (event) => {
          event.preventDefault();
          const pass = input.value;
          if (!pass.trim()) return notify('请先输入口令。');
          save(() => login(pass), () => {
            const next = state.afterLogin;
            state.typedPass = state.afterLogin = null;
            if (next) return next();
            home();
            notify(state.user.name + '，您好！');
          });
        },
      },
      h('label', null, '口令', input),
      h('button', { type: 'submit', class: 'primary wide', disabled: state.saving }, state.saving ? '正在检查…' : '进入')),
      help,
      backButton('返回，只看时间表'),
    ];
  }
  // 还没有口令的人：开关打开时可以自己创建，否则找管理者
  async function showSignup(box) {
    let file;
    try { file = await store.loadPeople(); } catch (e) { return; }
    if (!file) return;
    box.replaceChildren(file.signup
      ? button('我还没有口令，创建一个', () => { state.person = { self: true, name: '', admin: false }; open('person'); }, 'wide', { disabled: state.saving })
      : h('p', { class: 'soft' }, '还没有口令？请找管理者要。'));
  }

  function viewAccount() {
    const { user } = state;
    return [
      h('h1', null, user.name),
      h('p', null, user.admin ? '您是管理者，可以修改所有人的预订。' : '您可以预订，也可以修改自己的预订。'),
      user.admin && button('管理使用者和口令', openPeople, 'wide'),
      user.admin && button('修改记录', openHistory, 'wide'),
      button('退出口令', logout, 'wide'),
      backButton('回到时间表'),
    ].filter(Boolean);
  }

  // ---------- 修改记录 ----------
  // 写进 commit 的内容：谁、几号口令、改了什么、事件是谁创建的。时间由 GitHub 记下
  const who = () => state.user.name + '（口令 ' + state.user.no + ' 号）';
  const detail = (item, date) => describe(item, date) + '，联系人 ' + item.contact;
  function record(verb, item, { before, after }) {
    return [
      state.user.name + ' ' + verb + '：' + item.title + ' ' + C.dayText(item.date || item.from), '',
      '操作人：' + who(), '事件创建者：' + item.creator,
      before && '原来：' + before, after && (before ? '改为：' : '内容：') + after,
    ].filter((x) => x != null).join('\n');
  }
  const recordPeople = (what) => state.user.name + ' ' + what + '\n\n操作人：' + who();

  function openHistory() {
    save(() => store.history(1), (list) => { state.history = { list, page: 1, more: list.length === S.PAGE }; open('history'); });
  }
  function moreHistory() {
    const now = state.history;
    save(() => store.history(now.page + 1), (list) => {
      state.history = { list: now.list.concat(list), page: now.page + 1, more: list.length === S.PAGE };
      render();
    });
  }
  function viewHistory() {
    const { list, more } = state.history;
    const when = (at) => {
      const d = new Date(at);
      return d.getFullYear() + '年' + C.dayText(C.dateKey(d)) + ' ' + C.toText(d.getHours() * 60 + d.getMinutes());
    };
    return [
      h('h1', null, '修改记录'),
      !list.length && h('p', null, '还没有任何修改。'),
      list.map(({ at, message }) => {
        const [first, ...rest] = message.split('\n').filter(Boolean);
        return h('div', { class: 'person' }, h('div', { class: 'soft' }, when(at)), h('strong', null, first), rest.map((line) => h('div', null, line)));
      }),
      h('div', { class: 'after' }),
      more && button(state.saving ? '正在读取…' : '更早的记录', moreHistory, 'wide', { disabled: state.saving }),
      backButton('回到时间表'),
    ].flat().filter(Boolean);
  }

  // ---------- 看一个安排（小弹窗） ----------
  const describe = (item, date) => item.title + ' ' + fullDay(date) + ' ' + C.range(item.start, item.end);
  const closeButton = (text) => button(text || '关闭', home, 'wide', { disabled: state.saving });
  function lines(e) {
    return h('div', { class: 'lines' },
      h('span', null, fullDay(e.date) + ' ' + C.range(e.start, e.end)),
      e.weekly && h('span', null, C.repeatText(e)),
      h('span', null, '联系人：' + e.contact),
      e.creator && h('span', null, '创建者：' + e.creator));
  }
  function viewEvent() {
    const e = state.picked;
    const out = [h('h2', null, e.title), lines(e)];
    if (e.date < today) out.push(h('p', { class: 'soft' }, '这个安排已经过去了。'));
    else if (C.canEdit(state.user, e)) {
      out.push(h('div', { class: 'pair' },
        button('修改', () => (e.weekly ? open('editScope') : startEdit('one')), 'primary'),
        button('取消预订', () => open(e.weekly ? 'cancelScope' : 'cancel'))));
    } else {
      out.push(h('p', { class: 'soft' }, '想调整时间，请找联系人商量。'));
      if (!state.user) out.push(button('这是我订的，我要修改', () => needLogin(() => open('event')), 'wide'));
    }
    return out.concat(closeButton());
  }
  const later = (e) => (e.weeks === 'first' ? '以后每个月' : '以后每周');
  function viewEditScope() {
    const e = state.picked;
    return [h('h2', null, '要改哪几次？'), h('p', null, e.title),
      button('只改' + C.dayText(e.date) + '这一次', () => startEdit('one'), 'wide'),
      button(C.dayText(e.date) + '和' + later(e), () => startEdit('rest'), 'wide'),
      closeButton('不改了')];
  }
  function cancelButton(text, scope, news) {
    const e = state.picked;
    return button(state.saving ? '正在取消…' : text, () => save(
      () => store.update(record('取消', e, { before: detail(e, e.date) + (e.weekly ? (scope === 'rest' ? '，这次和' + later(e) : '，只这一次') : '') }), (data) => C.remove(data, state.user, e, scope)),
      (data) => finish(data, e.date, '已经取消了', state.user.name + ' 取消了：' + news)), 'danger wide', { disabled: state.saving });
  }
  function viewCancel() {
    const e = state.picked;
    return [h('h2', null, '确定要取消吗？'), h('p', null, describe(e, e.date)), cancelButton('是，取消预订', 'one', describe(e, e.date)), closeButton('不取消，保留')];
  }
  function viewCancelScope() {
    const e = state.picked;
    return [h('h2', null, '要取消哪几次？'), h('p', null, e.title),
      cancelButton('只取消' + C.dayText(e.date) + '这一次', 'one', describe(e, e.date)),
      cancelButton('取消' + C.dayText(e.date) + '和' + later(e), 'rest', describe(e, e.date) + '，以及' + later(e)),
      closeButton('不取消，保留')];
  }

  // ---------- 预订和修改 ----------
  function startNew(date, gap) {
    state.draft = { id: C.randomId(9), date, gap, start: null, end: null, title: '', contact: state.user.name, repeat: 'once', times: 4, picked: date };
    open('form');
  }
  function startEdit(scope) {
    const e = state.picked;
    state.draft = {
      id: C.randomId(9), old: e, scope, owner: e.owner, creator: e.creator, date: e.date, start: e.start, end: e.end, title: e.title, contact: e.contact,
      until: e.until, weeks: e.weeks, skip: (e.skip || []).filter((d) => d >= e.date),
    };
    open('form');
  }
  // 修改时，先把旧的拿掉再看哪里空闲
  function dataWithoutOld() {
    const d = state.draft;
    return d.old ? C.remove(state.data, state.user, d.old, d.scope) : state.data;
  }
  function draftItem() {
    const d = state.draft;
    const item = { id: d.id, owner: d.owner || state.user.id, creator: d.creator || state.user.name, title: d.title.trim(), contact: d.contact.trim() };
    if (d.old ? d.old.weekly && d.scope === 'rest' : d.repeat !== 'once') {
      item.from = d.date;
      item.until = d.old ? d.until : d.repeat === 'times' ? lastTime(d) : null;
      const weeks = d.old ? d.weeks : WEEKS_OF[d.repeat];
      if (weeks) item.weeks = weeks;
      item.skip = (d.skip || []).concat(d.alsoSkip || []).sort();
    } else {
      item.date = d.date;
    }
    return Object.assign(item, { start: d.start, end: d.end });
  }

  function viewDay() {
    const out = [h('h1', null, '预订哪一天？')];
    for (let n = 0; n < 2 + state.dayPage * 2 && WEEKS[PAST + n]; n++) {
      const days = [-6, -5, -4, -3, -2, -1].map((d) => C.addDays(WEEKS[PAST + n], d)).filter((d) => d >= today);
      if (!days.length) continue;
      out.push(
        h('h2', null, n === 0 ? '这个星期' : n === 1 ? '下个星期' : C.dayText(days[0]) + '起'),
        h('div', { class: 'grid two' }, days.map((date) => button(fullDay(date), () => startNew(date, null)))));
    }
    out.push(h('div', { class: 'after' }));
    if (PAST + 2 + state.dayPage * 2 < WEEKS.length) out.push(button('更后面的日子', () => { state.dayPage++; render(); }, 'wide'));
    return out.concat(backButton());
  }

  // 时间、事件、联系人、重复，都在这一页
  function defaultTime(d, gap, earliest) {
    // 两边都空着就给常用的时间；前面有安排就接着它，后面有安排就排在它前一小时
    let start = gap.start;
    if (gap.start === 0) start = gap.end === C.DAY ? (C.weekOf(d.date) === d.date ? 9 : 19) * 60 : Math.max(0, gap.end - 60);
    d.start = Math.min(Math.max(start, earliest), gap.end - C.STEP);
    d.end = Math.min(d.start + 60, gap.end);
  }
  function timeProblem() {
    const d = state.draft;
    if (d.end <= d.start) return '结束时间要比开始时间晚。';
    if (d.start < C.earliestStart(d.date, new Date()) && !(d.old && d.start === d.old.start)) return '开始时间已经过去了。';
    try {
      C.add(dataWithoutOld(), { id: d.id, title: '-', contact: '-', date: d.date, start: d.start, end: d.end });
      return null;
    } catch (e) {
      return explain(e);
    }
  }

  const REPEATS = [['once', '不重复'], ['always', '每周一直重复'], ['first', '每个月第一周重复'], ['notfirst', '每周重复，除了第一周'], ['times', '重复多少次']];
  const WEEKS_OF = { first: 'first', notfirst: 'notfirst' };
  const TIMES = Array.from({ length: 51 }, (_, n) => n + 2); // 2 到 52 次
  const lastTime = (d) => C.addDays(d.date, (d.times - 1) * 7);

  // 选的那天不符合“第一周”的规则时，换到之后第一个符合的日子；改选别的再换回来
  function pickRepeat(value) {
    const d = state.draft;
    readWheels();
    d.repeat = value;
    d.alsoSkip = null;
    d.date = C.firstDate(d.picked, WEEKS_OF[value]);
    render();
  }
  function repeatPart(off) {
    const d = state.draft;
    const note = h('p', { class: 'after', role: 'status' });
    const day = C.dayName(d.date);
    const say = () => {
      const from = d.date === d.picked ? '从' + C.dayText(d.date) + '开始，'
        : C.dayText(d.picked) + (d.repeat === 'first' ? '不是' : '是') + '第一周，所以从' + C.dayText(d.date) + '开始，';
      note.textContent = {
        once: '', always: from + '每个' + day + '都有。',
        first: from + '每个月的第一个' + day + '。', notfirst: from + '每个' + day + '，每个月的第一个' + day + '除外。',
        times: '每周一次，连这次一共 ' + d.times + ' 次，到' + C.dayText(lastTime(d)) + '为止。',
      }[d.repeat];
    };
    say();
    return [
      h('h2', null, '要重复吗？'),
      h('div', { class: 'grid one' }, REPEATS.map(([value, text]) => button(text, () => pickRepeat(value),
        value === d.repeat ? 'chosen' : null, Object.assign({ 'aria-pressed': String(value === d.repeat) }, off)))),
      d.repeat === 'times' && h('div', { class: 'clock times' }, h('strong', null, '一共'),
        wheel('一共多少次', TIMES, d.times, (v) => { d.times = v; d.alsoSkip = null; say(); }), h('strong', null, '次')),
      note,
    ];
  }

  function viewForm() {
    const d = state.draft;
    const off = { disabled: state.saving };
    const earliest = C.earliestStart(d.date, new Date());
    const free = C.freeGaps(dataWithoutOld(), d.date).filter((g) => g.end - C.STEP >= earliest);
    const heading = h('h1', null, (d.old ? '修改 ' : '预订 ') + fullDay(d.date));
    if (!free.length && (d.old || d.date === d.picked)) return [heading, h('p', null, '这一天已经没有空闲时间了。'), backButton()];
    if (d.start == null) defaultTime(d, d.gap || free[0], earliest);

    const verdict = h('p', { class: 'verdict', role: 'status' });
    const check = () => {
      const problem = timeProblem();
      verdict.textContent = problem || '可以预订：' + C.range(d.start, d.end) + '，共 ' + C.lengthText(d.end - d.start);
      verdict.classList.toggle('bad', Boolean(problem));
    };
    const set = (name, value) => { d[name] = value; d.alsoSkip = null; check(); };
    const upTo = (max, step) => Array.from({ length: Math.floor(max / step) + 1 }, (_, n) => n * step);
    const clock = (name, label, lastHour) => h('div', null,
      h('h2', null, label),
      h('div', { class: 'clock' },
        wheel(label + '，小时', upTo(lastHour, 1), Math.floor(d[name] / 60), (v) => set(name, v * 60 + (d[name] % 60))),
        h('strong', null, ':'),
        wheel(label + '，分钟', upTo(59, C.STEP), d[name] % 60, (v) => set(name, Math.floor(d[name] / 60) * 60 + v))));
    check();

    const field = (name) => h('input', Object.assign({ type: 'text', autocomplete: 'off', maxlength: '20', value: d[name], oninput: (e) => { d[name] = e.target.value; } }, off));
    const title = field('title');
    return [
      heading,
      h('p', { class: 'soft' }, '空闲：' + free.map((g) => C.range(g.start, g.end)).join('、')),
      h('div', { class: 'clocks' }, clock('start', '开始', 23), clock('end', '结束', 24)),
      verdict,
      h('label', null, '事件', title),
      h('div', { class: 'names' }, state.config.titles.map((t) => button(t, () => { d.title = title.value = t; }, null, off))),
      h('label', { class: 'after' }, '联系人', field('contact')),
      !d.old && repeatPart(off),
      h('div', { class: 'after' }),
      button(state.saving ? '正在保存…' : '确定', submit, 'primary wide', off),
      backButton('不要了，回到时间表'),
    ].flat().filter(Boolean);
  }

  // 滚轮还没停稳就点了别的按钮时，以眼前看到的位置为准
  const readWheels = () => { for (const box of app.querySelectorAll('.wheel')) box.read(); };

  // 上下滑动选一个数，也可以直接点上下那两格
  const ROW = 48;
  function wheel(label, values, value, onpick) {
    let current = Math.max(0, values.indexOf(value));
    const rows = values.map((v, n) => h('div', { onclick: () => box.scrollTo({ top: n * ROW, behavior: 'smooth' }) }, String(v).padStart(2, '0')));
    const box = h('div', { class: 'wheel', tabindex: '0', role: 'spinbutton', 'aria-label': label, 'aria-valuemin': values[0], 'aria-valuemax': values[values.length - 1] }, rows);
    const mark = () => {
      rows.forEach((r, n) => r.classList.toggle('on', n === current));
      box.setAttribute('aria-valuenow', values[current]);
      box.setAttribute('aria-valuetext', values[current]);
    };
    box.read = () => {
      if (!box.isConnected) return;
      const n = Math.max(0, Math.min(values.length - 1, Math.round(box.scrollTop / ROW)));
      if (n === current) return;
      current = n;
      mark();
      onpick(values[n]);
    };
    box.addEventListener('scroll', box.read, { passive: true });
    box.addEventListener('keydown', (e) => {
      const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
      if (!step) return;
      e.preventDefault();
      box.scrollTo({ top: (current + step) * ROW });
    });
    mark();
    box.place = () => { box.scrollTop = current * ROW; }; // 放进页面之后才能滚到位
    return box;
  }
  function submit() {
    readWheels();
    const d = state.draft;
    const problem = timeProblem();
    if (problem) return notify(problem);
    if (!d.title.trim()) return notify('请写上事件，或点一个例子。');
    if (!d.contact.trim()) return notify('请写上联系人。');
    const item = draftItem();
    if (item.from) {
      const list = C.clashes(dataWithoutOld(), item);
      if (list.length) {
        // 两个都一直重复的安排会永远撞下去，跳过没有意义
        const canSkip = list.length < C.datesOf(item).length && (item.until || !list.some(({ event }) => event.weekly && !event.until));
        state.clash = { list, canSkip };
        return open('clash');
      }
    }
    const weekly = item.from ? '，' + C.repeatText(item) : '';
    const except = item.from && d.alsoSkip ? '（' + d.alsoSkip.map(C.dayText).join('、') + '除外）' : '';
    const moved = d.old && (d.old.start !== d.start || d.old.end !== d.end) ? '（原来是 ' + C.range(d.old.start, d.old.end) + '）' : '';
    const news = describe(item, d.date) + weekly + except + moved;
    save(
      () => store.update(record(d.old ? '修改' : '新增', item, {
        before: d.old && detail(d.old, d.date) + (d.old.weekly ? (d.scope === 'rest' ? '，这次和' + later(d.old) : '，只这一次') : ''),
        after: detail(item, d.date) + weekly + except,
      }), (data) => (d.old
        ? C.edit(data, state.user, d.old, d.scope, item)
        : C.add(data, item))),
      (data) => finish(data, d.date, d.old ? '改好了' : '订好了', state.user.name + (d.old ? ' 改为：' : ' 预订了：') + news));
  }

  function viewClash() {
    const { list, canSkip } = state.clash;
    return [
      h('h1', null, '有 ' + list.length + ' 次和别人冲突'),
      list.slice(0, 6).map(({ date, event }) => h('div', { class: 'slot event' },
        h('span', null, fullDay(date) + ' ' + C.range(event.start, event.end)), h('strong', null, event.title), h('span', null, '联系人：' + event.contact))),
      list.length > 6 && h('p', null, '还有 ' + (list.length - 6) + ' 次没有列出。'),
      h('div', { class: 'after' }),
      canSkip && button('跳过这几次，其余照订', () => {
        state.draft.alsoSkip = list.map((c) => c.date);
        open('form');
        submit();
      }, 'primary wide'),
      button('换一个时间', () => { state.draft.gap = null; open('form'); }, 'wide'),
      backButton('不要了，回到时间表'),
    ].flat().filter(Boolean);
  }

  // ---------- 完成与分享 ----------
  function finish(data, date, title, news) {
    state.data = data;
    const found = WEEKS.indexOf(C.weekOf(date));
    const n = found < 0 ? WEEKS.length - 1 : found;
    if (n < state.first || n > state.first + 1) state.first = Math.min(n, WEEKS.length - 2);
    if (C.weekOf(date) !== date) state.weekdaysOpen = true; // 改了平日就展开，马上看得到
    state.done = { title, news };
    open('done');
  }
  function viewDone() {
    return [
      h('h1', null, '✓ ' + state.done.title),
      h('div', { class: 'summary' }, state.done.news),
      demo && h('p', { class: 'demo' }, '这是演示，没有真的改动大堂的时间表。'),
      h('h2', null, '告诉大家'),
      shareButtons(state.done.news),
      backButton('回到时间表'),
    ].filter(Boolean);
  }
  function shareButtons(news) {
    return h('div', null,
      h('p', { class: 'soft' }, '按一下就复制好了，再到微信群里粘贴。'),
      h('div', { class: 'pair' },
        button('复制文字', () => shareText(news), news ? 'primary' : null),
        button('复制图片', () => sharePicture(news), news ? 'primary' : null)));
  }
  // 分享的内容：时间表上看得见的那两周
  const shareModel = () => Share.model(state.config, state.data, [WEEKS[state.first], WEEKS[state.first + 1]], weekdaysFrom(), new Date());
  async function shareText(news) {
    const link = groupKey && location.origin + location.pathname + (place ? '?p=' + place : '') + '#k=' + groupKey;
    const text = Share.text(shareModel(), news, link);
    if (await Share.copyText(text)) return notify('文字已复制，请到微信群里粘贴');
    state.picture = { text };
    open('picture');
  }
  async function sharePicture(news) {
    const m = shareModel();
    const canvas = Share.picture(m, news);
    const copied = await Share.copyPicture(canvas);
    state.picture = { copied, src: canvas.toDataURL('image/png'), alt: Share.text(m, news) };
    open('picture');
  }
  function viewPicture() {
    const p = state.picture;
    if (p.text) return [h('h1', null, '请长按文字来复制'), h('textarea', { rows: '12', readonly: '', value: p.text }), h('div', { class: 'after' }), backButton('回到时间表')];
    return [
      h('h1', null, p.copied ? '✓ 图片已复制' : '请长按图片'),
      h('p', null, p.copied ? '请到微信群里粘贴。如果粘贴不了，就长按下面的图片，再点“发送给朋友”。' : '长按下面的图片，再点“发送给朋友”。'),
      h('img', { class: 'picture', src: p.src, alt: p.alt }),
      backButton('回到时间表'),
    ];
  }

  // ---------- 管理使用者 ----------
  function openPeople() {
    save(() => store.loadPeople(), (file) => { state.people = file; state.person = state.newPass = null; open('people'); });
  }
  function viewPeople() {
    return [
      h('h1', null, '使用者和口令'),
      signupSwitch(),
      button('添加使用者', () => { state.person = { name: '', admin: false }; open('person'); }, 'primary wide'),
      state.people.people.map((p) => h('div', { class: 'person' },
        h('p', null, h('strong', null, p.name), '（口令 ' + p.no + ' 号' + (p.admin ? '，管理者' : '') + '）'),
        h('div', { class: 'pair' },
          button('换口令', () => { state.person = { id: p.id, name: p.name, admin: p.admin }; open('person'); }),
          p.id !== state.user.id && button('删除', () => { state.person = p; open('dropPerson'); })))),
      h('div', { class: 'after' }),
      backButton('回到时间表'),
    ].flat();
  }
  function signupSwitch() {
    const on = Boolean(state.people.signup);
    return h('div', { class: 'switch' },
      button([h('span', null, '大家可以自己创建口令'), h('strong', null, on ? '开' : '关')], () => save(
        async () => {
          const signup = on ? null : await P.makeSignup(state.user.token);
          return store.updatePeople(recordPeople((on ? '关闭' : '打开') + '“大家可以自己创建口令”'), (now) => P.setSignup(now, signup));
        },
        (next) => { state.people = next; render(); }), 'fold' + (on ? ' on' : ''), { role: 'switch', 'aria-checked': String(on), disabled: state.saving }),
      h('p', { class: 'soft' }, on ? '有群链接的人都可以创建口令并预订。' : '只有管理者可以创建口令。'));
  }
  function viewPerson() {
    const d = state.person;
    const name = h('input', { type: 'text', autocomplete: 'off', maxlength: '20', value: d.name, oninput: (e) => { d.name = e.target.value; } });
    const pass = passInput('newpass');
    pass.value = d.pass || '';
    pass.addEventListener('input', () => { d.pass = pass.value; });
    const role = (admin, text) => button(text, () => { d.admin = admin; render(); }, d.admin === admin ? 'chosen' : null, { 'aria-pressed': String(d.admin === admin) });
    return [
      h('h1', null, d.self ? '创建我的口令' : d.id ? '给' + d.name + '换口令' : '添加使用者'),
      !d.id && h('label', null, d.self ? '您的姓名' : '姓名', name),
      h('label', null, '口令', h('small', null, '字母和数字，不分大小写，每人不能相同。建议 6 位以上。'), pass),
      !d.id && !d.self && h('div', { class: 'pair' }, role(false, '普通使用者'), role(true, '管理者')),
      h('div', { class: 'after' }),
      button(state.saving ? '正在保存…' : '保存', () => {
        if (!d.name.trim() || !(d.pass || '').trim()) return notify('姓名和口令都要填。');
        if (d.self) return signup(d);
        save(async () => {
          const file = await store.loadPeople();
          const person = await P.makePerson(file, state.user.token, d.name.trim(), d.admin, d.pass, d.id);
          return store.updatePeople(recordPeople((d.id ? '更换口令：' : '添加使用者：') + person.name), (now) => P.put(now, person));
        }, (next) => {
          state.people = next;
          if (d.id === state.user.id) {
            memory.set('pass', d.pass);
            state.user.mark = markOf(next, d.id);
            state.user.no = next.people.find((p) => p.id === d.id).no;
          }
          state.newPass = { name: d.name.trim(), pass: P.clean(d.pass) };
          open('newPass');
        });
      }, 'primary wide', { disabled: state.saving }),
      button('返回', () => open(d.self ? 'login' : 'people'), 'wide', { disabled: state.saving }),
    ].filter(Boolean);
  }
  // 自己创建口令，创建后直接进入
  function signup(d) {
    save(async () => {
      const file = await store.loadPeople();
      const token = await P.signupToken(file);
      const person = await P.makePerson(file, token, d.name.trim(), false, d.pass);
      store.setWriter(makeWriter(token));
      try {
        const now = await store.updatePeople(person.name + ' 自己创建口令', (latest) => P.join(latest, person));
        const { no } = now.people.find((p) => p.id === person.id);
        enter(now, { id: person.id, no, name: person.name, admin: false, token }, d.pass);
      } catch (e) {
        store.setWriter(null);
        throw e;
      }
    }, () => {
      state.newPass = { self: true, name: d.name.trim(), pass: P.clean(d.pass) };
      open('newPass');
    });
  }
  function viewNewPass() {
    const { name, pass, self } = state.newPass;
    if (self) {
      const next = state.afterLogin;
      return [
        h('h1', null, '✓ 口令创建好了'),
        h('div', { class: 'summary' }, h('span', null, name), h('strong', null, '口令：' + pass)),
        h('p', null, '请记住这个口令。换手机时要再输入一次。'),
        button(next ? '继续预订' : '回到时间表', () => { state.afterLogin = null; if (next) next(); else home(); }, 'primary wide'),
      ];
    }
    return [
      h('h1', null, '✓ 已保存'),
      h('div', { class: 'summary' }, h('span', null, name), h('strong', null, '口令：' + pass)),
      h('p', null, '请现在就私下告诉对方。以后看不到这个口令，忘记了只能换新的。'),
      button('复制，私下发给对方', async () => {
        const ok = await Share.copyText(name + '，您在“' + state.config.title + '”的口令是：' + pass);
        notify(ok ? '已复制，请私下发给对方' : '这台手机不能复制，请抄下来。');
      }, 'primary wide'),
      button('回到使用者名单', () => open('people'), 'wide'),
    ];
  }
  function viewDropPerson() {
    const p = state.person;
    return [
      h('h1', null, '删除' + p.name + '？'),
      h('p', null, '这个口令会马上失效。已经订好的安排会留着，由管理者修改。'),
      button(state.saving ? '正在删除…' : '是，删除', () => save(
        () => store.updatePeople(recordPeople('删除使用者：' + p.name), (now) => P.drop(now, p.id)),
        (next) => { state.people = next; open('people'); notify('已删除' + p.name); }), 'danger wide', { disabled: state.saving }),
      button('不删除', () => open('people'), 'wide', { disabled: state.saving }),
    ];
  }

  const VIEWS = {
    home: viewHome, login: viewLogin, account: viewAccount,
    day: viewDay, form: viewForm, clash: viewClash, done: viewDone, picture: viewPicture,
    people: viewPeople, person: viewPerson, history: viewHistory, newPass: viewNewPass, dropPerson: viewDropPerson,
  };
  // 这几个画面显示成小弹窗，盖在时间表上面
  const DIALOGS = { event: viewEvent, editScope: viewEditScope, cancel: viewCancel, cancelScope: viewCancelScope };

  let painted = {};      // 页面上现在画的是什么，没变就不重画，位置和焦点都不会丢
  let opener = null;     // 打开弹窗的那一格，关掉后焦点回到它
  function render() {
    const inDialog = DIALOGS[state.view];
    const view = inDialog ? 'home' : state.view;
    const { config, data, error, user, first, weekdaysOpen } = state;
    const next = { view, config, data, error, user, first, weekdaysOpen };
    const same = view === 'home' && Object.keys(next).every((k) => next[k] === painted[k]);
    if (!same) {
      const y = window.scrollY;
      const samePage = view === painted.view;
      app.replaceChildren(...VIEWS[view]().flat(Infinity).filter(Boolean));
      painted = next;
      for (const box of app.querySelectorAll('.wheel')) box.place();
      if (scroller && scroller.isConnected) scroller.scrollLeft = state.first * columnStep();
      if (view === 'home' || samePage) window.scrollTo(0, y);
    }
    renderDialog(inDialog);
  }
  function renderDialog(content) {
    const wasOpen = !dialog.hidden;
    dialog.hidden = !content;
    app.inert = Boolean(content);
    document.body.classList.toggle('locked', Boolean(content));
    if (content) {
      if (!wasOpen) opener = document.activeElement;
      const box = h('div', { class: 'box', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dialog-title', tabindex: '-1' }, content());
      box.querySelector('h2').id = 'dialog-title';
      dialog.replaceChildren(box);
      box.focus({ preventScroll: true });
    } else if (wasOpen) {
      dialog.replaceChildren();
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
      opener = null;
    }
  }
  // 点弹窗外面，或按 Esc，等于关闭
  dialog.addEventListener('click', (e) => { if (e.target === dialog && !state.saving) home(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !dialog.hidden && !state.saving) home(); });
  function stop(text) {
    app.replaceChildren(h('h1', null, place ? '使用表' : document.title), h('p', null, text));
  }

  // ---------- 启动 ----------
  const keyInLink = () => (/[#&]k=([\w-]+)/.exec(location.hash) || [])[1];

  // 演示的内容：三个人，几种不同的重复。都存在自己的手机里，和真的时间表完全分开
  async function demoStore() {
    let box;
    try {
      box = localStorage;
      box.setItem('hall-demo5:test', '1');
    } catch (e) { // 手机不让存，就只记到关掉网页为止
      const kept = new Map();
      box = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => { kept.set(k, v); } };
    }
    const put = (path, value) => box.setItem('hall-demo5:' + path, JSON.stringify({ sha: '1', text: JSON.stringify(value) }));
    if (!box.getItem('hall-demo5:bookings.json')) {
      let file = await P.create('管理者', 'admin1', 'demo');
      const admin = await P.login(file, 'admin1');
      file = P.put(file, await P.makePerson(file, admin.token, '王姐妹', false, 'wang1', 'wang'));
      file = P.put(file, await P.makePerson(file, admin.token, '李弟兄', false, 'li1', 'li'));
      put('people.json', file);
      const from = C.addDays(thisWeek, -28);
      const weekly = (id, owner, name, title, day, start, end, weeks) => Object.assign(
        { id, owner, creator: name, title, contact: name, from: C.addDays(from, day), until: null, skip: [], start: start * 60, end: end * 60 }, weeks && { weeks });
      put('bookings.json', { singles: [], series: [
        weekly('d1', admin.id, '管理者', '主日聚会', 0, 10, 12),
        weekly('d2', 'li', '李弟兄', '诗班', 0, 8.5, 9.5, 'notfirst'),
        weekly('d3', 'wang', '王姐妹', '敬拜组排练', 0, 14, 15.5),
        weekly('d4', 'li', '李弟兄', '祷告会', -4, 19.5, 21),
      ] });
    }
    const backend = S.localBackend(box, { 'config.json': { title: '大堂使用表（演示）' } });
    makeWriter = () => backend;
    return S.createStore(backend);
  }

  // 每十分钟换一个网址，免得手机一直用旧的盒子
  function loadSetup() {
    return new Promise((done, fail) => {
      const script = document.createElement('script');
      script.src = (place ? 'places/' + place + '.js' : 'config.js') + '?t=' + Math.floor(Date.now() / 600000);
      script.onload = () => done(window.HALL_CONFIG || null);
      script.onerror = () => fail(new C.HallError('noplace'));
      document.head.append(script);
    });
  }

  async function start() {
    if (place) document.title = '使用表';
    if (!/^[a-z0-9-]{0,30}$/.test(place)) return stop('这个链接不对。请到微信群里点最新的链接。');
    try {
      if (!demo) setup = await loadSetup();
    } catch (e) {
      return stop('打不开这个时间表。请检查网络，再到微信群里点最新的链接。');
    }
    if (!place && !(setup && (keyInLink() || memory.get('key')))) return location.replace(location.pathname + '?p=demo');
    if (place && !demo && !setup) return stop('这个地方还没有设置好，请告诉管理者。');
    if (history.state && history.state.sub) history.replaceState(null, '');
    if (demo) {
      store = await demoStore();
    } else {
      const key = keyInLink() || memory.get('key');
      if (!key) return stop('请从微信群里的链接打开。');
      const connect = (token) => S.githubBackend({ owner: setup.owner, repo: setup.repo, apiBase: setup.apiBase, token });
      let token;
      try {
        token = await C.unseal(key, setup.sealed);
      } catch (e) {
        return stop(explain(e));
      }
      memory.set('key', key);
      groupKey = key;
      makeWriter = connect;
      store = S.createStore(connect(token));
    }
    render();
    await refresh();
    const pass = memory.get('pass');
    if (pass && !state.error) {
      try {
        await login(pass);
        if (state.view === 'home') render();
      } catch (e) {
        if (e.code === 'badpass') {
          memory.set('pass', null);
          notify('您的口令已经更换，请重新输入。');
        }
      }
    }
    const again = () => { if (!document.hidden && state.view === 'home') refresh(); };
    document.addEventListener('visibilitychange', again);
    setInterval(again, 120000);
  }

  window.addEventListener('hashchange', () => { if (keyInLink() && keyInLink() !== memory.get('key')) location.reload(); });
  start();
})();
