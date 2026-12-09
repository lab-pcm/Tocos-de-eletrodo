"""
Detecção e medição de tocos de eletrodo na imagem já retificada (vista de cima, escala fixa px/mm).

Por que este método (calibrado com foto real em chapa de aço com reflexos):
- Limiar de cor global falha: reflexos largos na chapa ficam tão claros quanto o revestimento,
  e a pega metálica (sem revestimento) tem pouco contraste com o fundo.
- Sementes: trechos de REVESTIMENTO, achados por top-hat (claro em relação ao fundo LOCAL; reflexos
  largos são removidos porque são mais largos que um toco).
- Medição: ao longo do EIXO de cada toco mede-se o CONTRASTE LATERAL (centro do toco menos as faixas
  ao lado, a 3–5 mm). Revestimento ≈ 100–140 níveis, pega metálica ≈ 20–35, fundo ≈ 0–8.
  Assim a pega entra na medida e textura/reflexo da chapa não.
- Pontas: onde o contraste cai a 50% do nível local (borda física), com interpolação subpixel.
- Eixo refeito pela linha central real (cortes transversais a cada 2 mm), para tocos com
  revestimento lascado ou pega levemente torta.
"""
import cv2
import numpy as np

LIM_ABS = 12.0   # contraste mínimo para "ainda é toco" (fundo fica abaixo de ~8)
ARCO_MAX_MM = 4.0  # na ponta do arco (sem pega) o núcleo queimado passa no máximo isto além do revestimento
PASSO = 0.5      # px, amostragem ao longo do eixo
RESGATE_FRAC = 0.5  # semente fina (< 2 mm) é reavaliada com esta fração do limiar: toco de revestimento claro
# Candidato com contraste abaixo desta fração da mediana do lote é artefato. Na chapa (fundo escuro) os artefatos
# medidos ficaram em 0,27-0,41 e o toco mais fraco em 0,71. No papel (fundo claro) não apareceu artefato por
# contraste, e em lote misto o toco de revestimento claro fica em 0,67-0,74 da mediana puxada pelos escuros:
# ali o corte é mais baixo para não perder toco de verdade.
CONTRASTE_MIN_ESCURO = 0.55
CONTRASTE_MIN_CLARO = 0.40


# Áreas impressas do PDF do marcador, em lados do quadrado (u: esquerda→direita, v: cima→baixo, origem no
# canto superior esquerdo do quadrado): título (15 mm acima), régua (25 mm abaixo) e instruções. A impressão
# reduzida (ex.: 90%) escala tudo junto, então em "lados" o layout não muda.
# As faixas NÃO são mascaradas: quando o marcador é recortado e colado numa folha limpa, a pega de um toco
# pode passar por ali e seria cortada. Em vez disso, descarta-se depois o candidato que está dentro de uma
# faixa E paralelo ao lado do quadrado (texto e régua do PDF são sempre paralelos ao marcador).
FAIXAS_LAYOUT_UV = [
    (-0.95, -0.47, 1.95, -0.17),   # título
    (-0.55, 1.36, 1.55, 1.64),     # régua de 100 mm com números
    (-1.15, 1.70, 2.20, 2.65),     # instruções
]
FOLGA_LAYOUT_MM = 2.0
IMPRESSO_ANG_GRAUS = 10.0   # tolerância de paralelismo com o lado do marcador
IMPRESSO_FRAC = 0.7         # fração do comprimento dentro da faixa


def _e_impressao(q, marc, P):
    """Candidato é texto/régua do PDF do marcador? (dentro de uma faixa impressa e paralelo ao quadrado)"""
    eu, ev = marc[1] - marc[0], marc[3] - marc[0]
    v = q["pb"] - q["pa"]
    L, lado = float(np.linalg.norm(v)), float(np.linalg.norm(eu))
    if L < 1 or lado < 1:
        return False
    if abs(float(v @ eu)) / (L * lado) < np.cos(np.radians(IMPRESSO_ANG_GRAUS)):
        return False
    A = np.column_stack([eu, ev]).astype(np.float64)
    f = FOLGA_LAYOUT_MM * P / lado
    dentro = 0
    N = 21
    for k in range(N):
        u, w = np.linalg.solve(A, (q["pa"] + v * k / (N - 1) - marc[0]).astype(np.float64))
        dentro += any(u0 - f <= u <= u1 + f and v0 - f <= w <= v1 + f for u0, v0, u1, v1 in FAIXAS_LAYOUT_UV)
    return dentro / N >= IMPRESSO_FRAC


