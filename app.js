/* Verificador de tocos de eletrodo — processamento 100% no navegador com OpenCV.js
 * Mesma lógica da skill medir-tocos-eletrodo (scripts/medir_tocos.py). */
"use strict";

let cv = null;
let ultimo = null; // último resultado, para CSV/imagem
const $ = (id) => document.getElementById(id);
const CAMPOS = ["limite", "tolerancia", "marcador", "preco", "compEletrodo"];
const COR = { OK: "#2e8b3e", DESPERDICIO: "#d0312d", ABAIXO: "#e69500", VERIFICAR: "#9b4dca" };
const ROTULO = { OK: "OK", DESPERDICIO: "Desperdício", ABAIXO: "Abaixo do alvo", VERIFICAR: "Verificar" };
const MAX_LADO_FOTO = 3200;      // px; reduz fotos enormes para caber na memória do celular
const MAX_PIXELS_RETIF = 16e6;   // limite da imagem retificada

/* ---------- inicialização ---------- */
CAMPOS.forEach((c) => {
  const v = localStorage.getItem("vt_" + c);
  if (v !== null) $(c).value = v;
  $(c).addEventListener("change", () => localStorage.setItem("vt_" + c, $(c).value));
});

function setStatus(msg, erro = false) {
  $("status").textContent = msg;
  $("status").className = "status" + (erro ? " erro" : "");
}

async function opencvCarregado() {
  let m = window.cv;
  if (m instanceof Promise) m = await m;
  if (!m.Mat) {
    await new Promise((res) => {
      m.onRuntimeInitialized = res;
      const t = setInterval(() => { if (m.Mat) { clearInterval(t); res(); } }, 200);
    });
  }
  cv = m;
  atualizarBloqueio();
}
window.opencvCarregado = opencvCarregado;

$("arquivo").addEventListener("change", (e) => {
  const f = e.target.files[0];
  if (f) processarArquivo(f, f.name);
  e.target.value = "";
});
$("btnExemplo").addEventListener("click", async () => {
  const r = await fetch("assets/foto_exemplo.jpg");
  processarArquivo(await r.blob(), "foto_exemplo.jpg");
});
$("btnCsv").addEventListener("click", baixarCsv);
$("btnImg").addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = $("canvasAnotado").toDataURL("image/jpeg", 0.88);
  a.download = (ultimo?.nome || "tocos").replace(/\.[^.]+$/, "") + "_anotada.jpg";
  a.click();
});

/* ---------- carga da imagem ---------- */
async function processarArquivo(blob, nome) {
  if (!cv) return;
  if (!colaboradorSelecionado()) { atualizarBloqueio(); return; }
  setStatus("Processando…");
  try {
    const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" });
    const esc = Math.min(1, MAX_LADO_FOTO / Math.max(bmp.width, bmp.height));
    const cvs = document.createElement("canvas");
    cvs.width = Math.round(bmp.width * esc);
    cvs.height = Math.round(bmp.height * esc);
    cvs.getContext("2d").drawImage(bmp, 0, 0, cvs.width, cvs.height);
    await new Promise((r) => setTimeout(r, 30)); // deixa a tela atualizar
    const res = medir(cvs, lerParametros());
    res.nome = nome;
    res.id = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
    ultimo = res;
    msgReg("");
    mostrar(res);
    setStatus(`Foto processada: ${res.tocos.length} toco(s) detectado(s).`);
  } catch (err) {
    console.error(err);
    setStatus(err.mensagem || "Erro ao processar a foto: " + (err.message || err), true);
    $("sec-result").classList.add("oculto");
  }
}

function lerParametros() {
  const n = (id, d) => { const v = parseFloat(String($(id).value).replace(",", ".")); return isFinite(v) ? v : d; };
  return {
    limite: n("limite", 44), tol: n("tolerancia", 1), marcador: n("marcador", 50),
    preco: n("preco", null), compEletrodo: n("compEletrodo", null),
    colaborador: { ...colaboradorSelecionado() }, // cópia: editar o cadastro depois não altera medições já feitas
    diamMin: 1.5, diamMax: 9.0,
  };
}

function falha(msg) { const e = new Error(msg); e.mensagem = msg; return e; }

/* ---------- álgebra 3x3 ---------- */
const mul3 = (A, B) => {
  const C = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) C[i * 3 + j] += A[i * 3 + k] * B[k * 3 + j];
  return C;
};
const aplicaH = (H, x, y) => {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
};

