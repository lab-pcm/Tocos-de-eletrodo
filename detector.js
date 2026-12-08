/* Detecção e medição de tocos na imagem retificada — porta fiel de skill-claude/scripts/detector.py.
 *
 * Por que assim (calibrado com foto real em chapa de aço com reflexos):
 * - sementes = trechos de REVESTIMENTO (claros em relação ao fundo LOCAL; reflexos largos somem no top-hat);
 * - medida = CONTRASTE LATERAL ao longo do eixo (centro do toco − faixas ao lado, a 3–5 mm):
 *   revestimento ≈ 100–140, pega metálica ≈ 20–35, fundo ≈ 0–8 → a pega entra na medida, a textura não;
 * - pontas onde o contraste cai a 50% do nível local (borda física), com interpolação;
 * - eixo refeito pela linha central real (cortes a cada 2 mm) para revestimento lascado/pega torta.
 */
"use strict";

const DET_LIM_ABS = 12;   // contraste mínimo para "ainda é toco"
const DET_PASSO = 0.5;    // px ao longo do eixo
const DET_ARCO_MAX_MM = 4; // na ponta do arco (sem pega) o núcleo queimado passa no máximo isto além do revestimento

function detectarTocos(cv, ret, valido, marc, P) {
  const lixo = [];
  const T = (m) => { lixo.push(m); return m; };
  try {
    const W = ret.cols, H = ret.rows, N = W * H;
    const gray = T(new cv.Mat());
    cv.cvtColor(ret, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    const g0 = gray.data; // original (para achar a folha branca)

    // fundo claro → revestimento escuro: inverte para o resto do método
    const valEro25 = T(new cv.Mat());
    cv.erode(valido, valEro25, T(cv.Mat.ones(25, 25, cv.CV_8U)));
    const amostra = [];
    const passoA = Math.max(1, Math.floor(N / 100000));
    for (let i = 0; i < N; i += passoA) if (valEro25.data[i]) amostra.push(g0[i]);
    amostra.sort((a, b) => a - b);
    const invertido = amostra.length > 0 && amostra[amostra.length >> 1] > 140;
    const gArr = new Float32Array(N);
    const g8 = T(new cv.Mat(H, W, cv.CV_8UC1));
    for (let i = 0; i < N; i++) { const v = invertido ? 255 - g0[i] : g0[i]; gArr[i] = v; g8.data[i] = v; }

    // --- área útil: dentro da foto, fora do marcador e da folha/área impressa ---
    const util = mascaraUtil(cv, T, gray, valido, marc, P, W, H, invertido);

    // --- sementes de revestimento (top-hat em escala reduzida) ---
    const f = 0.25;
    const small = T(new cv.Mat());
    cv.resize(g8, small, new cv.Size(Math.max(1, Math.round(W * f)), Math.max(1, Math.round(H * f))), 0, 0, cv.INTER_AREA);
    const d = (Math.round(12 * P * f) | 1);
    const kd = T(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(d, d)));
    cv.morphologyEx(small, small, cv.MORPH_OPEN, kd);
    const fundo = T(new cv.Mat());
    cv.resize(small, fundo, new cv.Size(W, H), 0, 0, cv.INTER_LINEAR);
    const th = new Float32Array(N);
    const hist = new Float64Array(256); let nUtil = 0;
    for (let i = 0; i < N; i++) {
      if (!util[i]) continue;
      const v = Math.max(0, g8.data[i] - fundo.data[i]); th[i] = v; hist[Math.min(255, v | 0)]++; nUtil++;
    }
    if (!nUtil) return { tocos: [], info: { sementes: 0, descartados: 0, fundoClaro: invertido } };
    let acc = 0, p99 = 255;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= 0.99 * nUtil) { p99 = v; break; } }
    const tAlto = Math.max(60, p99 * 0.6);
    const seed = T(new cv.Mat(H, W, cv.CV_8UC1, new cv.Scalar(0)));
    for (let i = 0; i < N; i++) if (th[i] > tAlto) seed.data[i] = 255;
    cv.morphologyEx(seed, seed, cv.MORPH_OPEN, T(cv.Mat.ones(5, 5, cv.CV_8U)));
    const lab = T(new cv.Mat()), st = T(new cv.Mat()), cen = T(new cv.Mat());
    const nLab = cv.connectedComponentsWithStats(seed, lab, st, cen, 8, cv.CV_32S);
    const areaMin = (2 * P) ** 2;
    const pix = new Map();
    for (let k = 1; k < nLab; k++) if (st.intAt(k, cv.CC_STAT_AREA) >= areaMin) pix.set(k, []);
    const L = lab.data32S;
    for (let i = 0; i < N; i++) { const k = L[i]; if (k && pix.has(k)) pix.get(k).push(i % W, (i / W) | 0); }
    let grupos = [...pix.values()];

    // junta trechos colineares do mesmo toco
    let mudou = true;
    while (mudou) {
      mudou = false;
      fora: for (let a = 0; a < grupos.length; a++) {
        for (let b = a + 1; b < grupos.length; b++) {
          let ea = eixo(grupos[a], P), eb = eixo(grupos[b], P);
          if (ea.t1 - ea.t0 < eb.t1 - eb.t0) [ea, eb] = [eb, ea];
          const nrm = [-ea.ax[1], ea.ax[0]];
          const ends = [add(eb.m, mul(eb.ax, eb.t0)), add(eb.m, mul(eb.ax, eb.t1))];
          const lat = Math.max(...ends.map((e) => Math.abs(dot(sub(e, ea.m), nrm))));
          const tt = ends.map((e) => dot(sub(e, ea.m), ea.ax));
          const gap = Math.max(0, Math.min(...tt) - ea.t1, ea.t0 - Math.max(...tt));
          if (lat < 2.5 * P && gap < 20 * P) {
            grupos[a] = grupos[a].concat(grupos[b]); grupos.splice(b, 1); mudou = true; break fora;
          }
        }
      }
    }
    const segs = grupos.map((pts) => eixo(pts, P)).filter((e) => (e.t1 - e.t0) / P >= 5 && e.wd >= 2 && e.wd <= 9);

    // --- medição por contraste lateral ---
    const am = amostrador(gArr, util, W, H, P);
    let tocos = [];
    for (const s of segs) {
      let m = s.m, ax = s.ax;
      const s0 = add(m, mul(ax, s.t0)), s1 = add(m, mul(ax, s.t1));
      let r = medirSeg(am, m, ax, s.t0, s.t1, P);
      for (let it = 0; it < 2; it++) {
        ({ m, ax } = refinarEixo(am, m, ax, dot(sub(r.pa, m), ax), dot(sub(r.pb, m), ax), P));
        const c0 = dot(sub(s0, m), ax), c1 = dot(sub(s1, m), ax);
        r = medirSeg(am, m, ax, Math.min(c0, c1), Math.max(c0, c1), P);
      }
      tocos.push({ pa: r.pa, pb: r.pb, comp: Math.hypot(r.pb[0] - r.pa[0], r.pb[1] - r.pa[1]) / P, diam: s.wd, contraste: r.nivel, naBorda: r.naBorda });
    }
    let descartados = 0;
    if (tocos.length) {
      const med = mediana(tocos.map((q) => q.contraste));
      const antes = tocos.length;
      tocos = tocos.filter((q) => q.contraste >= 0.55 * med);
      descartados = antes - tocos.length;
    }
    const nAntes = tocos.length;
    tocos = tocos.filter((q) => !coladoNaBorda(q, util, W, H, P));
    descartados += nAntes - tocos.length;
    const fin = [];
    for (const q of [...tocos].sort((a, b) => b.comp - a.comp)) {
      if (fin.some((r) => mesmoToco(q, r, P))) continue;
      fin.push(q);
    }
    const final = fin.filter((q) => q.comp >= 10);
    final.sort((a, b) => (Math.floor((a.pa[1] + a.pb[1]) / 2 / (60 * P)) - Math.floor((b.pa[1] + b.pb[1]) / 2 / (60 * P))) || ((a.pa[0] + a.pb[0]) - (b.pa[0] + b.pb[0])));
    return { tocos: final, info: { sementes: segs.length, descartados, fundoClaro: invertido } };
  } finally {
    lixo.forEach((m) => { try { m.delete(); } catch (_) {} });
  }
}

