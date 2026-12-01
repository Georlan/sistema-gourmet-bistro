import { useEffect, useRef, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { snapshotFetch as fetch } from '../../utils/snapshotFetch';

import { ANDROID_PRINT_PACKAGE, androidPrintDownloadUrl, androidPrintUpdateAvailable, verifyAndroidApk, resolveAndroidPrintRelease, type AndroidRelease } from './androidPrintRelease';
import publishedAndroidRelease from './androidPrintPublishedRelease.json';

const releasePromise = resolveAndroidPrintRelease(
  [
    import.meta.env.VITE_KOMA_PRINT_ANDROID_RELEASE_PUBLIC_KEY,
    import.meta.env.VITE_KOMA_PRINT_ANDROID_RELEASE,
    import.meta.env.VITE_KOMA_PRINT_ANDROID_APK_CERT_SHA256,
  ],
  publishedAndroidRelease,
);

function mobileAgentKey(restaurantId: number) {
  return `koma_print_mobile_agent_id:${restaurantId}`;
}

export function readStoredMobileAgent(restaurantId: number): string | null {
  try {
    return window.localStorage.getItem(mobileAgentKey(restaurantId));
  } catch {
    return null;
  }
}

function androidIntent(action: string, query?: URLSearchParams): string {
  const fallback = new URL('/?view=caixa#koma-print-android-setup', window.location.origin).href;
  return `intent://${action}${query ? '?' + query.toString() : ''}#Intent;scheme=koma-print;package=${ANDROID_PRINT_PACKAGE};S.browser_fallback_url=${encodeURIComponent(fallback)};end`;
}

const actionClass = 'inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold sm:w-auto';
const secondaryClass = `${actionClass} border border-koma-border text-koma-foreground`;
const primaryClass = `${actionClass} bg-[var(--koma-action-bg)] text-[var(--koma-action-text)] hover:brightness-95 disabled:opacity-50`;

export function AndroidPrintSetup({ apiBaseUrl, authHeaders, restaurantId, paired, online, printerReady, onTestPrint, testInProgress, installedVersion }: {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  restaurantId?: number;
  paired: boolean;
  online: boolean;
  printerReady: boolean;
  onTestPrint?: () => void;
  testInProgress?: boolean;
  installedVersion?: string;
}) {
  const [pending, setPending] = useState(false);
  const [link, setLink] = useState('');
  const [linkExpiresAt, setLinkExpiresAt] = useState<number | null>(null);
  const [error, setError] = useState('');
  const inFlight = useRef<AbortController | null>(null);
  const [apkCheck, setApkCheck] = useState('');
  const verifySequence = useRef(0);
  const [release, setRelease] = useState<AndroidRelease | null | undefined>(undefined);
  useEffect(() => {
    let active = true;
    void releasePromise.then(value => { if (active) setRelease(value); });
    return () => { active = false; inFlight.current?.abort(); inFlight.current = null; };
  }, []);
  useEffect(() => {
    if (paired) {
      setLink('');
      setLinkExpiresAt(null);
      setError('');
      return;
    }
    if (linkExpiresAt === null) return;
    const timeout = window.setTimeout(() => {
      setLink('');
      setLinkExpiresAt(null);
      setError('O vínculo temporário expirou. Gere outro para conectar.');
    }, Math.max(0, linkExpiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [linkExpiresAt, paired]);
  const releasePending = release === undefined;
  const temporary = !!release && release.version_code >= 5
    && androidPrintUpdateAvailable(release.version, '1.4.0') === false;
  const update = release ? androidPrintUpdateAvailable(installedVersion, release.version) : null;
  const download = release && update !== false ? androidPrintDownloadUrl(release) : null;
  const legacy = androidPrintUpdateAvailable(installedVersion, '1.4.1') === true;

  async function prepareLink() {
    if (!restaurantId || !temporary || paired || inFlight.current || link) return;
    const request = new AbortController();
    const timeout = window.setTimeout(() => request.abort(), 12_000);
    inFlight.current = request;
    setPending(true);
    setError('');
    try {
      const response = await fetch(`${apiBaseUrl}/api/print-agents/android-pairing`, {
        method: 'POST',
        signal: request.signal,
        headers: authHeaders,
      });
      const data = await response.json().catch(() => null);
      if (inFlight.current !== request) return;
      if (response.status === 401 || response.status === 403) {
        setError('Entre no Caixa com um perfil que pode vincular impressoras e tente novamente.');
        return;
      }
      const validIdentity = /^android-bt-[a-f0-9]{32}$/.test(data?.agent_id ?? '');
      const validCredential = typeof data?.code === 'string' && data.code.length > 40 && data.code.length <= 1500
        && data.expires_in === 300;
      if (!response.ok || data?.restaurante_id !== restaurantId || !validIdentity || !validCredential) {
        setError('O KÔMA não confirmou o vínculo. Confira a loja e a internet antes de tentar novamente.');
        return;
      }
      try {
        // The browser only saves the ID; it counts as paired after a real heartbeat.
        window.localStorage.setItem(mobileAgentKey(restaurantId), data.agent_id);
      } catch { /* private browser still opens the Android app */ }
      const query = new URLSearchParams({ backend: apiBaseUrl, tenant: String(restaurantId), code: data.code });
      setLinkExpiresAt(Date.now() + data.expires_in * 1000);
      setLink(androidIntent('pair', query));
    } catch {
      if (inFlight.current === request) setError('Não foi possível confirmar o vínculo. Confira a internet e tente novamente.');
    } finally {
      window.clearTimeout(timeout);
      if (inFlight.current === request) {
        inFlight.current = null;
        setPending(false);
      }
    }
  }

  const currentStep = !paired || !online ? 1 : !printerReady ? 2 : 3;
  const steps = ['Vincular celular', 'Selecionar impressora', 'Imprimir teste'];
  const hint = link && !paired ? 'Abra o app e confirme o nome da loja.'
    : paired && online && printerReady ? 'Envie um teste curto e confira a via no papel.'
    : paired && online ? 'No app, ligue o Bluetooth, permita Dispositivos próximos e escolha sua térmica.'
    : paired ? 'Ainda não recebemos o sinal do celular. Abra o app e confira a internet.'
    : 'Baixe o app oficial e vincule este celular à loja.';

  return (
    <section id="koma-print-android-setup" aria-label="Configuração de impressão no celular"
      className="space-y-3 border-t border-koma-border px-3.5 py-3 sm:px-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h5 className="text-sm font-semibold text-koma-foreground">KÔMA Print para Android</h5>
          <p className="mt-0.5 text-sm leading-snug text-koma-muted">
            {hint}
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          {download && <a href={download} rel="noreferrer"
            className={paired ? secondaryClass : primaryClass}>{update && !legacy ? 'Baixar atualização Android' : 'Baixar APK oficial'}</a>}
          {printerReady && online && paired && onTestPrint && <button type="button" onClick={onTestPrint}
            disabled={testInProgress} className={primaryClass}>
            {testInProgress ? 'Enviando teste…' : 'Imprimir teste'}
          </button>}
          {(paired || link) ? <a href={paired ? androidIntent('start') : link}
            className={printerReady && online && onTestPrint ? secondaryClass : primaryClass}
            rel="noreferrer" referrerPolicy="no-referrer"><Smartphone size={16} aria-hidden="true" />Abrir KÔMA Print</a>
            : <button type="button" onClick={() => void prepareLink()} disabled={pending || !restaurantId || !temporary}
              className={download ? secondaryClass : primaryClass}>
              <Smartphone size={16} aria-hidden="true" />
              {pending ? 'Preparando vínculo…' : 'Já instalei. Vincular celular'}
            </button>}
        </div>
      </div>
      <ol aria-label="Etapas da impressão Android" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {steps.map((label, index) => (
          <li key={label} aria-current={currentStep === index + 1 ? 'step' : undefined}
            className={currentStep === index + 1 ? 'font-semibold text-koma-foreground' : 'text-koma-muted'}>
            {index + 1}. {label}
            {currentStep > index + 1 && <span className="sr-only"> (concluído)</span>}
          </li>
        ))}
      </ol>
      {!paired && !temporary && <p role="status" className="text-sm text-koma-muted">
        {releasePending ? 'Verificando a versão oficial…' : 'Não foi possível verificar a versão oficial. Recarregue a tela antes de vincular.'}
      </p>}
      {error && <p role="alert" className="text-sm koma-badge-danger rounded-lg px-3 py-2">{error}</p>}
      <details>
        <summary className="cursor-pointer text-sm font-semibold text-koma-muted">Ajuda para instalar e imprimir</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-koma-muted">
          <li>{download ? 'Baixe o APK e abra o arquivo. Se o Android pedir, permita a instalação por esta fonte e confirme. Você pode desativar a permissão depois.' : 'Se você ainda não tem o app, use apenas o APK oficial do KÔMA quando estiver disponível. Não use APK de teste.'}</li>
          <li>Pareie a térmica nas configurações de Bluetooth do Android.</li>
          <li>Volte ao Caixa, vincule o celular, abra o app e permita Dispositivos próximos quando solicitado.</li>
          <li>Escolha a impressora no app e confira o teste no papel.</li>
        </ol>
        {release && download && <div className="mt-2 space-y-1">
          <label className="block text-sm text-koma-muted">
            Conferir integridade do APK
            <input type="file" accept=".apk,application/vnd.android.package-archive" className="mt-1 block max-w-full"
              onChange={event => {
                const file = event.currentTarget.files?.[0];
                if (!file) return;
                const sequence = ++verifySequence.current;
                setApkCheck('Conferindo o arquivo…');
                void verifyAndroidApk(file, release).then(ok => {
                  if (sequence === verifySequence.current) setApkCheck(ok ? 'Arquivo oficial confirmado.' : 'Arquivo diferente do oficial. Não instale.');
                });
              }} />
          </label>
          {apkCheck && <p role="status" className="text-sm text-koma-muted">{apkCheck}</p>}
        </div>}
        {legacy && download && <p className="mt-2 text-sm text-koma-muted">
          O APK oficial pode não substituir uma edição de teste antiga. Não desinstale a versão em uso; fale com o KÔMA antes de trocar.
        </p>}
        {release && <p className="mt-2 text-sm text-koma-muted">Versão oficial: {release.version}. Para atualizar, não desinstale a versão antiga. Se o Android recusar a assinatura, deixe a instalação antiga intacta e procure o KÔMA.</p>}
        <p className="mt-2 text-sm text-koma-muted">Se o app não abrir, volte aqui no Chrome do Android. Se não sair papel, confira se escolheu a térmica correta no app.</p>
      </details>
    </section>
  );
}
