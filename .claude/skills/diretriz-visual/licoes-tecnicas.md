# Lições técnicas (pagas no rework do TrueReplayer, out/2026)

Cada item custou um defeito real ou uma regressão quase lançada. Ler antes de mexer em tokens,
foco, tipografia ou fazer codemod.

## Tailwind 4

1. **Sombra do `@theme` não segue o tema.** A utility gerada (`shadow-dialog`) COPIA o valor do
   `@theme` para dentro da regra (para injetar `--tw-shadow-color`). Trocar `--shadow-dialog` em
   runtime não muda nada para quem usa a classe. Token que o runtime reescreve → fora do `@theme` +
   `@utility shadow-x { box-shadow: var(--shadow-x) }`. Cores não têm o problema (a utility lê
   `var(--color-*)`). Regra geral: conferir o CSS GERADO antes de confiar numa utility de token.
2. **CSS sem camada vence qualquer utility.** A regra global de `:focus-visible` (sem `@layer`)
   ganha de `focus-visible:outline-offset-[-2px]`. Ajuste de foco em componente = outra regra sem
   camada, mais específica (ex.: `[data-focus-inset]:focus-visible`).
3. **Empate de duas classes de tamanho** é decidido pela ordem no CSS gerado, não pela className.
   Ex.: `.text-[11px]` sai ANTES de `.text-ui`, então um `text-[11px]` ao lado de `text-ui` é inerte.
4. **`text-[Npx]` define só o tamanho** (herda `line-height: 1.5`); as utilities de rampa definem
   tamanho e linha. Migrar para a rampa muda alturas onde a altura vem de padding + linha — medir
   antes e depois (retrato de altura de todos os elementos) e usar `leading-[inherit]` nos
   controles que precisam manter a altura de antes.
5. **`@custom-variant motion-ok (&:where(html[data-animations="true"] *))`** é o portão de movimento
   barato: prefixo em qualquer utility, especificidade zero.

## Navegador / WebView

6. **`overflow-hidden` corta o anel de foco** de um filho que preenche o pai (o outline fica fora da
   caixa). Desenhar o anel para dentro (`outline-offset: -2px` + halo `inset`).
7. **`crypto.randomUUID` só existe em contexto seguro.** Num harness que serve o app por
   interceptação, usar `http://localhost:<porta>`, não uma origem inventada.
8. **Preflight dá `font-weight: bolder` a `<strong>`/`<b>`** → 700 sobre texto 400. Usar
   `<span className="font-semibold">`.
9. **`<label>` sem `htmlFor` não nomeia o controle.** Um `Field` precisa ligar rótulo e controle
   (`useId` + `aria-labelledby`, ou grupo rotulado com `display: contents`).
10. **CSS `zoom` no `<html>` cria dois espaços:** medir (`getBoundingClientRect`, `clientX`) é
    VISUAL; escrever (`left/top/width`) é LAYOUT. Viewport units ignoram o zoom do ancestral:
    `calc(100vw / var(--ui-zoom))`.
11. **`role="dialog"` num painel** pode fazer guardas de teclado ("está dentro de um diálogo?")
    engolirem os próprios atalhos do painel (Ctrl+S, Esc). Painel lateral = `role="region"` com nome.

## Codemods e verificação

12. **Atributo JSX inserido "na linha depois do `<button`"** vira TEXTO dentro do botão quando a
    tag fecha na mesma linha — e o build passa (texto solto é JSX válido). Varrer "linha de
    atributo cujo anterior termina em `>`/`/>`", e fazer o harness de captura falhar se
    `document.body.innerText` contiver `aria-…=` ou `role="`.
