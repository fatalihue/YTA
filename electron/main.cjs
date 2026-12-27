const { app, BrowserWindow, ipcMain, dialog, shell, Menu, clipboard, safeStorage, nativeTheme, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { spawn, execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { autoUpdater } = require('electron-updater');
const bridge = require('./bridge.cjs');
const accel = require('./accel.cjs');

// ffmpeg (build "essentials" da gyan.dev, versão fixada e conferida por SHA-256 em
// scripts/fetch-ffmpeg.mjs): no app instalado fica em resources/ffmpeg; rodando do código, em vendor/.
const ffmpegPath = app.isPackaged
  ? path.join(process.resourcesPath, 'ffmpeg', 'ffmpeg.exe')
  : path.join(__dirname, '..', 'vendor', 'ffmpeg.exe');

// Testes automáticos: perfil isolado (nunca no app instalado) — histórico, fila, ajustes e o
// localStorage à parte do usuário. O Electron não lê o APPDATA do ambiente; tem de ser aqui,
// antes de qualquer caminho de userData e antes do "ready".
const TEST = !app.isPackaged && Boolean(process.env.YTA_TEST_USERDATA);
if (TEST) app.setPath('userData', process.env.YTA_TEST_USERDATA);

const YTDLP_RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';
// Ícone das janelas: no app instalado, nenhum — o Windows usa o do YTA.exe (o .ico com todos os
// tamanhos, recomendado pelo Electron); rodando do código, o do Electron seria o padrão.
const windowIcon = app.isPackaged ? undefined : path.join(__dirname, 'icon.png');
const binDir = path.join(app.getPath('userData'), 'bin');
const ytdlpPath = path.join(binDir, 'yt-dlp.exe');
const workRoot = path.join(app.getPath('temp'), 'yta');
// Testes automáticos: Downloads, Música e Vídeos trocadas por uma pasta de teste (nunca no app
// instalado) — as pastas padrão de áudio e vídeo saem daqui, e nada pode cair nas do usuário.
if (!app.isPackaged && process.env.YTA_TEST_DOWNLOADS) {
  for (const name of ['downloads', 'music', 'videos']) app.setPath(name, process.env.YTA_TEST_DOWNLOADS);
}
// Cookies do login (ver o bloco de login mais abaixo), como o navegador os entrega: só na memória. No
// disco quem os guarda é o perfil do navegador, cifrados. Até a 2.0.8 ficavam também num .txt legível.
let loginCookies = null;
const oldCookiesFile = path.join(app.getPath('userData'), 'youtube-cookies.txt');
/** O yt-dlp só lê cookies e consultas prontas de um arquivo: um por execução, apagado assim que ela termina. */
function fileForRun(dir, name, ext, data) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}-${randomUUID()}.${ext}`);
  fs.writeFileSync(file, data);
  return file;
}
const cookiesForRun = (dir) => fileForRun(dir, 'cookies', 'txt', netscapeCookies(loginCookies || []));

/**
 * O yt-dlp precisa de um motor JavaScript para conversar direito com o YouTube. O próprio
 * executável do app vira um Node com ELECTRON_RUN_AS_NODE=1, então não há nada a instalar.
 */
const ytdlpEnv = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', ELECTRON_RUN_AS_NODE: '1' };
const jsRuntimeArgs = ['--js-runtimes', `node:${process.execPath}`];

/*
 * Toda consulta e todo download do yt-dlp começam aqui (runYtDlp):
 * - o executável se descompacta numa pasta do TEMP (31 MB) que só ele apaga, ao terminar sozinho: pausado
 *   ou cancelado, ela ficava no disco para sempre. Cada execução tem o seu TEMP, que o YTA apaga;
 * - ele leva 0,7 s para abrir. Depois de cada uso, outro fica aberto esperando as opções pela entrada
 *   (--config-locations -), e o próximo começa na hora. Sem uso por 3 min, a entrada fecha e ele sai
 *   sozinho: são 73 MB de memória. Ao fechar o YTA, o Windows o encerra, e a pasta dele sai na próxima
 *   abertura.
 */
const SPARE_AFTER = 1000; // antes disso, disputaria o disco com o que acabou de abrir
const SPARE_FOR = 3 * 60_000;
// Pela entrada, ele lê na página de código do Windows: um caminho com acento (a pasta do usuário) chegaria errado.
const PLAIN = /^[\x20-\x7e]*$/;
let spare = null;

function spawnYtDlp(args) {
  const temp = path.join(workRoot, `tmp-${randomUUID().slice(0, 8)}`);
  fs.mkdirSync(temp, { recursive: true });
  const child = spawn(ytdlpPath, args, { windowsHide: true, env: { ...ytdlpEnv, TEMP: temp, TMP: temp } });
  child.once('close', () => fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {}));
  return child;
}
function openSpare() {
  if (spare || updatingTool || !PLAIN.test(workRoot + process.execPath) || !fs.existsSync(ytdlpPath)) return;
  let child;
  try {
    child = spawnYtDlp(['--config-locations', '-']);
  } catch {
    return; // o antivírus segurando o .exe, por exemplo: o próximo download abre o seu
  }
  spare = child;
  child.on('error', () => {});
  child.stdin.on('error', () => {}); // ele saiu antes de receber as opções
  child.once('close', () => spare === child && (spare = null));
  setTimeout(() => spare === child && closeSpare(), SPARE_FOR);
}
function closeSpare() {
  spare?.stdin.end();
  spare = null;
}
function runYtDlp(args) {
  setTimeout(openSpare, SPARE_AFTER);
  if (!spare || !isAlive(spare) || !args.every((a) => PLAIN.test(a))) return spawnYtDlp(args);
  const child = spare;
  spare = null;
  child.stdin.end(args.map((a) => `'${a.replaceAll("'", `'"'"'`)}'`).join('\n'));
  return child;
}

let win = null;
const jobs = new Map(); // id → { child, cancelled }
let toolReady = null; // promessa: yt-dlp presente e atualizado
let toolStatus = { state: 'pending' };

