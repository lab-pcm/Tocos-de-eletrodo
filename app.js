/* Verificador de tocos de eletrodo — processamento 100% no navegador com OpenCV.js
 * Mesma lógica da skill medir-tocos-eletrodo (scripts/medir_tocos.py). */
"use strict";

let cv = null;
let lote = null;     // lote atual: colaborador, quantidade entregue e as fotos (amostra) dos tocos devolvidos
let fotoSel = 0;     // índice da foto mostrada em detalhe
let processando = false;
const $ = (id) => document.getElementById(id);
const CAMPOS = ["limite", "tolerancia", "marcador", "precoKg", "eletrodosKg", "compEletrodo"];
const COR = { OK: "#2e8b3e", DESPERDICIO: "#d0312d", ABAIXO: "#e69500", VERIFICAR: "#9b4dca" };
const ROTULO = { OK: "OK", DESPERDICIO: "Desperdício", ABAIXO: "Abaixo do alvo", VERIFICAR: "Verificar" };
const MAX_LADO_FOTO = 3200;      // px; reduz fotos enormes para caber na memória do celular
const MAX_PIXELS_RETIF = 16e6;   // limite da imagem retificada
const EXT_IMAGEM = /\.(jpe?g|png|webp|bmp|gif|heic|heif|tiff?)$/i;
const TOCOS_POR_FOTO = 20;       // referência do guia de foto (15 a 25), usada para dizer quantas fotos faltam
const META_FAIXA = 0.25;         // faixa de confiança desejada: ±25% do valor central

/* ---------- inicialização ---------- */
CAMPOS.forEach((c) => {
  const v = localStorage.getItem("vt_" + c);
  if (v !== null && v !== "") $(c).value = v;
  $(c).addEventListener("change", () => { localStorage.setItem("vt_" + c, $(c).value); atualizarCustoInfo(); renderLote(); });
});
localStorage.removeItem("vt_preco"); // campo antigo em R$/un, substituído por R$/kg e un/kg
["entregues", "refLote"].forEach((c) => $(c).addEventListener("input", () => renderLote()));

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

/* ---------- entrada das fotos: câmera, arquivos, pasta inteira ou arrastar e soltar ---------- */
["arquivo", "arquivos", "pasta"].forEach((id) => $(id).addEventListener("change", (e) => {
  const fs = [...e.target.files];
  e.target.value = "";
  adicionarFotos(fs);
}));
if (!("webkitdirectory" in document.createElement("input"))) $("btnPasta").style.display = "none";
$("btnExemplo").addEventListener("click", async () => {
  const r = await fetch("assets/foto_exemplo.jpg");
  const b = await r.blob();
  adicionarFotos([new File([b], "foto_exemplo.jpg", { type: "image/jpeg", lastModified: 0 })]);
});
const zona = $("sec-foto");
["dragenter", "dragover"].forEach((ev) => zona.addEventListener(ev, (e) => { e.preventDefault(); zona.classList.add("arrastando"); }));
["dragleave", "drop"].forEach((ev) => zona.addEventListener(ev, (e) => { e.preventDefault(); if (ev === "drop" || e.target === zona) zona.classList.remove("arrastando"); }));
zona.addEventListener("drop", (e) => adicionarFotos([...(e.dataTransfer?.files || [])]));

$("btnCsv").addEventListener("click", baixarCsv);
$("btnImg").addEventListener("click", () => {
  const f = lote?.fotos[fotoSel]; if (!f) return;
  const a = document.createElement("a");
  a.href = f.imgUrl;
  a.download = f.nome.replace(/\.[^.]+$/, "") + "_anotada.jpg";
  a.click();
});
$("btnNovoLote").addEventListener("click", () => {
  if (lote && lote.fotos.some((f) => !f.registrado) && conectado() &&
      !window.confirm("Há fotos deste lote que ainda não foram registradas na planilha. Iniciar um novo lote mesmo assim?")) return;
  novoLote(true);
});

/* ---------- lote ---------- */
const novoId = () => Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);

function novoLote(limparCampos = false) {
  if (lote) lote.fotos.forEach((f) => URL.revokeObjectURL(f.imgUrl));
  lote = null; fotoSel = 0;
  if (limparCampos) { $("entregues").value = ""; $("refLote").value = ""; }
  $("sec-result").classList.add("oculto");
  msgReg("");
  if (cv) atualizarBloqueio();
}

