/**
 * Verificador de tocos de eletrodo — back-end na Planilha Google (Apps Script)
 *
 * Abas criadas por configurar():
 *   Colaboradores : Nome | Matrícula | Empresa | Ativo        (base de cadastro; pode ser editada direto aqui)
 *   Medicoes      : uma linha por foto registrada (resumo)
 *   Tocos         : uma linha por toco medido (detalhe)
 *   Lotes         : uma linha por lote entregue (amostra de várias fotos + projeção do custo do desperdício)
 *
 * Atualizando de uma versão anterior: basta colar este código e publicar uma nova versão da implantação.
 * A aba Lotes e as colunas "ID lote" são criadas sozinhas no primeiro registro.
 *
 * Instalação: veja LEIA-ME.md nesta mesma pasta.
 */

const ABA_COLAB = 'Colaboradores';
const ABA_MED = 'Medicoes';
const ABA_TOCOS = 'Tocos';
const ABA_LOTES = 'Lotes';
const CAB_COLAB = ['Nome', 'Matrícula', 'Empresa', 'Ativo'];
const CAB_MED = ['ID', 'Data/hora', 'Nome', 'Matrícula', 'Empresa', 'Tocos medidos', 'OK', 'Desperdício',
  'Abaixo do alvo', 'Verificar', '% no alvo', 'Excesso total (mm)', 'Custo desperdício (R$)',
  'Comprimento médio (mm)', 'Alvo (mm)', 'Tolerância (mm)', 'Incerteza (mm)', 'Foto', 'Registrado em', 'ID lote'];
const CAB_TOCOS = ['ID medição', 'Data/hora', 'Nome', 'Matrícula', 'Empresa', 'Nº toco', 'Comprimento (mm)',
  'Status', 'Excesso (mm)', 'Custo (R$)', 'ID lote'];
const CAB_LOTES = ['ID lote', 'Data/hora', 'Referência', 'Nome', 'Matrícula', 'Empresa', 'Eletrodos entregues', 'Fotos',
  'Tocos medidos', 'Tocos com desperdício', '% no alvo', 'Excesso médio por toco (mm)', 'Custo da amostra (R$)',
  'Custo projetado (R$)', 'Faixa mín. 95% (R$)', 'Faixa máx. 95% (R$)', 'Kg projetado', 'Eletrodos equivalentes',
  'Preço (R$/kg)', 'Eletrodos por kg', 'Comprimento eletrodo (mm)', 'Alvo (mm)', 'Tolerância (mm)', 'Atualizado em'];

/** Rode UMA vez pelo editor (botão Executar). Cria as abas e gera a chave de acesso. */
function configurar() {
  const ss = SpreadsheetApp.getActive();
  [[ABA_COLAB, CAB_COLAB], [ABA_MED, CAB_MED], [ABA_TOCOS, CAB_TOCOS], [ABA_LOTES, CAB_LOTES]].forEach(function (par) {
    aba(par[0], par[1]);
  });
  const props = PropertiesService.getScriptProperties();
  let chave = props.getProperty('CHAVE');
  if (!chave) {
    chave = Utilities.getUuid().replace(/-/g, '').slice(0, 12);
    props.setProperty('CHAVE', chave);
  }
  Logger.log('Chave de acesso do app: ' + chave);
  return chave;
}

/** Devolve a aba, criando-a se faltar, e completa o cabeçalho com colunas novas (planilhas de versões anteriores). */
function aba(nome, cab) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(nome);
  if (!sh) sh = ss.insertSheet(nome);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, cab.length).setValues([cab]).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else if (sh.getLastColumn() < cab.length) {
    const ini = sh.getLastColumn() + 1;
    sh.getRange(1, ini, 1, cab.length - ini + 1).setValues([cab.slice(ini - 1)]).setFontWeight('bold');
  }
  return sh;
}

/* ---------------- entrada HTTP ---------------- */

function doGet(e) {
  return responder(function () {
    const p = (e && e.parameter) || {};
    checarChave(p.chave);
    if (p.acao === 'colaboradores') return { ok: true, colaboradores: listarColaboradores() };
    if (p.acao === 'ping') return { ok: true, planilha: SpreadsheetApp.getActive().getName() };
    throw new Error('Ação desconhecida.');
  });
}

function doPost(e) {
  return responder(function () {
    const corpo = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    checarChave(corpo.chave);
    const lock = LockService.getScriptLock();
    lock.waitLock(20000); // evita duas gravações simultâneas na mesma linha
    try {
      if (corpo.acao === 'colaborador') return { ok: true, colaboradores: salvarColaborador(corpo.colaborador, corpo.nomeOriginal) };
      if (corpo.acao === 'medicao') return registrarMedicao(corpo.medicao);
      if (corpo.acao === 'lote') return registrarLote(corpo.lote);
      throw new Error('Ação desconhecida.');
    } finally {
      lock.releaseLock();
    }
  });
}