13. **Regex de tag com `[^>]*` erra em `onClick={() => …}`** — o `=>` tem `>`.
14. **Substituição com contagem esperada** (falha se achar N≠esperado), ancorada em texto único,
    preservando CRLF/LF; nunca `sed -i` em arquivo CRLF; trechos com crase ou `$` vão por arquivo,
    não por heredoc/`node -e` do shell (o bash come crases e `\`).
15. **"Corrigir a causa raiz" pode desfazer compensações calibradas.** Antes de mudar a base (ex.:
    a fonte herdada de uma célula), procurar `translate-y-[-2px]` e afins que dependem dela; se
    houver várias, preferir alinhar o caso fora do padrão ao padrão dos vizinhos.
16. **Antes × depois honesto:** buildar os DOIS commits (`git worktree add --detach` para o "antes")
    e capturar os mesmos estados semeados, nos dois temas; tema injetado por `addInitScript` antes do
    carregamento (gravar storage e recarregar perde para o app).
17. **Mapa automático superestima dívida.** Contagens por grep incluem comentários e casos
    deliberados (três `Section` com papéis diferentes, um invólucro fino que parece duplicata).
    Confirmar no código antes de "consolidar".

## Electron (YTA, out/2026)

18. **Electron 44: `clipboard.readText()` devolve uma Promise.** Código síncrono antigo
    (`readText().slice()`) quebra com "is not a function". Conferir APIs que mudaram de síncronas
    para assíncronas a cada atualização grande do Electron.
19. **`will-navigate` com `preventDefault()` também bloqueia `location.reload()`.** Proteger a
    janela contra navegação (links/arquivos soltos) quebra testes que recarregam a página para
    aplicar o localStorage: gravar, fechar o app (`window.close()`) e reabrir.
20. **Promessa vinda do `contextBridge` não é "esperada" pelo CDP** (`Runtime.evaluate` com
    `awaitPromise` devolve `{}`). Nos testes, encadear `.then(String, e => 'ERRO ' + e.message)`.
21. **Teste que baixa de verdade precisa de trava de pasta**: conferir que o destino é o do teste
    antes do primeiro download (uma corrida já mandou arquivos de teste para a pasta Música — e a
    2.0 repetiu o erro: o teste trocava só Downloads, e o M4A foi para Música). Hoje
    `YTA_TEST_DOWNLOADS` troca Downloads, Música e Vídeos de uma vez; conferir a pasta no relatório.
22. **Acelerador: abrir as 8 conexões de uma vez é pior que uma só** em servidores com limite (a
    Hetzner responde 429 a partir da 3ª; medido 26,7 → 2,8 MB/s). Abrir em rampa e parar na primeira
    recusa de uma conexão nova; devolver o pedaço recusado à conexão de onde ele saiu.
23. **Testar downloads no Edge/Chrome por script:** o 2º download disparado pela mesma página é
    segurado pelo aviso "baixar vários arquivos" e nem chega à extensão. No perfil de teste:
    `profile.default_content_setting_values.automatic_downloads = 1` em `Default/Preferences`.
24. **Servidor de teste de velocidade pode recusar User-Agent de navegador** (a Hetzner fecha a
    conexão para "Mozilla/…"). Medir com um UA neutro; no app, a captura usa o UA do navegador.
25. **Botão da extensão no YouTube preso à miniatura, não à prévia.** A prévia ao passar o mouse é
    outro player (`#inline-preview-player`, também um `ytd-player`) que some quando o botão a cobre (o
    YouTube entende que o mouse saiu) e só nasce depois do ponteiro parar. Preso ao `<video>` dela, o
    botão sumia no caminho até ele. Medir no YouTube real (Edge + `--load-extension` + CDP).
26. **Instagram (nov/2026): o que quebrou é a API de stories, não os cookies.** `feed/reels_media`
    responde vazia fora do navegador e 500 dentro dele, e o yt-dlp traduz como "You need to log in".
    `media/ID/info` com os mesmos cookies funciona (story, post, foto, carrossel); destaque só pela
    página logada (`items` do reel no JSON embutido). Erro de diagnóstico que custou uma release com
    a explicação errada: a página inicial sem cabeçalhos de navegador vem "deslogada" (`USER_ID` 0)
    mesmo com sessão válida. Para saber se um login vale, chamar uma API que exija login.
27. **yt-dlp com arquivo direto de CDN:** o ID vira o nome do arquivo com a query assinada; no
    template use `%(id).64B` (caminho > 260 no Windows dá "Invalid argument"). E `[acodec!=none]`
    descarta codec desconhecido — o .mp4 direto não informa codec; `[acodec!=?none]` aceita.
28. **yt-dlp em carrossel do Instagram com foto:** lista os vídeos e termina com erro na 1ª foto
    ("No video formats found"), derrubando o item inteiro. Testar carrossel misto, não só de vídeo.
29. **O Electron não lê o `APPDATA` do ambiente** para o userData: um teste "isolado" por variável
    de ambiente rodou no perfil real (e gravou no histórico). Isolar com `app.setPath('userData')`
    antes de qualquer uso (`YTA_TEST_USERDATA`, só fora do app instalado). O localStorage leva
    ~5–7 s para ir ao disco: esperar antes de matar o processo num teste que confere preferências.

