# YTA

Cola um ou mais links de vídeo (YouTube, Instagram e a maioria dos sites), escolhe a pasta e o
formato, e sai o arquivo de áudio ou o vídeo completo — e, com a extensão, acelera os downloads
comuns do navegador. Uma barra e uma lista. App desktop para Windows (Electron + React + Tailwind 4).

## Instalar

Baixe o `YTA-Setup-x.y.z.exe` da [última release](https://github.com/fatalihue/YTA/releases/latest)
e rode. Instala em um clique, só para o usuário atual (sem pedir administrador), em
`%LOCALAPPDATA%\Programs\YTA`, com atalhos no menu Iniciar e na área de trabalho.

O instalador não é assinado: na primeira vez o SmartScreen pode avisar — "Mais informações" →
"Executar assim mesmo".

### Atualização automática

Não precisa procurar: ao abrir (e a cada 4 h) o YTA confere se há versão nova e a baixa em
segundo plano ("Baixando a versão X… N%" na barra de título). Quando termina, aparece a tela
**Nova versão do YTA**, com o que mudou e a pergunta: **Reiniciar e atualizar** instala em silêncio e
reabre já atualizado — downloads em andamento guardam o que já veio e continuam depois —; **Depois**
fecha, e ela instala quando você sair do YTA (o aviso "Versão X pronta" na barra de título e nos
Ajustes reabre a tela). Com o YTA só na bandeja, uma notificação avisa.

O feed é o `latest.yml` da release mais recente, lido pelo endereço fixo
`releases/latest/download/` (sem a API do GitHub, como no TrueReplayer). As notas passadas ao
`npm run release` vão para o `latest.yml` (via `build/release-notes.md`) e viram o "O que mudou".

## A janela

- **Uma barra:** cole (Ctrl+V em qualquer lugar da janela), arraste ou digite um link. Com um link
  aparece a prévia — miniatura, título, canal, duração e o tamanho estimado —, com **M4A · Opus · MP3
  · Vídeo ▾** (no menu do vídeo, as resoluções que aquele vídeo tem, com o tamanho de cada uma), a
  pasta de destino e **Baixar** (ou Enter). Com vários links, um cartão lista cada um (YouTube,
  Instagram, arquivo, playlist), avisa o que já foi baixado ou já está na fila e baixa todos.
- **Uma lista:** em cima, **Agora** — o que está na fila ou baixando, com %, tamanho, conexões,
  velocidade e tempo restante (o mouse em cima mostra Pausar e Cancelar; **Pausar tudo / Retomar
  tudo** no cabeçalho). Embaixo, o que terminou, por dia (Hoje, Ontem, 12 de nov.), com miniatura,
  site, formato, tamanho e pasta: o mouse em cima mostra **Mostrar na pasta** e o menu (Abrir,
  Baixar de novo, Copiar link, Tirar da lista); duplo clique abre. A lupa busca nos baixados e o "…"
  limpa as falhas ou tudo o que já terminou (os arquivos ficam nas pastas). Falhas ficam na lista com o
  motivo e **Tentar de novo**.
- **Ajustes** (ícone na barra de título ou Ctrl+,): uma página com Pastas (áudio, vídeo, arquivos),
  Formato (qualidade do MP3, vídeo compatível com WhatsApp), Contas (YouTube, Instagram), Navegador
  (a extensão e as chaves dos downloads do navegador) e Sistema (iniciar com o Windows, versão).
  Clicar em qualquer parte de uma linha aciona a chave dela; Esc volta.
- **Tema:** segue o claro/escuro do Windows, inclusive a barra de título e as janelas de download.

## Extensão do navegador

Um botão **"Baixar"** (uma pílula) aparece no canto dos vídeos de qualquer site — com regras
próprias no YouTube (página, Shorts, miniaturas, prévias, players embutidos) e no Instagram (feed,
reels, posts, stories) —, como o do IDM:

- **clique na pílula**: baixa com a última escolha (ex.: "Baixar M4A"). Com o mouse parado nela, o YTA
  já consulta o vídeo, e o clique o encontra adiantado;
- **setinha**: menu com áudio (M4A, Opus, MP3), vídeo (Melhor ou as resoluções daquele vídeo, com o
  tamanho), a chave "Compatível com WhatsApp" e **Não mostrar em …** (o site todo; desfaz pelo popup);
- **×** no fim da pílula, discreto: um clique e ela some naquele vídeo (volta ao recarregar a página;
  os outros vídeos continuam com a pílula);
- a própria pílula mostra o andamento: na fila → anel com o % → **Salvo · Abrir pasta** (durante o
  download, clicar nela abre o YTA);
- clique direito em um link: "Baixar com o YTA".

**Popup** (ícone da extensão): no topo, a **chave geral** liga e desliga tudo o que a extensão faz —
desligada, não há botão nos vídeos, captura de downloads nem clique direito, e o ícone fica apagado.
Ligada: o que está baixando agora (velocidade e tempo restante), as chaves dos downloads do navegador
(as mesmas dos Ajustes e da bandeja), os sites em que a pílula foi escondida e **Abrir o YTA**. Com o
**YTA fechado, um ponto laranja no ícone** avisa ("YTA · o app está fechado" ao passar o mouse). Com o navegador aberto, a extensão avisa o YTA a cada minuto
(é o "Conectada" dos Ajustes; com o navegador fechado, eles mostram "Aguardando o navegador" e a hora
da última conexão).

O download acontece no YTA (mesma fila, pasta e formatos); a extensão só envia o pedido. Com o YTA
fechado, ela o abre pelo `yta://` (o Chrome pergunta "Abrir o YTA?" na primeira vez — marque
"sempre permitir") e o app fica só na bandeja.

**Instalar (modo desenvolvedor):** no YTA, Ajustes → Navegador → **Conectar…** (ou ícone da bandeja
→ "Conectar extensão do navegador…"). Ele copia o caminho da pasta da extensão
(`%APPDATA%\yta\extension`); em `chrome://extensions` (ou `edge://extensions`) ative o
"Modo do desenvolvedor" → "Carregar sem compactação" → cole o caminho. A pasta é atualizada pelo
próprio YTA a cada versão e a extensão se recarrega sozinha; as páginas que já estavam abertas recebem
o botão novo sem precisar recarregar (é para isso a permissão `scripting`).

**Segurança:** o YTA escuta só em `127.0.0.1` e só aceita pedidos da extensão (cabeçalho próprio,
que páginas comuns não conseguem enviar, e origem `chrome-extension://` com o ID fixo dela).

## Acelerador de downloads (como o IDM)

Com a extensão, os downloads comuns do navegador (`.zip`, `.exe`, `.iso`, `.pdf`…) passam a ser
feitos pelo YTA, divididos em até **8 conexões**. Servidores que limitam a velocidade por conexão
(distantes ou sobrecarregados) ficam bem mais rápidos; medido: servidor na Suécia 0,4 → 3,0 MB/s,
arquivo de 1 GB 39 → 62 MB/s (o limite do link). Onde uma conexão já enche o link, fica igual.

- **Como funciona:** a extensão segura o download no momento em que o navegador escolhe o nome e
  pergunta ao YTA. Ele assume só o que dá para acelerar — o servidor aceita pedaços, o arquivo tem
  1 MB ou mais e não é página —; aí o navegador cancela o dele e aparece "Baixando com o YTA". O
  resto (arquivos pequenos, `blob:`, servidores sem pedaços, YTA fechado) segue no navegador.
- **Vai junto:** cookies do site (só para o próprio host; em redirecionamento para outro domínio eles
  não vão), a página de origem e o nome que o navegador deu. Guardados cifrados pelo Windows na
  pasta de trabalho do item, para a retomada ter o mesmo acesso.
- **Janela "Baixar arquivo"** (como a do IDM): ao assumir um download, o YTA pergunta o nome (já
  selecionado sem a extensão, para renomear) e a pasta ("Escolher…"), avisa se o nome já existe
  ("vai salvar como Nome (2).zip"), e tem **Lembrar esta pasta** (vira o padrão) e **Não perguntar
  de novo**. Enter baixa, Esc cancela (nada fica no disco).
- **Janela de andamento** (como a do IDM), para tudo que vem do navegador — download capturado
  (depois do "Baixar") e botão "Baixar" do vídeo: porcentagem, baixado, velocidade, tempo restante e
  conexões (no vídeo, o formato/resolução), com a etapa ("Buscando o vídeo…", "Baixando vídeo",
  "Juntando vídeo e áudio"…). **Pausar/Retomar** e **Cancelar** agem no item da fila; **Esconder**
  (ou X, ou Esc) só fecha a janela — o download segue e avisa por notificação no fim. Ao terminar, a
  mesma janela mostra **Concluído** (tamanho, média, tempo e, no arquivo, o máximo de conexões —
  também quando o download acaba antes de ela abrir) com Abrir e Abrir pasta; com erro,
  **Tentar de novo**. Aparece na frente sem roubar o foco, no máximo 3 de cada vez (em cascata; os
  demais só na fila). **Não mostrar esta janela** desliga para os próximos. O que se cola no próprio
  app não abre janela (a fila já mostra).
- **Ligar/desligar as janelas:** Ajustes → Navegador, o ícone da bandeja ou o popup da extensão
  ("Perguntar onde salvar", "Mostrar janela de andamento") — os três mostram as mesmas chaves, com
  os mesmos nomes. Sem "Acelerar downloads", "Perguntar onde salvar" fica travado.
- **Destino sem perguntar:** a pasta lembrada (ou Downloads do Windows); nunca sobrescreve
  ("Nome (2).zip").
- **Links temporários:** muitos sites (GitHub, CDNs) mandam para um link assinado que expira em ~1 h.
  O item guarda o endereço original (é ele que conta para "já baixado" e "Baixar de novo"); se o
  link direto expirar numa pausa longa, o download continua pelo original, dos mesmos pedaços.
- **Fila:** os arquivos entram na mesma fila, com 3 vagas próprias (um vídeo longo não segura um
  arquivo); pausar, retomar (também depois de fechar o app), cancelar e a lista funcionam igual.
  A linha mostra quantas conexões estão baixando.
- **Link direto colado** (ou arrastado, ou clique direito num link `.zip`/`.exe`/…) também vai para o
  acelerador, sem passar pelo yt-dlp.
- **Conexões:** abre uma de cada vez (uma a cada 0,25 s), cada nova pegando metade do maior pedaço
  que falta; quando uma termina, ajuda a que tem mais por fazer. Servidor que recusa conexões a mais
  (429/503) para a rampa ali — nunca fica mais lento que uma conexão só. Conexão parada 30 s ou que
  cai é retomada do ponto onde estava.
- **Segurança:** o arquivo recebe a marca "baixado da internet" (Zone.Identifier), como o navegador
  faz: o Windows continua avisando ao abrir um `.exe`.
- **Desligar:** "Acelerar downloads" nos Ajustes, no popup da extensão ou na bandeja (a escolha fica
  no YTA).

## Bandeja

Fechar a janela deixa o YTA rodando ao lado do relógio (para a extensão sempre achá-lo); "Sair" no
ícone da bandeja encerra de verdade. Pedidos da extensão entram na fila sem abrir a janela e
avisam por notificação do Windows ("Salvo: …" — clique para abrir a pasta).

## Desenvolver e publicar

```
npm install
npm start                      # compila e abre o app
npm run dist                   # gera release/YTA-Setup-x.y.z.exe + latest.yml (sem publicar)
npm run icons                  # regera os ícones (exe/atalhos .ico, bandeja, notificação, extensão)
npm test                       # compila e testa tudo num perfil isolado (~50 s; abre o Edge fora da tela)
npm run ffmpeg                 # baixa o ffmpeg fixado para vendor/ (start e dist já chamam)

npm version patch              # sobe a versão (commit + tag)
npm run release -- "- Novidade 1" "- Novidade 2"
```

`npm test` (`scripts/test.mjs`) confere a janela, as conversões (inclusive com um servidor que recusa
ou derruba pedaços do vídeo: conta os quadros do arquivo), a retomada, a queda da janela, o login (com um
Instagram de mentira, `scripts/test-login.cjs`), o atualizador e a extensão no Edge (se o YouTube recusar a
rede sem login, um vídeo local entra no lugar dele e o teste avisa), e no fim compara o estado do YTA
instalado com o de antes; as capturas ficam em `test-results/`. Por baixo, o app de desenvolvimento abre num perfil isolado: `YTA_TEST_USERDATA`
(histórico, fila, ajustes, localStorage) e `YTA_TEST_DOWNLOADS` (Downloads, Música e Vídeos). Para a
tela de atualização, `YTA_UPDATE_URL` aponta para um feed em localhost: baixa para
`%LOCALAPPDATA%\yta-updater-test` (não o cache do app instalado) e nunca instala. Em modo de teste o
servidor local usa as portas 47831–47833 (o YTA instalado usa 47821–47823), e o teste da extensão
carrega uma cópia dela apontada para essas portas: dá para testar com o YTA de verdade aberto. O app
instalado ignora os três; só ele registra o `yta://`.

`npm run release` exige a árvore limpa no `main`, gera o instalador, envia o código e a tag e cria a
release (marcada como *latest*) com o instalador, o `.blockmap` e o `latest.yml` — os arquivos que
os apps instalados leem para se atualizar. Sem notas, o GitHub gera a partir dos commits.

## No dia a dia

- **Arrastar e soltar** um link do navegador na janela já põe na fila.
- **Link copiado:** ao voltar para a janela com um link de vídeo na área de transferência, aparece
  "Link copiado: … · Colar".
- **Pastas separadas:** áudios vão para uma pasta, vídeos para outra e arquivos para uma terceira
  (padrão: Música, Vídeos e Downloads); a prévia mostra "Salvar em" com a do formato escolhido
  (clique para trocar) e as três ficam nos Ajustes.
- **Playlists do YouTube:** o link da playlist vira os vídeos dela, numerados (01, 02…) numa pasta
  com o nome da playlist. Um vídeo aberto dentro de uma playlist pergunta "Só o vídeo" ou "A
  playlist inteira". Os "Mix" automáticos (`list=RD…`) são infinitos e ficam como vídeo único.
  Baixando a mesma playlist de novo, só os vídeos novos entram (os já baixados são pulados).
- **Baixados:** o histórico guarda os últimos 1.000 downloads; a lista mostra os 300 mais recentes e
  a busca procura em todos. Colar um link já baixado no mesmo formato avisa e oferece "Baixar de novo".
- **Pausar tudo / Retomar tudo** (cabeçalho "Agora"): pausar para os downloads guardando o que já
  veio; retomar continua daí (cada item pausado também tem o seu "Retomar"). Pausados continuam
  pausados ao reabrir o app.
- **A fila sobrevive ao fechar:** o que estava na fila ou baixando volta ao reabrir, e um download
  interrompido continua de onde parou.
- **Capa:** M4A e MP3 saem com a miniatura do vídeo como capa (o Opus não guarda capa).
- **Iniciar com o Windows** (Ajustes ou ícone da bandeja), ligado por padrão: o YTA abre já na bandeja e a
  extensão sempre o encontra.

## Formatos

| Formato | Como é gravado | Quando usar |
|---|---|---|
| **M4A** (padrão) | AAC original, sem conversão | Toca em praticamente tudo (iPhone, Android, Windows, carro) |
| **Opus** | Opus original, sem conversão | Melhor qualidade e menor arquivo; pode não tocar no iPhone e em aparelhos antigos |
| **MP3** | Convertido pelo ffmpeg (128–320 kbps, padrão 256) | Aparelhos antigos, som de carro, pendrive |
| **Vídeo** | MP4: melhor vídeo + melhor áudio, juntados sem recodificar | Vídeo completo; resolução escolhível |

M4A e Opus só trocam a embalagem, então saem em segundos e sem perda. Se não houver o codec
original, o app converte (AAC 192 kbps ou Opus 160 kbps). Título, artista, ano e link vão para os
metadados em todos os formatos.

No **Vídeo**, o padrão é a maior resolução disponível. Com um único link, a lista mostra só as
resoluções que aquele vídeo tem; com vários, a escolha vale como teto (cada vídeo sai nela ou na
maior abaixo). Na mesma resolução, prefere H.264 + AAC; acima de 1080p o YouTube só oferece VP9/AV1.
Atenção ao tamanho: 1 h em 4K passa fácil de 10 GB.

**Converter para H.264 se preciso (WhatsApp)** garante MP4 com H.264 + AAC: o que já vier assim só
é juntado; o resto é convertido pela placa de vídeo (NVIDIA, Intel ou AMD) ou, sem ela, pelo
processador. O arquivo convertido fica maior (4K em H.264 ≈ 2× o VP9).

## Outros sites

Qualquer link `http(s)` é aceito. O yt-dlp reconhece ~1.800 sites (Vimeo, X/Twitter, TikTok,
Facebook, Reddit, Twitch, Dailymotion, SoundCloud, sites de notícia…) e tem um extrator genérico
que procura o vídeo no HTML das outras páginas. Se nem assim achar, a extensão manda junto o arquivo
de vídeo que a página estava tocando (`.m3u8`, `.mpd`, `.mp4`) e o YTA baixa direto dele, com o
título da página — o mesmo truque do IDM.

- Páginas com vários vídeos baixam todos (um arquivo por vídeo).
- Muitos sites exigem conta (Vimeo, Reddit…): "Entrar e tentar de novo" abre o site na janela de
  login do YTA; entre e feche a janela.
- Serviços com **DRM** (Netflix, Prime Video, Disney+, Spotify, Globoplay…) não dá para baixar.
- Extratores do yt-dlp às vezes quebram quando um site muda; o YTA atualiza o yt-dlp ao abrir e a cada
  12 h com ele aberto, e as correções chegam sozinhas.

## Instagram

Aceita links de posts, reels, IGTV e stories. O arquivo sai como "conta - código do post" (o título
que o Instagram dá é genérico) e a primeira linha da legenda vira o título nos metadados. Um
carrossel vira um arquivo por item. No vídeo, o app prefere a versão H.264 do
Instagram (compatível com o WhatsApp), mesmo quando existe uma de resolução maior em VP9. O
Instagram exige login para muita coisa (stories sempre) e bloqueia quem baixa demais em sequência.

**Stories:** o link de um story (`/stories/conta/123…/`) baixa só aquele story; o botão da extensão
segue o story que está na tela ao passar para o próximo. **Destaques** (`/stories/highlights/…`)
baixam o destaque inteiro: o endereço é do destaque, não do item, e o botão avisa ("Baixar destaque
inteiro"). Um link sem número (`/stories/conta/`) baixa todos os stories atuais da conta. O YTA não clica
em "Ver story", mas não dá para garantir que o Instagram não conte o acesso como visualização.

**Quando o yt-dlp não consegue:** a API de stories que ele usa parou de responder, e num carrossel
com foto e vídeo ele para na primeira foto. Nesses casos, com a conta conectada no YTA, ele busca
direto ("Buscando com o login do YTA…"): com id (story, post, reel, carrossel), pela API de item,
com os cookies do login; destaque e "todos os stories da conta", pela página aberta invisível no
perfil de login do YTA, que é também o plano B do story compartilhado com você (`?dlrf=…`, que vai
junto). Sem a conta conectada, esses casos seguem pedindo login.

**Fotos:** no formato Vídeo, um carrossel salva vídeos e fotos (.jpg), como "conta - código-1",
"-2"… na ordem do post. Num formato de áudio, salva o áudio dos vídeos; se o link só tem fotos
(story de foto, post de foto), salva as fotos.

## Login

Às vezes o YouTube pede "confirme que você não é um robô" (comum depois de muitos downloads seguidos
do mesmo IP) ou exige login por restrição de idade; o Instagram exige login para muitos posts.
"Entrar nas contas…", nos Ajustes, abre o Chrome (ou o Edge, se não houver Chrome) num perfil separado,
só do YTA, com abas do YouTube e do Instagram (dá para abrir qualquer outro site nessa janela); "Entrar
e tentar de novo", num item, abre só o site dele. Entre e feche a janela. O login fica
nesse perfil, sem mexer no seu navegador, e é usado **apenas** quando o site exige: o app lê os cookies do
perfil (invisível, em 0,4 s, sem abrir o site) e o item tenta de novo sozinho. Se a recusa foi à rede inteira
(o pedido de robô, o limite de acessos), os itens daquele site começam já com o login por 24 h, sem perder 3 s
cada um na tentativa que falharia. Se a sessão envelheceu, o navegador visita o site e a renova. No disco, os
cookies ficam só nesse perfil, cifrados pelo navegador; o yt-dlp os recebe num arquivo temporário, apagado
assim que ele termina. "Sair" apaga o perfil e os cookies. Se o site encerra a sessão (o Instagram faz isso), o item falha
com "O login do Instagram expirou. Entre de novo.", os Ajustes voltam a "Não conectado" e, depois de entrar,
ele baixa sozinho.

## Como funciona

- Vários links de uma vez (um por linha) entram numa fila que processa até 3 itens ao mesmo tempo.
- **Para começar rápido:** o que demora é o site dizer onde estão os arquivos do vídeo (~4 s no YouTube com
  login). O download parte da consulta que a prévia, o menu da extensão ou o mouse parado na pílula já
  fizeram (vale por 10 min), e aí começa em menos de 1 s. Depois de cada uso, um yt-dlp fica aberto por 3 min
  à espera do próximo (0,7 s a menos, 73 MB de memória). A capa do M4A e do MP3, no YouTube, vem enquanto o
  áudio baixa.
- Se a conexão cair, o item tenta de novo sozinho (até 3 vezes) e continua de onde parou.
- Se nem assim o site entregar um pedaço do vídeo, o YTA salva sem ele e avisa: "Faltou 1 pedaço" na
  lista, "Incompleto" na janela de andamento. Com mais de 3 faltando, é falha.
- Cada arquivo é baixado em pedaços, 8 ao mesmo tempo (como o IDM): o YouTube limita a velocidade
  por conexão, e assim o vídeo passa de ~15 MB/s para ~65–70 MB/s. Os pedaços ficam guardados até o
  vídeo terminar de baixar, para retomar sem perder nenhum: enquanto baixa, ele ocupa o dobro na pasta
  temporária do Windows.
- O yt-dlp usa o próprio YTA como motor JavaScript (Node embutido), que ele exige para o YouTube.
- O `yt-dlp.exe` oficial é baixado do GitHub na primeira abertura (para `%APPDATA%\yta\bin`, conferido
  por SHA-256) e atualizado ao abrir e a cada 12 h com o app aberto — o YouTube quebra versões antigas
  com frequência.
- O yt-dlp só baixa; a gravação final é feita pelo ffmpeg (build "essentials" da gyan.dev, a fonte
  de Windows indicada pelo ffmpeg.org; versão fixada em `scripts/fetch-ffmpeg.mjs` e conferida por
  SHA-256, que `npm start` e `npm run dist` baixam para `vendor/` quando falta), que informa o
  progresso real. O arquivo nunca sobrescreve outro: se o nome existe, vira "Nome (2).m4a".
- Pasta, formato e qualidade escolhidos ficam lembrados.
