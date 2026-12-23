import { useEffect, useRef, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { openCustomerSupport } from '../app/customerSupportEvents';
import { AndroidPrintDownloadGuide, AndroidPrintUpdateWarning } from './AndroidPrintDownloadGuide';
import { androidPrintHandoff, androidPrintIntent, androidPrintResumeIntent } from './androidPrintLinks';
import { snapshotFetch as fetch } from '../../utils/snapshotFetch';

import { androidPrintDownloadUrl, androidPrintUpdateAvailable, verifyAndroidApk, resolveAndroidPrintRelease, type AndroidRelease } from './androidPrintRelease';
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

function pendingMobileAgentKey(restaurantId: number) {
  return `${mobileAgentKey(restaurantId)}:pending`;
}

export function readPendingMobileAgent(restaurantId: number): string | null {
  try {
    const raw = window.localStorage.getItem(pendingMobileAgentKey(restaurantId));
    if (!raw) return null;
    const pending = JSON.parse(raw);
    return pending.expiresAt > Date.now() && /^android-bt-[a-f0-9]{32}$/.test(pending.agentId)
      ? pending.agentId : null;
  } catch { return null; }
}

export function confirmStoredMobileAgent(restaurantId: number, agentId: string) {
  try {
    if (readPendingMobileAgent(restaurantId) !== agentId) return;
    window.localStorage.setItem(mobileAgentKey(restaurantId), agentId);
    window.localStorage.removeItem(pendingMobileAgentKey(restaurantId));
  } catch { /* state is still valid for the current page when storage is unavailable */ }
}

const actionClass = 'inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold sm:w-auto';
const secondaryClass = `${actionClass} border border-koma-border text-koma-foreground`;
const primaryClass = `${actionClass} bg-[var(--koma-action-bg)] text-[var(--koma-action-text)] hover:brightness-95 disabled:opacity-50`;

export function AndroidPrintSetup({ apiBaseUrl, authHeaders, restaurantId, paired, online, printerConfigured, choosePrinter = false, anotherAndroid = false, observedAgents, onTestPrint, testInProgress, installedVersion }: {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  restaurantId?: number;
  paired: boolean;
  online: boolean;
  printerConfigured: boolean;
  choosePrinter?: boolean;
  anotherAndroid?: boolean;
  observedAgents?: ReadonlyArray<{ agent_id: string; online: boolean; last_seen_at: string | null }>;
  onTestPrint?: () => void;
  testInProgress?: boolean;
  installedVersion?: string;
}) {
  const [pending, setPending] = useState(false);
  const [link, setLink] = useState('');
  const [pairingStoreName, setPairingStoreName] = useState('');
  const [pendingAgentId, setPendingAgentId] = useState<string | null>(null);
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
  const liveBinding = paired && online;
  const rememberedOffline = !anotherAndroid && paired && !online;
  const confirmedRemote = Boolean(anotherAndroid && pendingAgentId && observedAgents?.some(agent =>
    agent.agent_id === pendingAgentId && (agent.online || agent.last_seen_at)));
  useEffect(() => {
    if (liveBinding || confirmedRemote) {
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
  }, [linkExpiresAt, liveBinding, confirmedRemote]);
  const releasePending = release === undefined;
  const temporary = !!release && release.version_code >= 5
    && androidPrintUpdateAvailable(release.version, '1.4.0') === false;
  const update = release ? androidPrintUpdateAvailable(installedVersion, release.version) : null;
  const download = release && (rememberedOffline || update !== false) ? androidPrintDownloadUrl(release) : null;
  const [downloadRequested, setDownloadRequested] = useState(false);
  const showInstall = !anotherAndroid && !liveBinding && !link && !!download;
  const showUpdate = !anotherAndroid && liveBinding && update === true && !!download;

  async function prepareLink() {
    if (!restaurantId || !temporary || liveBinding || inFlight.current || link) return;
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
        // Only a candidate ID, not a credential or a replacement for the
        // current browser binding. The monitor must observe the new agent.
        if (!anotherAndroid) window.localStorage.setItem(pendingMobileAgentKey(restaurantId), JSON.stringify({
          agentId: data.agent_id, expiresAt: Date.now() + (data.expires_in + 60) * 1000,
        }));
      } catch { /* private browser still opens the Android app */ }
      const query = new URLSearchParams({ backend: apiBaseUrl, tenant: String(restaurantId), code: data.code });
      setPairingStoreName(typeof data.restaurant_name === 'string' ? data.restaurant_name.trim().slice(0, 150) : '');
      setLinkExpiresAt(Date.now() + data.expires_in * 1000);
      if (anotherAndroid) setPendingAgentId(data.agent_id);
      setLink(anotherAndroid
        ? androidPrintHandoff(window.location.origin, restaurantId, data.code)
        : androidPrintIntent(window.location.origin, 'pair', query));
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

  const resumeHref = restaurantId && liveBinding ? androidPrintResumeIntent(window.location.origin, restaurantId) : null;
  const canTest = paired && online && printerConfigured && !choosePrinter && onTestPrint;
  const hint = confirmedRemote ? 'O KÔMA Print do outro Android foi identificado. Confira a impressora na lista.'
    : link && !liveBinding ? (anotherAndroid ? 'Leia o QR Code com a câmera do Android e confirme a loja.' : pairingStoreName ? `Abra o KÔMA Print e confirme a loja ${pairingStoreName}.` : 'Abra o KÔMA Print e confirme a loja.')
    : paired && online && choosePrinter ? 'Há mais de uma impressora pareada. Abra o KÔMA Print para conferir qual está selecionada.'
    : paired && online && printerConfigured ? 'Impressora configurada. O Bluetooth pode conectar só na hora do envio.'
    : paired && online ? 'No KÔMA Print, ligue o Bluetooth e escolha sua impressora.'
    : rememberedOffline ? 'Este celular já foi vinculado, mas o Caixa não sabe se o app ainda está instalado.'
    : anotherAndroid ? 'Gere um vínculo temporário para outro Android.'
    : 'Se você já tem o aplicativo, pode conectar sem baixar de novo.';

  return (
    <section id={anotherAndroid ? undefined : 'koma-print-android-setup'} aria-label="Configuração de impressão no celular"
      className="space-y-3 border-t border-koma-border px-3.5 py-3 sm:px-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h5 className={anotherAndroid ? "text-sm font-semibold text-koma-foreground" : "sr-only"}>{anotherAndroid ? 'Conectar outro Android' : 'KÔMA Print para Android'}</h5>
          <p className="mt-0.5 text-sm leading-snug text-koma-muted" role="status">{hint}</p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          {(showInstall || showUpdate) && <a href={download!} rel="noreferrer"
            className={showInstall && !downloadRequested ? primaryClass : secondaryClass}
            onClick={() => setDownloadRequested(true)}>
            {showUpdate ? 'Baixar atualização' : 'Baixar KÔMA Print'}
          </a>}
          {canTest ? <button type="button" onClick={onTestPrint}
            disabled={testInProgress} className={primaryClass}>
            {testInProgress ? 'Enviando teste…' : 'Imprimir teste'}
          </button> : (resumeHref || (link && !anotherAndroid)) ? <a href={resumeHref ?? link}
            className={primaryClass} rel="noreferrer" referrerPolicy="no-referrer">
            <Smartphone size={16} aria-hidden="true" />Abrir KÔMA Print
          </a> : !link && <button type="button" onClick={() => void prepareLink()} disabled={pending || !restaurantId || !temporary}
            className={showInstall && !downloadRequested ? secondaryClass : primaryClass}>
            <Smartphone size={16} aria-hidden="true" />
            {pending ? 'Preparando…' : anotherAndroid ? 'Gerar QR Code' : rememberedOffline ? 'Conectar à loja no KÔMA Print' : 'Já instalei · Conectar'}
          </button>}
        </div>
      </div>
      {anotherAndroid && link && !confirmedRemote && <div className="space-y-2">
        <div className="inline-block max-w-full rounded-xl bg-white p-3">
          <QRCodeSVG value={link} size={192} className="max-w-full" level="M" aria-label="QR Code de vínculo temporário" />
        </div>
        <p className="text-sm text-koma-muted">O vínculo expira em 5 minutos.</p>
        <button type="button" className={secondaryClass} onClick={() => { setLink(''); setLinkExpiresAt(null); setPendingAgentId(null); }}>Fechar QR Code</button>
      </div>}
      {!liveBinding && !temporary && <p role="status" className="text-sm text-koma-muted">
        {releasePending ? 'Verificando a versão oficial…' : 'Não foi possível verificar a versão oficial. Recarregue a tela antes de vincular.'}
      </p>}
      {error && <p role="alert" className="text-sm koma-badge-danger rounded-lg px-3 py-2">{error}</p>}
      {(showInstall || showUpdate) && <>
        {downloadRequested && <AndroidPrintDownloadGuide requested update={showUpdate} reconnect={rememberedOffline} />}
        <AndroidPrintUpdateWarning />
      </>}
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-koma-muted">Instalação e ajuda</summary>
        {anotherAndroid && download && <a href={download} rel="noreferrer" className={secondaryClass}>Instalar KÔMA Print no Android</a>}
        {canTest && resumeHref && <a href={resumeHref} rel="noreferrer" className={secondaryClass}>Abrir KÔMA Print</a>}
        {download && !downloadRequested && <AndroidPrintDownloadGuide requested={false} update={showUpdate} reconnect={rememberedOffline} />}
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-koma-muted">
          <li>Em Downloads, procure o arquivo que começa com KOMA-Print-Android. Se o sistema pedir permissão para instalar pelo Chrome ou pelo app de arquivos, conceda apenas para abrir o arquivo oficial; você pode desativar depois.</li>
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
        {release && <p className="mt-2 text-sm text-koma-muted">Versão oficial: {release.version}.</p>}
        <p className="mt-2 text-sm text-koma-muted">Se o navegador não abrir o app, abra o KÔMA Print pelo ícone do Android. Para vincular ao restaurante sem digitar dados, volte ao Caixa e abra o app pelo vínculo da loja.</p>
        <button type="button" className={`${secondaryClass} mt-2`} onClick={openCustomerSupport}>Pedir ajuda com a impressão</button>
      </details>
    </section>
  );
}
