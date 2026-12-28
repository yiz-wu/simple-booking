// 运行：node --test "tests/*.test.js"
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../core.js');
const P = require('../people.js');
const S = require('../store.js');
const Share = require('../share.js');
const { createMock, testPeople, CONFIG, READ, WRITE } = require('./mock-github.js');

const config = C.parseConfig(CONFIG);
const wang = { id: 'wang' };
const li = { id: 'li' };
const admin = { id: 'boss', admin: true };
// 用将来的日期，因为太旧的安排会自动清掉
const SUN = C.addDays(C.weekOf(C.dateKey(new Date())), 14);
const plus = (n) => C.addDays(SUN, n);
const one = (id, owner, start, end, date = SUN, title = id) => ({ id, owner, title, contact: owner, date, start: C.toMin(start), end: C.toMin(end) });
const weekly = (id, owner, start, end, from = SUN, until = null) => ({ id, owner, title: id, contact: owner, from, until, skip: [], start: C.toMin(start), end: C.toMin(end) });
const build = (...items) => items.reduce((d, i) => C.add(d, i), C.EMPTY);
const code = (c) => (e) => e.code === c;
const on = (data, date) => C.eventsOn(data, date).map((e) => e.id);

async function withGithub(run) {
  const mock = createMock({ files: { 'config.json': CONFIG, 'people.json': await testPeople() } });
  await new Promise((r) => mock.server.listen(0, r));
  const apiBase = 'http://localhost:' + mock.server.address().port;
  const backend = (token) => S.githubBackend({ owner: 'church', repo: 'hall-data', token, apiBase });
  const reader = (token = READ) => S.createStore(backend(token));
  const writer = () => { const s = reader(); s.setWriter(backend(WRITE)); return s; };
  try {
    await run({ reader, writer, backend, mock });
  } finally {
    mock.server.closeAllConnections();
    await new Promise((r) => mock.server.close(r));
  }
}

test('一周从周一到主日，跨夏令时也对', () => {
  assert.equal(C.weekOf('2026-12-28'), '2027-01-03');
  assert.equal(C.weekOf('2027-01-03'), '2027-01-03');
  assert.equal(C.addDays('2027-03-28', 7), '2027-04-04');
});

test('空闲时间、当天最早时间和时长文字', () => {
  const data = build(one('a', 'wang', '12:00', '13:30'), weekly('w', 'boss', '10:00', '12:00'));
  const gaps = C.freeGaps(data, SUN);
  assert.deepEqual(gaps.map((g) => C.range(g.start, g.end)), ['00:00–10:00', '13:30–24:00']);
  assert.equal(C.lengthText(80), '1 小时 20 分钟');
  assert.equal(C.lengthText(45), '45 分钟');
  assert.equal(C.earliestStart('2027-01-03', new Date(2027, 0, 4)), Infinity);
  assert.equal(C.earliestStart('2027-01-03', new Date(2027, 0, 3, 13, 43)), C.toMin('13:40'));
});

test('全天任何时间都可以，首尾相接可以；重叠、超过半夜、没写事件不可以', () => {
  const data = build(one('a', 'wang', '12:00', '13:30'));
  assert.equal(C.add(data, one('b', 'li', '13:30', '14:00')).singles.length, 2);
  assert.throws(() => C.add(data, one('b', 'li', '13:00', '14:00')), (e) => e.code === 'taken' && e.detail.event.id === 'a');
  assert.equal(C.add(data, one('b', 'li', '00:00', '06:00')).singles.length, 2);
  assert.equal(C.add(data, one('b', 'li', '22:00', '24:00')).singles.length, 2);
  assert.throws(() => C.add(data, one('b', 'li', '23:30', '24:30')), code('closed'));
  assert.throws(() => C.add(data, one('b', 'li', '15:00', '16:00', SUN, '')), code('blank'));
});

test('每周重复：次数、跳过、一直重复', () => {
  const four = weekly('w', 'wang', '12:00', '13:00', SUN, plus(21));
  assert.deepEqual(C.datesOf(four), [SUN, plus(7), plus(14), plus(21)]);
  const data = build(four);
  assert.deepEqual([on(data, plus(-7)), on(data, plus(21)), on(data, plus(28)), on(data, plus(1))], [[], ['w'], [], []]);
  assert.deepEqual(on(build(weekly('e', 'wang', '12:00', '13:00')), plus(700)), ['e']);
});

