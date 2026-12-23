import { useEffect, useState } from 'react';
import { AndroidPrintDownloadGuide, AndroidPrintUpdateWarning } from './AndroidPrintDownloadGuide';
import { API_BASE_URL } from '../../config/api';
import { ANDROID_PRINT_HANDOFF_PATH, PRINT_SETTINGS_PATH, androidPrintIntent, isAndroidPrintClient, readAndroidPrintHandoff } from './androidPrintLinks';
import { androidPrintDownloadUrl, resolveAndroidPrintRelease } from './androidPrintRelease';
import publishedAndroidRelease from './androidPrintPublishedRelease.json';

// Capture before clearing the URL. A reload deliberately requires a new QR.
const validQuery = readAndroidPrintHandoff(window.location.hash, API_BASE_URL);
if (window.location.hash || window.location.search) {
  window.history.replaceState(window.history.state, '', ANDROID_PRINT_HANDOFF_PATH);
}

export default function AndroidPrintHandoffPage() {
  const [download, setDownload] = useState<string | null | undefined>(undefined);
  const [downloadRequested, setDownloadRequested] = useState(false);
  const android = isAndroidPrintClient(navigator);
  useEffect(() => {
    let active = true;
    void resolveAndroidPrintRelease([
      import.meta.env.VITE_KOMA_PRINT_ANDROID_RELEASE_PUBLIC_KEY,
      import.meta.env.VITE_KOMA_PRINT_ANDROID_RELEASE,
      import.meta.env.VITE_KOMA_PRINT_ANDROID_APK_CERT_SHA256,
    ], publishedAndroidRelease).then(value => {
      if (active) setDownload(value ? androidPrintDownloadUrl(value) : null);
    });
    return () => { active = false; };
  }, []);
  return <main className="mx-auto max-w-md space-y-4 px-5 py-8 text-koma-foreground">
    <h1 className="font-display text-2xl font-bold">Conectar impressora</h1>
    {android && validQuery && download ? <>
      <p>Abra o KÔMA Print e confira o nome da loja antes de confirmar.</p>
      <a className="flex min-h-11 items-center justify-center rounded-xl bg-[var(--koma-action-bg)] px-4 font-semibold text-[var(--koma-action-text)]"
        href={androidPrintIntent(window.location.origin, 'pair', validQuery)} rel="noreferrer" referrerPolicy="no-referrer">Abrir KÔMA Print</a>
    </> : <p role="status">{!android
      ? 'Abra este vínculo no Chrome do Android que vai imprimir.'
      : download === undefined ? 'Verificando a versão oficial…'
      : !download ? 'Não foi possível verificar a versão oficial. Volte ao Caixa antes de tentar novamente.'
      : 'O navegador não confirmou a abertura do KÔMA Print. Se o app já está instalado, volte à impressão para conectar. Se ainda não instalou, abra o arquivo baixado no Chrome.'}</p>}
    {android && download && <a className={validQuery ? "inline-flex min-h-11 items-center underline" : "flex min-h-11 items-center justify-center rounded-xl bg-[var(--koma-action-bg)] px-4 font-semibold text-[var(--koma-action-text)]"} href={download} rel="noreferrer" onClick={() => setDownloadRequested(true)}>Baixar KÔMA Print</a>}
    {android && download && (!validQuery || downloadRequested) && <>
      <AndroidPrintDownloadGuide requested={downloadRequested} />
      <AndroidPrintUpdateWarning />
    </>}
    <a className="flex min-h-11 items-center underline" href={PRINT_SETTINGS_PATH}>Voltar à impressão</a>
  </main>;
}
