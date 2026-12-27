// Serviço de fundo da extensão: é o único que conversa com o YTA (servidor em 127.0.0.1).
// O script das páginas pede por mensagem; assim o cabeçalho X-YTA e a origem chrome-extension://
// (as duas travas do servidor) vêm sempre daqui.

const PORTS = [47821, 47822, 47823]; // mesma ordem que o app tenta
let port = null;

/* ---------- Chave geral e o aviso no ícone ----------
 * Desligada (popup), a extensão não faz nada: sem botão nos vídeos (o script da página lê a mesma
 * chave), sem captura de downloads e sem clique direito; o ícone fica apagado. Ligada com o YTA
 * fechado, um ponto discreto no ícone avisa (atualizado a cada conversa com o app e pelo ping de
 * cada minuto). */
let enabled = true;
let appOnline = null; // null: ainda não se sabe
// O serviço de fundo dorme e acorda: o último estado do app fica na sessão (o ponto não pisca).
const ready = Promise.all([chrome.storage.sync.get('enabled'), chrome.storage.session.get('appOnline')]).then(([sync, session]) => {
  enabled = sync.enabled !== false;
  if (appOnline === null && typeof session.appOnline === 'boolean') appOnline = session.appOnline;
});

function updateAction() {
  if (!enabled) {
    chrome.action.setIcon({ path: { 16: 'icons/off-16.png', 32: 'icons/off-32.png' } });
    chrome.action.setBadgeText({ text: '' });
    chrome.action.setTitle({ title: 'YTA · desligado' });
    return;
  }
  chrome.action.setIcon({ path: { 16: 'icons/16.png', 32: 'icons/32.png' } });
  const closed = appOnline === false;
  // Um espaço vira um ponto (o selo vazio): discreto, sem número nem "!".
  chrome.action.setBadgeText({ text: closed ? ' ' : '' });
  if (closed) chrome.action.setBadgeBackgroundColor({ color: '#e8a33d' });
  chrome.action.setTitle({ title: closed ? 'YTA · o app está fechado' : 'YTA' });
}
function setAppOnline(on) {
  if (on === appOnline) return;
  appOnline = on;
  chrome.storage.session.set({ appOnline: on });
  updateAction();
}

