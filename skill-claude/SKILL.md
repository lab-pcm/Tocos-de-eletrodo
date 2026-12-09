---
name: medir-tocos-eletrodo
description: Mede, a partir de uma foto, o comprimento das pontas (tocos) de eletrodos revestidos de solda e verifica quais foram consumidos até o limite alvo (padrão 44 mm ± 1 mm), quantificando o desperdício em mm e em R$. Use sempre que o usuário enviar ou mencionar foto de tocos, pontas, sobras ou bitucas de eletrodo, controle de consumo de eletrodo, desperdício de eletrodo de solda ou revestimento duro (chapisco, recuperação de moenda, entressafra), auditoria de devolução de tocos no almoxarifado, ou pedir para conferir se os eletrodos foram usados até 44 mm — mesmo que fale em "diâmetro" ou não cite a palavra skill.
---

# Medição de tocos de eletrodo por foto

## Para que serve

Eletrodo revestido descartado com toco longo é material pago e jogado fora. Em
recuperação de moendas e equipamentos na entressafra, com eletrodos de
revestimento duro caros, cada 10 mm a mais por toco vira dinheiro relevante no
fim do período. A regra da operação é consumir o eletrodo até restar **44 mm**
(alvo configurável). Esta skill mede os tocos devolvidos a partir de uma foto e
mostra quem está dentro do limite, quem está desperdiçando e quanto isso custa.

O que se mede é o **comprimento do toco** (da ponta da pega até a ponta
consumida), não o diâmetro. Se o usuário disser "diâmetro de 44 mm", entenda
como comprimento do toco: nenhum eletrodo revestido tem 44 mm de diâmetro (as
bitolas comuns vão de 2,5 a 6 mm).

## Por que a medição é feita por script e não "no olho"

Uma foto não tem escala. Estimar o tamanho visualmente erra vários milímetros,
o que é inútil para uma tolerância de ±1 mm. O script `scripts/medir_tocos.py`
usa um **marcador ArUco de 50 mm** impresso, fotografado junto com os tocos,
para (1) converter pixels em milímetros e (2) corrigir a perspectiva quando o
celular está um pouco inclinado. Seu papel é rodar o script, conferir a imagem
anotada e transformar o resultado num relatório útil. Não substitua números do
script por estimativas visuais suas.

## Fluxo

### 1. Conferir pré-requisitos

- Dependência: `pip install opencv-contrib-python-headless numpy` (precisa ser
  o pacote *contrib*, que tem o módulo ArUco).
- Se o usuário ainda não tem o marcador, entregue `assets/marcador_aruco_50mm.pdf`
  e as instruções de impressão que estão no próprio PDF (imprimir em 100%,
  conferir 50,0 mm com régua, colar em placa rígida).
- Se a foto ainda não foi tirada ou veio sem marcador, passe o guia de
  `references/guia_foto.md`. Sem marcador não há medição confiável: diga isso
  claramente em vez de tentar estimar.

### 2. Coletar parâmetros (use o padrão se o usuário não informar)

| Parâmetro | Opção | Padrão |
|---|---|---|
| Comprimento alvo do toco | `--limite` | 44 |
| Tolerância | `--tolerancia` | 1 |
| Lado real do marcador impresso | `--marcador` | 50 |
| Preço por eletrodo (R$) | `--preco-eletrodo` | sem custo |
| Comprimento do eletrodo novo (mm) | `--comprimento-eletrodo` | sem custo |

Preço e comprimento juntos permitem calcular o custo do desperdício
(R$/mm = preço ÷ comprimento). Pergunte uma vez se o usuário quer o valor em R$;
se não souber, relate só em mm.

### 3. Rodar

```bash
python scripts/medir_tocos.py FOTO.jpg --limite 44 --tolerancia 1 \
    --preco-eletrodo 18.00 --comprimento-eletrodo 350 --saida PASTA_SAIDA
```

Saídas: um JSON no stdout (resumo + um item por toco), `<foto>_anotada.jpg` e
`<foto>_tocos.csv` (separador `;`, abre direto no Excel em português).

Códigos de erro: 1 = imagem não abriu; 2 = marcador não encontrado; 3 = foto
inclinada demais. Em todos, explique a causa provável e peça uma nova foto
seguindo `references/guia_foto.md`.

### 4. Conferir antes de relatar

Abra a imagem anotada. Cada toco aparece como uma linha entre as duas pontas
medidas, com um traço perpendicular em cada ponta. Verifique se os traços caem
nas pontas reais (pega metálica de um lado, ponta queimada do outro) e se não
há objeto estranho contado como toco (respingo, ferramenta, sombra).
Isso importa porque o relatório pode ser usado para cobrar uma equipe, então um
toco contado errado gera desgaste desnecessário. Se algo estiver errado, diga
qual número está errado e por quê, e sugira nova foto em vez de corrigir à mão.

Status de cada toco:
- **OK** (verde): dentro de alvo ± tolerância.
- **DESPERDICIO** (vermelho): acima do limite. O excesso em mm e o custo são
  calculados em relação ao alvo.
- **ABAIXO** (laranja): consumido além do alvo. Não é desperdício, mas soldar
  muito perto do porta-eletrodo superaquece a pega e o revestimento, aumenta o
  risco de defeito (porosidade) e de dano ao porta-eletrodo. Vale um alerta ao
  soldador.
