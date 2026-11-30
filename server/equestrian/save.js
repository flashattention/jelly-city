// 이퀘스트리안: 포브리지 — 구글 로그인과 서버 저장 (2026-11-30, docs/equestrian/작업지시서.md)
//   게임은 따로(Vercel) 올리고 이 서버는 로그인과 저장만 맡는다. 젤리시티 계정 · 캐릭터와 섞지 않고 구글 sub(g:...)로만 묶는다.
//   저장 내용은 게임이 쓰는 그대로의 JSON 하나(캐릭터 여러 개 포함). 서버는 꼴과 크기만 본다.
//   기기 저장과 서버 저장이 둘 다 있으면 사용자가 남길 쪽을 고르고, 고르지 않은 쪽은 보관했다가 14일 뒤 지운다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { GOOGLE_CLIENT_ID, DEV_LOGIN, verifyGoogle, readJson } from '../auth.js';

const DAY = 864e5, KEEP_DAYS = 14, TOKEN_DAYS = 30, MAX_SAVE = 1024 * 1024;
/** 게임 주소: 운영(Vercel)과 로컬 개발. 환경변수 EQ_ORIGINS(쉼표)로 더한다 */
const ORIGINS = new Set(['https://equestrian-fourbridge.vercel.app', 'http://localhost:5199', 'http://127.0.0.1:5199', ...String(process.env.EQ_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)]);

export class EqSaves {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'equestrian.json');
    this.d = { saves: {}, archive: [], users: {} };
    try { Object.assign(this.d, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { /* 처음 */ }
    // 세션 서명 비밀: 환경변수가 없으면 데이터 폴더에 한 번 만들어 둔다(서버를 다시 켜도 로그인이 풀리지 않게)
    this.secret = process.env.EQ_SECRET || '';
    if (!this.secret) {
      const f = path.join(dataDir, 'equestrian.secret');
      try { this.secret = fs.readFileSync(f, 'utf8').trim(); } catch { /* 없음 */ }
      if (!this.secret) { this.secret = crypto.randomBytes(32).toString('hex'); try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(f, this.secret, { mode: 0o600 }); } catch (e) { console.error('이퀘스트리안 비밀 저장 실패', e.message); } }
    }
    this.purge();
    setInterval(() => { this.purge(); this.flush(); }, 30000).unref();
    setInterval(() => this.purge(), DAY).unref();
  }
  flush() {
    if (!this.dirty) return; this.dirty = false;
    try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.d)); fs.renameSync(this.file + '.tmp', this.file); }
    catch (e) { console.error('이퀘스트리안 저장 실패', e.message); }
  }
  /** 보관한 지 14일이 지난 것을 지운다 */
  purge() {
    const before = this.d.archive.length, cut = Date.now() - KEEP_DAYS * DAY;
    this.d.archive = this.d.archive.filter((a) => a.at > cut);
    if (this.d.archive.length !== before) this.dirty = true;
  }
  // ── 세션 토큰: sub.만료.서명 ──
  sign(sub) { const exp = Date.now() + TOKEN_DAYS * DAY, body = `${Buffer.from(sub).toString('base64url')}.${exp}`; return `${body}.${crypto.createHmac('sha256', this.secret).update(body).digest('base64url')}`; }
  read(tok) {
    if (typeof tok !== 'string' || tok.length > 400) return null;
    const [s, exp, mac] = tok.split('.');
    if (!s || !exp || !mac) return null;
    const want = crypto.createHmac('sha256', this.secret).update(`${s}.${exp}`).digest('base64url');
    if (want.length !== mac.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(mac))) return null;
    if (Number(exp) < Date.now()) return null;
    return Buffer.from(s, 'base64url').toString('utf8');
  }
  meta(sub) { const r = this.d.saves[sub]; return r ? { at: r.at, size: r.size } : null; }
  get(sub) { return this.d.saves[sub] || null; }
  put(sub, save) {
    const text = JSON.stringify(save);
    if (text.length > MAX_SAVE) throw Object.assign(new Error('저장 내용이 너무 커요'), { status: 413 });
    this.d.saves[sub] = { save, at: Date.now(), size: text.length }; this.dirty = true;
    return this.d.saves[sub].at;
  }
  archive(sub, save, from) { if (save) { this.d.archive.push({ sub, save, from, at: Date.now() }); this.dirty = true; } }
}