/* Clique direito: "Baixar com o YTA" em links, páginas e vídeos (só com a extensão ligada). */
function syncMenus() {
  chrome.contextMenus.removeAll(() => {
    if (!enabled) return;
    chrome.contextMenus.create({ id: 'yta-link', title: 'Baixar com o YTA', contexts: ['link'] });
    chrome.contextMenus.create({ id: 'yta-page', title: 'Baixar esta página com o YTA', contexts: ['page', 'video'] });
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync' || !changes.enabled) return;
  enabled = changes.enabled.newValue !== false;
  updateAction();
  syncMenus();
});
ready.then(updateAction);

/** `limit`: quanto esperar a resposta. Sem teto, um YTA travado segurava o download do navegador. */
async function call(path, { method = 'GET', body, limit = 5000 } = {}) {
  const candidates = port ? [port, ...PORTS.filter((p) => p !== port)] : PORTS;
  let slow = false;
  for (const p of candidates) {
    try {
      const res = await fetch(`http://127.0.0.1:${p}${path}`, {
        method,
        headers: { 'X-YTA': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(limit),
      });
      if (res.status === 403 || res.status === 404) continue; // outra coisa nessa porta
      port = p;
      setAppOnline(true);
      return await res.json();
    } catch (err) {
      slow ||= err.name === 'TimeoutError'; // ocupado; nos outros casos, nada escutando nessa porta
    }
  }
  if (slow) return null; // não respondeu a tempo: não é o mesmo que fechado
  port = null;
  setAppOnline(false);
  return null; // YTA fechado
}

/** Quando o YTA atualiza, ele troca os arquivos desta extensão: recarrega uma vez por versão. */
async function checkVersion(appVersion) {
  const mine = chrome.runtime.getManifest().version;
  if (!appVersion || appVersion === mine) return;
  const { reloadedFor } = await chrome.storage.local.get('reloadedFor');
  if (reloadedFor === appVersion) return; // pasta carregada não é a do YTA: não entra em laço
  await chrome.storage.local.set({ reloadedFor: appVersion });
  chrome.runtime.reload();
}

async function ping() {
  const r = await call('/ping');
  if (r?.app === 'YTA') {
    checkVersion(r.version);
    migrateCapture();
    return { ok: true, version: r.version };
  }
  return { ok: false };
}

/* Até a 1.8 a chave "Acelerar downloads" morava aqui (storage.sync). Na 2.0 ela é do YTA (Ajustes,
 * bandeja e este popup mostram a mesma): quem tinha desligado leva a escolha para o app, uma vez. */
async function migrateCapture() {
  const { capture } = await chrome.storage.sync.get('capture');
  if (capture === undefined) return;
  if (capture === false && !(await call('/settings', { method: 'POST', body: { capture: false } }))) return; // tenta de novo depois
  await chrome.storage.sync.remove('capture');
}

/* ---------- Arquivos de vídeo que cada aba carrega (o truque do IDM) ----------
 * Em sites que o yt-dlp não reconhece, o YTA baixa direto o arquivo que a página tocava. Guardado
 * em storage.session porque o serviço de fundo dorme e perde a memória. */
const KNOWN = /(^|\.)(youtube\.com|youtu\.be|instagram\.com)$/;
const mediaKey = (tabId) => `media:${tabId}`;
// Uma mudança de cada vez: com vários arquivos ao mesmo tempo, cada um regravava a lista que tinha
// lido antes do outro, e sobrava só o último.
let mediaTurn = Promise.resolve();
const changeMedia = (fn) => (mediaTurn = mediaTurn.then(fn).catch(() => {}));

function mediaKind(details) {
  const u = details.url;
  if (/\.m3u8(\?|$)/i.test(u)) return 'hls';
  if (/\.mpd(\?|$)/i.test(u)) return 'dash';
  if (details.type === 'media' && /\.(mp4|webm|m4v|mov)(\?|$)/i.test(u)) return 'file';
  return null;
}

chrome.webRequest.onBeforeRequest.addListener(
  (d) => {
    if (d.tabId < 0) return;
    let host = '';
    try {
      host = new URL(d.initiator || d.documentUrl || d.url).hostname;
    } catch {}
    if (KNOWN.test(host)) return; // YouTube e Instagram o YTA reconhece sozinho
    const kind = mediaKind(d);
    if (!kind) return;
    const key = mediaKey(d.tabId);
    changeMedia(async () => {
      const list = (await chrome.storage.session.get(key))[key] || [];
      if (list.some((m) => m.url === d.url)) return;
      list.push({ url: d.url, kind, frameId: d.frameId, time: Date.now() });
      await chrome.storage.session.set({ [key]: list.slice(-30) });
    });
  },
  { urls: ['http://*/*', 'https://*/*'], types: ['media', 'xmlhttprequest', 'other'] },
);

const forgetMedia = (tabId) => changeMedia(() => chrome.storage.session.remove(mediaKey(tabId)));
chrome.tabs.onRemoved.addListener(forgetMedia);
chrome.tabs.onUpdated.addListener((tabId, info) => {
  // Carregamento novo da página (não a troca de endereço dentro do mesmo site): esquece os arquivos.
  if (info.status === 'loading' && info.url) forgetMedia(tabId);
});

/** O melhor candidato: a 1ª lista HLS do quadro (costuma ser a "master", com todas as qualidades). */
async function pickMedia(tabId, frameId) {
  const key = mediaKey(tabId);
  const list = (await chrome.storage.session.get(key))[key] || [];
  const inFrame = list.filter((m) => m.frameId === frameId);
  const pool = inFrame.length ? inFrame : list;
  return (
    pool.find((m) => m.kind === 'hls' && /master|playlist|index/i.test(m.url)) ||
    pool.find((m) => m.kind === 'hls') ||
    pool.find((m) => m.kind === 'dash') ||
    [...pool].reverse().find((m) => m.kind === 'file') ||
    null
  )?.url || null;
}

/** Completa o pedido com o que só o serviço de fundo sabe: página, título e arquivo detectado. */
async function enrich(request, tab, frameId = 0, frameUrl = null) {
  const page = frameUrl || tab?.url || request.url;
  let host = '';
  try {
    host = new URL(request.url).hostname;
  } catch {}
  if (KNOWN.test(host)) return request;
  return {
    ...request,
    referer: page,
    title: tab?.title || null,
    mediaUrl: tab?.id >= 0 ? await pickMedia(tab.id, frameId) : null,
  };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    switch (msg.type) {
      case 'ping':
        return ping();
      case 'enqueue': {
        const request = sender.tab ? await enrich(msg.request, sender.tab, sender.frameId, sender.url) : msg.request;
        return (await call('/enqueue', { method: 'POST', body: request, limit: 20_000 })) || { ok: false, offline: true };
      }
      case 'status':
        return (await call(`/status?id=${encodeURIComponent(msg.id)}`)) || { phase: 'offline' };
      case 'probe':
        // O navegador encerra o serviço de fundo que espera uma resposta por mais de 30 s.
        return (await call(`/probe?url=${encodeURIComponent(msg.url)}`, { limit: 28_000 })) || { ok: false, offline: true };
      case 'prepare':
        return call('/prepare', { method: 'POST', body: { url: msg.url } });
      case 'reveal':
        return call('/reveal', { method: 'POST', body: { id: msg.id } });
      case 'show':
        return call('/show', { method: 'POST', body: {} });
      // Chaves do acelerador (ficam no app): acelerar, perguntar onde salvar, mostrar andamento.
      case 'settings-get':
        return call('/settings');
      case 'settings-set':
        return call('/settings', { method: 'POST', body: msg.patch });
      // O que está baixando agora (popup).
      case 'items':
        return call('/items');
      default:
        return null;
    }
  })().then(reply);
  return true; // resposta assíncrona
});