/* Faixas impressas do PDF do marcador, em lados do quadrado (u →, v ↓, origem no canto sup. esq. do quadrado):
   título, régua e instruções. Impressão reduzida escala tudo junto. Só usadas em fundo claro, onde a folha
   se confunde com o fundo; faixas justas para não apagar tocos se o marcador foi recortado. */
const FAIXAS_LAYOUT_UV = [
  [-0.95, -0.47, 1.95, -0.17], // título
  [-0.55, 1.36, 1.55, 1.64],   // régua de 100 mm
  [-1.15, 1.70, 2.20, 2.65],   // instruções
];
const FOLGA_LAYOUT_MM = 2;

/* área útil = dentro da foto (valido erodido 2 mm), fora do quadrado do marcador e
   fundo escuro: fora da folha branca que contém o marcador; fundo claro: fora das faixas impressas */
function mascaraUtil(cv, T, gray, valido, marc, P, W, H, fundoClaro) {
  const N = W * H;
  const c = mul(marc.reduce((s, q) => add(s, q), [0, 0]), 0.25);
  let folhaG = null;
  if (!fundoClaro) {
    const f = 0.25, ws = Math.max(1, Math.round(W * f)), hs = Math.max(1, Math.round(H * f));
    const Ps = P * f;
    const gs = T(new cv.Mat()); cv.resize(gray, gs, new cv.Size(ws, hs), 0, 0, cv.INTER_AREA);
    const claro = T(new cv.Mat());
    cv.threshold(gs, claro, 140, 255, cv.THRESH_BINARY);
    const k9 = T(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size((Math.round(9 * Ps) | 1), (Math.round(9 * Ps) | 1))));
    cv.morphologyEx(claro, claro, cv.MORPH_OPEN, k9);
    const lab = T(new cv.Mat()), st = T(new cv.Mat()), cen = T(new cv.Mat());
    cv.connectedComponentsWithStats(claro, lab, st, cen, 8, cv.CV_32S);
    const escala = (k) => marc.map((q) => add(c, mul(sub(q, c), k))).map((q) => mul(q, f));
    const anel = T(new cv.Mat(hs, ws, cv.CV_8UC1, new cv.Scalar(0)));
    polyFill(cv, T, anel, escala(1.25), 255); polyFill(cv, T, anel, escala(1.0), 0);
    const ids = new Set();
    for (let i = 0; i < ws * hs; i++) if (anel.data[i] && claro.data[i] && lab.data32S[i]) ids.add(lab.data32S[i]);
    const folha = T(new cv.Mat(hs, ws, cv.CV_8UC1, new cv.Scalar(0)));
    for (let i = 0; i < ws * hs; i++) if (ids.has(lab.data32S[i])) folha.data[i] = 255;
    polyFill(cv, T, folha, escala(1.25), 255);
    const conts = T(new cv.MatVector()), hier = T(new cv.Mat());
    cv.findContours(folha, conts, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    const hulls = T(new cv.MatVector());
    for (let i = 0; i < conts.size(); i++) { const h = new cv.Mat(); cv.convexHull(conts.get(i), h, false, true); hulls.push_back(h); h.delete(); }
    folha.setTo(new cv.Scalar(0));
    cv.fillPoly(folha, hulls, new cv.Scalar(255));
    const k5 = T(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(Math.max(1, Math.round(5 * Ps)), Math.max(1, Math.round(5 * Ps)))));
    cv.dilate(folha, folha, k5);
    folhaG = T(new cv.Mat()); cv.resize(folha, folhaG, new cv.Size(W, H), 0, 0, cv.INTER_NEAREST);
  }
  // faixas impressas (só fundo claro) + o próprio quadrado (sempre), com folga
  const layout = T(new cv.Mat(H, W, cv.CV_8UC1, new cv.Scalar(0)));
  const [c0, c1, , c3] = marc;
  const pt = (u, v) => add(add(c0, mul(sub(c1, c0), u)), mul(sub(c3, c0), v));
  if (fundoClaro) for (const [u0, v0, u1, v1] of FAIXAS_LAYOUT_UV) polyFill(cv, T, layout, [pt(u0, v0), pt(u1, v0), pt(u1, v1), pt(u0, v1)], 255);
  polyFill(cv, T, layout, marc.map((q) => add(c, mul(sub(q, c), 1.15))), 255);
  const kl = (Math.round(2 * FOLGA_LAYOUT_MM * P) | 1);
  cv.dilate(layout, layout, T(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(kl, kl))));
  const valE = T(new cv.Mat());
  const k2 = Math.max(1, Math.round(2 * P));
  cv.erode(valido, valE, T(cv.Mat.ones(k2, k2, cv.CV_8U)));
  const util = new Uint8Array(N);
  for (let i = 0; i < N; i++) util[i] = valE.data[i] && !layout.data[i] && !(folhaG && folhaG.data[i]) ? 1 : 0;
  return util;
}

