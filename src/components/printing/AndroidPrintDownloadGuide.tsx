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
        <li>No aviso do Chrome, toque em <strong className="text-koma-foreground">Abrir</strong>. Se o aviso sumir, abra <strong className="text-koma-foreground">Downloads do Chrome</strong> (ou Transferências) e toque no arquivo.</li>
        <li>Se aparecer “Abrir com”, escolha <strong className="text-koma-foreground">Instalador do pacote</strong>. No Android, toque em <strong className="text-koma-foreground">{update ? 'Atualizar' : 'Instalar'}</strong>.</li>
        <li>Volte à impressão e toque em <strong className="text-koma-foreground">{update ? 'Abrir KÔMA Print' : reconnect ? 'Conectar à loja no KÔMA Print' : 'Já instalei · Conectar'}</strong>.</li>
      </ol>
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center font-semibold">O Chrome não abriu o instalador?</summary>
        <p>Se tocar no arquivo não fizer nada, feche e reabra o Chrome. Volte aos Downloads e toque no mesmo APK, sem baixar de novo.</p>
        <p>Se ainda não abrir, toque no APK em <strong className="text-koma-foreground">Meus Arquivos → Downloads</strong> e selecione o Instalador do pacote.</p>
      </details>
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
