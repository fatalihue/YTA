// Teste completo do YTA: `npm test` (~50 s; precisa de internet e do Edge). Roda num perfil ISOLADO
// (pastas temporárias, portas 47831+), então o YTA do usuário pode ficar aberto: o estado dele é
// conferido antes e depois. Em paralelo onde não há dependência: janela + conversões (app A),
// atualizador (app B, feed local, nunca instala) e login (app C, com um Instagram de mentira:
// test-login.cjs); depois, a extensão no Edge, fora da tela, com o A.
// Capturas em test-results/. Usa a pasta dist/ como está: rodar depois de `npm run build`.
import { createServer } from 'node:http';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const out = join(repo, 'test-results');
mkdirSync(out, { recursive: true });
const electron = join(repo, 'node_modules/electron/dist/electron.exe');
const ffmpeg = join(repo, 'vendor/ffmpeg.exe');
const edgeExe = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].map((d) => join(d || '', 'Microsoft/Edge/Application/msedge.exe')).find(existsSync);
// Aberto de dentro de um app empacotado (MSIX), o %APPDATA% pode ser uma cópia virtualizada: os dados
// reais do usuário se leem pelo compartilhamento administrativo, quando ele responde.
const local = join(homedir(), 'AppData');
const share = `\\\\localhost\\${local.replace(':', '$')}`;
const REAL = existsSync(share) ? share : local;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b, enc = 'hex') => createHash(enc === 'hex' ? 'sha256' : 'sha512').update(b).digest(enc);
const T = mkdtempSync(join(tmpdir(), 'yta-teste-'));
const procs = [];
let failures = 0;
const check = (cond, what) => {
  if (!cond) failures++;
  console.log(`${cond ? 'ok    ' : 'FALHOU'} ${what}`);
  return cond;
};
/** Espera a condição (sem tempo fixo); devolve o valor ou null. */
async function until(fn, ms = 30000, every = 150) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(every);
  }
}

/* ---------- estado real do usuário (antes/depois) ---------- */
const stat = (p) => (existsSync(p) ? `${statSync(p).size}:${statSync(p).mtimeMs}` : 'não existe');
const tree = (d) => (existsSync(d) ? readdirSync(d, { recursive: true }).map((f) => `${f}=${stat(join(d, String(f)))}`).sort().join('|') : 'não existe');
const real = () => ({
  ajustes: stat(`${REAL}\\Roaming\\yta\\bridge.json`),
  testesNoHistorico: String(((existsSync(`${REAL}\\Roaming\\yta\\history.json`) ? readFileSync(`${REAL}\\Roaming\\yta\\history.json`, 'utf8') : '').match(/127\.0\.0\.2/g) || []).length),
  atualizador: tree(`${REAL}\\Local\\yta-updater`),
  clipes: ['Music', 'Videos', 'Downloads'].flatMap((d) => (existsSync(join(homedir(), d)) ? readdirSync(join(homedir(), d)) : []).filter((f) => /^(Clipe|grande|pacote-teste|Me at the zoo)/i.test(f))).join(),
  protocolo: (() => { try { return execFileSync('reg', ['query', 'HKCU\\Software\\Classes\\yta\\shell\\open\\command'], { encoding: 'latin1' }).match(/REG_SZ\s+(.*)/)?.[1] || ''; } catch { return ''; } })(),
});
const before = real();

/* ---------- arquivos e servidor ---------- */
const gen = (name, args) => {
  const f = join(T, name);
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=480x270:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '6', ...args, f]);
  return readFileSync(f);
};
const coverFile = join(T, 'capa.jpg');
execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:size=96x64', '-frames:v', '1', coverFile]);
/** O que o ffmpeg diz do arquivo: codecs, tamanho, capa. */
const inspect = (file, args = []) => new Promise((done) => execFile(ffmpeg, ['-hide_banner', '-i', file, ...args], (_e, _out, err) => done(String(err))));
const h264 = gen('h264.mp4', ['-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '2M', '-c:a', 'aac', '-movflags', '+faststart']);
const vp9 = gen('vp9.webm', ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '600k', '-c:a', 'libopus']);
// Vídeo em pedaços (HLS, 8 de 1 s): o servidor pode recusar alguns, conforme o caminho.
const hls = join(T, 'hls');
mkdirSync(hls);
execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-c:a', 'aac', '-f', 'hls', '-hls_time', '1', '-hls_list_size', '0', join(hls, 'v.m3u8')]);
// Vídeo e áudio separados (DASH), como no YouTube: fica no lugar dele quando ele recusa esta rede.
const dash = join(T, 'dash');
mkdirSync(dash);
execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-f', 'dash', 'separado.mpd'], { cwd: dash }); // com caminho, os pedaços iriam para a pasta atual
const refused = {}; // caminho → quantas vezes já foi recusado
const REFUSES = {
  '/hls/instavel/v3.ts': 6, // recusa 6 vezes e volta: tem de sair inteiro
  '/hls/falta/v3.ts': Infinity, // nunca entrega um pedaço: sai sem ele, avisando
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`/hls/quebrado/v${n}.ts`, Infinity])), // quase nada: falha
};
const DROPS = '/hls/cai/v3.ts'; // aqui a conexão sempre cai no meio
const SLOW_PIECE = /^\/hls\/devagar\/v[4-7]\.ts$/; // metade do vídeo chega na hora; a outra dá tempo de pausar
const zip = randomBytes(36 * 1024 * 1024);
const big = randomBytes(12 * 1024 * 1024);
const html = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;padding:24px;background:#222}video{display:block;margin-bottom:16px}</style></head><body>${body}</body></html>`;
const vid = (id, src) => `<video id="${id}" src="${src}" width="480" height="270" muted></video>`;
const FILES = { '/h264.mp4': [h264, 'video/mp4'], '/vence2.mp4': [h264, 'video/mp4'], '/vp9.webm': [vp9, 'video/webm'], '/pacote-teste.zip': [zip, 'application/zip'], '/grande.bin': [big, 'application/octet-stream'] };
for (const f of readdirSync(dash)) FILES[`/${f}`] = [readFileSync(join(dash, f)), f.endsWith('.mpd') ? 'application/dash+xml' : 'video/mp4'];
const PAGES = {
  '/h264.html': html('Clipe H264', vid('v', '/h264.mp4')),
  '/vp9.html': html('Clipe VP9', vid('v', '/vp9.webm')),
  '/dois.html': html('Clipes do teste', `${vid('v1', '/h264.mp4')}${vid('v2', '/h264.mp4?b')}<a id="big" href="/grande.bin">arquivo</a>`),
};
const requests = {}; // endereço (com o que vem depois de "?") → quantas vezes o yt-dlp o pediu
const web = createServer((req, res) => {
  const path = req.url.split('?')[0];
  if (!/Edg/.test(req.headers['user-agent'] || '')) requests[req.url] = (requests[req.url] || 0) + 1;
  // Endereço assinado que vence: a página dá um novo a cada consulta, e o primeiro já não vale.
  if (path === '/vence.html') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }), res.end(html('Canção que vence', vid('v', `/vence${requests[req.url]}.mp4`)));
  if (path === '/vence1.mp4') return res.writeHead(410), res.end();
  if (PAGES[path]) return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }), res.end(PAGES[path]);
  const piece = /^\/hls\/\w+\/(v[\w.]+)$/.exec(path);
  if (path === DROPS) return res.writeHead(200, { 'Content-Length': 100_000 }), res.write('x'.repeat(1000)), setTimeout(() => res.destroy(), 20);
  if (piece) {
    if ((refused[path] ||= 0) < (REFUSES[path] || 0)) return refused[path]++, res.writeHead(403), res.end();
    const body = readFileSync(join(hls, piece[1]));
    res.writeHead(200, { 'Content-Type': /m3u8$/.test(path) ? 'application/vnd.apple.mpegurl' : 'video/mp2t', 'Content-Length': body.length });
    if (!SLOW_PIECE.test(path)) return res.end(body);
    const step = Math.ceil(body.length / 12);
    for (let i = 0; i < 12; i++) setTimeout(() => res.write(body.subarray(i * step, (i + 1) * step)), i * 250);
    return setTimeout(() => res.end(), 12 * 250);
  }
  const f = FILES[path];
  if (!f) return res.writeHead(404), res.end();
  const [data, type] = f;
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  const start = m ? Number(m[1]) : 0;
  const end = m && m[2] ? Number(m[2]) : data.length - 1;
  res.writeHead(m ? 206 : 200, {
    'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
    ...(m ? { 'Content-Range': `bytes ${start}-${end}/${data.length}` } : {}),
    ...(/zip|bin/.test(path) ? { 'Content-Disposition': `attachment; filename="${path.slice(1)}"` } : {}),
  });
  if (req.method === 'HEAD') return res.end();
  // Só o zip (pausar/retomar) e o clipe pedido pela página de dois vídeos (andamento) vão devagar.
  const slow = path === '/pacote-teste.zip' || (path === '/h264.mp4' && !/Edg/.test(req.headers['user-agent'] || '') && /dois/.test(req.headers.referer || ''));
  if (!slow) return res.end(data.subarray(start, end + 1));
  let pos = start;
  const send = () => {
    if (res.destroyed) return;
    if (pos > end) return res.end();
    res.write(data.subarray(pos, Math.min(pos + 32768, end + 1)));
    pos += 32768;
    setTimeout(send, 40);
  };
  send();
});
const fake = randomBytes(2 * 1024 * 1024);
const feed = createServer((req, res) => {
  if (/latest\.yml/.test(req.url)) {
    return res.end(`version: 9.9.9\nfiles:\n  - url: YTA-Setup-9.9.9.exe\n    sha512: ${sha(fake, 'base64')}\n    size: ${fake.length}\npath: YTA-Setup-9.9.9.exe\nsha512: ${sha(fake, 'base64')}\nreleaseDate: '2026-12-20T00:00:00.000Z'\nreleaseNotes: |-\n  - Novidade de teste.\n`);
  }
  if (/YTA-Setup-9\.9\.9\.exe$/.test(req.url)) return res.writeHead(200, { 'Content-Length': fake.length }), res.end(fake);
  res.writeHead(404);
  res.end();
});
await Promise.all([new Promise((r) => web.listen(8899, '127.0.0.2', r)), new Promise((r) => feed.listen(8897, '127.0.0.1', r))]);
const base = 'http://127.0.0.2:8899';