## Interface 2.0 (nov/2026)

30. **Cascadia Mono variável no Chromium (Windows 11):** pedida pela família, sai engrossada pelo
    hinting a 12–13 px (parece negrito). Numa página solta, `font-variation-settings: 'wght' 400`
    "corrige"; na janela do app não muda nada, e o peso 350 funciona ou não conforme a ordem em que
    as instâncias carregam. `local('Cascadia Mono Regular')` não acha a face (o que parecia regular
    era a Consolas de reserva). Conferir fonte SEMPRE na janela real, em 1x, ampliando a captura.
31. **Tailwind 4 registra `--tw-*` com `inherits: false`** (e zera com `initial`): regra própria que
    lê `var(--tw-font-weight)` não vê o peso do pai. Não construir em cima das variáveis internas.
32. **`input type="search"` tem um "x" nativo** (`::-webkit-search-cancel-button`) que duplica o
    botão de fechar do campo; esconder com `appearance: none`.
33. **Dica perto da barra de título:** com `titleBarOverlay`, os botões do Windows são desenhados
    POR CIMA da página; uma dica posicionada acima de um botão a menos de ~80 px do topo some atrás
    deles. Abrir para baixo.
34. **Regra genérica de item vence a de um controle dentro do menu:** `.menu button { width: 100% }`
    (0,1,1) passou por cima de `.switch { width: 30px }` (0,1,0) e a chave virou uma barra. Estilizar
    itens por classe (`.menu .item`), nunca pela tag.
35. **Teste da extensão por script (Edge):** (a) o manifesto exclui `http://127.0.0.1/*` (páginas do
    próprio YTA) e o app só aceita endereço com ponto — servir a página de teste em `127.0.0.2`;
    (b) janela encoberta pausa o `requestAnimationFrame` (a pílula nunca aparece):
    `--disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion`;
    (c) `--load-extension` pede `--disable-features=DisableLoadExtensionCommandLineSwitch`; (d) o
    msedge.exe lançado passa a vez a outros processos — fechar com `Browser.close` pelo CDP (matar o
    PID deixa o navegador vivo segurando a porta de depuração, e a rodada seguinte fala com ele);
    (e) clique que fecha a janela nunca recebe a resposta do `Runtime.evaluate`: pôr limite de tempo.
36. **Menu em portal que só monta depois de medir a posição:** o efeito que foca o primeiro item
    rodava antes de o menu existir (React roda os efeitos da 1ª passada antes do re-render pedido
    pelo efeito de layout) — na 1ª abertura de cada menu o foco ficava no gatilho e as setas não
    andavam. Focar num efeito que depende de `[open, pos]`.
37. **Nada opcional entre "arquivo pronto" e "item concluído":** a miniatura da lista (ffmpeg lendo
    a capa pela internet, até 20 s) segurava o fim do download; fechar o app nesse meio-tempo fazia a
    fila baixar tudo de novo ao reabrir. Trabalho opcional vai depois, em segundo plano, e nunca pode
    lançar erro síncrono (um `mkdirSync` que falha antes do `.catch` vira "Falhou").
38. **Conferir arquivos no processo principal só de forma assíncrona:** `existsSync` em 1.000
    entradas a cada item concluído trava a fila, o andamento e a extensão — e numa pasta de rede fora
    do ar, por segundos. `fs.promises.access` em paralelo.
39. **Script de página da extensão:** aceitar só eventos com `isTrusted` (a página pode disparar
    `pointermove` e `.click()` sintéticos e baixar sem o usuário); `aria-live` nunca em texto que
    muda várias vezes por segundo (bytes, velocidade) — o leitor de tela não para de falar.
40. **Ícones no Windows:** um PNG de 256 reduzido pelo Windows para 16/20/24 px fica borrado e a
    seta some; o `.ico` precisa de cada tamanho desenhado à parte (16, 20, 24, 32, 40, 48, 64, 96,
    128, 256). Bitmap clássico até 48 px, PNG daí para cima. A bandeja carrega o `.ico` do DISCO
    (LoadImage): dentro do app.asar não existe — `asarUnpack` + trocar `app.asar` por
    `app.asar.unpacked` no caminho. Nas janelas, sem `icon` o Windows usa o do exe (o melhor).