function responder(fn) {
  let saida;
  try { saida = fn(); } catch (err) { saida = { ok: false, erro: String(err && err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(saida)).setMimeType(ContentService.MimeType.JSON);
}

function checarChave(chave) {
  const certa = PropertiesService.getScriptProperties().getProperty('CHAVE');
  if (!certa) throw new Error('Planilha não configurada: rode a função configurar() no editor do Apps Script.');
  if (String(chave || '') !== certa) throw new Error('Chave de acesso inválida.');
}

/* ---------------- colaboradores ---------------- */

function normalizar(s) {
  return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '')
    .trim().replace(/\s+/g, ' ').toLowerCase();
}
function limpar(s) { return String(s == null ? '' : s).trim().replace(/\s+/g, ' '); }
function ativoDe(v) {
  const t = normalizar(v);
  return !(v === false || t === 'nao' || t === 'n' || t === 'false' || t === 'inativo' || t === '0');
}

function abaColab() {
  const sh = SpreadsheetApp.getActive().getSheetByName(ABA_COLAB);
  if (!sh) throw new Error('Aba "' + ABA_COLAB + '" não encontrada: rode configurar().');
  return sh;
}

function listarColaboradores() {
  const dados = abaColab().getDataRange().getValues().slice(1);
  return dados
    .filter(function (l) { return limpar(l[0]) !== ''; })
    .map(function (l) {
      return { nome: limpar(l[0]), matricula: limpar(l[1]), empresa: limpar(l[2]), ativo: ativoDe(l[3]) };
    });
}

/** Inclui ou altera (chave = nome normalizado). nomeOriginal permite renomear. */
function salvarColaborador(c, nomeOriginal) {
  const nome = limpar(c && c.nome);
  if (!nome) throw new Error('O nome é obrigatório.');
  const sh = abaColab();
  const dados = sh.getDataRange().getValues();
  const alvo = normalizar(nomeOriginal || nome);
  let linhaAlvo = -1, conflito = false;
  for (let i = 1; i < dados.length; i++) {
    const n = normalizar(dados[i][0]);
    if (n === alvo) linhaAlvo = i + 1;
    else if (n === normalizar(nome)) conflito = true;
  }
  if (conflito) throw new Error('Já existe um colaborador chamado "' + nome + '". Diferencie pelo sobrenome.');
  if (!nomeOriginal && linhaAlvo > 0) throw new Error('"' + nome + '" já está cadastrado. Use Editar ou Reativar.');
  const linha = [nome, limpar(c.matricula), limpar(c.empresa), c.ativo === false ? 'NÃO' : 'SIM'];
  if (linhaAlvo > 0) sh.getRange(linhaAlvo, 1, 1, 4).setValues([linha]);
  else sh.appendRow(linha);
  return listarColaboradores();
}

/* ---------------- medições ---------------- */

function registrarMedicao(m) {
  if (!m || !m.id) throw new Error('Medição sem identificador.');
  if (!limpar(m.nome)) throw new Error('Medição sem colaborador.');
  const shMed = aba(ABA_MED, CAB_MED), shTocos = aba(ABA_TOCOS, CAB_TOCOS);

  // idempotência: o app reenvia o que ficou na fila offline; não duplicar
  const ultima = shMed.getLastRow();
  if (ultima > 1) {
    const ids = shMed.getRange(2, 1, ultima - 1, 1).getValues();
    for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(m.id)) return { ok: true, duplicado: true };
  }

  const dt = new Date(m.dataHora);
  const r = m.resumo || {};
  shMed.appendRow([m.id, dt, m.nome, m.matricula || '', m.empresa || '', r.medidos, r.ok, r.desperdicio, r.abaixo,
    r.verificar, r.pctAlvo, r.excessoMm, r.custo == null ? '' : r.custo, r.mediaMm == null ? '' : r.mediaMm,
    m.alvo, m.tolerancia, m.incerteza, m.foto || '', new Date(), m.loteId || '']);
  const tocos = (m.tocos || []).map(function (t) {
    return [m.id, dt, m.nome, m.matricula || '', m.empresa || '', t.n, t.comprimento, t.status, t.excesso,
      t.custo == null ? '' : t.custo, m.loteId || ''];
  });
  if (tocos.length) shTocos.getRange(shTocos.getLastRow() + 1, 1, tocos.length, tocos[0].length).setValues(tocos);
  return { ok: true, linhas: tocos.length };
}

/* ---------------- lotes ---------------- */

/** Uma linha por lote. Registrar de novo (ex.: com mais fotos) atualiza a mesma linha, sem duplicar. */
function registrarLote(l) {
  if (!l || !l.id) throw new Error('Lote sem identificador.');
  if (!limpar(l.nome)) throw new Error('Lote sem colaborador.');
  const sh = aba(ABA_LOTES, CAB_LOTES);
  const v = function (x) { return x == null ? '' : x; };
  const linha = [l.id, new Date(l.dataHora), v(l.referencia), l.nome, v(l.matricula), v(l.empresa), v(l.entregues), v(l.fotos),
    v(l.tocosMedidos), v(l.tocosDesperdicio), v(l.pctAlvo), v(l.excessoMedioMm), v(l.custoAmostra),
    v(l.custoProjetado), v(l.faixaMin), v(l.faixaMax), v(l.kgProjetado), v(l.eletrodosEquivalentes),
    v(l.precoKg), v(l.eletrodosKg), v(l.comprimentoMm), v(l.alvo), v(l.tolerancia), new Date()];
  const ultima = sh.getLastRow();
  if (ultima > 1) {
    const ids = sh.getRange(2, 1, ultima - 1, 1).getValues();
    for (let i = 0; i < ids.length; i++) {
      if (String(ids[i][0]) === String(l.id)) {
        sh.getRange(i + 2, 1, 1, linha.length).setValues([linha]);
        return { ok: true, atualizado: true };
      }
    }
  }
  sh.appendRow(linha);
  return { ok: true };
}
