/* eslint-disable */
// @ts-nocheck
/**
 * PORTED FROM THE APPROVED DESIGN SNAPSHOT. DO NOT EDIT BY HAND.
 *
 *   source : design-reference/studio-v1/src/qr.js  (design-v1.13, commit 610e049)
 *   sha256 : a099a9d98a1d453f8555d920f096ad2a467b882af090865f03458d51b533bee5
 *   how    : scripts/studio-lab/port-from-snapshot.mjs (wrapper and window references only)
 *
 * The body is the approved code, unchanged: only the wrapper and the references to `window` differ,
 * so that importing this module does nothing and the code can run on the server. It is not typed
 * inside on purpose (a faithful port first; typing is later work). The typed entry point is
 * ../index.ts. If the snapshot changes, run the script again; the golden tests say whether the
 * output still matches.
 */
type Dict = Record<string, any>;
/*
 * Athlesite — QR codes for an athlete's link (the share kit in Publish).
 *
 * A small encoder for the QR standard (ISO/IEC 18004): byte mode, error correction level M
 * (about 15% of the code can be damaged or covered and it still scans), versions 1–10. That fits
 * up to 213 bytes; an Athlesite link is under 60. No library, no network.
 *
 *   A.qr(text)                → { size, dark(x, y) }  or null if the text is too long
 *   A.qrSvg(text, { margin }) → an <svg> string, black on white, with the required quiet zone
 *
 * In the product a QR package from npm does this; the shape of the result is the same.
 */