/* ---------- medição ---------- */
function medir(canvas, p) {
  const lixo = [];
  const T = (m) => { lixo.push(m); return m; };
  try {
    const src = T(cv.imread(canvas));
    const gray = T(new cv.Mat());
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);

    // 1) marcador ArUco
    const dict = cv.getPredefinedDictionary(cv.DICT_4X4_50);
    const params = new cv.aruco_DetectorParameters();
    try { if (cv.CORNER_REFINE_SUBPIX !== undefined) params.cornerRefinementMethod = cv.CORNER_REFINE_SUBPIX; } catch (_) {}
    const refine = new cv.aruco_RefineParameters(10, 3, true);
    const det = new cv.aruco_ArucoDetector(dict, params, refine);
    const corners = T(new cv.MatVector()), ids = T(new cv.Mat()), rej = T(new cv.MatVector());
    det.detectMarkers(gray, corners, ids, rej);
    [det, refine, params, dict].forEach((o) => { try { o.delete(); } catch (_) {} });
    if (corners.size() === 0) {
      throw falha("Marcador não encontrado. Ele precisa aparecer inteiro, plano, sem reflexo e no mesmo plano dos tocos.");
    }
    let idx = 0;
    for (let i = 0; i < corners.size(); i++) if (ids.data32S[i] === 0) { idx = i; break; }
    const c = corners.get(idx); const cd = Array.from(c.data32F); c.delete();
    const cantos = [[cd[0], cd[1]], [cd[2], cd[3]], [cd[4], cd[5]], [cd[6], cd[7]]];
    let ladoPxFoto = 0;
    for (let i = 0; i < 4; i++) { const a = cantos[i], b = cantos[(i + 1) % 4]; ladoPxFoto += Math.hypot(a[0] - b[0], a[1] - b[1]) / 4; }

    // 2) homografia para vista de cima em escala fixa (px/mm)
    const W = src.cols, H = src.rows;
    const homog = (ppm) => {
      const l = p.marcador * ppm;
      const s = T(cv.matFromArray(4, 1, cv.CV_32FC2, cantos.flat()));
      const d = T(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, l, 0, l, l, 0, l]));
      const Hm = cv.getPerspectiveTransform(s, d); const h = Array.from(Hm.data64F); Hm.delete();
      const b = [[0, 0], [W, 0], [W, H], [0, H]].map(([x, y]) => aplicaH(h, x, y));
      const xs = b.map((q) => q[0]), ys = b.map((q) => q[1]);
      return { h, xmin: Math.min(...xs), ymin: Math.min(...ys), larg: Math.ceil(Math.max(...xs) - Math.min(...xs)), alt: Math.ceil(Math.max(...ys) - Math.min(...ys)) };
    };
    let ppm = 8;
    let g = homog(ppm);
    if (!isFinite(g.larg) || g.larg <= 0 || g.larg * g.alt > 400e6) throw falha("Foto muito inclinada: fotografe com o celular paralelo à bancada.");
    if (g.larg * g.alt > MAX_PIXELS_RETIF) { ppm = ppm * Math.sqrt(MAX_PIXELS_RETIF / (g.larg * g.alt)); g = homog(ppm); }
    const Ht = mul3([1, 0, -g.xmin, 0, 1, -g.ymin, 0, 0, 1], g.h);
    const HtM = T(cv.matFromArray(3, 3, cv.CV_64F, Ht));
    const tam = new cv.Size(g.larg, g.alt);
    const ret = T(new cv.Mat());
    cv.warpPerspective(src, ret, HtM, tam, cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(0, 0, 0, 255));
    const um = T(new cv.Mat(H, W, cv.CV_8UC1, new cv.Scalar(255)));
    const valido = T(new cv.Mat());
    cv.warpPerspective(um, valido, HtM, tam, cv.INTER_NEAREST, cv.BORDER_CONSTANT, new cv.Scalar(0));
    const marc = cantos.map(([x, y]) => aplicaH(Ht, x, y));

    // 3) segmentação por distância de cor ao fundo (Lab)
    const rgb = T(new cv.Mat()), lab = T(new cv.Mat());
    cv.cvtColor(ret, rgb, cv.COLOR_RGBA2RGB);
    cv.GaussianBlur(rgb, rgb, new cv.Size(5, 5), 0);
    cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
    const valEro = T(new cv.Mat());
    const k15 = T(cv.Mat.ones(15, 15, cv.CV_8U));
    cv.erode(valido, valEro, k15);
    const L = lab.data, V = valEro.data, N = valEro.rows * valEro.cols;
    const passo = Math.max(1, Math.floor(N / 200000));
    const amostra = [[], [], []];
    for (let i = 0; i < N; i += passo) if (V[i]) { amostra[0].push(L[3 * i]); amostra[1].push(L[3 * i + 1]); amostra[2].push(L[3 * i + 2]); }
    const med = amostra.map((a) => { a.sort((x, y) => x - y); return a[a.length >> 1] || 0; });
    const dist = new Float32Array(N);
    let dmax = 1;
    for (let i = 0; i < N; i++) {
      if (!V[i]) continue;
      const d = Math.hypot(L[3 * i] - med[0], L[3 * i + 1] - med[1], L[3 * i + 2] - med[2]);
      dist[i] = d; if (d > dmax) dmax = d;
    }
    const hist = new Float64Array(256); let tot = 0;
    for (let i = 0; i < N; i++) if (V[i]) { hist[Math.min(255, Math.floor(dist[i] * 255 / dmax))]++; tot++; }
    const limiar = otsu(hist, tot) * dmax / 255;
    const mask = T(new cv.Mat(valEro.rows, valEro.cols, cv.CV_8UC1, new cv.Scalar(0)));
    const M = mask.data;
    for (let i = 0; i < N; i++) if (V[i] && dist[i] > limiar) M[i] = 255;
    // apaga o marcador (com folga)
    const cx0 = marc.reduce((s, q) => s + q[0], 0) / 4, cy0 = marc.reduce((s, q) => s + q[1], 0) / 4;
    const folga = marc.map(([x, y]) => [Math.round((x - cx0) * 1.35 + cx0), Math.round((y - cy0) * 1.35 + cy0)]);
    const poly = T(cv.matFromArray(4, 1, cv.CV_32SC2, folga.flat()));
    const pv = T(new cv.MatVector()); pv.push_back(poly);
    cv.fillPoly(mask, pv, new cv.Scalar(0));
    const k5 = T(cv.Mat.ones(5, 5, cv.CV_8U)), k9 = T(cv.Mat.ones(9, 9, cv.CV_8U));
    cv.morphologyEx(mask, mask, cv.MORPH_OPEN, k5);
    cv.morphologyEx(mask, mask, cv.MORPH_CLOSE, k9);

    // 4) contornos → tocos
    const conts = T(new cv.MatVector()), hier = T(new cv.Mat());
    cv.findContours(mask, conts, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    const tocos = [];
    for (let i = 0; i < conts.size(); i++) {
      const ct = conts.get(i);
      const r = cv.minAreaRect(ct);
      const area = cv.contourArea(ct);
      ct.delete();
      const w = r.size.width, h = r.size.height;
      const comp = Math.max(w, h) / ppm, diam = Math.min(w, h) / ppm;
      if (comp < 10 || diam < p.diamMin) continue;
      let status = classificar(comp, p), motivo = "";
      if (diam > p.diamMax) { status = "VERIFICAR"; motivo = "largura acima do esperado: tocos encostados/cruzados?"; }
      else if (area / Math.max(w * h, 1) < 0.6) { status = "VERIFICAR"; motivo = "contorno irregular: toco torto, sombra ou sobreposição?"; }
      tocos.push({ cx: r.center.x, cy: r.center.y, pts: cv.RotatedRect.points(r), comp: arred(comp), diam: arred(diam), status, motivo });
    }
    tocos.sort((a, b) => (Math.round(a.cy / (40 * ppm)) - Math.round(b.cy / (40 * ppm))) || (a.cx - b.cx));
    const custoMm = p.preco && p.compEletrodo ? p.preco / p.compEletrodo : null;
    tocos.forEach((t, i) => {
      t.n = i + 1;
      t.excesso = t.status === "DESPERDICIO" ? arred(t.comp - p.limite) : 0;
      t.custo = custoMm !== null ? Math.round(t.excesso * custoMm * 100) / 100 : null;
    });

    // 5) imagem anotada
    const vd = valido.data, rd = ret.data;
    for (let i = 0; i < N; i++) if (!vd[i]) { rd[4 * i] = 60; rd[4 * i + 1] = 60; rd[4 * i + 2] = 60; }
    const canv = $("canvasAnotado");
    cv.imshow(canv, ret);
    desenhar(canv.getContext("2d"), tocos, marc, ppm);

    const incerteza = 2 / (ladoPxFoto / p.marcador);
    const avisos = [];
    if (ladoPxFoto < 150) avisos.push(`O marcador ocupa só ${Math.round(ladoPxFoto)} px na foto: aproxime a câmera para reduzir o erro.`);
    if (incerteza > p.tol * 0.7) avisos.push(`Resolução insuficiente para ±${p.tol} mm (incerteza estimada ≈ ${incerteza.toFixed(1)} mm). Casos perto do limite podem estar mal classificados.`);
    if (!tocos.length) avisos.push("Nenhum toco detectado. Use fundo liso de cor contrastante e separe os tocos.");
    if (tocos.some((t) => t.status === "VERIFICAR")) avisos.push("Há tocos marcados como VERIFICAR (roxo): separe-os e fotografe de novo. Eles não entram na conta.");
    return { tocos, p, incerteza, escala: ladoPxFoto / p.marcador, avisos, custoMm, data: new Date() };
  } finally {
    lixo.forEach((m) => { try { m.delete(); } catch (_) {} });
  }
}