function send(channel, payload) {
  if (channel === 'tool-status') toolStatus = payload;
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/** Baixa o yt-dlp e confere com a soma publicada: um arquivo errado (página de login de um Wi-Fi,
 * download cortado) ficaria no lugar dele para sempre. */
async function downloadYtDlp() {
  fs.mkdirSync(binDir, { recursive: true });
  const get = async (name) => {
    const res = await fetch(`${YTDLP_RELEASE}/${name}`);
    if (!res.ok) throw new Error(`GitHub respondeu ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  };
  const [exe, sums] = await Promise.all([get('yt-dlp.exe'), get('SHA2-256SUMS')]);
  const expected = /^([0-9a-f]{64})\s+yt-dlp\.exe\s*$/m.exec(sums.toString('utf8'))?.[1];
  if (!expected || createHash('sha256').update(exe).digest('hex') !== expected) throw new Error('O yt-dlp chegou incompleto ou alterado.');
  const tmp = `${ytdlpPath}.tmp`;
  fs.writeFileSync(tmp, exe);
  fs.renameSync(tmp, ytdlpPath);
}

const updateStamp = path.join(binDir, 'last-update-check');
const UPDATE_EVERY = 12 * 60 * 60 * 1000;
let updatingTool = null;
/** Atualiza o yt-dlp (no máximo a cada 12 h). Pode rodar com downloads andando: ele confere a versão
 * nova e troca o .exe renomeando. */
function updateYtDlp() {
  if (updatingTool) return updatingTool;
  try {
    if (Date.now() - fs.statSync(updateStamp).mtimeMs < UPDATE_EVERY) return Promise.resolve();
  } catch {}
  closeSpare(); // aberto, ele seguraria o .exe antigo no disco (e o próximo download usaria a versão antiga)
  updatingTool = new Promise((resolve) => {
    execFile(ytdlpPath, ['-U'], { windowsHide: true, timeout: 10 * 60_000 }, (err) => {
      if (!err) fs.writeFileSync(updateStamp, new Date().toISOString());
      updatingTool = null;
      resolve();
    });
  });
  return updatingTool;
}
/** O YTA passa semanas aberto na bandeja, e quando o YouTube muda só um yt-dlp novo volta a baixar. */
const keepToolFresh = () => (toolReady ? updateYtDlp() : prepareTool());

function prepareTool() {
  toolReady = (async () => {
    if (!fs.existsSync(ytdlpPath)) {
      send('tool-status', { state: 'installing' });
      await downloadYtDlp();
      fs.writeFileSync(updateStamp, new Date().toISOString()); // acabou de vir: é a versão mais nova
    } else {
      send('tool-status', { state: 'updating' });
      // Falha de rede não impede o uso da versão local; internet lenta também não segura a fila
      // (a atualização continua em segundo plano).
      await Promise.race([updateYtDlp(), sleep(20_000)]);
    }
    send('tool-status', { state: 'ready' });
  })().catch((err) => {
    send('tool-status', { state: 'error', message: err.message });
    toolReady = null;
    throw err;
  });
  toolReady.catch(() => {});
  return toolReady;
}

function friendlyError(stderr) {
  // "Reading options from STDIN": o aviso do yt-dlp que esperava aberto, não um erro.
  const lines = stderr.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('Reading options'));
  const raw = (lines.findLast((l) => l.startsWith('ERROR:')) || lines.at(-1) || '').trim().replace(/^ERROR:\s*(\[[^\]]+\]\s*[\w-]+:\s*)?/, '');
  if (/no space left|errno 28\b/i.test(stderr)) return 'Sem espaço no disco.';
  if (MISSING_PIECE.test(raw)) return INCOMPLETE;
  if (/\bdrm\b/i.test(raw)) return 'Protegido por DRM: este site não permite baixar o vídeo.';
  if (/private video/i.test(raw)) return 'O vídeo é privado.';
  if (/requested format is not available/i.test(raw)) return 'Este vídeo não tem áudio disponível nesse formato (pode ser mudo).';
  if (/unavailable|not available|does not exist/i.test(raw)) return 'O vídeo não está disponível.';
  if (/sign in to confirm your age|age-restricted/i.test(raw)) return 'O vídeo tem restrição de idade e exige login no YouTube.';
  if (/sign in to confirm/i.test(raw)) return 'O YouTube pediu verificação de que não é um robô e exige login.';
  if (/cookies/i.test(raw) && /invalid|expired|no longer valid/i.test(raw)) return 'O login do YouTube expirou. Entre de novo.';
  if (/empty media response/i.test(raw)) return 'O Instagram exige login para este conteúdo.';
  if (GENERIC_LOGIN.test(raw)) return 'Este site exige login. Entre na conta pelo YTA e tente de novo.';
  if (/rate-?limit/i.test(raw)) return 'O Instagram limitou os acessos. Entre na conta ou tente mais tarde.';
  if (/there is no video in this post|no video formats/i.test(raw)) return 'Este post não tem vídeo.';
  // O site respondeu (não é falta de internet): "unable to download webpage: HTTP Error 404".
  if (/HTTP Error 404|HTTP Error 410/i.test(raw)) return 'O vídeo não existe mais nesse endereço.';
  if (/HTTP Error 40[13]/i.test(raw)) return 'O site recusou o acesso (pode exigir login).';
  if (/unable to download webpage|getaddrinfo|timed out|connection/i.test(raw)) return 'Sem conexão. Verifique a internet.';
  if (/is not a valid url/i.test(raw)) return 'Endereço inválido.';
  if (/unsupported url|no video could be found|no media found/i.test(raw)) return 'Não encontrei vídeo nesta página.';
  if (/live event|is live/i.test(raw)) return 'Transmissões ao vivo não podem ser baixadas.';
  return raw || 'O yt-dlp encerrou sem dizer o motivo.';
}

/** Pedidos que só passam com login (verificação de robô, idade, Instagram e qualquer site que peça conta). */
const GENERIC_LOGIN = /login required|requires? (a )?log ?in|you need to log in|logged-in|authentication is required|registered users|members only|use --cookies/i;
const LOGIN_ERRORS = new RegExp(`sign in to confirm|age-restricted|confirm your age|empty media response|rate-?limit|${GENERIC_LOGIN.source}`, 'i');
/** A página não tem vídeo que o yt-dlp reconheça (aí vale tentar o arquivo que a extensão viu). */
const NOT_FOUND = /unsupported url|no video could be found|no media found|no video formats/i;
/**
 * O servidor não entregou um pedaço do vídeo (com --abort-on-unavailable-fragments). "write to closed
 * file" é o mesmo caso: o yt-dlp desistiu enquanto ainda gravava outro pedaço.
 */
const MISSING_PIECE = /fragment \d+ not found|write to closed file/i;
const INCOMPLETE = 'O site não entregou o vídeo inteiro. Tente de novo mais tarde.';
const MAX_MISSING = 3; // faltando até isto, vale salvar avisando; mais, não é o vídeo

/** Rede, bloqueio temporário ou processo encerrado sem motivo valem nova tentativa; vídeo privado não. */
function isRetryable(stderr) {
  return !LOGIN_ERRORS.test(stderr) && !NOT_FOUND.test(stderr) && !/\bdrm\b|private video|unavailable|not available|does not exist|no video in this post|not a valid url|live event|is live/i.test(stderr);
}

/** O yt-dlp falhou: a mensagem para a lista e o que dá para fazer a respeito. */
function ytDlpError(stderr) {
  const missingPiece = MISSING_PIECE.test(stderr);
  return Object.assign(new Error(friendlyError(stderr)), { stderr, missingPiece, retryable: missingPiece || isRetryable(stderr), needsLogin: LOGIN_ERRORS.test(stderr) });
}

/** Uma consulta do yt-dlp (-J): o que ele leu do site, sem baixar nada. */
function askYtDlp(args, limit) {
  return new Promise((resolve, reject) => {
    const child = runYtDlp([...jsRuntimeArgs, '--no-warnings', '--encoding', 'utf-8', '-J', ...args]);
    const out = [];
    let stderr = '';
    const timer = setTimeout(() => {
      stderr = 'ERROR: timed out';
      killTree(child.pid);
    }, limit);
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.setEncoding('utf8').on('data', (c) => (stderr = (stderr + c).slice(-20_000)));
    const fail = (why) => {
      clearTimeout(timer);
      reject(ytDlpError(why));
    };
    child.on('error', (err) => fail(err.message));
    child.on('close', (code) => {
      if (code !== 0) return fail(stderr);
      clearTimeout(timer);
      try {
        resolve(JSON.parse(Buffer.concat(out).toString('utf8')));
      } catch {
        fail('');
      }
    });
  });
}

/** Site do link (define qual login usar): youtube, instagram ou o domínio (ex.: vimeo.com). */
function siteOf(url) {
  let host = '';
  try {
    host = new URL(url).hostname.replace(/^(www|m)\./, '');
  } catch {}
  if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) return 'youtube';
  if (/(^|\.)instagram\.com$/.test(host)) return 'instagram';
  return host || 'outro';
}

const MAX_ATTEMPTS = 3;
const RETRY_DELAYS = [3000, 8000]; // antes da 2ª e da 3ª tentativa

/** Espera interrompível pelo cancelamento. */
async function pause(job, ms) {
  for (let t = 0; t < ms && !job.cancelled; t += 200) await new Promise((r) => setTimeout(r, 200));
}
/** Espera `promise`, ou o cancelamento do item. */
function orCancelled(job, promise) {
  return new Promise((resolve, reject) => {
    job.abort = () => reject(new Cancelled());
    promise.then(resolve, reject);
  }).finally(() => (job.abort = null));
}

function killTree(pid) {
  execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
}
const isAlive = (child) => child && child.exitCode === null && child.signalCode === null;

const num = (v) => (v === undefined || v === 'NA' || v === 'N/A' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

/** Lê a saída linha a linha. */
function onLines(stream, cb) {
  let buffer = '';
  stream.setEncoding('utf8'); // um acento cortado entre dois blocos não vira "�"
  stream.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop();
    lines.forEach(cb);
  });
}

/** Envia no máximo um evento de progresso a cada 150 ms (o último sempre passa). */
function throttled(fn) {
  let last = 0;
  return (payload, force) => {
    const now = Date.now();
    if (force || now - last >= 150) {
      last = now;
      fn(payload);
    }
  };
}

function safeName(name) {
  const clean = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[. ]+$/, '')
    .slice(0, 180)
    .trim();
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(clean)) return `_${clean}`;
  return clean || 'audio';
}

// Nomes já escolhidos por itens em andamento (com itens em paralelo, o arquivo ainda não existe).
const reserved = new Set();

/** "Nome.m4a", ou "Nome (2).m4a" se já existir — nunca sobrescreve. */
function uniqueFile(folder, name, ext) {
  const dot = ext ? `.${ext}` : ''; // arquivo baixado pelo acelerador pode não ter extensão
  let candidate = path.join(folder, `${name}${dot}`);
  const taken = (p) => reserved.has(p.toLowerCase()) || fs.existsSync(p) || fs.existsSync(`${p}.part`);
  for (let n = 2; taken(candidate); n++) {
    candidate = path.join(folder, `${name} (${n})${dot}`);
  }
  return candidate;
}

/**
 * Dá o nome final ao arquivo pronto e devolve o caminho em que ficou. O nome foi escolhido no começo;
 * se nesse meio-tempo (uma pausa longa) apareceu outro arquivo com ele, sai como "Nome (2)": no
 * Windows, renomear por cima apagaria o do usuário sem avisar.
 */
function moveInto(part, out) {
  const { dir, name, ext } = path.parse(out);
  const target = fs.existsSync(out) ? uniqueFile(dir, name, ext.slice(1)) : out;
  fs.renameSync(part, target);
  return target;
}

/**
 * Formatos de saída. M4A e Opus pegam o fluxo original do YouTube e só trocam a embalagem
 * (sem perda e quase instantâneo); recodificam apenas se o vídeo não tiver esse codec.
 * MP3 sempre converte.
 */
// Sem HLS (m3u8): no modo em pedaços o yt-dlp passaria a preferi-los, e eles não informam o
// tamanho (progresso e tempo restante oscilam) nem a taxa do áudio.
const NO_HLS = '[protocol!*=m3u8]';

// O último "/best[acodec!=?none]" aceita formato de codec desconhecido: um .mp4 direto (ex.: story do
// Instagram pego pelo navegador) não informa codecs, e o ffmpeg tira o áudio dele.
const FORMATS = {
  m4a: {
    // Sem faixa só de áudio (posts do Instagram), usa o arquivo com vídeo e tira o áudio dele.
    select: `bestaudio[ext=m4a][acodec^=mp4a]${NO_HLS}/bestaudio${NO_HLS}/bestaudio/best[acodec!=none]/best[acodec!=?none]`,
    original: (acodec) => /^mp4a/.test(acodec || ''),
    encode: ['-c:a', 'aac', '-b:a', '192k'],
    muxer: ['-f', 'ipod', '-movflags', '+faststart'],
  },
  opus: {
    select: `bestaudio[acodec=opus]${NO_HLS}/bestaudio${NO_HLS}/bestaudio/best[acodec!=none]/best[acodec!=?none]`,
    original: (acodec) => acodec === 'opus',
    encode: ['-c:a', 'libopus', '-b:a', '160k'],
    muxer: ['-f', 'opus'],
  },
  mp3: {
    select: `bestaudio${NO_HLS}/bestaudio/best[acodec!=none]/best[acodec!=?none]`,
    original: () => false,
    encode: (bitrate) => ['-c:a', 'libmp3lame', '-b:a', `${bitrate}k`, '-id3v2_version', '3'],
    muxer: ['-f', 'mp3'],
  },
};

class Cancelled extends Error {}

/**
 * Vídeo: maior resolução até o teto pedido; na mesma resolução, prefere H.264 + AAC (tocam em
 * tudo). Acima de 1080p o YouTube só tem VP9/AV1. Vídeo e áudio vêm em arquivos separados (a
 * vírgula) para o ffmpeg juntar com progresso; vídeos antigos só com formato combinado caem no "b".
 */
const VIDEO_SORT = 'res,fps,vcodec:h264,acodec:aac';
// Instagram: as versões DASH (as de maior resolução) costumam ser VP9, que o WhatsApp recusa. A
// versão H.264 é a "progressiva" (vídeo e áudio juntos, ids sem "dash-"), cujo codec o yt-dlp não
// conhece, então ela é pedida pelo nome. Sem ela, cai na melhor DASH.
const instagramVideoSelect = (maxHeight) => `b[format_id!^=dash]${NO_HLS}/${videoSelect(maxHeight)}`;
function videoSelect(maxHeight) {
  const h = maxHeight ? `[height<=${Number(maxHeight)}]` : '';
  return `(bv*${h}${NO_HLS},ba${NO_HLS})/b${h}${NO_HLS}/(bv*${h},ba)/b${h}/b`;
}

/**
 * Retomada de um download em pedaços: apaga o arquivo em montagem, e o yt-dlp o refaz com os pedaços
 * guardados (--keep-fragments), sem baixar nada de novo. Continuar de onde ele anotou não serve: com 8
 * pedaços ao mesmo tempo a anotação (.ytdl) pode estar à frente do arquivo, e o vídeo saía sem um trecho.
 * Devolve quanto há em disco de cada arquivo: o yt-dlp não soma isso no andamento.
 */
async function rebuildFromPieces(workDir) {
  const kept = {};
  const files = fs.readdirSync(workDir);
  for (const note of files.filter((f) => f.endsWith('.ytdl'))) {
    const file = note.slice(0, -'.ytdl'.length);
    const pieces = files.filter((f) => f.startsWith(`${file}.part-Frag`) && /\d$/.test(f));
    if (!pieces.includes(`${file}.part-Frag1`)) continue; // nada baixado ainda, ou pausado numa versão anterior
    // Recém-encerrado, o yt-dlp pode segurar o arquivo por um instante.
    for (const f of [`${file}.part`, note]) await fs.promises.rm(path.join(workDir, f), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    const stats = await Promise.all(pieces.map((f) => fs.promises.stat(path.join(workDir, f))));
    kept[file] = { count: pieces.length, bytes: stats.reduce((sum, s) => sum + s.size, 0) };
  }
  return kept;
}

/** Fluxo pronto: os pedaços dele já estão no arquivo e só ocupam espaço. */
function dropPieces(file) {
  const { dir, base } = path.parse(file);
  for (const f of fs.readdirSync(dir)) if (f.startsWith(`${base}.part-Frag`)) fs.rm(path.join(dir, f), { force: true }, () => {});
}

// O YouTube limita a velocidade por conexão (~15 MB/s no vídeo). Como o IDM: o arquivo vira pedaços
// (dashy) e 8 são baixados ao mesmo tempo. Medido: 15 → 67 MB/s; 16 não ganha mais. A consulta da prévia
// pede igual, porque o download parte dela.
const IN_PIECES = ['--extractor-args', 'youtube:formats=dashy'];

/**
 * Capa do YouTube: a maior que existir, buscada enquanto o áudio baixa. O yt-dlp a procuraria antes, um
 * tamanho por vez, e em vídeo antigo os maiores não existem: o áudio esperava 4 s.
 */
const YT_ID = /(?:[?&]v=|youtu\.be\/|\/(?:shorts|embed|live|v)\/)([\w-]{11})(?![\w-])/;
const YT_COVER = 'capa.jpg';
async function youtubeCover(videoId, file) {
  const sizes = ['maxresdefault', 'hq720', 'sddefault', 'hqdefault'].map((size) =>
    net
      .fetch(`https://i.ytimg.com/vi/${videoId}/${size}.jpg`, { signal: AbortSignal.timeout(10_000) })
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .catch(() => null),
  );
  for (const size of sizes) {
    const image = await size;
    if (image) return fs.promises.writeFile(file, Buffer.from(image)).catch(() => {}); // cancelado, a pasta já não existe
  }
}

/**
 * Etapa 1: yt-dlp baixa o(s) fluxo(s) para uma pasta de trabalho.
 * - info: a consulta já feita (lookUp); com ela, o site não é consultado de novo;
 * - skipMissing: aceita até MAX_MISSING pedaços a menos (e conta quantos); sem ele, um pedaço que não vem
 *   é falha.
 */
async function fetchStreams(job, id, url, workDir, format, maxHeight, { withLogin = false, referer = null, title = null, skipMissing = false, info = null } = {}) {
  const kept = await rebuildFromPieces(workDir);
  if (job.cancelled) throw new Cancelled();
  const video = format === 'video';
  // Capa: o Opus (Ogg) não guarda imagem pelo ffmpeg, então só M4A e MP3 pedem a miniatura.
  const cover = format === 'm4a' || format === 'mp3';
  const videoId = cover && siteOf(url) === 'youtube' ? YT_ID.exec(url)?.[1] : null;
  if (videoId) job.cover ??= youtubeCover(videoId, path.join(workDir, YT_COVER));
  const jar = withLogin ? cookiesForRun(workDir) : null;
  const infoFile = info ? fileForRun(workDir, 'info', 'json', info) : null;
  const cleanUp = () => [jar, infoFile].forEach((f) => f && fs.rmSync(f, { force: true }));
  const args = [
    ...jsRuntimeArgs,
    ...(jar ? ['--cookies', jar] : []),
    ...(referer ? ['--referer', referer] : []),
    '--no-playlist',
    '--no-simulate',
    '--progress',
    '--newline',
    '--encoding', 'utf-8',
    // Conexão parada por 30 s conta como queda: o yt-dlp tenta de novo sozinho (até 10×) e
    // continua de onde parou; se mesmo assim falhar, runJob reinicia o processo, que retoma o .part.
    '--socket-timeout', '30',
    '--retries', '10',
    '--retry-sleep', `http:${TEST ? 0 : 'exp=1:10'}`,
    ...IN_PIECES,
    '--concurrent-fragments', '8',
    '--keep-fragments', // para retomar: ver rebuildFromPieces
    // Pedaço recusado: 4 novas tentativas (~15 s) e para; runJob recomeça com um endereço novo. O padrão
    // do yt-dlp é PULAR o pedaço e terminar "com sucesso": o vídeo saía sem um trecho, como "Concluído".
    '--fragment-retries', '4',
    '--retry-sleep', `fragment:${TEST ? 0 : 'exp=1:8'}`,
    // --print cala os avisos; aqui eles dizem quais pedaços foram pulados.
    skipMissing ? '--no-quiet' : '--abort-on-unavailable-fragments',
    ...(video
      ? ['-S', VIDEO_SORT, '-f', siteOf(url) === 'instagram' ? instagramVideoSelect(maxHeight) : videoSelect(maxHeight)]
      : ['-f', FORMATS[format].select]),
    '--ffmpeg-location', ffmpegPath,
    // ID cortado em 64 bytes: num .mp4 direto ele é o nome do arquivo no CDN, com a query assinada,
    // e o caminho passava do limite do Windows ("Invalid argument").
    '-o', path.join(workDir, '%(id).64B.%(format_id).32B.%(ext)s'),
    ...(cover && !videoId
      ? ['--write-thumbnail', '--convert-thumbnails', 'jpg', '-o', `thumbnail:${path.join(workDir, '%(id).64B.thumb.%(ext)s')}`]
      : []),
    '--progress-template',
    'download:YTA_PROGRESS %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s %(progress.fragment_index)s %(progress.fragment_count)s',
    '--print', 'before_dl:YTA_META %(.{id,extractor,title,description,uploader,channel,artist,duration,upload_date,webpage_url,acodec,vcodec,height,filesize,filesize_approx,thumbnail,filename})j',
    '--print', 'after_move:YTA_FILE %(filepath)s',
    // Sem "no-clean", ele descartaria os vídeos de uma página que tem vários.
    ...(infoFile ? ['--no-clean-info-json', '--load-info-json', infoFile] : [url]),
  ];
  const progress = throttled((p) => send('job-event', { id, type: 'progress', stage: 'download', ...p }));

  return new Promise((resolve, reject) => {
    const child = runYtDlp(args);
    job.child = child;
    let stderr = '';
    let meta = null;
    let missing = 0; // pedaços pulados (skipMissing)
    let unfinished = 0; // fluxos começados e ainda não gravados
    let current = null; // fluxo sendo baixado agora
    // Por item baixado, na ordem: um vídeo do YouTube é um item; um carrossel do Instagram, vários.
    const entries = []; // [{ meta, streams: [{ file, hasVideo, hasAudio, height }] }]

    onLines(child.stdout, (line) => {
      if (line.startsWith('YTA_META ')) {
        let m;
        try {
          m = JSON.parse(line.slice('YTA_META '.length));
        } catch {
          m = {};
        }
        let entry = entries.find((e) => e.meta.id === m.id);
        if (!entry) entries.push((entry = { meta: m, streams: [] }));
        current = {
          entry,
          // Codec desconhecido (null) conta como presente: as versões progressivas do Instagram não o informam.
          hasVideo: m.vcodec !== 'none',
          hasAudio: m.acodec !== 'none',
          height: num(m.height),
          acodec: m.acodec,
          // Tamanho que o YouTube informa para o formato; em pedaços o yt-dlp só estima o total.
          size: num(m.filesize) ?? num(m.filesize_approx),
          kept: kept[path.basename(m.filename || '')],
        };
        unfinished++;
        if (!meta) {
          meta = m;
          send('job-event', {
            id,
            type: 'meta',
            title: title || (isInstagram(m) ? fileTitle(m) : m.title) || null,
            duration: num(m.duration),
            thumb: thumbUrl(m),
          });
        }
        // Em vídeo, cada fluxo tem a sua barra: "Baixando vídeo" e depois "Baixando áudio".
        const part = !video ? null : current.hasVideo ? 'video' : 'audio';
        if (current.hasVideo) send('job-event', { id, type: 'resolution', height: current.height });
        send('job-event', { id, type: 'progress', stage: 'download', part, percent: 0, done: 0, size: null, speed: null, eta: null });
      } else if (line.startsWith('YTA_PROGRESS ')) {
        let [done, total, estimate, speed, eta, piece, pieces] = line.slice('YTA_PROGRESS '.length).split(' ').map(num);
        const known = current?.size;
        const resumed = total === null && current?.kept;
        if (resumed) {
          done += resumed.bytes;
          estimate = (done * pieces) / Math.max(piece, resumed.count);
        }
        const size = total ?? known ?? estimate;
        const percent = done !== null && size ? Math.min(100, (done / size) * 100) : null;
        // Com o tamanho real, o tempo restante sai dele (a estimativa do yt-dlp oscila em pedaços).
        const left = (known || resumed) && total === null && speed ? Math.max(0, (size - done) / speed) : eta;
        progress({ percent, done: done !== null && size ? Math.min(done, size) : done, size, speed, eta: left }, percent === 100);
      } else if (line.startsWith('YTA_FILE ') && current) {
        const { entry, ...stream } = current;
        const file = line.slice('YTA_FILE '.length);
        entry.streams.push({ ...stream, file });
        unfinished--;
        dropPieces(file);
      } else if (/Skipping fragment \d+/.test(line) && ++missing > MAX_MISSING) {
        killTree(child.pid);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c) => (stderr = (stderr + c).slice(-20_000)));
    child.on('error', (err) => {
      cleanUp();
      // Vale tentar de novo: o yt-dlp pode estar trocando o próprio .exe neste instante.
      reject(Object.assign(new Error(`Não foi possível iniciar o yt-dlp: ${err.message}`), { retryable: true }));
    });
    child.on('close', (code) => {
      cleanUp();
      const got = entries.filter((e) => e.streams.length);
      if (job.cancelled) reject(new Cancelled());
      else if (missing > MAX_MISSING) reject(Object.assign(new Error(INCOMPLETE), { keep: true }));
      // Se a conexão caía no pedaço pulado, o yt-dlp termina com "erro" mesmo tendo gravado o resto.
      else if (got.length && (code === 0 || (missing && !unfinished))) Promise.resolve(job.cover).then(() => resolve({ entries: got, missing }));
      else reject(ytDlpError(stderr));
    });
  });
}

const isInstagram = (meta) => /instagram/i.test(meta.extractor || '');

/** Nome do arquivo: o título; no Instagram ("Video by fulano") vira "conta - código do post". */
function fileTitle(meta) {
  if (isInstagram(meta)) return `${meta.channel || meta.uploader || 'instagram'} - ${meta.id}`;
  return meta.title || 'video';
}

function tagArgs(meta) {
  const year = /^\d{4}/.test(meta.upload_date || '') ? meta.upload_date.slice(0, 4) : null;
  // No Instagram o título útil é a primeira linha da legenda.
  const caption = isInstagram(meta) ? (meta.description || '').split(/\r?\n/)[0].slice(0, 120).trim() : '';
  return [
    ['title', caption || (isInstagram(meta) ? fileTitle(meta) : meta.title)],
    ['artist', isInstagram(meta) ? meta.channel || meta.uploader : meta.artist || meta.uploader],
    ['date', year],
    ['comment', meta.webpage_url],
  ]
    .filter(([, v]) => v)
    .flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);
}

/** Etapa 2: ffmpeg grava o arquivo final (cópia, junção ou conversão), com progresso real. */
function finish(job, id, { inputs, output, duration, copy, label }, out) {
  const args = [
    '-hide_banner', '-nostats', '-y',
    ...inputs.flatMap((f) => ['-i', f]),
    ...output,
    '-progress', 'pipe:1',
    `${out}.part`,
  ];
  const progress = throttled((p) => send('job-event', { id, type: 'progress', stage: 'convert', copy, ...p }));
  send('job-event', { id, type: 'progress', stage: 'convert', copy, percent: duration ? 0 : null, speed: null });

  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { windowsHide: true });
    job.child = child;
    let stderr = '';
    let speed = null;
    onLines(child.stdout, (line) => {
      const [key, value] = line.split('=');
      if (key === 'speed') speed = num(value?.replace('x', ''));
      if (key === 'out_time_us') {
        const t = num(value);
        if (t === null) return; // ffmpeg ainda não sabe o tempo; mantém o último percentual
        const elapsed = Math.max(0, t / 1e6); // no começo o ffmpeg informa tempo negativo
        // ETA = mídia que falta ÷ velocidade (em "× o tempo real").
        const eta = duration && speed ? Math.max(0, (duration - elapsed) / speed) : null;
        progress({ percent: duration ? Math.min(100, (elapsed / duration) * 100) : null, speed, eta });
      }
      if (key === 'progress' && value === 'end') progress({ percent: 100, speed, eta: 0 }, true);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c) => (stderr = (stderr + c).slice(-4000)));
    child.on('error', (err) => reject(new Error(`Não foi possível iniciar o ffmpeg: ${err.message}`)));
    child.on('close', (code) => {
      if (job.cancelled) return reject(new Cancelled());
      if (code !== 0) {
        const last = stderr.trim().split(/\r?\n/).pop() || '';
        // keep: o problema é o destino, não o que foi baixado ("Tentar de novo" só grava outra vez).
        if (/permission denied/i.test(last)) return reject(Object.assign(new Error('Sem permissão para gravar na pasta escolhida.'), { keep: true }));
        if (/no space left/i.test(stderr)) return reject(Object.assign(new Error('Sem espaço no disco de destino.'), { keep: true }));
        return reject(new Error(`A gravação do ${label} falhou (${last || `código ${code}`}).`));
      }
      try {
        resolve(moveInto(`${out}.part`, out));
      } catch (err) {
        reject(Object.assign(new Error(`Não foi possível salvar o arquivo: ${err.message}`), { keep: true }));
      }
    });
  });
}

