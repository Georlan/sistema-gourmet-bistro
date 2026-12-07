import { ActionConfirmationDialog } from './ActionConfirmationDialog';
import React, { Component } from 'react';
import { isChunkLoadError, reloadFreshAppEntry, tryAutoRecoverChunkSkew } from '../../utils/chunkRecovery';

type BoundaryProps = { label: string; children: React.ReactNode };

export class FeatureErrorBoundary extends Component<BoundaryProps, { failed: boolean; chunkFailure: boolean; confirmReload: boolean }> {
  state = { failed: false, chunkFailure: false, confirmReload: false };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, chunkFailure: isChunkLoadError(error) };
  }

  componentDidCatch(error: unknown) {
    tryAutoRecoverChunkSkew(error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alert"
        className="rounded-xl border border-koma-border bg-koma-panel p-5 text-koma-foreground"
      >
        {this.state.confirmReload && <ActionConfirmationDialog title="Recarregar a página?"
          confirmLabel="Recarregar página" cancelLabel="Continuar nesta tela"
          onCancel={() => this.setState({ confirmReload: false })}
          onConfirm={() => { this.setState({ confirmReload: false }); reloadFreshAppEntry(); }}>
          <p>Rascunhos não salvos serão perdidos. Conclua pagamentos em andamento antes de continuar.</p>
        </ActionConfirmationDialog>}
        <p>{this.state.chunkFailure
          ? `Uma atualização do Kôma interrompeu o carregamento de ${this.props.label}. As outras áreas continuam disponíveis.`
          : `Não foi possível abrir ${this.props.label}. As outras áreas continuam disponíveis.`}</p>
        <p className="mt-2">
          Verifique a conexão. Salve ou conclua seus rascunhos antes de recarregar a página.
        </p>
        <button
          type="button"
          onClick={() => this.setState({ confirmReload: true })}
          style={{ minWidth: 44, minHeight: 44 }}
          className="mt-3 rounded-lg border border-koma-border px-4 py-2"
        >
          Recarregar página
        </button>
      </div>
    );
  }
}