function otsu(hist, total) {
  let soma = 0; for (let i = 0; i < 256; i++) soma += i * hist[i];
  let sB = 0, wB = 0, melhor = 0, lim = 0;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sB += t * hist[t];
    const mB = sB / wB, mF = (soma - sB) / wF;
    const v = wB * wF * (mB - mF) ** 2;
    if (v > melhor) { melhor = v; lim = t; }
  }
  return lim;
}
const arred = (x) => Math.round(x * 10) / 10;
function classificar(comp, p) {
  if (comp > p.limite + p.tol) return "DESPERDICIO";
  if (comp < p.limite - p.tol) return "ABAIXO";
  return "OK";
}

function desenhar(ctx, tocos, marc, ppm) {
  ctx.lineWidth = Math.max(2, ppm * 0.35);
  ctx.strokeStyle = "#1f8fff";
  ctx.beginPath(); marc.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.stroke();
  const fs = Math.max(14, Math.round(ppm * 4.2));
  ctx.font = `700 ${fs}px system-ui, sans-serif`;
  ctx.textBaseline = "middle";
  tocos.forEach((t) => {
    ctx.strokeStyle = COR[t.status];
    ctx.lineWidth = Math.max(2, ppm * 0.4);
    ctx.beginPath(); t.pts.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.closePath(); ctx.stroke();
    const txt = `${t.n}: ${fmt(t.comp)}`;
    const x = t.cx + ppm * 4, y = t.cy;
    ctx.lineWidth = fs * 0.28; ctx.strokeStyle = "rgba(255,255,255,.95)"; ctx.strokeText(txt, x, y);
    ctx.fillStyle = COR[t.status]; ctx.fillText(txt, x, y);
  });
}