export function install(A: Dict): void {

  // Error correction level M, per version: [ec codewords per block, [blocks, data codewords]…]
  const BLOCKS = [null,
    [10, [1, 16]], [16, [1, 28]], [26, [1, 44]], [18, [2, 32]], [24, [2, 43]],
    [16, [4, 27]], [18, [4, 31]], [22, [2, 38], [2, 39]], [22, [3, 36], [2, 37]], [26, [4, 43], [1, 44]]];
  const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

  // — Reed–Solomon over GF(256), primitive polynomial 0x11D —
  function mul(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; }
    return z & 0xff;
  }
  function divisor(degree) {
    const r = new Array(degree).fill(0); r[degree - 1] = 1;
    let root = 1;
    for (let i = 0; i < degree; i++) {
      for (let j = 0; j < r.length; j++) { r[j] = mul(r[j], root); if (j + 1 < r.length) r[j] ^= r[j + 1]; }
      root = mul(root, 0x02);
    }
    return r;
  }
  function remainder(data, div) {
    const r = div.map(() => 0);
    for (const b of data) {
      const f = b ^ r.shift(); r.push(0);
      div.forEach((c, i) => { r[i] ^= mul(c, f); });
    }
    return r;
  }

  function codewords(bytes) {
    for (let v = 1; v <= 10; v++) {
      const [ec, ...groups] = BLOCKS[v];
      const capacity = groups.reduce((n, [b, d]) => n + b * d, 0);
      const countBits = v < 10 ? 8 : 16;
      if (4 + countBits + bytes.length * 8 > capacity * 8) continue;
      // Bit stream: mode 0100 (byte), count, data, terminator, pad to a byte, then pad codewords.
      const bits = [];
      const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
      put(4, 4); put(bytes.length, countBits); bytes.forEach((b) => put(b, 8));
      put(0, Math.min(4, capacity * 8 - bits.length));
      while (bits.length % 8) bits.push(0);
      const data = [];
      for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
      for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);
      // Split into blocks, add each block's error correction, interleave.
      const blocks = [], div = divisor(ec);
      let at = 0;
      for (const [count, len] of groups) for (let i = 0; i < count; i++) {
        const d = data.slice(at, at + len); at += len;
        blocks.push({ d, e: remainder(d, div) });
      }
      const out = [];
      const maxD = Math.max(...blocks.map((b) => b.d.length));
      for (let i = 0; i < maxD; i++) blocks.forEach((b) => { if (i < b.d.length) out.push(b.d[i]); });
      for (let i = 0; i < ec; i++) blocks.forEach((b) => out.push(b.e[i]));
      return { version: v, words: out };
    }
    return null;
  }

  const MASKS = [
    (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ];

  function build(version, words, mask) {
    const size = 17 + 4 * version;
    const m = Array.from({ length: size }, () => new Array(size).fill(false));
    const fn = Array.from({ length: size }, () => new Array(size).fill(false));
    const set = (x, y, dark) => { m[y][x] = dark; fn[y][x] = true; };

    // Finder patterns with their separators, timing patterns, alignment patterns.
    const finder = (cx, cy) => {
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(x, y, d !== 2 && d !== 4);
      }
    };
    for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
    const al = ALIGN[version];
    al.forEach((cy, i) => al.forEach((cx, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }));

    // Format information (level M = 00, then the mask), BCH-protected, two copies; and the dark module.
    const format = (() => {
      const data = (0 << 3) | mask;
      let r = data;
      for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
      return ((data << 10) | r) ^ 0x5412;
    })();
    const fb = (i) => ((format >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, fb(i));
    set(8, 7, fb(6)); set(8, 8, fb(7)); set(7, 8, fb(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, fb(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, fb(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, fb(i));
    set(8, size - 8, true);

    // Version information, versions 7 and up.
    if (version >= 7) {
      let r = version;
      for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
      const bits = (version << 12) | r;
      for (let i = 0; i < 18; i++) {
        const bit = ((bits >>> i) & 1) === 1, a = size - 11 + (i % 3), b = Math.floor(i / 3);
        set(a, b, bit); set(b, a, bit);
      }
    }

    // Data, in the standard zigzag from the bottom right, masked.
    let i = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
        const x = right - j, upward = ((right + 1) & 2) === 0, y = upward ? size - 1 - vert : vert;
        if (fn[y][x]) continue;
        let dark = false;
        if (i < words.length * 8) { dark = ((words[i >>> 3] >>> (7 - (i & 7))) & 1) === 1; i++; }
        m[y][x] = dark !== MASKS[mask](x, y);
      }
    }
    return m;
  }

  /** Penalty (rules 1, 2 and 4 of the standard): lower scans more reliably. */
  function penalty(m) {
    const n = m.length;
    let p = 0, dark = 0;
    for (let y = 0; y < n; y++) {
      for (const line of [m[y], m.map((r) => r[y])]) {
        let run = 1;
        for (let x = 1; x <= n; x++) {
          if (x < n && line[x] === line[x - 1]) run++;
          else { if (run >= 5) p += run - 2; run = 1; }
        }
      }
      for (let x = 0; x < n; x++) {
        if (m[y][x]) dark++;
        if (x < n - 1 && y < n - 1 && m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) p += 3;
      }
    }
    p += Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
    return p;
  }

  function qr(text) {
    const bytes = [...new TextEncoder().encode(String(text))];
    const c = codewords(bytes);
    if (!c) return null;
    let best = null, bestP = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const m = build(c.version, c.words, mask), p = penalty(m);
      if (p < bestP) { best = m; bestP = p; }
    }
    return { size: best.length, version: c.version, dark: (x, y) => best[y][x] };
  }

  /** One path of 1×1 squares (crisp at any size), with the standard 4-module quiet zone. */
  function qrSvg(text, { margin = 4, label = '' } = {}) {
    const q = qr(text);
    if (!q) return '';
    const n = q.size + margin * 2;
    let d = '';
    for (let y = 0; y < q.size; y++) for (let x = 0; x < q.size; x++) if (q.dark(x, y)) d += `M${x + margin} ${y + margin}h1v1h-1z`;
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"${label ? ` role="img" aria-label="${esc(label)}"` : ' aria-hidden="true"'}><rect width="${n}" height="${n}" fill="#fff" stroke="none"/><path d="${d}" fill="#000" stroke="none"/></svg>`;
  }

  A.qr = qr;
  A.qrSvg = qrSvg;
}