async function adicionarFotos(arquivos) {
  if (!cv || processando) return;
  const colab = colaboradorSelecionado();
  if (!colab) { atualizarBloqueio(); return; }
  const imgs = arquivos.filter((f) => (f.type || "").startsWith("image/") || EXT_IMAGEM.test(f.name || ""))
    .sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name, "pt-BR", { numeric: true }));
  if (!imgs.length) { setStatus("Nenhuma imagem encontrada nos arquivos escolhidos (use JPG ou PNG).", true); return; }

  // lote é de um colaborador: trocar o nome começa um lote novo
  if (lote && chaveNome(lote.colaborador.nome) !== chaveNome(colab.nome)) novoLote();
  if (!lote) lote = { id: novoId(), colaborador: { ...colab }, fotos: [], falhas: [], criado: new Date() };

  processando = true; atualizarBloqueio();
  let novas = 0, repetidas = 0;
  try {
    for (let i = 0; i < imgs.length; i++) {
      const f = imgs[i];
      const assinatura = `${f.name}|${f.size}|${f.lastModified}`;
      // a mesma foto duas vezes contaria os mesmos tocos em dobro e distorceria a amostra
      if (lote.fotos.some((x) => x.assinatura === assinatura)) { repetidas++; continue; }
      setStatus(imgs.length > 1 ? `Processando foto ${i + 1} de ${imgs.length}: ${f.name}…` : "Processando…");
      await new Promise((r) => setTimeout(r, 30)); // deixa a tela atualizar
      try {
        const res = await processarArquivo(f, f.name);
        res.assinatura = assinatura;
        lote.fotos.push(res);
        lote.falhas = lote.falhas.filter((x) => x.nome !== f.name);
        novas++;
      } catch (err) {
        console.error(err);
        const msg = err.mensagem || (/decode|source image|InvalidState/i.test(String(err.message || err))
          ? "formato não suportado pelo navegador (HEIC? salve como JPG)" : "erro ao processar: " + (err.message || err));
        if (!lote.falhas.some((x) => x.nome === f.name)) lote.falhas.push({ nome: f.name, motivo: msg });
      }
    }
  } finally { processando = false; atualizarBloqueio(); }

  if (novas) fotoSel = lote.fotos.length - 1;
  if (!lote.fotos.length && !lote.falhas.length) { lote = null; return; }
  renderLote(true);
  const partes = [];
  if (novas) partes.push(`${novas} foto(s) adicionada(s) ao lote`);
  if (repetidas) partes.push(`${repetidas} já estava(m) no lote e foi(ram) ignorada(s)`);
  const falhasAgora = lote.falhas.length;
  if (falhasAgora) partes.push(`${falhasAgora} com erro (veja a lista de fotos)`);
  setStatus(partes.join("; ") + `. Total no lote: ${lote.fotos.length} foto(s).`, !novas && falhasAgora > 0);
}

async function processarArquivo(blob, nome) {
  const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" });
  const esc = Math.min(1, MAX_LADO_FOTO / Math.max(bmp.width, bmp.height));
  const cvs = document.createElement("canvas");
  cvs.width = Math.round(bmp.width * esc);
  cvs.height = Math.round(bmp.height * esc);
  cvs.getContext("2d").drawImage(bmp, 0, 0, cvs.width, cvs.height);
  bmp.close?.();
  const res = medir(cvs, lerParametros());
  res.nome = nome;
  res.id = novoId();
  // guarda a imagem anotada como JPEG (bem menor que o canvas) para navegar entre as fotos do lote
  const img = await new Promise((r) => res.canvas.toBlob(r, "image/jpeg", 0.85));
  res.imgUrl = URL.createObjectURL(img);
  res.canvas.width = res.canvas.height = 0; delete res.canvas;
  return res;
}

function lerParametros() {
  const n = (id, d) => { const v = parseFloat(String($(id).value).replace(",", ".")); return isFinite(v) ? v : d; };
  return {
    limite: n("limite", 44), tol: n("tolerancia", 1), marcador: n("marcador", 50),
    colaborador: { ...colaboradorSelecionado() }, // cópia: editar o cadastro depois não altera medições já feitas
    diamMin: 1.5, diamMax: 9.0,
  };
}

/* Parâmetros de custo: o eletrodo é comprado por kg. Custo por mm = (R$/kg ÷ un/kg) ÷ comprimento do eletrodo novo.
 * Premissa: custo uniforme ao longo do comprimento (a pega nua pesa um pouco menos por mm: leve superestimativa). */