/** 게임 주소에서 온 요청이면 그 주소를 허락한다(쿠키는 쓰지 않고 Authorization 헤더로만) */
function cors(req, res) {
  const o = req.headers.origin || '';
  if (ORIGINS.has(o)) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '600');
}
// 꼴 검사: 게임 저장의 뼈대(주인공 이름·외모, 말 한 마리 이상)가 있어야 받는다
const okSave = (v) => v && typeof v === 'object' && !Array.isArray(v) && v.player && typeof v.player === 'object' && typeof v.player.name === 'string' && v.player.look && typeof v.player.look === 'object' && Array.isArray(v.horses) && v.horses.length > 0;

/** /api/eq/... 처리 */
export async function eqApi(req, res, url, S, json) {
  cors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const p = url.pathname;
  if (p === '/api/eq/info') return json(res, 200, { googleClientId: GOOGLE_CLIENT_ID, devLogin: DEV_LOGIN });
  if (p === '/api/eq/login' && req.method === 'POST') {
    const b = await readJson(req);
    let info;
    try {
      if (GOOGLE_CLIENT_ID) info = await verifyGoogle(b.credential);
      else if (DEV_LOGIN) { const name = String(b.name || '').trim().slice(0, 24); if (!name) throw new Error('이름을 적어 주세요'); info = { sub: `dev:${name}`, name, email: '' }; }
      else throw new Error('로그인할 수 없어요');
    } catch (e) { return json(res, 401, { error: e.message }); }
    S.d.users[info.sub] = { name: info.name, last: Date.now() }; S.dirty = true;
    return json(res, 200, { token: S.sign(info.sub), user: { name: info.name }, saved: S.meta(info.sub) });
  }
  const sub = S.read((req.headers.authorization || '').replace(/^Bearer /, ''));
  if (!sub) return json(res, 401, { error: '다시 로그인해 주세요' });
  if (p === '/api/eq/me') return json(res, 200, { user: { name: S.d.users[sub]?.name || '' }, saved: S.meta(sub) });
  if (p === '/api/eq/save' && req.method === 'GET') { const r = S.get(sub); return json(res, 200, r ? { save: r.save, at: r.at } : { save: null }); }
  if (p === '/api/eq/save' && (req.method === 'PUT' || req.method === 'POST')) {
    let b; try { b = await readJson(req, MAX_SAVE + 4096); } catch (e) { return json(res, e.status || 400, { error: '저장 내용을 읽을 수 없어요' }); }
    if (!okSave(b.save)) return json(res, 400, { error: '저장 내용이 올바르지 않아요' });
    try { return json(res, 200, { at: S.put(sub, b.save) }); } catch (e) { return json(res, e.status || 400, { error: e.message }); }
  }
  // 연동(M4·M5): 둘 다 있으면 남길 쪽을 고른다. 고르지 않은 쪽은 보관했다가 14일 뒤 지운다
  if (p === '/api/eq/link' && req.method === 'POST') {
    let b; try { b = await readJson(req, MAX_SAVE + 4096); } catch (e) { return json(res, e.status || 400, { error: '저장 내용을 읽을 수 없어요' }); }
    const keep = b.keep === 'server' ? 'server' : 'device', dev = okSave(b.device) ? b.device : null, cur = S.get(sub);
    if (keep === 'device') {
      if (!dev) return json(res, 400, { error: '기기 저장 내용이 없어요' });
      S.archive(sub, cur?.save, 'server');
      try { return json(res, 200, { at: S.put(sub, dev), save: dev }); } catch (e) { return json(res, e.status || 400, { error: e.message }); }
    }
    if (!cur) return json(res, 404, { error: '서버에 저장된 내용이 없어요' });
    S.archive(sub, dev, 'device');
    return json(res, 200, { at: cur.at, save: cur.save });
  }
  return json(res, 404, { error: 'not found' });
}