test('每周重复会检查以后每一次的冲突，跳过之后可以订', () => {
  const data = build(one('a', 'li', '12:30', '13:30', plus(14)));
  const item = weekly('w', 'wang', '12:00', '13:00');
  assert.deepEqual(C.clashes(data, item).map((c) => c.date), [plus(14)]);
  assert.throws(() => C.add(data, item), code('taken'));
  const ok = C.add(data, { ...item, skip: [plus(14)] });
  assert.deepEqual([on(ok, plus(7)), on(ok, plus(14)), on(ok, plus(21))], [['w'], ['a'], ['w']]);
  assert.throws(() => C.add(ok, one('b', 'li', '12:00', '13:00', plus(70))), code('taken'));
});

test('只能动自己的，管理者可以动所有人的，没有口令什么都不能动', () => {
  const data = build(one('a', 'wang', '12:00', '13:00'));
  const target = { id: 'a', date: SUN };
  assert.throws(() => C.remove(data, li, target, 'one'), code('notyours'));
  assert.throws(() => C.remove(data, null, target, 'one'), code('notyours'));
  assert.throws(() => C.edit(data, li, target, 'one', one('b', 'li', '15:00', '16:00')), code('notyours'));
  assert.deepEqual(on(C.remove(data, wang, target, 'one'), SUN), []);
  assert.deepEqual(on(C.remove(data, admin, target, 'one'), SUN), []);
});

test('重复的安排：只取消一次，或从某天起全部取消', () => {
  const data = build(weekly('w', 'wang', '12:00', '13:00'));
  const target = { id: 'w', date: plus(7) };
  const once = C.remove(data, wang, target, 'one');
  assert.deepEqual([on(once, SUN), on(once, plus(7)), on(once, plus(14))], [['w'], [], ['w']]);
  const rest = C.remove(data, wang, target, 'rest');
  assert.deepEqual([on(rest, SUN), on(rest, plus(7)), on(rest, plus(14))], [['w'], [], []]);
  assert.equal(C.remove(data, wang, { id: 'w', date: SUN }, 'rest').series.length, 0);
});

test('重复的安排：只改一次，或从某天起都改', () => {
  const data = build(weekly('w', 'wang', '12:00', '13:00'));
  const target = { id: 'w', date: plus(7) };
  const once = C.edit(data, wang, target, 'one', one('n', 'wang', '12:30', '13:30', plus(7)));
  assert.deepEqual([on(once, SUN), on(once, plus(7)), on(once, plus(14))], [['w'], ['n'], ['w']]);
  const rest = C.edit(data, wang, target, 'rest', weekly('n', 'wang', '12:30', '13:30', plus(7)));
  assert.deepEqual([on(rest, SUN), on(rest, plus(7)), on(rest, plus(14))], [['w'], ['n'], ['n']]);
  assert.equal(C.edit(rest, wang, target, 'rest', weekly('n', 'wang', '12:30', '13:30', plus(7))), rest); // 重按一次
  assert.throws(() => C.edit(C.EMPTY, wang, target, 'one', one('n', 'wang', '12:30', '13:30')), code('gone'));
});

test('平日只列出有安排的日子', () => {
  const data = build(one('a', 'wang', '19:00', '20:00', plus(-4)), one('s', 'wang', '12:00', '13:00'));
  assert.deepEqual(C.busyWeekdays(data, plus(-6), plus(6)), [plus(-4)]);
});

test('分享文字带名称和联系人', () => {
  const data = {
    singles: [{ ...one('a', 'wang', '12:00', '13:30', '2027-01-03', '诗班排练'), contact: '王姐妹' }, { ...one('b', 'li', '19:00', '20:00', '2026-12-30', '祷告会'), contact: '李弟兄' }],
    series: [],
  };
  const m = Share.model(config, data, ['2027-01-03', '2027-01-10'], '2026-12-29', new Date(2026, 11, 29, 9, 5));
  assert.equal(Share.text(m, '新消息', 'https://example.org/'), [
    '【大堂使用表】', '新消息', '', '12月30日 周三', '19:00–20:00 祷告会（李弟兄）', '',
    '1月3日 主日', '12:00–13:30 诗班排练（王姐妹）', '', '1月10日 主日', '全天空闲', '',
    '其他时间空闲', '更新：12月29日 09:05', 'https://example.org/',
  ].join('\n'));
});