function lerCusto() {
  const n = (id) => { const v = parseFloat(String($(id).value).replace(",", ".")); return isFinite(v) && v > 0 ? v : null; };
  const precoKg = n("precoKg"), eletrodosKg = n("eletrodosKg"), comp = n("compEletrodo");
  const precoUn = precoKg && eletrodosKg ? precoKg / eletrodosKg : null;
  return { precoKg, eletrodosKg, comp, precoUn, custoMm: precoUn && comp ? precoUn / comp : null };
}
function atualizarCustoInfo() {
  const c = lerCusto();
  const el = $("custoInfo");
  if (!c.precoUn) { el.textContent = "Informe o preço por kg e os eletrodos por kg para calcular o custo."; return; }
  el.innerHTML = `Preço por eletrodo: <b>${brl(c.precoUn, 3)}</b>` +
    (c.custoMm ? ` · custo por mm: <b>${brl(c.custoMm, 5)}</b>` : ` · <b>informe o comprimento do eletrodo novo</b> para converter mm em R$`);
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

    // 3) detecção por contraste lateral ao longo do eixo (detector.js) — mede o toco inteiro, revestimento + pega
    const achados = detectarTocos(cv, ret, valido, marc, ppm);
    const tocos = achados.tocos.map((d) => {
      let status = classificar(d.comp, p), motivo = "";
      if (d.naBorda) { status = "VERIFICAR"; motivo = "ponta encostada na borda da foto ou na folha do marcador"; }
      else if (d.diam > p.diamMax) { status = "VERIFICAR"; motivo = "largura acima do esperado: tocos encostados/cruzados?"; }
      return { pa: d.pa, pb: d.pb, comp: arred(d.comp), diam: arred(d.diam), status, motivo };
    });
    // o custo (R$) é aplicado depois, no lote (aplicarCusto), para usar sempre os parâmetros de preço atuais
    tocos.forEach((t, i) => {
      t.n = i + 1;
      t.excesso = t.status === "DESPERDICIO" ? arred(t.comp - p.limite) : 0;
      t.custo = null;
    });
    const N = ret.rows * ret.cols;

    // 5) imagem anotada
    const vd = valido.data, rd = ret.data;
    for (let i = 0; i < N; i++) if (!vd[i]) { rd[4 * i] = 60; rd[4 * i + 1] = 60; rd[4 * i + 2] = 60; }
    const canv = document.createElement("canvas"); // fora da tela: cada foto do lote guarda a sua imagem
    cv.imshow(canv, ret);
    desenhar(canv.getContext("2d"), tocos, marc, ppm);

    // incerteza no comprimento: borda de cada ponta (~1,5 px da foto) + escala do marcador (1 px no lado) sobre o alvo
    const ppmFoto = ladoPxFoto / p.marcador;
    const incerteza = Math.hypot(1.5 / ppmFoto, p.limite * 1.0 / ladoPxFoto);
    const avisos = [];
    if (achados.info.descartados) avisos.push(`${achados.info.descartados} objeto(s) de baixo contraste ignorado(s) (reflexo, beira da chapa ou sombra).`);
    if (ladoPxFoto < 150) avisos.push(`O marcador ocupa só ${Math.round(ladoPxFoto)} px na foto: aproxime a câmera para reduzir o erro.`);
    if (incerteza > p.tol * 0.7) avisos.push(`Resolução insuficiente para ±${p.tol} mm (incerteza estimada ≈ ${incerteza.toFixed(1)} mm). Casos perto do limite podem estar mal classificados.`);
    if (!tocos.length) avisos.push("Nenhum toco detectado. Use fundo liso e escuro (chapa), tocos separados e o marcador na mesma superfície.");
    if (tocos.some((t) => t.status === "VERIFICAR")) avisos.push("Há tocos marcados como VERIFICAR (roxo): separe-os e fotografe de novo. Eles não entram na conta.");
    return { tocos, p, incerteza, escala: ladoPxFoto / p.marcador, avisos, canvas: canv, data: new Date() };
  } finally {
    lixo.forEach((m) => { try { m.delete(); } catch (_) {} });
  }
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
  ctx.textBaseline = "top"; ctx.textAlign = "center";
  tocos.forEach((t) => {
    const [ax, ay] = t.pa, [bx, by] = t.pb;
    const L = Math.hypot(bx - ax, by - ay) || 1, nx = -(by - ay) / L, ny = (bx - ax) / L, h = ppm * 3.5;
    ctx.strokeStyle = COR[t.status]; ctx.lineWidth = Math.max(2, ppm * 0.4);
    ctx.beginPath();
    ctx.moveTo(ax, ay); ctx.lineTo(bx, by);                                   // comprimento medido
    ctx.moveTo(ax - nx * h, ay - ny * h); ctx.lineTo(ax + nx * h, ay + ny * h); // ponta A
    ctx.moveTo(bx - nx * h, by - ny * h); ctx.lineTo(bx + nx * h, by + ny * h); // ponta B
    ctx.stroke();
    const baixo = ay > by ? t.pa : t.pb;  // rótulo abaixo da ponta inferior
    const txt = `${t.n}: ${fmt(t.comp)}`, x = baixo[0], y = baixo[1] + ppm * 3;
    ctx.lineWidth = fs * 0.28; ctx.strokeStyle = "rgba(255,255,255,.95)"; ctx.strokeText(txt, x, y);
    ctx.fillStyle = COR[t.status]; ctx.fillText(txt, x, y);
  });
  ctx.textAlign = "start";
}


/* ---------- estatística da projeção ---------- */
// quantil t de Student bicaudal 95% (expansão de Cornish-Fisher; tabela exata para gl pequenos)
function t95(gl) {
  const tab = [0, 12.706, 4.303, 3.182, 2.776, 2.571];
  if (gl < 1) return NaN;
  if (gl <= 5) return tab[gl];
  const z = 1.959964;
  return z + (z ** 3 + z) / (4 * gl) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * gl ** 2) + (3 * z ** 7 + 19 * z ** 5 + 17 * z ** 3 - 15 * z) / (384 * gl ** 3);
}

/* Projeção do lote a partir da amostra.
 * Excesso de cada toco = comprimento − alvo se acima do limite, senão 0 (os zeros entram na média de propósito:
 * assim a média já carrega a proporção de tocos com desperdício e o tamanho do excesso).
 * Excesso projetado = N × média; faixa 95% = média ± t·s/√n·√((N−n)/(N−1)) (correção de população finita). */