41. **Testar o atualizador sem estragar o app instalado:** o cache do electron-updater é
    `%LOCALAPPDATA%\<updaterCacheDirName>` e o do app instalado guarda a versão já baixada, que ele
    instala ao sair. O teste aponta `updateConfigPath` para um yml com outro `updaterCacheDirName`,
    nunca instala (`autoInstallOnAppQuit` falso e `installUpdate` inerte no modo de teste) e confere o
    cache real antes e depois.
42. **Teste com o YTA do usuário aberto (nov/2026):** o app de teste é isolado por perfil, mas a
    extensão sempre tenta a porta 47821 primeiro e o teste de captura mandava direto para ela — com o
    YTA instalado rodando, um M4A de teste foi para a pasta Música e o histórico reais e janelas
    "Baixar arquivo" abriram na tela do usuário. Agora o modo de teste usa as portas 47831–47833, a
    extensão do Edge de teste é uma CÓPIA apontada para elas, e os testes param se o YTA de teste não
    responder na porta de teste. Conferir sempre o estado do YTA real antes e depois.
43. **`yta://` registrado pelo app de desenvolvimento:** rodar o app pelo código chamava
    `setAsDefaultProtocolClient` com o Electron do repositório, trocando o protocolo do YTA instalado
    (a extensão passaria a abrir a cópia de desenvolvimento, com o perfil real). Só o app instalado
    registra; ele se registra de novo a cada abertura.
44. **Janela escondida atrasa os timers da interface (~1 s):** o YTA vive na bandeja, e o
    relatório da fila (debounce de 250 ms) chegava ao processo principal depois de 1 s; o botão do
    vídeo consultava o item novo antes disso, ouvia "sumiu" e parava de acompanhar (o download
    seguia). Estado que outro processo consulta não pode depender só do relatório periódico: o
    principal registra o item na hora em que o aceita, e quem consulta tolera alguns segundos de
    "ainda não existe" no começo.
45. **ffmpeg fixado em vez do ffmpeg-static (nov/2026):** o pacote parou no ffmpeg 6.1.1 (dez/2023)
    e o ffmpeg abre mídia baixada da internet. Agora `scripts/fetch-ffmpeg.mjs` baixa o build
    "essentials" da gyan.dev (versão e SHA-256 fixados; o hash tem de bater no `.sha256` da gyan.dev
    E no digest do GitHub) para `vendor/`, que vai em `resources/ffmpeg`. Ao trocar de versão,
    comparar com o antigo: codificadores do app (aac, libopus, libmp3lame, libx264, nvenc/qsv/amf),
    decodificadores (o essentials decodifica AV1 por libaom, sem libdav1d) e o teste das conversões
    pelo caminho do app (run-job), incluindo um vídeo real do YouTube (junta vídeo e áudio).
46. **Gravação de JSON que não pode se perder:** `writeFile` direto deixa o arquivo truncado se o
    app for encerrado no meio, e uma leitura que trata "não abriu" como lista vazia zera tudo na
    gravação seguinte. Histórico e fila agora gravam num `.tmp` e trocam com `rename`, em fila (uma
    gravação por vez); arquivo ilegível vira uma cópia `.ilegivel-<data>` antes de ser substituído.
47. **Aba de fundo também pausa o `requestAnimationFrame`:** no teste, abrir o popup como aba deixa
    a página do vídeo atrás, e a pílula (desenhada num rAF) não aparece — o teste dá "desligada"
    como certo por acaso. Trazer a aba do vídeo para frente (`Page.bringToFront`) antes de cada
    checagem de hover.
48. **Janela de teste na tela do usuário:** o Edge de teste aberto na frente rouba o foco (com
    `Page.bringToFront`) e o mouse de verdade passa por cima dela — o rastro mostrou movimentos que o
    teste não fez, e a pílula sumia ou aparecia fora de hora. Abrir o Edge de teste fora da tela
    (`--window-position=-2600,0`), sem trazer para frente quando há uma aba só; para entender uma
    falha intermitente, gravar o rastro num atributo do elemento (`host.dataset.dbg`), que a página
    lê, em vez de confiar no console do script da extensão.