/* ---------- apresentação ---------- */
const fmt = (x, d = 1) => (x === null || x === undefined ? "—" : x.toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d }));
const brl = (x) => (x === null ? "—" : x.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));

function mostrar(r) {
  const { tocos, p } = r;
  const validos = tocos.filter((t) => t.status !== "VERIFICAR");
  const cont = { OK: 0, DESPERDICIO: 0, ABAIXO: 0, VERIFICAR: 0 };
  tocos.forEach((t) => cont[t.status]++);
  const conformes = cont.OK + cont.ABAIXO; // não desperdiçam material
  const pct = validos.length ? (100 * cont.OK) / validos.length : 0;
  const excesso = tocos.reduce((s, t) => s + t.excesso, 0);
  const custo = r.custoMm !== null ? tocos.reduce((s, t) => s + (t.custo || 0), 0) : null;
  const media = validos.length ? validos.reduce((s, t) => s + t.comp, 0) / validos.length : null;
  r.resumo = { cont, pct, excesso, custo, media };

  $("sec-result").classList.remove("oculto");
  let concl;
  if (!validos.length) concl = "Nenhum toco medido nesta foto.";
  else if (!cont.DESPERDICIO) concl = `Todos os ${validos.length} tocos medidos foram consumidos até o alvo de ${fmt(p.limite, 0)} mm. Nenhum desperdício.`;
  else concl = `${cont.DESPERDICIO} de ${validos.length} tocos foram descartados acima de ${fmt(p.limite + p.tol)} mm, ${fmt(excesso)} mm de eletrodo jogados fora` + (custo !== null ? ` (${brl(custo)}).` : ".");
  $("conclusao").textContent = concl;
  let ident = $("ident");
  if (!ident) { ident = document.createElement("p"); ident.id = "ident"; ident.className = "ident"; $("conclusao").after(ident); }
  ident.textContent = `Colaborador: ${rotuloColab(p.colaborador)} · ${r.data.toLocaleString("pt-BR")}`;

  const kpi = (v, r, ruim) => `<div class="kpi${ruim ? " ruim" : ""}"><div class="v">${v}</div><div class="r">${r}</div></div>`;
  $("kpis").innerHTML =
    kpi(`${fmt(pct, 0)}%`, `tocos no alvo (${cont.OK}/${validos.length})`, pct < 80) +
    kpi(cont.DESPERDICIO, "tocos com desperdício", cont.DESPERDICIO > 0) +
    kpi(`${fmt(excesso)} mm`, "excesso total", excesso > 0) +
    kpi(custo !== null ? brl(custo) : "—", custo !== null ? "custo do desperdício" : "informe preço e comprimento", custo > 0) +
    kpi(media !== null ? `${fmt(media)} mm` : "—", "comprimento médio") +
    kpi(`±${fmt(r.incerteza, 1)} mm`, "incerteza estimada da foto", r.incerteza > p.tol * 0.7);
  $("avisos").innerHTML = r.avisos.map((a) => `<div class="aviso">${a}</div>`).join("");

  $("grafico").innerHTML = grafico(tocos.filter((t) => t.status !== "VERIFICAR"), p, concl);
  $("tabela").querySelector("tbody").innerHTML = tocos.map((t) =>
    `<tr><td>${t.n}</td><td>${fmt(t.comp)}</td><td class="s-${t.status}">${ROTULO[t.status]}${t.motivo ? " — " + t.motivo : ""}</td><td>${t.excesso ? fmt(t.excesso) : "—"}</td><td>${t.custo ? brl(t.custo) : "—"}</td></tr>`).join("");
  $("sec-result").scrollIntoView({ behavior: "smooth" });
}

