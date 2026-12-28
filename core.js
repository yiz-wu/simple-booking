// 时间计算、预订规则、密钥加解密。不碰页面，也不碰网络，方便单独测试。
(function (root) {
  'use strict';

  const DAY = 24 * 60; // 一天 24 小时都可以订
  const STEP = 5; // 滚轮上分钟的间隔。想精确到每一分钟，就改成 1

  class HallError extends Error {
    constructor(code, detail) {
      super(code);
      this.code = code;
      this.detail = detail;
    }
  }

  // ---------- 时间 ----------
  const pad = (n) => String(n).padStart(2, '0');

  function toMin(text) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(text).trim());
    if (!m || Number(m[1]) > 24 || Number(m[2]) > 59) throw new HallError('config', '时间写法不对：' + text);
    return Number(m[1]) * 60 + Number(m[2]);
  }
  const toText = (min) => pad(Math.floor(min / 60)) + ':' + pad(min % 60);
  const range = (a, b) => toText(a) + '–' + toText(b);

  function lengthText(min) {
    const hours = Math.floor(min / 60);
    return [hours && hours + ' 小时', min % 60 && (min % 60) + ' 分钟'].filter(Boolean).join(' ');
  }

  const dateKey = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  function fromKey(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  function addDays(key, n) {
    const d = fromKey(key);
    d.setDate(d.getDate() + n);
    return dateKey(d);
  }
  const DAY_NAMES = ['主日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const dayOf = (key) => fromKey(key).getDay();
  const dayName = (key) => DAY_NAMES[dayOf(key)];
  function dayText(key) {
    const d = fromKey(key);
    return d.getMonth() + 1 + '月' + d.getDate() + '日';
  }
  // 一周从周一到主日，用这一周的主日日期来代表
  const weekOf = (key) => addDays(key, (7 - dayOf(key)) % 7);

  // ---------- 设置 ----------
  const TITLES = ['敬拜组排练', '祷告会', '主日聚会', '培灵会', '诗班'];
  function parseConfig(raw) {
    const titles = (raw.titles || TITLES).map((t) => String(t).trim()).filter(Boolean);
    return { title: raw.title || '大堂使用表', titles };
  }

  // ---------- 安排 ----------
  // 全部数据：{ singles: [...], series: [...] }
  //   单次：{ id, owner, creator, title, contact, date, start, end }
  //   重复：{ id, owner, creator, title, contact, from, until, weeks, skip, start, end }，until 为 null 表示一直重复
  //     weeks 没有：每周；'first'：只在每个月第一周；'notfirst'：每周，除了第一周
  //     “第一周”指当月第一个主日（或第一个周一、周二……），也就是 1 日到 7 日之间的那一天
  //   owner 是创建者的编号，creator 是创建者的名字
  const EMPTY = { singles: [], series: [] };
  const HORIZON = 104; // 一直重复的安排，往后检查两年
  const KEEP_DAYS = 90; // 太久以前的安排从文件里清掉，commit 历史里仍然找得到

  const overlaps = (a, b) => a.start < b.end && b.start < a.end;
  const byStart = (a, b) => a.start - b.start || a.end - b.end;
  const inWeeks = (weeks, date) => !weeks || (fromKey(date).getDate() <= 7) === (weeks === 'first');
  const runsOn = (s, date) => dayOf(s.from) === dayOf(date) && date >= s.from && (!s.until || date <= s.until)
    && inWeeks(s.weeks, date) && !s.skip.includes(date);

  // 从 date 起，同一个星期几里第一个符合的日子
  function firstDate(date, weeks) {
    while (!inWeeks(weeks, date)) date = addDays(date, 7);
    return date;
  }
  function repeatText(s) {
    const first = '每个月第一个' + dayName(s.from);
    const text = s.weeks === 'first' ? first + '重复' : s.weeks === 'notfirst' ? '每周重复，' + first + '除外' : '每周重复';
    return text + (s.until ? '，到' + dayText(s.until) : '');
  }

  function eventsOn(data, date) {
    return data.singles.filter((e) => e.date === date)
      .concat(data.series.filter((s) => runsOn(s, date)).map((s) => Object.assign({ date, weekly: true }, s)))
      .sort(byStart);
  }

  function freeGaps(data, date) {
    const gaps = [];
    let cursor = 0;
    for (const e of eventsOn(data, date)) {
      if (e.start > cursor) gaps.push({ start: cursor, end: e.start });
      cursor = Math.max(cursor, e.end);
    }
    if (cursor < DAY) gaps.push({ start: cursor, end: DAY });
    return gaps;
  }

  // 某一天从早到晚：有安排的和空闲的。空闲的没有 event
  function dayRows(data, date) {
    return eventsOn(data, date).map((event) => ({ start: event.start, end: event.end, event }))
      .concat(freeGaps(data, date)).sort(byStart);
  }

  // 从 from 到 to 之间，有安排的平日（周一到周六）
  function busyWeekdays(data, from, to) {
    const out = [];
    for (let d = from; d <= to; d = addDays(d, 1)) if (dayOf(d) !== 0 && eventsOn(data, d).length) out.push(d);
    return out;
  }

  function datesOf(item) {
    if (item.date) return [item.date];
    const out = [];
    for (let n = 0, d = item.from; n < HORIZON && (!item.until || d <= item.until); n++, d = addDays(d, 7)) {
      if (inWeeks(item.weeks, d) && !item.skip.includes(d)) out.push(d);
    }
    return out;
  }

  // 和已有安排冲突的日子：[{ date, event }]
  function clashes(data, item) {
    const out = [];
    for (const date of datesOf(item)) {
      const event = eventsOn(data, date).find((e) => e.id !== item.id && overlaps(e, item));
      if (event) out.push({ date, event });
    }
    return out;
  }

  // 当天只能从现在开始订；过去的日子不能订
  function earliestStart(key, now) {
    const today = dateKey(now);
    if (key > today) return 0;
    if (key < today) return Infinity;
    return Math.floor((now.getHours() * 60 + now.getMinutes()) / STEP) * STEP;
  }

  // ---------- 改动 ----------
  // 都可以安全重复：网络断了再按一次，不会订成两份。
  const canEdit = (user, item) => Boolean(user && (user.admin || item.owner === user.id));
  const has = (data, id) => data.singles.some((e) => e.id === id) || data.series.some((s) => s.id === id);

  function add(data, item) {
    if (has(data, item.id)) return data;
    if (!item.title || !item.contact) throw new HallError('blank');
    if (!(item.start >= 0 && item.end <= DAY && item.start < item.end)) throw new HallError('closed');
    const hit = clashes(data, item)[0];
    if (hit) throw new HallError('taken', hit);
    return item.date
      ? { singles: data.singles.concat(item), series: data.series }
      : { singles: data.singles, series: data.series.concat(item) };
  }

  // target：{ id, date }。scope：'one' 只这一次，'rest' 从这一天起全部
  function remove(data, user, target, scope) {
    const single = data.singles.find((e) => e.id === target.id);
    const series = data.series.find((s) => s.id === target.id);
    const item = single || series;
    if (!item || (series && !runsOn(series, target.date))) return data;
    if (!canEdit(user, item)) throw new HallError('notyours');
    if (single) return { singles: data.singles.filter((e) => e !== single), series: data.series };
    let left;
    if (scope === 'one') left = Object.assign({}, series, { skip: series.skip.concat(target.date).sort() });
    else left = Object.assign({}, series, { until: addDays(target.date, -7) });
    const others = data.series.filter((s) => s !== series);
    return { singles: data.singles, series: datesOf(left).length ? others.concat(left) : others };
  }

  // 改动 = 拿掉旧的，放进新的（新的有新 id），一次写入
  function edit(data, user, target, scope, item) {
    if (has(data, item.id)) return data;
    const without = remove(data, user, target, scope);
    if (without === data) throw new HallError('gone');
    return add(without, item);
  }

  function prune(data, today) {
    const limit = addDays(today, -KEEP_DAYS);
    const byDate = (a, b) => (a.date + a.start < b.date + b.start ? -1 : 1);
    return {
      singles: data.singles.filter((e) => e.date >= limit).sort(byDate),
      series: data.series.filter((s) => !s.until || s.until >= limit),
    };
  }

  // ---------- 编码与加密 ----------
  function bytesToB64(bytes) {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
  }
  const b64ToBytes = (b64) => Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0));
  const textToB64 = (text) => bytesToB64(new TextEncoder().encode(text));
  const b64ToText = (b64) => new TextDecoder().decode(b64ToBytes(b64));
  const toUrl = (b64) => b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const fromUrl = (s) => s.replace(/-/g, '+').replace(/_/g, '/');

  function randomId(bytes) {
    return toUrl(bytesToB64(crypto.getRandomValues(new Uint8Array(bytes))));
  }
  const newKey = () => randomId(16); // 随机 128 位

  // key 可以是 newKey() 产生的字串，也可以是已经算好的 CryptoKey
  const toKey = (key) => (typeof key === 'string'
    ? crypto.subtle.importKey('raw', b64ToBytes(fromUrl(key)), 'AES-GCM', false, ['encrypt', 'decrypt']) : key);

  // 口令比随机钥匙短，所以要多算很多遍，让猜口令变慢
  async function passKey(pass, salt) {
    const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: b64ToBytes(salt), iterations: 300000 },
      raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  const newSalt = () => bytesToB64(crypto.getRandomValues(new Uint8Array(16)));

  async function seal(key, text) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await toKey(key), new TextEncoder().encode(text));
    return { iv: bytesToB64(iv), data: bytesToB64(new Uint8Array(data)) };
  }

  async function unseal(key, sealed) {
    try {
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(sealed.iv) }, await toKey(key), b64ToBytes(sealed.data));
      return new TextDecoder().decode(plain);
    } catch (e) {
      throw new HallError('badlink');
    }
  }

  const api = {
    DAY, STEP, EMPTY, TITLES, HallError, toMin, toText, range, lengthText, dateKey, addDays, dayName, dayText, weekOf,
    parseConfig, eventsOn, dayRows, freeGaps, busyWeekdays, datesOf, clashes, earliestStart, firstDate, repeatText,
    canEdit, add, remove, edit, prune, bytesToB64, b64ToBytes, textToB64, b64ToText, randomId, newKey, newSalt, passKey, seal, unseal,
  };
  root.HallCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