49. **`%APPDATA%` virtualizado (dez/2026):** rodando de dentro de um app empacotado (MSIX, como o do
    Claude), arquivos já gravados dali em `%APPDATA%\yta` aparecem como uma cópia congelada, não os do
    YTA instalado — pareceu que o yt-dlp não se atualizava havia um mês, e estava em dia. Ler o estado
    real por `\\localhost\C$\Users\<usuário>\AppData\…`.
50. **Testes no repositório:** `npm test` (`scripts/test.mjs`). Em pasta temporária eles sumiram duas
    vezes com a limpeza do sistema.
51. **A unidade do Tailwind vale 3,25 px no YTA (dez/2026):** o `html` tem `font-size: 13px` (a rampa) e
    o Tailwind 4 mede espaço em `rem` (`--spacing: .25rem`). Então `h-8` = 26 px, `min-h-11` = 36 px e o
    antigo painel `w-98`, anotado como 392 px, tinha 318. É assim desde a 1.0, e todas as telas foram
    aprovadas nessa escala. Conta de layout em px usa 3,25, e medir na captura tira a dúvida. Passar
    para 4 px aumentaria tudo 23 %: decisão do dono, com maquete.
52. **Linha inteira clicável sem `div onClick`:** a linha dos Ajustes é o `<label htmlFor>` do controle
    (chave ou botão). O clique em qualquer parte vai para o controle; o clique NO controle não aciona
    duas vezes; controle desativado não reage. O controle continua sendo a parada de Tab, e o anel
    fica nele, longe da borda do cartão, onde o `overflow-hidden` não o corta. Testar com clique de
    mouse de verdade (CDP `Input.dispatchMouseEvent`) no título e na chave.
53. **`e.composedPath()` só vale durante o evento:** guardado para um `requestAnimationFrame` (ou
    depois de um `await`), volta `[]`. A pílula da extensão perguntava "o mouse está sobre o botão?"
    no quadro seguinte e a resposta era sempre não: com o menu aberto por cima de OUTRO vídeo (grade
    do YouTube), descer o mouse pelo menu o fechava. Sobre a própria interface:
    `document.elementsFromPoint(x, y).includes(host)` (o que está na sombra aparece como o host).
54. **Popup da extensão no teste:** numa janela fora da tela, os timers dele atrasam mesmo com as
    flags contra throttling, e a captura saiu com um item "Na fila" que já tinha terminado (o app
    estava certo). Antes de medir ou capturar, chamar `tick()` pela CDP. Para ver estados (baixando,
    YTA fechado) sem o fluxo inteiro: `popup.html` num Edge sem tela com um `chrome.*` falso
    injetado por `Page.addScriptToEvaluateOnNewDocument`.
55. **`all: unset` anula o `hidden`:** o `[hidden] { display: none }` do navegador perde para
    qualquer `display` do autor, e `all: unset` define um. Folha própria (popup, Shadow DOM) leva
    `[hidden] { display: none !important; }`.
56. **Janela que abre depois perde o começo:** o que o processo principal manda antes de a página
    ouvir (`ipcRenderer.on` montado num efeito) some, e um download rápido acaba antes disso — a
    janela de andamento ficava com "—" em média, tempo e conexões. Números de resumo vêm da fonte
    (a fila soma o tempo ativo; o motor guarda o máximo de conexões), a janela nasce com o último
    estado (`dialog-data`) e, já ouvindo, pede de novo pelo mesmo canal (`progress-ready`).
57. **"Menos movimento" não corta transição em curso:** sem a regra `motion-ok:`, o
    `transition-property` volta ao padrão `all`, que ainda casa com a propriedade, e a transição
    que já começou vai até o fim. Captura logo depois de uma mudança saía com a barra no meio: o teste
    espera `CSSTransition.finished` (1 s no máximo) e dois quadros antes de capturar.
58. **O yt-dlp pula pedaços e termina "com sucesso" (dez/2026):** é o padrão dele
    (`--no-abort-on-unavailable-fragments`), e `--print` ainda cala o aviso: o vídeo saía sem um trecho e
    o YTA dizia "Concluído". Usar `--abort-on-unavailable-fragments`; para salvar mesmo faltando,
    `--no-quiet` e contar "Skipping fragment N". Se a conexão caía naquele pedaço, ele sai com código 1
    mesmo com o arquivo gravado. Quem confere é a contagem de quadros (`-f null`), não a duração: o
    buraco não a muda.