/* Barras horizontais ordenadas, cinza para OK, cor só no que pede ação, linha de referência no alvo. */
function grafico(tocos, p, titulo) {
  if (!tocos.length) return "";
  const ord = [...tocos].sort((a, b) => b.comp - a.comp);
  const larg = 760, esq = 46, dir = 70, topo = 52, alt = 18, gap = 6;
  const H = topo + ord.length * (alt + gap) + 24;
  const xmax = Math.max(p.limite * 1.6, ...ord.map((t) => t.comp)) * 1.05;
  const X = (v) => esq + (v / xmax) * (larg - esq - dir);
  const cor = (s) => (s === "DESPERDICIO" ? "#d0312d" : s === "ABAIXO" ? "#e69500" : "#b8c1cb");
  let s = `<svg viewBox="0 0 ${larg} ${H}" role="img" aria-label="${titulo}" font-family="system-ui,sans-serif">`;
  s += `<text x="0" y="18" font-size="15" font-weight="700" fill="#1f2a36">${cont(ord)}</text>`;
  s += `<text x="0" y="38" font-size="12" fill="#6b7785">Comprimento de cada toco (mm), do maior para o menor. Alvo: ${fmt(p.limite, 0)} ± ${fmt(p.tol)} mm.</text>`;
  ord.forEach((t, i) => {
    const y = topo + i * (alt + gap);
    s += `<text x="${esq - 6}" y="${y + alt / 2 + 4}" font-size="11" text-anchor="end" fill="#6b7785">nº ${t.n}</text>`;
    s += `<rect x="${esq}" y="${y}" width="${X(t.comp) - esq}" height="${alt}" fill="${cor(t.status)}"/>`;
    s += `<text x="${X(t.comp) + 5}" y="${y + alt / 2 + 4}" font-size="11" fill="${t.status === "OK" ? "#6b7785" : cor(t.status)}" font-weight="${t.status === "OK" ? 400 : 700}">${fmt(t.comp)}</text>`;
  });
  const xa = X(p.limite);
  s += `<rect x="${X(p.limite - p.tol)}" y="${topo - 4}" width="${X(p.limite + p.tol) - X(p.limite - p.tol)}" height="${H - topo - 16}" fill="#2e8b3e" opacity=".10"/>`;
  s += `<line x1="${xa}" x2="${xa}" y1="${topo - 6}" y2="${H - 14}" stroke="#2e8b3e" stroke-width="1.5" stroke-dasharray="4 3"/>`;
  s += `<text x="${xa}" y="${H - 2}" font-size="11" text-anchor="middle" fill="#2e8b3e">alvo ${fmt(p.limite, 0)} mm</text>`;
  return s + "</svg>";
  function cont(o) {
    const d = o.filter((t) => t.status === "DESPERDICIO").length;
    return d ? `${d} de ${o.length} tocos acima do limite: o desperdício está nas barras vermelhas` : `Todos os ${o.length} tocos dentro do alvo ou abaixo`;
  }
}