test('口令：字母数字、不分大小写、不能重复，文件里没有明文', async () => {
  const file = await testPeople();
  assert.equal((await P.login(file, ' WANG1 ')).name, '王姐妹');
  assert.equal((await P.login(file, 'ｗａｎｇ１')).id, 'wang'); // 全角
  const boss = await P.login(file, 'admin1');
  assert.equal(boss.admin, true);
  assert.equal(boss.token, WRITE);
  await assert.rejects(P.login(file, 'wrong'), code('badpass'));
  await assert.rejects(P.login(file, '王姐妹'), code('passchars'));
  await assert.rejects(P.makePerson(file, boss.token, '赵', false, 'Wang1'), code('passused'));
  for (const secret of [WRITE, 'wang1', 'admin1']) assert.ok(!JSON.stringify(file).includes(secret));
});

test('换口令、删除使用者', async () => {
  let file = await testPeople();
  const boss = await P.login(file, 'admin1');
  assert.deepEqual(file.people.map((p) => p.no), [1, 2, 3]);
  file = P.put(file, await P.makePerson(file, boss.token, '王姐妹', false, 'new2', 'wang'));
  assert.equal((await P.login(file, 'new2')).no, 4); // 新口令用新编号
  await assert.rejects(P.login(file, 'wang1'), code('badpass'));
  file = P.drop(file, 'wang');
  await assert.rejects(P.login(file, 'new2'), code('badpass'));
  assert.throws(() => P.drop(file, boss.id), code('lastadmin'));
});

test('换 GitHub 密钥：大家的口令不变，被删除的人打不开新密钥', async () => {
  const before = await testPeople();
  const after = await P.changeToken(P.drop(before, 'wang'), 'next-token');
  assert.equal((await P.login(after, 'li1')).token, 'next-token');
  // 王姐妹留着旧文件和旧口令，也只能得到旧密钥
  assert.equal((await P.login(before, 'wang1')).token, WRITE);
  const old = before.people.find((p) => p.id === 'wang');
  for (const p of after.people) await assert.rejects(P.login({ ...after, people: [{ ...old, token: p.token }] }, 'wang1'));
});

test('开关：打开时可以自己创建口令，关闭后不行', async () => {
  let file = await testPeople();
  assert.throws(() => P.signupToken(file), code('signupoff'));
  file = P.setSignup(file, await P.makeSignup(WRITE));
  const person = await P.makePerson(file, await P.signupToken(file), '赵姐妹', false, 'zhao88');
  assert.equal((await P.login(P.join(file, person), 'zhao88')).token, WRITE);
  assert.throws(() => P.join(P.setSignup(file, null), person), code('signupoff')); // 填到一半时被关掉
  assert.equal((await P.changeToken(file, 'x')).signup, null);
});

test('没有输入口令：能看，不能写；只读密钥本身也写不进去', () => withGithub(async ({ reader, backend, mock }) => {
  const store = reader();
  assert.deepEqual(await store.load(), C.EMPTY);
  await assert.rejects(store.update('x', (d) => C.add(d, one('a', 'wang', '12:00', '13:00'))), code('login'));
  await assert.rejects(backend(READ).write('bookings.json', '{}', null, 'x'));
  assert.equal(mock.commits.length, 0);
}));

test('每次改动一个 commit', () => withGithub(async ({ reader, writer, mock }) => {
  const store = writer();
  await store.update('订', (d) => C.add(d, one('a', 'wang', '12:00', '13:00')));
  await store.update('取消', (d) => C.remove(d, wang, { id: 'a', date: SUN }, 'one'));
  assert.deepEqual(await reader().load(), C.EMPTY);
  assert.deepEqual(mock.commits.map((c) => c.message), ['订', '取消']);
  // 只读的人也读得到修改记录，新的在前，带时间
  const history = await reader().history(1);
  assert.deepEqual(history.map((c) => c.message), ['取消', '订']);
  assert.ok(Date.now() - new Date(history[0].at) < 60000);
  assert.deepEqual(await reader().history(2), []);
}));

