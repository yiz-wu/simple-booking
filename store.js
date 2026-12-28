// 读写数据。GitHub 仓库里有三个文件，每次改动一个 commit：
//   config.json 标题和常用事件，bookings.json 全部安排，people.json 使用者和加密的口令
(function (root) {
  'use strict';
  const Core = root.HallCore || require('./core.js');
  const { HallError } = Core;

  // 后端有三个动作：read(path)、write(path, text, sha, message) 和 history(page)。
  // write 时如果文件已经被别人改过，抛出 'stale'。

  const PAGE = 30; // 修改记录每次读几条

  function githubBackend({ owner, repo, token, apiBase }) {
    const base = (apiBase || 'https://api.github.com') + '/repos/' + owner + '/' + repo + '/';

    async function call(path, options) {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 15000);
      let res;
      try {
        res = await fetch(base + path, Object.assign({
          cache: 'no-store',
          signal: abort.signal,
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: 'Bearer ' + token,
            'X-GitHub-Api-Version': '2022-11-28',
          },
        }, options));
        const body = await res.json().catch(() => ({}));
        return { status: res.status, body };
      } catch (e) {
        throw new HallError('network');
      } finally {
        clearTimeout(timer);
      }
    }

    function fail(status) {
      if (status === 401) throw new HallError('badlink');
      if (status === 403 || status === 429) throw new HallError('busy');
      throw new HallError('network', 'HTTP ' + status);
    }

    return {
      async read(path) {
        const { status, body } = await call('contents/' + path);
        if (status === 404) return null;
        if (status !== 200) fail(status);
        if (body.encoding !== 'none') return { sha: body.sha, text: Core.b64ToText(body.content) };
        // 超过 1 MB 的文件，GitHub 只给编号，内容要另外读
        const big = await call('git/blobs/' + body.sha);
        if (big.status !== 200) fail(big.status);
        return { sha: body.sha, text: Core.b64ToText(big.body.content) };
      },
      async write(path, text, sha, message) {
        const payload = { message, content: Core.textToB64(text) };
        if (sha) payload.sha = sha;
        const { status } = await call('contents/' + path, { method: 'PUT', body: JSON.stringify(payload) });
        if (status === 200 || status === 201) return;
        // 409：别人刚改过；422：我们以为文件不存在，但别人刚建好
        if (status === 409 || status === 422) throw new HallError('stale');
        fail(status);
      },
      // 修改记录就是 commit 历史，时间由 GitHub 记下。新的在前
      async history(page) {
        const { status, body } = await call('commits?per_page=' + PAGE + '&page=' + page);
        if (status !== 200) fail(status);
        return body.map((c) => ({ at: c.commit.author.date, message: c.commit.message }));
      },
    };
  }

  // 演示：数据只存在这台设备上
  function localBackend(storage, seed) {
    const name = (path) => 'hall-demo5:' + path;
    const log = () => JSON.parse(storage.getItem(name('log')) || '[]');
    return {
      async read(path) {
        const saved = storage.getItem(name(path));
        if (saved) return JSON.parse(saved);
        return seed[path] ? { sha: '0', text: JSON.stringify(seed[path]) } : null;
      },
      async write(path, text, sha, message) {
        const now = await this.read(path);
        if ((now ? now.sha : null) !== (sha || null)) throw new HallError('stale');
        storage.setItem(name(path), JSON.stringify({ sha: String(Number(sha || 0) + 1), text }));
        storage.setItem(name('log'), JSON.stringify([{ at: new Date().toISOString(), message }].concat(log()).slice(0, 200)));
      },
      history: async (page) => log().slice((page - 1) * PAGE, page * PAGE),
    };
  }

  // reader 只能读；writer 要等输入口令之后才有
  function createStore(reader) {
    let writer = null;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));

    async function readJson(path, missing) {
      const found = await (writer || reader).read(path);
      return found ? { sha: found.sha, value: JSON.parse(found.text) } : { sha: null, value: missing };
    }

    // 读最新 → 检查规则 → 写入。中间有人改过就重新来一遍，所以不会互相覆盖。
    async function update(path, missing, message, apply) {
      if (!writer) throw new HallError('login');
      for (let attempt = 0; attempt < 6; attempt++) {
        const { sha, value } = await readJson(path, missing);
        const next = apply(value);
        if (next === value) return value;
        try {
          await writer.write(path, JSON.stringify(next, null, 2) + '\n', sha, message);
          return next;
        } catch (e) {
          if (e.code !== 'stale') throw e;
          await wait(150 + Math.random() * 350 * (attempt + 1));
        }
      }
      throw new HallError('busy');
    }

    return {
      setWriter(backend) { writer = backend; },
      async loadConfig() {
        const { value } = await readJson('config.json', null);
        if (!value) throw new HallError('badlink');
        return Core.parseConfig(value);
      },
      load: async () => (await readJson('bookings.json', Core.EMPTY)).value,
      update: (message, apply) => update('bookings.json', Core.EMPTY, message, (data) => {
        const next = apply(data);
        return next === data ? data : Core.tidy(next);
      }),
      history: (page) => (writer || reader).history(page),
      loadPeople: async () => (await readJson('people.json', null)).value,
      updatePeople: (message, apply) => update('people.json', null, message, apply),
    };
  }

  const api = { PAGE, githubBackend, localBackend, createStore };
  root.HallStore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