- **VERIFICAR** (roxo): largura acima da bitola (tocos encostados ou
  cruzados) ou ponta a menos de ~4 mm da borda da foto, da folha do marcador
  ou das linhas impressas dele. Não
  entra na conta, então peça para separar e fotografar de novo.

Leia também `avisos` e `incerteza_estimada_mm`. Se a incerteza passar de cerca
de 70% da tolerância, a foto não tem resolução suficiente para separar 44 de 45
mm: diga isso e não classifique os casos de fronteira com falsa confiança.

### 5. Relatório

Responda em português, curto e orientado a decisão:

1. **Conclusão em uma frase**: "De 32 tocos, 21 (66%) estão dentro dos 44 ± 1 mm;
   9 foram descartados longos, desperdiçando 186 mm de eletrodo (≈ R$ 9,57)."
2. **Tabela** só com os tocos fora do OK (número na foto, comprimento, status,
   excesso, R$). Se houver muitos, mostre os 10 piores e aponte o CSV.
3. **Indicadores**: % de tocos conformes, comprimento médio, excesso médio por
   toco fora do limite e custo total.
4. **Projeção** (só se houver preço e o usuário informar o consumo do período):
   custo do desperdício por toco × eletrodos previstos na entressafra. É o que
   justifica a ação para a gerência.
5. **Ação recomendada**, proporcional ao achado. Exemplos: orientar o soldador X,
   instalar um gabarito físico de 44 mm na bancada, verificar se o porta-eletrodo
   está gasto (pega ruim faz o soldador descartar cedo).

Se o usuário pedir gráfico, use barras horizontais ordenadas com os tocos em
cinza e somente os fora do limite em destaque, com uma linha de referência no
alvo de 44 mm e título que diga a conclusão, não o tema.

## Como o script mede (para explicar resultados estranhos)

`scripts/detector.py` foi calibrado com foto real (tocos sobre chapa de aço com
reflexos e marcador numa folha A4):

1. **Acha o revestimento**: regiões claras em relação ao fundo *local*
   (top-hat), o que ignora reflexos largos da chapa. Trechos colineares do
   mesmo toco (revestimento lascado, letras impressas) são unidos.
2. **Mede ao longo do eixo** pelo contraste lateral: centro do toco menos as
   faixas a 3–5 mm de cada lado. Revestimento dá contraste de 100–140, pega
   metálica 20–35 e fundo 0–8, por isso a **pega entra na medida** e a
   textura da chapa, em geral, não.
3. **Pontas** onde o contraste cai a 50% do nível local, com interpolação
   subpixel. O eixo é refeito duas vezes pela linha central real.
4. **Regra física**: a pega fica numa ponta só. Na outra ponta (a do arco), a
   extensão fraca além do revestimento é limitada a 4 mm, porque a textura da
   chapa tem o mesmo contraste da pega e poderia "esticar" o toco.
5. Objetos com contraste muito abaixo da mediana do lote (reflexo, beira da
   chapa) são descartados e aparecem nos `avisos`: abaixo de 55% em fundo
   escuro e de 40% em fundo claro.
6. **Lote misto (revestimento escuro e claro na mesma foto)**: o limiar que
   acha o revestimento é puxado pelos tocos escuros, e o toco claro só passa
   dele na faixa fina da própria sombra. Essa semente fina (< 2 mm) é medida
   de novo com metade do limiar antes de ser descartada como risco.

Fundo claro (papel branco) é detectado automaticamente: a imagem é invertida e,
como a folha do marcador se confunde com o fundo, só o quadrado do marcador é
excluído. Texto e régua do PDF são descartados depois, por posição (faixas do
layout localizadas pelos cantos do ArUco) **e** por serem paralelos ao
quadrado. Assim, com o marcador recortado e colado numa folha limpa, a pega de
um toco que passe perto dele não é cortada. Faixas encostadas na borda da foto
(moldura, beira da mesa) e trechos repetidos do mesmo toco (revestimento com
falha) também são descartados.

**Confira sempre a contagem**: o número de tocos medidos tem de bater com o
número de tocos na foto. Revestimento branco sobre papel branco, com luz
difusa, tem pouco contraste e pode não ser achado; nesse caso use fundo escuro.

## Limites honestos

- Com marcador e foto bem tirada, o erro típico fica em ±0,3 a 0,5 mm,
  adequado para ±1 mm. Sem marcador, não meça.
- O **tamanho real do marcador** domina o erro de escala: 1% de erro no lado
  vira 0,44 mm num toco de 44 mm. Meça o quadrado impresso com paquímetro e
  passe em `--marcador` (impressoras costumam reduzir: um A4 "ajustado à
  página" sai com ~45 mm em vez de 50).
- A ponta queimada é irregular (cone de revestimento, núcleo exposto): conte
  com ±1 mm nela. Valide 3–4 tocos com paquímetro ao implantar.
- A pega (ponta sem revestimento) precisa aparecer inteira. Se estiver
  encoberta, o toco sai mais curto do que é.
- A foto é uma ferramenta de **auditoria e indicador**. Na bancada, o controle
  mais barato e imediato é um gabarito físico de 44 mm.
