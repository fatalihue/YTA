import { useEffect, useRef } from 'react';
import { Button, Mark } from './ui.jsx';

const api = window.yta;

/** Novidades do latest.yml: uma por linha ("- texto" vira um item). */
function noteLines(notes) {
  return String(notes || '')
    .split('\n')
    .map((line) => line.replace(/^\s*[-*•]\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 8);
}

/*
 * Tela da atualização. O app procura sozinho (ao abrir e a cada 4 h) e baixa em segundo plano;
 * quando a versão nova termina de baixar, esta tela aparece com o que mudou e pergunta.
 * "Reiniciar e atualizar" instala na hora (a fila volta e continua de onde parou); "Depois" fecha
 * e a versão instala quando o YTA sair — o aviso na barra de título reabre esta tela.
 */
export function UpdateDialog({ update, busy, onClose }) {
  const panelRef = useRef(null);
  const lines = noteLines(update.notes);

  // Foco no painel (não num botão: um Enter distraído não reinicia o app); devolvido ao fechar.
  useEffect(() => {
    const before = document.activeElement;
    panelRef.current?.focus();
    return () => before?.focus?.();
  }, []);

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const all = [...panelRef.current.querySelectorAll('button:not([disabled])')];
    const first = all[0];
    const last = all.at(-1);
    if (document.activeElement === panelRef.current) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  return (
    <div className="absolute inset-x-0 bottom-0 top-titlebar z-modal flex items-center justify-center p-6">
      <div aria-hidden className="absolute inset-0 bg-scrim-strong" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="atualizacao-titulo"
        aria-describedby="atualizacao-texto"
        tabIndex={-1}
        data-focus-anchor
        onKeyDown={onKeyDown}
        className="relative flex w-98 max-w-full flex-col gap-5 rounded-dialog border border-border-default bg-bg-surface p-6 shadow-dialog"
      >
        <div className="flex items-center gap-3">
          <Mark size={36} />
          <div className="flex min-w-0 flex-col">
            <h2 id="atualizacao-titulo" className="font-display text-subtitle font-semibold">
              Nova versão do YTA
            </h2>
            <p id="atualizacao-texto" className="text-minor text-text-secondary tabular-nums">
              Versão {update.version} pronta · você usa a {update.current}
            </p>
          </div>
        </div>

        {lines.length > 0 && (
          <div className="flex flex-col gap-2">
            <h3 className="label-micro text-text-tertiary">O que mudou</h3>
            <ul className="flex max-h-48 flex-col gap-1.5 overflow-y-auto">
              {lines.map((line, i) => (
                <li key={i} className="flex gap-2.5">
                  <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-text-tertiary" />
                  <span className="min-w-0">{line}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className="text-minor text-text-tertiary">
          {busy
            ? 'Os downloads em andamento continuam de onde pararam quando o YTA reabrir.'
            : 'Deixando para depois, ela instala quando você sair do YTA.'}
        </p>

        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Depois
          </Button>
          <Button variant="primary" onClick={() => api.installUpdate()}>
            Reiniciar e atualizar
          </Button>
        </div>
      </div>
    </div>
  );
}
