/** The browser can request an APK download, but cannot confirm its installation. */
export function AndroidPrintDownloadGuide({ requested, update = false, reconnect = false }: {
  requested: boolean;
  update?: boolean;
  reconnect?: boolean;
}) {
  return (
    <div className="space-y-2 text-sm leading-snug text-koma-muted">
      <p role={requested ? 'status' : undefined}>
        {requested ? 'Baixar o arquivo não instala o app.' : 'Já baixou o arquivo? Não precisa baixar de novo.'}
      </p>
      <ol className="m-0 list-decimal space-y-1 pl-5">
        <li>No Chrome, toque em <strong className="text-koma-foreground">Abrir</strong>. Se não abrir, use <strong className="text-koma-foreground">Meus Arquivos → Downloads</strong>.</li>
        <li>Se aparecer “Abrir com”, escolha <strong className="text-koma-foreground">Instalador do pacote</strong>. No Android, toque em <strong className="text-koma-foreground">{update ? 'Atualizar' : 'Instalar'}</strong>.</li>
        <li>Volte à impressão e toque em <strong className="text-koma-foreground">{update ? 'Abrir KÔMA Print' : reconnect ? 'Reinstalei · Vincular novamente' : 'Já instalei · Conectar'}</strong>.</li>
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
