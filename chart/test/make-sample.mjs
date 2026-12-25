// Generates a synthetic multi-constellation NMEA log (simulated data).
import { writeFileSync } from 'node:fs';
let seed = 42;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
const cs = (b) => { let c = 0; for (const ch of b) c ^= ch.charCodeAt(0); return `$${b}*${c.toString(16).toUpperCase().padStart(2, '0')}`; };
const p2 = (n, w = 2) => String(n).padStart(w, '0');
const sys = [
  { talker: 'GP', id: 1, sigs: ['1', '8'], prns: [2, 5, 7, 13, 14, 15, 18, 21, 22, 30] },
  { talker: 'GL', id: 2, sigs: ['1', '3'], prns: [66, 67, 68, 76, 77, 82] },
  { talker: 'GA', id: 3, sigs: ['7', '1'], prns: [2, 7, 8, 13, 26, 30, 33] },
  { talker: 'GB', id: 4, sigs: ['1', '5'], prns: [7, 12, 19, 20, 22, 36, 37, 40] }
];
const sats = [];
for (const s of sys) for (const prn of s.prns) sats.push({ s, prn, el: 8 + rnd() * 78, az: rnd() * 360, del: (rnd() - 0.5) * 0.02, daz: (rnd() - 0.5) * 0.06, bias: gauss() * 2 });
const lat0 = 53.2833808, lon0 = -8.9826547, alt0 = 29.7;
const out = [];
let walkE = 0, walkN = 0, walkU = 0;
const N = 150;
for (let k = 0; k < N; k++) {
  const tod = 19 * 3600 + 14 * 60 + 40 + k;
  const hh = p2(Math.floor(tod / 3600)), mm = p2(Math.floor(tod / 60) % 60), ss = p2(tod % 60);
  const time = `${hh}${mm}${ss}.00`;
  // fix quality: autonomous, then RTK float, then RTK fixed, with one dropout
  const q = k < 30 ? 1 : k < 70 ? 5 : k >= 110 && k < 118 ? 5 : 4;
  const sigma = q === 1 ? 0.6 : q === 5 ? 0.12 : 0.008;
  walkE = walkE * 0.9 + gauss() * sigma * 0.45; walkN = walkN * 0.9 + gauss() * sigma * 0.45; walkU = walkU * 0.9 + gauss() * sigma * 0.8;
  const lat = lat0 + walkN / 111200, lon = lon0 + walkE / 66600, alt = alt0 + walkU;
  const fmt = (v, w) => { const a = Math.abs(v), d = Math.floor(a); return p2(d, w) + ((a - d) * 60).toFixed(8).padStart(11, '0'); };
  const la = `${fmt(lat, 2)},${lat < 0 ? 'S' : 'N'}`, lo = `${fmt(lon, 3)},${lon < 0 ? 'W' : 'E'}`;
  for (const s of sats) { s.el = Math.max(1, Math.min(89, s.el + s.del)); s.az = (s.az + s.daz + 360) % 360; }
  const snr = (s, sig) => { const v = 24 + 22 * Math.sin((s.el * Math.PI) / 180) + s.bias + gauss() * 1.2 - (sig ? 3 : 0); return s.el < 5 ? null : Math.round(Math.max(8, Math.min(54, v))); };
  const used = sats.filter((s) => s.el > 12);
  const hdop = 0.6 + 0.1 * Math.sin(k / 20), vdop = 0.9 + 0.15 * Math.cos(k / 17), pdop = Math.hypot(hdop, vdop);
  const age = q >= 4 ? (1 + (k % 3) * 0.4).toFixed(1) : '';
  out.push(cs(`GNGGA,${time},${la},${lo},${q},${p2(Math.min(used.length, 99))},${hdop.toFixed(1)},${alt.toFixed(4)},M,57.9853,M,${age},${age ? '0001' : ''}`));
  const speed = Math.abs(0.02 + gauss() * 0.02), course = (184 + gauss() * 20 + 360) % 360;
  out.push(cs(`GNRMC,${time},A,${la},${lo},${(speed / 0.514444).toFixed(3)},${course.toFixed(1)},100725,2.9,W,${q === 4 ? 'R' : q === 5 ? 'F' : 'A'},V`));
  out.push(cs(`GNVTG,${course.toFixed(1)},T,,M,${(speed / 0.514444).toFixed(3)},N,${(speed * 3.6).toFixed(3)},K,A`));
  for (const sy of sys) {
    const u = used.filter((s) => s.s === sy).slice(0, 12).map((s) => p2(s.prn));
    while (u.length < 12) u.push('');
    out.push(cs(`GNGSA,A,3,${u.join(',')},${pdop.toFixed(1)},${hdop.toFixed(1)},${vdop.toFixed(1)},${sy.id}`));
  }
  out.push(cs(`GNGST,${time},${(sigma * 1.2).toFixed(3)},${(sigma * 1.1).toFixed(3)},${(sigma * 0.8).toFixed(3)},${(40 + k / 10).toFixed(1)},${(sigma * (1 + 0.1 * Math.sin(k / 9))).toFixed(3)},${(sigma * (0.8 + 0.1 * Math.cos(k / 7))).toFixed(3)},${(sigma * 1.7).toFixed(3)}`));
  for (const sy of sys) {
    const mine = sats.filter((s) => s.s === sy);
    sy.sigs.forEach((sig, si) => {
      const total = Math.ceil(mine.length / 4);
      for (let m = 0; m < total; m++) {
        const part = mine.slice(m * 4, m * 4 + 4).map((s) => { const v = snr(s, si); return `${p2(s.prn)},${p2(Math.round(s.el))},${p2(Math.round(s.az) % 360, 3)},${v == null ? '' : p2(v)}`; });
        out.push(cs(`${sy.talker}GSV,${total},${m + 1},${p2(mine.length)},${part.join(',')},${sig}`));
      }
    });
  }
}
writeFileSync(process.argv[2], out.join('\r\n') + '\r\n');
console.log(out.length, 'lines');