/* faixa colada na borda (moldura, beira da mesa/papel): um dos lados, a 6 mm, fica fora da área útil */
function coladoNaBorda(q, util, W, H, P) {
  const v0 = sub(q.pb, q.pa), L = Math.hypot(...v0);
  if (L < 1) return false;
  const v = mul(v0, 1 / L), n = [-v[1], v[0]];
  let pior = 0;
  for (const lado of [-1, 1]) {
    let k = 0;
    for (let i = 0; i < 40; i++) {
      const p = add(add(q.pa, mul(v, L * i / 39)), mul(n, lado * 6 * P));
      const xi = Math.round(p[0]), yi = Math.round(p[1]);
      if (!(xi >= 0 && yi >= 0 && xi < W && yi < H && util[yi * W + xi])) k++;
    }
    pior = Math.max(pior, k / 40);
  }
  return pior > 0.5;
}

/* q (mais curto) é parte de r? colinear (< 2,5 mm do eixo) e sobreposto: revestimento com falha gera 2 sementes */
function mesmoToco(q, r, P) {
  const v0 = sub(r.pb, r.pa), L = Math.hypot(...v0);
  if (!L) return false;
  const v = mul(v0, 1 / L), n = [-v[1], v[0]];
  const mid = mul(add(q.pa, q.pb), 0.5);
  if (Math.abs(dot(sub(mid, r.pa), n)) > 2.5 * P) return false;
  const ta0 = dot(sub(q.pa, r.pa), v), tb0 = dot(sub(q.pb, r.pa), v);
  const ta = Math.min(ta0, tb0), tb = Math.max(ta0, tb0);
  return Math.min(tb, L) - Math.max(ta, 0) > 0.5 * (tb - ta);
}

