#!/usr/bin/env python3
"""Gera o PDF A4 com o marcador ArUco (4x4_50, id 0) de 50 mm e uma regua de conferencia de 100 mm."""
import sys
import cv2
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader
from PIL import Image

saida = sys.argv[1] if len(sys.argv) > 1 else "marcador_aruco_50mm.pdf"
LADO = 50  # mm
img = cv2.aruco.generateImageMarker(cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50), 0, 600)
pil = Image.fromarray(img)

c = canvas.Canvas(saida, pagesize=A4)
W, H = A4
x0, y0 = (W - LADO * mm) / 2, H - 40 * mm - LADO * mm
c.drawImage(ImageReader(pil), x0, y0, LADO * mm, LADO * mm)
c.setFont("Helvetica-Bold", 13)
c.drawCentredString(W / 2, H - 25 * mm, "Marcador de escala - medicao de tocos de eletrodo (50 mm)")

# regua de conferencia
ry = y0 - 25 * mm
rx = (W - 100 * mm) / 2
c.setLineWidth(0.6)
c.line(rx, ry, rx + 100 * mm, ry)
for i in range(0, 101):
    t = 4 * mm if i % 10 == 0 else (2.5 * mm if i % 5 == 0 else 1.5 * mm)
    c.line(rx + i * mm, ry, rx + i * mm, ry + t)
    if i % 10 == 0:
        c.setFont("Helvetica", 7)
        c.drawCentredString(rx + i * mm, ry - 3 * mm, str(i))

c.setFont("Helvetica", 10)
txt = [
    "1. Imprima em 100% / 'tamanho real' (desligue 'ajustar a pagina').",
    "2. Confira com uma regua: o quadrado preto deve ter 50,0 mm e a regua acima 100 mm.",
    "   Se der diferente, informe o tamanho real medido (opcao --marcador) ou reimprima.",
    "3. Recorte deixando a margem branca em volta do quadrado e cole numa placa rigida",
    "   (MDF, PVC, acrilico). Papel ondulado ou dobrado gera erro de medicao.",
    "4. Na foto: marcador e tocos no MESMO plano, deitados lado a lado, sem encostar,",
    "   fundo liso de cor contrastante, celular paralelo a bancada, luz sem reflexo.",
]
y = ry - 15 * mm
for l in txt:
    c.drawString(25 * mm, y, l)
    y -= 6 * mm
c.showPage()
c.save()
print(saida)
