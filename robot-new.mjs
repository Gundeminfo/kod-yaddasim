/* What the app needs to show goods the base does not have yet: which listings are new in a shop, and their pictures. */
import {dayNo} from './robot-promo.mjs';

/* listings that came to a shop lately: {shop: {id: the day it was first seen}}. Left out are the robot's first week in a shop and
   the days when a tenth of the list was new at once: then the robot had begun to read more, the shop had not brought new goods */
const FRESH_DAYS = 30;
export function freshItems(files, latest, today){
  const first = new Map(), n = new Map(), start = new Map(), out = {};
  for (const h of files) { const [y, m] = h.month.split('-').map(Number);
    for (const [d, st, id, r] of h.ev) if (r != null) { const k = st + ':' + id, x = dayNo(y, m, d); if (!first.has(k) || x < first.get(k)) first.set(k, x); } }
  for (const [k, d] of first) { const st = k.slice(0, k.indexOf(':')), q = st + '|' + d; n.set(q, (n.get(q) || 0) + 1); if (!(start.get(st) <= d)) start.set(st, d); }
  for (const [st, items] of Object.entries(latest.items)) {
    const many = Object.keys(items).length / 10, o = {};
    for (const id of Object.keys(items)) { const d = first.get(st + ':' + id);
      if (d != null && today - d < FRESH_DAYS && d - start.get(st) >= 7 && n.get(st + '|' + d) < many) o[id] = d; }
    if (Object.keys(o).length) out[st] = o;
  }
  return out;
}
/* addresses of one shop share their beginning: it is written once */
export function packPics(m){
  const urls = [...m.values()]; let pre = urls[0];
  for (const u of urls) while (!u.startsWith(pre)) pre = pre.slice(0, -1);
  return {pre, of: Object.fromEntries([...m].map(([id, u]) => [id, u.slice(pre.length)]))};
}
