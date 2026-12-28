// 模拟 GitHub 的文件接口，只供测试。
// 直接运行：node tests/mock-github.js，会在 8787 端口同时提供网页（已连上模拟仓库）和接口。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const Core = require('../core.js');
const People = require('../people.js');

// 以下都是只在测试里有效的假值
const READ = 'test-read';
const WRITE = 'test-write';
const KEY = 'AAAAAAAAAAAAAAAAAAAAAA';
const CONFIG = { title: '大堂使用表', titles: Core.TITLES };
const SITE = path.join(__dirname, '..');
const KEY2 = 'BBBBBBBBBBBBBBBBBBBBBA'; // 第二个地方 ?p=qingnian

function createMock({ files = {}, serveSite = false } = {}) {
  const store = new Map();
  const commits = [];
  const save = (name, b64) => store.set(name, { content: b64, sha: createHash('sha1').update(b64 + commits.length).digest('hex') });
  for (const [name, value] of Object.entries(files)) save(name, Core.textToB64(JSON.stringify(value)));
  const control = { failNextPutAfterSaving: false };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, body) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*, Authorization',
        'Access-Control-Allow-Methods': 'GET, PUT',
      });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'OPTIONS') return send(204);
    if (url.pathname === '/__commits') return send(200, commits);

    const m = /^\/repos\/church\/([\w-]+)(?:\/(?:contents\/(.+)|(commits)|git\/blobs\/(\w+)))?$/.exec(url.pathname);
    if (m) {
      const token = (req.headers.authorization || '').replace('Bearer ', '');
      if (token !== READ && token !== WRITE) return send(401, { message: 'Bad credentials' });
      if (m[3]) {
        const size = Number(url.searchParams.get('per_page'));
        const from = (Number(url.searchParams.get('page')) - 1) * size;
        return send(200, commits.filter((c) => c.repo === m[1]).reverse().slice(from, from + size).map((c) => ({ commit: { message: c.message, author: { date: c.date } } })));
      }
      if (m[4]) {
        const file = [...store.values()].find((f) => f.sha === m[4]);
        return file ? send(200, { sha: file.sha, encoding: 'base64', content: file.content }) : send(404, {});
      }
      if (!m[2]) return send(200, { private: true });
      const name = m[1] === 'hall-data' ? m[2] : m[1] + ':' + m[2];
      if (req.method === 'GET') {
        const file = store.get(name);
        if (!file) return send(404, { message: 'Not Found' });
        // 和 GitHub 一样，超过 1 MB 就不直接给内容
        const big = Buffer.from(file.content, 'base64').length > 1024 * 1024;
        return send(200, big ? { sha: file.sha, encoding: 'none', content: '' } : { ...file, encoding: 'base64' });
      }
      if (token !== WRITE) return send(403, { message: 'Resource not accessible by personal access token' });
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      const current = store.get(name);
      if (current && !body.sha) return send(422, { message: '"sha" wasn\'t supplied.' });
      if (body.sha && (!current || current.sha !== body.sha)) return send(409, { message: 'does not match' });
      commits.push({ repo: m[1], message: body.message, date: new Date().toISOString() });
      save(name, body.content);
      if (control.failNextPutAfterSaving) {
        control.failNextPutAfterSaving = false;
        return req.socket.destroy();
      }
      return send(current ? 200 : 201, {});
    }

    if (!serveSite) return send(404, {});
    const js = (config) => {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.end('window.HALL_CONFIG = ' + JSON.stringify(config));
    };
    const box = async (repo, key) => ({ owner: 'church', repo, apiBase: 'http://localhost:8787', sealed: await Core.seal(key, READ) });
    if (url.pathname === '/config.js') return js(await box('hall-data', KEY));
    if (url.pathname === '/places/qingnian.js') return js(await box('youth', KEY2));
    if (url.pathname === '/site/config.js') return js(null); // /site/ 是没有设置过的网页，会转到演示
    const name = (/^\/(?:site\/)?([\w.-]*)$/.exec(url.pathname) || [])[1];
    const file = path.join(SITE, name === '' ? 'index.html' : name || 'missing');
    if (!fs.existsSync(file)) return send(404, {});
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)];
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(fs.readFileSync(file));
  });

  return { server, commits, control };
}

// 测试用的三个人：口令 admin1、wang1、li1
async function testPeople() {
  let file = await People.create('管理者', 'admin1', WRITE);
  const { token } = await People.login(file, 'admin1');
  for (const [id, name, pass] of [['wang', '王姐妹', 'wang1'], ['li', '李弟兄', 'li1']]) {
    file = People.put(file, await People.makePerson(file, token, name, false, pass, id));
  }
  return file;
}

module.exports = { createMock, testPeople, CONFIG, READ, WRITE, KEY, KEY2 };

if (require.main === module) {
  testPeople().then((people) => {
    const at = (h) => h * 60;
    const sunday = Core.weekOf(Core.dateKey(new Date()));
    const admin = people.people.find((p) => p.admin).id;
    const bookings = {
      series: [
        { id: 'w1', owner: admin, creator: '管理者', title: '主日聚会', contact: '张牧师', from: Core.addDays(sunday, -28), until: null, skip: [], start: at(10), end: at(12) },
        { id: 'w2', owner: 'li', creator: '李弟兄', title: '祷告会', contact: '李弟兄', from: Core.addDays(sunday, -4), until: null, skip: [], start: at(19), end: at(20) },
      ],
      singles: [
        { id: 's1', owner: 'li', creator: '李弟兄', title: '培灵会', contact: '李弟兄', date: sunday, start: at(14), end: at(15.5) },
        { id: 's2', owner: 'li', creator: '李弟兄', title: '诗班', contact: '陈老师', date: Core.addDays(sunday, 7), start: at(8.5), end: at(10) },
      ],
    };
    const files = {
      'config.json': CONFIG, 'people.json': people, 'bookings.json': bookings,
      'youth:config.json': { title: '青年班教室使用表', titles: ['查经', '排练'] },
      'youth:people.json': people,
    };
    createMock({ files, serveSite: true }).server.listen(8787, () => {
      console.log('http://localhost:8787/#k=' + KEY);
      console.log('http://localhost:8787/?p=qingnian#k=' + KEY2);
    });
  });
}