function projetar(excessos, N, custo) {
  const n = excessos.length;
  if (!n || !N) return null;
  if (n > N) return { erro: `A amostra (${n} tocos) é maior que a quantidade entregue (${fmt(N, 0)}). Confira o número de eletrodos entregues.` };
  const media = excessos.reduce((a, b) => a + b, 0) / n;
  const s = n > 1 ? Math.sqrt(excessos.reduce((a, b) => a + (b - media) ** 2, 0) / (n - 1)) : null;
  const fpc = n >= N ? 0 : Math.sqrt((N - n) / (N - 1));
  const meia = s === null ? null : t95(n - 1) * s / Math.sqrt(n) * fpc;
  const faixa = meia === null ? null : [Math.max(0, media - meia), media + meia];
  const conv = (mmPorToco) => {
    const mm = N * mmPorToco;
    const eq = custo.comp ? mm / custo.comp : null;
    return { mm, eletrodos: eq, kg: eq !== null && custo.eletrodosKg ? eq / custo.eletrodosKg : null, rs: custo.custoMm ? mm * custo.custoMm : null };
  };
  // tamanho de amostra para a faixa ficar em ±25% do valor central (z = 1,96, com correção de população finita)
  let nNecessario = null;
  if (s && media > 0) {
    const n0 = (1.96 * s / (META_FAIXA * media)) ** 2;
    nNecessario = Math.min(N, Math.ceil(n0 / (1 + (n0 - 1) / N)));
  }
  return { n, N, media, s, faixa, relFaixa: meia !== null && media > 0 ? meia / media : null, nNecessario,
    central: conv(media), min: faixa ? conv(faixa[0]) : null, max: faixa ? conv(faixa[1]) : null };
}

/* ---------- apresentação ---------- */
const fmt = (x, d = 1) => (x === null || x === undefined || !isFinite(x) ? "—" : x.toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d }));
const brl = (x, d = 2) => (x === null || x === undefined ? "—" : x.toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: d, maximumFractionDigits: d }));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const kpi = (v, r, ruim, cls = "") => `<div class="kpi${ruim ? " ruim" : ""}${cls ? " " + cls : ""}"><div class="v">${v}</div><div class="r">${r}</div></div>`;

function resumir(tocos) {
  const validos = tocos.filter((t) => t.status !== "VERIFICAR");
  const cont = { OK: 0, DESPERDICIO: 0, ABAIXO: 0, VERIFICAR: 0 };
  tocos.forEach((t) => cont[t.status]++);
  const pct = validos.length ? (100 * cont.OK) / validos.length : 0;
  const excesso = tocos.reduce((s, t) => s + t.excesso, 0);
  const custo = tocos.length && tocos.every((t) => t.custo !== null) ? tocos.reduce((s, t) => s + t.custo, 0) : null;
  const media = validos.length ? validos.reduce((s, t) => s + t.comp, 0) / validos.length : null;
  return { validos, cont, pct, excesso, custo, media };
}

// recalcula R$ de cada toco com os parâmetros de preço atuais
function aplicarCusto(c) {
  lote.fotos.forEach((f) => {
    f.tocos.forEach((t) => { t.custo = c.custoMm ? Math.round(t.excesso * c.custoMm * 100) / 100 : null; });
    f.resumo = resumir(f.tocos);
  });
}

function lerEntregues() {
  const v = parseInt(String($("entregues").value).replace(/\D/g, ""), 10);
  return isFinite(v) && v > 0 ? v : null;
}

