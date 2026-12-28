/*
 * Athlesite — where the athlete is in a photo, so a crop keeps them in it (v1.15, CFul's ask: photos that fit themselves).
 *
 * A.photoFit(pixels, w, h, ratio) → { x, y }: the focus point (0–1) a page crops around, as in object-position.
 *
 * HOW. It never looks for a face: helmets, backs and silhouettes have none, and nothing here depends on skin color or
 * on who is in the photo. It marks what stands out from the photo's own background (detail, colors its edges don't
 * have, colors that are rare in it), then asks which phone-shaped slice (across) and which laptop-shaped slice (down)
 * holds the most of it, with a gentle pull toward the middle and the top, where people usually are.
 *
 * HOW GOOD. On our 51 example photos the athlete is in frame on a phone, a laptop and a 4:5 tile in 45; at the old fixed
 * point (the middle, a third down) in 40. On photos left out of the tuning: about 88% against 76%. So it is a good first
 * guess, not a promise: the athlete sees the crops and can tap the photo. It runs once, when a photo is added, and
 * never moves a point somebody chose.
 *
 * Plain arithmetic on a tiny copy (80px), in the browser. Nothing is downloaded and no photo leaves the device.
 */
(function () {
  const A = (window.Athlesite = window.Athlesite || {});
  const PHONE = 390 / 844, LAPTOP = 1440 / 900;

  /** Average over a (2r+1) square, edges repeated. */
  function blur(src, w, h, r) {
    const t = new Float32Array(src.length), o = new Float32Array(src.length), k = 2 * r + 1, at = (v, m) => Math.min(m - 1, Math.max(0, v));
    for (let y = 0; y < h; y++) { let s = 0; for (let x = -r; x <= r; x++) s += src[y * w + at(x, w)]; for (let x = 0; x < w; x++) { t[y * w + x] = s / k; s += src[y * w + at(x + r + 1, w)] - src[y * w + at(x - r, w)]; } }
    for (let x = 0; x < w; x++) { let s = 0; for (let y = -r; y <= r; y++) s += t[at(y, h) * w + x]; for (let y = 0; y < h; y++) { o[y * w + x] = s / k; s += t[at(y + r + 1, h) * w + x] - t[at(y - r, h) * w + x]; } }
    return o;
  }
  /** 0–1, from what's ordinary in this photo to its strongest 2%. */
  function level(m) {
    const s = Float32Array.from(m).sort(), lo = s[Math.floor(s.length * 0.2)], hi = s[Math.floor(s.length * 0.98)] || 1;
    return m.map((v) => Math.max(0, Math.min(1, (v - lo) / (hi - lo || 1))));
  }

  function standsOut(px, w, h) {
    const n = w * h, L = new Float32Array(n), R = new Float32Array(n), Y = new Float32Array(n);
    for (let i = 0; i < n; i++) { const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2]; L[i] = 0.3 * r + 0.59 * g + 0.11 * b; R[i] = r - g; Y[i] = (r + g) / 2 - b; }
    const far = (i, q) => (L[i] - q[0]) ** 2 * 0.5 + (R[i] - q[1]) ** 2 + (Y[i] - q[2]) ** 2;
    // Detail.
    const detail = new Float32Array(n);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; detail[i] = Math.abs(4 * L[i] - L[i - 1] - L[i + 1] - L[i - w] - L[i + w]); }
    // The background: up to six colors along the top and the sides (not the bottom, where people stand).
    const edge = [], m = Math.max(1, Math.round(Math.min(w, h) * 0.03));
    for (let k = 0; k < m; k++) { for (let x = 0; x < w; x += 2) edge.push(k * w + x); for (let y = 0; y < h; y += 2) edge.push(y * w + k, y * w + w - 1 - k); }
    let colors = Array.from({ length: 6 }, (_, k) => { const i = edge[Math.floor(((k + 0.5) / 6) * edge.length)]; return [L[i], R[i], Y[i], 0]; });
    for (let round = 0; round < 6; round++) {
      const sum = colors.map(() => [0, 0, 0, 0]);
      for (const i of edge) { let best = 0; colors.forEach((q, j) => { if (far(i, q) < far(i, colors[best])) best = j; }); const s = sum[best]; s[0] += L[i]; s[1] += R[i]; s[2] += Y[i]; s[3]++; }
      colors = colors.map((q, j) => (sum[j][3] ? [sum[j][0] / sum[j][3], sum[j][1] / sum[j][3], sum[j][2] / sum[j][3], sum[j][3]] : [q[0], q[1], q[2], 0]));
    }
    const back = colors.filter((q) => q[3] > edge.length * 0.06), unlike = new Float32Array(n);
    for (let i = 0; i < n; i++) unlike[i] = Math.sqrt(Math.min(...back.map((q) => far(i, q)), 1e9));
    // Colors there is little of.
    const seen = new Map(), key = (i) => ((L[i] / 24) | 0) * 4096 + (((R[i] + 255) / 28) | 0) * 64 + (((Y[i] + 255) / 28) | 0);
    for (let i = 0; i < n; i++) seen.set(key(i), (seen.get(key(i)) || 0) + 1);
    const rare = new Float32Array(n);
    for (let i = 0; i < n; i++) rare[i] = -Math.log(seen.get(key(i)) / n);
    const [d, u, r] = [detail, unlike, rare].map((x) => level(blur(x, w, h, 2)));
    return d.map((v, i) => v + u[i] + 0.5 * r[i] + 3 * v * u[i]);
  }

  /** The start (0–1) of the slice, `size` of the whole, that holds the most; `usual` and `pull` keep it near a normal place. */
  function slice(sums, size, usual, pull) {
    const n = sums.length, len = Math.max(1, Math.round(size * n));
    if (len >= n) return usual;
    const all = sums.reduce((a, b) => a + b, 0) || 1;
    let at = 0, best = -Infinity;
    for (let s = 0; s <= n - len; s++) {
      let v = 0;
      for (let i = 0; i < len; i++) v += sums[s + i] * (0.55 + 0.45 * Math.min(1, 2 - Math.abs(((i + 0.5) / len) * 2 - 1) * 2)); // what's well inside counts more
      v = v / all - pull * (s / (n - len) - usual) ** 2;
      if (v > best) { best = v; at = s; }
    }
    return at / (n - len);
  }

  A.photoFit = function (px, w, h, ratio = w / h) {
    const map = standsOut(px, w, h), across = new Array(w).fill(0), down = new Array(h).fill(0);
    let any = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = map[y * w + x]; any += v; across[x] += v * (1 - 0.8 * Math.max(0, (y / h - 0.6) / 0.4)); down[y] += v; } // the ground counts less
    if (!any) return { x: 0.5, y: 0.35 }; // one flat color: nothing to find
    const round = (v) => +v.toFixed(3);
    return { x: round(slice(across, Math.min(1, PHONE / ratio), 0.5, 0.4)), y: round(slice(down, Math.min(1, ratio / LAPTOP), 0.1, 1.1)) };
  };
  /** From anything a canvas can draw. Null if it can't be read. */
  A.photoFitOf = function (picture, width, height) {
    try {
      const k = 80 / Math.max(width, height), w = Math.max(8, Math.round(width * k)), h = Math.max(8, Math.round(height * k));
      // Halved step by step: one big jump would skip most of the photo and see noise.
      let src = picture, sw = width, sh = height;
      while (sw > w * 2 && sh > h * 2) { const c = document.createElement('canvas'); c.width = Math.round(sw / 2); c.height = Math.round(sh / 2); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); src = c; sw = c.width; sh = c.height; }
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0, w, h);
      return A.photoFit(g.getImageData(0, 0, w, h).data, w, h, width / height);
    } catch (e) { return null; }
  };
})();
