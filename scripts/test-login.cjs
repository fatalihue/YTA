// Preload do app de teste (electron -r): Instagram, YouTube e navegador de login de mentira, para testar o
// login sem conta nenhuma. Repete o que foi medido no Instagram de verdade (dez/2026): sem uma sessão que
// valha, o yt-dlp pede login, a API de item responde 401 e a página apaga o `sessionid` já na primeira
// resposta; e a API sem `Sec-Fetch-Site` devolve a página do site em vez do JSON.
// Story 111: a sessão do perfil vale. Story 222: o Instagram acabou de encerrá-la, e só aceita a que o
// "usuário" cria na janela de login. YouTube: só entrega o vídeo com os cookies da conta; o que começa
// com "velho", só depois que o navegador visita o site e renova a sessão.
// Cada pedido aos sites vai para pedidos.txt: o teste confere que o app não insiste no que já foi recusado.
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

let session = 'antiga'; // o `sessionid` do perfil (null = sem login)
let accepted = 'antiga'; // o que o servidor aceita
let google = 'velha'; // a sessão do YouTube no perfil
let hidden = null; // o navegador escondido aberto
const note = (what) => appendFileSync(join(process.env.YTA_TEST_USERDATA, 'pedidos.txt'), `${what}\n`);

/** O yt-dlp que o app deixa aberto: só se sabe o que ele vai fazer quando as opções chegam pela entrada. */
function waiting(exe, options) {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null });
  let text = '';
  child.stdin.on('data', (c) => (text += c));
  child.stdin.on('end', () => {
    const args = text.split('\n').filter(Boolean).map((l) => l.slice(1, -1).replaceAll(`'"'"'`, "'"));
    const real = childProcess.spawn(exe, args.length ? args : ['--version'], options);
    child.pid = real.pid;
    real.stdout.pipe(child.stdout);
    real.stderr.pipe(child.stderr);
    real.on('exit', (code, signal) => child.emit('exit', (child.exitCode = code), (child.signalCode = signal)));
    real.on('close', (code) => setImmediate(() => child.emit('close', code)));
  });
  return child;
}

const realSpawn = childProcess.spawn;
childProcess.spawn = (exe, args, options) => {
  if (args.includes('--config-locations')) return waiting(exe, options);
  const link = args.findIndex((a) => /^https:\/\/www\.(instagram|youtube)\.com\/\w/.test(a));
  if (/yt-dlp/i.test(exe) && link >= 0) {
    const youtube = args[link].includes('youtube');
    const cookies = args.includes('--cookies') ? readFileSync(args[args.indexOf('--cookies') + 1], 'utf8') : '';
    note(`${args[link].split(/[=/]/).filter(Boolean).at(-1)} ${cookies ? 'com' : 'sem'} login${args.includes('--write-thumbnail') ? ' e a capa' : ''}`);
    if (youtube && (args[link].includes('=velho') ? /LOGIN_INFO\s+nova/ : /LOGIN_INFO/).test(cookies)) return realSpawn(exe, args.with(link, process.env.YTA_TEST_VIDEO), options);
    const why = youtube ? "[youtube] x: Sign in to confirm you're not a bot." : '[instagram:story] You need to log in to access this content.';
    return realSpawn('cmd.exe', ['/d', '/c', `echo ERROR: ${why} 1>&2& exit 1`], options);
  }
  const profile = args.find((a) => a.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
  if (!profile) return realSpawn(exe, args, options);
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
  child.end = () => {
    child.exitCode = 0;
    child.emit('exit', 0);
  };
  if (args.includes('--headless=new')) {
    hidden = child;
    writeFileSync(join(profile, 'DevToolsActivePort'), '1\n/falso');
  } else {
    // A janela de login: o usuário entra na conta e fecha a janela.
    writeFileSync(join(profile, 'paginas.txt'), args.filter((a) => /^https?:/.test(a)).join(' '));
    setTimeout(() => {
      session = accepted;
      child.end();
    }, 2500);
  }
  return child;
};

const cookie = (name, value, domain) => ({ name, value, domain, path: '/', secure: true, expires: Date.now() / 1000 + 86400 });
function answer(method, params) {
  if (method === 'Storage.getCookies') {
    return { cookies: [cookie('LOGIN_INFO', google, '.youtube.com'), ...(session ? [cookie('sessionid', session, '.instagram.com')] : [])] };
  }
  if (method === 'Target.createTarget') {
    note(`visita ${new URL(params.url).hostname}`);
    if (params.url.includes('youtube')) google = 'nova';
    if (params.url.includes('instagram') && session !== accepted) session = null;
    return { targetId: 'aba' };
  }
  if (method === 'Target.attachToTarget') return { sessionId: 'aba' };
  if (method === 'Runtime.evaluate') return { result: { value: null } }; // a página abriu, sem o item
  if (method === 'Browser.close') setTimeout(() => hidden.end());
  return {};
}
globalThis.WebSocket = class extends EventTarget {
  constructor() {
    super();
    setTimeout(() => this.dispatchEvent(new Event('open')));
  }
  send(text) {
    const { id, method, params } = JSON.parse(text);
    const data = JSON.stringify({ id, result: answer(method, params) });
    setTimeout(() => this.dispatchEvent(Object.assign(new Event('message'), { data })));
  }
};

// A capa de um vídeo antigo do YouTube: os tamanhos maiores não existem, e o seguinte é o que serve.
require('electron').net.fetch = async (url) => {
  const size = /\/(\w+)\.jpg$/.exec(url)[1];
  if (size === 'sddefault') return new Response(readFileSync(process.env.YTA_TEST_COVER));
  return size === 'hqdefault' ? new Response('a menor de todas') : new Response(null, { status: 404 });
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const id = /instagram\.com\/api\/v1\/media\/(\d+)\/info/.exec(String(url))?.[1];
  if (!id) return realFetch(url, options);
  if (options.headers['Sec-Fetch-Site'] !== 'same-origin') return new Response('<!DOCTYPE html>', { headers: { 'Content-Type': 'text/html' } });
  if (id === '222') accepted = 'nova';
  if (/sessionid=(\w+)/.exec(options.headers.Cookie)?.[1] !== accepted) {
    return Response.json({ message: 'Please wait a few minutes before you try again.', require_login: true, status: 'fail' }, { status: 401 });
  }
  return Response.json({ status: 'ok', items: [{ pk: id, media_type: 2, user: { username: 'conta.teste' }, video_versions: [{ url: process.env.YTA_TEST_VIDEO }] }] });
};