function renderLote(rolar = false) {
  if (!lote || (!lote.fotos.length && !lote.falhas.length)) { $("sec-result").classList.add("oculto"); return; }
  const c = lerCusto(), N = lerEntregues();
  aplicarCusto(c);
  const todos = lote.fotos.flatMap((f) => f.tocos);
  const am = resumir(todos);
  const n = am.validos.length;
  const pj = N ? projetar(am.validos.map((t) => t.excesso), N, c) : null;
  const p = lote.fotos[0]?.p || lerParametros();
  lote.calc = { custo: c, N, ref: limpa($("refLote").value), amostra: am, proj: pj && !pj.erro ? pj : null };

  $("sec-result").classList.remove("oculto");

  // 1) mensagem principal: a projeção, quando há quantidade entregue; senão, o que a amostra mostra
  let concl;
  if (!n) concl = "Nenhum toco válido medido neste lote ainda.";
  else if (pj && !pj.erro && pj.central.rs !== null) {
    concl = am.cont.DESPERDICIO
      ? `Projeção para ${fmt(N, 0)} eletrodos entregues: ${brl(pj.central.rs)} de desperdício` +
        (pj.min ? ` (entre ${brl(pj.min.rs)} e ${brl(pj.max.rs)})` : "") +
        `, o equivalente a ${fmt(pj.central.eletrodos, 0)} eletrodos ou ${fmt(pj.central.kg, 1)} kg jogados fora.`
      : `Nenhum dos ${n} tocos medidos passou do limite: o desperdício projetado para os ${fmt(N, 0)} eletrodos entregues é baixo (estimativa R$ 0,00).`;
  } else if (!am.cont.DESPERDICIO) concl = `Todos os ${n} tocos medidos foram consumidos até o alvo de ${fmt(p.limite, 0)} mm. Nenhum desperdício.`;
  else concl = `${am.cont.DESPERDICIO} de ${n} tocos foram descartados acima de ${fmt(p.limite + p.tol)} mm, ${fmt(am.excesso)} mm de eletrodo jogados fora` +
    (am.custo !== null ? ` (${brl(am.custo)}).` : ".");
  $("conclusao").textContent = concl;
  $("ident").textContent = `Colaborador: ${rotuloColab(lote.colaborador)}` + (lote.calc.ref ? ` · lote: ${lote.calc.ref}` : "") +
    ` · ${lote.fotos.length} foto(s) · marcador de ${fmt(p.marcador)} mm · ${lote.criado.toLocaleString("pt-BR")}`;

  // 2) KPIs da projeção
  const av = [];
  if (!N) av.push("Informe os <b>eletrodos entregues no lote</b> (seção 2) para projetar o custo do desperdício do lote inteiro.");
  else if (pj?.erro) av.push(pj.erro);
  else if (pj) {
    if (!c.custoMm) av.push("Informe o <b>comprimento do eletrodo novo</b> (seção 1) para converter a projeção em R$, kg e eletrodos.");
    if (n < 30) av.push(`Amostra pequena (${n} tocos): a faixa da projeção fica larga. Meça pelo menos 30 tocos, de preferência todos os devolvidos.`);
    if (pj.relFaixa !== null && pj.relFaixa > META_FAIXA && pj.nNecessario > n) {
      const falta = pj.nNecessario - n;
      av.push(`A faixa da projeção é de ±${fmt(100 * pj.relFaixa, 0)}%. Para chegar a ±${fmt(100 * META_FAIXA, 0)}%, meça cerca de ${fmt(pj.nNecessario, 0)} tocos (mais ${fmt(falta, 0)}, ≈ ${Math.ceil(falta / TOCOS_POR_FOTO)} foto(s)).`);
    }
    if (!am.cont.DESPERDICIO) av.push("Nenhum toco da amostra passou do limite. Isso indica desperdício baixo no lote, mas não prova que ele é zero.");
  }
  if (lote.falhas.length) av.push(`${lote.falhas.length} foto(s) não entraram na amostra: ${lote.falhas.map((f) => `<b>${esc(f.nome)}</b> (${esc(f.motivo)})`).join("; ")}.`);
  $("avisosLote").innerHTML = av.map((a) => `<div class="aviso">${a}</div>`).join("");

  const ok = pj && !pj.erro;
  $("kpisProj").innerHTML = ok ? (
    kpi(pj.central.rs !== null ? brl(pj.central.rs) : "—", pj.central.rs !== null ? "custo projetado do desperdício" + (pj.min ? `<br><span class="faixa">faixa 95%: ${brl(pj.min.rs)} a ${brl(pj.max.rs)}</span>` : "") : "informe o comprimento do eletrodo", pj.central.rs > 0, "destaque") +
    kpi(pj.central.kg !== null ? `${fmt(pj.central.kg, 1)} kg` : "—", "eletrodo projetado jogado fora", pj.central.kg > 0) +
    kpi(pj.central.eletrodos !== null ? fmt(pj.central.eletrodos, 0) : "—", `eletrodos equivalentes (de ${fmt(N, 0)} entregues)`, pj.central.eletrodos > 0) +
    kpi(`${fmt(pj.media)} mm`, "excesso médio por toco (amostra)", pj.media > 0)) : "";
  $("graficoProj").innerHTML = ok && pj.min && pj.central.rs !== null && pj.central.rs > 0 ? graficoProjecao(pj) : "";

  // 3) amostra medida (soma das fotos)
  $("tituloAmostra").textContent = `Amostra medida: ${n} toco(s) válido(s) em ${lote.fotos.length} foto(s)`;
  $("kpis").innerHTML =
    kpi(`${fmt(am.pct, 0)}%`, `tocos no alvo (${am.cont.OK}/${n})`, am.pct < 80) +
    kpi(am.cont.DESPERDICIO, "tocos com desperdício", am.cont.DESPERDICIO > 0) +
    kpi(`${fmt(am.excesso)} mm`, "excesso total da amostra", am.excesso > 0) +
    kpi(am.custo !== null ? brl(am.custo) : "—", am.custo !== null ? "custo do desperdício da amostra" : "informe preço e comprimento", am.custo > 0) +
    kpi(am.media !== null ? `${fmt(am.media)} mm` : "—", "comprimento médio") +
    (am.cont.VERIFICAR ? kpi(am.cont.VERIFICAR, "tocos a verificar (fora da conta)", true) : "");

  // 4) fotos do lote
  if (fotoSel >= lote.fotos.length) fotoSel = Math.max(0, lote.fotos.length - 1);
  $("listaFotos").innerHTML = lote.fotos.map((f, i) => {
    const r = f.resumo;
    return `<div class="foto-item${i === fotoSel ? " sel" : ""}"><button type="button" class="link" data-ver="${i}">Foto ${i + 1}: ${esc(f.nome)}</button>` +
      `<span class="foto-info">${r.validos.length} toco(s)${r.cont.DESPERDICIO ? `, <b class="s-DESPERDICIO">${r.cont.DESPERDICIO} com desperdício</b>` : ""}${r.cont.VERIFICAR ? `, ${r.cont.VERIFICAR} a verificar` : ""}${f.registrado ? " · registrada" : ""}</span>` +
      (f.registrado ? "" : `<button type="button" class="link" data-remover="${i}" title="Tirar esta foto do lote">remover</button>`) + `</div>`;
  }).join("") + lote.falhas.map((f) => `<div class="foto-item falha"><span>${esc(f.nome)}</span><span class="foto-info">não processada: ${esc(f.motivo)}</span></div>`).join("");
  $("listaFotos").querySelectorAll("[data-ver]").forEach((b) => b.onclick = () => { fotoSel = +b.dataset.ver; renderLote(); $("detalheFoto").scrollIntoView({ behavior: "smooth" }); });
  $("listaFotos").querySelectorAll("[data-remover]").forEach((b) => b.onclick = () => {
    const [f] = lote.fotos.splice(+b.dataset.remover, 1);
    URL.revokeObjectURL(f.imgUrl);
    renderLote();
  });
  renderFoto();
  if (rolar) $("sec-result").scrollIntoView({ behavior: "smooth" });
}

