#!/usr/bin/env python3
"""
Mede o comprimento das pontas (tocos) de eletrodos revestidos a partir de uma foto.

Escala: marcador ArUco (dicionario 4x4_50, id 0) de lado conhecido (padrao 50 mm),
fotografado no mesmo plano dos tocos. O marcador tambem corrige a perspectiva.

Uso:
  python medir_tocos.py foto.jpg [--limite 44] [--tolerancia 1] [--marcador 50]
                        [--preco-eletrodo 12.50 --comprimento-eletrodo 350]
                        [--saida pasta/]

Saidas (na pasta --saida, padrao: ao lado da foto):
  <foto>_anotada.jpg  vista corrigida, cada toco numerado e colorido
  <foto>_tocos.csv    uma linha por toco
  resumo JSON impresso no stdout
"""
import argparse
import csv
import json
import sys
from pathlib import Path

import cv2
import numpy as np

PX_POR_MM = 8.0  # resolucao da imagem retificada (8 px = 1 mm)

COR = {
    "OK": (40, 160, 40),
    "DESPERDICIO": (30, 30, 220),
    "ABAIXO": (0, 170, 230),
    "VERIFICAR": (200, 80, 200),
}


def detectar_marcador(img):
    dic = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
    params = cv2.aruco.DetectorParameters()
    params.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
    det = cv2.aruco.ArucoDetector(dic, params)
    cantos, ids, _ = det.detectMarkers(img)
    if ids is None:
        return None
    for c, i in zip(cantos, ids.flatten()):
        if i == 0:
            return c.reshape(4, 2).astype(np.float32)
    return cantos[0].reshape(4, 2).astype(np.float32)


def retificar(img, cantos, lado_mm):
    """Homografia que leva o marcador a um quadrado perfeito na escala PX_POR_MM."""
    lado_px = lado_mm * PX_POR_MM
    dst = np.float32([[0, 0], [lado_px, 0], [lado_px, lado_px], [0, lado_px]])
    H = cv2.getPerspectiveTransform(cantos, dst)
    h, w = img.shape[:2]
    borda = cv2.perspectiveTransform(
        np.float32([[0, 0], [w, 0], [w, h], [0, h]]).reshape(-1, 1, 2), H
    ).reshape(-1, 2)
    xmin, ymin = borda.min(axis=0)
    xmax, ymax = borda.max(axis=0)
    larg, alt = int(xmax - xmin), int(ymax - ymin)
    if larg * alt > 60e6:  # evita imagem gigante se a foto estiver muito inclinada
        raise ValueError("Foto muito inclinada: fotografe com o celular paralelo a bancada.")
    T = np.array([[1, 0, -xmin], [0, 1, -ymin], [0, 0, 1]], dtype=np.float64)
    Ht = T @ H
    ret = cv2.warpPerspective(img, Ht, (larg, alt), borderValue=(0, 0, 0))
    valido = cv2.warpPerspective(np.full((h, w), 255, np.uint8), Ht, (larg, alt))
    marc = cv2.perspectiveTransform(cantos.reshape(-1, 1, 2), Ht).reshape(-1, 2)
    return ret, valido, marc