function polyFill(cv, T, mat, pts, val) {
  const m = T(cv.matFromArray(pts.length, 1, cv.CV_32SC2, pts.flatMap((q) => [Math.round(q[0]), Math.round(q[1])])));
  const v = T(new cv.MatVector()); v.push_back(m);
  cv.fillPoly(mat, v, new cv.Scalar(val));
}

/* PCA de uma lista plana [x0,y0,x1,y1,...] */
function eixo(flat, P) {
  const n = flat.length / 2;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += flat[2 * i]; my += flat[2 * i + 1]; }
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < n; i++) { const dx = flat[2 * i] - mx, dy = flat[2 * i + 1] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  let ax = [Math.cos(ang), Math.sin(ang)];
  if (ax[1] < 0) ax = [-ax[0], -ax[1]];
  const nrm = [-ax[1], ax[0]];
  let t0 = Infinity, t1 = -Infinity; const pp = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const dx = flat[2 * i] - mx, dy = flat[2 * i + 1] - my;
    const t = dx * ax[0] + dy * ax[1]; if (t < t0) t0 = t; if (t > t1) t1 = t;
    pp[i] = dx * nrm[0] + dy * nrm[1];
  }
  pp.sort();
  const wd = (pp[Math.floor(0.95 * (n - 1))] - pp[Math.floor(0.05 * (n - 1))]) / P;
  return { m: [mx, my], ax, t0, t1, wd };
}