function renderFoto() {
  const f = lote.fotos[fotoSel];
  $("detalheFoto").classList.toggle("oculto", !f);
  if (!f) return;
  const { tocos, p } = f;
  $("tituloFoto").textContent = `Foto ${fotoSel + 1} de ${lote.fotos.length}: ${f.nome}`;
  $("avisos").innerHTML = [`Incerteza estimada desta foto: ±${fmt(f.incerteza, 1)} mm.`, ...f.avisos].map((a) => `<div class="aviso">${a}</div>`).join("");
  $("imgAnotada").src = f.imgUrl;
  $("grafico").innerHTML = grafico(tocos.filter((t) => t.status !== "VERIFICAR"), p);
  $("tabela").querySelector("tbody").innerHTML = tocos.map((t) =>
    `<tr><td>${t.n}</td><td>${fmt(t.comp)}</td><td class="s-${t.status}">${ROTULO[t.status]}${t.motivo ? " — " + t.motivo : ""}</td><td>${t.excesso ? fmt(t.excesso) : "—"}</td><td>${t.custo ? brl(t.custo) : "—"}</td></tr>`).join("");
}

/* Projeção: um único intervalo (cinza) com a estimativa central destacada. Rótulos diretos, sem eixo, grade ou legenda:
 * o que importa é o valor provável e quanto ele pode variar. */
function graficoProjecao(pj) {
  const larg = 760, esq = 20, dir = 20, alt = 120;
  const xmax = pj.max.rs * 1.08;
  const X = (v) => esq + (v / xmax) * (larg - esq - dir);
  const y = 74;
  let s = `<svg viewBox="0 0 ${larg} ${alt}" role="img" aria-label="Custo projetado do desperdício com faixa de 95%" font-family="system-ui,sans-serif">`;
  s += `<text x="0" y="16" font-size="14" font-weight="700" fill="#1f2a36">O desperdício do lote deve ficar perto de ${brl(pj.central.rs)}</text>`;
  s += `<text x="0" y="34" font-size="12" fill="#6b7785">Custo projetado (R$) para ${fmt(pj.N, 0)} eletrodos entregues, com faixa de 95% de confiança, a partir de ${pj.n} tocos medidos.</text>`;
  s += `<line x1="${X(0)}" x2="${X(xmax / 1.08)}" y1="${y}" y2="${y}" stroke="#e3e8ed" stroke-width="2"/>`;
  s += `<rect x="${X(pj.min.rs)}" y="${y - 9}" width="${Math.max(2, X(pj.max.rs) - X(pj.min.rs))}" height="18" rx="3" fill="#b8c1cb"/>`;
  s += `<circle cx="${X(pj.central.rs)}" cy="${y}" r="8" fill="#d0312d"/>`;
  s += `<text x="${X(pj.central.rs)}" y="${y - 16}" font-size="13" font-weight="700" text-anchor="middle" fill="#d0312d">${brl(pj.central.rs)}</text>`;
  s += `<text x="${X(pj.min.rs)}" y="${y + 28}" font-size="11" text-anchor="middle" fill="#6b7785">${brl(pj.min.rs)}</text>`;
  s += `<text x="${X(pj.max.rs)}" y="${y + 28}" font-size="11" text-anchor="middle" fill="#6b7785">${brl(pj.max.rs)}</text>`;
  s += `<text x="${X(0)}" y="${y + 28}" font-size="11" fill="#9aa5b1">R$ 0</text>`;
  return s + "</svg>";
}

/* Barras horizontais ordenadas, cinza para OK, cor só no que pede ação, linha de referência no alvo. */
function grafico(tocos, p) {
  if (!tocos.length) return "";
  const ord = [...tocos].sort((a, b) => b.comp - a.comp);
  const larg = 760, esq = 46, dir = 70, topo = 52, alt = 18, gap = 6;
  const H = topo + ord.length * (alt + gap) + 24;
  const xmax = Math.max(p.limite * 1.6, ...ord.map((t) => t.comp)) * 1.05;
  const X = (v) => esq + (v / xmax) * (larg - esq - dir);
  const cor = (s) => (s === "DESPERDICIO" ? "#d0312d" : s === "ABAIXO" ? "#e69500" : "#b8c1cb");
  const d = ord.filter((t) => t.status === "DESPERDICIO").length;
  const titulo = d ? `${d} de ${ord.length} tocos acima do limite: o desperdício está nas barras vermelhas` : `Todos os ${ord.length} tocos dentro do alvo ou abaixo`;
  let s = `<svg viewBox="0 0 ${larg} ${H}" role="img" aria-label="${titulo}" font-family="system-ui,sans-serif">`;
  s += `<text x="0" y="18" font-size="15" font-weight="700" fill="#1f2a36">${titulo}</text>`;
  s += `<text x="0" y="38" font-size="12" fill="#6b7785">Comprimento de cada toco desta foto (mm), do maior para o menor. Alvo: ${fmt(p.limite, 0)} ± ${fmt(p.tol)} mm.</text>`;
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
}