/* ---------- Acelerador: downloads do navegador vão para o YTA (como o IDM) ----------
 * O download é segurado no momento em que o navegador escolhe o nome (o arquivo ainda está
 * chegando) e oferecido ao YTA. Se ele assumir (o servidor aceita pedaços e o arquivo tem 1 MB ou
 * mais), o navegador cancela o dele; se recusar, estiver fechado ou demorar, o download segue
 * normal no navegador — nada se perde. Os cookies vão junto porque muitos downloads exigem a
 * sessão do site; só os do próprio arquivo (e do endereço de origem, se for outro). */
const CAPTURE_MIN = 1024 * 1024;

async function cookiesFor(urls) {
  const out = {};
  for (const u of urls) {
    let host;
    try {
      host = new URL(u).hostname;
    } catch {
      continue;
    }
    if (host in out) continue;
    const list = await chrome.cookies.getAll({ url: u }).catch(() => []);
    out[host] = list.map((c) => `${c.name}=${c.value}`).join('; ');
  }
  return out;
}

async function offerToYta(item) {
  await ready;
  if (!enabled) return false; // chave geral desligada: o navegador baixa sozinho
  const url = item.finalUrl || item.url;
  // blob:, data: (gerados pela página) ficam no navegador
  if (!/^https?:/i.test(url) || !/^https?:/i.test(item.url)) return false;
  if (item.byExtensionId || item.incognito) return false;
  const size = item.totalBytes > 0 ? item.totalBytes : item.fileSize;
  if (size > 0 && size < CAPTURE_MIN) return false;
  const { capture } = await chrome.storage.sync.get('capture');
  if (capture === false) {
    await migrateCapture();
    return false; // escolha antiga ainda não levada ao app: respeita
  }
  // A chave mora no YTA: desligada (ou YTA fechado), nem junta os cookies — o navegador segue sozinho.
  if (!(await call('/settings'))?.capture) return false;
  const body = {
    url: item.url, // o original identifica o item (o final costuma ser assinado e temporário)
    finalUrl: item.finalUrl || null,
    referrer: item.referrer || null,
    filename: (item.filename || '').split(/[\\/]/).pop() || null,
    mime: item.mime || null,
    size: size > 0 ? size : null,
    cookies: await cookiesFor([url, item.url]),
    userAgent: navigator.userAgent,
  };
  const r = await call('/capture', { method: 'POST', body, limit: 15_000 });
  return Boolean(r?.ok);
}

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  offerToYta(item)
    .catch(() => false)
    .then(async (taken) => {
      if (!taken) return suggest();
      await chrome.downloads.cancel(item.id).catch(() => {});
      chrome.downloads.erase({ id: item.id }).catch(() => {}); // some da lista de downloads do navegador
    });
  return true; // nome decidido depois (o download espera)
});

/* "Extensão conectada" no YTA quer dizer "falou com o app há pouco": um ping por minuto mantém isso
 * verdadeiro enquanto o navegador está aberto (o serviço de fundo dorme; o alarme o acorda). */
// Criar só se não existe: recriar a cada despertar reiniciaria a contagem (e ele nunca tocaria).
chrome.alarms.get('yta-ping').then((a) => a || chrome.alarms.create('yta-ping', { periodInMinutes: 1 }));
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'yta-ping') ping();
});
chrome.runtime.onStartup.addListener(() => ping());

/* Instalou, ou recarregou porque o YTA atualizou: nas páginas já abertas não há botão, ou há o antigo,
 * sem ligação com a extensão (ficava parado em "Enviando…"). Elas recebem o script de novo e o antigo
 * se retira (content.js). */
async function reachOpenTabs() {
  for (const tab of await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'], discarded: false })) {
    if (/^http:\/\/127\.0\.0\.1[:/]/.test(tab.url)) continue; // como em exclude_matches
    // Falha em páginas que o navegador protege (loja de extensões): ficam sem o botão, como sempre.
    chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content.js'] }).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ping();
  ready.then(syncMenus);
  reachOpenTabs();
});

/* Clique direito, com a última escolha. */
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  await ready;
  if (!enabled) return;
  const url = info.menuItemId === 'yta-link' ? info.linkUrl : info.pageUrl || tab?.url;
  if (!url) return;
  const { choice } = await chrome.storage.sync.get('choice');
  const base = { url, ...(choice || { format: 'm4a' }) };
  // Link: aponta para outra página, então o arquivo que esta aba toca não serve de plano B.
  const request = info.menuItemId === 'yta-link' ? base : await enrich(base, tab, info.frameId || 0, info.frameUrl);
  const r = await call('/enqueue', { method: 'POST', body: request, limit: 20_000 });
  if (!r && tab?.id) {
    // YTA fechado: a página abre o yta:// (o Chrome pergunta uma vez) e tenta de novo. Só o quadro
    // principal: cada player ou anúncio embutido abriria a sua pergunta.
    chrome.tabs.sendMessage(tab.id, { type: 'launch-and-enqueue', request }, { frameId: 0 }).catch(() => {});
  }
});