function amostrador(g, util, W, H, P) {
  const bil = (x, y) => {
    if (x < 0 || y < 0 || x >= W - 1 || y >= H - 1) return 0;
    const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * W + x0;
    return (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + W] * (1 - fx) + g[i + W + 1] * fx) * fy;
  };
  const ut = (x, y) => {
    const xi = Math.round(x), yi = Math.round(y);
    return xi >= 0 && yi >= 0 && xi < W && yi < H ? util[yi * W + xi] : 0;
  };
  const faixa = (m, ax, t, offsMm) => {
    const nrm = [-ax[1], ax[0]];
    const v = [], u = [];
    for (let k = 0; k < t.length; k++) {
      const bx = m[0] + t[k] * ax[0], by = m[1] + t[k] * ax[1];
      const row = new Float32Array(offsMm.length); let umin = 1;
      for (let j = 0; j < offsMm.length; j++) {
        const x = bx + offsMm[j] * P * nrm[0], y = by + offsMm[j] * P * nrm[1];
        row[j] = bil(x, y); if (!ut(x, y)) umin = 0;
      }
      v.push(row); u.push(umin);
    }
    return { v, u };
  };
  const linspace = (a, b, n) => Array.from({ length: n }, (_, i) => a + (b - a) * i / (n - 1));
  const OC = linspace(-0.9, 0.9, 7), OE = linspace(-5.0, -3.2, 4), OD = linspace(3.2, 5.0, 4);
  const contraste = (m, ax, t) => {
    const c = faixa(m, ax, t, OC), e = faixa(m, ax, t, OE), d = faixa(m, ax, t, OD);
    const out = new Float32Array(t.length);
    for (let k = 0; k < t.length; k++) {
      const s = Array.from(c.v[k]).sort((a, b) => a - b);
      const cmax = (s[s.length - 1] + s[s.length - 2] + s[s.length - 3]) / 3;
      const lado = Math.max(mediana(Array.from(e.v[k])), mediana(Array.from(d.v[k])));
      out[k] = c.u[k] ? cmax - lado : -999;
    }
    return gauss1d(out, 9);
  };
  return { faixa, contraste };
}

function gauss1d(a, ks) {
  const sigma = 0.3 * ((ks - 1) * 0.5 - 1) + 0.8, r = (ks - 1) / 2;
  const w = []; let sw = 0;
  for (let i = -r; i <= r; i++) { const x = Math.exp(-(i * i) / (2 * sigma * sigma)); w.push(x); sw += x; }
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) {
    let s = 0;
    for (let j = -r; j <= r; j++) { let k = i + j; if (k < 0) k = -k - 1; if (k >= a.length) k = 2 * a.length - k - 1; k = Math.min(Math.max(k, 0), a.length - 1); s += a[k] * w[j + r]; }
    out[i] = s / sw;
  }
  return out;
}

function anda(p, i, passo, lim, gap) {
  let ult = i, fora = 0, j = i;
  while (j + passo >= 0 && j + passo < p.length) {
    j += passo;
    if (p[j] >= lim) { ult = j; fora = 0; } else if (++fora > gap) break;
  }
  return ult;
}

