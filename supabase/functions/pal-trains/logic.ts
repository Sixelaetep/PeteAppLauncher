// pal-trains logic (TRAINS-1, 1 Jan 2027): turns a Rail Delivery Group Live Departure Board answer (GetDepBoardWithDetails shape:
// trainServices[{ std, etd, platform, destination[{locationName,via,crs}], operator, isCancelled, cancelReason, delayReason, serviceID,
// subsequentCallingPoints[{callingPoint[{locationName,crs,st,et}]}] }]) into the small shape the Trains app uses. No Deno calls here, so it can be tested in Node.
export type Svc = { id: string; sched: string; exp: string; plat: string; dest: string; cancelled: boolean; late: number; operator: string; reason: string; arr: { sched: string; exp: string } | null; calls: Call[] };
export type Call = { n: string; crs: string; st: string; exp: string; cancelled: boolean };
const hm = /^\d{1,2}:\d{2}$/;
function mins(t: string): number | null { const m = /^(\d{1,2}):(\d{2})$/.exec(t); return m ? +m[1] * 60 + +m[2] : null; }
export function lateBy(sched: string, exp: string): number {
  const a = mins(sched), b = mins(exp); if (a == null || b == null) return 0;
  let d = b - a; if (d < -600) d += 1440; return d > 0 ? d : 0;
}
export function normalise(board: any, to: string): Svc[] {
  const list: any[] = (board && (board.trainServices || board.TrainServices)) || [];
  const want = String(to || '').toUpperCase();
  return list.map((s: any) => {
    const sched = String(s.std || s.sta || ''); const etd = String(s.etd || s.atd || s.eta || '');
    const cancelled = !!s.isCancelled || /cancel/i.test(etd);
    const exp = cancelled ? 'Cancelled' : hm.test(etd) ? etd : 'On time';
    const late = cancelled ? 0 : lateBy(sched, exp);
    const d = (s.destination || s.Destination || [])[0] || {};
    const dest = String(d.locationName || '') + (d.via ? ' ' + String(d.via) : '');
    let arr: Svc['arr'] = null; const calls: Call[] = [];
    for (const grp of (s.subsequentCallingPoints || [])) for (const cp of (grp.callingPoint || [])) {
      { const st0 = String(cp.st || ''), et0 = String(cp.et || ''); if (hm.test(st0)) calls.push({ n: String(cp.locationName || ''), crs: String(cp.crs || '').toUpperCase(), st: st0, exp: /cancel/i.test(et0) ? 'Cancelled' : hm.test(et0) ? et0 : st0, cancelled: /cancel/i.test(et0) }); }
      if (!arr && String(cp.crs || '').toUpperCase() === want) {
        const st = String(cp.st || ''), et = String(cp.et || '');
        arr = { sched: st, exp: hm.test(et) ? et : st };
      }
    }
    return { id: String(s.serviceID || (sched + '-' + want)), sched, exp, plat: s.platform == null ? '' : String(s.platform), dest: dest.trim(), cancelled, late, operator: String(s.operator || ''), reason: String(cancelled ? (s.cancelReason || '') : (s.delayReason || '')), arr: cancelled ? null : arr, calls };
  }).filter((s) => hm.test(s.sched));
}
export function cleanCrs(v: unknown): string { const s = String(v || '').trim().toUpperCase(); return /^[A-Z]{3}$/.test(s) ? s : ''; }