function baixarCsv() {
  if (!lote || !lote.fotos.length) return;
  renderLote(); // garante custos e projeção com os valores atuais
  const k = lote.calc, pj = k.proj;
  const linhas = [["lote_id", "referencia_lote", "eletrodos_entregues", "custo_projetado_R$", "faixa_min_R$", "faixa_max_R$", "kg_projetado",
    "foto", "n", "comprimento_mm", "diametro_mm", "status", "excesso_mm", "custo_R$", "motivo", "alvo_mm", "tolerancia_mm",
    "colaborador", "matricula", "empresa", "data_hora"].join(";")];
  const n = (x) => (x === null || x === undefined ? "" : String(Math.round(x * 100) / 100).replace(".", ","));
  lote.fotos.forEach((f) => {
    const p = f.p, dt = f.data.toLocaleString("pt-BR");
    f.tocos.forEach((t) => linhas.push([lote.id, k.ref, k.N ?? "", n(pj?.central.rs), n(pj?.min?.rs), n(pj?.max?.rs), n(pj?.central.kg),
      f.nome, t.n, n(t.comp), n(t.diam), ROTULO[t.status], n(t.excesso), n(t.custo), t.motivo, n(p.limite), n(p.tol),
      p.colaborador.nome, p.colaborador.matricula, p.colaborador.empresa, dt].map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(";")));
  });
  const blob = new Blob(["﻿" + linhas.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  const base = (k.ref || lote.colaborador.nome).replace(/[^\p{L}\p{N}_-]+/gu, "_");
  a.download = `lote_${base}_${lote.id}_tocos.csv`;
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
  if (!j.ok) { const e = new Error(j.erro || "Erro na planilha."); e.servidor = true; throw e; } // recusa da planilha, não falta de internet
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
  const pronto = !!cv && !!s && !processando;
  ["arquivo", "arquivos", "pasta", "btnExemplo"].forEach((id) => { $(id).disabled = !pronto; });
  ["btnFoto", "btnArquivos", "btnPasta"].forEach((id) => $(id).classList.toggle("desabilitado", !pronto));
  $("colabNome").classList.toggle("pendente", !s);
  if (!cv || processando) return; // mensagem de carregamento / progresso continua
  const digitado = limpa($("colabNome").value);
  if (!cadastro.some((x) => x.ativo)) setStatus("Cadastre ao menos um colaborador (seção acima) para liberar a medição.", true);
  else if (!s && digitado) setStatus(`"${digitado}" não está no cadastro de colaboradores ativos. Escolha um nome da lista ou cadastre-o.`, true);
  else if (!s) setStatus("Informe o nome do colaborador que devolveu os tocos para liberar a foto.", true);
  else if (lote && lote.fotos.length && chaveNome(lote.colaborador.nome) !== chaveNome(s.nome)) setStatus(`Colaborador diferente do lote atual (${lote.colaborador.nome}): a próxima foto começa um lote novo.`);
  else if (lote && lote.fotos.length) setStatus(`Lote com ${lote.fotos.length} foto(s). Adicione mais fotos dos tocos deste lote ou clique em "Iniciar novo lote".`);
  else setStatus("Pronto. Tire a foto ou escolha uma ou várias fotos do computador (também dá para arrastar e soltar aqui).");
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


/* ---- registro na planilha (com fila para quando estiver sem internet) ----
 * Cada foto vira uma linha em Medicoes (e uma por toco em Tocos), como antes, agora com o ID do lote.
 * O lote vira uma linha na aba Lotes, atualizada (não duplicada) se for registrado de novo com mais fotos. */
function fila() {
  try { return (JSON.parse(localStorage.getItem(CHAVE_FILA)) || []).map((x) => (x.tipo ? x : { tipo: "medicao", dados: x })); }
  catch (_) { return []; }
}
function salvarFila(f) { localStorage.setItem(CHAVE_FILA, JSON.stringify(f)); }
function enfileirar(it) {
  const f = fila();
  const i = f.findIndex((x) => x.tipo === it.tipo && x.dados.id === it.dados.id);
  if (i < 0) f.push(it);
  else if (it.tipo === "lote") f[i] = it; // do lote, só a versão mais recente interessa; medição nunca duplica
  salvarFila(f);
}
function msgReg(t, tipo = "") { $("msgRegistro").innerHTML = t; $("msgRegistro").className = "status" + (tipo ? " " + tipo : ""); }
const r2 = (x) => (x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 100) / 100);

function montarMedicao(f) {
  const p = f.p, rs = f.resumo;
  return {
    id: f.id, loteId: lote.id, dataHora: f.data.toISOString(), foto: f.nome,
    nome: p.colaborador.nome, matricula: p.colaborador.matricula, empresa: p.colaborador.empresa,
    alvo: p.limite, tolerancia: p.tol, incerteza: arred(f.incerteza),
    resumo: { medidos: rs.validos.length, ok: rs.cont.OK, desperdicio: rs.cont.DESPERDICIO, abaixo: rs.cont.ABAIXO, verificar: rs.cont.VERIFICAR,
      pctAlvo: Math.round(rs.pct * 10) / 10, excessoMm: arred(rs.excesso), custo: r2(rs.custo),
      mediaMm: rs.media === null ? null : arred(rs.media) },
    tocos: f.tocos.map((t) => ({ n: t.n, comprimento: t.comp, status: ROTULO[t.status], excesso: t.excesso, custo: t.custo })),
  };
}

function montarLote() {
  const k = lote.calc, am = k.amostra, pj = k.proj, p = lote.fotos[0].p;
  return {
    id: lote.id, dataHora: lote.criado.toISOString(), referencia: k.ref,
    nome: lote.colaborador.nome, matricula: lote.colaborador.matricula, empresa: lote.colaborador.empresa,
    entregues: k.N, fotos: lote.fotos.length, tocosMedidos: am.validos.length, tocosDesperdicio: am.cont.DESPERDICIO,
    pctAlvo: Math.round(am.pct * 10) / 10, excessoMedioMm: pj ? r2(pj.media) : null,
    custoAmostra: r2(am.custo), custoProjetado: pj ? r2(pj.central.rs) : null,
    faixaMin: pj?.min ? r2(pj.min.rs) : null, faixaMax: pj?.max ? r2(pj.max.rs) : null,
    kgProjetado: pj ? r2(pj.central.kg) : null, eletrodosEquivalentes: pj && pj.central.eletrodos !== null ? Math.round(pj.central.eletrodos) : null,
    precoKg: k.custo.precoKg, eletrodosKg: k.custo.eletrodosKg, comprimentoMm: k.custo.comp, alvo: p.limite, tolerancia: p.tol,
  };
}

const enviarItem = (it) => api(it.tipo === "lote" ? "lote" : "medicao", it.tipo === "lote" ? { lote: it.dados } : { medicao: it.dados });
const semAbaLotes = (err) => err.servidor && /desconhecida/i.test(err.message);
const AVISO_CODE_GS = "As fotos foram registradas, mas a planilha ainda não tem a aba <b>Lotes</b>: atualize o <b>Code.gs</b> e publique uma nova versão (veja o guia de instalação). O lote fica guardado e é enviado depois.";

$("btnRegistrar").addEventListener("click", async () => {
  if (!lote || !lote.fotos.length) return;
  renderLote(); // custos e projeção com os valores atuais
  const itens = lote.fotos.filter((f) => !f.registrado).map((f) => ({ tipo: "medicao", dados: montarMedicao(f), foto: f }));
  itens.push({ tipo: "lote", dados: montarLote() });
  $("btnRegistrar").disabled = true;
  msgReg("Enviando…");
  let offline = null, semLotes = false;
  try {
    for (const it of itens) {
      if (!offline) {
        try { await enviarItem(it); }
        catch (err) {
          if (it.tipo === "lote" && semAbaLotes(err)) { semLotes = true; enfileirar({ tipo: it.tipo, dados: it.dados }); continue; }
          if (err.servidor) { msgReg("A planilha recusou o registro: " + esc(err.message), "erro"); return; }
          offline = err;
        }
      }
      if (offline) enfileirar({ tipo: it.tipo, dados: it.dados });
      if (it.foto) it.foto.registrado = true;
    }
    renderLote();
    const nf = itens.length - 1;
    if (offline) msgReg(`Sem conexão com a planilha (${esc(offline.message)}). O lote ficou guardado neste aparelho e será enviado automaticamente (${fila().length} pendente(s)).`, "erro");
    else if (semLotes) msgReg(AVISO_CODE_GS, "erro");
    else msgReg(`Lote registrado na planilha${nf ? ` (${nf} foto(s) nova(s))` : " (dados do lote atualizados)"}.`, "okmsg");
  } finally { $("btnRegistrar").disabled = false; }
});

async function enviarFila() {
  if (!conectado()) return;
  let f = fila(); if (!f.length) return;
  for (const it of [...f]) {
    try { await enviarItem(it); f = f.filter((x) => x !== it); salvarFila(f); }
    catch (err) {
      if (it.tipo === "lote" && semAbaLotes(err)) continue; // planilha antiga: o lote espera a atualização do Code.gs
      break; // continua sem internet; tenta de novo depois
    }
  }
  if (!f.length && $("msgRegistro").classList.contains("erro")) msgReg("Registros pendentes enviados para a planilha.", "okmsg");
}
window.addEventListener("online", enviarFila);

/* ---- inicialização ---- */
lerLinkConfiguracao();
try { cadastro = (JSON.parse(localStorage.getItem(CHAVE_CAD)) || []).map(validarRegistro).filter(Boolean); } catch (_) { cadastro = []; }
atualizarCustoInfo();
renderPlanilha();
renderCadastro();
sincronizarCadastro().then(enviarFila);