function ponta(p, t, iFim, passo, P) {
  const a = iFim - passo * Math.floor(4 * P / DET_PASSO), b = iFim - passo * Math.floor(1 * P / DET_PASSO);
  const lo = Math.max(Math.min(a, b), 0), hi = Math.max(Math.max(a, b), 1);
  const plato = mediana(Array.from(p.slice(lo, hi + 1)));
  const alvo = 0.5 * plato;
  let j = iFim;
  while (j + passo >= 0 && j + passo < p.length && p[j + passo] >= alvo) j += passo;
  while (j - passo >= 0 && j - passo < p.length && p[j] < alvo) j -= passo;
  const k = j + passo;
  if (k >= 0 && k < p.length && p[j] !== p[k]) {
    const frac = Math.min(1, Math.max(0, (p[j] - alvo) / (p[j] - p[k])));
    return t[j] + passo * DET_PASSO * frac;
  }
  return t[j];
}

function medirSeg(am, m, ax, t0, t1, P) {
  const t = [];
  for (let x = t0 - 150 * P; x < t1 + 150 * P; x += DET_PASSO) t.push(x);
  const p = am.contraste(m, ax, t);
  const i0 = t.findIndex((x) => x >= t0), i1 = t.findIndex((x) => x >= t1);
  const nivel = mediana(Array.from(p.slice(i0, Math.max(i1, i0 + 1))));
  const lim = Math.max(DET_LIM_ABS, 0.1 * nivel);
  const gap = Math.floor(1.2 * P / DET_PASSO);
  let a = anda(p, i0, -1, lim, gap), b = anda(p, i1, +1, lim, gap);
  // a pega (contraste fraco, igual ao da textura da chapa) fica numa ponta só; na outra (arco) limita a extensão
  const fa = anda(p, i0, -1, 0.5 * nivel, gap), fb = anda(p, i1, +1, 0.5 * nivel, gap); // fim do revestimento
  const cap = Math.floor(DET_ARCO_MAX_MM * P / DET_PASSO);
  if (fa - a <= b - fb) a = Math.max(a, fa - cap); else b = Math.min(b, fb + cap);
  const ta = ponta(p, t, a, -1, P), tb = ponta(p, t, b, +1, P);
  const margem = Math.floor(2 * P / DET_PASSO); // ponta a menos de ~4 mm da borda: pode continuar fora
  let naBorda = false;
  for (let k = Math.max(0, a - margem); k < a; k++) if (p[k] < -50) naBorda = true;
  for (let k = b; k < Math.min(p.length, b + margem); k++) if (p[k] < -50) naBorda = true;
  return { pa: add(m, mul(ax, ta)), pb: add(m, mul(ax, tb)), nivel, naBorda };
}

function refinarEixo(am, m, ax, t0, t1, P) {
  const ts = [];
  for (let x = t0; x < t1; x += 2 * P) ts.push(x);
  if (ts.length < 3) return { m, ax };
  const offs = []; for (let o = -3; o <= 3.0001; o += 0.25) offs.push(o);
  const { v, u } = am.faixa(m, ax, ts, offs);
  const nrm = [-ax[1], ax[0]];
  const pts = [], w = [];
  for (let k = 0; k < ts.length; k++) {
    if (!u[k]) continue;
    const row = gauss1d(v[k], 5);
    let j = 0; for (let q = 1; q < row.length; q++) if (row[q] > row[j]) j = q;
    const pico = row[j] - mediana(Array.from(row));
    if (pico < DET_LIM_ABS || j === 0 || j === offs.length - 1) continue;
    pts.push(add(add(m, mul(ax, ts[k])), mul(nrm, offs[j] * P))); w.push(Math.sqrt(pico));
  }
  if (pts.length < 3) return { m, ax };
  const sw = w.reduce((a, b) => a + b, 0);
  const mm = pts.reduce((s, q, i) => add(s, mul(q, w[i] / sw)), [0, 0]);
  let sxx = 0, syy = 0, sxy = 0;
  pts.forEach((q, i) => { const dx = (q[0] - mm[0]) * w[i], dy = (q[1] - mm[1]) * w[i]; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; });
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  let a2 = [Math.cos(ang), Math.sin(ang)];
  if (dot(a2, ax) < 0) a2 = [-a2[0], -a2[1]];
  return { m: mm, ax: a2 };
}

const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
function mediana(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}