59. **Retomar um download em pedaços do yt-dlp perde trechos:** com `--concurrent-fragments`, a anotação
    dele (`.ytdl`) pode ficar à frente do que entrou no arquivo (outra conexão termina enquanto ele
    grava), e ao abortar ele fecha o arquivo com pedaços ainda por gravar. Medido: 7 de 20 retomadas
    depois de uma falha saíram com buraco. Solução: `--keep-fragments` e, antes de retomar, apagar o
    `.part` e o `.ytdl` — ele remonta tudo dos pedaços em disco (20 de 20). No andamento ele não soma
    esses pedaços: somar por fora, ou a barra volta para o começo.
60. **Extensão recarregada deixa o script antigo órfão nas páginas abertas:** `chrome.runtime.id` some e
    `sendMessage` lança na hora (não é promessa rejeitada: `.catch` não pega). O antigo tem de se retirar
    (AbortController nos ouvintes) e o `onInstalled` reinjeta `content.js` (`chrome.scripting`), que roda
    num mundo novo — `window.__ytaButton` do antigo não vale. `scripting` não gera aviso de permissão.
61. **`fs.renameSync` sobrescreve no Windows:** o nome livre escolhido no começo pode ter sido ocupado no
    fim (pausa longa). Conferir de novo na hora de dar o nome final.
62. **Lista longa: `content-visibility: auto` na linha.** Com 1.000 na fila e 3 baixando, a janela caiu de
    22,6 % para 6,3 % de um núcleo sem virtualizar nada. Ele corta o que passa da linha (menus e dicas já
    são portais), e `innerText` de linha fora da vista volta vazio: num teste, rolar até ela.
63. **O electron-updater repete `update-available` e `update-downloaded` a cada conferência** para a
    versão que já está baixada: avisar uma vez por versão.
64. **Teste novo roda primeiro no código antigo:** se passar, não testa nada. O da extensão recarregada
    passava porque a pílula ainda mostrava o "Salvo" de antes. Para olhar o processo principal de fora:
    `--inspect` e `createRequire` com o caminho do `main.cjs` — `process.mainModule` é o app padrão do
    Electron, e os módulos vindos dele são outras instâncias.
65. **Se o login do Instagram ainda vale, quem diz é a página, não a API (dez/2026):** a API de item dá o
    mesmo 401 (`require_login`, "Please wait a few minutes…") a quem está sem login e a quem pediu demais.
    Já ao abrir qualquer página com uma sessão encerrada, a primeira resposta (302, 0,2 s) apaga o
    `sessionid`: basta ler os cookies do perfil depois que a página responde. Reproduz-se sem conta: perfil
    novo e um `sessionid` inventado por `Storage.setCookies`. Com a sessão boa, a API sem o cabeçalho
    `Sec-Fetch-Site: same-origin` responde 200 com a página do site: "não veio JSON" não é falta de login.
66. **Trocar o que o processo principal usa, num teste:** `electron -r arquivo.cjs <pasta>` roda antes do app.
    Depois não adianta: o `main.cjs` desestrutura `spawn` ao carregar. É assim que `test-login.cjs` põe um
    Instagram e um navegador de mentira no lugar dos de verdade.
67. **O `yt-dlp.exe` se descompacta no TEMP (31 MB, `_MEI…`) e só limpa se terminar sozinho:** cada pausa ou
    cancelamento (`taskkill /F`) deixava uma pasta para sempre. Um TEMP por execução, apagado no `close`.
68. **Reaproveitar uma consulta (`-J`) no download (`--load-info-json`):** ela vem com o formato que o yt-dlp
    escolheria sozinho misturado aos dados do vídeo; sem tirar esses campos, um M4A sai com a altura do vídeo.
    Página com vários vídeos pede `--no-clean-info-json`. O arquivo leva cookies e endereços assinados: tratar
    como o de cookies. Se falhar, ele não volta à página sozinho: quem consulta de novo é o app.
69. **yt-dlp aberto à espera (`--config-locations -`):** lê as opções da entrada, uma por linha, na página de
    código do Windows (não em UTF-8): caminho com acento chega errado. Fechar a entrada o encerra e ele se limpa.
70. **`--write-thumbnail` vem antes do download e testa os tamanhos um por vez:** em vídeo antigo do YouTube
    são 6 respostas 404, ~4 s até o áudio começar. Para medir onde o tempo vai, uma linha por etapa com a hora.