def segmentar(ret, valido, marc):
    """Separa objetos do fundo pela distancia de cor em relacao a cor do fundo.
    Funciona com revestimento claro sobre fundo escuro ou vice-versa."""
    lab = cv2.cvtColor(cv2.GaussianBlur(ret, (5, 5), 0), cv2.COLOR_BGR2LAB).astype(np.float32)
    area_valida = cv2.erode(valido, np.ones((15, 15), np.uint8)) > 0
    fundo = np.median(lab[area_valida], axis=0)
    dist = np.linalg.norm(lab - fundo, axis=2)
    dist = np.clip(dist * (255.0 / max(dist[area_valida].max(), 1)), 0, 255).astype(np.uint8)
    limiar, _ = cv2.threshold(dist[area_valida], 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    mask = np.where((dist > limiar) & area_valida, 255, 0).astype(np.uint8)
    # apaga o marcador (com folga) para nao ser contado como objeto
    c = marc.mean(axis=0)
    folga = (marc - c) * 1.35 + c
    cv2.fillPoly(mask, [folga.astype(np.int32)], 0)
    k = np.ones((5, 5), np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, k)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    return mask


def classificar(comp, limite, tol):
    if comp > limite + tol:
        return "DESPERDICIO"
    if comp < limite - tol:
        return "ABAIXO"
    return "OK"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("foto")
    ap.add_argument("--limite", type=float, default=44.0, help="comprimento alvo do toco em mm")
    ap.add_argument("--tolerancia", type=float, default=1.0, help="+/- mm")
    ap.add_argument("--marcador", type=float, default=50.0, help="lado do marcador impresso em mm")
    ap.add_argument("--preco-eletrodo", type=float, default=None, help="R$ por eletrodo")
    ap.add_argument("--comprimento-eletrodo", type=float, default=None, help="mm do eletrodo novo")
    ap.add_argument("--diam-min", type=float, default=1.5, help="mm; abaixo disso e ruido")
    ap.add_argument("--diam-max", type=float, default=9.0, help="mm; acima disso tocos encostados")
    ap.add_argument("--saida", default=None)
    a = ap.parse_args()

    foto = Path(a.foto)
    img = cv2.imread(str(foto))
    if img is None:
        print(json.dumps({"erro": f"Nao consegui abrir a imagem {foto}"}, ensure_ascii=False))
        sys.exit(1)

    cantos = detectar_marcador(img)
    if cantos is None:
        print(json.dumps({"erro": "Marcador ArUco nao encontrado. Ele precisa aparecer inteiro, "
                          "plano, sem reflexo e no mesmo plano dos tocos."}, ensure_ascii=False))
        sys.exit(2)

    lado_px_foto = float(np.mean([np.linalg.norm(cantos[i] - cantos[(i + 1) % 4]) for i in range(4)]))
    try:
        ret, valido, marc = retificar(img, cantos, a.marcador)
    except ValueError as e:
        print(json.dumps({"erro": str(e)}, ensure_ascii=False))
        sys.exit(3)
    mask = segmentar(ret, valido, marc)

    conts, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    tocos, avisos = [], []
    for c in conts:
        (cx, cy), (w, h), ang = cv2.minAreaRect(c)
        comp_mm, diam_mm = max(w, h) / PX_POR_MM, min(w, h) / PX_POR_MM
        if comp_mm < 10 or diam_mm < a.diam_min:
            continue  # sujeira, respingo, sombra
        preench = cv2.contourArea(c) / max(w * h, 1)
        status = classificar(comp_mm, a.limite, a.tolerancia)
        motivo = ""
        if diam_mm > a.diam_max:
            status, motivo = "VERIFICAR", "largura acima do esperado: tocos encostados/cruzados?"
        elif preench < 0.6:
            status, motivo = "VERIFICAR", "contorno irregular: toco torto, sombra ou sobreposicao?"
        tocos.append(dict(cx=cx, cy=cy, box=cv2.boxPoints(((cx, cy), (w, h), ang)),
                          comprimento_mm=round(comp_mm, 1), diametro_mm=round(diam_mm, 1),
                          status=status, motivo=motivo))

    tocos.sort(key=lambda t: (round(t["cy"] / (40 * PX_POR_MM)), t["cx"]))
    custo_mm = None
    if a.preco_eletrodo and a.comprimento_eletrodo:
        custo_mm = a.preco_eletrodo / a.comprimento_eletrodo

    anot = ret.copy()
    anot[valido == 0] = (60, 60, 60)
    cv2.polylines(anot, [marc.astype(np.int32)], True, (255, 140, 0), 3)
    linhas = []
    for n, t in enumerate(tocos, 1):
        t["n"] = n
        excesso = max(0.0, t["comprimento_mm"] - a.limite) if t["status"] == "DESPERDICIO" else 0.0
        t["excesso_mm"] = round(excesso, 1)
        t["custo_desperdicio"] = round(excesso * custo_mm, 2) if custo_mm else None
        cor = COR[t["status"]]
        cv2.drawContours(anot, [t["box"].astype(np.int32)], 0, cor, 3)
        txt = f"{n}: {t['comprimento_mm']:.1f}"
        cv2.putText(anot, txt, (int(t["cx"]) + 12, int(t["cy"])), cv2.FONT_HERSHEY_SIMPLEX,
                    1.4, (255, 255, 255), 7, cv2.LINE_AA)
        cv2.putText(anot, txt, (int(t["cx"]) + 12, int(t["cy"])), cv2.FONT_HERSHEY_SIMPLEX,
                    1.4, cor, 3, cv2.LINE_AA)
        linhas.append({k: t[k] for k in ("n", "comprimento_mm", "diametro_mm", "status",
                                          "excesso_mm", "custo_desperdicio", "motivo")})

    saida = Path(a.saida) if a.saida else foto.parent
    saida.mkdir(parents=True, exist_ok=True)
    arq_img = saida / f"{foto.stem}_anotada.jpg"
    arq_csv = saida / f"{foto.stem}_tocos.csv"
    escala = min(1.0, 2400 / max(anot.shape[:2]))
    cv2.imwrite(str(arq_img), cv2.resize(anot, None, fx=escala, fy=escala), [cv2.IMWRITE_JPEG_QUALITY, 88])
    with open(arq_csv, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(linhas[0].keys()) if linhas else ["n"], delimiter=";")
        w.writeheader()
        w.writerows(linhas)

    if lado_px_foto < 150:
        avisos.append(f"Marcador ocupa so {lado_px_foto:.0f} px na foto: aproxime a camera "
                      "(ideal > 300 px) para reduzir o erro de medicao.")
    erro_px_mm = 2 / (lado_px_foto / a.marcador)  # ~2 px de incerteza de borda na foto original
    if erro_px_mm > a.tolerancia * 0.7:
        avisos.append(f"Resolucao insuficiente para tolerancia de +/-{a.tolerancia} mm "
                      f"(incerteza estimada ~{erro_px_mm:.1f} mm).")
    if not tocos:
        avisos.append("Nenhum toco detectado. Use fundo liso de cor contrastante e separe os tocos.")

    cont = {s: sum(1 for t in tocos if t["status"] == s) for s in COR}
    resumo = {
        "foto": str(foto),
        "limite_mm": a.limite,
        "tolerancia_mm": a.tolerancia,
        "escala_foto_px_por_mm": round(lado_px_foto / a.marcador, 2),
        "incerteza_estimada_mm": round(erro_px_mm, 2),
        "total_tocos": len(tocos),
        "contagem": cont,
        "comprimento_medio_mm": round(float(np.mean([t["comprimento_mm"] for t in tocos])), 1) if tocos else None,
        "excesso_total_mm": round(sum(t["excesso_mm"] for t in tocos), 1),
        "custo_desperdicio_total": round(sum(t["custo_desperdicio"] or 0 for t in tocos), 2) if custo_mm else None,
        "tocos": linhas,
        "avisos": avisos,
        "imagem_anotada": str(arq_img),
        "csv": str(arq_csv),
    }
    print(json.dumps(resumo, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