function baixarCsv() {
  if (!ultimo) return;
  const r = ultimo, p = r.p;
  const dt = r.data.toLocaleString("pt-BR");
  const linhas = [["n", "comprimento_mm", "diametro_mm", "status", "excesso_mm", "custo_R$", "motivo", "alvo_mm", "tolerancia_mm", "colaborador", "matricula", "empresa", "data_hora", "foto"].join(";")];
  const n = (x) => (x === null || x === undefined ? "" : String(x).replace(".", ","));
  r.tocos.forEach((t) => linhas.push([t.n, n(t.comp), n(t.diam), ROTULO[t.status], n(t.excesso), n(t.custo), t.motivo, n(p.limite), n(p.tol), p.colaborador.nome, p.colaborador.matricula, p.colaborador.empresa, dt, r.nome].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")));
  const blob = new Blob(["﻿" + linhas.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = r.nome.replace(/\.[^.]+$/, "") + "_tocos.csv";
  a.click();
}

/* ---------- colaboradores (nome obrigatório; matrícula e empresa puxadas do cadastro) ---------- */
const CHAVE_CAD = "vt_colaboradores";
const CHAVE_CFG = "vt_planilha";
const CHAVE_FILA = "vt_fila_medicoes";
let cadastro = [];
let editando = null; // nome (original) em edição

const limpa = (s) => String(s ?? "").trim().replace(/\s+/g, " ");
const chaveNome = (s) => limpa(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const rotuloColab = (s) => [s.nome, s.matricula && `mat. ${s.matricula}`, s.empresa].filter(Boolean).join(" · ");

function validarRegistro(o) {
  const r = { nome: limpa(o?.nome), matricula: limpa(o?.matricula), empresa: limpa(o?.empresa), ativo: o?.ativo !== false };
  return r.nome ? r : null;
}
function salvarCache() { localStorage.setItem(CHAVE_CAD, JSON.stringify(cadastro)); }
function colaboradorSelecionado() {
  const k = chaveNome($("colabNome").value);
  return k ? cadastro.find((s) => s.ativo && chaveNome(s.nome) === k) || null : null;
}
function msgCad(t, tipo = "") { $("msgCadastro").textContent = t; $("msgCadastro").className = "status" + (tipo ? " " + tipo : ""); }

/* ---- conexão com a planilha (Apps Script) ---- */
function cfg() { try { return JSON.parse(localStorage.getItem(CHAVE_CFG)) || null; } catch (_) { return null; } }
const conectado = () => { const c = cfg(); return !!(c && c.url && c.chave); };

async function api(acao, dados = null) {
  const c = cfg();
  if (!c) throw new Error("Planilha não configurada.");
  let resp;
  if (dados === null) {
    const u = new URL(c.url);
    u.searchParams.set("acao", acao); u.searchParams.set("chave", c.chave);
    resp = await fetch(u, { method: "GET", redirect: "follow" });
  } else {
    // text/plain evita a requisição de pré-verificação (CORS), que o Apps Script não atende
    resp = await fetch(c.url, { method: "POST", redirect: "follow", headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ acao, chave: c.chave, ...dados }) });
  }
  if (!resp.ok) throw new Error(`A planilha respondeu HTTP ${resp.status}.`);
  let j;
  try { j = await resp.json(); } catch (_) { throw new Error("Resposta inesperada. Confira se a implantação está com acesso \"Qualquer pessoa\"."); }
  if (!j.ok) throw new Error(j.erro || "Erro na planilha.");
  return j;
}

function renderPlanilha() {
  const c = cfg(), b = $("badgePlanilha");
  b.textContent = conectado() ? "conectada" : "não conectada (modo local)";
  b.className = "badge " + (conectado() ? "on" : "off");
  if (c) { $("cfgUrl").value = c.url || ""; $("cfgChave").value = c.chave || ""; }
  $("btnAtualizarCad").style.display = conectado() ? "" : "none";
  $("blocoRegistro").style.display = conectado() ? "" : "none";
}

$("btnTestarCfg").addEventListener("click", async () => {
  const url = limpa($("cfgUrl").value), chave = limpa($("cfgChave").value);
  const msg = (t, tipo = "") => { $("msgPlanilha").textContent = t; $("msgPlanilha").className = "status" + (tipo ? " " + tipo : ""); };
  if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) return msg("Informe a URL do aplicativo da web do Apps Script (termina em /exec).", "erro");
  if (!chave) return msg("Informe a chave de acesso.", "erro");
  localStorage.setItem(CHAVE_CFG, JSON.stringify({ url, chave }));
  msg("Testando…");
  try {
    const j = await api("ping");
    msg(`Conectado à planilha "${j.planilha}".`, "okmsg");
    renderPlanilha();
    await sincronizarCadastro(true);
    enviarFila();
  } catch (err) {
    msg("Falha na conexão: " + err.message, "erro");
    renderPlanilha();
  }
});
$("btnDesconectar").addEventListener("click", () => {
  localStorage.removeItem(CHAVE_CFG);
  $("cfgUrl").value = ""; $("cfgChave").value = "";
  $("msgPlanilha").textContent = "Desconectado. O app volta a usar só o cadastro deste aparelho.";
  renderPlanilha();
});
$("btnLinkCfg").addEventListener("click", async () => {
  const c = cfg();
  if (!c) { $("msgPlanilha").textContent = "Salve e teste a conexão primeiro."; return; }
  // vai no fragmento (#): não é enviado a nenhum servidor ao abrir o link
  const link = location.href.split("#")[0] + "#cfg=" + btoa(unescape(encodeURIComponent(JSON.stringify(c))));
  try { await navigator.clipboard.writeText(link); $("msgPlanilha").textContent = "Link copiado. Envie apenas para quem vai usar o app."; }
  catch (_) { prompt("Copie o link de configuração:", link); }
});
function lerLinkConfiguracao() {
  const m = location.hash.match(/cfg=([^&]+)/);
  if (!m) return;
  try {
    const c = JSON.parse(decodeURIComponent(escape(atob(m[1]))));
    if (c.url && c.chave) localStorage.setItem(CHAVE_CFG, JSON.stringify({ url: c.url, chave: c.chave }));
  } catch (_) {}
  history.replaceState(null, "", location.pathname + location.search); // tira a chave da barra de endereço
}

/* ---- cadastro ---- */
async function sincronizarCadastro(avisar = false) {
  if (!conectado()) return;
  try {
    const j = await api("colaboradores");
    cadastro = j.colaboradores.map(validarRegistro).filter(Boolean);
    salvarCache(); renderCadastro();
    if (avisar) msgCad(`Cadastro atualizado da planilha: ${cadastro.filter((s) => s.ativo).length} colaborador(es) ativo(s).`, "okmsg");
  } catch (err) {
    msgCad("Não foi possível ler a planilha (" + err.message + "). Usando a última cópia salva neste aparelho.", "erro");
  }
}

async function gravarColaborador(reg, nomeOriginal = null) {
  if (conectado()) {
    const j = await api("colaborador", { colaborador: reg, nomeOriginal });
    cadastro = j.colaboradores.map(validarRegistro).filter(Boolean);
  } else {
    const kNovo = chaveNome(reg.nome), kOrig = chaveNome(nomeOriginal || reg.nome);
    if (cadastro.some((s) => chaveNome(s.nome) === kNovo && chaveNome(s.nome) !== kOrig)) throw new Error(`Já existe um colaborador chamado "${reg.nome}". Diferencie pelo sobrenome.`);
    const atual = cadastro.find((s) => chaveNome(s.nome) === kOrig);
    if (!nomeOriginal && atual) throw new Error(`"${reg.nome}" já está cadastrado. Use Editar ou Reativar.`);
    if (atual) Object.assign(atual, reg); else cadastro.push(reg);
  }
  salvarCache(); renderCadastro();
}

function renderCadastro() {
  cadastro.sort((a, b) => (b.ativo - a.ativo) || a.nome.localeCompare(b.nome, "pt-BR"));
  const ativos = cadastro.filter((s) => s.ativo);
  $("qtdCadastro").textContent = `${ativos.length} ativo(s)`;

  const tb = $("tabCadastro").querySelector("tbody");
  tb.innerHTML = "";
  cadastro.forEach((s) => {
    const tr = document.createElement("tr");
    if (!s.ativo) tr.className = "inativo";
    [s.nome, s.matricula || "—", s.empresa || "—", s.ativo ? "Ativo" : "Inativo"].forEach((v) => { const td = document.createElement("td"); td.textContent = v; tr.appendChild(td); });
    const td = document.createElement("td");
    const bE = document.createElement("button"); bE.type = "button"; bE.className = "link"; bE.textContent = "Editar";
    bE.onclick = () => iniciarEdicao(s.nome);
    const bA = document.createElement("button"); bA.type = "button"; bA.className = "link"; bA.textContent = s.ativo ? "Inativar" : "Reativar";
    bA.onclick = async () => {
      try { await gravarColaborador({ ...s, ativo: !s.ativo }, s.nome); msgCad(`${s.nome} ${s.ativo ? "inativado" : "reativado"}.`, "okmsg"); }
      catch (err) { msgCad(err.message, "erro"); }
    };
    td.append(bE, bA); tr.appendChild(td); tb.appendChild(tr);
  });
  $("tabCadastro").style.display = cadastro.length ? "" : "none";

  const dlE = $("listaEmpresas"); dlE.innerHTML = "";
  [...new Set(cadastro.map((s) => s.empresa).filter(Boolean))].sort().forEach((e) => { const o = document.createElement("option"); o.value = e; dlE.appendChild(o); });
  const dlN = $("listaNomes"); dlN.innerHTML = "";
  ativos.forEach((s) => { const o = document.createElement("option"); o.value = s.nome; o.label = [s.matricula, s.empresa].filter(Boolean).join(" · "); dlN.appendChild(o); });

  if (!ativos.length) $("detCadastro").open = true;
  atualizarColab();
}

function atualizarColab() {
  const s = colaboradorSelecionado();
  $("colabMatricula").textContent = s ? (s.matricula || "não cadastrada") : "—";
  $("colabEmpresa").textContent = s ? (s.empresa || "não cadastrada") : "—";
  atualizarBloqueio();
}

function atualizarBloqueio() {
  const s = colaboradorSelecionado();
  const pronto = !!cv && !!s;
  $("arquivo").disabled = !pronto;
  $("btnExemplo").disabled = !pronto;
  $("btnFoto").classList.toggle("desabilitado", !pronto);
  $("colabNome").classList.toggle("pendente", !s);
  if (!cv) return; // mensagem de carregamento continua
  const digitado = limpa($("colabNome").value);
  if (!cadastro.some((x) => x.ativo)) setStatus("Cadastre ao menos um colaborador (seção acima) para liberar a medição.", true);
  else if (!s && digitado) setStatus(`"${digitado}" não está no cadastro de colaboradores ativos. Escolha um nome da lista ou cadastre-o.`, true);
  else if (!s) setStatus("Informe o nome do colaborador que devolveu os tocos para liberar a foto.", true);
  else setStatus("Pronto. Tire ou escolha uma foto dos tocos com o marcador.");
}

function iniciarEdicao(nome) {
  const s = cadastro.find((x) => x.nome === nome); if (!s) return;
  editando = s.nome;
  $("cadNome").value = s.nome; $("cadMatricula").value = s.matricula; $("cadEmpresa").value = s.empresa;
  $("btnSalvarCad").textContent = "Salvar alteração";
  $("btnCancelarCad").classList.remove("oculto");
  $("cadNome").focus();
}
function limparForm() {
  editando = null;
  $("formCadastro").reset();
  $("btnSalvarCad").textContent = "Salvar";
  $("btnCancelarCad").classList.add("oculto");
}
$("btnCancelarCad").addEventListener("click", () => { limparForm(); msgCad(""); });

$("formCadastro").addEventListener("submit", async (e) => {
  e.preventDefault();
  const r = validarRegistro({ nome: $("cadNome").value, matricula: $("cadMatricula").value, empresa: $("cadEmpresa").value });
  if (!r) return msgCad("O nome é obrigatório.", "erro");
  if (editando) r.ativo = cadastro.find((x) => x.nome === editando)?.ativo !== false;
  $("btnSalvarCad").disabled = true;
  try {
    await gravarColaborador(r, editando);
    msgCad(`${r.nome} ${editando ? "atualizado" : "cadastrado"}${conectado() ? " na planilha" : " neste aparelho"}.`, "okmsg");
    limparForm();
  } catch (err) { msgCad(err.message, "erro"); }
  finally { $("btnSalvarCad").disabled = false; }
});

$("btnAtualizarCad").addEventListener("click", () => sincronizarCadastro(true));
$("colabNome").addEventListener("input", atualizarColab);
$("colabNome").addEventListener("change", () => {
  const s = colaboradorSelecionado();
  if (s) $("colabNome").value = s.nome; // corrige maiúsculas/acentos para o nome cadastrado
  atualizarColab();
});

/* ---- registro das medições na planilha (com fila para quando estiver sem internet) ---- */
function fila() { try { return JSON.parse(localStorage.getItem(CHAVE_FILA)) || []; } catch (_) { return []; } }
function salvarFila(f) { localStorage.setItem(CHAVE_FILA, JSON.stringify(f)); }
function msgReg(t, tipo = "") { $("msgRegistro").textContent = t; $("msgRegistro").className = "status" + (tipo ? " " + tipo : ""); }

function montarMedicao(r) {
  const p = r.p, rs = r.resumo;
  const validos = r.tocos.filter((t) => t.status !== "VERIFICAR").length;
  return {
    id: r.id, dataHora: r.data.toISOString(), foto: r.nome,
    nome: p.colaborador.nome, matricula: p.colaborador.matricula, empresa: p.colaborador.empresa,
    alvo: p.limite, tolerancia: p.tol, incerteza: arred(r.incerteza),
    resumo: { medidos: validos, ok: rs.cont.OK, desperdicio: rs.cont.DESPERDICIO, abaixo: rs.cont.ABAIXO, verificar: rs.cont.VERIFICAR,
      pctAlvo: Math.round(rs.pct * 10) / 10, excessoMm: arred(rs.excesso), custo: rs.custo === null ? null : Math.round(rs.custo * 100) / 100,
      mediaMm: rs.media === null ? null : arred(rs.media) },
    tocos: r.tocos.map((t) => ({ n: t.n, comprimento: t.comp, status: ROTULO[t.status], excesso: t.excesso, custo: t.custo })),
  };
}

$("btnRegistrar").addEventListener("click", async () => {
  if (!ultimo) return;
  if (ultimo.registrado) return msgReg("Esta medição já foi registrada.", "okmsg");
  const med = montarMedicao(ultimo);
  $("btnRegistrar").disabled = true;
  msgReg("Enviando…");
  try {
    const j = await api("medicao", { medicao: med });
    ultimo.registrado = true;
    msgReg(j.duplicado ? "Esta medição já estava na planilha." : `Registrado na planilha (${med.tocos.length} tocos).`, "okmsg");
  } catch (err) {
    const f = fila(); if (!f.some((x) => x.id === med.id)) { f.push(med); salvarFila(f); }
    ultimo.registrado = true;
    msgReg(`Sem conexão com a planilha (${err.message}). A medição ficou guardada neste aparelho e será enviada automaticamente (${fila().length} pendente(s)).`, "erro");
  } finally { $("btnRegistrar").disabled = false; }
});

async function enviarFila() {
  if (!conectado()) return;
  let f = fila(); if (!f.length) return;
  for (const med of [...f]) {
    try { await api("medicao", { medicao: med }); f = f.filter((x) => x.id !== med.id); salvarFila(f); }
    catch (_) { break; } // continua sem internet; tenta de novo depois
  }
  if (!f.length && $("msgRegistro").classList.contains("erro")) msgReg("Medições pendentes enviadas para a planilha.", "okmsg");
}
window.addEventListener("online", enviarFila);

/* ---- inicialização ---- */
lerLinkConfiguracao();
try { cadastro = (JSON.parse(localStorage.getItem(CHAVE_CAD)) || []).map(validarRegistro).filter(Boolean); } catch (_) { cadastro = []; }
renderPlanilha();
renderCadastro();
sincronizarCadastro().then(enviarFila);
