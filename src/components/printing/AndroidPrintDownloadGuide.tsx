/** The browser can request an APK download, but cannot confirm its installation. */
export function AndroidPrintDownloadGuide({ requested, update = false }: {
  requested: boolean;
  update?: boolean;
}) {
  return (
    <div className="space-y-2 text-sm leading-snug text-koma-muted">
      <p role={requested ? 'status' : undefined}>
        {requested ? 'Baixar o arquivo não instala o app.' : 'Já baixou o arquivo? Não precisa baixar de novo.'}
      </p>
      <ol className="m-0 list-decimal space-y-1 pl-5">
        <li>No aviso de download do Chrome, toque em <strong className="text-koma-foreground">Abrir</strong>. Se o aviso fechou, abra o menu do Chrome e toque em <strong className="text-koma-foreground">Downloads</strong>. Escolha o arquivo que acabou de baixar; o nome começa com KOMA-Print-Android.</li>
        <li>Na tela do Android, toque em <strong className="text-koma-foreground">{update ? 'Atualizar' : 'Instalar'}</strong> e aguarde a confirmação do sistema.</li>
        <li>Volte ao Caixa em <strong className="text-koma-foreground">Impressão</strong> e toque em <strong className="text-koma-foreground">{update ? 'Abrir KÔMA Print' : 'Já instalei · Conectar'}</strong>.</li>
      </ol>
    </div>
  );
}

export function AndroidPrintUpdateWarning() {
  return (
    <p className="text-sm leading-snug text-koma-muted">
      Se o Android recusar a instalação, mantenha o aplicativo que já usa. Não desinstale nem volte para uma versão mais antiga; peça ajuda ao KÔMA.
    </p>
  );
}
