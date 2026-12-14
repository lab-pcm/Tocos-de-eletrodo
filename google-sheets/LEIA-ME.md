# Ligar o Verificador de tocos a uma Planilha Google

Tempo: cerca de 10 minutos, uma vez só. Não precisa saber programar: é copiar, colar e clicar.

## O que você ganha
- **Cadastro único de colaboradores** na aba `Colaboradores`, o mesmo para todos os celulares. Pode ser editado pelo app ou direto na planilha, inclusive colando uma lista inteira.
- **Histórico de todas as medições**: aba `Medicoes` (uma linha por foto), aba `Tocos` (uma linha por toco) e aba `Lotes` (uma linha por lote entregue, com a projeção do custo do desperdício e a faixa de 95%). A coluna `ID lote` liga as três. A partir delas você monta tabela dinâmica e gráficos por colaborador, por empresa e por semana.
- Celular sem internet na oficina? A medição fica guardada no aparelho e é enviada sozinha quando a conexão voltar, sem duplicar.

## Passo a passo

1. **Crie a planilha.** Em sheets.google.com, crie uma planilha em branco, por exemplo "Controle de tocos de eletrodo". Use a conta da empresa que vai ser a dona dos dados.
2. **Abra o editor de script.** Menu **Extensões → Apps Script**.
3. **Cole o código.** Apague o que estiver no arquivo `Código.gs`, cole todo o conteúdo de [`Code.gs`](Code.gs) e salve (ícone de disquete).
4. **Rode a configuração.** Na barra de cima, escolha a função **`configurar`** e clique em **Executar**.
   - Na primeira vez o Google pede autorização: **Revisar permissões → escolha sua conta → Avançado → Acessar (não seguro) → Permitir**. O aviso de "não verificado" aparece porque o script é seu e não passou pela verificação do Google. Ele só acessa esta planilha.
   - No **Registro de execução** aparece `Chave de acesso do app: xxxxxxxxxxxx`. **Copie essa chave.**
   - As abas `Colaboradores`, `Medicoes`, `Tocos` e `Lotes` são criadas na planilha.
5. **Publique como aplicativo da web.** Clique em **Implantar → Nova implantação**, depois na engrenagem ao lado de "Selecionar tipo" → **App da Web**.
   - Descrição: `Verificador de tocos`
   - Executar como: **Eu**
   - Quem pode acessar: **Qualquer pessoa**
   - Clique em **Implantar** e **copie a URL** que termina em `/exec`.
6. **Conecte o app.** No app, abra **Conexão com Google Sheets**, cole a **URL** e a **chave** e clique em **Salvar e testar conexão**. Deve aparecer "Conectado à planilha …".
7. **Leve para os outros celulares.** Clique em **Copiar link de configuração** e envie o link (ou um QR code dele) para quem vai usar o app. Ao abrir o link, o celular já fica conectado.

## Atualizando para a versão com lotes e projeção de custo

Se a planilha já estava funcionando antes da versão com lotes:

1. Em **Extensões → Apps Script**, apague o conteúdo de `Código.gs`, cole o novo [`Code.gs`](Code.gs) e salve.
2. **Implantar → Gerenciar implantações** → lápis (editar) → **Versão: Nova versão** → **Implantar**. A URL continua a mesma, então não precisa reconfigurar o app.
3. Não precisa rodar `configurar()` de novo: no primeiro registro a aba `Lotes` é criada e a coluna `ID lote` é acrescentada em `Medicoes` e `Tocos`.

Enquanto não atualizar, o app continua registrando as fotos em `Medicoes` e `Tocos` normalmente e guarda os dados do lote para enviar depois.

## Cadastro de colaboradores na planilha

| Nome *(obrigatório)* | Matrícula | Empresa | Ativo |
|---|---|---|---|
| João Pereira | 1023 | Usina (próprio) | SIM |
| Carlos Souza | | Soldatec Ltda. | SIM |
| Pedro Lima | 0877 | Usina (próprio) | NÃO |

- O **nome** identifica o colaborador e não pode se repetir. Em caso de homônimos, inclua o sobrenome completo.
- Coluna **Ativo**: `NÃO` tira o colaborador da lista do app, mas mantém o histórico. Não apague linhas de quem já teve medição.
- Depois de editar direto na planilha, toque em **↻ Atualizar da planilha** no app. O app também atualiza sozinho cada vez que é aberto.

## Segurança e LGPD
- Quem tem a URL **e** a chave consegue ler a lista de colaboradores (nome, matrícula e empresa) e registrar medições. Envie o link de configuração só para quem usa o app.
- Para trocar a chave: no Apps Script, abra **Configurações do projeto → Propriedades do script**, apague `CHAVE`, rode `configurar()` de novo e reenvie o link de configuração.
- Os dados ficam na conta Google de quem criou a planilha. A foto em si **não** é enviada, só os números da medição.

## Se algo der errado
| Mensagem no app | Causa provável |
|---|---|
| "Chave de acesso inválida" | Chave digitada errada ou trocada. Copie de novo do registro de `configurar()`. |
| "Resposta inesperada… acesso Qualquer pessoa" | A implantação está restrita. Refaça o passo 5 com **Qualquer pessoa**. |
| "Planilha não configurada" | A função `configurar()` não foi executada. |
| Alterou o `Code.gs` e nada mudou | Toda mudança no código exige **Implantar → Gerenciar implantações → editar → Nova versão**. |
