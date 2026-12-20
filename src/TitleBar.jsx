import { forwardRef } from 'react';
import { ArrowLeft, Loader2, SlidersHorizontal } from 'lucide-react';
import { Button, IconButton, Mark } from './ui.jsx';

/**
 * Barra de título do app (a do Windows foi escondida: titleBarStyle "hidden"). A faixa arrasta a
 * janela; à direita ficam os 3 botões do Windows (titleBarOverlay), por isso o recuo pr-caption.
 * Aqui moram a marca (ou, com os Ajustes abertos, Voltar + "Ajustes"), o aviso de atualização e o
 * botão de Ajustes (Ctrl+,), que fica marcado enquanto a página está aberta.
 */
export const TitleBar = forwardRef(function TitleBar({ update, onUpdate, onSettings, onBack, settingsOpen }, settingsRef) {
  return (
    <header className="drag-region flex h-titlebar shrink-0 items-center gap-2 pl-4 pr-caption">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {settingsOpen ? (
          <>
            {/* -ml-2: a seta fica onde estava a marca */}
            <IconButton label="Voltar" tip="Voltar (Esc)" className="no-drag -ml-2" onClick={onBack}>
              <ArrowLeft size={16} aria-hidden />
            </IconButton>
            <h1 id="ajustes-titulo" className="text-body font-semibold">
              Ajustes
            </h1>
          </>
        ) : (
          <>
            <Mark size={22} />
            <span className="text-body font-semibold">YTA</span>
          </>
        )}
      </div>
      <UpdateChip update={update} onOpen={onUpdate} />
      <IconButton
        ref={settingsRef}
        label="Ajustes"
        tip="Ajustes (Ctrl+,)"
        aria-keyshortcuts="Control+Comma"
        aria-expanded={settingsOpen}
        className="no-drag aria-expanded:bg-wash-hover aria-expanded:text-text-primary"
        onClick={onSettings}
      >
        <SlidersHorizontal size={16} aria-hidden />
      </IconButton>
    </header>
  );
});

/** Atualização automática: baixa sozinha (andamento discreto aqui); pronta, reabre a tela dela. */
function UpdateChip({ update, onOpen }) {
  if (update.state === 'downloading')
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-minor text-text-tertiary">
        <Loader2 size={12} className="shrink-0 motion-ok:animate-spin" aria-hidden />
        <span className="truncate tabular-nums">
          Baixando a versão {update.version}… {Math.floor(update.percent || 0)}%
        </span>
      </span>
    );
  if (update.state !== 'ready') return null;
  return (
    <Button size="sm" className="no-drag" onClick={onOpen}>
      Versão {update.version} pronta
    </Button>
  );
}