/* ---------- apoio: CDP ---------- */
async function connect(port, match, ms = 40000) {
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(match), ms, 200);
  if (!target) throw new Error(`alvo não apareceu na porta ${port}`);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => (ws.addEventListener('open', r), ws.addEventListener('error', j)));
  let id = 0;
  const pending = new Map();
  const w = { errors: [] };
  ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    if (pending.has(msg.id)) pending.get(msg.id)(msg.result), pending.delete(msg.id);
    else if (msg.method === 'Runtime.exceptionThrown') w.errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
  });
  w.cdp = (method, params = {}, limit = 15000) =>
    Promise.race([new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })); }), sleep(limit).then(() => null)]);
  w.ev = async (expression, limit) => (await w.cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, limit))?.result?.value;
  w.text = async () => ((await w.ev('document.body.innerText')) || '').replace(/\s*\n+\s*/g, ' | ');
  w.has = (re, limit) => until(async () => { const t = await w.text(); return re.test(t) && t; }, limit);
  w.click = (t) => w.ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === ${JSON.stringify(t)} || x.getAttribute('aria-label') === ${JSON.stringify(t)}); b?.click(); return Boolean(b); })()`);
  w.shot = async (name, theme) => {
    if (theme) await w.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] }); // sem animação: o tema troca na hora
    // Transições em curso terminam (a barra chegando a 100%: "menos movimento" não corta uma que já
    // começou) e mais dois quadros, para a captura sair redesenhada no tema novo. 1 s no máximo.
    await w.ev(`new Promise((r) => {
      const done = () => requestAnimationFrame(() => requestAnimationFrame(() => r(1)));
      Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished)).then(done, done);
      setTimeout(() => r(1), 1000);
    })`);
    const s = await w.cdp('Page.captureScreenshot', { format: 'png' });
    if (s) writeFileSync(join(out, `${name}.png`), Buffer.from(s.data, 'base64'));
  };
  await w.cdp('Runtime.enable');
  return w;
}
// Janela encoberta: sem isto o Chromium para de desenhar e atrasa os timers dela.
const UNTHROTTLED = ['--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'];
function startApp(name, port, env = {}, { prepare, inspect, preload } = {}) {
  const data = join(T, name);
  mkdirSync(join(data, 'bin'), { recursive: true });
  // TEMP próprio: a pasta de trabalho do app (%TEMP%\yta) e a limpeza dela não encostam na do usuário.
  const temp = join(T, `${name}-temp`);
  mkdirSync(temp);
  // Com o YTA instalado, aproveita o yt-dlp dele; sem, o app de teste baixa o seu.
  const ytdlp = `${REAL}\\Roaming\\yta\\bin\\yt-dlp.exe`;
  if (existsSync(ytdlp)) {
    copyFileSync(ytdlp, join(data, 'bin', 'yt-dlp.exe'));
    writeFileSync(join(data, 'bin', 'last-update-check'), new Date().toISOString());
  }
  const downloads = join(T, `${name}-downloads`);
  mkdirSync(downloads);
  prepare?.({ data, downloads, work: join(temp, 'yta') });
  const p = spawn(electron, [...(inspect ? [`--inspect=${inspect}`] : []), ...(preload ? ['-r', preload] : []), repo, `--remote-debugging-port=${port}`, ...UNTHROTTLED], { stdio: 'ignore', env: { ...process.env, TEMP: temp, TMP: temp, YTA_TEST_USERDATA: data, YTA_TEST_DOWNLOADS: downloads, ...env } });
  procs.push(p);
  return { p, data, downloads, work: join(temp, 'yta') };
}
const mainPage = (t) => t.type === 'page' && t.url.endsWith('index.html');
/**
 * O YouTube às vezes recusa a rede inteira sem login ("confirm you're not a bot"), e aí o teste não diz nada
 * sobre o app. Quem confere é o yt-dlp sozinho, fora dele: só com essa recusa entra o vídeo local, com aviso.
 */
function youtubeOrLocal({ data }) {
  const real = { name: 'YouTube', url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', title: 'Me at the zoo', cover: true };
  const ytdlp = join(data, 'bin', 'yt-dlp.exe');
  if (!existsSync(ytdlp)) return real;
  return new Promise((done) => execFile(ytdlp, ['--simulate', '--no-playlist', real.url], { windowsHide: true, timeout: 30000 }, (_e, _o, err) => {
    if (!/not a bot/.test(err)) return done(real);
    console.log('aviso  o YouTube recusa esta rede sem login, mesmo fora do app: um vídeo local entra no lugar dele');
    done({ name: 'vídeo local', url: `${base}/separado.mpd`, title: 'separado', cover: false });
  }));
}

/* ---------- janela ---------- */
async function testWindow(app, A, yt) {
  const type = (v) => app.ev(`(() => { const el = document.getElementById('link'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.focus(); return true; })()`);
  const paste = (v) => app.ev(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(v)}); document.getElementById('link').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
  await type(yt.url);
  check(await app.has(new RegExp(`${yt.title}.*sem conversão · ~\\d+`), 40000), `janela: prévia com título e tamanho (${yt.name})`);
  await app.ev(`[...document.querySelectorAll('button[aria-haspopup=menu]')].find((b) => b.innerText.includes('Vídeo'))?.click(); 1`);
  const role = await until(() => app.ev(`document.activeElement?.getAttribute('role')?.startsWith('menuitem') && document.querySelector('[role=menu]').innerText.replace(/\\n+/g, ' ')`), 5000);
  check(/Melhor 240p/.test(role || ''), `janela: menu de resolução com foco (${role})`);
  await app.ev(`[...document.querySelectorAll('[role=menuitemradio]')].find((b) => /^Melhor/.test(b.innerText))?.click(); 1`);
  const stops = await until(async () => /na melhor|240p/.test(await app.text()) && app.ev(`[...document.querySelectorAll('[role=radiogroup][aria-label=Formato] [role=radio]')].map((b) => b.tabIndex).join()`), 4000);
  check(stops === '0,-1,-1', `janela: com "Vídeo" escolhido, o Tab ainda alcança M4A/Opus/MP3 (${stops})`);
  await app.click('M4A');
  await app.ev(`document.getElementById('link').select(); 1`);
  await paste(`https://youtu.be/aaaaaaaaaaa\nhttps://www.youtube.com/watch?v=bbbbbbbbbbb`);
  check(await app.has(/2 links colados/, 5000), 'janela: colar por cima troca por vários links');
  await app.click('Limpar');

  await type(`${base}/pacote-teste.zip`);
  check(await app.has(/pacote-teste\.zip.*36,0 MB.*até 8 conexões/, 15000), 'janela: prévia de arquivo');
  await app.click('Baixar');
  check(await app.has(/Agora.*pacote-teste\.zip.*\d+%.*[2-8] conexões/i, 20000), 'janela: baixando em várias conexões');
  await app.ev(`document.querySelector('li [aria-label="Pausar"]')?.click(); 1`);
  check(await app.has(/Pausado · .* de 36,0 MB · continua de onde parou/, 10000), 'janela: pausar guarda o que veio');
  await app.shot('janela-dark', 'dark');
  await app.shot('janela-light', 'light');
  // Pausado, aparece na pasta outro arquivo com o mesmo nome (salvo por outro programa): os dois ficam.
  const mine = join(A.downloads, 'pacote-teste.zip');
  writeFileSync(mine, 'arquivo do usuário');
  await app.click('Retomar');
  check(await app.has(/Hoje.*pacote-teste[^|]*\.zip.*Arquivo · 36,0 MB/i, 60000), 'janela: terminou e foi para "Hoje"');
  check(readFileSync(mine, 'utf8') === 'arquivo do usuário', 'janela: não sobrescreve um arquivo que apareceu durante a pausa');
  const f = join(A.downloads, 'pacote-teste (2).zip');
  check(existsSync(f) && sha(readFileSync(f)) === sha(zip), 'janela: arquivo íntegro depois de pausar e retomar (SHA-256)');
  await app.click('Buscar nos baixados');
  await until(() => app.ev(`Boolean(document.getElementById('busca'))`), 3000);
  await app.ev(`(() => { const el = document.getElementById('busca'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'nada-disso'); el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  check(await app.has(/Nada encontrado/, 4000), 'janela: busca filtra');
  await app.click('Fechar busca');
  await testSettings(app);
  const hist = await until(() => { const h = JSON.parse(readFileSync(join(A.data, 'history.json'), 'utf8')); return h.some((e) => /^pacote-teste.*\.zip$/.test(e.title)) && h; }, 6000);
  check(hist, 'janela: histórico gravado em disco');
}

/* ---------- Ajustes: página inteira; clicar na linha aciona o controle; Ctrl+, / Esc / Voltar ---------- */
async function testSettings(app) {
  const open = () => app.ev(`Boolean(document.querySelector('[data-ajustes]'))`);
  const key = async (k, code, vk, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) await app.cdp('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, modifiers });
  };
  const pref = (k) => app.ev(`window.yta.appPrefs().then((p) => String(p.${k}))`);
  // Centro do título ou da chave de uma linha (clique de mouse de verdade, pelo CDP).
  const at = (title, part) =>
    app.ev(`(() => { const l = [...document.querySelectorAll('[data-ajustes] label')].find((x) => x.innerText.startsWith(${JSON.stringify(title)})); const el = l && l.querySelector(${JSON.stringify(part === 'chave' ? '[role=switch]' : 'span span')}); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const click = async (p) => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await app.cdp('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }) });
  };
  /** A preferência chega em `want` e fica lá (um clique que acionasse duas vezes voltaria). */
  const settles = async (k, want) => (await until(async () => (await pref(k)) === want, 3000)) && (await sleep(300), (await pref(k)) === want);

  await app.click('Ajustes');
  check(await app.has(/Pastas.*Formato.*Contas.*Navegador.*Sistema/i, 5000), 'ajustes: abrem pelo botão');
  check(await app.ev(`(() => { const p = document.querySelector('[data-ajustes]'); return p.scrollHeight <= p.clientHeight; })()`), 'ajustes: cabem em 720×720 sem rolar');
  check(await app.has(/Extensão[ |]+Conectada/, 4000), 'ajustes: extensão com o estado lido ao abrir');
  await app.shot('ajustes-dark', 'dark');
  await app.shot('ajustes-light', 'light');

  const was = await pref('showProgress');
  const flip = was === 'true' ? 'false' : 'true';
  await click(await at('Mostrar janela de andamento', 'título'));
  check(await settles('showProgress', flip), 'ajustes: clicar no título da linha liga/desliga');
  await click(await at('Mostrar janela de andamento', 'chave'));
  check(await settles('showProgress', was), 'ajustes: clicar na chave liga/desliga uma vez só');

  await click(await at('Acelerar downloads', 'chave'));
  const blocked = await until(async () => (await pref('capture')) === 'false' && app.ev(`[...document.querySelectorAll('[data-ajustes] label')].find((x) => x.innerText.startsWith('Perguntar onde salvar')).querySelector('[role=switch]').disabled`), 3000);
  await click(await at('Perguntar onde salvar', 'título'));
  check(blocked && (await settles('askSave', 'true')), 'ajustes: sem acelerar, "Perguntar onde salvar" fica travado');
  await click(await at('Acelerar downloads', 'título'));
  check(await settles('capture', 'true'), 'ajustes: acelerar religado');

  await key(',', 'Comma', 188, 2);
  check((await until(async () => !(await open()), 3000)) && (await app.ev(`document.activeElement?.getAttribute('aria-label') === 'Ajustes'`)), 'ajustes: Ctrl+, fecha e o foco volta ao botão');
  await key(',', 'Comma', 188, 2);
  check(await until(open, 3000), 'ajustes: Ctrl+, abre');
  await key('Escape', 'Escape', 27);
  check(await until(async () => !(await open()), 3000), 'ajustes: Esc volta para a lista');
  await app.click('Ajustes');
  await until(open, 3000);
  await app.click('Voltar');
  check(await until(async () => !(await open()), 3000), 'ajustes: Voltar fecha');
}

/* ---------- conversões pelo caminho real (run-job), até 3 ao mesmo tempo como no app ---------- */
async function testConversions(app, A, yt) {
  const cases = [
    ['M4A', `${base}/h264.html`, { format: 'm4a' }, { audio: 'aac' }],
    ['Opus', `${base}/h264.html`, { format: 'opus' }, { audio: 'opus' }],
    ['MP3', `${base}/h264.html`, { format: 'mp3', bitrate: 192 }, { audio: 'mp3' }],
    ['vídeo copiado', `${base}/h264.html`, { format: 'video' }, { video: 'h264', audio: 'aac' }],
    ['VP9 → H.264 (WhatsApp)', `${base}/vp9.html`, { format: 'video', compat: true }, { video: 'h264', audio: 'aac' }],
    [`${yt.name}: junta vídeo e áudio`, yt.url, { format: 'video' }, { video: 'h264', audio: 'aac' }],
    // O de cima parte da consulta da prévia (testWindow); este, com outro endereço, faz a sua.
    [`${yt.name}: M4A${yt.cover ? ' com capa' : ''}`, `${yt.url}${yt.cover ? '&' : '?'}direto`, { format: 'm4a' }, { audio: 'aac', cover: yt.cover }],
    // 8 pedaços de 25 quadros. Um buraco no vídeo nunca pode passar por "Concluído".
    ['pedaço recusado que volta: inteiro', `${base}/hls/instavel/v.m3u8`, { format: 'video' }, { video: 'h264', frames: 200, missing: undefined }],
    ['pedaço que nunca vem: salva e avisa', `${base}/hls/falta/v.m3u8`, { format: 'video' }, { video: 'h264', frames: 175, missing: 1 }],
    ['quase nada vem: falha', `${base}/hls/quebrado/v.m3u8`, { format: 'video' }, { error: /não entregou o vídeo inteiro/ }],
    ['conexão que sempre cai num pedaço: salva e avisa', `${base}/hls/cai/v.m3u8`, { format: 'video' }, { video: 'h264', frames: 175, missing: 1 }],
  ];
  const run = async ([name, url, opt, want], i) => {
    const id = 9000 + i;
    const folder = join(A.downloads, `c${i}`);
    mkdirSync(folder);
    const req = { id, uid: `teste-conv-${id}`, key: `teste:${id}`, url, folder, bitrate: 256, maxHeight: null, compat: false, title: null, ...opt };
    const r = JSON.parse((await app.ev(`(async () => JSON.stringify(await window.yta.run(${JSON.stringify(req)})))()`, 120000)) || '{"error":"sem resposta"}');
    const made = readdirSync(folder)[0];
    if (want.error) return check(!r.ok && want.error.test(r.error || '') && !made, `conversão ${name}: ${r.ok ? `deu "Concluído" (${made})` : r.error}`);
    if (!r.ok || !made) return check(false, `conversão ${name}: ${r.error || 'sem arquivo'}`);
    const info = await inspect(join(folder, made), want.frames ? ['-map', '0:v:0', '-f', 'null', '-'] : []);
    const got = { video: /Video: (\w+)/.exec(info)?.[1], audio: /Audio: (\w+)/.exec(info)?.[1], cover: /attached pic/.test(info), frames: Number([...info.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1]) || 0, missing: r.missing };
    check(Object.entries(want).every(([k, v]) => got[k] === v), `conversão ${name}: ${made} → ${[got.video, got.audio].filter(Boolean).join(' + ')}${got.cover ? ' (capa)' : ''}${want.frames ? ` (${got.frames} de 200 quadros, faltando: ${got.missing ?? 'nada'})` : ''}`);
  };
  const queue = cases.map((c, i) => [c, i]);
  await Promise.all([0, 1, 2].map(async () => { for (let q; (q = queue.shift()); ) await run(...q); }));
  check(await app.has(/Faltou 1 pedaço · /, 5000), 'lista: avisa que o vídeo saiu sem um pedaço');
}

/** O que a prévia consultou serve ao download, que começa sem pedir a página de novo; vencido, ele consulta. */
async function testReady(app, A) {
  const cases = [
    ['/h264.html?pronta', 'm4a', 'Clipe H264 (1).m4a', 1, 'M4A parte da consulta da prévia'],
    ['/dois.html?pronta', 'video', 'Clipes do teste (1).mp4, Clipes do teste (2).mp4', 1, 'página com dois vídeos: os dois, da mesma consulta'],
    ['/vence.html?pronta', 'video', 'Canção que vence (1).mp4', 2, 'endereço que venceu: consulta de novo sozinho'],
  ];
  await Promise.all(cases.map(async ([path, format, files, times, what], i) => {
    const folder = join(A.downloads, `pronta${i}`);
    mkdirSync(folder);
    const req = { id: 9300 + i, uid: `teste-pronta-${i}`, key: `teste:pronta${i}`, url: `${base}${path}`, folder, format, bitrate: 256, maxHeight: null, compat: false, title: null };
    const r = JSON.parse((await app.ev(`(async () => { const p = await window.yta.probe(${JSON.stringify(req.url)}); return JSON.stringify({ previa: p.ok, ...(await window.yta.run(${JSON.stringify(req)})) }); })()`, 60000)) || '{"error":"sem resposta"}');
    const made = readdirSync(folder).join(', ');
    check(r.previa && r.ok && made === files && requests[path] === times, `consulta pronta: ${what} (${r.error || made}; página pedida ${requests[path]}×)`);
  }));
}

/** Pausar e retomar um vídeo em pedaços: sai inteiro, e o andamento continua de onde estava. */
async function testResume(app, A) {
  const folder = join(A.downloads, 'retomada');
  mkdirSync(folder);
  const req = JSON.stringify({ id: 9100, uid: 'teste-retomada', key: 'teste:9100', url: `${base}/hls/devagar/v.m3u8`, folder, format: 'video', bitrate: 256, maxHeight: null, compat: false, title: null });
  const start = () => app.ev(`window.__p = []; window.__r = window.yta.run(${req}).then(JSON.stringify); 1`);
  const ended = async () => JSON.parse((await app.ev('window.__r', 60000)) || '{}');
  await app.ev(`window.yta.onJobEvent((e) => e.id === 9100 && e.type === 'progress' && e.stage === 'download' && e.percent > 0 && window.__p.push(e.percent)); 1`);
  await start();
  const before = await until(() => app.ev(`window.__p.at(-1) >= 45 && window.__p.at(-1)`), 40000);
  await app.ev(`window.yta.pause(9100)`);
  const paused = (await ended()).cancelled;
  await start();
  const r = await ended();
  const back = await app.ev('window.__p[0]');
  const made = readdirSync(folder)[0];
  const info = made ? await new Promise((res) => execFile(ffmpeg, ['-hide_banner', '-i', join(folder, made), '-map', '0:v:0', '-f', 'null', '-'], (_e, _o, err) => res(String(err)))) : '';
  const frames = Number([...info.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1]) || 0;
  check(paused && r.ok && !r.missing && frames === 200, `retomada: vídeo pausado no meio sai inteiro (${frames} de 200 quadros)`);
  check(before && back >= 45, `retomada: o andamento continua de onde estava (${Math.round(before)}% → ${Math.round(back)}%)`);
}

/** "Limpar o histórico" limpa a lista na hora, não só ao reiniciar; o que está na fila e os arquivos ficam. */
async function testClear(app, A) {
  const add = async (path) => {
    await app.ev(`(() => { const el = document.getElementById('link'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(base + path)}); el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await until(async () => !(await app.ev(`[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Baixar')?.disabled ?? true`)), 5000);
    await app.click('Baixar');
  };
  await add('/sumiu.zip');
  await app.has(/sumiu\.zip.*(não existe|Falhou)/, 10000);
  await add('/pacote-teste.zip?fica');
  await until(() => app.ev(`(() => { const b = document.querySelector('li [aria-label="Pausar"]'); b?.click(); return Boolean(b); })()`), 15000);
  const full = await app.has(/Agora.*Pausado.*Hoje.*pacote-teste/i, 10000);
  await app.click('Mais ações da lista');
  await until(() => app.click('Limpar o histórico…'), 3000);
  await until(() => app.click('Limpar histórico'), 3000);
  const left = await until(async () => { const t = await app.text(); return !/Hoje|sumiu|Faltou/.test(t) && t; }, 5000);
  check(full && /Pausado/.test(left || '') && existsSync(join(A.downloads, 'pacote-teste (2).zip')), `lista: "Limpar histórico" a limpa na hora; o pausado e os arquivos ficam${left ? '' : `: ${(await app.text()).slice(0, 200)}`}`);
  await app.ev(`document.querySelector('li [aria-label="Tirar da fila"]')?.click(); 1`);
}

/* ---------- login: sessão que vale, sessão que o Instagram encerra, entrar de novo ---------- */
async function testLogin() {
  const C = startApp('C', 9618, { YTA_TEST_PORT: '47834', YTA_TEST_VIDEO: `${base}/h264.mp4`, YTA_TEST_COVER: coverFile }, {
    preload: join(repo, 'scripts/test-login.cjs'),
    prepare: ({ data }) => {
      mkdirSync(join(data, 'login-browser'));
      writeFileSync(join(data, 'login.json'), JSON.stringify({ browser: 'Chrome', exe: electron, sites: { youtube: true, instagram: true } }));
    },
  });
  const app = await connect(9618, mainPage);
  // Como o botão da extensão: abre a janela de andamento.
  const add = (id) => until(async () => (await (await fetch('http://127.0.0.1:47834/enqueue', { method: 'POST', headers: { 'X-YTA': '1' }, body: JSON.stringify({ url: `https://www.instagram.com/stories/conta.teste/${id}/`, format: 'video' }) })).json()).ok, 20000);
  const asked = () => { const f = join(C.data, 'pedidos.txt'); const t = existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').join(', ') : ''; rmSync(f, { force: true }); return t; };
  let n = 9200;
  const youtube = async (v, want, what, format = 'video') => {
    asked();
    const r = JSON.parse((await app.ev(`(async () => JSON.stringify(await window.yta.run(${JSON.stringify({ id: ++n, uid: `teste-login-${v}`, key: `teste:${v}`, url: `https://www.youtube.com/watch?v=${v}`, folder: C.downloads, format, bitrate: 256, maxHeight: null, compat: false, title: null })})))()`, 60000)) || '{"error":"sem resposta"}');
    const left = readdirSync(C.work, { recursive: true }).filter((f) => /(cookies|info)-/.test(f));
    const got = asked();
    const info = r.ok ? await inspect(r.file) : '';
    const looks = format === 'video' ? /Video: h264/.test(info) : /96x64.*attached pic/.test(info);
    check(looks && !left.length && got === want, `login: ${what} (${[got, r.error, ...left].filter(Boolean).join('; ')})`);
  };
  const saved = (id) => until(() => readdirSync(C.downloads).find((f) => f === `conta.teste - ${id}.mp4`), 20000);
  const account = async () => {
    await app.click('Ajustes');
    const t = await app.has(/Instagram \| (Conectado|Não conectado)/, 5000);
    await app.click('Voltar');
    return /Instagram \| ([^|]+?) \|/.exec(t || '')?.[1];
  };
  await app.has(/Cole um link/, 15000);

  const progress = (t) => t.url.endsWith('#progress');
  await add(111);
  const first = await connect(9618, progress);
  check((await saved(111)) && (await first.has(/Concluído/, 10000)), 'login: story baixa com o login do YTA');
  const early = asked();
  check(!early, `login: story vai direto com ele, sem a tentativa do yt-dlp que falharia (${early || 'nenhuma'})`);
  await first.click('Fechar');
  await until(async () => !(await (await fetch('http://127.0.0.1:9618/json')).json()).some(progress), 5000);
  await add(222);
  const win = await connect(9618, progress);
  check(await win.has(/O login do Instagram expirou\. Entre de novo\..*Entrar e tentar de novo/, 20000), 'login encerrado pelo Instagram: a janela de andamento diz e oferece entrar');
  await win.shot('andamento-login-dark', 'dark');
  await win.shot('andamento-login-light', 'light');
  check(await app.has(/O login do Instagram expirou\..*Entrar e tentar de novo/, 3000), 'login encerrado: a lista também');
  const now = await account();
  check(now === 'Não conectado', `login encerrado: os Ajustes param de dizer "Conectado" (${now})`);
  await add(333);
  check(await app.has(/(Entrar e tentar de novo.*){2}/, 10000), 'login: sem conta, o próximo story também oferece entrar');
  await win.click('Entrar e tentar de novo');
  check(await win.has(/Entre na conta na janela do \w+ e feche-a ao terminar/, 3000), 'login: com a janela de entrar aberta, o andamento explica o que fazer');
  check((await saved(222)) && (await win.has(/Concluído/, 10000)), 'login: depois de entrar, o story baixa sozinho');
  const opened = join(C.data, 'login-browser', 'paginas.txt');
  const pages = readFileSync(opened, 'utf8');
  check(pages === 'https://www.instagram.com/accounts/login/', `login: "Entrar" abre só o site do item (${pages})`);
  rmSync(opened);
  await app.click('Entrar e tentar de novo');
  check((await saved(333)) && !existsSync(opened), 'login: já conectado, o outro story só tenta de novo, sem pedir login outra vez');
  await youtube('aaaaaaaaaaa', 'aaaaaaaaaaa sem login, aaaaaaaaaaa com login', 'YouTube que pede login baixa com os cookies do YTA, sem visitar o site nem deixá-los no disco');
  await youtube('bbbbbbbbbbb', 'bbbbbbbbbbb com login', 'o YouTube recusou a rede: o próximo vídeo já começa com o login');
  await youtube('velhoooooo1', 'velhoooooo1 com login, visita www.youtube.com, velhoooooo1 com login', 'sessão recusada: o navegador a renova no site e o vídeo baixa');
  await youtube('ccccccccccc', 'ccccccccccc com login', 'M4A do YouTube sai com a maior capa que existe, sem o áudio esperar por ela', 'm4a');
  const later = await account();
  check(later === 'Conectado', `login: os Ajustes voltam a dizer "Conectado" (${later})`);
  check(app.errors.length + win.errors.length === 0, `login: sem erros de script ${app.errors[0] || win.errors[0] || ''}`);
}

/* ---------- atualizador ---------- */
async function testUpdater() {
  // O mesmo app parte com um item pausado há 5 dias (os pedaços são os que "Retomar" usa), uma sobra
  // da mesma idade, o que um yt-dlp encerrado no meio deixou e o arquivo de cookies que existia até a 2.0.8.
  const days5 = new Date(Date.now() - 5 * 86_400_000);
  const B = startApp('B', 9616, { YTA_UPDATE_URL: 'http://127.0.0.1:8897/' }, {
    inspect: 9617,
    prepare: ({ data, downloads, work }) => {
      for (const uid of ['pausado-5-dias', 'sobra-5-dias']) {
        mkdirSync(join(work, uid), { recursive: true });
        writeFileSync(join(work, uid, 'state.json'), '{}');
        utimesSync(join(work, uid), days5, days5);
      }
      mkdirSync(join(work, 'tmp-0a1b2c3d', '_MEI42'), { recursive: true });
      for (const f of [join(data, 'youtube-cookies.txt'), join(work, 'cookies-0a1b.txt'), join(work, 'pausado-5-dias', 'cookies-0a1b.txt'), join(work, 'pausado-5-dias', 'info-0a1b.json')]) writeFileSync(f, 'legível');
      writeFileSync(join(data, 'queue.json'), JSON.stringify([{ uid: 'pausado-5-dias', key: 'file:x', url: `${base}/grande.bin`, folder: downloads, format: 'file', kind: 'file', prefix: '', title: 'pausado.bin', paused: true }]));
    },
  });
  const w = await connect(9616, mainPage);
  const kept = () => readdirSync(B.work, { recursive: true }).sort().join(', ');
  check(await until(() => kept() === ['pausado-5-dias', join('pausado-5-dias', 'state.json')].join(', '), 8000), `partida: apaga as sobras e guarda só os pedaços do item pausado há 5 dias (${kept()})`);
  check(!existsSync(join(B.data, 'youtube-cookies.txt')), 'partida: não deixa cookies do login num arquivo legível');
  const t = await w.has(/Nova versão do YTA.*9\.9\.9/, 60000);
  check(t && /Novidade de teste/.test(t), 'atualizador: detecta, baixa e abre a tela com as notas');
  await w.shot('atualizacao-dark', 'dark');
  await w.shot('atualizacao-light', 'light');
  await w.click('Depois');
  check(await until(async () => !(await w.ev(`Boolean(document.querySelector('[role=dialog]'))`)), 4000), 'atualizador: "Depois" fecha');
  await w.click('Versão 9.9.9 pronta');
  check(await until(() => w.ev(`Boolean(document.querySelector('[role=dialog]'))`), 4000), 'atualizador: o aviso reabre a tela');
  check(w.errors.length === 0, `atualizador: sem erros de script ${w.errors[0] || ''}`);

  // Pelo inspetor do processo principal: com a janela escondida, conferir de novo (a cada 4 h) não repete o aviso.
  const node = await connect(9617, () => true);
  const main = (code, limit) => node.ev(`(async () => { const req = process.getBuiltinModule('node:module').createRequire(${JSON.stringify(join(repo, 'electron', 'main.cjs'))}); const { BrowserWindow } = req('electron'); ${code} })().catch(String)`, limit);
  const again = await main(`
    const bridge = req('./bridge.cjs'); const { autoUpdater } = req('electron-updater');
    let n = 0; bridge.notify = () => n++;
    const win = BrowserWindow.getAllWindows()[0]; win.hide();
    for (let i = 0; i < 2; i++) { const r = await autoUpdater.checkForUpdates(); await r?.downloadPromise; }
    win.showInactive(); return n;`, 30000);
  check(again === 0, `atualizador: conferir de novo não repete o aviso (${again} avisos)`);

  // A janela (dona da fila) cai: ela volta sozinha, com a fila.
  await main(`BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer(); return 1;`, 5000);
  const back = await connect(9616, mainPage, 10000).catch(() => null);
  check(back && (await back.has(/Agora.*pausado\.bin.*Pausado/, 10000)), 'queda da janela: recarrega sozinha e a fila volta');
}

/* ---------- extensão ---------- */
async function testExtension(app, A) {
  const ext = join(T, 'ext');
  cpSync(join(repo, 'extension'), ext, { recursive: true });
  const bg = readFileSync(join(ext, 'background.js'), 'utf8');
  const real3 = 'const PORTS = [47821, 47822, 47823];';
  if (!bg.includes(real3)) throw new Error('PORTS da extensão mudou');
  writeFileSync(join(ext, 'background.js'), bg.replace(real3, 'const PORTS = [47831];')); // só o app A
  const prof = join(T, 'edge');
  const edl = join(T, 'edge-dl');
  mkdirSync(edl);
  mkdirSync(join(prof, 'Default'), { recursive: true });
  writeFileSync(join(prof, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: edl, prompt_for_download: false }, profile: { default_content_setting_values: { automatic_downloads: 1 } } }));
  spawn(edgeExe, [`--user-data-dir=${prof}`, `--load-extension=${ext}`, ...UNTHROTTLED, '--disable-features=DisableLoadExtensionCommandLineSwitch,CalculateNativeWinOcclusion', '--remote-debugging-port=9626', '--no-first-run', '--no-default-browser-check', '--window-size=1000,800', '--window-position=-2600,0', `${base}/dois.html`], { stdio: 'ignore' });
  const tab = await connect(9626, (t) => t.type === 'page' && t.url.includes('/dois.html'));
  const id = 'eehgfpphodgneiebkbdffnjneljodbke';
  check(await until(() => app.ev(`(async () => (await window.yta.appPrefs()).extension.connected)()`), 20000), 'extensão: carregou e o app a vê conectada');
  check(JSON.parse(readFileSync(join(A.data, 'bridge.json'), 'utf8')).extensionSeenAt > 0, 'extensão: o app guarda o último contato (Ajustes: "aguardando o navegador")');
  // Popup numa janela própria (aba de fundo pausaria a página do vídeo).
  const v = await (await fetch('http://127.0.0.1:9626/json/version')).json();
  const bws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise((r) => bws.addEventListener('open', r));
  const openPopup = async () => {
    bws.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url: `chrome-extension://${id}/popup.html`, newWindow: true, background: true, left: -2600, top: 0 } }));
    const page = await connect(9626, (t) => t.url.includes('/popup.html'));
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 300, height: 330, deviceScaleFactor: 1, mobile: false });
    return page;
  };
  let pop = await openPopup();
  const action = () => pop.ev(`(async () => (await chrome.action.getTitle({})) + '[' + (await chrome.action.getBadgeText({})) + ']')()`);

  await tab.cdp('Page.reload');
  await until(() => tab.ev(`document.readyState === 'complete' && Boolean(document.getElementById('v1'))`), 15000);
  const mouse = (type, x, y) => tab.cdp('Input.dispatchMouseEvent', { type, x, y, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }) });
  const click = async ({ x, y }) => { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); };
  const pill = () => tab.ev(`(() => { const h = document.querySelector('yta-overlay'); if (!h || h.style.display === 'none') return null; const at = (s) => { const r = h.shadowRoot.querySelector(s).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }; }; return { text: h.shadowRoot.querySelector('.main').innerText.replace(/\\s+/g, ' ').trim(), main: at('.main'), arrow: at('.arrow'), x: at('.x') }; })()`);
  const hover = async (el) => {
    const c = await tab.ev(`(() => { const r = document.getElementById('${el}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await mouse('mouseMoved', c.x - 9, c.y - 5);
    await sleep(80); // um quadro entre os dois movimentos
    await mouse('mouseMoved', c.x, c.y);
  };
  const shows = (el, ms = 8000) => until(async () => { await hover(el); await sleep(80); return pill(); }, ms);
  /** Some e continua sumida: precisa observar por um intervalo, não há evento que prove a ausência. */
  const staysHidden = async (el) => { for (let i = 0; i < 8; i++) { await hover(el); await sleep(120); if (await pill()) return false; } return true; };

  let p = await shows('v1');
  check(/^Baixar M4A/.test(p?.text || '') && p.x.w > 0, `extensão: pílula no vídeo ("${p?.text}") com ×`);
  await click(p.arrow);
  const menu = await until(() => tab.ev(`(() => { const m = document.querySelector('yta-overlay').shadowRoot.querySelector('.menu'); return !m.hidden && !/Carregando/.test(m.innerText) && m.innerText.replace(/\\n+/g, ' ') })()`), 40000);
  check(/M4A.*Opus.*MP3.*Melhor.*WhatsApp.*Não mostrar em/.test(menu || ''), 'extensão: menu completo');
  await tab.shot('pilula-menu');
  // "Compatível com WhatsApp": a linha inteira liga/desliga (clique no texto, longe da chave).
  const compat = () => tab.ev(`(() => { const b = document.querySelector('yta-overlay').shadowRoot.querySelector('[data-key=compat]'); const r = b.getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2, on: b.getAttribute('aria-checked') }; })()`);
  const c0 = await compat();
  await click(c0);
  const c1 = await compat();
  await click(c1);
  check(c0.on !== c1.on && (await compat()).on === c0.on, 'extensão: "Compatível com WhatsApp" liga e desliga clicando na linha');
  await click(p.arrow);
  await click((await shows('v1')).x);
  check(await staysHidden('v1'), 'extensão: × esconde neste vídeo');
  check(await shows('v2'), 'extensão: o outro vídeo continua com a pílula');
  // Endereço novo, que o app ainda não viu: basta parar o mouse no botão para ele consultar.
  await tab.ev(`history.pushState({}, '', '?mouse'); 1`);
  await sleep(500); // a pílula relê o endereço da página a cada 400 ms
  p = await shows('v2');
  await mouse('mouseMoved', p.main.x, p.main.y);
  const early = await until(() => requests['/dois.html?mouse'], 8000);
  await click(p.main);
  const seen = [];
  const end = await until(async () => { const q = (await pill()) || (await shows('v2', 1000)); if (q && seen.at(-1) !== q.text) seen.push(q.text); return /Salvo|Falhou|fechado/.test(q?.text || '') && q; }, 90000, 100);
  check(/^Salvo/.test(end?.text || ''), `extensão: download pela pílula (${[...new Set(seen.map((s) => s.replace(/\d+%/, 'N%')))].join(' → ')})`);
  check(early && requests['/dois.html?mouse'] === 1, `extensão: com o mouse no botão o app já consulta a página, e o clique aproveita (pedida ${requests['/dois.html?mouse'] || 0}×)`);

  // acelerador: captura → "Baixar arquivo" → andamento → concluído
  const big1 = () => tab.ev(`document.getElementById('big').click(); 1`);
  await big1();
  const ask = await connect(9615, (t) => t.url.endsWith('#ask'), 25000);
  check(await ask.has(/Salvar em.*Baixar/, 8000), 'acelerador: abre "Baixar arquivo"');
  await ask.shot('baixar-arquivo-dark', 'dark');
  await ask.shot('baixar-arquivo-light', 'light');
  await ask.ev(`[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Baixar')?.click(); 1`, 1500);
  const file = join(A.downloads, 'grande.bin');
  check(await until(() => existsSync(file) && sha(readFileSync(file)) === sha(big), 40000), 'acelerador: arquivo íntegro (SHA-256)');
  const prog = await connect(9615, (t) => t.url.endsWith('#progress'), 10000).catch(() => null);
  check(prog && (await prog.has(/Concluído/, 15000)), 'janela de andamento: abre e termina em "Concluído"');
  // 12 MB daqui terminam antes de a janela abrir: mesmo assim ela mostra os números do fim.
  const fim = prog && (await prog.has(/Média \| \d[^|]*\/s \| Tempo \| \d+:\d\d \| Conexões \| \d/, 5000));
  check(fim, `janela de andamento: média, tempo e conexões no fim (${((fim || (await prog?.text())) || '').match(/Tamanho.*?Conexões \| \S+/)?.[0] || 'sem a janela'})`);
  if (prog) await prog.shot('andamento-dark', 'dark'), await prog.shot('andamento-light', 'light');

  // popup e chave geral
  check(await pop.has(/Conectado.*Downloads do navegador/i, 8000), 'popup: conectado');
  check((await pop.ev('Math.ceil(document.body.getBoundingClientRect().height)')) <= 400, 'popup: compacto');
  await pop.ev('tick().then(() => 1)'); // fora da tela, os timers do popup atrasam: atualiza antes de medir e capturar
  // Na altura do conteúdo, como o navegador abre o popup.
  const popH = await pop.ev('Math.ceil(document.body.getBoundingClientRect().height)');
  await pop.cdp('Emulation.setDeviceMetricsOverride', { width: 300, height: popH, deviceScaleFactor: 1, mobile: false });
  await pop.shot('popup-dark', 'dark');
  await pop.shot('popup-light', 'light');
  // Como nos Ajustes: a linha inteira aciona a chave; sem acelerar, "Perguntar onde salvar" trava.
  const setting = async (k) => (await (await fetch('http://127.0.0.1:47831/settings', { headers: { 'X-YTA': '1' } })).json())[k];
  const settles = async (k, want) => Boolean(await until(async () => (await setting(k)) === want, 3000)) && (await sleep(300), (await setting(k)) === want);
  const prow = (key, part) => pop.ev(`(() => { const sw = document.querySelector('.switch[data-key=${key}]'); const el = ${part === 'chave' ? 'sw' : "sw.closest('label').querySelector('.title')"}; const r = el.getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 }; })()`);
  const pclick = async (p) => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await pop.cdp('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }) }); };
  const sp = await setting('showProgress');
  await pclick(await prow('showProgress', 'título'));
  const flipped = await settles('showProgress', !sp);
  await pclick(await prow('showProgress', 'chave'));
  check(flipped && (await settles('showProgress', sp)), 'popup: clicar na linha liga/desliga (e na chave, uma vez só)');
  await pclick(await prow('capture', 'chave'));
  const locked = await until(async () => (await setting('capture')) === false && pop.ev(`document.getElementById('sw-ask').disabled`), 3000);
  await pclick(await prow('capture', 'título'));
  check(locked && (await settles('capture', true)), 'popup: sem acelerar, "Perguntar onde salvar" trava; religado');
  await pop.ev(`document.getElementById('enabled').click(); 1`);
  check(await until(async () => (await action()) === 'YTA · desligado[]', 5000), 'chave geral: ícone apagado');
  check(await staysHidden('v2'), 'chave geral desligada: sem pílula');
  await big1();
  check(await until(() => readdirSync(edl).some((f) => f === 'grande.bin'), 30000), 'chave geral desligada: o navegador baixa sozinho');
  await pop.ev(`document.getElementById('enabled').click(); 1`);
  check(await shows('v2'), 'chave geral religada: a pílula volta');

  // O YTA atualizou: a extensão se recarrega. Na página que já estava aberta o botão tem de seguir funcionando.
  const popErrors = pop.errors.length;
  await tab.ev(`history.pushState({}, '', '?outro-video'); 1`); // o "Salvo" de antes não conta: tem de baixar
  await pop.ev(`setTimeout(() => chrome.runtime.reload(), 50); 1`);
  await until(async () => !(await (await fetch('http://127.0.0.1:9626/json')).json()).some((t) => t.url.includes('/popup.html')), 8000);
  const works = await until(async () => {
    const q = await shows('v2', 1500);
    if (!q) return null;
    if (/^Baixar/.test(q.text)) await click(q.main);
    return /^(Salvo|Na fila|Buscando|Baixando|Finalizando|Convertendo)/.test(q.text) && q.text;
  }, 25000, 400);
  check(works, `extensão recarregada: o botão da página já aberta continua funcionando (${works || (await pill())?.text || 'sem botão'})`);
  pop = await openPopup();

  // app fechado: ponto no ícone
  await new Promise((r) => execFile('taskkill', ['/PID', String(A.p.pid), '/T', '/F'], r));
  check(await until(async () => (await action()) === 'YTA · o app está fechado[ ]', 15000), 'app fechado: ponto no ícone');
  check(await pop.has(/YTA fechado/, 5000), 'app fechado: popup avisa');
  check(tab.errors.length + pop.errors.length + popErrors === 0, `extensão: sem erros de script ${tab.errors[0] || pop.errors[0] || ''}`);
}

/* ---------- roteiro ---------- */
try {
  const A = startApp('A', 9615);
  const [yt, app] = await Promise.all([youtubeOrLocal(A), connect(9615, mainPage)]);
  const ping = await until(async () => (await fetch('http://127.0.0.1:47831/ping', { headers: { 'X-YTA': '1' } })).json(), 20000);
  if (ping?.app !== 'YTA') throw new Error('o YTA de teste não respondeu na 47831: parado para não falar com o do usuário');
  await app.has(/Cole um link/, 15000);
  const guard = (name, p) => p.catch((e) => check(false, `${name}: ${e.message}`));
  await Promise.all([guard('janela', testWindow(app, A, yt)), guard('conversões', testConversions(app, A, yt)), guard('consulta pronta', testReady(app, A)), guard('retomada', testResume(app, A)), guard('login', testLogin()), guard('atualizador', testUpdater())]);
  await guard('limpar', testClear(app, A));
  check(app.errors.length === 0, `janela: sem erros de script ${app.errors[0] || ''}`);
  // Cada yt-dlp se descompacta (31 MB) no TEMP: pausado ou cancelado, ele não limpa. Só o que espera aberto pode ter a sua.
  const litter = () => [...readdirSync(join(A.work, '..')).filter((f) => /^_MEI/.test(f)), ...readdirSync(A.work).filter((f) => /^tmp-/.test(f)).slice(1)];
  check(await until(() => !litter().length, 6000), `sobras: nenhum yt-dlp deixa a sua pasta temporária (${litter().join(', ') || 'nada'})`);
  await guard('extensão', testExtension(app, A));
} catch (e) {
  check(false, e.stack);
} finally {
  try {
    const v = await (await fetch('http://127.0.0.1:9626/json/version')).json();
    const ws = new WebSocket(v.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r));
    ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    await until(async () => !(await fetch('http://127.0.0.1:9626/json').then(() => true, () => false)), 8000);
  } catch {}
  await Promise.all(procs.map((p) => new Promise((r) => execFile('taskkill', ['/PID', String(p.pid), '/T', '/F'], r))));
  web.closeAllConnections(); web.close(); feed.closeAllConnections(); feed.close();
  const after = real();
  for (const k of Object.keys(before)) check(before[k] === after[k], `seu YTA intocado: ${k}`);
  rmSync(join(process.env.LOCALAPPDATA, 'yta-updater-test'), { recursive: true, force: true });
  try { rmSync(T, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { console.log('aviso: ficou', T); }
  console.log(failures ? `HOUVE ${failures} FALHA(S)` : 'TUDO OK');
  process.exit(failures ? 1 : 0);
}
