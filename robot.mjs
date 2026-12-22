/* Daily price robot. Reads every shop in ./stores, then writes for the app:
     data/prices/latest.json   today's prices of every shop
     data/hist/YYYY-MM.json    every change this month (first sighting in a month = that day's state)
     data/hist/index.json      which months exist, first day of the history
     data/status.json          what happened on the last run
     data/prices/img.json      a picture address for every listing, read by the app only for goods the base does not have
     data/promo/YYYY.json      every discount of the year: the permanent memory the Analiz page reads
   A shop that fails, or returns far fewer items than last time, keeps yesterday's list and records
   no changes, so a broken page never looks like every product went off sale.
     data/quality.json         how complete every shop was, day by day
   The schedule starts the robot several times a day with --missing: the first run reads every shop, the later ones
   only the shops that failed, and a run with nothing left to do ends without a change.
   Usage: node robot.mjs [--missing] [--only araz,bazar] [--data path/to/data] [--day YYYY-MM-DD] [--dry] */
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {packGrams, isSweetName} from './robot-lib.mjs';
import {freshItems, packPics} from './robot-new.mjs';
import {buildPromo, dayNo} from './robot-promo.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : null; };
const DATA = opt('data') || join(HERE, 'data');
const ONLY = opt('only') ? new Set(opt('only').split(',')) : null;
const DRY = args.includes('--dry');
const MISSING = args.includes('--missing');
const STALE_DAYS = 14;          // a shop whose prices have not moved for so long is marked as old
const TIME_LIMIT = 30 * 60e3;   // per shop

const readJson = async (p, fallback) => { try { return JSON.parse(await readFile(p, 'utf8')); } catch (e) { return fallback; } };
const writeJson = async (p, v) => { if (DRY) return; await mkdir(dirname(p), {recursive: true}); await writeFile(p, JSON.stringify(v)); };
/* the shops' calendar day, in Baku */
const bakuDay = opt('day') || new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Baku', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date());
const [Y, M, D] = bakuDay.split('-').map(Number);
const dayOfIso = iso => iso ? new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Baku', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(iso)) : null;
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const monthKey = bakuDay.slice(0, 7);

async function loadStores(){
  const {STORES} = await import(process.env.STORES_FILE || join(HERE, 'robot-shops.mjs'));
  return STORES.filter(s => !s.disabled && (!ONLY || ONLY.has(s.id))).sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
}
const withTimeout = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(what + ': vaxt bitdi')), ms); })]).finally(() => clearTimeout(t)); };

/* Until 22 Dec 2026 the regular price of some packed goods in Wolt shops was written per kilo ("Monamo 85 q": 41.06 instead
   of 3.49), which looked like a 95% discount. The real one is that price times the pack weight. Safe to run every day. */
const perPack = (name, r, s) => { const g = packGrams(name); if (!g || g >= 1000 || r == null || s == null || s / r >= 0.3) return null; const v = Math.round(r * g / 10) / 100; return v > s ? v : null; };
function repairHist(H, wolt){
  let n = 0;
  for (const e of H.ev) if (wolt.has(e[1])) { const v = perPack(H.names[e[1] + ':' + e[2]] || '', e[3], e[4]); if (v) { e[3] = v; n++; } }
  return n;
}
function repairItems(items){
  for (const it of Object.values(items)) { const g = packGrams(it[0]); if (it[3] !== 'kq' || !g || g >= 1000) continue; it[3] = 'ed'; const v = perPack(it[0], it[1], it[2]); if (v) it[1] = v; }
}
/* the last day a shop's price of a product it already had became another one, from the history */
async function lastMove(sid, months, first){
  const seen = new Map(); let day = first;
  for (const m of months) for (const [d, st, id, r, s] of (await readJson(join(DATA, 'hist', m + '.json'), {ev: []})).ev) {
    if (st !== sid) continue;
    const was = seen.get(id);
    if (was && r != null && was[0] != null && (was[0] !== r || was[1] !== s)) { const x = m + '-' + String(d).padStart(2, '0'); if (x > day) day = x; }
    seen.set(id, [r, s]);
  }
  return day;
}