test('单次和每周同时抢同一时段，只有一个成功', () => withGithub(async ({ writer, mock }) => {
  const results = await Promise.allSettled([
    writer().update('a', (d) => C.add(d, one('a', 'li', '12:00', '13:30', plus(14)))),
    writer().update('w', (d) => C.add(d, weekly('w', 'wang', '13:00', '14:00'))),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'taken');
  assert.equal(mock.commits.length, 1);
}));

test('三个人同时订不同时段，都成功', () => withGithub(async ({ reader, writer }) => {
  await Promise.all(['12:00', '13:00', '14:00'].map((t, i) => writer().update(t, (d) => C.add(d, one('n' + i, 'wang', t, C.toText(C.toMin(t) + 60))))));
  assert.deepEqual(on(await reader().load(), SUN), ['n0', 'n1', 'n2']);
}));

test('已保存但网络断了：再按一次不会订两份', () => withGithub(async ({ reader, writer, mock }) => {
  const again = () => writer().update('a', (d) => C.add(d, one('a', 'wang', '12:00', '13:00')));
  mock.control.failNextPutAfterSaving = true;
  await assert.rejects(again(), code('network'));
  await again();
  assert.equal((await reader().load()).singles.length, 1);
  assert.equal(mock.commits.length, 1);
}));

test('密钥被撤销后提示链接失效', () => withGithub(async ({ reader }) => {
  await assert.rejects(reader('revoked').loadConfig(), code('badlink'));
}));

test('每个月第一周、除了第一周', () => {
  const base = { id: 'f', owner: 'wang', creator: 'wang', title: 'f', contact: 'wang', until: null, skip: [], start: 600, end: 720 };
  const first = { ...base, from: '2027-01-03', weeks: 'first' };
  const rest = { ...base, id: 'r', from: '2027-01-10', weeks: 'notfirst' };
  assert.deepEqual(C.datesOf(first).slice(0, 4), ['2027-01-03', '2027-02-07', '2027-03-07', '2027-04-04']);
  assert.deepEqual(C.datesOf(rest).slice(0, 5), ['2027-01-10', '2027-01-17', '2027-01-24', '2027-01-31', '2027-02-14']);
  // 两种正好互补，同一时间可以都订；再订每周就会冲突
  const both = C.add(C.add(C.EMPTY, first), rest);
  assert.equal(C.eventsOn(both, '2027-02-07')[0].id, 'f');
  assert.equal(C.eventsOn(both, '2027-02-14')[0].id, 'r');
  assert.throws(() => C.add(both, { ...base, id: 'x', from: '2027-01-03' }), { code: 'taken' });
  // 五个主日的月份、平日、跨年
  assert.equal(C.firstDate('2027-01-10', 'first'), '2027-02-07');
  assert.equal(C.firstDate('2027-01-03', 'notfirst'), '2027-01-10');
  assert.equal(C.firstDate('2027-01-10'), '2027-01-10');
  assert.equal(C.firstDate('2026-12-11', 'first'), '2027-01-01');
  // 取消这次和以后：之前的留着；第一次就取消则整个拿掉
  const user = { id: 'wang' };
  const cut = C.remove(both, user, { id: 'f', date: '2027-03-07' }, 'rest');
  assert.deepEqual(C.datesOf(cut.series.find((s) => s.id === 'f')), ['2027-01-03', '2027-02-07']);
  assert.equal(C.remove(both, user, { id: 'f', date: '2027-01-03' }, 'rest').series.length, 1);
  // 不是第一周的日子，改不到它
  assert.equal(C.remove(both, user, { id: 'f', date: '2027-01-10' }, 'one'), both);
  assert.equal(C.repeatText(first), '每个月第一个主日重复');
  assert.equal(C.repeatText({ ...rest, until: '2027-03-28' }), '每周重复，每个月第一个主日除外，到3月28日');
});

test('旧安排一直保留；文件超过 1 MB 也能读写', async () => {
  const old = Array.from({ length: 9000 }, (_, n) => ({ id: 'old' + n, owner: 'wang', creator: '王姐妹', title: '敬拜组排练', contact: '王姐妹', date: C.addDays('2010-01-01', n % 5000), start: n < 5000 ? 600 : 720, end: n < 5000 ? 660 : 780 }));
  const mock = createMock({ files: { 'config.json': CONFIG, 'bookings.json': { singles: old, series: [] } } });
  await new Promise((r) => mock.server.listen(0, r));
  try {
    const connect = (token) => S.githubBackend({ owner: 'church', repo: 'hall-data', apiBase: 'http://localhost:' + mock.server.address().port, token });
    const raw = await connect(READ).read('bookings.json');
    assert.ok(Buffer.byteLength(raw.text) > 1024 * 1024);
    const store = S.createStore(connect(READ));
    store.setWriter(connect(WRITE));
    await store.update('测试', (data) => C.add(data, { id: 'new', owner: 'wang', creator: '王姐妹', title: '新的', contact: '王姐妹', date: '2030-01-06', start: 600, end: 660 }));
    const data = await store.load();
    assert.equal(data.singles.length, 9001);
    assert.equal(data.singles[0].date, '2010-01-01');
    assert.equal(data.singles.at(-1).id, 'new');
  } finally {
    mock.server.close();
  }
});
