# Verificador de tocos de eletrodo

App web que mede, por foto, o comprimento dos tocos (pontas) de eletrodos revestidos e mostra quais foram consumidos até o alvo (padrão **44 mm ± 1 mm**), quanto material foi desperdiçado e quanto isso custa.

**Usar:** abra **https://lab-pcm.github.io/Tocos-de-eletrodo/** no celular, tire a foto dos tocos com o marcador e veja o resultado. A foto é processada no próprio aparelho e não é enviada para nenhum servidor.

## Como funciona
1. Imprima `assets/marcador_aruco_50mm.pdf` em **tamanho real (100%)**, meça o quadrado com régua e cole numa placa rígida. Se ele não tiver 50,0 mm (impressora que reduz a página), informe o valor medido no campo **Lado do marcador impresso**: 50 no lugar de 45 aumenta todas as medidas em 11%.
2. Deite os tocos separados sobre um fundo liso que contraste com o revestimento (chapa de aço ou borracha escura para revestimento claro, papel branco para revestimento escuro), com a pega visível e o marcador ao lado, no mesmo plano. Em lote misto, confira se a quantidade de tocos medidos bate com a da foto.
3. Fotografe de cima, com o celular paralelo à bancada.
4. O app detecta o marcador (escala e correção de perspectiva), mede cada toco e classifica:
   - **OK**: dentro de alvo ± tolerância
   - **Desperdício**: acima do limite (excesso em mm e R$)
   - **Abaixo do alvo**: consumido demais (risco de superaquecer a pega e o porta-eletrodo)
   - **Verificar**: tocos encostados ou tortos, que precisam ser separados e refotografados
5. Baixe o CSV (abre no Excel) e a imagem anotada para registro.

Erro típico com foto bem tirada: ±0,3 a 0,5 mm.

## Colaboradores e Google Sheets
- A medição só é liberada com o **nome do colaborador** que devolveu os tocos, escolhido do cadastro (só o nome é obrigatório). A **matrícula** e a **empresa** são puxadas automaticamente do cadastro e vão para o resultado, o CSV e a planilha.
- Colaborador desligado é **inativado**, não excluído, para manter o histórico rastreável.
- **Com Google Sheets** (recomendado): o cadastro é único para todos os celulares, e cada medição registrada vai para as abas `Medicoes` (resumo por foto) e `Tocos` (detalhe por toco). Sem internet, a medição fica numa fila no aparelho e é enviada depois, sem duplicar. Instalação: [`google-sheets/LEIA-ME.md`](google-sheets/LEIA-ME.md).
- **Sem Google Sheets**: o cadastro fica só no aparelho, e o registro é feito pelo CSV.

## Publicar no GitHub Pages
Settings → Pages → Source: *Deploy from a branch* → Branch `main`, pasta `/ (root)` → Save.
Em 1 a 2 minutos o app fica em https://lab-pcm.github.io/Tocos-de-eletrodo/.

## Estrutura
- `index.html`, `style.css`, `app.js`: o app (sem servidor, sem instalação)
- `detector.js`: detecção e medição dos tocos (mesma lógica de `skill-claude/scripts/detector.py`, calibrada em fotos reais sobre chapa de aço e sobre papel branco)
- `vendor/opencv.js`: OpenCV.js 5.0 (Apache 2.0), via pacote npm `@techstark/opencv-js`
- `google-sheets/`: script da planilha (`Code.gs`) e guia de instalação
- `assets/`: marcador para impressão e foto de exemplo
- `skill-claude/`: a mesma medição como skill do Claude (script Python), para uso no Claude Code