async function main(){
  const prev = await readJson(join(DATA, 'prices', 'latest.json'), {v: 1, stores: {}, items: {}});
  const latest = {v: 1, at: new Date().toISOString(), stores: {...(prev.stores || {})}, items: {...(prev.items || {})}};
  const oldStatus = await readJson(join(DATA, 'status.json'), {});
  let stores = await loadStores();
  /* a visit in the night does not count: the shops change their prices in the morning */
  const bakuHour = iso => new Date(Date.parse(iso) + 4 * 36e5).getUTCHours();
  if (MISSING) stores = stores.filter(st => { const m = latest.stores[st.id]; return !(m && m.ok && dayOfIso(m.at) === bakuDay && bakuHour(m.at) >= 6); });
  if (!stores.length) { console.log('bu gün bütün mağazalar oxunub'); return; }
  const months = (await readJson(join(DATA, 'hist', 'index.json'), {months: [], first: bakuDay}));
  const wolt = new Set(Object.entries(latest.stores).filter(([, m]) => m.via === 'Wolt').map(([id]) => id));
  for (const sid of wolt) if (latest.items[sid]) repairItems(latest.items[sid]);
  for (const m of months.months) if (m !== monthKey) {
    const p = join(DATA, 'hist', m + '.json'), O = await readJson(p, null);
    if (O && repairHist(O, wolt)) await writeJson(p, O);
  }
  const report = new Map(), pics = new Map();
  for (const st of stores) {
    const t0 = Date.now();
    const before = Object.keys((prev.items || {})[st.id] || {}).length;
    try {
      const old = (prev.stores || {})[st.id] || {};
      const list = await withTimeout(st.collect({prefer: old.venue, log: (...a) => console.log(`[${st.id}]`, ...a)}), TIME_LIMIT, st.id);
      const items = {};
      /* pictures go to a file of their own: in this one they would make it four times larger */
      for (const it of list) if (it && it.id && it.r != null && isSweetName(it.name)) items[it.id] = [it.name, it.r, it.s ?? null, it.unit || '', '', it.code || ''];
      const n = Object.keys(items).length;
      if (!n || (before > 40 && n < before * 0.6)) throw new Error(`az məhsul: ${n} (əvvəl ${before})`);
      const was = (prev.items || {})[st.id] || {};
      const moved = Object.keys(items).some(id => was[id] && (was[id][1] !== items[id][1] || was[id][2] !== items[id][2]));
      const changed = moved ? bakuDay : old.changed || (Object.keys(was).length ? await lastMove(st.id, months.months, months.first) : bakuDay);
      const stale = daysBetween(changed, bakuDay) >= STALE_DAYS;
      latest.items[st.id] = items;
      pics.set(st.id, new Map(list.filter(it => it && items[it.id] && /^https:\/\//.test(it.img || '')).map(it => [String(it.id), it.img])));
      latest.stores[st.id] = {name: st.name, via: st.via || null, ok: true, n, total: list.total || null, venue: list.venue || null, changed, stale,
        at: new Date().toISOString(), err: null, secs: Math.round((Date.now() - t0) / 1000)};
      const full = list.total ? ` (saytda ${list.total})` : '';
      report.set(st.id, `${st.id}: ${n} məhsul${full}, ${Math.round((Date.now() - t0) / 1000)} san${stale ? `, KÖHNƏ: qiymətlər ${changed} tarixindən dəyişməyib` : ''}`);
    } catch (e) {
      latest.stores[st.id] = {...(prev.stores || {})[st.id], name: st.name, via: st.via || null, ok: false, err: String(e && e.message || e).slice(0, 300), tried: new Date().toISOString()};
      report.set(st.id, `${st.id}: XƏTA ${e && e.message}`);
      console.error(st.id, e);
    }
  }

  /* this month's history: today's state of every item whose price differs from its last entry */
  const histPath = join(DATA, 'hist', monthKey + '.json');
  const H = await readJson(histPath, {v: 1, month: monthKey, last: 0, names: {}, ev: []});
  const lastOf = new Map();   // 'store:id' -> index of its latest event
  repairHist(H, wolt);
  H.ev.forEach((e, i) => lastOf.set(e[1] + ':' + e[2], i));
  let added = 0;
  for (const [sid, meta] of Object.entries(latest.stores)) {
    if (!meta.ok || !stores.some(s => s.id === sid)) continue;
    const now = latest.items[sid] || {};
    const keys = new Set([...Object.keys(now), ...Object.keys((prev.items || {})[sid] || {})]);
    for (const id of keys) {
      const key = sid + ':' + id, it = now[id];
      const r = it ? it[1] : null, s = it ? it[2] : null;
      const li = lastOf.get(key), le = li != null ? H.ev[li] : null;
      if (!it && (!le || le[3] == null)) continue;               // gone, and already marked gone (or never seen this month)
      if (le && le[3] === r && le[4] === s) continue;            // unchanged
      if (it) H.names[key] = it[0];
      if (le && le[0] === D) { le[3] = r; le[4] = s; continue; }  // a second run on the same day corrects that day
      lastOf.set(key, H.ev.length); H.ev.push([D, sid, id, r, s]); added++;
    }
  }
  H.last = D;
  await writeJson(histPath, H);
  const idx = await readJson(join(DATA, 'hist', 'index.json'), {v: 1, first: bakuDay, months: []});
  if (!idx.months.includes(monthKey)) idx.months.push(monthKey);
  idx.months.sort(); idx.last = bakuDay;
  await writeJson(join(DATA, 'hist', 'index.json'), idx);
  /* the year's discounts, worked out again from every month file */
  const files = [];
  for (const m of idx.months) { const h = m === monthKey ? H : await readJson(join(DATA, 'hist', m + '.json'), null); if (h && h.ev) files.push(h); }
  latest.fresh = freshItems(files, latest, dayNo(Y, M, D));
  await writeJson(join(DATA, 'prices', 'latest.json'), latest);
  if (pics.size) {
    const P = await readJson(join(DATA, 'prices', 'img.json'), {v: 1, img: {}});
    for (const [id, m] of pics) if (m.size) P.img[id] = packPics(m);
    P.day = bakuDay; await writeJson(join(DATA, 'prices', 'img.json'), P);
  }
  const reads = {};
  for (const [id, m] of Object.entries(latest.stores)) { const d = m.at && dayOfIso(m.at); if (d) reads[id] = dayNo(...d.split('-').map(Number)); }
  const promo = buildPromo(files, latest, reads);
  for (const [y, f] of promo) if (y >= Y - 1) await writeJson(join(DATA, 'promo', y + '.json'), f);   // a run that began last year may still be open
  /* a later run of the same day adds to that day's report instead of replacing it */
  const all = new Map((oldStatus.day === bakuDay ? oldStatus.report || [] : []).map(l => [l.split(':')[0], l]));
  for (const [k, v] of report) all.set(k, v);
  await writeJson(join(DATA, 'status.json'), {at: latest.at, day: bakuDay, changes: added + (oldStatus.day === bakuDay ? oldStatus.changes || 0 : 0), report: [...all.values()]});
  /* completeness: day -> shop -> [products read, products the site says it has, read today?] */
  const Q = await readJson(join(DATA, 'quality.json'), {v: 1, days: {}});
  const q = Q.days[bakuDay] = Q.days[bakuDay] || {};
  for (const st of stores) { const m = latest.stores[st.id]; q[st.id] = [m.ok ? m.n : 0, m.ok ? m.total : null, m.ok ? 1 : 0]; }
  for (const d of Object.keys(Q.days).sort().slice(0, -400)) delete Q.days[d];
  await writeJson(join(DATA, 'quality.json'), Q);
  console.log([...report.values()].join('\n'));
  console.log(`tarixçəyə ${added} dəyişiklik yazıldı (${monthKey})`);
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