/** Monta a etapa 2 de cada formato. */
/** Codecs reais de um arquivo (o yt-dlp não sabe os das versões progressivas do Instagram). */
function fileCodecs(file) {
  return new Promise((resolve) => {
    execFile(ffmpegPath, ['-hide_banner', '-i', file], { windowsHide: true }, (_err, _out, stderr) => {
      resolve({
        video: (String(stderr).match(/Stream #\S+.*?: Video: (\w+)/) || [])[1] || null,
        audio: (String(stderr).match(/Stream #\S+.*?: Audio: (\w+)/) || [])[1] || null,
        tenBit: /Video: .*(10le|10be|p010)/.test(String(stderr)),
      });
    });
  });
}

/**
 * Encoder de H.264: placa de vídeo quando houver (bem mais rápido em 4K), senão o processador.
 * Testado uma vez por sessão com um vídeo sintético de meio segundo.
 */
const H264_ENCODERS = [
  ['h264_nvenc', ['-c:v', 'h264_nvenc', '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', '21', '-b:v', '0', '-pix_fmt', 'yuv420p', '-profile:v', 'high']],
  ['h264_qsv', ['-c:v', 'h264_qsv', '-global_quality', '21', '-pix_fmt', 'nv12', '-profile:v', 'high']],
  ['h264_amf', ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '20', '-qp_p', '20', '-pix_fmt', 'yuv420p', '-profile:v', 'high']],
  ['libx264', ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-profile:v', 'high']],
];
let h264Encoder = null;
function pickH264Encoder() {
  if (h264Encoder) return h264Encoder;
  h264Encoder = (async () => {
    for (const [name, args] of H264_ENCODERS) {
      const ok = await new Promise((resolve) => {
        execFile(
          ffmpegPath,
          ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '0.5', ...args, '-f', 'null', '-'],
          { windowsHide: true, timeout: 20_000 },
          (err) => resolve(!err),
        );
      });
      if (ok) return args;
    }
    return H264_ENCODERS.at(-1)[1];
  })();
  return h264Encoder;
}

async function plan(format, bitrate, streams, meta, compat, cover) {
  const duration = num(meta.duration);
  if (format === 'video') {
    const v = streams.find((s) => s.hasVideo) || streams[0];
    const a = streams.find((s) => s !== v && s.hasAudio);
    const inputs = a ? [v.file, a.file] : [v.file];
    // "Converter para H.264": só recodifica o que não for H.264 (8 bits) / AAC — o WhatsApp
    // e aparelhos antigos recusam VP9/AV1, HDR de 10 bits e Opus dentro do MP4.
    let videoCodec = ['-c:v', 'copy'];
    let audioCodec = ['-c:a', 'copy'];
    if (compat) {
      const vc = await fileCodecs(v.file);
      const ac = a ? await fileCodecs(a.file) : vc;
      if (vc.video !== 'h264' || vc.tenBit) {
        videoCodec = await pickH264Encoder();
      }
      if (ac.audio && ac.audio !== 'aac') audioCodec = ['-c:a', 'aac', '-b:a', '192k'];
    }
    const copy = videoCodec[1] === 'copy' && audioCodec[1] === 'copy';
    return {
      inputs,
      output: [
        '-map', '0:v:0', '-map', a ? '1:a:0' : '0:a:0?',
        ...videoCodec, ...audioCodec, '-map_metadata', '-1', ...tagArgs(meta),
        '-movflags', '+faststart', '-f', 'mp4',
      ],
      duration,
      copy,
      label: 'MP4',
    };
  }
  const spec = FORMATS[format];
  const src = streams[0];
  const copy = spec.original(src.acodec);
  const codec = copy ? ['-c:a', 'copy'] : typeof spec.encode === 'function' ? spec.encode(bitrate) : spec.encode;
  // Com capa: áudio + imagem (marcada como capa do álbum); sem ela, só o áudio.
  const coverArgs = !cover
    ? []
    : format === 'mp3'
      ? ['-c:v', 'copy', '-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)']
      : ['-c:v', 'copy', '-disposition:v:0', 'attached_pic'];
  return {
    inputs: cover ? [src.file, cover] : [src.file],
    output: [
      ...(cover ? ['-map', '0:a:0', '-map', '1:0'] : ['-vn']),
      '-map_metadata', '-1', ...tagArgs(meta), ...codec, ...coverArgs, ...spec.muxer,
    ],
    duration,
    copy,
    label: format.toUpperCase(),
  };
}

/** Miniatura baixada para este item (só existe nos formatos com capa e quando o site tem uma). */
function coverFor(workDir, meta) {
  const byYtDlp = `${Buffer.from(String(meta.id)).subarray(0, 64).toString()}.thumb.jpg`; // como o %(id).64B
  return [byYtDlp, YT_COVER].map((name) => path.join(workDir, name)).find((file) => fs.existsSync(file)) || null;
}

async function runJob({ id, uid, key, prefix, url, folder, format, bitrate, maxHeight, compat, mediaUrl, referer, title }) {
  if (jobs.has(id)) return { ok: false, error: 'Esse item já está em andamento.' };
  if (format !== 'video' && !FORMATS[format]) return { ok: false, error: `Formato desconhecido: ${format}.` };
  const job = { child: null, cancelled: false, keepPartial: false, uid };
  jobs.set(id, job);
  // Pasta de trabalho do item (uid estável): um download interrompido ao fechar o app continua de
  // onde parou quando a fila volta. A limpeza é aguardada antes de responder, então um "Tentar de
  // novo" nunca começa enquanto a pasta da execução anterior está sendo apagada.
  const safeUid = /^[\w-]{4,64}$/.test(uid || '') ? uid : `${id}-${Date.now().toString(36)}`;
  const workDir = path.join(workRoot, safeUid);
  let out = null;
  try {
    if (!toolReady) prepareTool();
    await toolReady;
    if (job.cancelled) throw new Cancelled();
    if (!fs.existsSync(folder)) throw new Error('A pasta de destino não existe mais.');
    fs.mkdirSync(workDir, { recursive: true });

    let fetched;
    let source = url; // a página; o arquivo de vídeo detectado pela extensão é o plano B
    let usedMedia = false;
    const site = siteOf(url);
    // Instagram: o que o yt-dlp não consegue (ver instagramMedia); [] = já buscou e não achou
    let igItems = instagramFirst(url) ? pickInstagramItems(await instagramMedia(url).catch(unlessLogin([])), format) : null;
    // A consulta da prévia (pronta, ou a caminho) é o começo da 1ª tentativa.
    let asked = igItems?.length ? null : await orCancelled(job, askedAlready(url));
    let withLogin = asked ? asked.withLogin : await startsWithLogin(site); // o login só entra quando o site exige
    if (job.cancelled) throw new Cancelled();
    for (let attempt = 1; ; attempt++) {
      try {
        if (asked?.err) throw asked.err;
        fetched = igItems?.length
          ? await fetchInstagramItems(job, id, igItems, workDir, format, maxHeight)
          : await fetchStreams(job, id, source, workDir, format, maxHeight, { withLogin, referer: usedMedia ? referer || url : null, skipMissing: job.skipMissing, info: asked?.info });
        break;
      } catch (err) {
        const { info } = asked || {};
        asked = null;
        if (info && !(err instanceof Cancelled)) {
          // Com a consulta pronta não deu (o endereço pode ter vencido): consulta de novo.
          lookups.delete(url);
          attempt--;
          continue;
        }
        if (!withLogin) noteRefusal(site, err);
        if (!usedMedia && mediaUrl && /^https?:/i.test(mediaUrl) && NOT_FOUND.test(err.stderr || err.message)) {
          // O yt-dlp não reconheceu a página: baixa o arquivo que o navegador estava tocando (como o IDM).
          usedMedia = true;
          source = mediaUrl;
          attempt--;
          send('job-event', { id, type: 'retry', media: true });
          continue;
        }
        if (!igItems && site === 'instagram' && isLoggedIn(site) && (err.needsLogin || /no video formats|no video in this post/i.test(err.stderr || ''))) {
          // Story, destaque, carrossel com foto ou foto: o YTA busca direto, com o login dele.
          send('job-event', { id, type: 'retry', browser: true });
          igItems = pickInstagramItems(await instagramMedia(url).catch(unlessLogin([])), format);
          if (job.cancelled) throw new Cancelled();
          if (igItems.length) {
            attempt--;
            continue;
          }
        }
        if (err.needsLogin && canSignIn(site, withLogin)) {
          attempt--; // a tentativa com login não conta como queda de conexão
          send('job-event', { id, type: 'retry', login: true });
          await freshCookies(site, withLogin); // falha aqui vira erro do item ("login expirou")
          withLogin = true;
          if (job.cancelled) throw new Cancelled();
          continue;
        }
        if (err.missingPiece && attempt >= MAX_ATTEMPTS && !job.skipMissing) {
          // Três tentativas e o servidor segue sem entregar um pedaço: salva sem ele, e a lista avisa.
          job.skipMissing = true;
          attempt--;
          continue;
        }
        if (err.needsLogin) err.loginKind = withLogin ? 'refused' : 'required';
        if (err instanceof Cancelled || !err.retryable || attempt >= MAX_ATTEMPTS) throw err;
        send('job-event', { id, type: 'retry', attempt: attempt + 1, max: MAX_ATTEMPTS });
        // Com login, a espera serve também para renovar a sessão, que pode ser o motivo.
        const renew = withLogin && canSignIn(site, true) && freshCookies(site, true).catch(unlessLogin(null));
        await Promise.all([pause(job, RETRY_DELAYS[attempt - 1]), renew]);
        if (job.cancelled) throw new Cancelled();
      }
    }
    const ext = format === 'video' ? 'mp4' : format;
    const files = [];
    for (const { streams, meta } of fetched.entries) {
      // Arquivo direto (ex.: master.m3u8) não tem título: usa o da página.
      if (usedMedia && title) Object.assign(meta, { title, extractor: 'generic' });
      if (job.cancelled) throw new Cancelled();
      out = uniqueFile(folder, safeName(`${prefix || ''}${fileTitle(meta)}`), ext);
      reserved.add(out.toLowerCase());
      send('job-event', { id, type: 'target', file: out });
      files.push(await finish(job, id, await plan(format, bitrate, streams, meta, Boolean(compat), coverFor(workDir, meta)), out));
      reserved.delete(out.toLowerCase());
      out = null;
    }
    // Fotos do Instagram: só copia para a pasta (nada a converter).
    for (const img of fetched.images || []) {
      if (job.cancelled) throw new Cancelled();
      const dest = uniqueFile(folder, safeName(`${prefix || ''}${img.title}`), img.ext);
      await fs.promises.copyFile(img.file, dest);
      files.push(dest);
    }
    const firstTitle = fetched.entries[0] ? fileTitle(fetched.entries[0].meta) : fetched.images?.[0]?.title;
    const first = fetched.entries[0]?.meta;
    // Miniatura da lista: da capa local é rápido (e a pasta de trabalho some logo abaixo); do
    // endereço do site pode levar segundos — vai depois, sem segurar o fim do item (o app fechando
    // nesse meio-tempo baixaria tudo de novo ao reabrir).
    const cover = (first && coverFor(workDir, first)) || fetched.images?.[0]?.file || null;
    const thumb = cover ? await saveThumb(safeUid, cover) : null;
    const missing = fetched.missing || undefined;
    addHistory({ uid: safeUid, key, url, title: firstTitle || title || null, format, files, thumb, size: sizeOf(files), site: siteLabel(url), missing });
    const remote = !thumb && thumbUrl(first);
    if (remote) saveThumb(safeUid, remote).then((t) => t && setHistoryThumb(safeUid, t));
    return { ok: true, file: files[0], files, missing };
  } catch (err) {
    if (out) fs.rmSync(`${out}.part`, { force: true });
    if (err instanceof Cancelled || job.cancelled) return { ok: false, cancelled: true };
    // Internet ou destino: guarda o que veio; "Tentar de novo" continua dali ("Tirar da lista" apaga).
    if (err.retryable || err.keep) job.keepPartial = true;
    if (err.loginKind === 'refused') return { ok: false, error: 'O site recusou mesmo com login. Tente mais tarde.' };
    return { ok: false, error: err.message, needsLogin: err.loginKind === 'required' };
  } finally {
    if (out) reserved.delete(out.toLowerCase());
    // Ao sair do app no meio do download, os pedaços ficam para a fila retomar ao reabrir.
    // taskkill solta os arquivos de forma assíncrona; tenta de novo por alguns instantes.
    if (!job.keepPartial) {
      await fs.promises.rm(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
    }
    jobs.delete(id);
  }
}

/* ---------- Downloads em geral (o acelerador, como o IDM) ----------
 * Arquivos comuns (.zip, .exe, .iso, .pdf…) não passam pelo yt-dlp: o motor de electron/accel.cjs
 * divide em 8 conexões. Chegam pela captura da extensão (o download que o navegador ia fazer) ou
 * por um link direto colado no app. O que o navegador sabia (cookies, página, nome sugerido) fica
 * na pasta de trabalho do item, cifrado pelo Windows (safeStorage), para a retomada depois de
 * fechar o app ter o mesmo acesso. */
const CAPTURE_MIN = 1024 * 1024; // abaixo de 1 MB não há o que acelerar: fica com o navegador
const MIME_EXT = {
  'application/zip': 'zip', 'application/x-zip-compressed': 'zip', 'application/pdf': 'pdf',
  'application/x-msdownload': 'exe', 'application/x-msi': 'msi', 'application/x-7z-compressed': '7z',
  'application/vnd.rar': 'rar', 'application/x-rar-compressed': 'rar', 'application/x-iso9660-image': 'iso',
  'application/gzip': 'gz', 'video/mp4': 'mp4', 'audio/mpeg': 'mp3', 'image/jpeg': 'jpg', 'image/png': 'png',
};

const workDirOf = (uid) => path.join(workRoot, uid);
const validUid = (uid) => /^[\w-]{4,64}$/.test(uid || '');
const readJsonFile = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

/** Acesso do navegador (cookies, user agent, página, nome) guardado para o item. */
function saveFileRequest(workDir, req) {
  fs.mkdirSync(workDir, { recursive: true });
  const json = JSON.stringify(req);
  // Sem a cifra do Windows disponível, os cookies não vão para o disco (a retomada tenta sem eles).
  const data = safeStorage.isEncryptionAvailable()
    ? { enc: safeStorage.encryptString(json).toString('base64') }
    : { plain: { ...req, cookies: {} } };
  fs.writeFileSync(path.join(workDir, 'request.json'), JSON.stringify(data));
}
function readFileRequest(workDir) {
  const data = readJsonFile(path.join(workDir, 'request.json'));
  if (!data) return {};
  try {
    return data.enc ? JSON.parse(safeStorage.decryptString(Buffer.from(data.enc, 'base64'))) : data.plain || {};
  } catch {
    return {};
  }
}

/** "Relatório.tar.gz" → { base: "Relatório.tar", ext: "gz" }; sem extensão, tenta pelo tipo. */
function splitName(name, type) {
  const clean = path.basename(String(name || '').replace(/\\/g, '/')).trim();
  const m = /^(.+)\.([\w-]{1,12})$/.exec(clean);
  if (m) return { base: safeName(m[1]), ext: m[2].toLowerCase() };
  return { base: safeName(clean || 'download'), ext: MIME_EXT[type] || '' };
}

/** Apaga a pasta de trabalho do item e o .part que ela aponta (download geral pausado ou com erro). */
async function discardWork(uid) {
  const dir = workDirOf(uid);
  const target = readJsonFile(path.join(dir, 'target.json'));
  if (target?.part && /\.part$/.test(target.part)) await fs.promises.rm(target.part, { force: true }).catch(() => {});
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
}

/** Pasta dos downloads gerais: a lembrada na janela "Baixar arquivo", se ainda existir; senão Downloads. */
function defaultFileFolder() {
  const kept = bridge.downloadPrefs().fileFolder;
  try {
    if (kept && fs.statSync(kept).isDirectory()) return kept;
  } catch {}
  return app.getPath('downloads');
}

async function runFileJob({ id, uid, key, url, folder, title, fileName }) {
  if (jobs.has(id)) return { ok: false, error: 'Esse item já está em andamento.' };
  const ctrl = new AbortController();
  const job = { child: null, cancelled: false, keepPartial: false, uid, abort: () => ctrl.abort() };
  jobs.set(id, job);
  const safeUid = validUid(uid) ? uid : `${id}-${Date.now().toString(36)}`;
  const workDir = workDirOf(safeUid);
  const targetFile = path.join(workDir, 'target.json');
  const stateFile = path.join(workDir, 'state.json');
  const dest = folder || defaultFileFolder();
  let out = null;
  let part = null;
  try {
    if (!fs.existsSync(dest)) throw new Error('A pasta de destino não existe mais.');
    fs.mkdirSync(workDir, { recursive: true });
    const req = readFileRequest(workDir);
    const opts = { cookies: req.cookies || {}, userAgent: req.userAgent || null, referer: req.referer || null };
    // Endereços: o direto (o que o navegador baixava; em CDNs é assinado e expira em ~1 h) e o
    // original (ex.: github.com/…/releases/download/…), que leva a um direto novo.
    const sources = [...new Set([req.directUrl, url].filter((u) => /^https?:\/\//i.test(u || '')))];
    let src = sources[0];
    let nextSource = 1;
    const expired = (err) => err instanceof accel.HttpError && [401, 403, 404, 410].includes(err.status);
    const target = readJsonFile(targetFile);
    let info = null;
    if (target?.out && target.part && fs.existsSync(target.part)) {
      ({ out, part } = target); // retomada: mesmo arquivo de antes
    } else {
      // O que a captura conferiu há pouco ainda vale; senão (link colado, janela aberta há tempo), confere.
      if (Date.now() - (req.at || 0) < 60_000) info = req.info;
      while (!info) {
        try {
          info = await accel.probe(src, opts, ctrl.signal);
        } catch (err) {
          if (!expired(err) || nextSource >= sources.length) throw err;
          src = sources[nextSource++];
        }
      }
      if (info.type === 'text/html' && !req.name) throw new Error('O link é de uma página, não de um arquivo.');
      const { base, ext } = splitName(fileName || req.name || info.name || title || 'download', info.type);
      out = uniqueFile(dest, base, ext);
      part = `${out}.part`;
      fs.writeFileSync(targetFile, JSON.stringify({ out, part }));
    }
    reserved.add(out.toLowerCase());
    send('job-event', { id, type: 'meta', title: path.basename(out), duration: null });
    send('job-event', { id, type: 'target', file: out });
    if (info?.size) {
      const st = await fs.promises.statfs(dest).catch(() => null);
      if (st && st.bavail * st.bsize < info.size) {
        throw new Error(`Sem espaço no disco: o arquivo tem ${(info.size / 1024 ** 3).toFixed(1)} GB.`);
      }
    }
    const progress = throttled((p) => send('job-event', { id, type: 'progress', stage: 'download', percent: p.size ? Math.min(100, (p.done / p.size) * 100) : null, ...p }));
    for (let restart = 0; ; ) {
      try {
        await accel.download({ url: src, known: info, opts, part, stateFile, signal: ctrl.signal, onProgress: progress });
        break;
      } catch (err) {
        if (job.cancelled) throw err;
        info = null; // o que se sabia do arquivo não serviu: confere de novo
        // Arquivo trocado no servidor desde a pausa: recomeça do zero uma vez.
        if (err instanceof accel.RangeIgnored && restart++ === 0) {
          fs.rmSync(stateFile, { force: true });
          continue;
        }
        // Endereço direto expirou (pausa longa): segue pelo original, dos mesmos pedaços.
        if (expired(err) && nextSource < sources.length) {
          src = sources[nextSource++];
          continue;
        }
        throw err;
      }
    }
    if (job.cancelled) throw new Cancelled();
    const saved = moveInto(part, out);
    accel.markOfTheWeb(saved, { url: src, referer: opts.referer });
    addHistory({ uid: safeUid, key, url, title: path.basename(saved), format: 'file', files: [saved], size: sizeOf([saved]), site: siteLabel(url) });
    return { ok: true, file: saved, files: [saved] };
  } catch (err) {
    if (job.cancelled) {
      if (!job.keepPartial && part) fs.rmSync(part, { force: true });
      return { ok: false, cancelled: true };
    }
    // Erro: guarda os pedaços; "Tentar de novo" continua deles ("Tirar da fila" apaga).
    if (part && fs.existsSync(part)) job.keepPartial = true;
    const msg = /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|getaddrinfo/i.test(`${err.message} ${err.cause?.code || ''}`)
      ? 'Sem conexão com o site. Verifique a internet.'
      : /EACCES|EPERM/.test(err.code || '') ? 'Sem permissão para gravar na pasta.'
      : /ENOSPC/.test(err.code || '') ? 'Sem espaço no disco de destino.'
      : err.disk ? 'Não deu para gravar no disco. Confira se ele ainda está conectado.'
      : err.message;
    return { ok: false, error: msg };
  } finally {
    if (out) reserved.delete(out.toLowerCase());
    if (!job.keepPartial) await discardWork(safeUid);
    jobs.delete(id);
  }
}

/**
 * Captura do navegador: a extensão segura o download e pergunta. O YTA só assume o que dá para
 * acelerar (o servidor aceita pedaços, 1 MB ou mais, não é página); o resto segue no navegador.
 */
async function captureDownload(body) {
  // url: o endereço original do download (identifica o item: "já baixado", "Baixar de novo");
  // finalUrl: aonde ele levou (o arquivo em si; pode ser assinado e temporário).
  const url = String(body?.url || '');
  const direct = /^https?:\/\//i.test(body?.finalUrl || '') ? String(body.finalUrl) : url;
  if (!/^https?:\/\//i.test(url)) return { ok: false, reason: 'Endereço não suportado.' };
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
  const cookies = {};
  for (const [host, value] of Object.entries(body.cookies || {}).slice(0, 10)) {
    if (/^[\w.-]+$/.test(host) && typeof value === 'string') cookies[host] = value.slice(0, 16_000);
  }
  const opts = { cookies, userAgent: str(body.userAgent, 400), referer: /^https?:/i.test(body.referrer || '') ? str(body.referrer, 2000) : null };
  let info;
  try {
    info = await accel.probe(direct, opts, AbortSignal.timeout(10_000));
  } catch (err) {
    return { ok: false, reason: err.message };
  }
  if (info.type === 'text/html') return { ok: false, reason: 'É uma página, não um arquivo.' };
  if (!info.ranges) return { ok: false, reason: 'O servidor não aceita pedaços (não há o que acelerar).' };
  if (info.size < CAPTURE_MIN) return { ok: false, reason: 'Arquivo pequeno.' };
  const name = str(body.filename, 255)?.split(/[\\/]/).pop() || info.name || null;
  const uid = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  saveFileRequest(workDirOf(uid), { ...opts, name, directUrl: direct !== url ? direct : null, info, at: Date.now() });
  return { ok: true, request: { kind: 'file', url, uid, title: name, size: info.size } };
}

/* ---------- Janelas do acelerador ("Baixar arquivo" e a de andamento, como no IDM) ----------
 * Janelas pequenas, uma por download; a página é a mesma do app (#ask/#progress,
 * src/DownloadDialog.jsx). Nascem escondidas e aparecem quando a página informa a altura.
 * - "ask": por cima de tudo e com o foco (Enter baixa);
 * - "progress": aparece na frente sem roubar o foco (quem clicou no vídeo segue no navegador), por
 *   cima só nos primeiros segundos, em cascata; no máximo 3 abertas — as demais só na fila. */
const DIALOG_WIDTH = 480;
const PROGRESS_MAX = 3;
const dialogs = new Map(); // webContents.id → { data, resolve, focus, slot }
const progressWins = new Map(); // id do item na fila → { w, last, payload, doneSize }

function openDialog(kind, data, { focus = true, slot = 0, onWindow } = {}) {
  return new Promise((resolve) => {
    const w = new BrowserWindow({
      useContentSize: true,
      width: DIALOG_WIDTH,
      height: 200,
      resizable: false,
      minimizable: kind === 'progress',
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      show: false,
      title: kind === 'ask' ? 'Baixar arquivo' : 'Baixando',
      icon: windowIcon,
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: chromeColors().bg, symbolColor: chromeColors().symbol, height: 36 },
      backgroundColor: chromeColors().bg,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true },
    });
    const id = w.webContents.id;
    dialogs.set(id, { data, resolve, focus, slot });
    onWindow?.(w);
    w.setMenu(null);
    w.on('page-title-updated', (e) => e.preventDefault()); // o <title> da página é "YTA"
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.on('closed', () => {
      // Fechada pelo X: conta como cancelar.
      const d = dialogs.get(id);
      dialogs.delete(id);
      d?.resolve({ action: 'cancel' });
    });
    // Se a página não informar a altura (erro), aparece assim mesmo.
    setTimeout(() => !w.isDestroyed() && !w.isVisible() && showDialog(w, { focus, slot }), 3000);
    w.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { hash: kind });
  });
}
function showDialog(w, { focus, slot }) {
  w.center();
  if (slot) {
    const [x, y] = w.getPosition();
    w.setPosition(x + slot * 28, y + slot * 28); // cascata: uma não cobre a outra inteira
  }
  if (focus) {
    w.show();
    w.focus();
    return;
  }
  w.showInactive();
  setTimeout(() => !w.isDestroyed() && w.setAlwaysOnTop(false), 3000);
}

ipcMain.handle('dialog-data', (e) => dialogs.get(e.sender.id)?.data ?? null);
ipcMain.handle('dialog-answer', (e, answer) => {
  const d = dialogs.get(e.sender.id);
  dialogs.delete(e.sender.id);
  d?.resolve(answer && typeof answer === 'object' ? answer : { action: 'cancel' });
  BrowserWindow.fromWebContents(e.sender)?.close();
});
ipcMain.on('dialog-fit', (e, height) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w || !dialogs.has(e.sender.id) || !(height > 0 && height < 1000)) return;
  w.setContentSize(DIALOG_WIDTH, Math.ceil(height));
  if (!w.isVisible()) showDialog(w, dialogs.get(e.sender.id));
});
// "Nome.zip" já existe na pasta? Devolve o nome que vai sair ("Nome (2).zip").
ipcMain.handle('dialog-name-free', (_e, folder, name) => {
  if (typeof folder !== 'string' || typeof name !== 'string') return null;
  const { base, ext } = splitName(name);
  const file = uniqueFile(folder, base, ext);
  const wanted = path.join(folder, ext ? `${base}.${ext}` : base);
  return { free: file.toLowerCase() === wanted.toLowerCase(), next: path.basename(file) };
});
ipcMain.handle('open-file', (_e, file) => typeof file === 'string' && fs.existsSync(file) && shell.openPath(file));
ipcMain.handle('download-prefs-set', (_e, patch) => bridge.setDownloadPrefs(patch));

/** Download capturado com "Perguntar onde salvar": a janela decide nome e pasta antes da fila. */
async function askDownload(request) {
  let host = '';
  try {
    host = new URL(request.url).hostname.replace(/^www\./, '');
  } catch {}
  const answer = await openDialog('ask', { name: request.title || 'download', size: request.size, host, folder: defaultFileFolder() });
  if (answer.action !== 'download' || typeof answer.folder !== 'string' || !fs.existsSync(answer.folder)) {
    return discardWork(request.uid);
  }
  bridge.setDownloadPrefs({ ...(answer.dontAsk ? { askSave: false } : {}), ...(answer.remember ? { fileFolder: answer.folder } : {}) });
  const { base, ext } = splitName(String(answer.name || request.title || 'download'));
  const fileName = ext ? `${base}.${ext}` : base;
  const r = await bridge.enqueue({ ...request, title: fileName, fileName, folder: answer.folder });
  if (!r.ok) discardWork(request.uid);
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/**
 * Item que veio do navegador entrou na fila: abre a janela de andamento (se a preferência
 * permitir e houver vaga). Devolve se abriu — sem janela, a ponte avisa por notificação.
 */
function openProgress(item) {
  if (!bridge.downloadPrefs().showProgress) return false;
  if (progressWins.has(item.id)) return true;
  if (progressWins.size >= PROGRESS_MAX) return false;
  const entry = { w: null, last: null, payload: null, doneSize: undefined };
  progressWins.set(item.id, entry);
  const data = {
    id: item.id,
    kind: item.kind === 'file' ? 'file' : 'video',
    format: item.kind === 'file' ? 'file' : item.format || 'm4a',
    phase: 'queued',
    title: item.title || null,
    url: item.url,
    host: hostOf(item.url),
    folder: item.folder || (item.kind === 'file' ? defaultFileFolder() : null),
  };
  openDialog('progress', data, {
    focus: false,
    slot: progressWins.size - 1,
    onWindow: (w) => {
      entry.w = w;
      w.on('closed', () => progressWins.delete(item.id));
    },
  });
  return true;
}
const hasProgress = (id) => Boolean(progressWins.get(id)?.w && !progressWins.get(id).w.isDestroyed());

/** Estado da fila (a cada mudança): atualiza as janelas de andamento abertas. */
function progressUpdate(list) {
  for (const [id, entry] of progressWins) {
    const w = entry.w;
    if (!w || w.isDestroyed()) continue;
    const it = list.find((x) => x.id === id);
    if (!it || it.phase === 'cancelled') {
      w.close(); // cancelado ou tirado da fila
      continue;
    }
    if (it.phase === 'done' && entry.doneSize === undefined) {
      entry.doneSize = (it.files || [it.file]).filter(Boolean).reduce((sum, f) => {
        try {
          return sum + fs.statSync(f).size;
        } catch {
          return sum;
        }
      }, 0) || null;
    }
    const payload = {
      ...it,
      host: hostOf(it.url),
      folder: it.file ? path.dirname(it.file) : it.folder || (it.kind === 'file' ? defaultFileFolder() : null),
      doneSize: entry.doneSize ?? null,
    };
    const key = JSON.stringify(payload);
    if (key === entry.last) continue;
    entry.last = key;
    entry.payload = payload;
    const d = dialogs.get(w.webContents.id);
    if (d) d.data = payload; // a janela que ainda está abrindo já nasce com o estado atual
    w.webContents.send('progress-update', payload);
    const name = it.title || hostOf(it.url);
    w.setTitle(
      it.phase === 'done' ? `${it.missing ? 'Incompleto' : 'Concluído'} · ${name}`
      : it.phase === 'error' ? `Falhou · ${name}`
      : it.phase === 'paused' ? `Pausado · ${name}`
      : it.percent != null && ['download', 'convert'].includes(it.phase) ? `${Math.floor(it.percent)}% · ${name}`
      : name,
    );
  }
}

// A janela demora a abrir: o que foi enviado antes de ela ouvir se perdeu (num download rápido,
// tudo). Quando fica pronta, recebe o último estado pelo mesmo canal (a ordem se mantém).
ipcMain.on('progress-ready', (e) => {
  const entry = [...progressWins.values()].find((x) => x.w && !x.w.isDestroyed() && x.w.webContents.id === e.sender.id);
  if (entry?.payload) e.sender.send('progress-update', entry.payload);
});

// Botões da janela de andamento: quem manda na fila é a janela principal.
ipcMain.handle('item-action', (e, action) => {
  const id = [...progressWins].find(([, entry]) => entry.w && !entry.w.isDestroyed() && entry.w.webContents.id === e.sender.id)?.[0];
  if (id === undefined || !['pause', 'resume', 'cancel', 'retry', 'login'].includes(action)) return;
  win?.webContents.send('item-action', { id, action });
});

/* ---------- Miniaturas e rótulos da lista ----------
 * A lista mostra a miniatura de cada item. Durante o download vale o endereço do site; no
 * histórico fica uma cópia pequena (160 px) em userData/thumbs, porque os endereços do Instagram
 * e de CDNs expiram. Do YouTube o endereço é fixo (i.ytimg.com), mas a cópia local também evita
 * depender da internet para ver a lista. */
const thumbsDir = path.join(app.getPath('userData'), 'thumbs');
function thumbUrl(meta) {
  if (!meta) return null;
  if (/youtube/i.test(meta.extractor || '') && /^[\w-]{11}$/.test(meta.id || '')) return `https://i.ytimg.com/vi/${meta.id}/mqdefault.jpg`;
  return /^https?:\/\//.test(meta.thumbnail || '') ? meta.thumbnail : null;
}
/** Cópia pequena da capa (arquivo local ou endereço) para a lista; null se não der (nunca falha). */
async function saveThumb(uid, source) {
  if (!source || !validUid(uid)) return null;
  const out = path.join(thumbsDir, `${uid}.jpg`);
  try {
    await fs.promises.mkdir(thumbsDir, { recursive: true });
    await new Promise((resolve, reject) =>
      execFile(
        ffmpegPath,
        ['-hide_banner', '-loglevel', 'error', '-y', '-i', source, '-vf', 'scale=160:-2', '-frames:v', '1', '-q:v', '4', out],
        { windowsHide: true, timeout: 20_000 },
        (err) => (err ? reject(err) : resolve()),
      ),
    );
    await fs.promises.access(out);
    return out;
  } catch {
    return null;
  }
}
/** Miniatura que ficou pronta depois do item: entra na entrada do histórico (se ela ainda existe). */
function setHistoryThumb(uid, thumb) {
  const entry = loadHistory().find((h) => h.uid === uid);
  if (!entry) return fs.promises.rm(thumb, { force: true }).catch(() => {}); // tirado da lista antes
  entry.thumb = thumb;
  saveHistory();
  send('history-changed');
}
function dropThumb(entry) {
  if (entry?.thumb && entry.thumb.startsWith(thumbsDir)) fs.promises.rm(entry.thumb, { force: true }).catch(() => {});
}
/** "YouTube", "Instagram" ou o domínio (github.com). */
function siteLabel(url) {
  const site = siteOf(url);
  return site === 'youtube' ? 'YouTube' : site === 'instagram' ? 'Instagram' : site;
}
const sizeOf = (files) =>
  files.reduce((sum, file) => {
    try {
      return sum + fs.statSync(file).size;
    } catch {
      return sum;
    }
  }, 0) || null;

/* ---------- Histórico (o que já foi baixado) ---------- */
const historyFile = path.join(app.getPath('userData'), 'history.json');
const HISTORY_MAX = 1000;
let history = null;
let historyTimer = null;
let historyChanged = false; // nesta sessão: só então vale regravar ao sair
function loadHistory() {
  if (history) return history;
  try {
    history = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
    if (!Array.isArray(history)) throw new Error('o histórico não é uma lista');
  } catch (err) {
    history = [];
    // Arquivo que existe mas não abre: guarda uma cópia antes que a próxima gravação o substitua.
    if (err.code !== 'ENOENT') fs.copyFile(historyFile, `${historyFile}.ilegivel-${Date.now()}`, () => {});
  }
  return history;
}

/**
 * Grava JSON sem risco de deixar o arquivo pela metade: escreve num temporário e troca de uma vez
 * (rename). Um app fechado à força no meio da gravação deixava o histórico truncado, e a leitura
 * seguinte o tratava como vazio. As gravações de cada arquivo vão em fila, uma por vez.
 */
const writeChains = new Map();
function writeJsonAtomic(file, data) {
  const run = async () => {
    const tmp = `${file}.tmp`;
    // flush: no disco antes da troca (faltando luz logo depois, ele podia voltar vazio).
    await fs.promises.writeFile(tmp, JSON.stringify(data), { flush: true });
    if (!queueFrozen) await fs.promises.rename(tmp, file); // saindo: vale a gravação de flushToDisk
  };
  const next = (writeChains.get(file) || Promise.resolve()).then(run, run).catch((err) => console.warn('[gravação]', file, err.message));
  writeChains.set(file, next);
  return next;
}
function writeJsonAtomicSync(file, data) {
  const tmp = `${file}.saindo`; // outro nome: a gravação assíncrona pode estar no meio da dela
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

/** Gravação agrupada e fora da thread principal (vários itens terminam juntos). */
function saveHistory() {
  historyChanged = true;
  clearTimeout(historyTimer);
  historyTimer = setTimeout(() => {
    historyTimer = null;
    writeJsonAtomic(historyFile, history);
  }, 500);
}
function addHistory(entry) {
  const list = loadHistory();
  list.unshift({ ...entry, at: Date.now() });
  if (list.length > HISTORY_MAX) {
    for (const old of list.slice(HISTORY_MAX)) dropThumb(old);
    list.length = HISTORY_MAX;
  }
  saveHistory();
  send('history-changed');
}
/**
 * Lista com "o arquivo ainda existe?" (o histórico guarda caminhos; arquivos podem ter sido
 * apagados). Assíncrona: são até 1.000 conferências a cada item que termina, e uma pasta de rede ou
 * pendrive fora do ar levaria segundos — bloqueando a fila, o andamento e a extensão.
 */
async function listHistory() {
  const anyExists = async (files = []) => {
    for (const f of files) if (await fs.promises.access(f).then(() => true, () => false)) return true;
    return false;
  };
  const list = loadHistory().slice();
  const exists = await Promise.all(list.map((h) => anyExists(h.files)));
  return list.map((h, i) => ({ ...h, exists: exists[i] }));
}
/** Quais destas chaves já foram baixadas (com arquivo ainda no disco). */
function checkHistory(keys) {
  const wanted = new Set(keys);
  const found = {};
  for (const h of loadHistory()) {
    if (!wanted.has(h.key) || found[h.key]) continue;
    if ((h.files || []).some((f) => fs.existsSync(f))) found[h.key] = { at: h.at, title: h.title };
  }
  return found;
}

/* ---------- Fila persistente (volta ao reabrir o app) ---------- */
const queueFile = path.join(app.getPath('userData'), 'queue.json');
let queuePending = null;
let queueLast = null; // a mais recente desta sessão (o disco fica até 0,5 s atrás)
let queueTimer = null;
let queueFrozen = false; // saindo: os itens interrompidos viram "cancelado", e isso não pode ir para o disco
function saveQueue(list) {
  if (queueFrozen) return;
  queuePending = queueLast = list;
  if (queueTimer) return;
  queueTimer = setTimeout(() => {
    queueTimer = null;
    const data = queuePending;
    queuePending = null;
    writeJsonAtomic(queueFile, data);
  }, 500);
}
/** Saindo: fila e histórico vão para o disco agora (as gravações agrupadas não terão tempo). */
function flushToDisk() {
  clearTimeout(queueTimer);
  clearTimeout(historyTimer);
  for (const [file, data] of [[queueFile, queueLast], [historyFile, historyChanged && history]]) {
    try {
      if (data) writeJsonAtomicSync(file, data);
    } catch (err) {
      bridge.log('[saída]', file, err.message);
    }
  }
}
function loadQueue() {
  if (queueLast) return queueLast; // a janela recarregou
  try {
    const list = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/* ---------- Playlists: só a lista (rápido), sem consultar cada vídeo ---------- */
const PLAYLIST_MAX = 1000;
/** Só a lista da playlist (rápido, sem consultar cada vídeo). */
async function listPlaylist(url) {
  if (!toolReady) prepareTool();
  await toolReady;
  const info = await askYtDlp(['--flat-playlist', '--yes-playlist', url], 120_000);
  const entries = (info.entries || [])
    .map((e) => ({ url: [e.url, e.webpage_url].find((u) => /^https?:\/\//.test(u || '')), title: e.title || null }))
    .filter((e) => e.url)
    .slice(0, PLAYLIST_MAX);
  if (!entries.length) throw new Error('A playlist está vazia ou é privada.');
  return { info, entries };
}
/** Consulta guardada por 10 min; falha não fica. Com o app aberto por dias, playlists crescem e
 * transmissões ao vivo terminam (e viram vídeos que dá para baixar). */
function remember(cache, url, ask) {
  if (cache.has(url)) return cache.get(url);
  const result = ask();
  cache.set(url, result);
  const forget = () => cache.get(url) === result && cache.delete(url);
  setTimeout(forget, 10 * 60_000);
  result.then((r) => r.ok || forget());
  return result;
}
/** Prévia de uma playlist: título, quantos vídeos e a miniatura do primeiro. */
const playlistPreviews = new Map();
const playlistPreview = (url) => remember(playlistPreviews, url, () => askPlaylist(url));
function askPlaylist(url) {
  return listPlaylist(url)
    .then(({ info, entries }) => {
      const firstId = (entries[0].url.match(/[?&]v=([\w-]{11})/) || [])[1];
      return {
        ok: true,
        title: info.title || 'Playlist',
        uploader: info.uploader || info.channel || null,
        count: entries.length,
        thumbnail: firstId ? `https://i.ytimg.com/vi/${firstId}/mqdefault.jpg` : null,
      };
    })
    .catch((err) => ({ ok: false, error: err.message }));
}
function expandPlaylist(url, folder) {
  return (async () => {
    const { info, entries } = await listPlaylist(url);
    if (!fs.existsSync(folder)) throw new Error('A pasta de destino não existe mais.');
    const sub = path.join(folder, safeName(info.title || 'Playlist'));
    fs.mkdirSync(sub, { recursive: true });
    return { ok: true, title: info.title || 'Playlist', folder: sub, entries, total: (info.entries || []).length };
  })().catch((err) => ({ ok: false, error: err.message }));
}

/**
 * O que o yt-dlp lê do site (~4 s): a prévia e o menu da extensão mostram, e o download parte daqui, sem
 * consultar outra vez. { ok, preview, info, withLogin } ou { ok: false, preview, err, withLogin }.
 */
const lookups = new Map();
const lookUp = (url) => remember(lookups, url, () => askVideo(url));
const probe = (url) => lookUp(url).then((r) => r.preview);
/** A consulta deste link, se já foi pedida. Demorando demais (uma página com dezenas de vídeos), o download não a espera. */
const askedAlready = async (url) => (lookups.has(url) && (await Promise.race([lookups.get(url), sleep(15_000)]))) || null;
/** O mouse parou no "Baixar" da extensão: adianta o que o clique vai precisar. */
function prepare(url) {
  if (!/^https?:\/\//i.test(url)) return;
  if (!instagramFirst(url)) return lookUp(url);
  openSpare();
  freshCookies('instagram').catch(() => {});
}
async function askVideo(url) {
  const site = siteOf(url);
  let withLogin = false;
  try {
    if (!toolReady) prepareTool();
    await toolReady;
    withLogin = await startsWithLogin(site);
    for (;;) {
      const jar = withLogin ? cookiesForRun(workRoot) : null;
      try {
        const root = await askYtDlp([...(jar ? ['--cookies', jar] : []), ...IN_PIECES, '--no-playlist', url], 60_000);
        return { ok: true, preview: describe(url, root), info: JSON.stringify(plainInfo(root), (_key, value) => value ?? undefined), withLogin };
      } catch (err) {
        if (!withLogin) noteRefusal(site, err);
        if (!err.needsLogin || !canSignIn(site, withLogin)) throw err;
        await freshCookies(site, withLogin);
        withLogin = true;
      } finally {
        if (jar) fs.rmSync(jar, { force: true });
      }
    }
  } catch (err) {
    return { ok: false, preview: { ok: false, error: err.message }, err, withLogin };
  }
}
/**
 * A consulta volta com o formato que o yt-dlp escolheria sozinho misturado aos dados do vídeo: um M4A sairia
 * com a altura do vídeo. Ficam os dados do vídeo e a lista de formatos; quem escolhe é o download.
 */
const CHOSEN = ['requested_formats', 'requested_downloads', 'requested_subtitles', 'requested_entries', 'filepath', 'filename', '_filename', '__finaldir', 'original_url', 'infojson_filename', 'playlist_autonumber'];
const ABOUT_VIDEO = new Set(['id', 'title', 'description', 'uploader', 'channel', 'artist', 'duration', 'upload_date', 'webpage_url', 'extractor', 'thumbnail']);
function plainInfo(info) {
  const plain = { ...info };
  for (const key of [...CHOSEN, ...(info.formats || []).flatMap(Object.keys)]) if (!ABOUT_VIDEO.has(key)) delete plain[key];
  if (info.entries) plain.entries = info.entries.filter(Boolean).map(plainInfo);
  return plain;
}
/** O que o vídeo tem, para mostrar: título, resoluções, tamanhos. */
function describe(url, root) {
  // Carrossel do Instagram (e afins) vem como lista: a prévia é a do primeiro item.
  const many = root._type === 'playlist' ? (root.entries || []).filter(Boolean) : null;
  const info = many?.length ? { ...many[0], title: root.title || many[0].title } : root;
  if (info.is_live || info.live_status === 'is_live') throw new Error('Transmissões ao vivo não podem ser baixadas.');
  const formats = info.formats || [];
  const duration = num(info.duration);
  const heights = [...new Set(formats
    .filter((f) => f.vcodec && f.vcodec !== 'none' && f.height)
    .map((f) => f.height))].sort((a, b) => b - a);
  // Tamanho estimado por formato: o que o site informa, ou a taxa × a duração.
  const bytesOf = (fmt) => (fmt ? num(fmt.filesize) ?? num(fmt.filesize_approx) ?? (fmt.tbr && duration ? Math.round((fmt.tbr * 1000 * duration) / 8) : null) : null);
  const bestAudio = (pred) =>
    formats
      .filter((fmt) => fmt.vcodec === 'none' && fmt.acodec && fmt.acodec !== 'none' && pred(fmt))
      .sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0))[0];
  const m4a = bytesOf(bestAudio((fmt) => /^mp4a/.test(fmt.acodec)));
  const opus = bytesOf(bestAudio((fmt) => fmt.acodec === 'opus'));
  const videoSizes = {};
  for (const h of heights) {
    const v = formats
      .filter((fmt) => fmt.height === h && fmt.vcodec && fmt.vcodec !== 'none')
      .sort((a, b) => (bytesOf(b) || 0) - (bytesOf(a) || 0))[0];
    const vb = bytesOf(v);
    if (vb) videoSizes[h] = vb + (v.acodec && v.acodec !== 'none' ? 0 : m4a || opus || 0);
  }
  const ig = isInstagram(info);
  const caption = ig ? (info.description || '').split(/\r?\n/)[0].slice(0, 120).trim() : '';
  return {
    ok: true,
    title: (ig ? caption || fileTitle(info) : info.title) || null,
    uploader: info.channel || info.uploader || null,
    duration,
    thumbnail: thumbUrl(info),
    site: siteLabel(url),
    heights,
    sizes: { m4a, opus },
    videoSizes,
    count: many?.length || 1,
  };
}

/*
 * Login do YouTube pelo Chrome (ou Edge) de verdade, num perfil só do YTA:
 * - O Google recusa login em janela embutida (Electron), mas aceita no navegador normal.
 * - O yt-dlp não consegue ler os cookies do Chrome/Edge no Windows (criptografia app-bound),
 *   então quem lê é o próprio navegador: o app reabre o perfil invisível e pede os cookies (CDP).
 * - Ler os cookies leva 0,4 s e não abre site nenhum; depois eles ficam na memória. O Chrome pode prender
 *   a sessão ao dispositivo e encurtar os cookies: se o site recusar os que há, o navegador o visita
 *   (4 s), renova a sessão e entrega os novos.
 */
const loginProfile = path.join(app.getPath('userData'), 'login-browser');
const loginInfoFile = path.join(app.getPath('userData'), 'login.json');
// Por site: a página de entrar, os cookies que só existem com a conta conectada e a página que os renova.
const SITES = {
  youtube: {
    name: 'YouTube',
    login: 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F',
    domain: /(^|\.)youtube\.com$/,
    cookies: ['LOGIN_INFO', 'SAPISID', '__Secure-3PSID'],
    visit: 'https://www.youtube.com/',
  },
  instagram: { name: 'Instagram', login: 'https://www.instagram.com/accounts/login/', domain: /(^|\.)instagram\.com$/, cookies: ['sessionid'], visit: null },
};

function findBrowser() {
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    ['Chrome', path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe')],
    ['Chrome', path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe')],
    ['Chrome', path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')],
    ['Edge', path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe')],
    ['Edge', path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe')],
  ];
  const found = candidates.find(([, exe]) => fs.existsSync(exe));
  return found ? { name: found[0], exe: found[1] } : null;
}

function loginInfo() {
  try {
    const info = JSON.parse(fs.readFileSync(loginInfoFile, 'utf8'));
    // login.json da versão anterior (só YouTube) não tinha a lista de sites.
    if (!info.sites) info.sites = { youtube: true };
    return info;
  } catch {
    return null;
  }
}

/**
 * Quando o site recusou esta rede sem login ("confirm you're not a bot", limite de acessos). Por um dia os
 * itens dele já começam com o login: a tentativa sem ele falharia de novo, e custa 3 s em cada um.
 */
const refusedAt = loginInfo()?.refusedAt || {};
const REFUSED_FOR = 24 * 60 * 60_000;
const refusedLately = (site) => Date.now() - (refusedAt[site] || 0) < REFUSED_FOR;
function noteRefusal(site, err) {
  if (!SITES[site] || !/not a bot|rate-?limit/i.test(err.stderr || '')) return;
  refusedAt[site] = Date.now();
  if (loginInfo()) saveLogin(loginInfo());
}
const saveLogin = (info) => fs.writeFileSync(loginInfoFile, JSON.stringify({ ...info, refusedAt }));
/** Começar já com o login? Sem conseguir os cookies, tenta sem: a recusa, se vier, diz o motivo. */
const startsWithLogin = async (site) => refusedLately(site) && isLoggedIn(site) && freshCookies(site).then(() => true, () => false);
/** O Instagram direto pelo YTA, com o login: story e destaque (sem conta, o yt-dlp não os lê), ou qualquer link se ele recusou a rede. */
function instagramFirst(url) {
  const target = siteOf(url) === 'instagram' && isLoggedIn('instagram') && instagramTarget(url);
  return Boolean(target && (!target.code || refusedLately('instagram')));
}

/** Conectado a um site (ou a algum, sem argumento). */
function isLoggedIn(site) {
  if (site && !SITES[site]) return fs.existsSync(loginProfile); // outros sites: tenta com o perfil
  const info = loginInfo();
  if (!info || !fs.existsSync(loginProfile)) return false;
  return site ? Boolean(info.sites?.[site]) : Object.values(info.sites || {}).some(Boolean);
}

/** Estado do login para a janela principal e as de andamento ("Entrar" também está nelas). */
function sendLogin(state) {
  for (const w of [win, ...[...progressWins.values()].map((entry) => entry.w)]) {
    if (w && !w.isDestroyed()) w.webContents.send('login-state', state);
  }
}
/** O site encerrou o login: os Ajustes param de dizer "Conectado" e o item oferece entrar de novo. */
function loginExpired(site) {
  const info = loginInfo();
  if (info?.sites[site]) {
    info.sites[site] = false;
    saveLogin(info);
    sendLogin({ sites: info.sites, loggedIn: isLoggedIn() });
  }
  return Object.assign(new Error(`O login do ${SITES[site].name} expirou. Entre de novo.`), { loginKind: 'required' });
}
/** Para `.catch`: qualquer falha vira `fallback`, menos a do login (essa é o motivo a mostrar). */
const unlessLogin = (fallback) => (err) => {
  if (err.loginKind) throw err;
  return fallback;
};

/** Cookies do domínio do site (para "outros sites": qualquer cookie dele conta como sessão). */
const hasDomainCookies = (cookies, site) =>
  cookies.some((c) => c.domain.replace(/^\./, '') === site || c.domain.replace(/^\./, '').endsWith(`.${site}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Abre o perfil invisível (visit: numa página do site, que renova a sessão) e devolve todos os cookies. */
async function readBrowserCookies(exe, visit = null) {
  await withLoginBrowser(exe, async (call) => {
    if (!visit) return;
    await call('Target.createTarget', { url: visit });
    await sleep(3500);
  });
  return loginCookies;
}

/**
 * Perfil de login aberto invisível, com depuração (CDP): `fn(call)` conversa com ele;
 * call(método, parâmetros, sessionId) — sessionId para falar com uma aba (Target.attachToTarget).
 * No fim, os cookies do perfil vão para a memória e o navegador fecha de forma limpa (o perfil grava o
 * que renovou).
 */
async function withLoginBrowser(exe, fn) {
  const portFile = path.join(loginProfile, 'DevToolsActivePort');
  fs.rmSync(portFile, { force: true });
  const child = spawn(exe, [
    '--headless=new',
    `--user-data-dir=${loginProfile}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ], { windowsHide: true });
  try {
    let lines = null;
    for (let i = 0; i < 800 && !lines?.[1]; i++) {
      await sleep(25);
      if (fs.existsSync(portFile)) lines = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
    }
    if (!lines?.[1]) throw new Error('O navegador não abriu o perfil de login. Feche janelas dele abertas pelo YTA e tente de novo.');
    const ws = new WebSocket(`ws://127.0.0.1:${lines[0]}${lines[1]}`);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve);
      ws.addEventListener('error', () => reject(new Error('Sem conexão com o navegador.')));
    });
    let seq = 0;
    const pending = new Map();
    ws.addEventListener('message', (m) => {
      const msg = JSON.parse(m.data);
      if (pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    });
    const call = (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
        setTimeout(() => pending.delete(id) && reject(new Error('O navegador do login não respondeu.')), 15_000);
      });
    const out = await fn(call);
    const jar = await call('Storage.getCookies');
    if (!jar.result) throw new Error('O navegador do login não respondeu.'); // sem resposta não é "sem login"
    loginCookies = jar.result.cookies;
    await call('Browser.close'); // saída limpa: o perfil grava o que renovou
    await Promise.race([new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r))), sleep(10_000)]);
    return out;
  } finally {
    if (isAlive(child)) killTree(child.pid);
  }
}

/*
 * Instagram sem o yt-dlp, para o que ele não consegue (medido em nov/2026):
 * - a API de stories que ele usa (feed/reels_media) quebrou: vem vazia, ou erro 500 mesmo de dentro
 *   do navegador — stories e destaques falham com "You need to log in" apesar do login válido;
 * - num carrossel com foto e vídeo ele para na 1ª foto ("No video formats found"); foto não baixa.
 * Com id (story, post, reel, carrossel): API de item (media/ID/info) com os cookies do login.
 * Destaque e "todos os stories da conta": a lista vem embutida na página, no navegador do YTA,
 * que é também o plano B do story que a API recuse (compartilhado, com o passe ?dlrf=…). O YTA não
 * clica em "Ver story". Os arquivos têm endereço assinado e baixam sem cookies.
 * A página também diz se o login ainda vale: com ele encerrado, o Instagram apaga o cookie da sessão
 * já na primeira resposta (0,2 s). A recusa da API não prova nada: ela responde o mesmo a quem pediu demais.
 */
function instagramTarget(url) {
  let m;
  if ((m = url.match(/instagram\.com\/stories\/highlights\/(\d+)/))) return { highlight: m[1] };
  if ((m = url.match(/instagram\.com\/stories\/([\w.-]+)\/(\d+)/))) return { user: m[1], pk: m[2] };
  if ((m = url.match(/instagram\.com\/stories\/([\w.-]+)\/?(?:[?#]|$)/))) return { user: m[1] };
  if ((m = url.match(/instagram\.com\/(?:[\w.-]+\/)?(?:p|reels?|tv)\/([\w-]+)/))) return { code: m[1] };
  return null;
}
/** Código do post → id. Só os 11 primeiros contam (post privado tem código mais longo). */
function shortcodeToId(code) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let n = 0n;
  for (const c of code.slice(0, 11)) n = n * 64n + BigInt(alphabet.indexOf(c));
  return n.toString();
}
/** Um item da API/página → { type, url, hasAudio, id, owner } (null se ainda não há arquivo). */
function instagramItem(raw, owner, useCode) {
  const name = raw.user?.username || raw.owner?.username || owner || 'instagram';
  const id = String((useCode && raw.code) || raw.pk);
  const video = raw.video_versions?.[0]?.url;
  const cover = raw.image_versions2?.candidates?.[0]?.url || null;
  if (video) return { type: 'video', url: video, hasAudio: raw.has_audio !== false, id, owner: name, thumb: cover };
  const image = raw.image_versions2?.candidates?.[0]?.url;
  return raw.media_type === 1 && image ? { type: 'image', url: image, id, owner: name } : null;
}
/** Item com filhos (carrossel) → os filhos; os demais → ele mesmo. */
function instagramItems(raw, owner, useCode) {
  const name = raw.user?.username || raw.owner?.username || owner;
  if (!raw.carousel_media?.length) return [instagramItem(raw, name, useCode)].filter(Boolean);
  // Carrossel: "conta - código-1", "-2"… na ordem do post (os filhos não têm código próprio).
  return raw.carousel_media
    .map((x, i) => {
      const it = instagramItem(x, name, false);
      return it && (raw.code ? { ...it, id: `${raw.code}-${i + 1}` } : it);
    })
    .filter(Boolean);
}

/** media/ID/info com os cookies do login. */
async function instagramApi(pk) {
  const cookies = (loginCookies || []).filter((c) => /instagram\.com$/.test(c.domain));
  const res = await fetch(`https://www.instagram.com/api/v1/media/${pk}/info/`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
      Cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      'X-CSRFToken': cookies.find((c) => c.name === 'csrftoken')?.value || '',
      'X-IG-App-ID': '936619743392459',
      'X-Requested-With': 'XMLHttpRequest',
      'Sec-Fetch-Site': 'same-origin', // sem ele, vem a página do site em vez do JSON
      Referer: 'https://www.instagram.com/',
    },
    signal: AbortSignal.timeout(20_000),
  });
  const json = await res.json().catch(() => ({}));
  return json.items?.[0] || null;
}

/** Roda na página: os itens do alvo, nos JSON embutidos. null = não estão lá; false = o Instagram ainda não respondeu. */
const INSTAGRAM_PAGE_JS = (target) => `(() => {
  if (!location.hostname.endsWith('instagram.com')) return false;
  const t = ${JSON.stringify(target)};
  const scripts = [...document.querySelectorAll('script[type="application/json"]')].filter((s) => s.textContent.includes('image_versions2'));
  let found = null;
  const walk = (o, d) => {
    if (found || !o || typeof o !== 'object' || d > 80) return;
    if (t.pk && String(o.pk) === t.pk && ((o.video_versions && o.video_versions.length) || o.media_type === 1)) return void (found = [o]);
    if (!t.pk && Array.isArray(o.items) && o.items.some((i) => i && i.pk)) {
      if (t.highlight ? String(o.id).includes(t.highlight) : o.user && o.user.username === t.user) return void (found = o.items);
    }
    for (const v of Array.isArray(o) ? o : Object.values(o)) walk(v, d + 1);
  };
  for (const s of scripts) {
    try { walk(JSON.parse(s.textContent), 0); } catch {}
    if (found) break;
  }
  return found && found.map((i) => ({
    pk: String(i.pk), code: i.code, media_type: i.media_type, has_audio: i.has_audio,
    user: (i.user && i.user.username) ? { username: i.user.username } : null,
    video_versions: i.video_versions && i.video_versions.length ? [{ url: i.video_versions[0].url }] : null,
    image_versions2: i.image_versions2 && i.image_versions2.candidates && i.image_versions2.candidates.length ? { candidates: [{ url: i.image_versions2.candidates[0].url }] } : null,
  }));
})()`;
function instagramFromBrowser(url, target) {
  const exe = loginInfo()?.exe || findBrowser()?.exe;
  if (!exe || !fs.existsSync(exe)) return Promise.resolve(null);
  const run = browserBusy
    .then(() =>
      withLoginBrowser(exe, async (call) => {
        const tab = await call('Target.createTarget', { url });
        const att = await call('Target.attachToTarget', { targetId: tab.result.targetId, flatten: true });
        for (let i = 0; i < 30; i++) {
          await sleep(500); // a página carrega; os dados vêm no próprio HTML
          const r = await call('Runtime.evaluate', { expression: INSTAGRAM_PAGE_JS(target), returnByValue: true }, att.result.sessionId);
          const found = r.result?.result?.value;
          if (Array.isArray(found)) return found;
          if (found !== null) continue;
          const jar = await call('Storage.getCookies');
          if (jar.result && !hasLogin(jar.result.cookies, 'instagram')) return 'sem login'; // e fecha direito: o perfil grava
          if (target.code) return null; // post: a página não traz o item de forma confiável
        }
        return null;
      }),
    )
    .then((found) => {
      if (found === 'sem login') throw loginExpired('instagram');
      return found;
    });
  browserBusy = run.catch(() => {});
  return run;
}

/** Tudo o que o link tem: [{ type: 'video'|'image', url, hasAudio, id, owner }]. */
async function instagramMedia(url) {
  const target = instagramTarget(url);
  if (!target) return [];
  const pk = target.pk || (target.code && shortcodeToId(target.code));
  if (pk) {
    await freshCookies('instagram').catch(unlessLogin(null)); // sem eles, a página (abaixo) ainda pode ter
    const raw = await instagramApi(pk).catch(() => null);
    const items = raw ? instagramItems(raw, target.user, Boolean(target.code)) : [];
    if (items.length) return items;
  }
  const raws = await instagramFromBrowser(url, target);
  return (raws || []).flatMap((raw) => instagramItems(raw, target.user, false));
}

/** Em "Vídeo", tudo; em áudio, os vídeos com som — e, se o link só tem fotos, as fotos. */
function pickInstagramItems(items, format) {
  if (format === 'video') return items;
  const withAudio = items.filter((it) => it.type === 'video' && it.hasAudio);
  if (withAudio.length) return withAudio;
  return items.some((it) => it.type === 'video') ? [] : items;
}

/**
 * Baixa os itens para a pasta de trabalho (a gravação final é depois, como nos vídeos). Foto já
 * baixada não vem de novo ao retomar; vídeo retoma do .part.
 */
async function fetchInstagramItems(job, id, items, workDir, format, maxHeight) {
  const entries = [];
  const images = [];
  for (const [i, it] of items.entries()) {
    if (job.cancelled) throw new Cancelled();
    const title = `${it.owner} - ${it.id}`;
    const shown = items.length > 1 ? `${title} (${i + 1} de ${items.length})` : title;
    if (it.type === 'video') {
      const got = await fetchStreams(job, id, it.url, workDir, format, maxHeight, { referer: 'https://www.instagram.com/', title: shown });
      for (const e of got.entries) {
        Object.assign(e.meta, { title, extractor: 'generic', thumbnail: it.thumb || e.meta.thumbnail });
        entries.push(e);
      }
      continue;
    }
    const ext = (new URL(it.url).pathname.match(/\.(jpe?g|png|webp|heic)$/i) || [])[1]?.toLowerCase() || 'jpg';
    const file = path.join(workDir, `${safeName(it.id)}.${ext}`);
    send('job-event', { id, type: 'meta', title: shown, duration: null });
    send('job-event', { id, type: 'progress', stage: 'download', percent: (i / items.length) * 100, done: null, size: null, speed: null, eta: null });
    if (!fs.existsSync(file)) {
      const ctrl = new AbortController();
      job.abort = () => ctrl.abort();
      let data;
      try {
        const res = await fetch(it.url, { signal: ctrl.signal });
        if (!res.ok) throw Object.assign(new Error(`O Instagram recusou a foto (${res.status}).`), { refused: true });
        data = Buffer.from(await res.arrayBuffer());
      } catch (err) {
        if (job.cancelled) throw new Cancelled();
        if (err.refused) throw err;
        throw Object.assign(new Error('Sem conexão. Verifique a internet.'), { retryable: true });
      } finally {
        job.abort = null;
      }
      fs.writeFileSync(`${file}.tmp`, data);
      fs.renameSync(`${file}.tmp`, file);
    }
    images.push({ file, ext, title });
  }
  return { entries, images };
}

/** Os cookies do perfil do YTA (só tem os sites em que você entrou) no formato do yt-dlp. */
function netscapeCookies(cookies) {
  const lines = cookies.map((c) => {
    const domain = c.domain;
    return [
      domain,
      domain.startsWith('.') ? 'TRUE' : 'FALSE',
      c.path || '/',
      c.secure ? 'TRUE' : 'FALSE',
      c.expires && c.expires > 0 ? Math.floor(c.expires) : 0,
      c.name,
      c.value,
    ].join('\t');
  });
  return ['# Netscape HTTP Cookie File', ...lines, ''].join('\n');
}

const hasLogin = (cookies, site) =>
  cookies.some((c) => SITES[site].domain.test(c.domain.replace(/^\./, '')) && SITES[site].cookies.includes(c.name));
const loggedSites = (cookies) => Object.fromEntries(Object.keys(SITES).map((site) => [site, hasLogin(cookies, site)]));

/**
 * Os cookies do login na memória: os que já estão lá ou, se faltam, os do perfil. renew: o site recusou os
 * que há, e o navegador o visita para renovar a sessão. Itens em paralelo compartilham a mesma espera.
 */
const refreshing = {};
const renewedAt = {};
let browserBusy = Promise.resolve(); // um perfil só abre uma vez por vez
function freshCookies(site, renew = false) {
  const key = `${site}${renew ? ' de novo' : ''}`;
  const signedIn = () => (SITES[site] ? hasLogin : hasDomainCookies)(loginCookies || [], site);
  if (refreshing[key]) return refreshing[key];
  if (!renew && signedIn()) return Promise.resolve();
  const run = browserBusy.then(async () => {
    const exe = loginInfo()?.exe || findBrowser()?.exe;
    if (!exe || !fs.existsSync(exe)) throw new Error('O navegador do login não foi encontrado. Entre de novo.');
    await readBrowserCookies(exe, renew ? SITES[site].visit : null);
    if (renew) renewedAt[site] = Date.now();
    if (signedIn()) return;
    if (SITES[site]) throw loginExpired(site);
    throw Object.assign(new Error(`Este site exige login. Entre na sua conta de ${site} pelo YTA e tente de novo.`), { loginKind: 'required' });
  });
  browserBusy = run.catch(() => {});
  refreshing[key] = run.finally(() => {
    refreshing[key] = null;
  });
  return refreshing[key];
}
/** O site pediu login. Há o que tentar? Sem ele, os cookies do YTA; já com eles, uma sessão renovada (se não acabou de ser). */
const canSignIn = (site, withLogin) => isLoggedIn(site) && (!withLogin || Boolean(SITES[site]?.visit && Date.now() - (renewedAt[site] || 0) > 10 * 60_000));

let loginRun = null;
/** itemUrl: o item que pediu login; abre só o site dele. Sem item (Ajustes), uma aba por site. */
function openLogin(itemUrl) {
  if (loginRun) return loginRun;
  loginRun = (async () => {
    const browser = findBrowser();
    if (!browser) return { loggedIn: isLoggedIn(), error: 'Nenhum Chrome ou Edge encontrado.' };
    const site = itemUrl ? siteOf(itemUrl) : null;
    const pages = site ? [SITES[site]?.login || new URL(itemUrl).origin] : Object.values(SITES).map((s) => s.login);
    sendLogin({ state: 'waiting', browser: browser.name });
    await browserBusy; // com o perfil aberto pelo navegador escondido, a janela abriria dentro dele, invisível
    // Janela normal do navegador, perfil só do YTA. Termina quando o usuário fecha a janela.
    await new Promise((resolve) => {
      const child = spawn(browser.exe, [
        `--user-data-dir=${loginProfile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--new-window',
        ...pages,
      ]);
      child.once('exit', resolve);
      child.once('error', resolve);
    });
    sendLogin({ state: 'checking', browser: browser.name });
    await sleep(1000); // o navegador termina de gravar o perfil
    const cookies = await readBrowserCookies(browser.exe);
    const sites = loggedSites(cookies);
    const extraOk = site && !SITES[site] && hasDomainCookies(cookies, site);
    if (!Object.values(sites).some(Boolean) && !extraOk) return { loggedIn: isLoggedIn(), sites: loginInfo()?.sites || {}, error: 'O login não foi concluído.' };
    for (const opened of site ? [site] : Object.keys(SITES)) renewedAt[opened] = Date.now(); // só o que a janela abriu
    saveLogin({ browser: browser.name, exe: browser.exe, sites });
    return { loggedIn: true, sites, extraOk: Boolean(extraOk), browser: browser.name };
  })()
    .catch((err) => ({ loggedIn: isLoggedIn(), error: err.message }))
    .finally(() => {
      loginRun = null;
      sendLogin({ state: 'idle' });
    });
  return loginRun;
}

async function logout() {
  loginCookies = null;
  lookups.clear(); // as consultas feitas com a conta
  fs.rmSync(loginInfoFile, { force: true });
  await browserBusy; // o navegador escondido pode estar com o perfil aberto, renovando os cookies
  loginCookies = null;
  // Um perfil de navegador tem centenas de MB: apagado sem travar o app enquanto isso.
  await fs.promises.rm(loginProfile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  return { loggedIn: false, sites: {} };
}

/*
 * Atualização automática (como o TrueReplayer): ao abrir e a cada 4 h o app procura uma versão
 * nova e baixa em segundo plano; pronta, a interface mostra a tela da atualização (o que mudou,
 * "Reiniciar e atualizar" ou "Depois", que instala ao sair do YTA). Com a janela escondida na
 * bandeja, uma notificação avisa. O feed é o latest.yml da release mais recente, lido pelo endereço fixo
 * releases/latest/download (sem a API do GitHub, que já devolveu lista vazia para o
 * TrueReplayer e não gasta o limite de 60 consultas/hora). Configurado em package.json > build.publish.
 */
let updateState = { state: 'idle', current: app.getVersion() };
let updaterTest = false; // feed de teste local: baixa e mostra, mas nunca instala
function setUpdate(next) {
  updateState = { ...next, current: app.getVersion() };
  send('update-state', updateState);
}

/** Notas da versão (latest.yml > releaseNotes): texto simples, uma novidade por linha. */
function releaseNotesText(notes) {
  const raw = Array.isArray(notes) ? notes.map((n) => n?.note || '').join('\n') : String(notes || '');
  return raw.replace(/<[^>]+>/g, '').replace(/\r/g, '').trim().slice(0, 2000) || null;
}

function setupUpdater() {
  // Teste local (só fora do app instalado): YTA_UPDATE_URL aponta para um servidor em localhost
  // (nunca outro endereço), com o cache do atualizador numa pasta à parte — a do app instalado
  // (%LOCALAPPDATA%\yta-updater) guarda a versão que ele já baixou e vai instalar.
  const testUrl = process.env.YTA_UPDATE_URL;
  const localTest = !app.isPackaged && testUrl && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(testUrl);
  if (!app.isPackaged && !localTest) return;
  if (localTest) {
    updaterTest = true;
    const config = path.join(app.getPath('userData'), 'dev-app-update.yml');
    fs.writeFileSync(config, `provider: generic\nurl: ${testUrl}\nupdaterCacheDirName: yta-updater-test\n`);
    autoUpdater.updateConfigPath = config;
    autoUpdater.forceDevUpdateConfig = true;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = !updaterTest;
  // A cada conferência (4 h) os eventos se repetem para a versão que já está baixada: não volta para
  // "baixando" nem avisa de novo.
  let announced = null;
  autoUpdater.on('update-available', (info) => {
    if (updateState.state === 'ready' && updateState.version === info.version) return;
    setUpdate({ state: 'downloading', version: info.version, percent: 0, notes: releaseNotesText(info.releaseNotes) });
  });
  autoUpdater.on('download-progress', (p) => setUpdate({ ...updateState, state: 'downloading', percent: p.percent }));
  // Conferiu e não há versão nova: os Ajustes dizem "Em dia" (sem conferir, não afirmam nada).
  autoUpdater.on('update-not-available', () => {
    if (updateState.state === 'idle') setUpdate({ state: 'idle', checkedAt: Date.now() });
  });
  autoUpdater.on('update-downloaded', (info) => {
    setUpdate({ state: 'ready', version: info.version, notes: releaseNotesText(info.releaseNotes) });
    if (announced === info.version) return;
    announced = info.version;
    // YTA só na bandeja: avisa; o clique abre a janela, que já mostra a tela da atualização.
    if (!win || win.isDestroyed() || !win.isVisible()) {
      bridge.notify('Nova versão do YTA', `A versão ${info.version} está pronta para instalar.`, () => bridge.showWindow());
    }
  });
  autoUpdater.on('error', (err) => {
    // Sem internet ou GitHub fora do ar: tenta de novo na próxima verificação, sem incomodar.
    console.warn('[update]', err?.message || err);
    if (updateState.state !== 'ready') setUpdate({ state: 'idle' });
  });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, 4 * 60 * 60 * 1000);
}

function installUpdate() {
  if (updateState.state !== 'ready' || updaterTest) return;
  // Sai pelo caminho normal (before-quit): os downloads em andamento guardam o que já veio e a fila
  // volta e continua quando o app reabre, já atualizado. Instalação silenciosa.
  setImmediate(() => autoUpdater.quitAndInstall(true, true));
}

function cancelJob(id) {
  const job = jobs.get(id);
  if (!job) return;
  job.cancelled = true;
  job.abort?.(); // acelerador: derruba as conexões
  if (isAlive(job.child)) killTree(job.child.pid);
}
/** Para tudo guardando os pedaços: a fila salva volta e continua deles. */
function suspendJobs() {
  for (const [id, job] of jobs) {
    job.keepPartial = true;
    cancelJob(id);
  }
}

/**
 * A fila mora na janela: se o processo dela cair, o YTA ficava na bandeja sem responder a nada. Os
 * downloads param guardando o que veio, a página recarrega e a fila volta, como ao reabrir o app.
 */
let lastCrash = 0;
async function reviveWindow(reason) {
  bridge.log('[janela] caiu:', reason);
  const again = Date.now() - lastCrash < 30_000;
  lastCrash = Date.now();
  rendererReady = false; // os pedidos da extensão esperam a página nova
  suspendJobs();
  if (again) await sleep(30_000); // caindo em sequência, não recarrega sem parar
  for (let i = 0; jobs.size && i < 100; i++) await sleep(100); // os processos antigos soltam os arquivos
  if (win && !win.isDestroyed()) loadApp();
}

/*
 * Cores da moldura (2.0): a barra de título é do app (titleBarStyle "hidden"); o Windows só
 * desenha os 3 botões por cima (titleBarOverlay), na cor que o tema pede. O app segue o tema do
 * Windows: ao trocar, as janelas abertas recebem as cores novas.
 */
function chromeColors() {
  const dark = nativeTheme.shouldUseDarkColors;
  return { bg: dark ? '#0F1012' : '#F7F7F5', symbol: dark ? '#A7ACB4' : '#4D5157' };
}
nativeTheme.on('updated', () => {
  const c = chromeColors();
  for (const w of BrowserWindow.getAllWindows()) {
    w.setBackgroundColor(c.bg);
    try {
      w.setTitleBarOverlay({ color: c.bg, symbolColor: c.symbol });
    } catch {}
  }
});

const loadApp = () => win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
function createWindow() {
  const c = chromeColors();
  win = new BrowserWindow({
    // Área de conteúdo (sem moldura): a barra do link, a prévia e uns 4 itens da lista.
    useContentSize: true,
    width: 720,
    height: 720,
    minWidth: 600,
    minHeight: 560,
    title: 'YTA',
    icon: windowIcon,
    show: false, // aparece em ready-to-show; aberto pela extensão, fica só na bandeja
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: c.bg, symbolColor: c.symbol, height: 44 },
    backgroundColor: c.bg,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  const hidden = bridge.startsHidden();
  win.once('ready-to-show', () => {
    if (!hidden) win.show();
  });
  bridge.hideOnClose(win);
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('render-process-gone', (_e, { reason }) => reason !== 'clean-exit' && !queueFrozen && reviveWindow(reason));
  loadApp();
  win.webContents.once('did-finish-load', () => {
    prepareTool();
    setInterval(keepToolFresh, 60 * 60_000);
    setupUpdater();
  });
}

Menu.setApplicationMenu(null);

let rendererReady = false;
ipcMain.on('renderer-ready', () => {
  rendererReady = true;
  bridge.flushRendererQueue();
});
ipcMain.handle('tool-status', () => toolStatus);
ipcMain.handle('default-folder', () => app.getPath('music'));
ipcMain.handle('pick-folder', async (e, start) => {
  // Da janela que pediu (a principal ou a "Baixar arquivo").
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender) || win, {
    title: 'Escolher pasta',
    defaultPath: start || app.getPath('music'),
    properties: ['openDirectory', 'createDirectory'],
  });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('folder-exists', (_e, p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
});
ipcMain.handle('run-job', (_e, opts) => (opts?.kind === 'file' ? runFileJob(opts) : runJob(opts)));
ipcMain.handle('probe', (_e, url) => probe(url));
ipcMain.handle('update-state', () => updateState);
ipcMain.handle('update-install', () => installUpdate());
ipcMain.handle('login-status', () => ({
  loggedIn: isLoggedIn(),
  sites: isLoggedIn() ? loginInfo()?.sites || {} : {},
  browser: loginInfo()?.browser || findBrowser()?.name || null,
}));
ipcMain.handle('login', (_e, url) => openLogin(url));
ipcMain.handle('logout', () => logout());
ipcMain.handle('cancel-job', (_e, id) => cancelJob(id));
// Pausar: para como o cancelar, mas guarda os pedaços (a pasta de trabalho do item) para retomar.
ipcMain.handle('pause-job', (_e, id) => {
  const job = jobs.get(id);
  if (!job) return;
  job.keepPartial = true;
  cancelJob(id);
});
ipcMain.handle('reveal', (_e, file) => shell.showItemInFolder(file));
ipcMain.handle('retry-tool', () => prepareTool().then(() => true, () => false));
ipcMain.handle('history-list', () => listHistory());
ipcMain.handle('history-check', (_e, keys) => checkHistory(Array.isArray(keys) ? keys : []));
ipcMain.handle('history-remove', (_e, uid) => {
  loadHistory().filter((h) => h.uid === uid).forEach(dropThumb);
  history = loadHistory().filter((h) => h.uid !== uid);
  saveHistory();
});
ipcMain.handle('history-clear', () => {
  history = [];
  saveHistory();
  fs.promises.rm(thumbsDir, { recursive: true, force: true }).catch(() => {});
});
ipcMain.handle('queue-load', () => loadQueue());
ipcMain.handle('discard-work', (_e, uid) => {
  if (!validUid(uid) || [...jobs.values()].some((j) => j.uid === uid)) return;
  return discardWork(uid);
});
ipcMain.on('queue-save', (_e, list) => Array.isArray(list) && saveQueue(list));
ipcMain.handle('playlist-expand', (_e, url, folder) => expandPlaylist(url, folder));
// No Electron 44 a área de transferência é assíncrona (readText devolve uma promessa).
ipcMain.handle('clipboard-text', async () => String((await clipboard.readText()) || '').slice(0, 4000));
ipcMain.handle('special-folders', () => ({ music: app.getPath('music'), videos: app.getPath('videos'), downloads: app.getPath('downloads') }));
ipcMain.handle('clipboard-write', (_e, text) => typeof text === 'string' && clipboard.writeText(text.slice(0, 4000)));
ipcMain.handle('playlist-preview', (_e, url) => playlistPreview(String(url || '')));
// Prévia de um link direto de arquivo (acelerador): nome, tamanho, se aceita pedaços.
ipcMain.handle('file-preview', async (_e, url) => {
  try {
    const info = await accel.probe(String(url || ''), {}, AbortSignal.timeout(10_000));
    const { base, ext } = splitName(info.name || 'download', info.type);
    let host = '';
    try {
      host = new URL(url).hostname.replace(/^www\./, '');
    } catch {}
    return { ok: info.type !== 'text/html', name: ext ? `${base}.${ext}` : base, ext, size: info.size, ranges: info.ranges, host, error: info.type === 'text/html' ? 'O link é de uma página, não de um arquivo.' : null };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
/** Tudo o que a tela de Ajustes mostra, num pedido só. */
function appPrefs() {
  return {
    ...bridge.downloadPrefs(),
    fileFolder: defaultFileFolder(),
    autostart: bridge.autostartState(),
    extension: bridge.extensionState(),
    version: app.getVersion(),
  };
}
ipcMain.handle('app-prefs', () => appPrefs());
ipcMain.handle('app-prefs-set', (_e, patch = {}) => {
  bridge.setDownloadPrefs(patch);
  if (typeof patch.autostart === 'boolean') bridge.setAutostartFromApp(patch.autostart);
  return appPrefs();
});

if (!bridge.claimSingleInstance()) app.exit(0); // já há um YTA aberto: o pedido foi entregue a ele
app.setAppUserModelId('local.yta'); // notificações do Windows com o nome e o ícone do app

app.whenReady().then(() => {
  // Pastas de trabalho com mais de 3 dias são sobras, menos as dos itens que seguem na fila (pausados
  // há dias): são os pedaços, e o acesso do navegador, de que "Retomar" precisa.
  const waiting = new Set(loadQueue().map((it) => it?.uid));
  fs.promises
    .readdir(workRoot, { withFileTypes: true })
    .then((dirs) =>
      Promise.all(
        dirs.map(async (d) => {
          const p = path.join(workRoot, d.name);
          // O que era só de uma execução que o Windows matou no meio (desligamento, queda de luz): o TEMP do
          // yt-dlp, os cookies e a consulta.
          if (/^tmp-\w+$/.test(d.name)) return fs.promises.rm(p, { recursive: true, force: true });
          const inside = d.isDirectory() ? (await fs.promises.readdir(p)).map((f) => path.join(p, f)) : [p];
          await Promise.all(inside.filter((f) => /[\\/](cookies|info)-[\w-]+\.(txt|json)$/.test(f)).map((f) => fs.promises.rm(f, { force: true })));
          if (!d.isDirectory() || waiting.has(d.name)) return;
          const { mtimeMs } = await fs.promises.stat(p);
          if (Date.now() - mtimeMs > 3 * 24 * 60 * 60 * 1000) await discardWork(d.name); // e o .part do acelerador
        }),
      ),
    )
    .catch(() => {});
  fs.rm(oldCookiesFile, { force: true }, () => {});
  // Login por janela embutida da versão anterior (o Google bloqueava); não é mais usado.
  fs.rm(path.join(app.getPath('userData'), 'Partitions', 'youtube-login'), { recursive: true, force: true }, () => {});
  createWindow();
  bridge.init({ getWin: () => win, probe, prepare, capture: captureDownload, askDownload, openProgress, hasProgress, progressUpdate, discardWork, rendererReady: () => rendererReady });
});
app.on('before-quit', () => {
  suspendJobs(); // a fila volta ao reabrir e retoma destes pedaços
  flushToDisk();
  queueFrozen = true;
});
app.on('window-all-closed', () => {
  for (const id of jobs.keys()) cancelJob(id);
  app.quit();
});
