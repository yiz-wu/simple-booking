// 分享到微信：把时间表变成文字或图片，并放进剪贴板。
(function (root) {
  'use strict';
  const C = root.HallCore || require('./core.js');

  // 两个主日总会列出；平日只列有安排的
  function model(config, data, sundays, weekdaysFrom, now) {
    const last = sundays[sundays.length - 1];
    const dates = C.busyWeekdays(data, weekdaysFrom, last).concat(sundays).sort();
    return {
      title: config.title,
      days: dates.map((date) => ({
        name: C.dayText(date) + ' ' + C.dayName(date),
        rows: sundays.includes(date) ? C.dayRows(config, data, date) : C.eventsOn(data, date).map((event) => ({ start: event.start, end: event.end, event })),
      })),
      updated: C.dayText(C.dateKey(now)) + ' ' + C.toText(now.getHours() * 60 + now.getMinutes()),
    };
  }

  function text(m, news, link) {
    const lines = ['【' + m.title + '】'];
    if (news) lines.push(news);
    for (const day of m.days) {
      lines.push('', day.name);
      const used = day.rows.filter((r) => r.event);
      for (const r of used) lines.push(C.range(r.start, r.end) + ' ' + r.event.title + '（' + r.event.contact + '）');
      if (!used.length) lines.push('全天空闲');
    }
    lines.push('', '其他时间空闲', '更新：' + m.updated);
    if (link) lines.push(link);
    return lines.join('\n');
  }

  function picture(m, news) {
    const W = 900, PAD = 40, ROW = 72, GAP = 8, INK = '#1d2a2e', SOFT = '#55666c';
    const family = '"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    // 改动那句话可能很长：换行，不缩小
    ctx.font = 'bold 34px ' + family;
    const newsLines = [];
    for (const ch of news || '') {
      const line = newsLines[newsLines.length - 1];
      if (line != null && ctx.measureText(line + ch).width <= W - 2 * PAD) newsLines[newsLines.length - 1] = line + ch;
      else newsLines.push(ch);
    }
    const height = 110 + newsLines.length * 50 + m.days.reduce((sum, d) => sum + 84 + d.rows.length * (ROW + GAP), 0) + 100;
    canvas.width = W;
    canvas.height = height;

    // 放不下就缩小字号，不截断
    function write(str, x, y, color, bold, max, right) {
      let size = 34;
      do {
        ctx.font = (bold ? 'bold ' : '') + size + 'px ' + family;
        size -= 2;
      } while (ctx.measureText(str).width > max && size > 16);
      ctx.fillStyle = color;
      ctx.textAlign = right ? 'right' : 'left';
      ctx.fillText(str, x, y);
    }

    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, height);
    let y = 60;
    write(m.title, PAD, y, INK, true, W - 2 * PAD);
    for (const line of newsLines) {
      y += 50;
      write(line, PAD, y, '#0b5c4a', true, W - 2 * PAD);
    }
    y += 50;
    for (const day of m.days) {
      write(day.name, PAD, y + 44, INK, true, W - 2 * PAD);
      y += 84;
      for (const r of day.rows) {
        const mid = y + ROW / 2 + 2;
        if (r.event) {
          ctx.fillStyle = '#e4edea';
          ctx.fillRect(PAD, y, W - 2 * PAD, ROW);
          write(r.event.title, PAD + 260, mid, INK, true, 330);
          write(r.event.contact, W - PAD - 20, mid, INK, false, 190, true);
        } else {
          ctx.strokeStyle = '#ccd6d6';
          ctx.lineWidth = 2;
          ctx.strokeRect(PAD + 1, y + 1, W - 2 * PAD - 2, ROW - 2);
          write('空闲', PAD + 260, mid, SOFT, false, 330);
        }
        write(C.range(r.start, r.end), PAD + 20, mid, r.event ? INK : SOFT, false, 225);
        y += ROW + GAP;
      }
    }
    write('没有写到的时间都空闲。更新：' + m.updated, PAD, y + 50, SOFT, false, W - 2 * PAD);
    return canvas;
  }

  // 返回是否复制成功。都必须在手指按下按钮时直接调用，否则手机不允许。
  async function copyText(str) {
    try {
      await navigator.clipboard.writeText(str);
      return true;
    } catch (e) {
      const area = document.createElement('textarea');
      area.value = str;
      area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
      document.body.append(area);
      area.select();
      area.setSelectionRange(0, str.length);
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { /* 不支持 */ }
      area.remove();
      return ok;
    }
  }

  async function copyPicture(canvas) {
    try {
      const blob = new Promise((done) => canvas.toBlob(done, 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return true;
    } catch (e) {
      return false;
    }
  }

  const api = { model, text, picture, copyText, copyPicture };
  root.HallShare = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