def _mascara_util(g, valido, marc, P, fundo_claro=False):
    """Área útil = dentro da foto, fora do quadrado do marcador e (fundo escuro) fora da folha do marcador."""
    val = cv2.erode(valido, np.ones((int(2 * P), int(2 * P)), np.uint8)) > 0
    layout = np.zeros(g.shape, np.uint8)
    c = marc.mean(axis=0)
    cv2.fillPoly(layout, [((marc - c) * 1.15 + c).astype(np.int32)], 255)  # o próprio quadrado
    k = int(2 * FOLGA_LAYOUT_MM * P) | 1
    layout = cv2.dilate(layout, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))) > 0
    if fundo_claro:
        # papel branco/fundo claro: a "folha" se confunde com o fundo; texto e régua saem depois (_e_impressao)
        return val & ~layout
    claro = (g > 140).astype(np.uint8) * 255
    # abertura maior que a largura de um toco: só sobram áreas largas (folha), tocos não grudam nela
    claro = cv2.morphologyEx(claro, cv2.MORPH_OPEN,
                             cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (int(9 * P) | 1, int(9 * P) | 1)))
    n, lab, _, _ = cv2.connectedComponentsWithStats(claro)
    c = marc.mean(axis=0)
    anel = np.zeros_like(claro)
    cv2.fillPoly(anel, [((marc - c) * 1.25 + c).astype(np.int32)], 255)
    cv2.fillPoly(anel, [marc.astype(np.int32)], 0)
    ids = list(set(np.unique(lab[(anel > 0) & (claro > 0)])) - {0})
    folha = np.isin(lab, ids).astype(np.uint8) * 255
    cv2.fillPoly(folha, [((marc - c) * 1.25 + c).astype(np.int32)], 255)
    cnts, _ = cv2.findContours(folha, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    folha = np.zeros_like(folha)
    for cc in cnts:
        cv2.fillPoly(folha, [cv2.convexHull(cc)], 255)
    folha = cv2.dilate(folha, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (int(5 * P), int(5 * P))))
    return val & (folha == 0) & ~layout


def _eixo(pts, P):
    m = pts.mean(0)
    _, _, vt = np.linalg.svd(pts - m, full_matrices=False)
    ax = vt[0] if vt[0][1] >= 0 else -vt[0]
    pr = (pts - m) @ ax
    pp = (pts - m) @ vt[1]
    return m, ax, pr.min(), pr.max(), (np.percentile(pp, 95) - np.percentile(pp, 5)) / P


