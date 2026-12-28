// 使用者和口令。
// people.json：{ salt, signup, nextNo, people: [{ id, no, name, admin, pub, priv, token }] }
// no 是口令编号，每个新口令一个新号，修改记录里用它代替口令本身。
// 每个人有一对钥匙：私钥用自己的口令锁住，GitHub 写入密钥用每个人的公钥各锁一份。
// 所以更换写入密钥时不需要知道大家的口令，被删除的人也打不开新的密钥。
// signup 存在时，表示管理者允许大家自己创建口令。
(function (root) {
  'use strict';
  const C = root.HallCore || require('./core.js');
  const { HallError } = C;
  const RSA = { name: 'RSA-OAEP', hash: 'SHA-256' };

  // 字母和数字，不分大小写；全角字也认
  function clean(pass) {
    const text = String(pass).normalize('NFKC').replace(/\s/g, '').toLowerCase();
    if (!/^[a-z0-9]+$/.test(text)) throw new HallError('passchars');
    return text;
  }

  async function lockToken(pub, token) {
    const key = await crypto.subtle.importKey('spki', C.b64ToBytes(pub), RSA, false, ['encrypt']);
    return C.bytesToB64(new Uint8Array(await crypto.subtle.encrypt(RSA, key, new TextEncoder().encode(token))));
  }

  // 用口令找到是哪个人，返回 { person, priv }
  async function open(people, key) {
    for (const person of people) {
      try {
        return { person, priv: await C.unseal(key, person.priv) };
      } catch (e) { /* 不是这个人 */ }
    }
    return null;
  }

  async function login(file, pass) {
    const found = await open(file.people, await C.passKey(clean(pass), file.salt));
    if (!found) throw new HallError('badpass');
    const { person, priv } = found;
    const key = await crypto.subtle.importKey('pkcs8', C.b64ToBytes(priv), RSA, false, ['decrypt']);
    const token = new TextDecoder().decode(await crypto.subtle.decrypt(RSA, key, C.b64ToBytes(person.token)));
    return { id: person.id, no: person.no, name: person.name, admin: person.admin, token };
  }

  // 做一条新记录；口令已经有人用时报错。给了 id 就是替这个人换口令
  async function makePerson(file, token, name, admin, pass, id) {
    const key = await C.passKey(clean(pass), file.salt);
    if (await open(file.people.filter((p) => p.id !== id), key)) throw new HallError('passused');
    const pair = await crypto.subtle.generateKey(Object.assign({ modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, RSA), true, ['encrypt', 'decrypt']);
    const text = async (format, k) => C.bytesToB64(new Uint8Array(await crypto.subtle.exportKey(format, k)));
    const pub = await text('spki', pair.publicKey);
    return { id: id || C.randomId(6), name, admin, pub, priv: await C.seal(key, await text('pkcs8', pair.privateKey)), token: await lockToken(pub, token) };
  }

  async function create(adminName, adminPass, token) {
    const file = { salt: C.newSalt(), signup: null, nextNo: 1, people: [] };
    return put(file, await makePerson(file, token, adminName, true, adminPass));
  }

  // 换写入密钥，给每个人重新锁一份。顺便关掉自己创建口令，免得新密钥又公开
  async function changeToken(file, token) {
    const people = await Promise.all(file.people.map(async (p) => Object.assign({}, p, { token: await lockToken(p.pub, token) })));
    return Object.assign({}, file, { signup: null, people });
  }

  // 新增，或替换同一个 id 的记录。编号在这里给，两个人同时创建也不会重号
  function put(file, person) {
    const no = file.nextNo || 1;
    return Object.assign({}, file, { nextNo: no + 1, people: file.people.filter((p) => p.id !== person.id).concat(Object.assign({ no }, person)) });
  }
  function drop(file, id) {
    const people = file.people.filter((p) => p.id !== id);
    if (!people.some((p) => p.admin)) throw new HallError('lastadmin');
    return Object.assign({}, file, { people });
  }

  // 开关。打开时，有群链接的人都拿得到写入密钥，这是“不用口令就能创建”必然的代价
  async function makeSignup(token) {
    const key = C.newKey();
    return { key, token: await C.seal(key, token) };
  }
  const setSignup = (file, signup) => Object.assign({}, file, { signup });
  function signupToken(file) {
    if (!file.signup) throw new HallError('signupoff');
    return C.unseal(file.signup.key, file.signup.token);
  }
  function join(file, person) {
    if (!file.signup) throw new HallError('signupoff');
    return put(file, person);
  }

  const api = { clean, login, makePerson, create, changeToken, put, drop, makeSignup, setSignup, signupToken, join };
  root.HallPeople = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
