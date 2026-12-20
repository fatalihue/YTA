import { useEffect, useId, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import { Button, SegmentedControl, Switch } from './ui.jsx';
import { dayLabel, extensionStatus, timeLabel } from './labels.js';

const api = window.yta;

const MP3_QUALITIES = [
  { value: 128, label: '128' },
  { value: 192, label: '192' },
  { value: 256, label: '256' },
  { value: 320, label: '320' },
];

/** "hoje às 16:20" · "ontem às 22:10" · "em 12 de dez." */
function when(at) {
  const day = dayLabel(at);
  return day === 'Hoje' || day === 'Ontem' ? `${day.toLowerCase()} às ${timeLabel(at)}` : `em ${day}`;
}

/*
 * Ajustes (revisto em dez/2026): página inteira no lugar da lista, numa coluna. Cada seção tem o
 * nome à esquerda e as linhas num cartão; toda linha tem a mesma forma — título (e explicação) à
 * esquerda, estado e controle à direita — e clicar em qualquer parte dela aciona o controle. O
 * título "Ajustes" e o Voltar moram na barra de título. Esc volta; Ctrl+, abre e fecha (App).
 */
export function Settings({
  onClose, inert, prefs, setPrefs, folderAudio, folderVideo, onChooseFolder, bitrate, setBitrate, compat, setCompat,
  login, loggedIn, onLogin, onLogout, update, onUpdate,
}) {
  const pageRef = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const mp3Id = useId();

  // O foco vai para a página (sem anel): o Tab segue dali e as setas já rolam.
  useEffect(() => {
    pageRef.current?.focus();
  }, []);
  // Esc de qualquer lugar (inclusive da barra de título); quem tratou antes (a tela da atualização
  // por cima) marca o evento e a página fica.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const sites = login.sites || {};
  const busyLogin = login.state === 'waiting' || login.state === 'checking';
  const capture = prefs?.capture ?? true;
  const ext = extensionStatus(prefs?.extension);
  const autostart = prefs?.autostart;

  return (
    <div
      ref={pageRef}
      role="region"
      aria-labelledby="ajustes-titulo"
      tabIndex={-1}
      data-focus-anchor
      data-ajustes
      inert={inert}
      className="absolute inset-x-0 bottom-0 top-titlebar z-modal overflow-y-auto bg-bg-base"
    >
      <div className="mx-auto flex max-w-250 flex-col gap-5 px-6 pb-5 pt-4">
        <Section title="Pastas">
          <FolderRow label="Áudio" path={folderAudio} onChange={() => onChooseFolder('audio')} />
          <FolderRow label="Vídeo" path={folderVideo} onChange={() => onChooseFolder('video')} />
          <FolderRow label="Arquivos" path={prefs?.fileFolder} onChange={() => onChooseFolder('file')} />
        </Section>

        <Section title="Formato">
          <Row
            title="Qualidade do MP3"
            titleId={mp3Id}
            value={
              <span className="inline-flex items-center gap-2">
                <SegmentedControl size="sm" labelId={mp3Id} options={MP3_QUALITIES} value={bitrate} onChange={setBitrate} />
                <span className="text-minor text-text-tertiary">kbps</span>
              </span>
            }
          />
          <SwitchRow title="Vídeo compatível com WhatsApp" hint="Converte para H.264 quando preciso" checked={compat} onChange={setCompat} />
        </Section>

        <Section title="Contas" note="Usadas só quando um site pede login">
          <Row title="YouTube" value={<Status on={Boolean(loggedIn && sites.youtube)} text={loggedIn && sites.youtube ? 'Conectado' : 'Não conectado'} />} />
          <Row title="Instagram" value={<Status on={Boolean(loggedIn && sites.instagram)} text={loggedIn && sites.instagram ? 'Conectado' : 'Não conectado'} />} />
          <div className="flex min-h-12 flex-col justify-center px-4 py-1">
            {busyLogin ? (
              <p className="flex items-center gap-1.5 text-minor text-text-secondary" aria-live="polite">
                <Loader2 size={12} aria-hidden className="shrink-0 motion-ok:animate-spin" />
                {login.state === 'waiting'
                  ? `Entre nas contas na janela do ${login.browser || 'navegador'} e feche-a ao terminar.`
                  : 'Verificando o login…'}
              </p>
            ) : (
              <div className="flex items-center gap-1">
                {/* -ml: o texto do botão alinha com os títulos das linhas */}
                <Button variant="ghost" size="sm" className="-ml-2.5" onClick={onLogin}>
                  {loggedIn ? 'Entrar em outro site…' : 'Entrar nas contas…'}
                </Button>
                {loggedIn && (
                  <Button variant="quiet" size="sm" aria-label="Sair de todas as contas" onClick={onLogout}>
                    Sair de todos
                  </Button>
                )}
              </div>
            )}
            {login.error && (
              <p className="pb-1 text-minor text-danger-fg" role="alert">
                {login.error}
              </p>
            )}
          </div>
        </Section>

        <Section title="Navegador" note="Extensão do Chrome ou do Edge">
          <Row
            title="Extensão"
            hint={ext.since ? `Última conexão ${when(ext.since)}` : undefined}
            value={<Status on={ext.on} text={ext.text} />}
          >
            {ext.install && (
              <Button variant="ghost" size="sm" className="-mr-2.5" aria-label="Conectar a extensão do navegador" onClick={() => api.extensionHelp()}>
                Conectar…
              </Button>
            )}
          </Row>
          {/* "Perguntar onde salvar" é a janela dos downloads acelerados: sem acelerar, não vale. */}
          <div>
            <SwitchRow
              title="Acelerar downloads"
              hint="Arquivos de 1 MB ou mais, em até 8 conexões"
              checked={capture}
              onChange={(v) => setPrefs({ capture: v })}
            />
            <SwitchRow
              indent
              title="Perguntar onde salvar"
              checked={prefs?.askSave ?? true}
              disabled={!capture}
              onChange={(v) => setPrefs({ askSave: v })}
            />
          </div>
          <SwitchRow title="Mostrar janela de andamento" checked={prefs?.showProgress ?? true} onChange={(v) => setPrefs({ showProgress: v })} />
        </Section>

        <Section title="Sistema">
          <SwitchRow
            title="Iniciar com o Windows"
            hint={autostart?.available ? 'Abre na bandeja, para a extensão sempre achar o YTA' : 'Só no app instalado'}
            checked={Boolean(autostart?.on)}
            disabled={!autostart?.available}
            onChange={(v) => setPrefs({ autostart: v })}
          />
          <Row title={<span className="tabular-nums">{prefs?.version ? `Versão ${prefs.version}` : 'Versão'}</span>} value={<UpdateStatus update={update} />}>
            {update.state === 'ready' && (
              <Button variant="ghost" size="sm" className="-mr-2.5" onClick={onUpdate}>
                Atualizar…
              </Button>
            )}
          </Row>
        </Section>
      </div>
    </div>
  );
}

/** Nome à esquerda, linhas num cartão à direita (divisórias finas entre elas). */
function Section({ title, note, children }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex gap-x-6">
      <div className="flex w-36 shrink-0 flex-col gap-0.5">
        {/* mt-px: na altura da 1ª linha do cartão, que começa depois da borda de 1 px */}
        <h2 id={id} className="mt-px flex min-h-11 items-center font-semibold">
          {title}
        </h2>
        {note && <p className="text-minor text-text-tertiary">{note}</p>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col divide-y divide-border-subtle overflow-hidden rounded-card border border-border-default bg-bg-card">
        {children}
      </div>
    </section>
  );
}

/**
 * Linha de um cartão: título (e explicação) à esquerda; valor e controle à direita. Com `htmlFor`
 * a linha inteira é o <label> do controle — clicar em qualquer parte dela aciona o controle, que
 * continua sendo a parada de Tab (o anel fica nele, longe da borda do cartão).
 */
function Row({ title, hint, value, children, htmlFor, titleId, hintId, disabled, indent }) {
  const Tag = htmlFor ? 'label' : 'div';
  return (
    <Tag
      htmlFor={htmlFor}
      className={
        `group flex items-center gap-3 pr-4 ${indent ? 'pl-8' : 'pl-4'} ${hint ? 'min-h-15 py-1.5' : 'min-h-11 py-1'} ` +
        (htmlFor && !disabled ? 'select-none hover:bg-wash-hover motion-ok:transition-colors motion-ok:duration-(--motion-fast)' : '')
      }
    >
      <span className={`flex flex-col ${value ? 'shrink-0' : 'min-w-0 flex-1'}`}>
        <span id={titleId} className={disabled ? 'text-text-disabled' : undefined}>
          {title}
        </span>
        {hint && (
          <span id={hintId} className="text-minor text-text-tertiary">
            {hint}
          </span>
        )}
      </span>
      {value && <span className="flex min-w-0 flex-1 justify-end text-text-secondary">{value}</span>}
      {children}
    </Tag>
  );
}

function SwitchRow({ title, hint, checked, onChange, disabled, indent }) {
  const id = useId();
  return (
    <Row htmlFor={id} title={title} hint={hint} titleId={`${id}t`} hintId={hint ? `${id}h` : undefined} disabled={disabled} indent={indent}>
      <Switch id={id} checked={checked} onChange={onChange} labelledBy={`${id}t`} describedBy={hint ? `${id}h` : undefined} disabled={disabled} />
    </Row>
  );
}

function FolderRow({ label, path, onChange }) {
  const id = useId();
  return (
    <Row
      htmlFor={id}
      title={label}
      value={
        // rtl: caminho longo mostra o fim (a pasta), não o começo (C:\Users\…)
        <span id={`${id}p`} dir="rtl" className="min-w-0 truncate font-mono text-minor">
          <bdi>{path || '—'}</bdi>
        </span>
      }
    >
      <Button
        id={id}
        variant="quiet"
        size="sm"
        className="-mr-2.5 group-hover:text-text-primary"
        aria-label={`Alterar a pasta de ${label.toLowerCase()}`}
        aria-describedby={`${id}p`}
        onClick={onChange}
      >
        Alterar…
      </Button>
    </Row>
  );
}

/** Ponto + palavra: o estado nunca só na cor. */
function Status({ on, text }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${on ? 'bg-success-fg' : 'bg-text-tertiary'}`} />
      <span className={`truncate ${on ? 'text-text-primary' : 'text-text-secondary'}`}>{text}</span>
    </span>
  );
}

/** "Em dia" só depois de o atualizador conferir; sem conferir (sem internet, desenvolvimento), não afirma. */
function UpdateStatus({ update }) {
  if (update.state === 'ready') return <span>Versão {update.version} pronta</span>;
  if (update.state === 'downloading')
    return (
      <span className="tabular-nums">
        Baixando a {update.version}… {Math.floor(update.percent || 0)}%
      </span>
    );
  if (update.checkedAt) return <Status on text="Em dia" />;
  return <span className="text-text-tertiary">Atualiza sozinho</span>;
}