def _sementes(g, util, P):
    H, W = g.shape
    f = 0.25
    small = cv2.resize(g, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
    d = int(12 * P * f) | 1
    fundo = cv2.resize(cv2.morphologyEx(small, cv2.MORPH_OPEN,
                                        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (d, d))), (W, H))
    th = cv2.subtract(g, fundo).astype(np.float32)
    th[~util] = 0
    if not util.any():
        return []
    t_alto = max(60.0, float(np.percentile(th[util], 99.0)) * 0.6)
    seed = cv2.morphologyEx(((th > t_alto) * 255).astype(np.uint8), cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(seed)
    grupos = []
    for i in range(1, n):
        if st[i, cv2.CC_STAT_AREA] < (2 * P) ** 2:
            continue
        ys, xs = np.where(lab == i)
        grupos.append(np.column_stack([xs, ys]).astype(np.float32))
    # junta trechos colineares do mesmo toco (revestimento partido pela inscrição/reflexo)
    mudou = True
    while mudou:
        mudou = False
        for a in range(len(grupos)):
            for b in range(a + 1, len(grupos)):
                ea, eb = _eixo(grupos[a], P), _eixo(grupos[b], P)
                if (ea[3] - ea[2]) < (eb[3] - eb[2]):
                    ea, eb = eb, ea
                ma, aa, a0, a1, _ = ea
                mb, ab, b0, b1, _ = eb
                nrm = np.array([-aa[1], aa[0]])
                ends = [mb + b0 * ab, mb + b1 * ab]
                lat = max(abs((e - ma) @ nrm) for e in ends)
                tt = [(e - ma) @ aa for e in ends]
                gap = max(0, min(tt) - a1, a0 - max(tt))
                if lat < 2.5 * P and gap < 20 * P:
                    grupos[a] = np.vstack([grupos[a], grupos[b]])
                    del grupos[b]
                    mudou = True
                    break
            if mudou:
                break
    segs = []
    for pts in grupos:
        m, ax, t0, t1, wd = _eixo(pts, P)
        if (t1 - t0) / P < 5 or wd > 9:
            continue
        if wd < 2:
            # Revestimento claro em lote misto: o limiar vem dos tocos escuros e só a faixa de sombra própria
            # do toco claro passa dele (semente fina). Antes de descartar como "risco fino", mede a largura
            # de novo com metade do limiar, só no corredor em volta da semente.
            pts = _alargar(th, pts, m, ax, t0, t1, RESGATE_FRAC * t_alto, P)
            if pts is None:
                continue
            m, ax, t0, t1, wd = _eixo(pts, P)
            if (t1 - t0) / P < 5 or wd < 2 or wd > 9:
                continue
        segs.append(dict(m=m, ax=ax, t0=t0, t1=t1, wd=wd))
    return segs


def _alargar(th, pts, m, ax, t0, t1, lim, P):
    """Pixels acima de `lim` no corredor da semente fina (até 4,5 mm do eixo, 2 mm além das pontas)."""
    H, W = th.shape
    mg = int(5 * P)
    x0, y0 = max(int(pts[:, 0].min()) - mg, 0), max(int(pts[:, 1].min()) - mg, 0)
    x1, y1 = min(int(pts[:, 0].max()) + mg + 1, W), min(int(pts[:, 1].max()) + mg + 1, H)
    roi = ((th[y0:y1, x0:x1] > lim) * 255).astype(np.uint8)
    roi = cv2.morphologyEx(roi, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    ys, xs = np.where(roi > 0)
    if len(xs) == 0:
        return None
    q = np.column_stack([xs + x0, ys + y0]).astype(np.float32)
    d = q - m
    tt = d @ ax
    lat = d @ np.array([-ax[1], ax[0]], dtype=np.float32)
    q = q[(np.abs(lat) <= 4.5 * P) & (tt >= t0 - 2 * P) & (tt <= t1 + 2 * P)]
    return q if len(q) >= (2 * P) ** 2 else None


class _Amostrador:
    def __init__(self, gf, util, P):
        self.gf, self.util, self.P = gf, util.astype(np.uint8), P

    def faixa(self, m, ax, t, offs_mm):
        P = self.P
        nrm = np.array([-ax[1], ax[0]])
        offs = np.asarray(offs_mm, dtype=np.float64) * P
        X = m[0] + np.outer(t, np.full_like(offs, ax[0])) + np.outer(np.ones_like(t), offs * nrm[0])
        Y = m[1] + np.outer(t, np.full_like(offs, ax[1])) + np.outer(np.ones_like(t), offs * nrm[1])
        X, Y = X.astype(np.float32), Y.astype(np.float32)
        v = cv2.remap(self.gf, X, Y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
        U = cv2.remap(self.util, X, Y, cv2.INTER_NEAREST, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
        return v, U

    def contraste(self, m, ax, t):
        centro, uc = self.faixa(m, ax, t, np.linspace(-0.9, 0.9, 7))
        esq, ue = self.faixa(m, ax, t, np.linspace(-5.0, -3.2, 4))
        dir_, ud = self.faixa(m, ax, t, np.linspace(3.2, 5.0, 4))
        cmax = np.sort(centro, axis=1)[:, -3:].mean(axis=1)  # tolera eixo levemente desalinhado
        lado = np.maximum(np.median(esq, axis=1), np.median(dir_, axis=1))
        cv_ = cmax - lado
        cv_[uc.min(axis=1) == 0] = -999  # fora da área útil (borda da foto ou folha)
        return cv2.GaussianBlur(cv_.reshape(-1, 1).astype(np.float32), (1, 9), 0).ravel()


def _anda(p, i, passo, lim, gap):
    ult, fora, j = i, 0, i
    while 0 <= j + passo < len(p):
        j += passo
        if p[j] >= lim:
            ult, fora = j, 0
        else:
            fora += 1
            if fora > gap:
                break
    return ult


def _ponta(p, t, i_fim, passo, P):
    """Borda física: onde o contraste cai a 50% do nível logo antes da ponta (interpolado)."""
    lo, hi = sorted((i_fim - passo * int(4 * P / PASSO), i_fim - passo * int(1 * P / PASSO)))
    plato = float(np.median(p[max(lo, 0):max(hi, 1) + 1]))
    alvo = 0.5 * plato
    j = i_fim
    while 0 <= j + passo < len(p) and p[j + passo] >= alvo:
        j += passo
    while 0 <= j - passo < len(p) and p[j] < alvo:
        j -= passo
    k = j + passo
    if 0 <= k < len(p) and p[j] != p[k]:
        frac = float(np.clip((p[j] - alvo) / (p[j] - p[k]), 0, 1))
        return t[j] + passo * PASSO * frac
    return t[j]


def _medir(am, m, ax, t0, t1, P):
    t = np.arange(t0 - 150 * P, t1 + 150 * P, PASSO)
    p = am.contraste(m, ax, t)
    i0, i1 = int(np.searchsorted(t, t0)), int(np.searchsorted(t, t1))
    nivel = float(np.median(p[i0:max(i1, i0 + 1)]))
    lim = max(LIM_ABS, 0.1 * nivel)
    gap = int(1.2 * P / PASSO)
    a, b = _anda(p, i0, -1, lim, gap), _anda(p, i1, +1, lim, gap)
    # A pega metálica (contraste fraco, 11-35) fica numa ponta só; a outra é a do arco, onde o revestimento
    # acaba e no máximo o núcleo queimado sobra alguns mm. Textura da chapa tem o mesmo contraste da pega,
    # então limitar a extensão fraca na ponta do arco evita "andar" pelo fundo.
    fa, fb = _anda(p, i0, -1, 0.5 * nivel, gap), _anda(p, i1, +1, 0.5 * nivel, gap)  # fim do revestimento
    cap = int(ARCO_MAX_MM * P / PASSO)
    if fa - a <= b - fb:
        a = max(a, fa - cap)
    else:
        b = min(b, fb + cap)
    ta, tb = _ponta(p, t, a, -1, P), _ponta(p, t, b, +1, P)
    margem = int(2 * P / PASSO)  # ponta a menos de ~4 mm da borda da foto: pode continuar fora dela
    na_borda = bool((p[max(0, a - margem):a] < -50).any() or (p[b:b + margem] < -50).any())
    return m + ta * ax, m + tb * ax, nivel, na_borda


def _refinar_eixo(am, m, ax, t0, t1, P):
    ts = np.arange(t0, t1, 2 * P)
    if len(ts) < 3:
        return m, ax
    offs = np.arange(-3.0, 3.01, 0.25)
    v, U = am.faixa(m, ax, ts, offs)
    v = cv2.GaussianBlur(v.astype(np.float32), (5, 1), 0)
    nrm = np.array([-ax[1], ax[0]])
    pts, w = [], []
    for k, tt in enumerate(ts):
        if U[k].min() == 0:
            continue
        j = int(np.argmax(v[k]))
        pico = v[k, j] - np.median(v[k])
        if pico < LIM_ABS or j in (0, len(offs) - 1):
            continue
        pts.append(m + tt * ax + offs[j] * P * nrm)
        w.append(pico)
    if len(pts) < 3:
        return m, ax
    pts = np.array(pts)
    w = np.sqrt(np.array(w))
    mm = (pts * w[:, None]).sum(0) / w.sum()
    _, _, vt = np.linalg.svd((pts - mm) * w[:, None], full_matrices=False)
    return mm, (vt[0] if vt[0] @ ax >= 0 else -vt[0])


def _colado_na_borda(q, util, P):
    v = q["pb"] - q["pa"]
    L = np.linalg.norm(v)
    if L < 1:
        return False
    v = v / L
    n = np.array([-v[1], v[0]])
    H, W = util.shape
    fora = []
    for lado in (-1, 1):
        k = 0
        ts = np.linspace(0, L, 40)
        for t in ts:
            x, y = q["pa"] + t * v + lado * 6 * P * n
            xi, yi = int(round(x)), int(round(y))
            k += not (0 <= xi < W and 0 <= yi < H and util[yi, xi])
        fora.append(k / len(ts))
    return max(fora) > 0.5


def _mesmo_toco(q, r, P):
    """q (mais curto) é parte de r? Colinear (< 2,5 mm do eixo de r) e sobreposto ao longo do eixo.
    Acontece quando o revestimento tem uma falha e cada trecho gera sua semente."""
    v = r["pb"] - r["pa"]
    L = np.linalg.norm(v)
    if L == 0:
        return False
    v = v / L
    n = np.array([-v[1], v[0]])
    mid = (q["pa"] + q["pb"]) / 2
    if abs((mid - r["pa"]) @ n) > 2.5 * P:
        return False
    ta, tb = sorted(((q["pa"] - r["pa"]) @ v, (q["pb"] - r["pa"]) @ v))
    sobre = min(tb, L) - max(ta, 0)
    return sobre > 0.5 * (tb - ta)


def detectar_tocos(ret, valido, marc, P):
    """Devolve (tocos, info). Cada toco: pa, pb (pontas, px na imagem retificada), comprimento_mm,
    diametro_mm (largura do revestimento), contraste, na_borda."""
    g = cv2.GaussianBlur(cv2.cvtColor(ret, cv2.COLOR_BGR2GRAY), (5, 5), 0)
    invertido = False
    amostra = g[cv2.erode(valido, np.ones((25, 25), np.uint8)) > 0]
    if amostra.size and np.median(amostra) > 140:  # fundo claro: revestimento escuro → inverte
        g = 255 - g
        invertido = True
    util = _mascara_util(g if not invertido else 255 - g, valido, marc, P, fundo_claro=invertido)
    segs = _sementes(g, util, P)
    am = _Amostrador(g.astype(np.float32), util, P)

    tocos = []
    for s in segs:
        m, ax = s["m"], s["ax"]
        s0, s1 = m + s["t0"] * ax, m + s["t1"] * ax
        pa, pb, nivel, borda = _medir(am, m, ax, s["t0"], s["t1"], P)
        for _ in range(2):
            m, ax = _refinar_eixo(am, m, ax, (pa - m) @ ax, (pb - m) @ ax, P)
            c0, c1 = (s0 - m) @ ax, (s1 - m) @ ax
            pa, pb, nivel, borda = _medir(am, m, ax, min(c0, c1), max(c0, c1), P)
        tocos.append(dict(pa=pa, pb=pb, comprimento_mm=float(np.linalg.norm(pb - pa) / P),
                          diametro_mm=float(s["wd"]), contraste=nivel, na_borda=borda))

    # artefatos: contraste muito abaixo dos demais (beira da chapa, sombra) não é revestimento
    descartados = 0
    # faixa colada na borda (moldura, beira da mesa/papel): um dos lados fica fora da área útil
    antes = len(tocos)
    tocos = [q for q in tocos if not _colado_na_borda(q, util, P)]
    descartados += antes - len(tocos)
    impressos = 0
    if invertido:  # em fundo escuro a folha do marcador inteira já está fora da área útil
        antes = len(tocos)
        tocos = [q for q in tocos if not _e_impressao(q, marc, P)]
        impressos = antes - len(tocos)
    if tocos:
        med = float(np.median([q["contraste"] for q in tocos]))
        antes = len(tocos)
        frac = CONTRASTE_MIN_CLARO if invertido else CONTRASTE_MIN_ESCURO
        tocos = [q for q in tocos if q["contraste"] >= frac * med]
        descartados += antes - len(tocos)
    # o mesmo toco achado por duas sementes: fica o mais longo
    fin = []
    for q in sorted(tocos, key=lambda q: -q["comprimento_mm"]):
        if any(_mesmo_toco(q, r, P) for r in fin):
            continue
        fin.append(q)
    fin = [q for q in fin if q["comprimento_mm"] >= 10]
    fin.sort(key=lambda q: ((q["pa"][1] + q["pb"][1]) / 2 // (60 * P), (q["pa"][0] + q["pb"][0]) / 2))
    return fin, dict(sementes=len(segs), descartados=descartados, impressos=impressos, fundo_claro=invertido)
